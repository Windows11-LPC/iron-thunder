import * as THREE from "three";
import { Vehicle } from "./Vehicle.js";
import { clamp, damp, randomRange, wrapAngle } from "../core/Utils.js";
import { MISSILES, MISSILE_ORDER } from "../data/vehicles.js";
import { buildHardpointStore, canAttachStores } from "./Stores.js";
import { computeLoadoutEffect } from "./LoadoutPerformance.js";
import { VaporCone } from "../core/VolumetricClouds.js";
import { splitAircraftParts } from "./AircraftDamage.js";
import { buildVehicleModel } from "./Models.js";

const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _euler = new THREE.Euler();
const _q = new THREE.Quaternion();
const _guideAim = new THREE.Vector3();
const _guideAxis = new THREE.Vector3();
const _unitZ = new THREE.Vector3(0, 0, 1);
const _worldUp = new THREE.Vector3(0, 1, 0);
// Heavier arcade gravity: level lift still trims it out, but low-speed stalls,
// lost wings and steep climbs now lose height decisively.
const GRAVITY = 20;
const WRECK_GRAVITY = 34;
// Measured from the J-20 animation tree in the supplied j20.grp:
// j20_rot_1..4 open the outer leaves +/-145 deg with j20_main_phase;
// j20_rot_21/22 fold the inner leaves +/-113 deg from phase 0.4..1.0.
const J20_BAY_OUTER_RAD = THREE.MathUtils.degToRad(145);
const J20_BAY_INNER_RAD = THREE.MathUtils.degToRad(113);
const J20_BAY_PHASE_RATE = 1.2;
const J20_SIDE_BAY_RAD = THREE.MathUtils.degToRad(115);
// Main-bay stores are kicked out of the belly during the unpowered release
// window. Aircraft-local -Y points away from the ventral bay; the impulse and
// this acceleration are expressed in the aircraft's own (model) frame.
const J20_MAIN_EJECT_ACCEL = 12;

export class Plane extends Vehicle {
  constructor(game, def, team, options = {}) {
    super(game, def, team, options);
    this.refs = this.model.userData.refs;
    this.heading = options.heading ?? 0;
    this.object.rotation.set(0, this.heading, 0);
    this.object.position.y = options.position?.y ?? 110;

    // A parked aircraft (runway / carrier deck) starts with the engine at
    // idle and no ground speed; W spools up, releases the brakes and rolls.
    this.landed = !!options.landed;
    this.landedAt = options.landedAt ?? -10;
    this.speed = options.speed ?? (this.landed ? 0 : 135);
    // World-downward velocity not already supplied by the nose direction (m/s).
    // Gravity accelerates it; aerodynamic lift and vertical drag oppose it.
    this.sinkRate = 0;
    this.engineOut = false;
    this.throttle = options.throttle ?? (this.landed ? 0.05 : def.plane.throttle);
    this.angular = new THREE.Vector3();
    this.ctrlPitch = 0;
    this.ctrlRoll = 0;
    this.ctrlYaw = 0;
    this.aimPoint = null;
    this.gunTimer = 0;
    this.gunSide = 0;
    this.ammo = def.plane.ammo;
    this.bombs = def.plane.bombs;
    this.nukes = 0;
    this.gLoad = 1;
    this.outOfBounds = false;
    this.crashTimer = 0;
    this.crashSpin = new THREE.Vector3();
    this.crashVel = new THREE.Vector3();
    this.bombCooldown = 0;
    this.stalled = false;
    this._wasFiring = false;
    this.collisionRadius = 3.2;
    this.hitRadius = def.plane.hitRadius || 4.6;
    this.agl = 999;
    this.groundWarning = false;
    this.groundDanger = false;
    this.landNotice = 0;
    this.pullUpTimer = 0;
    this.guideDir = null;
    this.guideError = 0;
    this.bankHold = 0;
    this.missileLoadout = def.missileLoadout ? { ...def.missileLoadout } : null;
    this.missileUnlocked = false;
    this.aoaLimiter = true;
    this.stations = [];
    // Per-station loadout picked in the hangar (each hardpoint carries
    // `count` rounds of its selected type; J-20 internal bays use count 4).
    if (def.hardpoints) this._initStations();
    this._attachStores();
    this._updateLoadoutEffect();
    this.selectedMissile = this.missileLoadout ? MISSILE_ORDER.find(k => this.missileLoadout[k] > 0) : null;
    this.lockTarget = null;
    this.missileCooldown = 0;
    this.missileVisualIndex = 0;
    this.flareCount = def.plane.flares ?? 24;
    this.flareTimer = 0;
    this.flareSide = 0;
    // Volumetric transonic condensation cone (lazily builds its mesh the
    // first time the aircraft actually reaches the transonic regime).
    this.vaporCone = new VaporCone(this);
    this.cs = { pitch: 0, roll: 0, yaw: 0 };
    this.bayTimer = 0;
    this.bayAngle = 0;
    this.bayPhase = 0;
    this.pendingMainLaunch = null;
    this.sideBayTimerL = 0;
    this.sideBayTimerR = 0;
    this.sideBayAngleL = 0;
    this.sideBayAngleR = 0;
    this.burnStumps = [];
    this.crashImpactDone = false;
    // Water entry is a separate state from a ground-impact explosion: the
    // wreck (or an intact aircraft ditching) splashes and sinks instead.
    this.sinking = false;
    this.sinkTime = 0;
    this.sinkSpeed = 0;
    this.sinkDone = false;
    this.dogfight = false;
    this.dogfightT = 0;
    this.sideBayHold = false;
    this.sideExtend = 0;
    this.sideExtendTarget = 0;
    // Post-stall manoeuvre state (falling leaf / pendulum).
    this.postStall = false;
    this.alpha = 0;
    this.attackAngle = 0;
    this.psTime = 0;
    this.psPhase = 0;
    this.psPitch = 0;
    this.psRoll = 0;
    this.psYaw = 0;
    this.psMode = "pendulum";
    this.psRollInput = 0;
    this.psVel = new THREE.Vector3();
    this._psF = new THREE.Vector3();
    this._psR0 = new THREE.Vector3();
    this._psU0 = new THREE.Vector3();
    this._psRight = new THREE.Vector3();
    this._psUp = new THREE.Vector3();
    this._psM4 = new THREE.Matrix4();
    // Severable airframe (built lazily on first damage).
    this.airframeParts = null;
    this._airframePartsReady = false;
    this._severed = { wingLeft: false, wingRight: false, tail: false };
  }

  /** Drop one IR decoy flare behind the aircraft. */
  releaseFlare() {
    if (!this.alive || this.flareCount <= 0 || this.flareTimer > 0) return false;
    this.flareTimer = 0.28;
    this.flareCount--;
    const forward = this.forward(new THREE.Vector3());
    const right = this.right(new THREE.Vector3());
    const side = this.flareSide++ % 2 === 0 ? -1 : 1;
    const pos = this.position.clone()
      .addScaledVector(forward, -3.4)
      .addScaledVector(right, side * 0.8);
    pos.y -= 0.5;
    const vel = this.velocity.clone().multiplyScalar(0.32)
      .addScaledVector(right, side * 9 + randomRange(-3, 3))
      .add(new THREE.Vector3(0, -7 - Math.random() * 4, 0));
    this.game.spawnFlare(this, pos, vel);
    return true;
  }

  get hasMissiles() {
    return !!this.missileLoadout;
  }

  get missileCount() {
    if (!this.missileLoadout || !this.selectedMissile) return 0;
    return this.missileLoadout[this.selectedMissile] || 0;
  }

  selectMissile(index) {
    if (!this.missileLoadout) return;
    const id = MISSILE_ORDER[index];
    if (!id) return;
    if ((this.missileLoadout[id] || 0) <= 0) {
      this.game.hud.message(`${MISSILES[id].name} 已耗尽`, "切换其他挂载", "warn", 1200);
      return;
    }
    this.selectedMissile = id;
    this.lockTarget = null;
    this.game.hud.message(`已选择 ${MISSILES[id].name}`, MISSILES[id].desc, "info", 1400);
  }

  /** Ctrl+Alt: arm / safe the missiles. */
  toggleMissileUnlock() {
    this.missileUnlocked = !this.missileUnlocked;
    if (this.isPlayer) {
      if (this.missileUnlocked) this.game.hud.message("导弹已解锁", "Ctrl+X 发射 · 无锁定可直线发射", "info", 1600);
      else this.game.hud.message("导弹已上锁", "Ctrl+Alt 解锁后才能发射", "warn", 1400);
      this.game.audio?.ui?.();
    }
    return this.missileUnlocked;
  }

  /** Ctrl+U: toggle the angle-of-attack limiter (high-alpha manoeuvres). */
  toggleAoALimiter() {
    this.aoaLimiter = !this.aoaLimiter;
    if (this.isPlayer) {
      if (this.aoaLimiter) this.game.hud.message("攻角限制器 已开启", "恢复常规机动限制", "info", 1400);
      else this.game.hud.message("攻角限制器 已解除", "可做更大攻角机动 · 注意掉速与过载", "warn", 1800);
      this.game.audio?.ui?.();
    }
    return this.aoaLimiter;
  }

  updateLockTarget() {
    if (!this.hasMissiles || !this.selectedMissile) {
      this.lockTarget = null;
      return;
    }
    const missile = MISSILES[this.selectedMissile];
    const forward = this.forward(new THREE.Vector3());
    let best = null;
    let bestScore = Infinity;
    for (const v of this.game.vehicles) {
      if (!v.alive || v === this || v.team === this.team || v.def.type !== "plane") continue;
      const to = v.getCenter(new THREE.Vector3()).sub(this.position);
      const dist = to.length();
      if (dist > missile.range) continue;
      to.normalize();
      if (to.dot(forward) < 0.55) continue;
      if (dist < bestScore) { bestScore = dist; best = v; }
    }
    this.lockTarget = best;
  }

