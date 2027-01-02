import * as THREE from "three";
import { MAP, MISSILES } from "../data/vehicles.js";
import { clamp, wrapAngle, angleDifference, randomRange, smoothstep } from "../core/Utils.js";

/**
 * Lightweight tactical AI for ground vehicles: target acquisition, terrain
 * visibility, ballistic lead, obstacle avoidance and capture-point behaviour.
 */
export class TankAI {
  constructor(game, tank, skill = 0.6) {
    this.game = game;
    this.tank = tank;
    this.skill = skill;
    this.target = null;
    this.retargetTimer = 0;
    this.aimJitter = new THREE.Vector3();
    this.jitterTimer = 0;
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.radioChatter = randomRange(0, 4);
    this.aimPoint = new THREE.Vector3();
    this.fireDelay = randomRange(0.3, 1.2);
    this.mgBurst = 0;
    this.mgCooldown = randomRange(0.8, 2.0);
    this._tmp = new THREE.Vector3();
  }

  update(dt) {
    const tank = this.tank;
    if (!tank.alive) return;
    if (tank.def.type === "spaag") {
      // SAM carriers hold their ground and let the vehicle's radar do the work.
      tank.update(dt, { throttle: 0, steer: 0, fireMain: false, fireMg: false });
      return;
    }

    this.retargetTimer -= dt;
    this.jitterTimer -= dt;
    this.fireDelay -= dt;
    if (this.retargetTimer <= 0 || !this.target?.alive) {
      this.target = this._findTarget();
      this.retargetTimer = randomRange(1.2, 2.5);
    }

    const target = this.target;
    const pos = tank.position;
    const cap = MAP.cap;
    const goal = target ? target.position : cap;

    let throttle = 0.85;
    let steer = 0;
    let fireMain = false;
    let fireMg = false;

    let desiredHeading;
    let desiredDist = 0;

    if (target) {
      const dist = pos.distanceTo(target.position);
      desiredDist = 95 + (1 - this.skill) * 55;
      if (dist < 32) {
        desiredHeading = Math.atan2(pos.x - target.position.x, pos.z - target.position.z);
        throttle = 0.55;
      } else if (dist > desiredDist + 35) {
        desiredHeading = Math.atan2(target.position.x - pos.x, target.position.z - pos.z);
        throttle = 0.78;
      } else {
        // Hold the line and angle the hull while the turret engages.
        const toTarget = Math.atan2(target.position.x - pos.x, target.position.z - pos.z);
        desiredHeading = toTarget + Math.PI * 0.5;
        throttle = 0.18;
        fireMain = true;
      }
      if (tank.damage.structurePercent < 32) {
        desiredHeading = Math.atan2(pos.x - target.position.x, pos.z - target.position.z);
        throttle = 0.85;
      }
    } else {
      // Move toward the capture point / defend it.
      const owner = this.game.capture.owner;
      if (owner === tank.team) {
        const angle = Math.atan2(pos.x - cap.x, pos.z - cap.z);
        const radius = 30 + (tank.name.length % 3) * 8;
        const targetX = cap.x + Math.sin(angle + 0.8) * radius;
        const targetZ = cap.z + Math.cos(angle + 0.8) * radius;
        desiredHeading = Math.atan2(targetX - pos.x, targetZ - pos.z);
        throttle = Math.hypot(targetX - pos.x, targetZ - pos.z) > 12 ? 0.55 : 0;
      } else {
        const angle = Math.atan2(pos.x - cap.x, pos.z - cap.z);
        const targetX = cap.x + Math.sin(angle + 0.35) * 18;
        const targetZ = cap.z + Math.cos(angle + 0.35) * 18;
        desiredHeading = Math.atan2(targetX - pos.x, targetZ - pos.z);
        throttle = Math.hypot(targetX - pos.x, targetZ - pos.z) > 12 ? 0.8 : 0;
      }
    }

    // Squad separation.
    for (const other of this.game.vehicles) {
      if (other === tank || !other.alive || other.team !== tank.team || other.def.type !== "tank") continue;
      const d = pos.distanceTo(other.position);
      if (d < 13 && d > 0.01) {
        const push = (13 - d) * 0.05;
        desiredHeading += Math.sign(wrapAngle(Math.atan2(pos.x - other.position.x, pos.z - other.position.z) - desiredHeading)) * push;
        if (d < 7) throttle *= 0.35;
      }
    }

    // Obstacle probe: steer around buildings.
    if (this._obstacleAhead(desiredHeading)) {
      desiredHeading += 0.9;
      throttle *= 0.8;
    }

    // Stuck recovery.
    if (Math.abs(tank.speed) < 0.35 && throttle > 0.3) this.stuckTimer += dt;
    else this.stuckTimer = 0;
    if (this.stuckTimer > 1.8) {
      this.reverseTimer = 1.2;
      this.stuckTimer = 0;
    }
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      throttle = -0.6;
      desiredHeading += 0.7;
    }

