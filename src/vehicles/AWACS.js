import * as THREE from "three";
import { Vehicle } from "./Vehicle.js";

/*
 * Friendly AWACS (KJ-500 style) orbiting far behind the line.  It never fires,
 * but its radar acts as the "B" in A-shoots-B-guides: friendly missiles keep
 * receiving target data as long as the AWACS can see the target.
 */
export class Awacs extends Vehicle {
  constructor(game, def, team, options = {}) {
    super(game, def, team, options);
    this.angle = options.angle ?? Math.PI;
    this.radius = options.radius ?? 9000;
    this.cruiseAlt = options.position?.y ?? 9500;
    this.orbitRate = (options.speed ?? 210) / this.radius;
    this.object.rotation.order = "YXZ";
    this.speed = options.speed ?? 210;
    this.centerHeight = 0;
    this.hitRadius = 18;
    this.canBeHitValue = true;
    this._place();
  }

  _place() {
    const x = Math.cos(this.angle) * this.radius;
    const z = Math.sin(this.angle) * this.radius - 4000;
    this.position.set(x, this.cruiseAlt, z);
    const heading = Math.atan2(-Math.sin(this.angle), Math.cos(this.angle));
    this.object.rotation.set(0, heading, 0);
    this.velocity.set(-Math.sin(this.angle), 0, Math.cos(this.angle)).multiplyScalar(this.speed);
  }

  update(dt) {
    this.updateCommon(dt);
    if (!this.alive) return;
    this.angle += this.orbitRate * dt;
    this._place();
    if (this.model?.userData?.radarDish) {
      this.model.userData.radarDish.rotation.y += dt * 2.2;
    }
  }

  fire() {}
  resolveProjectile() { return null; }
}
