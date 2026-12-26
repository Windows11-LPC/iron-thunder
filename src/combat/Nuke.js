import * as THREE from "three";
import { buildWTModel, hasWTModel } from "../vehicles/WTModels.js";

/*
 * Tactical nuclear bomb dropped from a Q-5.  Falls under gravity, detonates on
 * impact, then the game applies blast damage and the huge visual effect.
 */
export class Nuke {
  constructor(game, owner, pos, vel) {
    this.game = game;
    this.owner = owner;
    this.team = owner.team;
    this.position = pos.clone();
    // Slight forward toss from the pylon, then gravity takes over.
    this.velocity = vel.clone().multiplyScalar(0.7);
    this.velocity.y -= 4;
    this.time = 0;
    this.dead = false;
    this.mesh = hasWTModel("nuke") ? buildWTModel("nuke") : this._fallback();
    if (this.mesh) {
      this.mesh.position.copy(this.position);
      game.scene.add(this.mesh);
    }
  }

  _fallback() {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x3b3f3a, roughness: 0.8 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 3.2, 12), mat);
    body.rotation.x = Math.PI / 2;
    g.add(body);
    return g;
  }

  update(dt) {
    this.time += dt;
    this.velocity.y -= 9.81 * dt;
    this.position.addScaledVector(this.velocity, dt);
    if (this.mesh) {
      this.mesh.position.copy(this.position);
      const speed = this.velocity.length();
      if (speed > 0.1) {
        this.mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 0, 1),
          this.velocity.clone().normalize()
        );
      }
    }
    const ground = this.game.world.heightAt(this.position.x, this.position.z);
    if (this.position.y <= ground + 0.6) {
      this.position.y = ground + 0.6;
      this._explode();
    }
  }

  _explode() {
    if (this.dead) return;
    this.dead = true;
    if (this.mesh) this.game.scene.remove(this.mesh);
    this.mesh = null;
    this.game.effects.nukeExplosion(this.position.clone());
    this.game.applyNukeBlast(this.position.clone(), this.owner);
  }
}
