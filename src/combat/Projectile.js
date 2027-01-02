import * as THREE from "three";
import { segmentSphere, randomRange, clamp } from "../core/Utils.js";

const UP = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _point = new THREE.Vector3();

const shellGeo = new THREE.CylinderGeometry(0.055, 0.075, 1.3, 5);
const shellMat = new THREE.MeshBasicMaterial({ color: 0xffd184, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
const bulletGeo = new THREE.SphereGeometry(0.09, 5, 4);
const bulletMat = new THREE.MeshBasicMaterial({ color: 0xffe6a8, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
const flakGeo = new THREE.SphereGeometry(0.11, 5, 4);
const flakMat = new THREE.MeshBasicMaterial({ color: 0xffa154, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
const bombBodyGeo = new THREE.CylinderGeometry(0.22, 0.3, 1.2, 8);
const bombFinGeo = new THREE.BoxGeometry(0.7, 0.04, 0.45);
const bombMat = new THREE.MeshStandardMaterial({ color: 0x4a4a3f, roughness: 0.9 });
const bombFinMat = new THREE.MeshStandardMaterial({ color: 0x303129, roughness: 0.9 });

export class Projectile {
  constructor(game, owner, origin, direction, options = {}) {
    this.game = game;
    this.owner = owner;
    this.team = owner?.team || options.team || "neutral";
    this.type = options.type || "shell";
    this.penetration = options.penetration || 100;
    this.damage = options.damage || 100;
    this.caliber = options.caliber || 0;
    this.explosive = !!options.explosive;
    this.he = !!options.he;
    this.ammoName = options.ammoName || "";
    this.traveled = 0;
    this.age = 0;
    this.maxLife = options.maxLife || (this.type === "bomb" ? 20 : this.type === "bullet" ? 3.5 : 8);
    this.fuse = options.fuse || 0;
    this.blastRadius = options.radius || 16;
    this.name = options.name || "";
    this.dead = false;

    this.position = origin.clone();
    this.prev = origin.clone();
    this.velocity = direction.clone().normalize();

    if (this.type === "bomb") {
      this.velocity.copy(owner?.velocity || new THREE.Vector3()).multiplyScalar(0.88);
      this.velocity.y -= 8;
      this.gravity = 9.81;
      this.maxLife = 22;
    } else if (this.type === "bullet") {
      this.velocity.multiplyScalar(options.velocity || 850);
      this.gravity = 9.81;
    } else if (this.type === "flak") {
      this.velocity.multiplyScalar(options.velocity || 420);
      this.gravity = 5.5;
    } else {
      this.velocity.multiplyScalar(options.velocity || 760);
      this.gravity = 9.81;
    }

    this._buildMesh();
    game.scene.add(this.mesh);
  }

  _buildMesh() {
    if (this.type === "bomb") {
      this.mesh = new THREE.Group();
      const body = new THREE.Mesh(bombBodyGeo, bombMat);
      body.rotation.x = Math.PI / 2;
      body.castShadow = true;
      this.mesh.add(body);
      const fin = new THREE.Mesh(bombFinGeo, bombFinMat);
      fin.position.z = -0.55;
      this.mesh.add(fin);
      this.mesh.position.copy(this.position);
    } else if (this.type === "bullet") {
      this.mesh = new THREE.Mesh(bulletGeo, bulletMat);
      this.mesh.position.copy(this.position);
    } else if (this.type === "flak") {
      this.mesh = new THREE.Mesh(flakGeo, flakMat);
      this.mesh.position.copy(this.position);
    } else {
      this.mesh = new THREE.Mesh(shellGeo, shellMat);
      this.mesh.position.copy(this.position);
      this.mesh.quaternion.setFromUnitVectors(UP, this.velocity.clone().normalize());
    }
  }

  update(dt) {
    if (this.dead) return;
    this.age += dt;
    if (this.age > this.maxLife) {
      this._expire();
      return;
    }
    this.prev.copy(this.position);
    this.velocity.y -= this.gravity * dt;
    this.position.addScaledVector(this.velocity, dt);
    const step = this.position.distanceTo(this.prev);
    this.traveled += step;

    if (this.type === "bomb") {
      this.mesh.position.copy(this.position);
      this.mesh.rotation.y += dt * 1.2;
      // Proximity fuse: near an enemy vehicle.
      for (const v of this.game.vehicles) {
        if (!v.alive || v.def.type === "plane") continue;
        if (v.team === this.team) continue;
        if (this.position.distanceTo(v.getCenter(_point)) < 3.4) {
          this._explode(_point, true);
          return;
        }
      }
    } else {
      this.mesh.position.copy(this.position);
      if (this.type === "shell" || this.type === "bullet") {
        this.mesh.quaternion.setFromUnitVectors(UP, _dir.copy(this.velocity).normalize());
      }
    }

    // Terrain.
    const groundY = this.game.world.heightAt(this.position.x, this.position.z);
    if (this.position.y <= groundY + 0.08) {
      this.position.y = groundY + 0.08;
      const onWater = this.game.world.isWaterAt?.(this.position.x, this.position.z) ?? false;
      if (this.type === "bomb") {
        this._explode(this.position, true);
      } else if (this.type === "flak") {
        if (onWater) this.game.effects.impact(this.position, new THREE.Vector3(0, 1, 0), "water");
        else this.game.effects.flak(this.position);
        this._remove();
      } else {
        this.game.effects.impact(this.position, new THREE.Vector3(0, 1, 0), onWater ? "water" : "ground");
        if (this.type === "shell" && onWater) {
          const p = this.position.clone();
          p.y = 0.06;
          this.game.effects.waterSplash(p, 0.5, Math.abs(this.velocity.y));
          this.game.audio.splash?.(this.game.volumeAt(this.position) * 0.6);
        } else if (this.type === "shell") {
          this.game.effects.shellBlast(this.position, this.he ? 0.8 : 0.42, false);
          this.game.audio.shellBoom(this.game.volumeAt(this.position) * (this.he ? 0.8 : 0.45));
          if (this.he) this.game.applyBlast(this.position, 4.5, this.damage * 0.35, this.owner);
        }
        this._remove();
      }
      return;
    }

    // Bombs only use their proximity/ground fuse.
    if (this.type === "bomb") return;

    // Flak proximity fuse: detonate as soon as a hostile aircraft is close.
    if (this.type === "flak") {
      let nearest = Infinity;
      let nearestPlane = null;
      for (const v of this.game.vehicles) {
        if (!v.alive || v.def.type !== "plane") continue;
        if (v.team === this.team) continue;
        const d = this.position.distanceTo(v.getCenter(_point));
        if (d < nearest) { nearest = d; nearestPlane = v; }
      }
      if ((nearest < 16 && this.age > 0.03) || this.age > this.fuse) {
        this.game.effects.flak(this.position);
        if (nearestPlane && nearest < 16) {
          nearestPlane.receiveBlast(nearest, 16, this.damage, this.owner);
        }
        this._remove();
      }
      return;
    }

    // Vehicle intersection (swept sphere test).
    let closestT = 2;
    let closestVehicle = null;
    for (const v of this.game.vehicles) {
      if (!v.alive || v === this.owner) continue;
      if (v.team === this.team) continue;
      const c = v.getCenter(_point);
      const t = segmentSphere(this.prev, this.position, c, v.hitRadius);
      if (t >= 0 && t < closestT) {
        closestT = t;
        closestVehicle = v;
      }
    }

    if (closestVehicle) {
      const hitPoint = this.prev.clone().lerp(this.position, closestT);
      const dir = this.velocity.clone().normalize();
      const result = closestVehicle.resolveProjectile(this, hitPoint, dir);
      if (result?.hit) {
        this.game.onProjectileHit?.(result, closestVehicle, this);
        this._remove();
      }
      return;
    }
  }

  _explode(pos, ground) {
    const onWater = ground && (this.game.world.isWaterAt?.(pos.x, pos.z) ?? false);
    if (onWater) {
      const p = pos.clone();
      p.y = 0.06;
      this.game.effects.waterSplash(p, this.type === "bomb" ? 1.4 : 1.0, Math.abs(this.velocity?.y || 0));
      this.game.audio.splash?.(this.game.volumeAt(pos));
    } else {
      this.game.effects.explosion(pos.clone(), 2.0, ground);
      this.game.audio.explosion(this.game.volumeAt(pos));
      this.game.applyBlast(pos, this.blastRadius, this.damage, this.owner);
    }
    this._remove();
  }

  _expire() {
    if (this.type === "bomb") {
      this._explode(this.position, false);
    } else {
      this._remove();
    }
  }

  _remove() {
    if (this.dead) return;
    this.dead = true;
    this.game.scene.remove(this.mesh);
    const i = this.game.projectiles.indexOf(this);
    if (i >= 0) this.game.projectiles.splice(i, 1);
  }
}
