import * as THREE from "three";
import { Vehicle } from "./Vehicle.js";
import { clamp, damp, moveTowards, wrapAngle, angleDifference, deg, randomRange, clampToCircle } from "../core/Utils.js";

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class Tank extends Vehicle {
  constructor(game, def, team, options = {}) {
    super(game, def, team, options);
    this.refs = this.model.userData.refs;
    this.object.rotation.order = "YXZ";
    this.heading = options.heading ?? 0;
    this.turretYaw = 0;
    this.barrelPitch = 0;
    this.aimPoint = new THREE.Vector3();
    this.hasAim = false;
    this.reload = options.instantReload ? 0 : def.gun.reload * randomRange(0.2, 0.8);
    this.ammoTypes = (def.gun.ammoTypes || [{
      id: "aphe", name: def.gun.shell || "AP", kind: "APHE",
      count: def.gun.ammo, pen: def.gun.pen, damage: def.gun.damage,
      velocity: def.gun.velocity, explosive: true, he: false
    }]).map(t => ({ ...t, maxCount: t.count }));
    this.selectedAmmoIndex = 0;
    this.mgAmmo = 1200;
    this.mgCooldown = 0;
    this.recoil = 0;
    this.recoilPitch = 0;
    this.aimAssist = false;
    this.vy = 0;
    this.airborne = false;
    this.suspension = 0;
    this.suspensionVel = 0;
    this._prevGroundY = null;
    this.speed = 0;
    this.pushVelocity = new THREE.Vector3();
    this.collisionRadius = Math.max(def.dims.width, def.dims.length) * 0.38;
    this.trackPhase = 0;
    this.dustTimer = 0;
    this.lastFireTime = -99;
    this.pitch = 0;
    this.roll = 0;
    this._alignTerrain(true);
  }

  _alignTerrain(instant = false, dt = 1 / 60) {
    const p = this.position;
    const groundY = this.game.world.heightAt(p.x, p.z);

    // Vertical physics: fast uphill sections can toss the tank into the air,
    // it then falls back and the suspension compresses/rebounds on touchdown.
    if (instant) {
      p.y = groundY + 0.03;
      this.vy = 0;
      this.airborne = false;
      this._prevGroundY = groundY;
    } else {
      // Slope ahead of the hull (sampled over 2.5 m so terrain noise does
      // not launch the tank on every bump).
      const ahead = this.forward(_v1);
      const hAhead = this.game.world.heightAt(p.x + ahead.x * 2.5, p.z + ahead.z * 2.5);
      const slope = (hAhead - groundY) / 2.5;
      this._prevGroundY = groundY;

      if (this.airborne) {
        this.vy -= 9.81 * dt;
        p.y = Math.min(p.y + this.vy * dt, groundY + 1.25);
        if (p.y <= groundY + 0.03) {
          const impact = Math.max(0, -this.vy);
          p.y = groundY + 0.03;
          this.vy = 0;
          this.airborne = false;
          this.suspensionVel -= Math.min(6, impact) * 0.28;
          if (impact > 3.5 && this.isPlayer) this.game.audio?.collision?.(0.35);
        }
      } else {
        const climb = slope * Math.max(0, this.speed);
        if (this.vy > 1.2 && groundY < p.y - 0.03) {
          // Cresting a rise: the ground drops away but the hull keeps its
          // upward velocity, so it goes ballistic for a short hop.
          this.airborne = true;
        } else {
          p.y = groundY + 0.03;
          // Keep uphill momentum for a moment so cresting still launches us.
          this.vy = Math.max(clamp(climb, 0, 3.2), this.vy - 9 * dt);
        }
      }
    }

    // Under-damped suspension spring (purely visual hull movement).
    this.suspensionVel += (-this.suspension * 65 - this.suspensionVel * 7.5) * dt;
    this.suspension = clamp(this.suspension + this.suspensionVel * dt, -0.32, 0.32);
    if (this.model) this.model.position.y = -this.suspension;
    const f = this.forward(_v1);
    const r = this.right(_v2);
    const hF = this.game.world.heightAt(p.x + f.x * 2.0, p.z + f.z * 2.0);
    const hB = this.game.world.heightAt(p.x - f.x * 2.0, p.z - f.z * 2.0);
    const hR = this.game.world.heightAt(p.x + r.x * 1.4, p.z + r.z * 1.4);
    const hL = this.game.world.heightAt(p.x - r.x * 1.4, p.z - r.z * 1.4);
    const targetPitch = Math.atan2(hB - hF, 4.0) - this.recoilPitch;
    const targetRoll = Math.atan2(hR - hL, 2.8);
    this.pitch = instant ? targetPitch : damp(this.pitch, targetPitch, 8, 1 / 60);
    this.roll = instant ? targetRoll : damp(this.roll, targetRoll, 8, 1 / 60);
    this.object.rotation.set(this.pitch, this.heading, this.roll, "YXZ");
    p.y += 0.03;
  }

  forward(target = new THREE.Vector3()) {
    return target.set(Math.sin(this.heading), 0, Math.cos(this.heading));
  }

  right(target = new THREE.Vector3()) {
    return target.set(Math.cos(this.heading), 0, -Math.sin(this.heading));
  }

  turretWorldPosition(target = new THREE.Vector3()) {
    const p = this.position;
    return target.set(p.x, p.y + this.def.dims.hullHeight + 0.55, p.z)
      .addScaledVector(this.forward(_v1), -this.def.dims.length * 0.08);
  }

  setAimPoint(point) {
    this.aimPoint.copy(point);
    this.hasAim = true;
  }

  get currentAmmo() {
    return this.ammoTypes[this.selectedAmmoIndex];
  }

  get ammo() {
    return this.currentAmmo?.count ?? 0;
  }

  selectAmmo(index) {
    const next = this.ammoTypes[index];
    if (!this.alive || !next) return;
    if (index === this.selectedAmmoIndex) return;
    if (next.count <= 0) {
      this.game.hud.message(`${next.name} 已耗尽`, "切换其他弹种", "warn", 1200);
      return;
    }
    this.selectedAmmoIndex = index;
    this.reload = Math.max(this.reload, 1.15 * this.damage.reloadFactor);
    this.game.hud.message(`装填 ${next.name}`, `${next.kind} · 穿深 ${next.pen} mm`, "info", 1500);
  }

  update(dt, controls = {}) {
    this.updateCommon(dt);
    if (!this.alive) return;

    const mobility = this.def.mobility;
    const factor = this.damage.mobilityFactor;
    const throttle = clamp(controls.throttle || 0, -1, 1);
    const steer = clamp(controls.steer || 0, -1, 1);
    const maxF = mobility.maxSpeed * factor;
    const maxR = mobility.reverseSpeed * factor;

    const targetSpeed = throttle >= 0 ? throttle * maxF : throttle * maxR;
    const accel = (throttle === 0 ? 7.5 : mobility.accel * 1.3) * (this.damage.modules.engine <= 0 ? 0.2 : 1);
    this.speed = moveTowards(this.speed, targetSpeed, accel * dt);
    if (Math.abs(this.speed) < 0.02) this.speed = 0;

    // Steering: neutral pivot when stationary, speed-dependent when moving.
    if (Math.abs(this.speed) > 0.35) {
      const speedRatio = clamp(Math.abs(this.speed) / mobility.maxSpeed, 0, 1);
      // Keep A = left / D = right regardless of forward or reverse.
      const rate = mobility.turnRate * (0.35 + speedRatio * 0.65) * factor;
      this.heading += steer * rate * dt;
    } else if (Math.abs(steer) > 0.05 && throttle === 0) {
      this.heading += steer * mobility.neutralTurn * factor * dt;
    }
    this.heading = wrapAngle(this.heading);

    const f = this.forward(_v1);
    this.position.x += (f.x * this.speed + this.pushVelocity.x) * dt;
    this.position.z += (f.z * this.speed + this.pushVelocity.z) * dt;
    this.pushVelocity.multiplyScalar(Math.exp(-4.2 * dt));
    this.velocity.set(f.x * this.speed + this.pushVelocity.x, 0, f.z * this.speed + this.pushVelocity.z);
    this.game.world.resolveCollision(this.position, this.collisionRadius);
    // Keep tanks inside the playable map (was a hard-coded 260 m, which
    // stranded vehicles far short of the outposts after the map expansion).
    const boundary = Math.max(260, (this.game.mapBoundary ?? 780) - 24);
    const clamped = clampToCircle(this.position.x, this.position.z, boundary);
    this.position.x = clamped.x;
    this.position.z = clamped.z;

    this.recoilPitch = damp(this.recoilPitch, 0, 9, dt);
    this._alignTerrain(false, dt);

    // Track animation / dust.
    this.trackPhase += Math.abs(this.speed) * dt * 2.4;
    this.dustTimer -= dt;
    if (Math.abs(this.speed) > 2.5 && this.dustTimer <= 0) {
      this.dustTimer = 0.07;
      const back = this.forward(_v2).multiplyScalar(-1.8);
      this.game.effects.tireDust(
        new THREE.Vector3(this.position.x + back.x, this.position.y, this.position.z + back.z),
        this.velocity.set(f.x * this.speed, 0, f.z * this.speed)
      );
    }

    // Turret traverse.
    const refs = this.refs;
    if (this.hasAim) {
      const turretPos = this.turretWorldPosition();
      const dx = this.aimPoint.x - turretPos.x;
      const dz = this.aimPoint.z - turretPos.z;
      const desiredYaw = wrapAngle(Math.atan2(dx, dz) - this.heading);
      const traverseSpeed = this.def.gun.traverse * Math.PI / 180 * this.damage.traverseFactor * (this.aimAssist ? 2.2 : 1);
      // Rotate through the shortest arc, including across the ±180° seam.
      const yawDelta = wrapAngle(desiredYaw - this.turretYaw);
      const maxStep = traverseSpeed * dt;
      this.turretYaw = wrapAngle(this.turretYaw + clamp(yawDelta, -maxStep, maxStep));
      if (refs?.turret) refs.turret.rotation.y = this.turretYaw;

      const hDist = Math.hypot(dx, dz);
      // Solve the barrel pitch in the turret's local frame so hull pitch/roll
      // (slopes) do not bias the gun axis: the barrel points exactly at the
      // aim point, not a few degrees above it.
      const worldDir = new THREE.Vector3(dx, this.aimPoint.y - (turretPos.y + 0.25), dz).normalize();
      const turretWorldQ = this.object.quaternion.clone()
        .multiply(_q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.turretYaw));
      const localDir = worldDir.applyQuaternion(turretWorldQ.invert());
      const desiredPitch = Math.atan2(localDir.y, localDir.z);
      const minP = this.def.gun.elevationMin * Math.PI / 180;
      const maxP = this.def.gun.elevationMax * Math.PI / 180;
      const targetPitch = clamp(desiredPitch, minP, maxP);
      this.barrelPitch = moveTowards(this.barrelPitch, targetPitch, (this.aimAssist ? 1.6 : 0.75) * dt);
      if (refs?.barrelPivot) refs.barrelPivot.rotation.x = -this.barrelPitch;
    }

    // Recoil spring.
    this.recoil = damp(this.recoil, 0, 9, dt);
    if (refs?.barrel) refs.barrel.position.z = -this.recoil * (this.model.userData.recoilTravel ?? 1.7);

    // Reload.
    if (this.reload > 0) {
      this.reload = Math.max(0, this.reload - dt);
    }

    // MG.
    this.mgCooldown -= dt;
    if (controls.fireMg && this.mgAmmo > 0 && this.mgCooldown <= 0 && this.damage.canFire) {
      this.fireMG();
    }

    if (controls.fireMain) {
      this.tryFire();
    }
  }

  get aimError() {
    if (!this.hasAim) return 99;
    const turretPos = this.turretWorldPosition();
    const dx = this.aimPoint.x - turretPos.x;
    const dz = this.aimPoint.z - turretPos.z;
    const desiredYaw = wrapAngle(Math.atan2(dx, dz) - this.heading);
    const yawDiff = Math.abs(angleDifference(this.turretYaw, desiredYaw));
    const hDist = Math.hypot(dx, dz);
    const desiredPitch = clamp(Math.atan2(this.aimPoint.y - turretPos.y, Math.max(1, hDist)),
      this.def.gun.elevationMin * Math.PI / 180, this.def.gun.elevationMax * Math.PI / 180);
    const pitchDiff = Math.abs(this.barrelPitch - desiredPitch);
    return Math.max(yawDiff, pitchDiff);
  }

  muzzleWorld(target = new THREE.Vector3()) {
    const muzzle = this.refs?.muzzle;
    if (!muzzle) return this.getCenter(target);
    muzzle.getWorldPosition(target);
    return target;
  }

  barrelDirection(target = new THREE.Vector3()) {
    const muzzle = this.refs?.muzzle;
    if (!muzzle) return this.forward(target);
    muzzle.parent.getWorldQuaternion(_q);
    return target.set(0, 0, 1).applyQuaternion(_q).normalize();
  }

  tryFire() {
    const ammo = this.currentAmmo;
    if (!this.alive || this.reload > 0 || !this.damage.canFire || !ammo || ammo.count <= 0) return false;
    ammo.count--;
    this.reload = this.def.gun.reload * this.damage.reloadFactor;
    this.recoil = 0.95;
    this.recoilPitch = 0.06;
    this.lastFireTime = this.time;

    const origin = this.muzzleWorld(new THREE.Vector3());
    // Fire-control: when the turret is roughly on target, send the shell at
    // the lead/ballistic aim point instead of the raw barrel axis, so the
    // impact marker and the actual round agree.
    const dir = this.barrelDirection(new THREE.Vector3());
    const accuracy = this.damage.accuracyFactor;
    const spread = this.def.gun.dispersion * (2.1 - accuracy) * 4;
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, dir).normalize();
    dir.addScaledVector(right, (Math.random() - 0.5) * spread * 2)
       .addScaledVector(up, (Math.random() - 0.5) * spread * 2)
       .normalize();

    this.game.spawnShell(this, origin, dir, {
      velocity: ammo.velocity,
      penetration: ammo.pen,
      damage: ammo.damage,
      caliber: this.def.gun.caliber,
      type: ammo.kind,
      explosive: !!ammo.explosive,
      he: !!ammo.he,
      ammoName: ammo.name
    });

    this.game.effects.muzzleFlash(origin, dir, 1.1);
    this.game.audio.shot(this.def.gun.caliber, this.game.volumeAt(origin));
    this.game.audio.reload();
    this.game.onPlayerFired?.(this);
    if (this.ammo <= 0) {
      const nextIndex = this.ammoTypes.findIndex(t => t.count > 0);
      if (nextIndex >= 0) {
        this.selectedAmmoIndex = nextIndex;
        this.game.hud.message("自动切换弹种", `${this.currentAmmo.name} · ${this.currentAmmo.kind}`, "warn", 1500);
      } else {
        this.game.hud.message("弹药耗尽", "返回出生点补给（小地图蓝圈）", "warn", 2200);
      }
    }
    return true;
  }

  fireMG() {
    this.mgCooldown = 0.085;
    this.mgAmmo = Math.max(0, this.mgAmmo - 1);
    const origin = this.turretWorldPosition(new THREE.Vector3());
    origin.y += 0.3;
    origin.addScaledVector(this.forward(_v1), 0.8);
    const dir = this.barrelDirection(new THREE.Vector3());
    const spread = 0.008;
    dir.x += randomRange(-spread, spread);
    dir.y += randomRange(-spread, spread);
    dir.z += randomRange(-spread, spread);
    dir.normalize();
    this.game.spawnBullet(this, origin, dir, {
      velocity: 820,
      damage: 7,
      penetration: 12,
      type: "MG"
    });
    this.game.audio.shot(12, this.game.volumeAt(origin) * 0.4);
    this.game.effects.muzzleFlash(origin, dir, 0.25);
  }

  /** Compute the hit compartment, plate thickness and angle for a world hit. */
  _armorAt(worldPoint, worldDir) {
    this.object.updateMatrixWorld();
    const local = this.object.worldToLocal(worldPoint.clone());
    const invQ = this.object.quaternion.clone().invert();
    const dirLocal = worldDir.clone().applyQuaternion(invQ).normalize();
    const { length: L, width: W, hullHeight: H } = this.def.dims;
    const absX = Math.abs(local.x);
    const turretBase = H * 0.92;
    let zone = "hull";
    if (local.y > turretBase && absX < W * 0.42 && local.z > -L * 0.4 && local.z < L * 0.28) zone = "turret";
    else if (absX > W * 0.31 && local.y < 1.0) zone = "tracks";
    else if (local.z < -L * 0.25) zone = "engine";

    const armor = this.def.armor;
    let thickness;
    const normal = new THREE.Vector3(0, 0, 1);

    if (zone === "tracks") {
      thickness = armor.tracks;
      normal.set(Math.sign(local.x) || 1, 0, 0);
    } else if (zone === "turret") {
      if (Math.abs(dirLocal.y) > Math.max(Math.abs(dirLocal.x), Math.abs(dirLocal.z)) && dirLocal.y < 0) {
        thickness = armor.top;
        normal.set(0, 1, 0);
      } else if (Math.abs(dirLocal.x) > Math.abs(dirLocal.z)) {
        thickness = armor.turretSide;
        normal.set(Math.sign(local.x) || 1, 0, 0);
      } else if (dirLocal.z < 0) {
        thickness = armor.turretFront;
        normal.set(0, 0, 1);
      } else {
        thickness = armor.turretRear;
        normal.set(0, 0, -1);
      }
    } else if (zone === "engine") {
      thickness = armor.hullRear;
      normal.set(0, 0, -1);
    } else {
      if (Math.abs(dirLocal.y) > Math.max(Math.abs(dirLocal.x), Math.abs(dirLocal.z)) && dirLocal.y < 0) {
        thickness = armor.top;
        normal.set(0, 1, 0);
      } else if (Math.abs(dirLocal.x) > Math.abs(dirLocal.z) * 1.1) {
        thickness = armor.hullSide;
        normal.set(Math.sign(local.x) || 1, 0, 0);
      } else if (dirLocal.z < 0) {
        thickness = armor.hullFront;
        normal.set(0, 0, 1);
      } else {
        thickness = armor.hullRear;
        normal.set(0, 0, -1);
      }
    }

    const cos = Math.abs(dirLocal.dot(normal));
    const impactAngle = Math.acos(clamp(cos, 0, 1));
    const effective = thickness / Math.max(0.16, cos);
    return {
      local, dirLocal, zone, thickness, normal, cos, impactAngle, effective,
      surfaceNormal: normal.clone().applyQuaternion(this.object.quaternion),
      impactPoint: worldPoint.clone()
    };
  }

  /**
   * Pure preview used by the gun reticle. Does not mutate damage state.
   * @returns {{zone:string,effective:number,impactAngle:number,penetration:number,canPen:boolean,ricochetRisk:boolean}}
   */
  previewArmor(worldPoint, worldDir, ammo, traveled = 0) {
    const info = this._armorAt(worldPoint, worldDir);
    const falloff = clamp(1 - traveled / 3000 * 0.22, 0.7, 1);
    const penetration = (ammo?.pen ?? this.def.gun.pen) * falloff;
    return {
      ...info,
      falloff,
      penetration,
      canPen: penetration > info.effective,
      ricochetRisk: info.impactAngle > 1.22
    };
  }

  /** Resolve shell impact against hull compartments and armour plates. */
  resolveProjectile(projectile, worldPoint, worldDir) {
    if (!this.alive) return null;
    const info = this._armorAt(worldPoint, worldDir);
    const { zone, impactAngle, effective, surfaceNormal, impactPoint } = info;
    const falloff = clamp(1 - projectile.traveled / 3000 * 0.22, 0.7, 1);
    const penetration = projectile.penetration * falloff;
    const ricochetChance = impactAngle > 1.22 ? clamp((impactAngle - 1.22) / 0.6, 0, 0.9) : 0;

    // High-explosive rounds do not ricochet; they detonate on contact and
    // damage the target through the blast rather than raw penetration.
    if (projectile.he) {
      this.game.effects.impact(impactPoint, surfaceNormal, "metal");
      this.game.effects.shellBlast(impactPoint, 0.9, false);
      this.game.audio.hit(true);
      this.game.audio.shellBoom(this.game.volumeAt(impactPoint) * 0.9);
      this.hitFlashTime = 0.16;
      const result = this.damage.applyBlast(0, 1, projectile.damage, projectile.owner);
      if (result.destroyed) this.destroy(projectile.owner);
      return {
        hit: true, he: true, penetrated: false, ricochet: false, zone,
        effectiveArmor: Math.round(effective), impactAngle: deg(impactAngle),
        damage: result.damage, destroyed: result.destroyed
      };
    }

    if (Math.random() < ricochetChance) {
      this.game.effects.ricochet(impactPoint, worldDir);
      this.game.audio.ricochet();
      this.hitFlashTime = 0.12;
      return {
        hit: true, ricochet: true, penetrated: false, zone,
        effectiveArmor: Math.round(effective), impactAngle: deg(impactAngle)
      };
    }

    if (penetration <= effective) {
      this.game.effects.impact(impactPoint, surfaceNormal, "metal");
      this.game.effects.shellBlast(impactPoint, 0.32, false);
      this.game.audio.hit(false);
      this.game.audio.shellBoom(this.game.volumeAt(impactPoint) * 0.45);
      const ext = this.damage.applyExternal(zone, projectile.owner);
      return {
        hit: true, penetrated: false, ricochet: false, zone,
        effectiveArmor: Math.round(effective), impactAngle: deg(impactAngle),
        module: ext.module
      };
    }

    this.game.effects.impact(impactPoint, surfaceNormal, "metal");
    this.game.effects.shellBlast(impactPoint, projectile.explosive ? 0.5 : 0.36, projectile.explosive);
    this.game.audio.hit(true);
    this.game.audio.shellBoom(this.game.volumeAt(impactPoint) * 0.75);
    this.hitFlashTime = 0.2;
    const result = this.damage.applyPenetration(zone, projectile.damage, projectile.owner);
    if (result.destroyed) this.destroy(projectile.owner);
    return {
      hit: true, penetrated: true, ricochet: false, zone,
      effectiveArmor: Math.round(effective), impactAngle: deg(impactAngle),
      damage: result.damage, module: result.module, crew: result.crew,
      destroyed: result.destroyed, explosive: projectile.explosive
    };
  }

  getZoneLabel(zone) {
    return { turret: "炮塔", hull: "车体", engine: "动力舱", tracks: "履带" }[zone] || "车体";
  }
}
