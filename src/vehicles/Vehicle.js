import * as THREE from "three";
import { buildVehicleModel } from "./Models.js";
import { DamageModel } from "../combat/DamageModel.js";
import { randomRange } from "../core/Utils.js";

/**
 * Base class for all controllable / AI combat vehicles.
 * Subclasses implement movement and armour resolution.
 */
export class Vehicle {
  constructor(game, def, team, options = {}) {
    this.game = game;
    this.def = def;
    this.team = team;
    this.isPlayer = !!options.isPlayer;
    this.name = options.name || def.name;
    this.object = new THREE.Group();
    this.object.name = `${def.id}-${team}`;
    this.object.userData.vehicle = this;
    this.model = buildVehicleModel(def);
    this.object.add(this.model);

    const pos = options.position || new THREE.Vector3(0, 0, 0);
    this.object.position.copy(pos);
    this.heading = options.heading ?? 0;
    this.spawnPosition = pos.clone();
    this.spawnHeading = this.heading;

    this.velocity = new THREE.Vector3();
    this.speed = 0;
    this.alive = true;
    this.deathTime = 0;
    this.aiTarget = null;
    this.lastAttacker = null;
    this.lastDamagedAt = -99;
    this.hitFlashTime = 0;
    this.effectTimer = 0;
    this.damage = new DamageModel(this);
    this.centerHeight = def.type === "plane" ? 0.2 : 1.35;
    this.hitRadius = def.type === "plane" ? 4.6 : 3.1;
    this.markerHeight = def.type === "plane" ? 4 : 3.2;
    this.time = 0;

    this.game.scene.add(this.object);
    this.game.vehicles.push(this);
    this._applyInitialPose();
  }

  _applyInitialPose() {
    this.object.rotation.y = this.heading;
  }

  get position() { return this.object.position; }

  getCenter(target = new THREE.Vector3()) {
    return target.set(this.position.x, this.position.y + this.centerHeight, this.position.z);
  }

  getSpeedKmh() {
    return Math.abs(this.speed) * 3.6;
  }

  get aliveStatus() {
    return this.alive ? "active" : "destroyed";
  }

  canBeHit() {
    return this.alive;
  }

  update(dt, controls) {}

  fire() {}

  updateCommon(dt) {
    this.time += dt;
    this.damage.update(dt);
    if (this.damage.destroyed && this.alive) {
      this.destroy(this.damage.lastAttacker);
    }
    if (!this.alive) {
      this.deathTime += dt;
      this._updateWreck(dt);
      return;
    }
    this._updateDamageEffects(dt);
    if (this.damage.fire && Math.random() < dt * 12) {
      const c = this.getCenter(new THREE.Vector3());
      c.y += 0.5;
      this.game.effects.fire(c, 1.1);
    }
  }

  _updateDamageEffects(dt) {
    this.effectTimer += dt;
    // Aircraft with freshly severed parts burn/smoke at the cut sections only
    // (Plane._updateBurnStumps); don't also puff smoke from the plane centre.
    if (this.def.type === "plane" && this.burnStumps?.length) return;
    const center = this.getCenter(new THREE.Vector3());
    const dmg = this.damage;
    if (dmg.fire) {
      if (Math.random() < dt * 18) {
        this.game.effects.fire(center.clone().add(new THREE.Vector3(randomRange(-0.4, 0.4), randomRange(0, 0.8), randomRange(-0.4, 0.4))), 1.2);
      }
      if (Math.random() < dt * 12) {
        this.game.effects.damageSmoke(center.clone().add(new THREE.Vector3(0, 0.7, 0)), 1.5);
      }
    } else if (dmg.structurePercent < 42) {
      if (Math.random() < dt * 5) this.game.effects.damageSmoke(center.clone(), 0.8);
    }
  }

  _updateWreck(dt) {
    if (this.def.type === "tank" && this.deathTime < 22) {
      if (Math.random() < dt * 7) {
        const c = this.getCenter(new THREE.Vector3());
        c.y += 0.4;
        this.game.effects.damageSmoke(c, 1.2);
      }
      if (this.deathTime < 8 && Math.random() < dt * 6) {
        this.game.effects.fire(this.getCenter(new THREE.Vector3()), 0.8);
      }
    }
  }

  /** Called by the game when a projectile intersects the hit sphere. */
  resolveProjectile(projectile, point, direction) {
    return null;
  }

  receiveBlast(distance, radius, damage, source) {
    if (!this.alive) return;
    if (distance > radius) return;
    const res = this.damage.applyBlast(distance, radius, damage, source);
    this.lastAttacker = source;
    if (res.damage > 0) {
      this.game.effects.impact(this.getCenter(new THREE.Vector3()), new THREE.Vector3(0, 1, 0), "ground");
    }
    if (res.destroyed) this.destroy(source);
  }

  destroy(attacker = null) {
    if (!this.alive) return;
    this.alive = false;
    this.deathTime = 0;
    this.damage.destroyed = true;
    this.lastAttacker = attacker;
    // Announce the kill before the heavy explosion / material-clone work so
    // the kill prompt is not held back behind the visual effects burst.
    this.game.onVehicleDestroyed(this, attacker);
    // Aircraft can replace an expensive imported model with a cheap wreck
    // body before any severable geometry is built (avoids multi-second cuts).
    this._prepareLightweightAirframe?.();

    const center = this.getCenter(new THREE.Vector3());
    this.game.effects.explosion(center, this.def.type === "plane" ? 1.4 : 1.25, this.def.type === "tank");
    this.game.audio.explosion(this.isPlayer ? 0.8 : 0.55);

    // Scorch the vehicle.
    this.object.traverse(o => {
      if (o.isMesh && o.material && o.material.color) {
        o.material = o.material.clone();
        o.material.color.multiplyScalar(0.28);
        o.material.roughness = Math.min(1, (o.material.roughness || 0.8) + 0.15);
        if ("metalness" in o.material) o.material.metalness *= 0.4;
      }
    });

    if (this.def.type === "tank") {
      this.speed = 0;
      const refs = this.model.userData.refs;
      if (refs?.turret) {
        refs.turret.rotation.y += randomRange(-0.22, 0.22);
        refs.turret.rotation.z = randomRange(-0.05, 0.05);
      }
      if (refs?.barrelPivot) refs.barrelPivot.rotation.x = randomRange(-0.1, 0.16);
      this.object.rotation.z = randomRange(-0.025, 0.025);
    } else {
      this.crashTimer = 0;
      this.crashSpin = new THREE.Vector3(randomRange(-1.4, 1.4), randomRange(-0.8, 0.8), randomRange(-2.4, 2.4));
      this.crashVel = this.velocity.clone();
    }

  }

  dispose() {
    this.game.scene.remove(this.object);
    // Materials are unique per vehicle; geometries may be shared, so only
    // materials are disposed here. The whole scene is torn down with the game.
    this.object.traverse(o => {
      if (o.isMesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => m?.dispose?.());
      }
    });
    const i = this.game.vehicles.indexOf(this);
    if (i >= 0) this.game.vehicles.splice(i, 1);
  }

  createRing(color = 0x6ba5cf) {
    const geo = new THREE.RingGeometry(1.8, 2.1, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
    const ring = new THREE.Mesh(geo, mat);
    ring.position.y = 0.06;
    this.model.add(ring);
    this.selectionRing = ring;
  }
}