  fireMissile() {
    if (!this.hasMissiles) return false;
    if (!this.missileUnlocked) {
      this.game.hud.message("导弹已上锁", "按 Ctrl+Alt 解锁导弹", "warn", 1400);
      return false;
    }
    if (this.missileCooldown > 0) return false;
    if (this.missileCount <= 0) return false;
    const id = this.selectedMissile;
    const missileDef = MISSILES[id];
    // A lock is optional. With a live target the round guides after ignition;
    // without one it is a dumb launch along the nose.
    const launchTarget = this.lockTarget?.alive ? this.lockTarget : null;
    const launchTargetName = launchTarget ? `锁定：${launchTarget.name}` : "无锁定 · 直线飞行";
    // Prefer an external pylon for this type: it visibly drops from its rail
    // first, then the internal bay rounds follow.
    let station = this.stations.find(s => s.type === id && s.count > 0 && s.kind === "external");
    if (!station) station = this.stations.find(s => s.type === id && s.count > 0);
    if (!station) return false;
    this.missileLoadout[id]--;
    station.count--;
    this.missileCooldown = 1.4;
    // The round leaves from its own hardpoint, not from the aircraft centre.
    // A twin rack keeps one visual per round: take the first still mounted.
    const viewMissile = station.view?.missiles?.find(m => m.visible) || null;
    const origin = new THREE.Vector3();
    if (viewMissile) {
      viewMissile.getWorldPosition(origin);
    } else if (station.mount) {
      origin.copy(station.mount);
      this.object.localToWorld(origin);
    } else {
      origin.copy(this.position).addScaledVector(this.forward(new THREE.Vector3()), 2);
    }
    const sideLabel = station.kind === "internal" ? (this.def.hardpoints[station.index]?.label || "") : "";
    // Once G has swung a side rail out, that round is already outside with the
    // doors closed. Firing it is a direct powered launch from the rail: no bay
    // sequence, no one-second unpowered drop away from the aircraft.
    const railLaunch = sideLabel.includes("侧") && this.dogfight && (this.sideExtend || 0) > 0.5;
    if (sideLabel.includes("侧")) {
      const sx = station.mount && station.mount.x < 0 ? -1 : 1;
      const smg = this.model.getObjectByName("j20-sidebay-missiles");
      let mounted = null;
      if (smg) for (const m of smg.children) {
        const bx = m.userData.sideBayX ?? m.position.x;
        if (!m.userData.sideBayFired && Math.sign(bx) === sx) { mounted = m; break; }
      }
      if (mounted) {
        // Use the actual extended visual's centre so the flying missile starts
        // exactly on its rail instead of at an independently estimated offset.
        mounted.getWorldPosition(origin);
        mounted.visible = false;
        mounted.userData.sideBayFired = true;
      } else {
        origin.set(sx * (1.30 + 1.0 * (this.sideExtend || 0)), -0.98, 1.05);
        this.object.localToWorld(origin);
      }
    }
    const external = station.kind === "external";
    let mainMounted = null;
    if (station.kind === "internal") {
      if (railLaunch) {
        // Doors stay shut; the already-extended rail round launches directly.
      } else {
        if (!sideLabel.includes("侧")) this.bayTimer = 1.4;
        // A stowed PL-10 still needs its own flank door; the main bay is never
        // involved in a side-station launch.
        if (sideLabel.includes("侧")) {
          if (station.mount && station.mount.x < 0) this.sideBayTimerL = 1.4;
          else this.sideBayTimerR = 1.4;
        } else {
          // Keep the racked model visible until the doors are actually open.
          // The delayed release method below hides it on the detach frame.
          const bay = this.model.getObjectByName("j20-bay-missiles");
          if (bay) for (const m of bay.children) {
            if (m.userData.bayFired) continue;
            mainMounted = m;
            m.getWorldPosition(origin);
            break;
          }
        }
      }
    }
    const mainBayLaunch = station.kind === "internal" && !sideLabel.includes("侧");
    if (mainBayLaunch) {
      // Cannot detach yet: bayPhase has to reach the fully-open reference pose
      // first. Ammo/cooldown are reserved now; update() releases the round.
      this.pendingMainLaunch = {
        missileDef,
        target: launchTarget,
        stationIndex: station.index,
        visual: mainMounted,
        targetName: launchTargetName
      };
      this.bayTimer = Math.max(this.bayTimer || 0, 1.4);
      this.game.hud.message("主弹舱开启", `${missileDef.name} · 舱门全开后脱离`, "info", 1500);
      if (this.missileLoadout[id] <= 0) {
        const next = MISSILE_ORDER.find(k => this.missileLoadout[k] > 0);
        if (next) this.selectedMissile = next;
      }
      return true;
    }
    this.game.spawnMissile(this, launchTarget, missileDef, origin, {
      release: true,
      external,
      station: station.index,
      ejectSpeed: external ? 1.6 : 2.6,
      releaseDelay: railLaunch ? 0 : undefined
    });
    // The mounted model leaves with the missile.
    if (viewMissile) {
      viewMissile.visible = false;
    } else if (!station.view && this.refs?.missiles?.length) {
      // Procedural fallback models: hide the next static missile mesh.
      const legacy = this.refs.missiles[this.missileVisualIndex];
      if (legacy) legacy.visible = false;
      this.missileVisualIndex++;
    }
    this.game.audio.shot(40, 0.8);
    const where = external ? `${this.def.hardpoints[station.index]?.label || "外挂"} · 脱离发射架` : "内舱发射";
    this.game.hud.message(`发射 ${missileDef.name}`, `${where} · ${launchTargetName}`, "kill", 1600);
    if (this.missileLoadout[id] <= 0) {
      const next = MISSILE_ORDER.find(k => this.missileLoadout[k] > 0);
      if (next) this.selectedMissile = next;
    }
    return true;
  }

  /** Rebuild per-hardpoint round counts from the chosen loadout. */
  _initStations() {
    const def = this.def;
    const chosen = def.__selectedLoadout || def.hardpoints.map(h => h.default);
    const counts = {};
    let bombs = 0;
    let nukes = 0;
    this.stations = def.hardpoints.map((hp, i) => {
      const type = chosen[i] || hp.default;
      const count = type === "empty" ? 0 : (hp.count || 1);
      if (type === "empty") { /* deliberately empty hardpoint */ }
      else if (type === "bomb") bombs += count;
      else if (type === "nuke") nukes += count;
      else counts[type] = (counts[type] || 0) + count;
      return {
        index: i, type, count, max: count,
        kind: hp.kind || "external",
        mount: hp.mount ? new THREE.Vector3(hp.mount[0], hp.mount[1], hp.mount[2]) : null,
        view: null
      };
    });
    this.missileLoadout = counts;
    if (bombs > 0) this.bombs = bombs;
    this.nukes = nukes;
  }

  /** Detach a queued main-bay store only once the reference bay is fully open. */
  _updatePendingMainLaunch() {
    const pending = this.pendingMainLaunch;
    if (!pending || this.bayPhase < 0.999) return false;
    this.pendingMainLaunch = null;
    const origin = new THREE.Vector3();
    const station = this.stations[pending.stationIndex];
    if (pending.visual) {
      pending.visual.getWorldPosition(origin);
      pending.visual.visible = false;
      pending.visual.userData.bayFired = true;
    } else if (station?.mount) {
      origin.copy(station.mount);
      this.object.localToWorld(origin);
    } else {
      origin.copy(this.position).addScaledVector(this.forward(new THREE.Vector3()), 1.5);
    }
    // Keep the already-open bay open for the drop, then let it close normally.
    this.bayTimer = Math.max(this.bayTimer || 0, 1.4);
    this.game.spawnMissile(this, pending.target, pending.missileDef, origin, {
      release: true,
      external: false,
      station: pending.stationIndex,
      ejectSpeed: 2.6,
      ejectAxis: [0, -1, 0],
      ejectAccel: J20_MAIN_EJECT_ACCEL
    });
    this.game.audio.shot(40, 0.8);
    this.game.hud.message(`发射 ${pending.missileDef.name}`,
      `主弹舱 · 脱离后点火 · ${pending.targetName}`, "kill", 1600);
    return true;
  }

  /** Attach the real missile meshes + pylons to the detailed GLB model. */
  _attachStores() {
    if (!canAttachStores(this)) return;
    for (const station of this.stations) {
      if (station.kind !== "external" || !station.mount) continue;
      if (station.type === "bomb" || station.type === "nuke" || !MISSILES[station.type]) continue;
      const store = buildHardpointStore(station.type, station.max || 1);
      store.group.position.copy(station.mount);
      this.model.add(store.group);
      station.view = store;
    }
  }

  /** Ground rearm: restore every hardpoint and put the external missiles back on the rails. */
  restoreLoadout() {
    if (!this.def.hardpoints) return;
    this.pendingMainLaunch = null;
    for (const station of this.stations) {
      if (station.view?.group) this.model.remove(station.view.group);
    }
    this._initStations();
    this._attachStores();
    if (this.refs?.missiles?.length) {
      for (const m of this.refs.missiles) m.visible = true;
    }
    for (const name of ["j20-bay-missiles", "j20-sidebay-missiles"]) {
      const bay = this.model.getObjectByName(name);
      if (!bay) continue;
      for (const m of bay.children) {
        m.visible = true;
        delete m.userData.bayFired;
        delete m.userData.sideBayFired;
      }
    }
    this.missileVisualIndex = 0;
    this.selectedMissile = MISSILE_ORDER.find(k => (this.missileLoadout[k] || 0) > 0) || null;
    this.lockTarget = null;
    this._updateLoadoutEffect();
  }

  /** Recompute the aerodynamic signature (external stores hurt speed / stealth). */
  _updateLoadoutEffect() {
    this.loadoutEffect = computeLoadoutEffect(this.def, this.stations.map(s => s.type));
    this.stealth = this.loadoutEffect.stealth;
  }

  forward(target = new THREE.Vector3()) {
    return target.set(0, 0, 1).applyQuaternion(this.object.quaternion).normalize();
  }

  right(target = new THREE.Vector3()) {
    return target.set(1, 0, 0).applyQuaternion(this.object.quaternion).normalize();
  }

  up(target = new THREE.Vector3()) {
    return target.set(0, 1, 0).applyQuaternion(this.object.quaternion).normalize();
  }

