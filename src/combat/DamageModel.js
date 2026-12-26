import { clamp, randomRange, pick } from "../core/Utils.js";

const CREW_NAMES = {
  commander: "车长",
  gunner: "炮手",
  driver: "驾驶员",
  loader: "装填手",
  radio: "通讯员",
  pilot: "飞行员"
};

const MODULE_NAMES = {
  engine: "引擎",
  transmission: "传动",
  tracksLeft: "左履带",
  tracksRight: "右履带",
  gun: "火炮",
  turretDrive: "炮塔驱动",
  ammo: "弹药架",
  fuel: "油箱",
  wingLeft: "左翼",
  wingRight: "右翼",
  rudder: "尾翼"
};

/**
 * Modular damage model shared by tanks and aircraft. Gameplay systems query
 * factors (mobility, reload, traverse, accuracy) instead of reading raw HP.
 */
export class DamageModel {
  constructor(vehicle) {
    this.vehicle = vehicle;
    this.def = vehicle.def;
    this.isPlane = this.def.type === "plane";
    this.maxStructure = this.def.structure;
    this.structure = this.maxStructure;
    this.destroyed = false;
    this.fire = false;
    this.fireTimer = 0;
    this.fireDuration = 0;
    this.lastHit = null;
    this.lastAttacker = null;
    this.time = 0;

    this.crew = this.def.crew.map(id => ({
      id,
      name: CREW_NAMES[id] || id,
      hp: 100,
      alive: true
    }));

    this.modules = this.isPlane
      ? { engine: 100, wingLeft: 100, wingRight: 100, rudder: 100, fuel: 100 }
      : {
          engine: 100, transmission: 100,
          tracksLeft: 100, tracksRight: 100,
          gun: 100, turretDrive: 100,
          ammo: 100, fuel: 100
        };
  }

  get crewAlive() {
    return this.crew.filter(c => c.alive).length;
  }

  get structurePercent() {
    return clamp(this.structure / this.maxStructure * 100, 0, 100);
  }

  get mobilityFactor() {
    if (this.isPlane) {
      return clamp(0.5 + this.modules.engine / 200 - (100 - this.modules.wingLeft) / 500, 0.18, 1);
    }
    let f = 1;
    f *= 0.55 + this.modules.engine / 220;
    f *= 0.55 + this.modules.transmission / 220;
    const tracks = Math.min(this.modules.tracksLeft, this.modules.tracksRight);
    if (tracks <= 0) f *= 0.15;
    else if (tracks < 40) f *= 0.55;
    if (this.crew.find(c => c.id === "driver")?.alive === false) f *= 0.4;
    return clamp(f, 0.1, 1);
  }

  get traverseFactor() {
    if (this.isPlane) return 1;
    let f = 0.4 + this.modules.turretDrive / 170;
    if (this.crew.find(c => c.id === "gunner")?.alive === false) f *= 0.35;
    return clamp(f, 0.15, 1);
  }

  get reloadFactor() {
    if (this.isPlane) return 1;
    let f = 1;
    if (this.crew.find(c => c.id === "loader")?.alive === false) f *= 1.65;
    if (this.modules.gun < 35) f *= 1.4;
    return clamp(f, 1, 2.4);
  }

  get accuracyFactor() {
    if (this.isPlane) return this.modules.wingLeft < 30 || this.modules.wingRight < 30 ? 0.35 : 1;
    let f = 1;
    if (this.modules.gun < 50) f *= 0.55;
    if (this.modules.gun <= 0) f *= 0;
    if (this.crew.find(c => c.id === "gunner")?.alive === false) f *= 0.3;
    return f;
  }

  get canFire() {
    return !this.destroyed && this.modules.gun > 0 && this.crew.find(c => c.id === "gunner")?.alive !== false;
  }

  /** Choose a module to damage based on the hit compartment. */
  _chooseModule(zone) {
    if (this.isPlane) {
      if (zone === "engine") return pick(["engine", "engine", "fuel"]);
      if (zone === "wing") return pick(["wingLeft", "wingRight"]);
      if (zone === "tail") return "rudder";
      return pick(["engine", "wingLeft", "wingRight", "fuel"]);
    }
    const pools = {
      turret: ["turretDrive", "gun", "gun", "ammo", "turretDrive"],
      engine: ["engine", "engine", "fuel", "transmission"],
      tracks: ["tracksLeft", "tracksRight", "transmission"],
      hull: ["ammo", "engine", "transmission", "turretDrive"]
    };
    return pick(pools[zone] || pools.hull);
  }

  _chooseCrew(zone) {
    if (this.isPlane) return this.crew[0];
    const pools = {
      turret: ["gunner", "loader", "commander"],
      hull: ["driver", "gunner", "commander"],
      tracks: ["driver"],
      engine: ["driver"]
    };
    const ids = pools[zone] || pools.hull;
    return this.crew.find(c => ids.includes(c.id) && c.alive) || this.crew.find(c => c.alive);
  }

