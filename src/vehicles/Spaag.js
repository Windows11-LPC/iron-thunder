import * as THREE from "three";
import { Tank } from "./Tank.js";
import { MISSILES } from "../data/vehicles.js";

/*
 * Wheeled SAM carrier (HQ-19).  Reuses the tank chassis/turret machinery for
 * movement and aiming, but the weapon is a radar-guided surface-to-air missile
 * instead of a shell: it auto-locks the nearest hostile aircraft and launches
 * when the player fires (AI copies fire by themselves).
 */
export class Spaag extends Tank {
  constructor(game, def, team, options = {}) {
    super(game, def, team, options);
    this.lockTarget = null;
    this.lockPing = 0;
    this.lockTime = 0;
  }

  _acquireAirTarget() {
    let best = null;
    let bestScore = Infinity;
    const radar = new THREE.Vector3(this.position.x, this.position.y + 3.5, this.position.z);
    for (const v of this.game.vehicles) {
      if (!v.alive || v.team === this.team || v.def.type !== "plane") continue;
      const d = this.position.distanceTo(v.position);
      // Low-observable airframes shrink the radar detection range.
      const stealth = v.stealth ?? v.def.plane?.stealth ?? 1;
      if (d > 1000 * stealth) continue;
      // Terrain masking: hugging a ridge or flying low breaks the radar lock.
      if (!this.game._lineOfSight(radar, v.position)) continue;
      if (d < bestScore) {
        bestScore = d;
        best = v;
      }
    }
    return best;
  }

  update(dt, controls = {}) {
    const target = this._acquireAirTarget();
    // Continuous radar lock time: switching/losing the target resets it, so
    // the AI SAM must hold a lock for 1.5 s before it may launch (the HUD shows
    // "雷达锁定" during this window, giving the player time to react).
    if (target && this.lockTarget === target) this.lockTime += dt;
    else this.lockTime = 0;
    this.lockTarget = target;
    if (target) this.setAimPoint(target.getCenter(new THREE.Vector3()));

    super.update(dt, controls);

    if (!this.isPlayer && this.alive && this.lockTarget && this.reload <= 0 && this.lockTime >= 1.5) {
      this.tryFire();
    }
  }

  tryFire() {
    const ammo = this.currentAmmo;
    if (!this.alive || this.reload > 0 || !this.damage.canFire || !ammo || ammo.count <= 0) return false;
    const target = this.lockTarget;
    if (!target?.alive) {
      if (this.isPlayer) this.game.hud.message("雷达无目标", "等待敌机进入包线", "warn", 900);
      return false;
    }

    ammo.count--;
    this.lockTime = 0; // next shot needs a fresh 1.5 s lock
    this.reload = this.def.gun.reload * this.damage.reloadFactor;
    this.recoil = 0.7;
    this.lastFireTime = this.time;

    const origin = this.muzzleWorld(new THREE.Vector3());
    this.game.spawnMissile(this, target, MISSILES.hq19, origin);
    this.game.effects.muzzleFlash(origin, this.barrelDirection(new THREE.Vector3()), 0.8);
    this.game.audio.shot(50, this.game.volumeAt(origin));

    if (this.isPlayer) {
      this.game.hud.message("HQ-19 发射", `锁定：${target.name}`, "info", 1200);
    }
    if (this.ammo <= 0) {
      this.game.hud.message("导弹耗尽", "返回出生点补给", "warn", 1800);
    }
    return true;
  }
}