  get bankAngle() {
    this.right(_right);
    this.up(_up);
    // Positive = right bank (right wing down).
    return Math.atan2(_right.y, _up.y);
  }

  get pitchAngle() {
    this.forward(_forward);
    return Math.asin(clamp(_forward.y, -1, 1));
  }

  get throttlePercent() {
    return Math.round(this.throttle * 100);
  }

  get afterburner() {
    return this.throttle > 1.001;
  }

  /** Rudder input: swing the whole airframe around the world Y axis. */
  yawBody(angle) {
    if (!angle) return;
    _q.setFromAxisAngle(_worldUp, angle);
    this.object.quaternion.premultiply(_q).normalize();
  }

  setAimPoint(point) {
    this.aimPoint = point;
  }

  /**
   * Mouse-aim guide. The guide direction is a fixed world-space direction; the
   * aircraft banks and pitches until its nose actually points along it.
   */
  setGuideDirection(dir) {
    if (!dir) {
      this.guideDir = null;
      return;
    }
    if (!this.guideDir) this.guideDir = new THREE.Vector3();
    this.guideDir.copy(dir).normalize();
  }

  /** Advance the throttle, or spool down to zero if the engine has flamed out. */
  _updateThrottle(dt, controls = {}) {
    if (this.engineOut) {
      this.throttle = Math.max(0, this.throttle - dt * 2.4);
      return;
    }
    // Military thrust runs 0.05–1.00; holding boost (Shift) pushes into the
    // afterburner range up to 1.30 and settles back to 1.00 when released.
    const boost = !!controls.boost;
    let throttle = this.throttle;
    if (boost) throttle += dt * 1.6;
    else if ((controls.throttleDelta || 0) !== 0) throttle += controls.throttleDelta * dt * 2.2;
    else if (throttle > 1) throttle = Math.max(1, throttle - dt * 1.3);
    this.throttle = clamp(throttle, 0.05, boost ? 1.3 : 1);
    if (!boost && this.throttle > 1) this.throttle = 1;
  }

  update(dt, controls = {}) {
    this.updateCommon(dt);
    this._updateBurnStumps(dt);
    if (!this.alive) {
      this.pendingMainLaunch = null;
      this._updateCrash(dt);
      return;
    }
    this._updatePendingMainLaunch();
    if (this.postStall) {
      this._updatePostStall(dt, controls);
      return;
    }

    const p = this.def.plane;
    const dmg = this.damage;
    const engineFactor = clamp(dmg.modules.engine / 100, 0.15, 1);

    this._updateThrottle(dt, controls);

    this.ctrlPitch = damp(this.ctrlPitch, clamp(controls.pitch || 0, -1, 1), 7, dt);
    this.ctrlRoll = damp(this.ctrlRoll, clamp(controls.roll || 0, -1, 1), 8, dt);
    this.ctrlYaw = damp(this.ctrlYaw, clamp(controls.yaw || 0, -1, 1), 6, dt);

    const bank = this.bankAngle;
    const upY = this.up(_up).y;
    const wingPenalty = 1 - (Math.max(0, 100 - dmg.modules.wingLeft) + Math.max(0, 100 - dmg.modules.wingRight)) / 260;
    const controlFactor = clamp(wingPenalty, 0.3, 1);
    const pitchRate = p.pitchRate * controlFactor * (this.stalled && this.aoaLimiter ? 0.35 : 1);
    const rollRate = p.rollRate * controlFactor;
    const yawRate = p.yawRate * controlFactor;

    // Guide mode: point the nose at a world-space guide direction. The mouse
    // moves that direction; the aircraft visibly banks and catches up to it.
    const guided = !!this.guideDir;
    let targetPitch = 0;
    let targetRoll = 0;
    let targetYaw = 0;
    let guideAim = null;
    let guideYawErr = 0;
    let guidePitchErr = 0;

    if (guided) {
      this.forward(_forward);
      const desiredYaw = Math.atan2(this.guideDir.x, this.guideDir.z);
      const currentYaw = Math.atan2(_forward.x, _forward.z);
      guideYawErr = wrapAngle(desiredYaw - currentYaw);
      const desiredPitch = Math.asin(clamp(this.guideDir.y, -1, 1));
      guidePitchErr = desiredPitch - this.pitchAngle;
      this.guideError = Math.hypot(guideYawErr, guidePitchErr);
      guideAim = _guideAim.copy(this.guideDir);

    } else {
      targetPitch = -this.ctrlPitch * pitchRate;
      targetRoll = this.ctrlRoll * rollRate;
      targetYaw = this.ctrlYaw * yawRate;

      // Gentle wing levelling when the player isn't actively rolling.
      if (Math.abs(this.ctrlRoll) < 0.12 && upY > 0.25) {
        targetRoll += -bank * 0.65;
      }

      // Flight assist: when the stick is released, bring the nose back to the
      // horizon instead of letting a dive keep going.
      if (Math.abs(this.ctrlPitch) < 0.08 && upY > 0.2) {
        targetPitch += clamp(this.pitchAngle * 0.62, -0.5, 0.5);
      }
    }

    if (!guided && upY > -0.2) {
      // Bank-induced turn for the legacy stick / AI path.
      targetYaw -= Math.sin(bank) * 0.82;
    }
    this.forward(_forward);

    // Terrain proximity is an advisory only.  The aircraft no longer pulls
    // itself up, so the player can actually land (or intentionally fly low).
    const ground = this.game.world.heightAt(this.position.x, this.position.z);
    this.agl = this.position.y - ground;
    const sinkRate = Math.max(0, -_forward.y * this.speed + this.sinkRate);
    const notClimbing = _forward.y < 0.04;
    const overOpenWater = this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false;
    this.groundWarning = false;
    // A parked / taxiing aircraft is supposed to be on the ground; only warn
    // the pilot about actual terrain once airborne and not in a healthy climb.
    // Low passes over open water are intentional in the naval theatre.
    if (!this.landed && !overOpenWater && upY > 0.2 && this.agl < 180 && notClimbing && (sinkRate > 20 || this.agl < 70)) {
      this.groundWarning = this.agl < 85 || sinkRate > 55;
      this.groundDanger = this.agl < 28 || (this.agl < 70 && sinkRate > 45);
    } else {
      this.groundDanger = false;
    }
    if (!guided) {
      targetPitch = this.aoaLimiter
        ? clamp(targetPitch, -2.4, 1.8)
        : clamp(targetPitch, -3.2, 2.8);
    }

    this.pullUpTimer -= dt;
    if (this.isPlayer && this.groundWarning && this.pullUpTimer <= 0) {
      this.game.hud.message("拉起！", "地形接近", "warn", 1100);
      this.pullUpTimer = 2.4;
    }

    // Asymmetric wing damage causes a persistent roll.
    const wingDiff = (dmg.modules.wingLeft - dmg.modules.wingRight) / 100;
    targetRoll += wingDiff * 0.22;

    if (guided) {
      this.forward(_forward);
      const angle = Math.acos(clamp(_forward.dot(guideAim), -1, 1));
      // AoA limiter off: allow much sharper nose authority, at the cost of
      // bleeding energy while pulling hard.
      const turnRate = clamp(
        (p.pitchRate * 0.9 + p.yawRate * 0.55) * controlFactor
          * (this.stalled && this.aoaLimiter ? 0.55 : 1)
          * (this.aoaLimiter ? 1 : 1.75),
        0.45, this.aoaLimiter ? 1.65 : 3.1
      );
      if (angle > 0.0001) {
        _guideAxis.crossVectors(_forward, guideAim);
        if (_guideAxis.lengthSq() < 1e-8) _guideAxis.set(0, 1, 0);
        else _guideAxis.normalize();
        const step = Math.min(angle, turnRate * dt);
        _q.setFromAxisAngle(_guideAxis, step);
        this.object.quaternion.premultiply(_q).normalize();
        if (!this.aoaLimiter) {
          this.speed = Math.max(p.minSpeed * 0.45, this.speed - clamp(angle * 16, 0, 22) * dt);
        }
      }

      // Angle-of-attack budget.  With the limiter ON flow stays attached.
      // With the limiter OFF the aircraft may pull harder than the limiter
      // allowed (baseTurn); the EXCESS turn rate feeds angle of attack.  If
      // the pilot keeps pulling beyond critical AoA, the wing departs into a
      // post-stall manoeuvre.  Flying gently with the limiter off (no excess)
      // does NOT stall and never enters post-stall by itself.
      if (this.aoaLimiter) {
        this.alpha = 0;
        this.stalled = false;
      } else {
        if (!guided) {
          this.alpha = Math.max(0, this.alpha - 0.5 * dt);
        } else {
          const baseTurn = clamp((p.pitchRate * 0.9 + p.yawRate * 0.55) * controlFactor, 0.45, 1.65);
          const appliedRate = Math.min(angle, turnRate * dt) / Math.max(dt, 1e-4);
          const excess = Math.max(0, appliedRate - baseTurn);
          // Su-35's TVC tolerates a slightly higher AoA before departing.
          const crit = this.def.id === "su35" ? 0.60 : 0.42;
          this.alpha = clamp(this.alpha + (excess * 1.12 - 0.26) * dt, 0, 1.5);
          if (this.alpha > crit) {
            this._enterPostStall();
            return;
          }
        }
      }

      // Bank is visual coordination only; it never changes where the nose is
      // pointing, so the guide cannot be lost by a roll overshoot.  A/D drives
      // a persistent bank hold: releasing the key keeps the current bank
      // instead of levelling the wings.
      const rollInput = clamp(controls.roll || 0, -1, 1);
      if (rollInput) {
        this.bankHold = wrapAngle(this.bankHold + rollInput * 2.3 * dt);
      }
      const coordinated = clamp(-guideYawErr * 0.9, -0.55, 0.55);
      const targetBank = wrapAngle(this.bankHold + coordinated);
      const bankErr = wrapAngle(targetBank - bank);
      const rollCmd = clamp(bankErr * 3.0 + wingDiff * 0.2, -3.0, 3.0);
      this.angular.z = damp(this.angular.z, rollCmd, 7.0, dt);
      _q.setFromAxisAngle(_unitZ, this.angular.z * dt);
      this.object.quaternion.multiply(_q).normalize();

      this.angular.x = damp(this.angular.x, -guidePitchErr * 2.0, 8, dt);
      this.angular.y = damp(this.angular.y, guideYawErr * 0.8, 6, dt);
    } else {
      const pitchDamping = Math.abs(this.ctrlPitch) < 0.08 ? 7.5 : 5.5;
      this.angular.x = damp(this.angular.x, targetPitch, pitchDamping, dt);
      this.angular.y = damp(this.angular.y, targetYaw, 4.0, dt);
      this.angular.z = damp(this.angular.z, targetRoll, 6.0, dt);

      _euler.set(this.angular.x * dt, this.angular.y * dt, this.angular.z * dt, "XYZ");
      this.object.quaternion.multiply(_q.setFromEuler(_euler)).normalize();
    }

    // Speed / energy model.  On the ground the wheels take over: throttle can
    // hold a slow taxi but friction bleeds the speed away.
    this.forward(_forward);
    const climb = _forward.y;
    if (this.landed) {
      // Ground roll: with the throttle opened up the jet spools up to a
      // takeoff speed; with the throttle closed the brakes/wheel drag stop it.
      if (this.throttle > 0.6) {
        const takeoffSpeed = p.minSpeed * 1.08;
        this.speed += (takeoffSpeed - this.speed) * (1 - Math.exp(-dt * 0.9));
      } else {
        this.speed = Math.max(0, this.speed - 18 * dt);
      }
      this.stalled = false;
    } else if (this.engineOut) {
      // A dead engine provides no thrust: drag bleeds airspeed while a dive
      // converts height back into speed. The airframe can still glide.
      const dragResponse = 1 - Math.exp(-dt * 0.32);
      this.speed += (0 - this.speed) * dragResponse - climb * GRAVITY * dt;
      this.speed = clamp(this.speed, 0, p.maxSpeed * 1.25);
      this.stalled = this.aoaLimiter && this.speed < p.minSpeed * 0.82;
    } else {
      // External stores add drag: top speed and throttle response are scaled.
      const speedMul = this.loadoutEffect?.maxSpeedMul ?? 1;
      const accelMul = this.loadoutEffect?.accelMul ?? 1;
      const targetSpeed = ((this.throttle <= 1
        ? p.minSpeed + this.throttle * (p.maxSpeed - p.minSpeed)
        : p.maxSpeed * (1 + (this.throttle - 1) * 0.35)) * engineFactor) * speedMul;
      // First-order response: the airspeed follows the throttle in well under
      // a second, so W/S feel connected instead of the jet coasting for ages.
      // With the AoA limiter off the engine is held back in high-alpha
      // manoeuvring: throttle response is halved, so a hard pull at low
      // throttle can bleed the speed down into a post-stall regime.
      // p.accel is the airframe's maximum powered acceleration. Without this
      // ceiling the speed spring could supply arbitrarily large thrust at low
      // throttle, cancelling gravity and letting the jet hang nose-up. At idle
      // thrust is now much smaller than g·sin(climb angle), so a steep climb
      // bleeds speed, stalls and falls.
      const maxThrust = p.accel * this.throttle * engineFactor * accelMul * (this.aoaLimiter ? 1 : 0.45);
      if (this.speed < targetSpeed) {
        // Thrust accelerates the airframe with its own inertia; power is
        // limited by the engine rather than snapping instantly to target.
        const responseRate = 2.4 * accelMul * (this.aoaLimiter ? 1 : 0.45);
        const acceleration = Math.min((targetSpeed - this.speed) * responseRate, maxThrust);
        this.speed += (acceleration - climb * GRAVITY) * dt;
      } else {
        // Closing the throttle does not brake on a spring. The aircraft coasts
        // with its current momentum while aerodynamic drag bleeds excess speed
        // gradually (about a 3.5 s time constant), and gravity still charges
        // for any climb. This is longitudinal speed inertia.
        const dragResponse = 1 - Math.exp(-dt * 0.28 * accelMul);
        this.speed += (targetSpeed - this.speed) * dragResponse - climb * GRAVITY * dt;
      }
      // No artificial 0.5×minSpeed floor: a steep, underpowered climb can run
      // out of airspeed completely; gravity then takes over.
      this.speed = clamp(this.speed, 0, p.maxSpeed * speedMul * 1.2);
      this.stalled = this.aoaLimiter && this.speed < p.minSpeed * 0.82;
    }
    if (this.stalled) {
      // Nose drops when the wing stops flying.
      this.angular.x += dt * 0.75;
    }

    // Vertical dynamics: gravity accelerates the aircraft downwards every
    // frame. Dynamic pressure (speed²) and intact wings produce lift which
    // cancels it at cruise speed. Loss of speed or lift surfaces leaves a net
    // downward acceleration, so the flight path really falls instead of the
    // old arcade model following the nose indefinitely. Vertical drag keeps
    // the sink speed bounded; the separate post-stall integrator owns gravity
    // while the aircraft is departed.
    if (!this.landed) {
      const liftRef = p.minSpeed * 1.2;
      const q = clamp(this.speed / liftRef, 0, 1);
      const wingIntegrity = clamp((dmg.modules.wingLeft + dmg.modules.wingRight) / 200, 0, 1);
      let liftFactor = q * q * wingIntegrity;
      if (this.stalled) liftFactor *= 0.55;
      this.sinkRate += GRAVITY * (1 - liftFactor) * dt;
      this.sinkRate *= Math.exp(-0.55 * dt);
      this.sinkRate = clamp(this.sinkRate, 0, 60);
    } else {
      this.sinkRate = 0;
    }

    if (this.landed) {
      // Roll along the ground: keep the horizontal component only.
      const flat = new THREE.Vector3(_forward.x, 0, _forward.z);
      if (flat.lengthSq() > 1e-4) {
        flat.normalize();
        this.position.addScaledVector(flat, this.speed * dt);
        this.velocity.copy(flat).multiplyScalar(this.speed);
      } else {
        this.velocity.set(0, 0, 0);
      }
    } else {
      // The nose and flight path stay locked together; momentum lives in the
      // longitudinal `speed` state above, not in a sideways/delayed turn.
      this.position.addScaledVector(_forward, this.speed * dt);
      this.position.y -= this.sinkRate * dt;
      this.velocity.copy(_forward).multiplyScalar(this.speed);
      this.velocity.y -= this.sinkRate;
    }

    // Keep the aircraft inside the playable area with a soft automatic turn.
    const boundary = this.game.mapBoundary ?? 245;
    const radius = Math.hypot(this.position.x, this.position.z);
    this.outOfBounds = radius > boundary;
    if (this.outOfBounds) {
      this.forward(_forward);
      const currentYaw = Math.atan2(_forward.x, _forward.z);
      const desiredYaw = Math.atan2(-this.position.x, -this.position.z);
      const diff = wrapAngle(desiredYaw - currentYaw);
      const turn = clamp(diff, -1.8 * dt, 1.8 * dt);
      const worldUp = new THREE.Vector3(0, 1, 0);
      this.object.quaternion.premultiply(_q.setFromAxisAngle(worldUp, turn));
      // Hold a safe altitude while the autopilot turns back to the battlefield.
      this.forward(_forward);
      const pitchCorrection = clamp(_forward.y, -0.7, 0.7) * 0.55 * dt;
      this.object.quaternion.multiply(_q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitchCorrection));
      this.speed = Math.max(this.def.plane.minSpeed * 1.1, this.speed - 4 * dt);
      if (radius > boundary + 25) {
        this.position.x *= (boundary + 25) / radius;
        this.position.z *= (boundary + 25) / radius;
      }
      if (this.isPlayer) this.game.hud.setOutOfBounds?.(true);
    } else if (this.isPlayer) {
      this.game.hud.setOutOfBounds?.(false);
    }