  _hurtModule(module, amount) {
    if (module in this.modules) {
      this.modules[module] = clamp(this.modules[module] - amount, 0, 100);
      return module;
    }
    return null;
  }

  _ignite() {
    if (this.fire || this.destroyed) return;
    this.fire = true;
    this.fireTimer = 0;
    this.fireDuration = randomRange(9, 18);
  }

  /**
   * Apply an armour-penetrating hit.
   * @param {string} zone tactical compartment: turret | hull | engine | tracks | wing | tail
   * @param {number} damage raw post-penetration damage
   */
  applyPenetration(zone, damage, source = null) {
    if (this.destroyed) return { destroyed: true };
    this.lastAttacker = source;
    let dmg = damage * randomRange(0.86, 1.14);
    this.structure -= dmg;

    let moduleHit = null;
    let crewHit = null;

    if (this.isPlane) {
      moduleHit = this._hurtModule(this._chooseModule(zone), randomRange(30, 70));
      if (Math.random() < 0.22) {
        const pilot = this.crew[0];
        pilot.hp -= randomRange(40, 90);
        if (pilot.hp <= 0) pilot.alive = false;
        crewHit = pilot.name;
      }
      if (Math.random() < 0.18) this._ignite();
    } else {
      moduleHit = this._hurtModule(this._chooseModule(zone), randomRange(28, 65));
      if (Math.random() < 0.38) {
        const c = this._chooseCrew(zone);
        if (c) {
          c.hp -= randomRange(45, 115);
          if (c.hp <= 0) { c.hp = 0; c.alive = false; }
          crewHit = c.name;
        }
      }
      if (moduleHit === "ammo" && this.modules.ammo <= 15 && Math.random() < 0.32) {
        this.structure -= 500;
      }
      if (this.modules.engine <= 10 || this.modules.fuel <= 20) {
        if (Math.random() < 0.34) this._ignite();
      }
    }

    const result = {
      destroyed: false,
      module: moduleHit ? MODULE_NAMES[moduleHit] : null,
      moduleKey: moduleHit,
      crew: crewHit,
      damage: Math.round(dmg),
      fire: this.fire
    };

    if (this.structure <= 0 || this.crewAlive <= (this.isPlane ? 0 : 1)) {
      this.structure = Math.min(0, this.structure);
      this.destroyed = true;
      result.destroyed = true;
    }
    this.lastHit = result;
    return result;
  }

  /** Non-penetrating damage, mostly tracks / wings / optics. */
  applyExternal(zone, source = null) {
    if (this.destroyed) return { destroyed: false };
    this.lastAttacker = source;
    let text = null;
    if (this.isPlane) {
      this._hurtModule(pick(["wingLeft", "wingRight", "rudder"]), randomRange(10, 24));
      text = "蒙皮破损";
    } else if (zone === "tracks") {
      const key = Math.random() > 0.5 ? "tracksLeft" : "tracksRight";
      this._hurtModule(key, randomRange(30, 70));
      text = MODULE_NAMES[key];
    } else if (Math.random() < 0.22) {
      const key = pick(["turretDrive", "gun"]);
      this._hurtModule(key, randomRange(8, 20));
      text = MODULE_NAMES[key];
    }
    return { destroyed: false, module: text };
  }

  applyBlast(distance, radius, damage, source = null) {
    if (this.destroyed || distance > radius) return { destroyed: false, damage: 0 };
    this.lastAttacker = source;
    const falloff = 1 - distance / radius;
    const dmg = damage * Math.pow(falloff, 1.3);
    this.structure -= dmg;
    if (this.isPlane) {
      if (Math.random() < 0.65) this._hurtModule(pick(["engine", "wingLeft", "wingRight"]), randomRange(35, 90));
    } else {
      if (Math.random() < 0.5) this._hurtModule(pick(["tracksLeft", "tracksRight", "engine", "turretDrive"]), randomRange(40, 100));
      if (Math.random() < 0.3) this._ignite();
    }
    const destroyed = this.structure <= 0;
    if (destroyed) this.destroyed = true;
    return { destroyed, damage: Math.round(dmg) };
  }

  update(dt) {
    this.time += dt;
    if (this.destroyed) return;
    if (this.fire) {
      this.fireTimer += dt;
      this.structure -= dt * 17;
      if (this.structure <= 0) {
        this.structure = 0;
        this.destroyed = true;
        return;
      }
      if (this.fireTimer > this.fireDuration) {
        this.fire = false;
      }
    }
    // Fuel leaks gradually reduce engine power (visual / gameplay pressure).
    if (!this.isPlane && this.modules.fuel < 30) {
      this.modules.engine = clamp(this.modules.engine - dt * 1.6, 0, 100);
    }
  }

  moduleState(key) {
    const v = this.modules[key];
    if (v === undefined) return "ok";
    if (v <= 0) return "bad";
    if (v < 45) return "warn";
    return "ok";
  }

  crewState() {
    return this.crew.map(c => ({
      ...c,
      state: !c.alive ? "dead" : c.hp < 55 ? "hurt" : "ok"
    }));
  }
}
