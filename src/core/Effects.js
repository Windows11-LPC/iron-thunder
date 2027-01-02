import * as THREE from "three";
import { clamp, randomRange } from "../core/Utils.js";
import { VolumetricNuke, VolumetricPuffSystem, VolumetricTrail } from "./VolumetricClouds.js";

function makeSpriteTexture(kind) {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  if (kind === "glow") {
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.22, "rgba(255,255,255,.95)");
    g.addColorStop(0.5, "rgba(255,255,255,.25)");
    g.addColorStop(1, "rgba(255,255,255,0)");
  } else if (kind === "smoke") {
    g.addColorStop(0, "rgba(255,255,255,.72)");
    g.addColorStop(0.5, "rgba(255,255,255,.25)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    // Break up the perfect circle.
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 22;
      const x = 32 + Math.cos(a) * r;
      const y = 32 + Math.sin(a) * r;
      const rad = 4 + Math.random() * 10;
      const gg = ctx.createRadialGradient(x, y, 0, x, y, rad);
      gg.addColorStop(0, "rgba(255,255,255,.12)");
      gg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = gg;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

class ParticlePool {
  constructor(scene, max, texture, additive) {
    this.max = max;
    this.particles = [];
    this.position = new Float32Array(max * 3);
    this.color = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(this.position, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute("psize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute("palpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { map: { value: texture } },
      vertexShader: `
        attribute float psize;
        attribute float palpha;
        attribute vec3 color;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = palpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(psize * (280.0 / max(1.0, -mv.z)), 2.2, 200.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 t = texture2D(map, gl_PointCoord);
          if (t.a < 0.01) discard;
          gl_FragColor = vec4(vColor, t.a * vAlpha);
        }
      `
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 4 : 3;
    scene.add(this.points);
  }

  spawn(opts) {
    if (this.particles.length >= this.max) this.particles.shift();
    this.particles.push({
      pos: opts.pos.clone(),
      vel: opts.vel ? opts.vel.clone() : new THREE.Vector3(),
      color: new THREE.Color(opts.color ?? 0xffffff),
      startSize: opts.size ?? 1,
      endSize: opts.endSize ?? opts.size ?? 1,
      alpha: opts.alpha ?? 1,
      life: 0,
      maxLife: opts.life ?? 1,
      gravity: opts.gravity ?? 0,
      drag: opts.drag ?? 0.2,
      grow: opts.grow ?? 0,
      fadeIn: opts.fadeIn ?? 0.06
    });
  }

  update(dt) {
    let write = 0;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < -4 && p.gravity > 0) p.pos.y = -4;
      const t = p.life / p.maxLife;
      const fadeIn = p.fadeIn > 0 ? clamp(p.life / p.fadeIn, 0, 1) : 1;
      const size = p.startSize + (p.endSize - p.startSize) * t + p.grow * p.life;
      const alpha = p.alpha * fadeIn * (1 - t) * (1 - t * 0.25);
      this.position[write * 3] = p.pos.x;
      this.position[write * 3 + 1] = p.pos.y;
      this.position[write * 3 + 2] = p.pos.z;
      this.color[write * 3] = p.color.r;
      this.color[write * 3 + 1] = p.color.g;
      this.color[write * 3 + 2] = p.color.b;
      this.size[write] = size;
      this.alpha[write] = alpha;
      write++;
    }
    this.geometry.setDrawRange(0, write);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.attributes.psize.needsUpdate = true;
    this.geometry.attributes.palpha.needsUpdate = true;
  }
}

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.glowTex = makeSpriteTexture("glow");
    this.smokeTex = makeSpriteTexture("smoke");
    this.additive = new ParticlePool(scene, 1500, this.glowTex, true);
    this.normal = new ParticlePool(scene, 1100, this.smokeTex, false);
    this.flashes = [];
    this.nukeObjects = [];
    this.rings = [];
    this.lights = [];
    this.fireballs = [];
    this.scorches = [];
    this.delayed = [];
    this.time = 0;
    this.volumetricPuffs = new VolumetricPuffSystem(scene);
    this.volumetricTrail = new VolumetricTrail(scene);
    this.volNukes = [];

    this.debrisGeo = new THREE.BoxGeometry(1, 0.4, 0.7);
    this.debrisMat = new THREE.MeshStandardMaterial({ color: 0x302f27, roughness: 1 });
    this.debris = [];
  }

  muzzleFlash(pos, dir, scale = 1) {
    for (let i = 0; i < 6; i++) {
      this.additive.spawn({
        pos,
        vel: dir.clone().multiplyScalar(7 + Math.random() * 18).add(new THREE.Vector3(randomRange(-2.5, 2.5), randomRange(-1, 2.5), randomRange(-2.5, 2.5))),
        color: i === 0 ? 0xfff3c1 : 0xffb45c,
        size: (1.0 + Math.random() * 1.0) * scale,
        endSize: 0.1,
        life: 0.08 + Math.random() * 0.14,
        drag: 4
      });
    }
    for (let i = 0; i < 2; i++) {
      this.normal.spawn({
        pos: pos.clone().addScaledVector(dir, 0.8 + i * 1.2),
        vel: dir.clone().multiplyScalar(3.8 + i).add(new THREE.Vector3(randomRange(-0.4, 0.4), 0.9, randomRange(-0.4, 0.4))),
        color: 0x8a8677, size: (0.9 + i * 0.4) * scale, endSize: (4.0 + i * 1.5) * scale,
        life: 1.8 + i * 0.5, drag: 1.3, alpha: 0.34, gravity: -0.2
      });
    }
    this._flash(pos.clone().addScaledVector(dir, 0.7), 6.5 * scale, 0xffd28c, 0.11);
    this._light(pos, 0xffb65c, 11, 0.1);
    this._shake = Math.max(this._shake || 0, 0.75 * scale);
  }

  impact(point, normal, kind = "metal") {
    const colors = kind === "ground" ? [0x9a8f6c, 0x6e6650] : kind === "water" ? [0x9cafb0] : [0xffd28a, 0xff9d52, 0xfff2c4];
    const count = kind === "ground" ? 7 : 11;
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3(
        randomRange(-1, 1), randomRange(0.2, 1.4), randomRange(-1, 1)
      ).normalize().multiplyScalar(randomRange(3, 10));
      if (normal) vel.addScaledVector(normal, 4);
      this.additive.spawn({
        pos: point, vel,
        color: colors[i % colors.length],
        size: randomRange(0.12, 0.35), endSize: 0.03,
        life: randomRange(0.18, 0.5), drag: 2.4, gravity: 9
      });
    }
    this.normal.spawn({
      pos: point, vel: new THREE.Vector3(normal?.x * 1.5 || 0, 1, normal?.z * 1.5 || 0),
      color: kind === "ground" ? 0x95876a : 0x777669,
      size: 0.7, endSize: 3.2, life: 1.3, alpha: 0.27, drag: 1.6, gravity: -0.3
    });
    this._flash(point, 0.9, 0xffd9a0, 0.07);
    if (kind === "metal") this._shake = Math.max(this._shake || 0, 0.08);
  }

  /**
   * Aircraft / debris entering the sea: a white spray column, falling
   * droplets, a low mist skirt and expanding surface rings. No fireball,
   * scorch mark or explosion light - water is not ground.
   */
  waterSplash(pos, scale = 1, impactSpeed = 0) {
    const s = clamp(scale, 0.4, 2.8);
    const base = new THREE.Vector3(pos.x, 0.06, pos.z);
    const power = 1 + Math.min(0.75, Math.abs(impactSpeed || 0) / 60);
    const lift = (0.55 + 0.45 * s) * power;
    // Central spray column.
    const plumeCount = Math.round(10 + 6 * s);
    for (let i = 0; i < plumeCount; i++) {
      this.normal.spawn({
        pos: new THREE.Vector3(base.x + randomRange(-0.7, 0.7) * s, 0.06, base.z + randomRange(-0.7, 0.7) * s),
        vel: new THREE.Vector3(randomRange(-1.4, 1.4) * s, randomRange(5, 17) * lift, randomRange(-1.4, 1.4) * s),
        color: Math.random() > 0.35 ? 0xffffff : 0xe2f8ff,
        size: randomRange(1.5, 2.8) * s,
        endSize: randomRange(5.5, 10.0) * s,
        life: randomRange(1.0, 1.9),
        drag: 0.9, gravity: 9, alpha: 0.9, fadeIn: 0.012
      });
    }
    // Outward and falling droplets, normal-blended so they read as water
    // rather than glowing sparks.
    const drops = Math.round(30 + 16 * s);
    for (let i = 0; i < drops; i++) {
      const a = Math.random() * Math.PI * 2;
      const radial = randomRange(1.0, 6.5) * s;
      this.normal.spawn({
        pos: new THREE.Vector3(base.x + randomRange(-0.5, 0.5), 0.06 + randomRange(0, 0.4), base.z + randomRange(-0.5, 0.5)),
        vel: new THREE.Vector3(Math.cos(a) * radial, randomRange(3, 15) * lift, Math.sin(a) * radial),
        color: Math.random() > 0.5 ? 0xffffff : 0xcdeef6,
        size: randomRange(0.32, 0.78) * s,
        endSize: randomRange(0.5, 1.05) * s,
        life: randomRange(0.6, 1.4),
        drag: 0.3, gravity: 15, alpha: 1.0, fadeIn: 0.005
      });
    }
    // Low mist skirt hugging the surface.
    const mist = Math.round(14 + 9 * s);
    for (let i = 0; i < mist; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = randomRange(1.2, 4.2) * s;
      this.normal.spawn({
        pos: base.clone().add(new THREE.Vector3(Math.cos(a) * r, randomRange(0.2, 1.2), Math.sin(a) * r)),
        vel: new THREE.Vector3(Math.cos(a) * r * 0.7, randomRange(1.0, 4.2) * s, Math.sin(a) * r * 0.7),
        color: 0xdaf5fc,
        size: randomRange(1.6, 2.8) * s,
        endSize: randomRange(6.0, 12.0) * s,
        life: randomRange(1.3, 2.4),
        drag: 1.2, gravity: 0.5, alpha: 0.48
      });
    }
    // Expanding surface rings.
    for (let k = 0; k < 3; k++) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.94, 1, 56),
        new THREE.MeshBasicMaterial({ color: 0xe7fbff, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(pos.x, 0.065 + k * 0.012, pos.z);
      ring.scale.setScalar(0.4 + k * 0.22);
      this.scene.add(ring);
      this.rings.push({
        mesh: ring, life: -0.14 * k, maxLife: 1.9 + k * 0.55,
        scale: s * (0.82 + k * 0.36), grow: 7.2, alpha: 0.6 - k * 0.13
      });
    }
    // Matte foam patch under the spray.
    const foam = new THREE.Mesh(
      new THREE.CircleGeometry(1, 36),
      new THREE.MeshBasicMaterial({ color: 0xd9f4fa, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false })
    );
    foam.rotation.x = -Math.PI / 2;
    foam.position.set(pos.x, 0.045, pos.z);
    foam.scale.setScalar(0.8);
    this.scene.add(foam);
    this.rings.push({ mesh: foam, life: 0, maxLife: 2.8, scale: s * 0.75, grow: 3.6, alpha: 0.3 });
    this._shake = Math.max(this._shake || 0, 0.18 * s);
  }

  ricochet(point, dir) {
    for (let i = 0; i < 12; i++) {
      const vel = dir.clone().multiplyScalar(-randomRange(5, 20));
      vel.add(new THREE.Vector3(randomRange(-5, 5), randomRange(0, 8), randomRange(-5, 5)));
      this.additive.spawn({
        pos: point, vel, color: 0xffe8b0, size: randomRange(0.14, 0.4), endSize: 0.02,
        life: randomRange(0.2, 0.7), drag: 0.8, gravity: 9
      });
    }
    this._flash(point, 1.3, 0xffe9bd, 0.09);
  }

  explosion(pos, scale = 1, ground = false) {
    const count = Math.round(34 * scale);
    for (let i = 0; i < count; i++) {
      const dir = new THREE.Vector3(randomRange(-1, 1), randomRange(0.15, 1.25), randomRange(-1, 1)).normalize();
      this.additive.spawn({
        pos: pos.clone().add(new THREE.Vector3(randomRange(-0.9, 0.9), randomRange(-0.2, 0.9), randomRange(-0.9, 0.9))),
        vel: dir.multiplyScalar(randomRange(5, 29) * scale),
        color: Math.random() > 0.4 ? 0xffa33c : Math.random() > 0.4 ? 0xffdd83 : 0xff6b2b,
        size: randomRange(1.0, 3.0) * scale,
        endSize: randomRange(3.5, 8.5) * scale,
        life: randomRange(0.35, 1.15),
        drag: 2.4, gravity: 1.6
      });
    }
    for (let i = 0; i < Math.round(22 * scale); i++) {
      const dir = new THREE.Vector3(randomRange(-1, 1), randomRange(0.35, 1.5), randomRange(-1, 1)).normalize();
      this.normal.spawn({
        pos: pos.clone(),
        vel: dir.multiplyScalar(randomRange(1.5, 9) * scale),
        color: Math.random() > 0.5 ? 0x2b2923 : 0x756f5e,
        size: randomRange(1.8, 4.2) * scale,
        endSize: randomRange(8, 17) * scale,
        life: randomRange(2.8, 6.2),
        drag: 0.9, gravity: -0.55, alpha: 0.5
      });
    }
    // Soft fireball core, readable on any GPU even at distance.
    this._fireball(pos.clone().add(new THREE.Vector3(0, 1.1, 0)), 1.7 * scale);
    for (let i = 0; i < 4; i++) {
      const p = pos.clone().add(new THREE.Vector3(randomRange(-1.2, 1.2), randomRange(0.2, 1.4), randomRange(-1.2, 1.2)));
      this._flash(p, randomRange(3.5, 6.5) * scale, i === 0 ? 0xffe6a0 : 0xff8a36, randomRange(0.24, 0.46));
    }
    this._flash(pos.clone().add(new THREE.Vector3(0, 1.5, 0)), 9 * scale, 0xff9a42, 0.24);
    this._light(pos.clone().add(new THREE.Vector3(0, 2, 0)), 0xffa54a, 34 * scale, 0.45);
    this._shake = Math.max(this._shake || 0, 1.15 * scale);

    if (ground) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(1, 1.4, 40),
        new THREE.MeshBasicMaterial({ color: 0xd6bd91, transparent: true, opacity: 0.56, side: THREE.DoubleSide, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.copy(pos);
      ring.position.y += 0.12;
      this.scene.add(ring);
      this.rings.push({ mesh: ring, life: 0, maxLife: 1.15, scale });
      this._scorch(pos, scale);
    }
    // Small secondary blast/fire plume after the initial flash.
    this.delayed.push({ time: 0, delay: 0.19, pos: pos.clone(), scale: scale * 0.58 });
    this.delayed.push({ time: 0, delay: 0.44, pos: pos.clone(), scale: scale * 0.38 });

    // Small debris chunks.
    for (let i = 0; i < Math.round(8 * scale); i++) {
      const m = new THREE.Mesh(this.debrisGeo, this.debrisMat);
      m.position.copy(pos);
      m.scale.setScalar(randomRange(0.2, 0.8) * Math.min(1.7, scale));
      m.castShadow = true;
      this.scene.add(m);
      this.debris.push({
        mesh: m,
        vel: new THREE.Vector3(randomRange(-11, 11), randomRange(8, 20), randomRange(-11, 11)),
        spin: new THREE.Vector3(randomRange(-10, 10), randomRange(-10, 10), randomRange(-10, 10)),
        life: 0, maxLife: randomRange(1.4, 2.8)
      });
    }
  }

  // Carry the flash forward briefly so a fast jet cannot outrun it in one frame.
  airBurst(pos, velocity) {
    for (let i = -1; i <= 1; i++) {
      const f = this._fireball(pos, i ? 2.3 : 3.6);
      f.velocity = velocity.clone();
      f.velocity.x += i * 10;
      f.velocity.y += i ? 3 : 0;
      f.maxLife = i ? 0.48 : 0.62;
    }
  }

  _fireball(pos, scale) {
    const group = new THREE.Group();
    group.position.copy(pos);
    const outerMat = new THREE.SpriteMaterial({
      map: this.glowTex, color: 0xff8a2f, transparent: true, opacity: 0.86,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    const outer = new THREE.Sprite(outerMat);
    outer.scale.setScalar(scale * 2.6);
    group.add(outer);
    const innerMat = new THREE.SpriteMaterial({
      map: this.glowTex, color: 0xffe39a, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    const inner = new THREE.Sprite(innerMat);
    inner.scale.setScalar(scale * 1.35);
    group.add(inner);
    this.scene.add(group);
    const ball = { mesh: group, life: 0, maxLife: 0.78, startScale: scale, outer, inner };
    this.fireballs.push(ball);
    return ball;
  }

  _scorch(pos, scale) {
    const geo = new THREE.CircleGeometry(1, 24);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x17140f, transparent: true, opacity: 0.62, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4
    });
    const mark = new THREE.Mesh(geo, mat);
    mark.position.set(pos.x, pos.y + 0.035, pos.z);
    mark.scale.setScalar(2.6 * scale);
    this.scene.add(mark);
    this.scorches.push({ mesh: mark, life: 0, maxLife: 42 });
  }

  _secondaryBlast(pos, scale) {
    for (let i = 0; i < Math.round(14 * scale); i++) {
      const dir = new THREE.Vector3(randomRange(-1, 1), randomRange(0.2, 1.3), randomRange(-1, 1)).normalize();
      this.additive.spawn({
        pos, vel: dir.multiplyScalar(randomRange(4, 16) * scale),
        color: Math.random() > 0.5 ? 0xffb64f : 0xff7430,
        size: 0.8 * scale, endSize: 4.5 * scale,
        life: randomRange(0.3, 0.8), drag: 2
      });
    }
    this.normal.spawn({
      pos, vel: new THREE.Vector3(0, 2.2, 0),
      color: 0x34322c, size: 2.2 * scale, endSize: 11 * scale,
      life: 4.5, alpha: 0.5, drag: 0.7
    });
    this._flash(pos, 5 * scale, 0xffb15a, 0.25);
  }

  tireDust(pos, velocity) {
    this.normal.spawn({
      pos: pos.clone().add(new THREE.Vector3(randomRange(-0.8, 0.8), 0.15, randomRange(-0.8, 0.8))),
      vel: new THREE.Vector3(velocity.x * -0.1 + randomRange(-0.5, 0.5), randomRange(0.2, 0.9), velocity.z * -0.1 + randomRange(-0.5, 0.5)),
      color: 0x948563,
      size: 0.7, endSize: randomRange(2.5, 5),
      life: randomRange(1.0, 2.0), alpha: 0.18, drag: 1.2, gravity: -0.3
    });
  }

  damageSmoke(pos, intensity = 1) {
    this.normal.spawn({
      pos: pos.clone().add(new THREE.Vector3(randomRange(-0.4, 0.4), randomRange(0.2, 0.8), randomRange(-0.4, 0.4))),
      vel: new THREE.Vector3(randomRange(-0.35, 0.35), randomRange(0.8, 2.4) * intensity, randomRange(-0.35, 0.35)),
      color: Math.random() > 0.7 ? 0x2e2c26 : 0x77746a,
      size: 0.9 * intensity, endSize: 4.5 * intensity,
      life: randomRange(1.4, 3.0), alpha: 0.38, drag: 0.8, gravity: -0.2
    });
  }

  fire(pos, intensity = 1) {
    this.additive.spawn({
      pos: pos.clone().add(new THREE.Vector3(randomRange(-0.3, 0.3), 0.2, randomRange(-0.3, 0.3))),
      vel: new THREE.Vector3(randomRange(-0.4, 0.4), randomRange(1.4, 3.0), randomRange(-0.4, 0.4)),
      color: Math.random() > 0.5 ? 0xffb04f : 0xffdf8a,
      size: 0.8 * intensity, endSize: 0.2,
      life: randomRange(0.2, 0.55), drag: 0.8
    });
  }

  /** Black smoke + flame from a freshly severed wing/tail stump. */
  breakSmoke(pos, intensity = 1) {
    this.normal.spawn({
      pos: pos.clone().add(new THREE.Vector3(randomRange(-0.5, 0.5), randomRange(0, 0.7), randomRange(-0.5, 0.5))),
      vel: new THREE.Vector3(randomRange(-0.6, 0.6), randomRange(1.0, 2.8) * intensity, randomRange(-0.6, 0.6)),
      color: Math.random() > 0.45 ? 0x0c0c0c : 0x221f1b,
      size: 1.3 * intensity, endSize: 7.0 * intensity,
      life: randomRange(2.0, 3.8), alpha: 0.62, drag: 0.9, gravity: -0.25
    });
    this.additive.spawn({
      pos: pos.clone(),
      vel: new THREE.Vector3(randomRange(-0.3, 0.3), randomRange(1.2, 2.4), randomRange(-0.3, 0.3)),
      color: Math.random() > 0.5 ? 0xffb04f : 0xffe08a,
      size: 1.1 * intensity, endSize: 0.3,
      life: randomRange(0.25, 0.6), drag: 0.9
    });
  }

  /** Grey smoke trail behind an IR decoy flare. */
  flareSmoke(pos, velocity) {
    const v = velocity ? velocity.clone().multiplyScalar(0.18) : new THREE.Vector3();
    this.normal.spawn({
      pos: pos.clone().add(new THREE.Vector3(randomRange(-0.3, 0.3), randomRange(-0.3, 0.3), randomRange(-0.3, 0.3))),
      vel: v.add(new THREE.Vector3(randomRange(-0.5, 0.5), randomRange(-0.2, 0.6), randomRange(-0.5, 0.5))),
      color: 0xa8a294,
      size: 1.4, endSize: 5.5,
      life: randomRange(1.2, 2.4), alpha: 0.24, drag: 1.0, gravity: -0.15
    });
    this.additive.spawn({
      pos: pos.clone(),
      vel: new THREE.Vector3(0, randomRange(0.2, 0.8), 0),
      color: 0xffd08a,
      size: 1.6, endSize: 0.4,
      life: randomRange(0.1, 0.25), alpha: 0.8, drag: 2.0
    });
  }

  sparks(pos, count = 8, color = 0xffcf7e) {
    for (let i = 0; i < count; i++) {
      this.additive.spawn({
        pos,
        vel: new THREE.Vector3(randomRange(-7, 7), randomRange(0, 7), randomRange(-7, 7)),
        color, size: randomRange(0.1, 0.28), endSize: 0.02,
        life: randomRange(0.2, 0.5), drag: 1.2, gravity: 9
      });
    }
  }

  /** Small shell-impact blast (much smaller than a vehicle explosion). */
  shellBlast(pos, scale = 0.45, internal = false) {
    this._fireball(pos, scale * 1.25);
    this._flash(pos, 3.4 * Math.max(0.6, scale), 0xffb45c, 0.19);
    for (let i = 0; i < 6; i++) {
      const dir = new THREE.Vector3(randomRange(-1, 1), randomRange(0.1, 1), randomRange(-1, 1)).normalize();
      this.additive.spawn({
        pos, vel: dir.multiplyScalar(randomRange(2, 8) * Math.max(0.6, scale)),
        color: i % 2 ? 0xffb45c : 0xffe0a0,
        size: 0.35 * scale, endSize: 1.8 * scale,
        life: randomRange(0.16, 0.4), drag: 2.4
      });
    }
    if (!internal) {
      this.normal.spawn({
        pos, vel: new THREE.Vector3(0, 0.8, 0),
        color: 0x6f6756, size: 0.6, endSize: 2.6,
        life: 1.1, alpha: 0.22, drag: 1.2
      });
    }
    this._shake = Math.max(this._shake || 0, internal ? 0.1 : 0.16 * scale);
  }

  flak(pos) {
    this.normal.spawn({
      pos, vel: new THREE.Vector3(0, 0.5, 0),
      color: 0x2e2d27, size: 1.8, endSize: 7, life: 2.8, alpha: 0.55, drag: 0.5
    });
    this.additive.spawn({
      pos, vel: new THREE.Vector3(),
      color: 0xffd18a, size: 1.2, endSize: 0.2, life: 0.12
    });
    this.sparks(pos, 5, 0xffd8a0);
  }

  /*
   * Toroidal convection simulation, ported from HBM's Nuclear Tech Mod
   * (EntityNukeTorex.java): cloudlets are advected around a rising torus —
   * a convection field on the outer half of the torus and a lift field in the
   * core — which is what gives the mushroom its rolling cap and stem.
   */
  /*
   * Mushroom cloud built from the magesbox article breakdown:
   *   1. a torus of fire rolling around and up
   *   2. colour cooling from white-hot gas to black smoke
   *   3. puffs spin, faster toward the outside
   *   4. staggered, textured puffs instead of one smooth blob
   */
  /*
   * Mushroom cloud per the two formation rules (weather.com.cn 97698):
   *   1. hot gas rises extremely fast;
   *   2. it entrains surrounding air, so it expands, cools and slows;
   *      once it reaches ambient pressure it spreads horizontally -> the cap,
   *      while a vacuum column keeps pulling smoke and debris up -> the stem.
   * Dynamics: particles inside a cone rise and entrain (radius grows with
   * height, speed drops with radius); particles above the cap height level
   * off and spread sideways. Colours fade white-hot -> grey -> black smoke.
   */
  nukeExplosion(pos) {
    if (!this.volNukes) this.volNukes = [];
    this.volNukes.push(new VolumetricNuke(this.scene, pos.clone()));

    // Core flash: warm yellow-white pooling into orange (same GIF-derived curve).
    this.additive.spawn({
      pos: pos.clone().add(new THREE.Vector3(0, 60, 0)),
      vel: new THREE.Vector3(0, 20, 0),
      color: 0xfff2a8, size: 80, endSize: 520, life: 0.8, alpha: 1, drag: 0
    });
    this.additive.spawn({
      pos: pos.clone().add(new THREE.Vector3(0, 80, 0)),
      vel: new THREE.Vector3(0, 30, 0),
      color: 0xffb347, size: 60, endSize: 660, life: 1.2, alpha: 0.9, drag: 0
    });
    this.nukeFlash = 1.4;
    this._shake = Math.max(this._shake || 0, 4.5);
  }

  _buildNukeAssets() {
    // Three texture variants so the cloud is not one smooth blob.
    const makeSmoke = (seed) => {
      const size = 128;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      let state = seed * 9781 + 12345;
      const rnd = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      for (let i = 0; i < 46; i++) {
        const a = rnd() * Math.PI * 2;
        const r = Math.sqrt(rnd()) * 46;
        const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
        const rad = 10 + rnd() * 18;
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, "rgba(255,255,255,.55)");
        g.addColorStop(0.55, "rgba(255,255,255,.22)");
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };
    const textures = [makeSmoke(1), makeSmoke(2), makeSmoke(3)];
    const normalMat = new THREE.SpriteMaterial({ map: textures[0], transparent: true, depthWrite: false, opacity: 0.9 });
    const addMat = new THREE.SpriteMaterial({
      map: textures[0], transparent: true, depthWrite: false, opacity: 0.9, blending: THREE.AdditiveBlending
    });
    const self = this;
    this.nukeSprites = {
      items: [],
      add(puff) {
        const mat = (puff.add ? addMat : normalMat).clone();
        mat.map = textures[puff.texture % 3];
        const sprite = new THREE.Sprite(mat);
        sprite.position.set(0, 0, 0);
        sprite.material.color.setRGB(puff.color[0], puff.color[1], puff.color[2]);
        sprite.position.copy(puff.pos);
        sprite.scale.setScalar(puff.size);
        sprite.renderOrder = 6;
        self.scene.add(sprite);
        this.items.push({ sprite, ...puff, t: 0, a0: puff.angle, r0: puff.radius });
      }
    };
  }

  /** Remove every nuke puff (used when a new explosion replaces the old one). */
  resetNuke() {
    for (const cloud of this.volNukes || []) cloud.dispose();
    if (this.volNukes) this.volNukes.length = 0;
    this.volumetricPuffs?.clear();
    const sprites = this.nukeSprites;
    if (!sprites) return;
    for (const it of sprites.items) {
      this.scene.remove(it.sprite);
      it.sprite.material.dispose();
    }
    sprites.items.length = 0;
  }

  _updateNukeSprites(dt) {
    const sprites = this.nukeSprites;
    if (!sprites) return;
    for (let i = sprites.items.length - 1; i >= 0; i--) {
      const it = sprites.items[i];
      it.t += dt;
      const k = Math.min(1, it.t / it.life);
      const sp = it.sprite;
      if (!it.base) it.base = it.pos.clone();
      const base = it.base;

      // Rising + entrainment: radius grows with height, vertical speed drops
      // as the column expands and mixes with cold air.
      let y = it.y0 + it.vy * it.t * (1 - 0.35 * k);
      if (it.y0 + it.vy * it.t > it.capH && it.spread) y = it.capH + (it.y0 + it.vy * it.t - it.capH) * 0.15;
      const rise = Math.max(0, y - it.y0);
      let r = it.radius + rise * (it.entrain || 0) + (it.radial || 0) * it.t * (0.4 + 0.6 * k);
      if (it.spread && y > it.capH) r += (y - it.capH) * 0.5;
      it.angle += it.spin * (it.spinNow ?? 1) * dt;
      sp.position.set(base.x + Math.cos(it.angle) * r, y, base.z + Math.sin(it.angle) * r);

      const grow = it.y0 + it.vy * it.t > it.capH && it.spread ? 0.55 : 1;
      sp.scale.setScalar(it.size * (0.55 + (it.cap ? 2.2 : 1.4) * k) * grow);
      if (it.dark) {
        // Stem and base stay dark grey smoke the whole time.
        const fade = 1 - k * 0.25;
        sp.material.color.setRGB(0.12 * fade, 0.11 * fade, 0.105 * fade);
      } else if (it.cap) {
        // Cap lifecycle (k = age/life, 0..1):
        //   黄白 (0-0.08) -> 橙 (0.08-0.30) -> 慢慢入深灰 (0.30-0.62) -> 深灰 (0.62+)
        // Lifecycle phases are absolute times (seconds) since the blast, so
        // the cloud can persist for the whole match after it has cooled.
        const c = clamp(it.t / 24, 0, 1);
        const stops = [
          [0.00, 1.00, 0.96, 0.72],
          [0.08, 1.00, 0.88, 0.5],
          [0.30, 1.00, 0.68, 0.24],
          [0.46, 0.62, 0.54, 0.38],
          [0.62, 0.34, 0.31, 0.28],
          [0.75, 0.16, 0.15, 0.14]
        ];
        let a = stops[0], b = stops[stops.length - 1];
        for (let i = 0; i < stops.length - 1; i++) {
          if (c >= stops[i][0] && c <= stops[i + 1][0]) { a = stops[i]; b = stops[i + 1]; break; }
        }
        const f = b[0] > a[0] ? clamp((c - a[0]) / (b[0] - a[0]), 0, 1) : 0;
        sp.material.color.setRGB(
          clamp(a[1] + (b[1] - a[1]) * f, 0, 1),
          clamp(a[2] + (b[2] - a[2]) * f, 0, 1),
          clamp(a[3] + (b[3] - a[3]) * f, 0, 1)
        );
        // spin: fast -> medium -> slow -> stop across the first 62% of life
        const spinScale = c < 0.12 ? 1 : c < 0.32 ? 0.62 : c < 0.52 ? 0.28 : 0;
        it.spinNow = spinScale;
      } else {
        // Cool from white-hot to grey, then to dark smoke.
        const heat = it.fire ? Math.max(0, 1 - k * 1.8) : 0;
        const grey = 0.55 * (1 - Math.max(0, (k - 0.45) / 0.55));
        const rC = 0.1 + 0.9 * heat + grey * (1 - heat);
        const gC = 0.09 + 0.82 * heat + grey * 0.95 * (1 - heat);
        const bC = 0.09 + 0.55 * heat + grey * 0.9 * (1 - heat);
        sp.material.color.setRGB(rC, gC, bC);
      }
      const fadeIn = Math.min(1, it.t / 0.15);
      const fadeStart = it.cap ? 1.01 : it.stem ? 0.72 : 0.5;
      const fadeOut = k > fadeStart ? 1 - (k - fadeStart) / (1 - fadeStart) : 1;
      sp.material.opacity = (it.cap ? 1.0 : it.stem ? 0.92 : 0.8) * fadeIn * Math.max(0, fadeOut);
      if (k >= 1) {
        this.scene.remove(sp);
        sp.material.dispose();
        sprites.items.splice(i, 1);
      }
    }
  }

  /** One continuous volumetric smoke capsule between two trail samples. */
  missileSmokeSegment(a, b, radius, opts = {}) {
    return this.volumetricTrail.spawn(a, b, radius, opts);
  }

  /** Volumetric exhaust smoke puffs, emitted along the missile path. */
  missileTrail(pos, velocity, opts = {}) {
    const dir = velocity.clone().normalize();
    const speed = velocity.length();
    const r0 = opts.radius ?? 1.1;
    const back = Math.min(6, speed * 0.008);
    const p = pos.clone().addScaledVector(dir, -back);
    p.x += randomRange(-0.25, 0.25) * r0;
    p.y += randomRange(-0.25, 0.25) * r0;
    p.z += randomRange(-0.25, 0.25) * r0;
    const vel = new THREE.Vector3(
      randomRange(-1, 1), randomRange(-0.4, 1.2), randomRange(-1, 1)
    ).multiplyScalar(r0 * 0.6);
    vel.addScaledVector(dir, -speed * 0.02);
    this.volumetricPuffs.spawn({
      pos: p, vel,
      r0, r1: r0 * (2.4 + Math.random() * 0.5),
      life: opts.life ?? randomRange(1.1, 1.8),
      opacity: 0.52, density: 0.85,
      color: [0.97, 0.965, 0.94],
      rise: 0.35, drag: 0.8
    });
    // small hot nozzle glint
    this.additive.spawn({
      pos: pos.clone().addScaledVector(dir, -0.9),
      vel: velocity.clone().multiplyScalar(-0.02),
      color: 0xffb45e, size: 1.1, endSize: 0.15, life: 0.09, drag: 1
    });
  }

  /** One-shot volumetric launch smoke burst when a missile motor ignites. */
  launchSmoke(pos, velocity, opts = {}) {
    const heavy = opts.ground ? 1.7 : 1.0;
    const scale = (opts.scale ?? 1) * heavy;
    const dir = velocity.clone().normalize();
    const count = Math.round(7 * Math.max(0.8, scale));
    for (let i = 0; i < count; i++) {
      const off = new THREE.Vector3(
        randomRange(-1, 1), randomRange(-0.8, 0.8), randomRange(-1, 1)
      ).multiplyScalar(1.6 * scale);
      const p = pos.clone().add(off);
      const vel = new THREE.Vector3(
        randomRange(-1, 1), randomRange(-0.3, 1.2), randomRange(-1, 1)
      ).multiplyScalar(randomRange(0.8, 3.2) * scale);
      vel.addScaledVector(dir, -randomRange(1, 5) * scale);
      this.volumetricPuffs.spawn({
        pos: p, vel,
        r0: randomRange(1.3, 2.1) * scale,
        r1: randomRange(5.0, 9.0) * scale,
        life: randomRange(1.8, 3.4),
        opacity: randomRange(0.42, 0.62),
        density: 1.5,
        color: [0.94, 0.94, 0.90],
        rise: 0.8, drag: 1.3
      });
    }
    this.additive.spawn({
      pos: pos.clone(), vel: new THREE.Vector3(0, 2, 0),
      color: 0xffd18a, size: 6 * scale, endSize: 16 * scale, life: 0.22, alpha: 0.95, drag: 1.5
    });
    this._flash(pos, 3.2 * scale, 0xffc27a, 0.18);
    this._shake = Math.max(this._shake || 0, 0.35 * scale);
  }

  _flash(pos, size, color, life) {
    const mat = new THREE.SpriteMaterial({
      map: this.glowTex, color, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    const s = new THREE.Sprite(mat);
    s.position.copy(pos);
    s.scale.setScalar(size);
    this.scene.add(s);
    this.flashes.push({ sprite: s, life: 0, maxLife: life, startScale: size });
  }

  _light(pos, color, intensity, life) {
    const light = new THREE.PointLight(color, intensity, 40, 2);
    light.position.copy(pos);
    this.scene.add(light);
    this.lights.push({ light, life: 0, maxLife: life, intensity });
  }

  update(dt, camera) {
    this.time += dt;
    this.nukeFlash = Math.max(0, (this.nukeFlash || 0) - dt * 1.2);
    for (let i = (this.nukeObjects?.length || 0) - 1; i >= 0; i--) {
      const fx = this.nukeObjects[i];
      fx.t += dt;
      const k = Math.min(1, fx.t / fx.life);
      const o = fx.obj;
      const ease = 1 - Math.pow(1 - k, 2.5);
      if (fx.vx) o.position.x += fx.vx * dt;
      if (fx.vz) o.position.z += fx.vz * dt;
      if (fx.vy) o.position.y += fx.vy * dt;
      o.scale.setScalar(fx.s0 + (fx.s1 - fx.s0) * ease);
      const from = fx.fadeFrom ?? 0;
      const fade = k < from ? 1 : 1 - (k - from) / (1 - from);
      o.material.opacity = fx.op * Math.min(1, k / 0.08) * Math.pow(Math.max(0, fade), 1.2);
      if (k >= 1) {
        this.scene.remove(o);
        o.geometry.dispose();
        o.material.dispose();
        this.nukeObjects.splice(i, 1);
      }
    }
    this._updateNukeSprites(dt);
    for (let i = (this.volNukes?.length || 0) - 1; i >= 0; i--) this.volNukes[i].update(dt);
    this.volumetricPuffs.update(dt, camera);
    this.volumetricTrail.update(dt, camera);
    for (let i = (this.nukeClouds?.length || 0) - 1; i >= 0; i--) {
      const c = this.nukeClouds[i];
      // Time-compressed: 3 HBM ticks per rendered frame, so the 45 s cloud
      // plays out in ~15 s without touching the advection coefficients.
      for (let k = 0; k < 3; k++) this._updateNukeCloud(c, dt / 3);
      if (c.ticks > c.maxAge) {
        this.scene.remove(c.mesh);
        c.mesh.geometry.dispose();
        c.mesh.material.dispose();
        this.nukeClouds.splice(i, 1);
      }
    }
    this.additive.update(dt);
    this.normal.update(dt);

    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.life += dt;
      const t = f.life / f.maxLife;
      if (t >= 1) {
        this.scene.remove(f.sprite);
        f.sprite.material.dispose();
        this.flashes.splice(i, 1);
      } else {
        f.sprite.material.opacity = (1 - t) * 0.9;
        f.sprite.scale.setScalar(f.startScale * (1 + t * 1.8));
      }
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life += dt;
      const t = r.life / r.maxLife;
      if (r.life < 0) {
        r.mesh.visible = false;
        continue;
      }
      r.mesh.visible = true;
      if (t >= 1) {
        this.scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        r.mesh.material.dispose();
        this.rings.splice(i, 1);
      } else {
        r.mesh.scale.setScalar(1 + t * (r.grow ?? 13) * r.scale);
        r.mesh.material.opacity = (1 - t) * (r.alpha ?? 0.45);
      }
    }

    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const f = this.fireballs[i];
      if (f.velocity) {
        f.mesh.position.addScaledVector(f.velocity, dt);
        f.velocity.multiplyScalar(Math.exp(-0.42 * dt));
      }
      f.life += dt;
      const t = f.life / f.maxLife;
      if (t >= 1) {
        this.scene.remove(f.mesh);
        f.outer.material.dispose();
        f.inner.material.dispose();
        this.fireballs.splice(i, 1);
      } else {
        const grow = 1 + t * 2.2;
        f.outer.scale.setScalar(f.startScale * 2.6 * grow);
        f.inner.scale.setScalar(f.startScale * 1.35 * (1 + t * 1.1));
        f.outer.material.opacity = (1 - t) * 0.8;
        f.inner.material.opacity = (1 - t) * 0.95;
        f.outer.material.color.setHSL(0.06 - t * 0.025, 0.95, 0.52 + t * 0.1);
        f.inner.material.color.setHSL(0.11, 0.8, 0.78);
      }
    }

    for (let i = this.scorches.length - 1; i >= 0; i--) {
      const s = this.scorches[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        this.scene.remove(s.mesh);
        s.mesh.geometry.dispose();
        s.mesh.material.dispose();
        this.scorches.splice(i, 1);
      } else {
        s.mesh.material.opacity = Math.min(0.62, (s.maxLife - s.life) / 6);
      }
    }

    for (let i = this.delayed.length - 1; i >= 0; i--) {
      const d = this.delayed[i];
      d.time += dt;
      if (d.time >= d.delay) {
        this._secondaryBlast(d.pos, d.scale);
        this.delayed.splice(i, 1);
      }
    }

    for (let i = this.lights.length - 1; i >= 0; i--) {
      const l = this.lights[i];
      l.life += dt;
      const t = l.life / l.maxLife;
      if (t >= 1) {
        this.scene.remove(l.light);
        l.light.dispose?.();
        this.lights.splice(i, 1);
      } else {
        l.light.intensity = l.intensity * (1 - t) ** 2;
      }
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life += dt;
      if (d.life > d.maxLife) {
        this.scene.remove(d.mesh);
        this.debris.splice(i, 1);
        continue;
      }
      d.vel.y -= 18 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      d.mesh.rotation.x += d.spin.x * dt;
      d.mesh.rotation.y += d.spin.y * dt;
      d.mesh.rotation.z += d.spin.z * dt;
      if (d.mesh.position.y < 0.2) {
        d.mesh.position.y = 0.2;
        d.vel.y *= -0.25;
        d.vel.x *= 0.65;
      }
    }

    this._shake = Math.max(0, (this._shake || 0) - dt * 1.8);
  }

  consumeShake() {
    const s = this._shake || 0;
    this._shake = 0;
    return s;
  }
}