    steer = clamp(angleDifference(tank.heading, desiredHeading) * 1.7, -1, 1);
    if (Math.abs(angleDifference(tank.heading, desiredHeading)) < 0.12 && throttle > 0) throttle = Math.max(throttle, 0.45);

    // Aim.
    if (target) {
      this._aimAtTarget(target, dt);
      const err = tank.aimError;
      const maxErr = 0.018 + (1 - this.skill) * 0.035;
      fireMain = fireMain && err < maxErr && this.fireDelay <= 0 && this._hasLineOfSight(target);
      if (fireMain) this.fireDelay = randomRange(0.5, 1.8) * (1.4 - this.skill);

      // Coaxial MG fires short bursts with a long pause, not a laser stream.
      const targetDist = tank.position.distanceTo(target.position);
      this.mgBurst -= dt;
      this.mgCooldown -= dt;
      if (targetDist < 115 && this.mgBurst <= 0 && this.mgCooldown <= 0) {
        this.mgBurst = randomRange(0.16, 0.28);
        this.mgCooldown = randomRange(4.5, 7.0);
      }
      fireMg = this.mgBurst > 0 && targetDist < 115 && !fireMain;
    } else {
      tank.hasAim = false;
      this.mgBurst = 0;
    }

    tank.update(dt, { throttle, steer, fireMain, fireMg });
  }

  _findTarget() {
    const tank = this.tank;
    let best = null;
    let bestScore = -Infinity;
    for (const v of this.game.vehicles) {
      if (!v.alive || v.team === tank.team || v.def.type === "plane") continue;
      const d = tank.position.distanceTo(v.position);
      if (d > 330) continue;
      const los = this._hasLineOfSight(v);
      let score = 400 - d;
      if (!los) score -= 180;
      if (v.isPlayer) score += 55;
      if (v === tank.aiTarget) score += 30;
      if (v.damage.structurePercent < 40) score += 30;
      if (score > bestScore) { bestScore = score; best = v; }
    }
    return best;
  }

  _hasLineOfSight(target) {
    const from = this.tank.position.clone().add(new THREE.Vector3(0, 1.8, 0));
    const to = target.getCenter(new THREE.Vector3());
    const steps = 12;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t;
      const z = from.z + (to.z - from.z) * t;
      const y = from.y + (to.y - from.y) * t;
      if (this.game.world.heightAt(x, z) > y + 0.3) return false;
    }
    return true;
  }

  _obstacleAhead(heading) {
    const x = this.tank.position.x + Math.sin(heading) * 9;
    const z = this.tank.position.z + Math.cos(heading) * 9;
    for (const o of this.game.world.obstacles) {
      if (x > o.minX - 2.5 && x < o.maxX + 2.5 && z > o.minZ - 2.5 && z < o.maxZ + 2.5) return true;
    }
    return false;
  }

  _aimAtTarget(target, dt) {
    const tank = this.tank;
    const dist = tank.position.distanceTo(target.position);
    const shellSpeed = tank.def.gun.velocity;
    const flightTime = dist / shellSpeed;
    const lead = target.velocity ? target.velocity.clone().multiplyScalar(flightTime * 0.92) : new THREE.Vector3();
    const drop = 0.5 * 9.81 * flightTime * flightTime;

    this.jitterTimer -= dt;
    if (this.jitterTimer <= 0) {
      this.jitterTimer = randomRange(0.35, 0.9);
      const errorMeters = (1 - this.skill) * 2.2 + dist * 0.0045;
      this.aimJitter.set(randomRange(-1, 1), randomRange(-0.5, 0.6), randomRange(-1, 1)).multiplyScalar(errorMeters);
    }

    const aim = target.getCenter(this.aimPoint);
    aim.add(lead);
    aim.y += drop * 0.6;
    aim.add(this.aimJitter);
    tank.setAimPoint(aim);
    tank.aiTarget = target;
  }
}