    // Ground impact. Use the actual model length so big jets do not clip a
    // wing into the terrain before the centre point registers a hit.
    const clearance = clamp((this.def.plane.length || 10) * 0.14, 1.2, 3.2);
    const groundNow = this.game.world.heightAt(this.position.x, this.position.z);
    const sink = Math.max(0, -_forward.y * this.speed + this.sinkRate);
    const overWater = this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false;

    // Rolling off a raised deck (e.g. the carrier bow) must be a fall, not a
    // teleport down onto the water height field.
    if (this.landed && groundNow + clearance < this.position.y - 0.6) {
      this.landed = false;
      this.landedAt = this.time;
    }

    // The sea has no wheels-on-ground state. Any aircraft that reaches the
    // water surface ditches: splash, then sink (never an explosion or landing).
    if (overWater && this.position.y <= clearance + 0.08) {
      this._ditchWater(this.damage.lastAttacker);
      return;
    }

    if (this.landed) {
      this.position.y = groundNow + clearance;
      // Ground handling is a hard constraint, not a soft assist. The old code
      // only slerped the wings level and still let mouse/A-D torque overwhelm
      // that slerp, so a parked or slow aircraft could bank onto one wing.
      const flat = new THREE.Vector3(_forward.x, 0, _forward.z);
      const rotationSpeed = p.minSpeed * 0.68;
      const liftoffSpeed = p.minSpeed * 0.85;
      // "Pulling back" on the ground = the mouse guide points above the horizon.
      // Only then may the nose rotate up; otherwise the jet keeps settling flat
      // (a plain touchdown will not bounce straight back into the air).
      const wantRotate = this.guideDir ? this.guideDir.y > 0.10 : false;
      const canRotate = wantRotate && this.speed >= rotationSpeed;
      if (flat.lengthSq() > 1e-4) {
        flat.normalize();
        const rawYaw = Math.atan2(flat.x, flat.z);
        // Nose-wheel steering: no pivoting on the spot at zero speed, and
        // only a modest speed-scaled turn rate once the aircraft is rolling.
        const maxYaw = clamp(this.speed / 30, 0, 1) * 0.6 * dt;
        this.heading = wrapAngle(this.heading + clamp(wrapAngle(rawYaw - this.heading), -maxYaw, maxYaw));
      }
      // Roll is always locked while the wheels are on the ground; pitch is
      // allowed only after rotation speed and with the pilot pulling back.
      this.bankHold = 0;
      this.angular.set(0, 0, 0);
      const groundPitch = canRotate ? clamp(this.pitchAngle, 0, 0.32) : 0;
      // Positive Euler X pitches +Z nose-down, so a positive nose-up
      // rotation angle must be applied as a negative X rotation.
      _euler.set(-groundPitch, this.heading, 0, "YXZ");
      this.object.quaternion.copy(_q.setFromEuler(_euler));
      // Rotate the nose up with enough speed to lift off again (with a
      // short grace period so a bumpy touchdown does not instantly un-land).
      if (canRotate && this.time - (this.landedAt || 0) > 0.8 && groundPitch > 0.12 && this.speed > liftoffSpeed) {
        this.landed = false;
        if (this.isPlayer) this.game.hud.message("起飞", "已离开跑道", "info", 1200);
      }
    } else if (this.position.y < groundNow + clearance) {
      const level = Math.abs(this.pitchAngle) < 0.22 && Math.abs(this.bankAngle) < 0.4;
      const soft = sink < 7;
      if (level && soft && this.speed < 125) {
        // Touchdown: settle onto the ground instead of exploding.
        this.landed = true;
        this.landedAt = this.time;
        this.position.y = groundNow + clearance;
        this.speed *= 0.92;
        const landedForward = this.forward(new THREE.Vector3());
        this.heading = Math.atan2(landedForward.x, landedForward.z);
        this.angular.set(0, 0, 0);
        if (this.isPlayer && this.landNotice <= 0) {
          this.landNotice = 3;
          this.game.hud.message("已着陆", "按住 W 加速并拉杆抬头可再次起飞；滑行到指挥点可补给", "info", 2600);
          this.game.audio.hit(false);
        }
      } else {
        this.position.y = groundNow + clearance;
        this.destroy(this.damage.lastAttacker);
        return;
      }
    }
    this.landNotice = Math.max(0, this.landNotice - dt);
    if (this.position.y > 650) this.position.y = 650;

