import * as THREE from "three";
import { clamp } from "../core/Utils.js";
import { buildMissileModel } from "./MissileModel.js";
import { missileModelScale } from "../vehicles/Stores.js";

const RELEASE_COAST_SECONDS = 0.5;

/**
 * Guided air-to-air missile. Uses proportional-ish pursuit: velocity is
 * rotated toward the target while speed builds up, then detonates with a
 * proximity fuse and blast damage.
 */
export class Missile {
  constructor(game, owner, target, def, origin, options = {}) {
    this.game = game;
    this.owner = owner;
    this.target = target;
    this.def = def;
    this.team = owner.team;
    this.position = origin.clone();
    this.prev = origin.clone();
    this.age = 0;
    this.dead = false;
    // Rail/bay releases coast inertially on the aircraft's velocity, with the
    // release kick and gravity, for half a second before the motor and seeker
    // activate. Direct SAM/AI launches have no release step and ignite at once.
    this.external = !!options.external;
    this.stationIndex = options.station ?? -1;
    this.releaseDelay = options.release === true
      ? (options.releaseDelay ?? RELEASE_COAST_SECONDS)
      : 0;
    this.ignited = this.releaseDelay <= 0;
    this.releaseForward = owner.forward(new THREE.Vector3());
    this.ejectDirection = null;
    this.ejectAccel = options.ejectAccel || 0;
    if (this.ignited) {
      // Direct launch (AI aircraft and other callers without hardpoints).
      this.velocity = owner.forward(new THREE.Vector3()).multiplyScalar(Math.max(140, owner.speed * 0.8));
      const fastLaunch = def.id === "pl10";
      this.speed = Math.max(90, owner.speed * (fastLaunch ? 1.35 : 0.35));
    } else {
      this.velocity = owner.velocity.clone();
      // Ejection is expressed in the aircraft's model frame. The default is
      // out of the belly (local -Y); main-bay rounds also receive a continuous
      // push along this axis throughout the unpowered release window.
      const axis = options.ejectAxis
        ? new THREE.Vector3(...options.ejectAxis)
        : new THREE.Vector3(0, -1, 0);
      axis.normalize().applyQuaternion(owner.object.quaternion);
      this.ejectDirection = axis;
      this.velocity.addScaledVector(axis, options.ejectSpeed ?? (this.external ? 1.6 : 2.6));
      this.speed = this.velocity.length();
    }
    this.seeker = def.seeker || "ARH";
    this.decoyed = false;
    // Cooperative engagement: the launcher (A) or any friendly radar platform
    // (B — wingman / SAM site) can keep feeding target data after launch.
    this.lastKnown = target?.getCenter ? target.getCenter(new THREE.Vector3()) : origin.clone();
    this.guided = true;
    this.trailTimer = 0;
    this.trailDist = 0;
    this.trailPrev = null;
    this.life = (def.life || 8) + this.releaseDelay;
    this.mesh = this._buildMesh();
    this.glow.visible = this.ignited;
    game.scene.add(this.mesh);

    // Camera-facing smoke ribbon: two vertices per frame with per-vertex
    // alpha noise so the edges fade irregularly like real exhaust smoke.
    this.trailMax = 150;
    this.trailPts = [];
    this.trailGeo = new THREE.BufferGeometry();
    // Two crossed ribbons (4 verts per point): from any angle at least one is
    // face-on, so the smoke reads as a volume instead of a flat card.
    const posArr = new Float32Array(this.trailMax * 4 * 3);
    const alphaArr = new Float32Array(this.trailMax * 4);
    const sideArr = new Float32Array(this.trailMax * 4);
    this.trailGeo.setAttribute("position",
      new THREE.BufferAttribute(posArr, 3).setUsage(THREE.DynamicDrawUsage));
    this.trailGeo.setAttribute("aAlpha",
      new THREE.BufferAttribute(alphaArr, 1).setUsage(THREE.DynamicDrawUsage));
    this.trailGeo.setAttribute("aSide",
      new THREE.BufferAttribute(sideArr, 1).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < this.trailMax; i++) {
      sideArr[i * 4 + 0] = 0;
      sideArr[i * 4 + 1] = 1;
      sideArr[i * 4 + 2] = 0;
      sideArr[i * 4 + 3] = 1;
    }
    const indices = [];
    for (let i = 0; i < this.trailMax - 1; i++) {
      for (let layer = 0; layer < 2; layer++) {
        const a = i * 4 + layer * 2;
        const b = a + 1;
        const c = (i + 1) * 4 + layer * 2;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
    this.trailGeo.setIndex(indices);
    this.trailGeo.setDrawRange(0, 0);
    this.trailMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0xf8f8f4) } },
      vertexShader: `
        attribute float aAlpha;
        attribute float aSide;
        varying float vA;
        varying float vSide;
        void main() {
          vA = aAlpha;
          vSide = aSide;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 uColor;
        varying float vA;
        varying float vSide;
        void main() {
          // Dense core, soft feathered edges.
          float edge = 1.0 - abs(vSide - 0.5) * 2.0;
          float a = vA * (0.28 + 0.72 * edge);
          if (a < 0.02) discard;
          gl_FragColor = vec4(uColor, a);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.trailMesh = new THREE.Mesh(this.trailGeo, this.trailMat);
    this.trailMesh.frustumCulled = false;
    // Legacy flat ribbon trail disabled: exhaust is now rendered by the
    // raymarched volumetric puff system (see Effects.missileTrail).
    this.trailMesh.visible = false;
    game.missiles.push(this);
    if (this.ignited) {
      game.effects.launchSmoke(this.position, this.velocity, {
        ground: owner.def?.type !== "plane",
        scale: 0.85
      });
    }
  }

  _buildMesh() {
    const group = new THREE.Group();
    const glb = buildMissileModel();
    const scale = missileModelScale(this.def.id);

    if (glb) {
      glb.scale.setScalar(scale);
      group.add(glb);
    } else {
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0xc7c9ba, roughness: 0.45, metalness: 0.35 });
      const darkMat = new THREE.MeshStandardMaterial({ color: 0x353932, roughness: 0.7 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 8), bodyMat);
      body.rotation.x = Math.PI / 2;
      group.add(body);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.4, 8), darkMat);
      nose.rotation.x = Math.PI / 2;
      nose.position.z = 1.4;
      group.add(nose);
      for (let i = 0; i < 4; i++) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.025, 0.3), darkMat);
        fin.position.z = -0.95;
        fin.rotation.z = i * Math.PI / 2;
        group.add(fin);
      }
    }

    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(glb ? 0.13 : 0.16, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffa84c, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    glow.position.z = (glb ? -1.88 : -1.3) * (glb ? scale : 1);
    group.add(glow);
    this.glow = glow;
    group.position.copy(this.position);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.velocity.clone().normalize());
    return group;
  }

  update(dt) {
    if (this.dead) return;
    this.age += dt;
    if (this.age > this.life) {
      this._detonate();
      return;
    }
    this.prev.copy(this.position);

    if (!this.ignited) {
      // Separation coast: no thrust, glow or guidance. The missile retains the
      // aircraft's velocity (plus the release kick), falls under gravity with
      // a little drag, and keeps its inertial launch attitude for half a second.
      this.velocity.y -= 9.81 * dt;
      if (this.ejectAccel && this.ejectDirection) {
        this.velocity.addScaledVector(this.ejectDirection, this.ejectAccel * dt);
      }
      this.velocity.multiplyScalar(Math.exp(-0.22 * dt));
      this.position.addScaledVector(this.velocity, dt);
      this.mesh.position.copy(this.position);
      this.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.releaseForward);
      if (this.age >= this.releaseDelay) {
        this.ignited = true;
        this.glow.visible = true;
        // Unguided launch: the kick/gravity moved the coasting body slightly
        // below the boresight. Point motor thrust straight down the nose on
        // ignition so a lockless shot flies directly forward.
        if (!this.target?.alive) {
          const forwardSpeed = Math.max(110, this.velocity.length());
          this.velocity.copy(this.releaseForward).multiplyScalar(forwardSpeed);
        }
        this.speed = Math.max(110, this.velocity.length());
        // Motor ignition: white launch smoke volumes spill around the rail /
        // tube exit and linger after the missile leaves.
        this.game.effects.launchSmoke(this.position, this.velocity, {
          ground: this.owner.def?.type !== "plane",
          scale: 0.85
        });
      }
      const ground = this.game.world.heightAt(this.position.x, this.position.z);
      if (this.position.y <= ground + 0.4) {
        this.position.y = ground + 0.4;
        this._detonate(true);
      }
      return;
    }

    // IR seekers can be seduced by flares; radar seekers normally cannot, but
    // SAMs flagged chaffVulnerable (HQ-19) can be decoyed by the same C key.
    if ((this.seeker === "IR" || this.def.chaffVulnerable) && !this.decoyed) this._checkDecoys(dt);

    if (this.target?.alive) {
      const desired = this._guidancePoint(new THREE.Vector3()).sub(this.position).normalize();
      const current = this.velocity.clone().normalize();
      const dot = clamp(current.dot(desired), -1, 1);
      const angle = Math.acos(dot);
      const maxTurn = this.def.turnRate * dt;
      if (angle > 0.0001) {
        const axis = new THREE.Vector3().crossVectors(current, desired);
        if (axis.lengthSq() < 1e-6) axis.set(0, 1, 0);
        axis.normalize();
        const q = new THREE.Quaternion().setFromAxisAngle(axis, Math.min(angle, maxTurn));
        this.velocity.applyQuaternion(q);
      }
    }

    this.speed = Math.min(this.def.speed, this.speed + 260 * dt);
    this.velocity.setLength(this.speed);
    this.position.addScaledVector(this.velocity, dt);
    this.mesh.position.copy(this.position);
    this.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.velocity.clone().normalize());
    // Volumetric exhaust: every ~55 ms emit ONE capsule that spans the whole
    // straight segment from the previous sample to the current position, so
    // the trail is a continuous smooth volume (no per-frame dots/gaps).
    this.trailTimer += dt;
    if (this.trailTimer >= 0.055) {
      this.trailTimer = 0;
      if (this.trailPrev) {
        const dx = this.position.x - this.trailPrev.x;
        const dy = this.position.y - this.trailPrev.y;
        const dz = this.position.z - this.trailPrev.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 0.04) {
          const segLen = Math.sqrt(d2);
          const radius = Math.max(0.65, Math.min(4.2, 0.35 + segLen * 0.13));
          this.game.effects.missileSmokeSegment(this.trailPrev, this.position, radius, {
            life: 1.45 + Math.random() * 0.45,
            opacity: 0.62,
            density: 1.35
          });
        }
      }
      this.trailPrev = this.position.clone();
    }

    // Ground impact.
    const ground = this.game.world.heightAt(this.position.x, this.position.z);
    if (this.position.y <= ground + 0.4) {
      this.position.y = ground + 0.4;
      this._detonate(true);
      return;
    }

    // Proximity fuse against any hostile aircraft.
    let nearest = Infinity;
    for (const v of this.game.vehicles) {
      if (!v.alive || v.team === this.team) continue;
      const d = this.position.distanceTo(v.getCenter(new THREE.Vector3()));
      if (d < nearest) nearest = d;
      if (v === this.target && d < v.hitRadius + 14) {
        this._detonate();
        return;
      }
      if (v.def.type === "plane" && d < 12) {
        this._detonate();
        return;
      }
    }
    if (this.position.y > 750) this._detonate();
  }

  _pushTrail() {
    this.trailPts.push({ p: this.position.clone(), j: 0.65 + Math.random() * 0.7 });
    if (this.trailPts.length > this.trailMax) this.trailPts.shift();
    const n = this.trailPts.length;
    if (n < 2) return;

    const camRight = new THREE.Vector3()
      .setFromMatrixColumn(this.game.camera.matrixWorld, 0).normalize();
    const camUp = new THREE.Vector3()
      .setFromMatrixColumn(this.game.camera.matrixWorld, 1).normalize();
    const pos = this.trailGeo.attributes.position.array;
    const alp = this.trailGeo.attributes.aAlpha.array;
    for (let i = 0; i < n; i++) {
      const { p, j } = this.trailPts[i];
      const k = i / (n - 1);                 // 0 = newest, 1 = oldest
      const width = 1.9 * j * (0.85 + k * 0.7);
      const baseA = (0.45 + 0.5 * k) * (0.7 + Math.random() * 0.3);
      for (let layer = 0; layer < 2; layer++) {
        const axis = layer === 0 ? camRight : camUp;
        const o = i * 4 + layer * 2;
        pos[o * 3 + 0] = p.x - axis.x * width;
        pos[o * 3 + 1] = p.y - axis.y * width;
        pos[o * 3 + 2] = p.z - axis.z * width;
        pos[o * 3 + 3] = p.x + axis.x * width;
        pos[o * 3 + 4] = p.y + axis.y * width;
        pos[o * 3 + 5] = p.z + axis.z * width;
        alp[o] = baseA * (0.75 + Math.random() * 0.25);
        alp[o + 1] = baseA * (0.75 + Math.random() * 0.25);
      }
    }
    this.trailGeo.attributes.position.needsUpdate = true;
    this.trailGeo.attributes.aAlpha.needsUpdate = true;
    this.trailGeo.setDrawRange(0, (n - 1) * 12);
  }

  _disposeTrail() {
    if (!this.trailMesh) return;
    this.game.scene.remove(this.trailMesh);
    this.trailGeo.dispose();
    this.trailMat.dispose();
    this.trailMesh = null;
  }

  /** Where the missile currently believes the target is (A-shoots-B-guides). */
  _guidancePoint(out) {
    const t = this.target;
    if (!t?.alive) return out.copy(this.lastKnown);
    const range = 60000;
    const sees = (unit, cone) => {
      if (!unit?.alive) return false;
      const tp = t.getCenter(new THREE.Vector3());
      const up = unit.position || unit.getCenter?.(new THREE.Vector3());
      if (!up || up.distanceTo(tp) > range) return false;
      // The launcher must keep the target inside its radar cone; a friendly
      // platform (B) can paint it from any aspect.
      if (cone && typeof unit.forward === "function") {
        const fwd = unit.forward(new THREE.Vector3());
        const to = tp.clone().sub(up).normalize();
        if (to.dot(fwd) < 0.15) return false;
      }
      return true;
    };
    if (sees(this.owner, true)) {
      out.copy(t.getCenter(new THREE.Vector3()));
      this.lastKnown.copy(out);
      this.guided = true;
      return out;
    }
    for (const v of this.game.vehicles) {
      if (v.team !== this.team || !v.alive || v === this.owner) continue;
      if (v.def.type !== "plane" && v.def.type !== "spaag" && v.def.type !== "awacs") continue;
      if (sees(v, false)) {
        out.copy(t.getCenter(new THREE.Vector3()));
        this.lastKnown.copy(out);
        this.guided = true;
        return out;
      }
    }
    // Nobody is painting the target: coast to the last known position.
    this.guided = false;
    return out.copy(this.lastKnown);
  }

  /** Try to lock onto a nearby hostile flare instead of the real target. */
  _checkDecoys(dt) {
    const flares = this.game.flares;
    if (!flares || !flares.length) return;
    const forward = this.velocity.clone().normalize();
    const targetCenter = this.target?.alive ? this.target.getCenter(new THREE.Vector3()) : null;
    const targetDist = targetCenter ? this.position.distanceTo(targetCenter) : Infinity;

    for (const flare of flares) {
      if (!flare.alive || flare.team === this.team) continue;
      const to = flare.position.clone().sub(this.position);
      const dist = to.length();
      if (dist < 4 || dist > 190) continue;
      to.divideScalar(dist);
      if (to.dot(forward) < 0.4) continue;       // outside seeker field of view
      if (dist > targetDist * 1.8) continue;     // too far off the line of sight
      const resistance = clamp(this.def.flareResistance ?? 0.5, 0, 0.95);
      if (Math.random() < (1 - resistance) * 2.2 * dt) {
        this.target = flare;
        this.decoyed = true;
        break;
      }
    }
  }

  _detonate(ground = false) {
    if (this.dead) return;
    this.dead = true;
    this.game.scene.remove(this.mesh);
    this._disposeTrail();
    const i = this.game.missiles.indexOf(this);
    if (i >= 0) this.game.missiles.splice(i, 1);
    // A proximity-fused AAM warhead is lethal to its locked aircraft.  Flares
    // have no receiveBlast, so a decoyed missile just self-destructs.
    if (this.target?.alive && typeof this.target.receiveBlast === "function") {
      const d = this.position.distanceTo(this.target.getCenter(new THREE.Vector3()));
      if (d < 38) {
        this.target.receiveBlast(0, 1, this.def.damage, this.owner);
      }
    }
    const onWater = ground && (this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false);
    if (onWater) {
      // A missile that runs out of sky into the sea makes a splash, not a
      // ground fireball (and does not scorch the water).
      const p = this.position.clone();
      p.y = 0.06;
      this.game.effects.waterSplash(p, 1.35, Math.abs(this.velocity?.y || 0));
      this.game.audio.splash?.(this.game.volumeAt(this.position));
    } else {
      this.game.effects.explosion(this.position.clone(), 1.9, ground);
      this.game.audio.explosion(this.game.volumeAt(this.position));
      this.game.applyBlast(this.position, this.def.radius, this.def.damage * 0.55, this.owner);
    }
  }
}