/**
 * Basic fighter AI used by hostile jets. It pursues the player aircraft,
 * keeps altitude and fires its cannon when the nose is aligned.
 */
export class JetAI {
  constructor(game, plane, skill = 0.7) {
    this.game = game;
    this.plane = plane;
    this.skill = skill;
    this.orbit = Math.random() * Math.PI * 2;
    this.aimError = new THREE.Vector3();
    this.errorTimer = 0;
    this.burst = 0;
    this.fireCooldown = randomRange(0.5, 1.5);
    this.missileCooldown = randomRange(9, 16);
    this.flareCooldown = 0;
    this.pullUp = 0;
    this.escortOrbit = Math.random() * Math.PI * 2;
    this.escortEngaged = false;
  }

  update(dt) {
    const p = this.plane;
    if (!p.alive) return;
    const game = this.game;
    const player = game.player;
    const sea = game.mode === "sea";
    // Nearest relevant hostile aircraft. In the land theatre the red fighters
    // also see the new blue wingman; a player in an SPAA remains a valid target.
    let target = null;
    let nearest = Infinity;
    for (const v of game.vehicles) {
      if (!v.alive || v.team === p.team) continue;
      const playerSpaag = v === player && !sea && v.def.type === "spaag";
      if (v.def.type !== "plane" && !playerSpaag) continue;
      const d = p.position.distanceToSquared(v.position);
      if (d < nearest) { nearest = d; target = v; }
    }
    this.target = target;
    const desired = new THREE.Vector3();
    const dist = target ? p.position.distanceTo(target.position) : Infinity;
    // A friendly AI wingman holds station around the player until an enemy
    // comes within engagement range, instead of abandoning the player on
    // spawn. This matters most in the land theatre where enemies start 25 km out.
    const wingman = p.team === "blue" && player && p !== player;
    const engageRange = sea ? 2400 : 6000;
    let escorting = false;
    if (wingman) {
      if (target && dist <= engageRange) this.escortEngaged = true;
      else if (!target || dist > engageRange * 1.45) this.escortEngaged = false;
      escorting = !this.escortEngaged && !!player.alive;
    } else {
      this.escortEngaged = false;
    }

    if (escorting) {
      this.escortOrbit = (this.escortOrbit ?? this.orbit) + dt * (sea ? 0.42 : 0.36);
      const radius = sea ? 500 : 520;
      const base = player.position;
      const ground = game.world.heightAt(base.x, base.z);
      const alt = Math.max(ground + (sea ? 300 : 180) + 45, base.y + 140);
      desired.set(
        base.x + Math.sin(this.escortOrbit) * radius,
        alt,
        base.z + Math.cos(this.escortOrbit) * radius
      );
      p.aimPoint = null;
    } else if (target) {
      if (dist > 480) {
        desired.copy(target.position);
      } else if (dist < 130) {
        desired.copy(p.position).sub(target.position).normalize().multiplyScalar(320).add(p.position);
        desired.y = Math.max(120, p.position.y + 40);
      } else {
        desired.copy(target.position).addScaledVector(target.velocity, 0.22);
      }
      p.setAimPoint(target.getCenter(new THREE.Vector3()));
    } else {
      this.orbit += dt * 0.12;
      const radius = 120;
      desired.set(Math.sin(this.orbit) * radius, 145, Math.cos(this.orbit) * radius);
      p.aimPoint = null;
    }

    // The land battle keeps CAP close to the village; the naval battle gives
    // the fighters the whole open-sea operations area to chase the player.
    const leash = this.game.mode === "sea" ? 6000 : 230;
    if (!wingman && Math.hypot(p.position.x, p.position.z) > leash) {
      desired.set(-p.position.x * 0.5, this.game.mode === "sea" ? 1200 : 130, -p.position.z * 0.5);
    }

    // Safety floor / early pull-out. Pure pursuit of a low target can drag a
    // furball into the water: the old code only started pulling at 140 m AGL
    // (and hard-pulled at 90 m), far too late at 200 m/s in a -25° dive.
    // Look along the current ground track for rising terrain too, and keep a
    // multi-second time-to-impact margin; once triggered, level the wings and
    // climb for at least a second before resuming the attack.
    const vh = Math.hypot(p.velocity?.x || 0, p.velocity?.z || 0);
    const aheadX = vh > 1 ? p.velocity.x / vh : 0;
    const aheadZ = vh > 1 ? p.velocity.z / vh : 0;
    let groundAhead = this.game.world.heightAt(p.position.x, p.position.z);
    for (const d of [150, 300, 480, 700]) {
      const g = this.game.world.heightAt(p.position.x + aheadX * d, p.position.z + aheadZ * d);
      if (g > groundAhead) groundAhead = g;
    }
    const minBattleAgl = sea ? 300 : 180;
    desired.y = Math.max(desired.y, groundAhead + minBattleAgl);
    const vy = p.velocity?.y || 0;
    const clearanceAhead = p.position.y - groundAhead;
    const timeToImpact = vy < -6 ? clearanceAhead / -vy : Infinity;
    this.pullUp = Math.max(0, this.pullUp - dt);
    const mustPull = p.agl < 170 || clearanceAhead < 230 || timeToImpact < 4.8;
    if (mustPull) this.pullUp = Math.max(this.pullUp, 1.1);
    const pulling = this.pullUp > 0;

    const to = desired.sub(p.position);
    if (to.lengthSq() < 1) to.set(0, 0, 1);
    to.normalize();
    const local = to.clone().applyQuaternion(p.object.quaternion.clone().invert());
    let pitch = clamp(Math.atan2(local.y, Math.max(0.08, local.z)) * 2.4, -1, 1);
    let yaw = clamp(Math.atan2(local.x, Math.max(0.08, local.z)) * 1.8, -1, 1);
    let roll = clamp(-local.x * 2.2, -1, 1);
    if (pulling) {
      const bank = p.bankAngle;
      // If heavily banked, level the wings first; pulling while knife-edge
      // turns the nose sideways instead of raising it.
      pitch = Math.abs(bank) > 1.0 ? 0.6 : 1;
      roll = clamp(-bank * 2.5, -1, 1);
      yaw = 0;
    }
    const aim = Math.max(Math.abs(local.x), Math.abs(local.y));
    this.burst -= dt;
    this.fireCooldown -= dt;
    const aligned = !pulling && !escorting && target && dist < 620 && aim < 0.025 + (1 - this.skill) * 0.012;
    if (aligned && this.burst <= 0 && this.fireCooldown <= 0) {
      this.burst = 0.24;
      this.fireCooldown = randomRange(2.0, 3.2);
    }
    const canShoot = aligned && this.burst > 0;

    // IR missile launches and countermeasures.
    this.missileCooldown -= dt;
    this.flareCooldown = Math.max(0, this.flareCooldown - dt);
    if (target) {
      const fwd = p.forward(new THREE.Vector3());
      const toTarget = target.position.clone().sub(p.position);
      const distToTarget = toTarget.length();
      // Low-observable targets also shrink the IR seeker's practical lock range.
      const stealth = target.stealth ?? target.def.plane?.stealth ?? 1;
      if (this.missileCooldown <= 0 && distToTarget > 150 && distToTarget < 420 * stealth &&
          toTarget.normalize().dot(fwd) > 0.965) {
        this.missileCooldown = randomRange(17, 27);
        this.game.spawnMissile(p, target, MISSILES.r73, p.position.clone().addScaledVector(fwd, 3.2));
        this.game.hud.message("导弹来袭", "按 C 释放干扰弹", "warn", 1800);
      }
      const incomingIR = this.game.missiles.some(m =>
        !m.dead && m.target === p && m.seeker === "IR" &&
        m.position.distanceTo(p.position) < 520);
      if (incomingIR && this.flareCooldown <= 0) {
        p.releaseFlare();
        this.flareCooldown = 0.5;
      }
    }

    let throttleDelta = 0;
    if (wingman) {
      if (escorting) {
        // Match the player's rough speed while circling, so the wingman does
        // not blow past a slow player on the runway or fall behind in cruise.
        const want = clamp((player.speed || 0) + 35, 150, p.def.plane.maxSpeed * 0.98);
        throttleDelta = clamp((want - p.speed) / 45, -1, 1);
      } else {
        // Restore military cruise after an escort phase.
        const cruise = p.def.plane.throttle;
        if (p.throttle < cruise - 0.04) throttleDelta = 1;
        else if (p.throttle > cruise + 0.08) throttleDelta = -1;
      }
    }

    p.update(dt, {
      pitch, roll, yaw,
      throttleDelta,
      fire: !!canShoot,
      bomb: false,
      fireMissile: false
    });
  }
}