    // Propeller.
    if (this.refs?.propGroup && !this.engineOut) {
      this.refs.propGroup.rotation.z += (12 + this.speed * 0.25) * dt * 3;
      if (this.refs.blur) this.refs.blur.material.opacity = 0.04 + this.throttle * 0.05;
    } else if (this.refs?.blur) {
      this.refs.blur.material.opacity = 0;
    }

    // G-load approximation for the HUD / audio.
    const gTarget = 1 + Math.abs(this.angular.x) * this.speed / 9.81 * 2.4;
    this.gLoad = damp(this.gLoad, clamp(gTarget, -3, this.aoaLimiter ? 11 : 15), 5, dt);
    this.vaporCone?.update(dt);
    this._updateControlSurfaces(dt, controls);

    // Weapons.
    this.gunTimer -= dt;
    this.bombCooldown -= dt;
    this.missileCooldown = Math.max(0, this.missileCooldown - dt);
    this.flareTimer = Math.max(0, this.flareTimer - dt);
    if (this.hasMissiles) this.updateLockTarget();
    if (controls.fire) {
      if (this.gunTimer <= 0 && this.ammo > 0) this._fireGuns();
      this._wasFiring = true;
    } else {
      this._wasFiring = false;
    }
    if (controls.bomb && this.bombCooldown <= 0) {
      if (this.nukes > 0) this.dropNuke();
      else if (this.bombs > 0) this.dropBomb();
    }
    if (controls.fireMissile) this.fireMissile();

    if (this.refs?.afterburners && this.engineOut) {
      for (const ab of this.refs.afterburners) (ab.group || ab).visible = false;
    } else if (this.refs?.afterburners) {
      // heat = military range, boost = the extra Shift band above 100%.
      const heat = clamp((this.throttle - 0.1) / 0.9, 0, 1);
      const boost = clamp((this.throttle - 1) / 0.3, 0, 1);
      const plumeLength = 1.0 + heat * 2.2 + boost * 5.4;
      for (const ab of this.refs.afterburners) {
        if (ab.isMesh) {
          // Procedural jets still use the old cone meshes.
          ab.material.opacity = 0.03 + heat * 0.3 + boost * 0.45;
          ab.scale.set(0.7 + heat * 0.3 + boost * 0.2, 0.5 + heat * 0.5 + boost * 1.8, 0.7 + heat * 0.3 + boost * 0.2);
          continue;
        }
        const u = ab.uniforms;
        ab.group.scale.z = plumeLength;
        u.uIntensity.value = 0.14 + heat * 0.2 + boost * 0.4;
        u.uBoost.value = boost;
        u.uTime.value = this.time;
        if (ab.core) {
          ab.core.material.opacity = heat * 0.12 + boost * 0.45;
        }
        if (ab.glow) ab.glow.material.opacity = 0.1 + heat * 0.2 + boost * 0.5;
        if (ab.rings) {
          ab.rings.visible = boost > 0.05;
          if (ab.rings.visible) {
            ab.rings.children.forEach((ring, i) => {
              ring.material.opacity = boost * Math.max(0, 0.42 - i * 0.09);
            });
          }
        }
      }
    }

