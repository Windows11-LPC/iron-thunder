import * as THREE from "three";

/*
 * Infra-red decoy flare.  It burns for a few seconds, falls away from the
 * aircraft and is the only thing an IR seeker can be seduced by — radar
 * missiles (PL-15/16/17) ignore it completely.
 */

let glowTexture = null;

function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const size = 96;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.22, "rgba(255,246,205,0.98)");
  g.addColorStop(0.5, "rgba(255,170,70,0.55)");
  g.addColorStop(0.78, "rgba(255,120,30,0.16)");
  g.addColorStop(1, "rgba(255,110,20,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  glowTexture = new THREE.CanvasTexture(canvas);
  glowTexture.colorSpace = THREE.SRGBColorSpace;
  return glowTexture;
}

const MAX_LIFE = 4.6;

export class Flare {
  constructor(game, owner, position, velocity) {
    this.game = game;
    this.owner = owner;
    this.team = owner.team;
    this.position = position.clone();
    this.velocity = velocity.clone();
    this.age = 0;
    this.life = MAX_LIFE * (0.85 + Math.random() * 0.3);
    this.alive = true;
    this.dead = false;
    this.smokeTimer = 0;

    const material = new THREE.SpriteMaterial({
      map: getGlowTexture(),
      color: 0xfff0c8,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true
    });
    this.mesh = new THREE.Sprite(material);
    this.mesh.position.copy(this.position);
    this.mesh.scale.setScalar(7);
    this.mesh.renderOrder = 6;
    game.scene.add(this.mesh);
  }

  getCenter(target = new THREE.Vector3()) {
    return target.copy(this.position);
  }

  update(dt) {
    if (!this.alive) return;
    this.age += dt;
    if (this.age >= this.life) {
      this.extinguish();
      return;
    }

    this.velocity.y -= 9.81 * 0.45 * dt;
    this.velocity.multiplyScalar(Math.max(0, 1 - 1.1 * dt));
    this.position.addScaledVector(this.velocity, dt);
    this.mesh.position.copy(this.position);

    // Bright, slightly irregular burn that fades out at the end of its life.
    const t = this.age / this.life;
    const fade = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
    const flicker = 0.72 + Math.random() * 0.5;
    this.mesh.material.opacity = fade * (0.85 + Math.random() * 0.15);
    this.mesh.scale.setScalar((5.5 + this.age * 1.6) * flicker * (0.6 + 0.4 * fade));

    this.smokeTimer -= dt;
    if (this.smokeTimer <= 0) {
      this.smokeTimer = 0.055;
      this.game.effects.flareSmoke(this.position, this.velocity);
    }
  }

  extinguish() {
    if (!this.alive) return;
    this.alive = false;
    this.dead = true;
    this.game.scene.remove(this.mesh);
    this.mesh.material.dispose();
    this.mesh = null;
  }
}