/**
 * Static anti-aircraft emplacement. Fires fused flak at the player aircraft,
 * creating a visible and audible threat during close air support.
 */
export class AAGun {
  constructor(game, team, x, z, facing = 0) {
    this.game = game;
    this.team = team;
    this.cooldown = randomRange(0.5, 2);
    this.target = null;
    this.traverse = facing;
    this.alive = true;
    this.type = "aa";
    this.position = new THREE.Vector3(x, game.world.heightAt(x, z), z);

    const group = new THREE.Group();
    group.position.copy(this.position);
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x5b5f4f, roughness: 0.85 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2c2e27, roughness: 0.8 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.4, 0.55, 8), baseMat);
    base.position.y = 0.3;
    base.castShadow = true;
    group.add(base);
    for (let i = 0; i < 6; i++) {
      const sand = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.32, 0.55), new THREE.MeshStandardMaterial({ color: 0x8a7e59, roughness: 1 }));
      const a = (i / 6) * Math.PI * 2;
      sand.position.set(Math.cos(a) * 1.8, 0.18, Math.sin(a) * 1.8);
      sand.rotation.y = -a;
      group.add(sand);
    }
    const cradle = new THREE.Group();
    cradle.position.y = 0.8;
    group.add(cradle);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.45, 0.9), baseMat);
    seat.position.set(-0.55, 0.16, 0);
    cradle.add(seat);
    const gun = new THREE.Group();
    gun.position.set(0.25, 0.45, 0);
    cradle.add(gun);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8), darkMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = 1.2;
    barrel.castShadow = true;
    gun.add(barrel);
    const shield = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 0.08), baseMat);
    shield.position.set(0, 0.2, -0.1);
    gun.add(shield);
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, 2.8);
    gun.add(muzzle);
    this.cradle = cradle;
    this.gun = gun;
    this.muzzle = muzzle;
    this.group = group;
    game.scene.add(group);
  }

  update(dt) {
    if (!this.alive) return;
    this.cooldown -= dt;
    const plane = this.game.player;
    if (!plane || !plane.alive || plane.def.type !== "plane") return;
    const dist = this.position.distanceTo(plane.position);
    if (dist > 390 || plane.position.y < 8) return;

    const target = plane.position;
    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const desired = Math.atan2(dx, dz);
    this.traverse += angleDifference(this.traverse, desired) * Math.min(1, dt * 2.5);
    this.gun.rotation.y = this.traverse;
    // Crude elevation follow.
    const horiz = Math.hypot(dx, dz);
    this.gun.rotation.x = clamp(-Math.atan2(target.y - (this.position.y + 1.2), horiz), -1.2, 0.4);

    if (this.cooldown <= 0) {
      this.cooldown = randomRange(1.8, 3.2);
      const origin = this.muzzle.getWorldPosition(new THREE.Vector3());
      const flightTime = Math.max(0.12, horiz / 430);
      const lead = plane.velocity.clone().multiplyScalar(flightTime * 0.9);
      const aim = target.clone().add(lead);
      aim.y += 0.5 * 5.5 * flightTime * flightTime;
      const dir = aim.sub(origin).normalize();
      dir.x += randomRange(-0.03, 0.03);
      dir.y += randomRange(-0.025, 0.04);
      dir.z += randomRange(-0.03, 0.03);
      dir.normalize();
      this.game.spawnFlak(this, origin, dir, {
        velocity: 430,
        damage: 55,
        fuse: Math.max(0.06, (dist / 430) * 0.97),
        team: this.team
      });
      this.game.effects.muzzleFlash(origin, dir, 0.5);
      this.game.audio.shot(37, this.game.volumeAt(origin));
    }
  }
}