    // Damage smoke from a damaged engine.
    if (dmg.modules.engine < 65 && Math.random() < dt * 8) {
      const nose = this.forward(new THREE.Vector3()).multiplyScalar(3.2).add(this.position);
      this.game.effects.damageSmoke(nose, 0.55);
    }
  }

  /* --------------------- animated control surfaces / bay ------------------ */

  /** G: 格斗模式 — open side bays, extend the PL-10s, then close the doors around them. */
  toggleDogfightMode() {
    const on = !this.dogfight;
    this.dogfight = on;
    this.dogfightT = 0;
    this.sideBayHold = true;
    this.sideExtendTarget = on ? 1 : 0;
    if (this.isPlayer) {
      this.game.hud.message(on ? "格斗模式 · 侧弹舱" : "退出格斗模式",
        on ? "侧舱门打开 → 伸出 PL-10 → 舱门收起；再按 G 收回" : "PL-10 收回侧弹舱", "info", 1900);
    }
    this.game.audio?.ui?.();
    return on;
  }

  _updateControlSurfaces(dt, controls = {}) {
    const cs = this.refs?.controls;
    const doors = this.refs?.bayDoors;
    if (cs && Object.keys(cs).length) {
      const pitchDemand = clamp(-(this.angular.x || 0) * 0.7, -1, 1);
      const rollDemand = clamp((controls.roll || 0) * 0.8 + (this.angular.z || 0) * 0.25, -1, 1);
      const yawDemand = clamp((this.angular.y || 0) * 1.4 + (controls.yaw || 0), -1, 1);
      const k = 1 - Math.exp(-dt * 12);
      this.cs.pitch += (pitchDemand - this.cs.pitch) * k;
      this.cs.roll += (rollDemand - this.cs.roll) * k;
      this.cs.yaw += (yawDemand - this.cs.yaw) * k;
      if (cs.canardL) cs.canardL.rotation.x = this.cs.pitch * 0.34;
      if (cs.canardR) cs.canardR.rotation.x = this.cs.pitch * 0.34;
      if (cs.flaperonL) cs.flaperonL.rotation.x = clamp(this.cs.roll * 0.30 + this.cs.pitch * 0.20, -0.5, 0.5);
      if (cs.flaperonR) cs.flaperonR.rotation.x = clamp(-this.cs.roll * 0.30 + this.cs.pitch * 0.20, -0.5, 0.5);
      if (cs.finL) cs.finL.rotation.y = this.cs.yaw * 0.35;
      if (cs.finR) cs.finR.rotation.y = this.cs.yaw * 0.35;
    }
    if (doors) {
      // Double-folding main bay: the outer leaf swings down from the belly
      // hinge and the inner leaf folds back around the split line (both sides).
      this.bayTimer = Math.max(0, (this.bayTimer || 0) - dt);
      // Reference rig: j20_main_phase advances towards p_bomb_hatch at a
      // clamped 1.2 per second. The outer doors follow the phase directly;
      // the inner leaves stay straight until 0.4, then fold for the last 0.6.
      const target = this.bayTimer > 0 ? 1 : 0;
      const step = J20_BAY_PHASE_RATE * dt;
      this.bayPhase = clamp((this.bayPhase || 0) + clamp(target - (this.bayPhase || 0), -step, step), 0, 1);
      const p = this.bayPhase;
      const a = p * J20_BAY_OUTER_RAD;
      const b = clamp((p - 0.4) / 0.6, 0, 1) * J20_BAY_INNER_RAD;
      this.bayAngle = a;
      if (doors.leftOuter) doors.leftOuter.rotation.z = -a;
      if (doors.rightOuter) doors.rightOuter.rotation.z = a;
      // inner leaf folds the OPPOSITE way back against the outer leaf (bi-fold).
      if (doors.leftInner) doors.leftInner.rotation.z = b;
      if (doors.rightInner) doors.rightInner.rotation.z = -b;
    }
    const sideDoors = this.refs?.sideBayDoors;
    if (sideDoors) {
      // Dogfight sequence: hold the flank doors open while the PL-10s slide
      // out, then close the doors around the extended rails.
      if (this.sideBayHold) {
        this.dogfightT = (this.dogfightT || 0) + dt;
        this.sideBayTimerL = Math.max(this.sideBayTimerL || 0, 0.2);
        this.sideBayTimerR = Math.max(this.sideBayTimerR || 0, 0.2);
        if (this.dogfightT > (this.sideExtendTarget > 0 ? 0.95 : 0.75)) this.sideBayHold = false;
      }
      this.sideBayTimerL = Math.max(0, (this.sideBayTimerL || 0) - dt);
      this.sideBayTimerR = Math.max(0, (this.sideBayTimerR || 0) - dt);
      const tl = this.sideBayTimerL > 0 ? J20_SIDE_BAY_RAD : 0;
      const tr = this.sideBayTimerR > 0 ? J20_SIDE_BAY_RAD : 0;
      this.sideBayAngleL += (tl - (this.sideBayAngleL || 0)) * (1 - Math.exp(-dt * 9));
      this.sideBayAngleR += (tr - (this.sideBayAngleR || 0)) * (1 - Math.exp(-dt * 9));
      if (sideDoors.left) sideDoors.left.rotation.z = -this.sideBayAngleL;
      if (sideDoors.right) sideDoors.right.rotation.z = this.sideBayAngleR;

      // PL-10 extension rail: slide the real missile models out through the
      // open flank doors, then the doors close around them.
      this.sideExtend += ((this.sideExtendTarget || 0) - this.sideExtend) * (1 - Math.exp(-dt * 7));
      const smg = this.model.getObjectByName("j20-sidebay-missiles");
      if (smg) for (const m of smg.children) {
        const bx = m.userData.sideBayX ?? m.position.x;
        m.position.x = bx + Math.sign(bx) * 1.0 * this.sideExtend;
      }
    }
  }

  /* ------------------------- post-stall manoeuvres ------------------------ */

  _enterPostStall() {
    const f = this.forward(new THREE.Vector3());
    this.postStall = true;
    this.psTime = 0;
    this.psPhase = 0;
    this.psMode = "pendulum";
    this.psRollInput = 0;
    this.psPitch = Math.asin(clamp(f.y, -1, 1));
    this.psYaw = Math.atan2(f.x, f.z);
    this.psRoll = this.bankAngle;
    this.psVel.copy(f).multiplyScalar(this.speed);
    this.stalled = true;
    this.sinkRate = 0;
    if (this.isPlayer) {
      this.game.hud.message("失速 · 气流分离", "A/D 落叶飘 · 推杆对准气流并加速才能改出", "warn", 2400);
    }
  }

  _exitPostStall(reason = "") {
    if (!this.postStall) return;
    const fallingSpeed = Math.max(0, -this.psVel.y);
    this.postStall = false;
    const f = this.forward(new THREE.Vector3());
    const p = this.def.plane;
    this.speed = Math.max(this.speed, p.minSpeed * 0.85);
    this.velocity.copy(f).multiplyScalar(this.speed);
    this.sinkRate = clamp(fallingSpeed, 0, 60);
    this.stalled = false;
    this.alpha = 0;
    this.attackAngle = 0;
    this.bankHold = this.bankAngle;
    this.angular.set(0, 0, 0);
    if (this.isPlayer) this.game.hud.message("改出失速", reason || "恢复飞行", "info", 1600);
  }

  /**
   * Post-stall (departed) flight.  The nose is no longer attached to the mouse
   * guide: the airframe is ballistically falling and oscillating.
   *   - no roll input  -> 钟摆 (pendulum): pitch swings up and down
   *   - A/D held       -> 落叶飘 (falling leaf): nose high, wings rock sideways
   * Exit with Ctrl+U (limiter back on) or push the guide below the horizon.
   */
  _updatePostStall(dt, controls = {}) {
    const p = this.def.plane;
    this.psTime += dt;

    this._updateThrottle(dt, controls);

    const rollInput = clamp(controls.roll || 0, -1, 1);
    this.psRollInput = damp(this.psRollInput, rollInput, 6, dt);
    this.psMode = Math.abs(this.psRollInput) > 0.15 ? "leaf" : "pendulum";
    const omega = this.psMode === "leaf" ? 2.4 : 1.45;
    this.psPhase += dt * omega;

    // Control authority fades with dynamic pressure: at near-zero airspeed
    // pushing the stick barely moves the nose, so "push forward" is NOT a
    // guaranteed recovery.  The guide below the nose is the pilot's push.
    const fPrev = this.forward(this._psF);
    const push = this.guideDir ? clamp((this.guideDir.y - fPrev.y) * 2.2, -1, 1) : 0;
    const authority = clamp(this.speed / (p.minSpeed * 0.8), 0.12, 1.0);

    let targetPitch, targetRoll;
    if (this.psMode === "leaf") {
      const dir = this.psRollInput >= 0 ? 1 : -1;
      targetPitch = 1.10;                                   // nose high (~63 deg)
      targetRoll = dir * (0.74 * Math.sin(this.psPhase) + 0.16);
    } else {
      const mean = 0.72, amp = 0.70;                        // pitch 1..81 deg swing
      targetPitch = mean + amp * Math.cos(this.psPhase);
      targetRoll = 0.26 * Math.sin(this.psPhase * 0.8);
    }
    // Pushing forward (guide below the nose) commands nose-down attitude.
    targetPitch += push * 1.25 * authority;
    const lambda = 2.8;
    this.psPitch += (targetPitch - this.psPitch) * (1 - Math.exp(-lambda * dt));
    this.psRoll += (targetRoll - this.psRoll) * (1 - Math.exp(-lambda * dt));
    if (this.psMode === "leaf") this.psYaw += Math.sin(this.psPhase * 0.5) * dt * 0.55;

    // Orientation from yaw/pitch (nose up) + roll about the longitudinal axis.
    const cp = Math.cos(this.psPitch), sp = Math.sin(this.psPitch);
    const f = this._psF.set(Math.sin(this.psYaw) * cp, sp, Math.cos(this.psYaw) * cp);
    const r0 = this._psR0.set(f.z, 0, -f.x);
    if (r0.lengthSq() < 1e-5) r0.set(1, 0, 0); else r0.normalize();
    const u0 = this._psU0.crossVectors(f, r0).normalize();
    const cr = Math.cos(this.psRoll), sr = Math.sin(this.psRoll);
    this._psRight.copy(r0).multiplyScalar(cr).addScaledVector(u0, sr);
    this._psUp.copy(u0).multiplyScalar(cr).addScaledVector(r0, -sr);
    this._psM4.makeBasis(this._psRight, this._psUp, f);
    this.object.quaternion.setFromRotationMatrix(this._psM4);

    // Ballistic motion: gravity + drag + a little engine thrust.
    this.psVel.y -= GRAVITY * dt;
    this.psVel.multiplyScalar(Math.exp(-0.24 * dt));
    if (!this.engineOut && this.throttle > 0.05) this.psVel.addScaledVector(f, this.throttle * 16.0 * dt);
    this.position.addScaledVector(this.psVel, dt);
    this.velocity.copy(this.psVel);
    this.speed = this.psVel.length();
    this.gLoad = damp(this.gLoad, 1.0, 2, dt);

    this.gunTimer -= dt;
    this.missileCooldown = Math.max(0, this.missileCooldown - dt);
    this.flareTimer = Math.max(0, this.flareTimer - dt);

    const ground = this.game.world.heightAt(this.position.x, this.position.z);
    this.agl = this.position.y - ground;
    const overWater = this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false;
    this.groundWarning = !overWater && this.agl < 120;
    if (this.position.y <= ground + 2.0) {
      if (overWater) {
        this._ditchWater(this.damage.lastAttacker);
        return;
      }
      this.position.y = ground + 2.0;
      this.destroy(this.damage.lastAttacker);
      return;
    }
    this._updateControlSurfaces(dt, controls);

    // Flow re-attachment: the nose must actually line up with the velocity
    // vector with enough airspeed while the pilot is pushing (unloading).
    // Without that the aircraft stays departed (pendulum / falling leaf) all
    // the way down.  Low dynamic pressure means pushing may not be enough.
    const vLen = this.psVel.length();
    if (vLen > 1) {
      const vdir = this._psVelCopy || (this._psVelCopy = new THREE.Vector3());
      vdir.copy(this.psVel).divideScalar(vLen);
      this.attackAngle = Math.acos(clamp(f.dot(vdir), -1, 1));
      if (push < -0.15 && this.psTime > 0.35 && this.attackAngle < 0.30 && vLen > p.minSpeed * 0.70) {
        this._exitPostStall("气流重新附着");
      }
    }
  }

  /* ----------------------- severable airframe / debris --------------------- */

  _ensureAirframeParts() {
    if (this._airframePartsReady) return;
    this._airframePartsReady = true;
    try {
      this.airframeParts = splitAircraftParts(this);
    } catch (err) {
      console.warn("[IRON THUNDER] aircraft part split failed:", err);
      this.airframeParts = null;
    }
    if (this.airframeParts) {
      // Slightly weaken control authority of a partially severed airframe.
      // (Flight model already penalises missing wing modules.)
    }
  }

  /**
   * WT GLB fighters can have hundreds of thousands of triangles; a first
   * synchronous airframe cut of the imported Su-35 was measured at ~2.6 s,
   * which froze the whole match before the kill prompt could paint. Keep the
   * detailed model for flight, but swap to the lightweight procedural
   * airframe when a cut/death actually needs severable geometry.
   */
  _prepareLightweightAirframe() {
    if (!this.model?.userData?.imported || this._airframePartsReady) return false;
    const replacement = buildVehicleModel(this.def, { procedural: true });
    if (!replacement) return false;
    if (this.model.parent) this.model.parent.remove(this.model);
    this.model = replacement;
    this.object.add(replacement);
    this.refs = replacement.userData?.refs || {};
    this.stations = [];
    this.airframeParts = null;
    this._airframePartsReady = false;
    return true;
  }

  /**
   * Centroid of a severed part's root cross-section (the face that was attached
   * to the fuselage), in plane-local coordinates.  Used as the burning stump
   * location so smoke only rises from the cut edge, not the whole airframe.
   */
  _cutFaceLocal(group, key) {
    const inv = new THREE.Matrix4().copy(this.object.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const pts = [];
    group.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      m.multiplyMatrices(inv, o.matrixWorld);
      const pos = o.geometry.attributes.position;
      const idx = o.geometry.index;
      // IMPORTANT: split parts share the full 3004-vertex position buffer and
      // only differ by their index range — sample the indexed vertices, not
      // every vertex in the buffer (that would sample the whole aircraft).
      if (idx) {
        const step = Math.max(1, Math.floor(idx.count / 3 / 400) * 3);
        for (let i = 0; i < idx.count; i += step) {
          pts.push(v.fromBufferAttribute(pos, idx.getX(i)).applyMatrix4(m).clone());
        }
      } else {
        const step = Math.max(1, Math.floor(pos.count / 400));
        for (let i = 0; i < pos.count; i += step) {
          pts.push(v.fromBufferAttribute(pos, i).applyMatrix4(m).clone());
        }
      }
    });
    if (!pts.length) return new THREE.Vector3(0, 0, 0);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    let band;
    if (key === "wingLeft") {
      // Innermost 12% of the left wing (closest to the fuselage = largest x).
      const cut = maxX - (maxX - minX) * 0.12;
      band = pts.filter(p => p.x >= cut);
    } else if (key === "wingRight") {
      const cut = minX + (maxX - minX) * 0.12;
      band = pts.filter(p => p.x <= cut);
    } else {
      // Tail: leading edge of the severed tail section = largest z.
      const cut = maxZ - (maxZ - minZ) * 0.12;
      band = pts.filter(p => p.z >= cut);
    }
    if (!band.length) band = pts;
    const c = new THREE.Vector3();
    for (const p of band) c.add(p);
    return c.multiplyScalar(1 / band.length);
  }

  /**
   * Area-weighted emitter positions spread over exposed cap triangles.
   * `planeId` selects the body-side cut face (left/right/tail); omitting it
   * collects every cut face carried by a detached group.
   */
  _sectionEmitterPoints(groups, planeId = null, maxPoints = 12) {
    const triangles = [];
    let totalArea = 0;
    this.object.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(this.object.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (const root of groups) {
      if (!root) continue;
      root.traverse(o => {
        if (!o.isMesh || !o.userData.cutCap) return;
        if (planeId && o.userData.cutPlane !== planeId) return;
        const geo = o.geometry, pa = geo?.attributes?.position, idx = geo?.index;
        if (!pa || !idx) return;
        m.multiplyMatrices(inv, o.matrixWorld);
        for (let i = 0; i + 2 < idx.count; i += 3) {
          a.fromBufferAttribute(pa, idx.getX(i)).applyMatrix4(m);
          b.fromBufferAttribute(pa, idx.getX(i + 1)).applyMatrix4(m);
          c.fromBufferAttribute(pa, idx.getX(i + 2)).applyMatrix4(m);
          const area = b.clone().sub(a).cross(c.clone().sub(a)).length() * 0.5;
          if (area <= 1e-7) continue;
          totalArea += area;
          triangles.push({ a: a.clone(), b: b.clone(), c: c.clone(), area });
        }
      });
    }
    if (!triangles.length || totalArea <= 0) return [];
    // Roughly one emitter per 0.16 m², clamped so even a thin wing section gets
    // several streams and a large tail cross-section remains bounded.
    const count = clamp(Math.ceil(totalArea / 0.16), 4, maxPoints);
    const points = [];
    for (let i = 0; i < count; i++) {
      const target = totalArea * (i + Math.random()) / count;
      let sum = 0, tri = triangles[triangles.length - 1];
      for (const t of triangles) {
        sum += t.area;
        if (sum >= target) { tri = t; break; }
      }
      // Uniform point in triangle (square-root barycentric distribution).
      const u = Math.sqrt(Math.random()), v = Math.random();
      points.push(new THREE.Vector3()
        .addScaledVector(tri.a, 1 - u)
        .addScaledVector(tri.b, u * (1 - v))
        .addScaledVector(tri.c, u * v));
    }
    return points;
  }

  /** Detach one airframe part as physics debris (it explodes when it lands). */
  _severPart(key) {
    if (key !== "wingLeft" && key !== "wingRight" && key !== "tail") return false;
    if (this._severed[key]) return false;
    this._ensureAirframeParts();
    const parts = this.airframeParts;
    if (!parts || !parts[key]) return false;
    const group = parts[key];
    parts[key] = null;
    this._severed[key] = true;

    if (key === "wingLeft" || key === "wingRight") {
      const sign = key === "wingLeft" ? -1 : 1;
      for (const st of this.stations || []) {
        if (st.view?.group && st.mount && Math.sign(st.mount.x) === sign) st.view.group.visible = false;
      }
      this.damage.modules[key === "wingLeft" ? "wingLeft" : "wingRight"] = 0;
    } else {
      this.damage.modules.rudder = 0;
      // The tail carries the engines/exhausts: losing it kills thrust at once.
      // Keep the wings flying as a glider, but no throttle or afterburner can
      // be used again for this airframe.
      this.engineOut = true;
      this.throttle = 0;
      this.damage.modules.engine = 0;
      for (const ab of this.refs?.afterburners || []) (ab.group || ab).visible = false;
      if (this.refs?.blur) this.refs.blur.material.opacity = 0;
    }

    const out = new THREE.Vector3(key === "wingLeft" ? -1 : key === "wingRight" ? 1 : 0, key === "tail" ? -0.15 : 0.12, key === "tail" ? -0.7 : -0.25);
    out.applyQuaternion(this.object.quaternion).normalize();
    const baseVelocity = this.alive ? this.velocity : this.crashVel;
    const vel = baseVelocity.clone()
      .addScaledVector(out, key === "tail" ? 19 : 26)
      .add(new THREE.Vector3(randomRange(-2, 2), randomRange(0, 3), randomRange(-2, 2)));
    // The exposed body-side cut face burns as a whole, not from one centre
    // point. Sample the actual cap triangles of the remaining airframe.
    this.object.updateMatrixWorld(true);
    const cutPlane = key === "wingLeft" ? "left" : key === "wingRight" ? "right" : "tail";
    const bodyPoints = this._sectionEmitterPoints(Object.values(parts), cutPlane, key === "tail" ? 18 : 14);
    const fallbackLocal = this._cutFaceLocal(group, key);
    if (!bodyPoints.length) bodyPoints.push(fallbackLocal.clone());
    const stumpLocal = bodyPoints.reduce((sum, p) => sum.add(p), new THREE.Vector3()).multiplyScalar(1 / bodyPoints.length);
    // Detached pieces also emit along every exposed face they carry with them.
    const debrisFaceLocal = this._sectionEmitterPoints([group], null, 14);
    const debrisSmokePoints = debrisFaceLocal.map(p => p.clone().applyMatrix4(this.object.matrixWorld));
    const bodySmokePoints = bodyPoints.map(p => p.clone().applyMatrix4(this.object.matrixWorld));
    this.game.spawnAircraftDebris(group, vel, { owner: this, kind: key, smokePoints: debrisSmokePoints });
    this.burnStumps.push({ local: stumpLocal, points: bodyPoints, t: 10, acc: 0.035, cursor: 0 });
    if (this.burnStumps.length > 6) this.burnStumps.shift();
    for (const worldPos of bodySmokePoints) {
      this.game.effects.breakSmoke(worldPos, 1.0 + Math.random() * 0.25);
      if (Math.random() < 0.35) this.game.effects.fire(worldPos, 1.0 + Math.random() * 0.3);
    }
    if (this.isPlayer) {
      const overSea = this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false;
      this.game.hud.message(key === "tail" ? "尾段断裂 · 发动机熄火" : "机翼断裂",
        key === "tail"
          ? (overSea ? "推力丧失 · 入水将沉没" : "推力丧失 · 保持滑翔或迫降")
          : (overSea ? "残片坠海 · 将会沉没" : "残片坠落 · 落地二次爆炸"), "warn", 2200);
    }
    return true;
  }

  /** Called from a hit: sever the part(s) that were struck. */
  _severFromHit(zone, local, damage) {
    const keys = [];
    if (zone === "wing") {
      keys.push(local && local.x < 0 ? "wingLeft" : "wingRight");
    } else if (zone === "tail") {
      keys.push("tail");
    } else if (zone === "engine") {
      if (damage >= 25) keys.push(local && local.x < 0 ? "wingLeft" : "wingRight");
    } else if (zone === "fuselage" && damage >= 28) {
      keys.push("wingLeft", "wingRight", "tail");
    }
    if (!keys.length) return;
    // Do this before _ensureAirframeParts so a heavy imported model is never
    // synchronously cut on the frame of a hit.
    this._prepareLightweightAirframe();
    this._ensureAirframeParts();
    if (!this.airframeParts) return;
    for (const key of keys) this._severPart(key);
  }

  _severAll() {
    this._ensureAirframeParts();
    this._severPart("wingLeft");
    this._severPart("wingRight");
    this._severPart("tail");
  }

  receiveBlast(distance, radius, damage, source) {
    if (!this.alive || distance > radius) return;
    const res = this.damage.applyBlast(distance, radius, damage, source);
    this.lastAttacker = source;
    if (res.damage > 0) {
      this.game.effects.impact(this.getCenter(new THREE.Vector3()), new THREE.Vector3(0, 1, 0), "ground");
      // A fatal hit will sever everything from _updateCrash a few milliseconds
      // later. Building/cutting the whole airframe here would block the kill
      // notification behind that geometry work, so leave it to the crash step.
      if (!res.destroyed && res.damage >= 10) {
        const cutWing = Math.random() < 0.75;
        const cutTail = Math.random() < 0.55;
        if (cutWing || cutTail) {
          // Only pay for severable geometry when a cut is actually happening.
          this._prepareLightweightAirframe();
          this._ensureAirframeParts();
          if (this.airframeParts) {
            if (cutWing) this._severPart(Math.random() < 0.5 ? "wingLeft" : "wingRight");
            if (cutTail) this._severPart("tail");
          }
        }
      }
    }
    if (res.destroyed) this.destroy(source);
  }

  destroy(attacker = null) {
    if (!this.alive) return;
    this.pendingMainLaunch = null;
    this.postStall = false;
    this.crashImpactDone = false;
    for (const ab of this.refs?.afterburners || []) (ab.group || ab).visible = false;
    if (this.vaporCone?.mesh) this.vaporCone.mesh.visible = false;
    super.destroy(attacker);
    this.crashVel.y = Math.min(this.crashVel.y, 0);
    this.game.effects.airBurst(this.position, this.crashVel);
  }

  _updateBurnStumps(dt) {
    if (!this.burnStumps?.length) return;
    this.object.updateMatrixWorld();
    const pos = new THREE.Vector3();
    for (let i = this.burnStumps.length - 1; i >= 0; i--) {
      const st = this.burnStumps[i];
      st.t -= dt;
      if (st.t <= 0) { this.burnStumps.splice(i, 1); continue; }
      st.acc -= dt;
      if (st.acc <= 0) {
        st.acc = 0.045;
        const points = st.points?.length ? st.points : [st.local];
        st.cursor = ((st.cursor || 0) + 1) % points.length;
        pos.copy(points[st.cursor]).applyMatrix4(this.object.matrixWorld);
        this.game.effects.breakSmoke(pos, 0.9 + Math.random() * 0.2);
        if (Math.random() < 0.18) this.game.effects.fire(pos, 0.95 + Math.random() * 0.25);
      }
    }
  }

  /**
   * An aircraft that is still alive reaches the sea surface. This is a
   * ditching, not a ground crash: record the loss, splash, then sink without
   * the vehicle-explosion fireball that the generic destroy() path emits.
   */
  _ditchWater(attacker = null) {
    if (!this.alive) return;
    const impactSpeed = Math.abs(this.velocity?.y || 0);
    this.landed = false;
    this.pendingMainLaunch = null;
    this.postStall = false;
    this.alive = false;
    this.deathTime = 0;
    this.damage.destroyed = true;
    this.lastAttacker = attacker;
    this.engineOut = true;
    this.throttle = 0;
    for (const ab of this.refs?.afterburners || []) (ab.group || ab).visible = false;
    if (this.vaporCone?.mesh) this.vaporCone.mesh.visible = false;
    this.crashTimer = 0;
    this.game.onVehicleDestroyed(this, attacker);
    const point = this.position.clone();
    point.y = 0.06;
    this._beginWaterSink(
      point,
      clamp(0.85 + (this.def.plane.length || 10) / 28, 0.95, 2.1),
      impactSpeed
    );
  }

  /** Start the common splash + sinking state for ditching or wreck entry. */
  _beginWaterSink(point, scale = 1.5, impactSpeed = 0) {
    this.crashImpactDone = true;
    this.crashVel.set(0, 0, 0);
    this.burnStumps.length = 0;
    if (this.damage) this.damage.fire = false;
    this.sinking = true;
    this.sinkDone = false;
    this.sinkTime = 0;
    this.sinkSpeed = 1.15;
    const splashPoint = point.clone();
    splashPoint.y = 0.06;
    this.game.effects.waterSplash(splashPoint, scale, impactSpeed);
    this.game.audio.splash?.(this.isPlayer ? 0.85 : 0.5);
    if (this.isPlayer) {
      this.game.hud.message("坠海", "机体失去浮力 · 正在沉没", "warn", 3000);
    }
  }

  _updateSinking(dt) {
    this.sinkTime += dt;
    // Ballast/fill slow the descent slightly instead of accelerating like a
    // rock. The opaque sea surface hides the wreck as it goes under.
    this.sinkSpeed = Math.min(3.8, this.sinkSpeed + dt * 0.55);
    this.position.y -= this.sinkSpeed * dt;
    this.object.rotation.x += dt * 0.055;
    this.object.rotation.z += dt * 0.032;
    if (this.sinkTime > 8 || this.position.y < -10) {
      this.sinking = false;
      this.sinkDone = true;
      this.object.visible = false;
    }
  }

  _updateCrash(dt) {
    if (this.sinking) { this._updateSinking(dt); return; }
    if (this.crashImpactDone) return;
    this.crashTimer += dt;
    this.crashVel.y -= WRECK_GRAVITY * dt;
    this.position.addScaledVector(this.crashVel, dt);
    this.object.rotation.x += this.crashSpin.x * dt;
    this.object.rotation.y += this.crashSpin.y * dt;
    this.object.rotation.z += this.crashSpin.z * dt;
    const nose = this.forward(new THREE.Vector3()).multiplyScalar((this.def.plane.length || 10) * 0.48).add(this.position);
    const noseGround = this.game.world.heightAt(nose.x, nose.z);
    const ground = this.game.world.heightAt(this.position.x, this.position.z);
    const overWater = this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false;
    const noseHit = nose.y <= noseGround;
    const impact = noseHit || this.position.y <= ground + 0.8;
    if (!this.breakupDone && (this.crashTimer >= 0.12 || impact)) {
      this.breakupDone = true;
      this._severAll();
      for (const st of this.burnStumps) st.t = 14;
    }
    if (impact) {
      if (overWater) {
        const c = noseHit ? nose.clone() : this.position.clone();
        c.y = 0.06;
        this._beginWaterSink(
          c,
          clamp(1.0 + (this.def.plane.length || 10) / 30, 1.1, 2.2),
          Math.abs(this.crashVel.y)
        );
        return;
      }
      this.position.y += Math.max(ground + 0.8 - this.position.y, noseGround - nose.y);
      this.crashVel.set(0, 0, 0);
      this.crashImpactDone = true;
      const c = noseHit ? nose : this.position.clone();
      c.y = (noseHit ? noseGround : ground) + 1.2;
      this.game.effects.explosion(c, 2.5, true);
      this.game.audio.explosion(this.isPlayer ? 0.8 : 0.55);
      // The crashing aircraft owns this explosion, not whoever shot it down.
      // Passing lastAttacker here made a hit plane damage its own team while its
      // enemies took nothing (applyBlast skips the owner's team).
      this.game.applyBlast(c, 38, 480, this);
      this.game.effects._shake = Math.max(this.game.effects._shake || 0, 1.2);
    }
    // Smoke & flame now come from the severed cross-sections recorded in
    // burnStumps (see _updateBurnStumps), not from the whole airframe centre.
  }

  _fireGuns() {
    const p = this.def.plane;
    this.gunTimer = 1 / p.fireRate;
    this.ammo = Math.max(0, this.ammo - 1);
    this.gunSide = 1 - this.gunSide;
    const side = this.gunSide === 0 ? -1 : 1;
    const local = new THREE.Vector3(side * 1.9, -0.15, 0.55);
    const origin = local.clone().applyQuaternion(this.object.quaternion).add(this.position);

    let target;
    if (this.aimPoint && this.position.distanceTo(this.aimPoint) < 950) {
      target = this.aimPoint.clone();
    } else {
      target = this.position.clone().addScaledVector(this.forward(_forward), 420);
    }
    const dir = target.sub(origin).normalize();
    const spread = 0.0035 + (this.stalled ? 0.008 : 0);
    dir.x += randomRange(-spread, spread);
    dir.y += randomRange(-spread, spread);
    dir.z += randomRange(-spread, spread);
    dir.normalize();

    this.game.spawnBullet(this, origin, dir, {
      velocity: p.gunVelocity,
      damage: p.gunDamage,
      penetration: p.gunPen,
      caliber: p.gunCaliber,
      type: "MG"
    });
    this.game.effects.muzzleFlash(origin, dir, p.gunCaliber > 15 ? 0.5 : 0.28);
    if (this.isPlayer && Math.random() < 0.34) {
      this.game.audio.shot(p.gunCaliber, 0.65);
    }
  }

  dropNuke() {
    if (this.nukes <= 0) return false;
    if (!this.game.nukeAuthorized(this)) {
      if (this.isPlayer) this.game.hud.message("核弹未授权", `需要 ${this.game.NUKE_COST} 分奖励分`, "warn", 1800);
      return false;
    }
    this.nukes--;
    this.bombCooldown = 2.5;
    const forward = this.forward(new THREE.Vector3());
    const origin = this.position.clone().addScaledVector(forward, 2.5);
    origin.y -= 0.6;
    this.game.spawnNuke(this, origin, this.velocity.clone());
    if (this.isPlayer) {
      this.game.hud.message("战术核弹已投放", "立即脱离爆炸范围！", "warn", 3000);
      this.game.audio?.warning?.();
    }
    return true;
  }

  dropBomb() {
    this.bayTimer = 1.2;
    this.bombs--;
    this.bombCooldown = 0.9;
    const p = this.def.plane;
    const origin = this.position.clone().add(new THREE.Vector3(0, -0.8, 0));
    const dir = new THREE.Vector3(0, -1, 0).addScaledVector(this.forward(_forward), 0.18).normalize();
    this.game.spawnBomb(this, origin, dir, {
      velocity: this.speed * 0.45,
      radius: p.bombRadius,
      damage: p.bombDamage,
      name: p.bombName
    });
    if (this.refs?.bombs?.[this.bombs]) {
      this.refs.bombs[this.bombs].visible = false;
    }
    this.game.audio.ui();
    this.game.hud.message(`已投下 ${p.bombName}`, "warn", 1.2);
  }

  resolveProjectile(projectile, worldPoint, worldDir) {
    if (!this.alive) return null;
    this.object.updateMatrixWorld();
    const local = this.object.worldToLocal(worldPoint.clone());
    let zone = "fuselage";
    if (Math.abs(local.x) > 1.25) zone = "wing";
    else if (local.z > 1.3) zone = "engine";
    else if (local.z < -2.4) zone = "tail";
    const damage = Math.max(projectile.damage, 8);
    const result = this.damage.applyPenetration(zone, damage, projectile.owner);
    // On a fatal hit, defer the heavy airframe cut to the crash step so the
    // kill prompt is not blocked behind it.
    if (!result.destroyed) {
      try { this._severFromHit(zone, local, damage); } catch (err) { console.warn("[IRON THUNDER] sever failed:", err); }
    }
    this.game.effects.impact(worldPoint, worldDir.clone().negate(), "metal");
    this.game.effects.sparks(worldPoint, 6, 0xffd28a);
    this.game.audio.hit(true);
    this.hitFlashTime = 0.12;
    if (result.destroyed) this.destroy(projectile.owner);
    return {
      hit: true, penetrated: true, ricochet: false, zone,
      damage: result.damage, module: result.module, crew: result.crew, destroyed: result.destroyed,
      effectiveArmor: Math.round(this.def.armor.hullFront)
    };
  }

  getZoneLabel(zone) {
    return { wing: "机翼", engine: "发动机", tail: "尾翼", fuselage: "机身" }[zone] || "机身";
  }
}
