import * as THREE from "three";

/*
 * Volumetric smoke / vapour effects.
 *
 * - VolumetricNuke: one raymarched AABB volume holding the mushroom cloud
 *   (analytic density: cap torus + stem + ground skirt, sculpted by an animated
 *   3D fbm noise).  Colour follows the yellow-white -> orange -> grey -> dark
 *   smoke timeline and the cap rolls fast -> medium -> slow -> stop.
 * - VolumetricPuffSystem: raymarched puff spheres (billboarded quads) used for
 *   missile exhaust trails and launch smoke bursts.
 * - VaporCone: a raymarched condensation cloud around a transonic aircraft
 *   (sonic-boom vapour cone + wingtip vortices).
 *
 * All density sampling uses a shared 3D value-noise atlas packed into a 2D
 * DataTexture (32 slices of 32x32, 4 independent channels), so the shaders only
 * need texture2D() and work with the project's GLSL1-style ShaderMaterials.
 */

let _cloudNoiseTex = null;

export function getCloudNoiseTexture() {
  if (_cloudNoiseTex) return _cloudNoiseTex;
  const T = 32;
  const COLS = 8;
  const ROWS = 4;
  const W = T * COLS;
  const H = T * ROWS;
  const data = new Uint8Array(W * H * 4);
  let seed = 987654321;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const L = 8;
  const lat = [];
  for (let ch = 0; ch < 4; ch++) {
    const g = new Float32Array(L * L * L);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    lat.push(g);
  }
  const at = (g, x, y, z) => g[((z % L) * L + (y % L)) * L + (x % L)];
  const sm = (t) => t * t * (3 - 2 * t);
  function trilin(g, x, y, z) {
    const fx = x * L, fy = y * L, fz = z * L;
    const ixf = Math.floor(fx), iyf = Math.floor(fy), izf = Math.floor(fz);
    const tx = sm(fx - ixf), ty = sm(fy - iyf), tz = sm(fz - izf);
    const x0 = ixf % L, y0 = iyf % L, z0 = izf % L;
    const x1 = (x0 + 1) % L, y1 = (y0 + 1) % L, z1 = (z0 + 1) % L;
    const c000 = at(g, x0, y0, z0), c100 = at(g, x1, y0, z0);
    const c010 = at(g, x0, y1, z0), c110 = at(g, x1, y1, z0);
    const c001 = at(g, x0, y0, z1), c101 = at(g, x1, y0, z1);
    const c011 = at(g, x0, y1, z1), c111 = at(g, x1, y1, z1);
    const x00 = c000 + (c100 - c000) * tx, x10 = c010 + (c110 - c010) * tx;
    const x01 = c001 + (c101 - c001) * tx, x11 = c011 + (c111 - c011) * tx;
    const y0v = x00 + (x10 - x00) * ty, y1v = x01 + (x11 - x01) * ty;
    return y0v + (y1v - y0v) * tz;
  }
  for (let zi = 0; zi < T; zi++) {
    const col = zi % COLS, row = (zi / COLS) | 0;
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const x = px / T, y = py / T, z = zi / T;
        const o = ((row * T + py) * W + col * T + px) * 4;
        for (let ch = 0; ch < 4; ch++) data[o + ch] = Math.round(trilin(lat[ch], x, y, z) * 255);
      }
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  tex.colorSpace = THREE.NoColorSpace;
  _cloudNoiseTex = tex;
  return tex;
}

const NOISE_GLSL = `
vec2 nTileUV(vec2 xy, float zi) {
  vec2 c = clamp(xy, 0.02, 0.98);
  float col = mod(zi, 8.0);
  float row = floor(zi / 8.0);
  return vec2((col + c.x) / 8.0, (row + c.y) / 4.0);
}
vec4 nSample(vec3 p) {
  p = fract(p);
  float z = p.z * 32.0;
  float z0 = floor(z);
  float f = z - z0;
  float z1 = mod(z0 + 1.0, 32.0);
  vec4 a = texture2D(uNoiseTex, nTileUV(p.xy, z0));
  vec4 b = texture2D(uNoiseTex, nTileUV(p.xy, z1));
  return mix(a, b, f);
}
float cloudFbm(vec3 p) {
  vec4 a = nSample(p);
  vec4 b = nSample(p * 2.17 + vec3(0.37, 0.51, 0.73));
  return a.r * 0.50 + b.g * 0.28 + a.b * 0.14 + b.a * 0.08;
}
`;

const SUN_DIR = new THREE.Vector3(-0.55, 0.77, 0.35).normalize();

/* ========================================================================== */
/*                            Nuclear mushroom cloud                           */
/* ========================================================================== */

export class VolumetricNuke {
  constructor(scene, ground) {
    this.scene = scene;
    this.ground = ground.clone();
    this.time = 0;
    this.spin = 0;
    this.frame = Math.random() * 100;
    this.R = 430;          // half extent in x / z (m)
    this.H = 390;          // height (m)
    this.alive = true;

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      uniforms: {
        uNoiseTex: { value: getCloudNoiseTexture() },
        uGround: { value: this.ground.clone() },
        uBoxMin: { value: new THREE.Vector3(ground.x - this.R, ground.y, ground.z - this.R) },
        uBoxMax: { value: new THREE.Vector3(ground.x + this.R, ground.y + this.H, ground.z + this.R) },
        uSunDir: { value: SUN_DIR.clone() },
        uTime: { value: 0 },
        uSpin: { value: 0 },
        uSeed: { value: this.frame }
      },
      vertexShader: `
        varying vec3 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vWorld;
        uniform sampler2D uNoiseTex;
        uniform vec3 uGround;
        uniform vec3 uBoxMin;
        uniform vec3 uBoxMax;
        uniform vec3 uSunDir;
        uniform float uTime;
        uniform float uSpin;
        uniform float uSeed;
        ${NOISE_GLSL}

        float capYAt(float t) {
          return 250.0 * (1.0 - exp(-t * 0.8)) + 16.0 * (1.0 - exp(-t / 8.0));
        }

        float nukeDensity(vec3 wp, out float capWeight) {
          vec3 q = wp - uGround;
          float t = uTime;
          float tm = min(t, 34.0);
          float rad = length(q.xz);
          float capY = capYAt(t);
          float capR = 108.0 + tm * 9.5;
          float capH = 68.0 + tm * 2.0;

          // Swirling frame for the rolling cap.
          float ca = cos(uSpin), sa = sin(uSpin);
          vec3 sp = vec3(ca * q.x - sa * q.z, q.y, sa * q.x + ca * q.z);
          float ey = (q.y - capY) / capH;
          vec3 np = sp * 0.0105;
          np.x += ey * 0.16;
          np.y -= uTime * 0.010;

          float nb = cloudFbm(np + vec3(0.11, 0.23, 0.37));        // big billows
          float nd = cloudFbm(np * 2.35 + vec3(4.1, 1.7, 6.3));    // medium erosion
          float nh = cloudFbm(np * 4.6 + vec3(2.7, 8.3, 1.1));     // fine detail

          // Cap: oblate ellipsoid + a fat torus rolling round the rim.  The
          // ellipsoid metric is perturbed by noise so the boundary is lumpy.
          float er = rad / capR;
          float e = sqrt(max(0.0, er * er + ey * ey)) + (nb - 0.5) * 0.34 + (nh - 0.5) * 0.16;
          float cap = 1.0 - smoothstep(0.66, 1.02, e);
          float tor = exp(-pow((er - 0.66) / 0.25, 2.0)) * exp(-pow(ey / 0.60, 2.0));
          cap = min(1.8, cap * 0.9 + tor * 1.25);

          // Stem: column of dark smoke sucked up from the ground.
          float stemR = 15.0 + 9.0 * (1.0 - exp(-t / 1.4)) + tm * 0.35;
          float flare = 1.0 + 1.5 * smoothstep(capY * 0.5, capY, q.y);
          float stem = (1.0 - smoothstep(stemR * flare * 0.30, stemR * flare, rad)) *
                       (1.0 - smoothstep(capY - 70.0, capY + 8.0, q.y)) * smoothstep(0.0, 8.0, q.y);

          // Ground skirt: dust pushed out by the blast wave.
          float baseR = 55.0 + 150.0 * (1.0 - exp(-t / 2.8)) + tm * 1.3;
          float base = exp(-pow((q.y - 7.0) / 15.0, 2.0)) *
                       (1.0 - smoothstep(baseR * 0.25, baseR, rad)) * 0.9;

          capWeight = smoothstep(0.10, 0.60, cap);
          if (cap < 0.02 && stem < 0.02 && base < 0.02) return 0.0;

          // Cap: billowy erosion (sparse wisps at the rim, dense core).
          float n = nb * 0.55 + nh * 0.45;
          float densCap = smoothstep(0.05, 0.55, cap * 1.05 - (1.0 - n) * 0.75);
          // Stem and ground skirt are much denser (short optical path).
          float densStem = max(stem, base * 0.8) * (0.75 + 0.5 * nd) * 3.0;
          return clamp(densCap + densStem, 0.0, 5.0);
        }

        vec3 capAlbedo(float c) {
          vec3 a = vec3(1.0, 0.96, 0.72);
          a = mix(a, vec3(1.0, 0.86, 0.48), smoothstep(0.0, 0.08, c));
          a = mix(a, vec3(1.0, 0.66, 0.24), smoothstep(0.08, 0.30, c));
          a = mix(a, vec3(0.62, 0.54, 0.38), smoothstep(0.30, 0.46, c));
          a = mix(a, vec3(0.34, 0.31, 0.28), smoothstep(0.46, 0.62, c));
          a = mix(a, vec3(0.16, 0.15, 0.14), smoothstep(0.62, 0.76, c));
          return a;
        }

        vec3 nukeColor(vec3 wp, float capWeight, float lit) {
          float t = uTime;
          vec3 q = wp - uGround;
          float c = clamp(t / 24.0, 0.0, 1.0);
          vec3 albedo = capAlbedo(c);
          vec3 base = mix(vec3(0.16, 0.15, 0.14), albedo, capWeight);

          // Shadow sample towards the sun (computed by the caller) drives the
          // warm sun lobe; a cool sky ambient fills the shadowed side.
          vec3 col = base * (vec3(0.22, 0.26, 0.32) + vec3(1.0, 0.92, 0.80) * (0.16 + 0.95 * lit));

          // Heat glow: yellow-white -> orange, fading over the first seconds.
          float hot = exp(-t / 1.6);
          vec3 emitCol = mix(vec3(1.0, 0.36, 0.08), vec3(1.0, 0.92, 0.62), smoothstep(0.2, 0.9, hot));
          col += emitCol * capWeight * pow(hot, 1.5) * 3.4;
          return col;
        }

        void main() {
          vec3 ro = cameraPosition;
          vec3 rd = normalize(vWorld - ro);
          vec3 inv = 1.0 / rd;
          vec3 t0 = (uBoxMin - ro) * inv;
          vec3 t1 = (uBoxMax - ro) * inv;
          vec3 tsm = min(t0, t1), tbg = max(t0, t1);
          float tn = max(max(tsm.x, tsm.y), tsm.z);
          float tf = min(min(tbg.x, tbg.y), tbg.z);
          tn = max(tn, 0.0);
          if (tf <= tn) discard;

          float jitter = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453);
          const int STEPS = 48;
          float stepLen = (tf - tn) / float(STEPS);
          float t = tn + stepLen * jitter;
          vec3 acc = vec3(0.0);
          float trans = 1.0;
          for (int i = 0; i < STEPS; i++) {
            if (t > tf || trans < 0.015) break;
            vec3 wp = ro + rd * t;
            float cw;
            float d = nukeDensity(wp, cw);
            if (d > 0.002) {
              float a = 1.0 - exp(-d * stepLen * 0.0031);
              if (a > 0.0004) {
                float cw2;
                float sd = nukeDensity(wp + uSunDir * 30.0, cw2);
                float lit = exp(-sd * 2.8);
                vec3 col = nukeColor(wp, cw, lit);
                acc += trans * a * col;
                trans *= 1.0 - a;
              }
            }
            t += stepLen;
          }
          float alpha = 1.0 - trans;
          if (alpha < 0.003) discard;
          gl_FragColor = vec4(acc / max(alpha, 0.0001), alpha);
        }
      `
    });

    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.material);
    this.mesh.position.set(ground.x, ground.y + this.H / 2, ground.z);
    this.mesh.scale.set(this.R * 2, this.H, this.R * 2);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);
  }

  update(dt) {
    this.time += dt;
    // Same spin curve as the old sprite cloud: fast -> medium -> slow -> stop
    // across the first ~62% of the 24 s cool-down.
    const c = Math.min(1, this.time / 24);
    const rate = c < 0.12 ? 1.0 : c < 0.32 ? 0.62 : c < 0.52 ? 0.28 : 0;
    this.spin += rate * 0.42 * dt;
    this.material.uniforms.uTime.value = this.time;
    this.material.uniforms.uSpin.value = this.spin;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/* ========================================================================== */
/*                    Raymarched smoke puffs (missiles etc.)                  */
/* ========================================================================== */

const PUFF_FRAG = `
precision highp float;
varying vec3 vWorld;
uniform sampler2D uNoiseTex;
uniform vec3 uSunDir;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uAge;
uniform float uSeed;
uniform float uDensity;
uniform vec3 uCenter;
uniform float uRadius;
${NOISE_GLSL}
void main() {
  vec3 center = uCenter;
  float R = uRadius;
  vec3 rd = normalize(vWorld - cameraPosition);
  vec3 ro = cameraPosition - center;
  float b = dot(ro, rd);
  float cc = dot(ro, ro) - R * R;
  float h = b * b - cc;
  if (h <= 0.0) discard;
  h = sqrt(h);
  float tn = max(-b - h, 0.0);
  float tf = -b + h;
  if (tf <= tn) discard;

  const int STEPS = 8;
  float dt = (tf - tn) / float(STEPS);
  float jitter = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453);
  float t = tn + dt * jitter;
  vec3 acc = vec3(0.0);
  float trans = 1.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 wp = ro + rd * t;
    vec3 lp = wp / R;
    float r = length(lp);
    if (r < 1.0) {
      vec3 np = lp * 0.82 + vec3(uSeed * 0.17, uAge * 0.05, uSeed * 0.31);
      float n = cloudFbm(np * 1.3 + 0.5);
      float fall = 1.0 - smoothstep(0.2, 1.0, r);
      float d = fall * (0.35 + 0.95 * n);
      float a = 1.0 - exp(-d * (dt / R) * uDensity);
      float lit = 0.66 + 0.34 * clamp(dot(normalize(lp + vec3(0.0, 0.3, 0.0)), uSunDir) * 0.9 + 0.25, 0.0, 1.0);
      acc += trans * a * uColor * lit;
      trans *= 1.0 - a;
    }
    t += dt;
  }
  float alpha = (1.0 - trans) * uOpacity;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(acc / max(1.0 - trans, 0.0001), alpha);
}
`;

const PUFF_VERT = `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export class VolumetricPuffSystem {
  constructor(scene) {
    this.scene = scene;
    this.puffs = [];
    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.noise = getCloudNoiseTexture();
    this.max = 320;
    this.spawnCount = 0;
  }

  spawn(opts) {
    while (this.puffs.length >= this.max) this._remove(0);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uNoiseTex: { value: this.noise },
        uSunDir: { value: SUN_DIR.clone() },
        uColor: { value: new THREE.Color(opts.color?.[0] ?? 0.95, opts.color?.[1] ?? 0.95, opts.color?.[2] ?? 0.92) },
        uOpacity: { value: opts.opacity ?? 0.6 },
        uAge: { value: 0 },
        uSeed: { value: Math.random() * 40 },
        uDensity: { value: opts.density ?? 1.2 },
        uCenter: { value: (opts.pos || new THREE.Vector3()).clone() },
        uRadius: { value: opts.r0 ?? 1 }
      },
      vertexShader: PUFF_VERT,
      fragmentShader: PUFF_FRAG
    });
    const mesh = new THREE.Mesh(this.geometry, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    mesh.position.copy(opts.pos);
    mesh.scale.setScalar(opts.r0 ?? 1);
    this.scene.add(mesh);
    const p = {
      mesh, mat,
      pos: opts.pos.clone(),
      vel: (opts.vel || new THREE.Vector3()).clone(),
      age: 0,
      life: opts.life ?? 2,
      r0: opts.r0 ?? 1,
      r1: opts.r1 ?? (opts.r0 ?? 1) * 2.5,
      opacity: opts.opacity ?? 0.6,
      rise: opts.rise ?? 0.6,
      drag: opts.drag ?? 1.0
    };
    this.puffs.push(p);
    this.spawnCount++;
    return p;
  }

  _remove(i) {
    const p = this.puffs[i];
    if (!p) return;
    this.scene.remove(p.mesh);
    p.mat.dispose();
    this.puffs.splice(i, 1);
  }

  update(dt, camera) {
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      if (p.age >= p.life) { this._remove(i); continue; }
      p.vel.y += p.rise * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
      const k = p.age / p.life;
      const ease = 1 - Math.pow(1 - k, 2.2);
      const R = p.r0 + (p.r1 - p.r0) * ease;
      p.mesh.position.copy(p.pos);
      if (camera) p.mesh.quaternion.copy(camera.quaternion);
      p.mesh.scale.set(R, R, 1);
      p.mat.uniforms.uCenter.value.copy(p.pos);
      p.mat.uniforms.uRadius.value = R;
      p.mat.uniforms.uAge.value = p.age;
      p.mat.uniforms.uOpacity.value = p.opacity * Math.min(1, p.age / 0.10) * Math.pow(Math.max(0, 1 - k), 1.2);
    }
  }

  clear() {
    while (this.puffs.length) this._remove(this.puffs.length - 1);
  }
}

/* ========================================================================== */
/*        Continuous volumetric missile smoke trail (capsule segments)        */
/* ========================================================================== */

const TRAIL_FRAG = `
precision highp float;
varying vec3 vWorld;
uniform sampler2D uNoiseTex;
uniform vec3 uSunDir;
uniform vec3 uColor;
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uMin;
uniform vec3 uMax;
uniform float uR;
uniform float uOpacity;
uniform float uSeed;
uniform float uAge;
uniform float uDensity;
${NOISE_GLSL}
void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorld - ro);
  vec3 inv = 1.0 / rd;
  vec3 t0 = (uMin - ro) * inv;
  vec3 t1 = (uMax - ro) * inv;
  vec3 tsm = min(t0, t1), tbg = max(t0, t1);
  float tn = max(max(tsm.x, tsm.y), tsm.z);
  float tf = min(min(tbg.x, tbg.y), tbg.z);
  tn = max(tn, 0.0);
  if (tf <= tn) discard;

  vec3 ab = uB - uA;
  float ab2 = max(dot(ab, ab), 0.0001);
  const int STEPS = 18;
  float dt = (tf - tn) / float(STEPS);
  float jitter = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453);
  float t = tn + dt * jitter;
  vec3 acc = vec3(0.0);
  float trans = 1.0;
  for (int i = 0; i < STEPS; i++) {
    if (t > tf || trans < 0.02) break;
    vec3 p = ro + rd * t;
    float s = clamp(dot(p - uA, ab) / ab2, 0.0, 1.0);
    vec3 c = uA + ab * s;
    vec3 dv = p - c;
    float dist = length(dv);
    float rd = dist / max(uR, 0.01);
    if (rd < 1.0) {
      float n = cloudFbm(p * 0.16 + vec3(uSeed * 0.13, uAge * 0.04, uSeed * 0.31));
      float base = (1.0 - smoothstep(0.15, 1.0, rd)) * (0.45 + 0.75 * n);
      float a = 1.0 - exp(-base * dt * uDensity / max(uR, 0.05));
      float lit = 0.66 + 0.34 * clamp(dot(normalize(dv + vec3(0.0, 0.01, 0.0)), uSunDir) * 0.9 + 0.25, 0.0, 1.0);
      acc += trans * a * uColor * lit;
      trans *= 1.0 - a;
    }
    t += dt;
  }
  float alpha = (1.0 - trans) * uOpacity;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(acc / max(1.0 - trans, 0.0001), alpha);
}
`;

const TRAIL_VERT = `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export class VolumetricTrail {
  constructor(scene) {
    this.scene = scene;
    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.noise = getCloudNoiseTexture();
    this.segments = [];
    this.max = 160;
    this._q = new THREE.Quaternion();
    this._m = new THREE.Matrix4();
    this._x = new THREE.Vector3();
    this._y = new THREE.Vector3();
    this._z = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._a = new THREE.Vector3();
    this._b = new THREE.Vector3();
    this._mn = new THREE.Vector3();
    this._mx = new THREE.Vector3();
  }

  /** Add one smoke capsule spanning a straight line from a to b. */
  spawn(a, b, radius, opts = {}) {
    while (this.segments.length >= this.max) this._remove(0);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uNoiseTex: { value: this.noise },
        uSunDir: { value: SUN_DIR.clone() },
        uColor: { value: new THREE.Color(opts.color?.[0] ?? 0.95, opts.color?.[1] ?? 0.95, opts.color?.[2] ?? 0.92) },
        uA: { value: a.clone() },
        uB: { value: b.clone() },
        uMin: { value: new THREE.Vector3() },
        uMax: { value: new THREE.Vector3() },
        uR: { value: radius },
        uOpacity: { value: opts.opacity ?? 0.55 },
        uSeed: { value: Math.random() * 40 },
        uAge: { value: 0 },
        uDensity: { value: opts.density ?? 1.25 }
      },
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG
    });
    const mesh = new THREE.Mesh(this.geometry, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    mesh.visible = false;
    this.scene.add(mesh);
    const seg = {
      mesh, mat,
      a: a.clone(), b: b.clone(),
      radius,
      age: 0,
      life: opts.life ?? 1.7,
      opacity: opts.opacity ?? 0.55,
      seed: mat.uniforms.uSeed.value
    };
    this.segments.push(seg);
    this._place(seg, null);
    return seg;
  }

  _place(seg, camera) {
    const { a, b } = seg;
    const k = seg.age / seg.life;
    const grow = 1 + 0.95 * (1 - Math.pow(1 - Math.min(1, k), 2.2));
    const r = seg.radius * grow;
    this._v.copy(b).sub(a);
    const len = this._v.length();
    if (len < 0.001) { seg.mesh.visible = false; return; }
    this._v.divideScalar(len);            // axis (forward)
    const mid = this._mn.copy(a).add(b).multiplyScalar(0.5);
    if (camera) {
      this._z.copy(camera.position).sub(mid);
      if (this._z.lengthSq() < 1e-6) this._z.set(0, 0, 1);
      this._x.crossVectors(this._v, this._z);
      if (this._x.lengthSq() < 1e-5) this._x.set(1, 0, 0); else this._x.normalize();
      this._y.crossVectors(this._x, this._v);
      if (this._y.lengthSq() < 1e-5) this._y.set(0, 1, 0); else this._y.normalize();
      this._z.crossVectors(this._x, this._y);
      if (this._z.lengthSq() < 1e-5) this._z.set(0, 0, 1); else this._z.normalize();
      this._m.makeBasis(this._x, this._v, this._z);
      seg.mesh.quaternion.setFromRotationMatrix(this._m);
    }
    seg.mesh.position.copy(mid);
    seg.mesh.scale.set(Math.max(0.01, r * 1.18), len * 0.5 + r * 1.18, 1);
    // Only show once we have a valid camera-facing orientation (update()).
    seg.mesh.visible = !!camera;
    // World-space AABB of the capsule for ray entry/exit.
    this._mn.copy(a).min(b);
    this._mx.copy(a).max(b);
    this._mn.x -= r; this._mn.y -= r; this._mn.z -= r;
    this._mx.x += r; this._mx.y += r; this._mx.z += r;
    const u = seg.mat.uniforms;
    u.uMin.value.copy(this._mn);
    u.uMax.value.copy(this._mx);
    u.uR.value = r;
    u.uAge.value = seg.age;
    u.uOpacity.value = seg.opacity * Math.min(1, seg.age / 0.06) * Math.pow(Math.max(0, 1 - k), 1.25);
  }

  _remove(i) {
    const seg = this.segments[i];
    if (!seg) return;
    this.scene.remove(seg.mesh);
    seg.mat.dispose();
    this.segments.splice(i, 1);
  }

  update(dt, camera) {
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const seg = this.segments[i];
      seg.age += dt;
      if (seg.age >= seg.life) { this._remove(i); continue; }
      this._place(seg, camera);
    }
  }

  clear() {
    while (this.segments.length) this._remove(this.segments.length - 1);
  }
}

/* ========================================================================== */
/*                     Transonic condensation / vapour cone                  */
/* ========================================================================== */

const VAPOR_FRAG = `
precision highp float;
varying vec3 vLocal;
uniform sampler2D uNoiseTex;
uniform vec3 uSunDir;
uniform vec3 uHalf;
uniform vec3 uSize;
uniform mat4 uInvModel;
uniform float uTime;
uniform float uVapor;
uniform float uSpan;
uniform float uLength;
${NOISE_GLSL}
void main() {
  // uInvModel gives mesh-local (unit box) coords; scale to local metres so it
  // matches vLocal (position * uSize).
  vec3 ro = (uInvModel * vec4(cameraPosition, 1.0)).xyz * uSize;
  vec3 rd = normalize(vLocal - ro);
  vec3 inv = 1.0 / rd;
  vec3 t0 = (-uHalf - ro) * inv;
  vec3 t1 = (uHalf - ro) * inv;
  vec3 tsm = min(t0, t1), tbg = max(t0, t1);
  float tn = max(max(tsm.x, tsm.y), tsm.z);
  float tf = min(min(tbg.x, tbg.y), tbg.z);
  tn = max(tn, 0.0);
  if (tf <= tn) discard;

  const int STEPS = 26;
  float dt = (tf - tn) / float(STEPS);
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float t = tn + dt * jitter;
  vec3 acc = vec3(0.0);
  float trans = 1.0;
  float L = uLength;
  float span = uSpan;
  for (int i = 0; i < STEPS; i++) {
    if (t > tf || trans < 0.02) break;
    vec3 q = ro + rd * t;
    float zN = q.z / L;
    // Main vapour collar: cone opens backwards from the cockpit/wing root.
    float s = clamp((0.16 - zN) / 0.52, 0.0, 1.0);
    float mask = (1.0 - smoothstep(0.11, 0.17, zN)) * (1.0 - smoothstep(0.55, 0.95, s));
    float coneR = L * (0.018 + 0.155 * s);
    float rr = length(vec2(q.x * 0.90, q.y * 1.15));
    float shell = exp(-pow((rr - coneR * 0.72) / (0.16 + coneR * 0.45), 2.0));
    float core = exp(-pow(rr / (coneR * 0.60 + 0.08), 2.0)) * 0.55;
    float n = cloudFbm(vec3(q.x * 0.16, q.y * 0.16, q.z * 0.12) + vec3(0.0, 0.0, uTime * 0.05));
    float d = (shell + core) * mask * smoothstep(0.20, 0.75, n + 0.35 * shell);
    // Wingtip vortex streaks trailing back from the wingtips.
    float tipX = span * 0.46;
    vec2 tip = vec2(abs(q.x) - tipX, q.y + 0.15);
    float ts = clamp((-zN - 0.0) / 0.50, 0.0, 1.0);
    float tipMask = (1.0 - smoothstep(-0.05, 0.02, zN)) * (1.0 - smoothstep(0.45, 0.85, ts));
    float tipD = exp(-dot(tip, tip) / pow(0.25 + 0.15 * ts, 2.0)) * tipMask * 0.9 * smoothstep(0.25, 0.7, n + ts * 0.1);
    d += tipD;
    if (d > 0.005) {
      float a2 = 1.0 - exp(-d * dt * 0.9);
      float lit = 0.78 + 0.22 * clamp(dot(normalize(vec3(q.x + 0.001, q.y + 0.001, q.z - L * 0.05)), uSunDir) * 0.7 + 0.4, 0.0, 1.0);
      vec3 col = vec3(0.86, 0.93, 1.0) * lit;
      acc += trans * a2 * col;
      trans *= 1.0 - a2;
    }
    t += dt;
  }
  float alpha = (1.0 - trans) * uVapor;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(acc / max(1.0 - trans, 0.0001), alpha);
}
`;

const VAPOR_VERT = `
varying vec3 vLocal;
uniform vec3 uSize;
void main() {
  vLocal = position * uSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Matches the HUD/README convention: game speed 240 m/s = Mach 1. */
export const GAME_SOUND_SPEED = 240;

export class VaporCone {
  constructor(plane) {
    this.plane = plane;
    this.vapor = 0;
    this.time = 0;
    this.mesh = null;
    this.material = null;
    this.prevMach = (plane.speed || 0) / GAME_SOUND_SPEED;
    this.sonicBoomArmed = true;
  }

  _ensure() {
    if (this.mesh || !this.plane.def.plane) return;
    const p = this.plane.def.plane;
    const span = p.wingspan || 12;
    const L = p.length || 18;
    const half = new THREE.Vector3(span * 0.56, Math.max(L * 0.24, 4.5), L * 0.5);
    this.half = half;
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.BackSide,
      uniforms: {
        uNoiseTex: { value: getCloudNoiseTexture() },
        uSunDir: { value: SUN_DIR.clone() },
        uHalf: { value: half.clone() },
        uSize: { value: new THREE.Vector3(half.x * 2, half.y * 2, half.z * 2) },
        uInvModel: { value: new THREE.Matrix4() },
        uTime: { value: 0 },
        uVapor: { value: 0 },
        uSpan: { value: span },
        uLength: { value: L }
      },
      vertexShader: VAPOR_VERT,
      fragmentShader: VAPOR_FRAG
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.material);
    mesh.scale.set(half.x * 2, half.y * 2, half.z * 2);
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    mesh.visible = false;
    this.plane.object.add(mesh);
    this.mesh = mesh;
  }

  update(dt) {
    const p = this.plane;
    if (!p.alive) {
      if (this.mesh) this.mesh.visible = false;
      this.vapor = 0;
      return;
    }
    const mach = p.speed / GAME_SOUND_SPEED;
    // Transonic / supersonic condensation: near Mach 1 it appears, above it
    // it stays.  Also a high-G turn at high speed condenses vapour locally
    // (classic vapour cone during hard pulls).
    const speedRatio = p.speed / p.def.plane.maxSpeed;
    const nearMach = smoothstep(0.92, 1.03, mach);
    const g = Math.abs(p.gLoad || 1);
    const highG = smoothstep(4.6, 7.0, g) * smoothstep(0.55, 0.80, speedRatio) * 0.85;
    const target = Math.min(1, Math.max(nearMach, highG));
    const lambda = target > this.vapor ? 7 : 2.2;
    this.vapor += (target - this.vapor) * (1 - Math.exp(-lambda * dt));
    this.time += dt;

    // Supersonic crossing: for the player, a small camera kick + sound when
    // the aircraft goes from subsonic to supersonic.
    if (this.prevMach < 1 && mach >= 1 && p.isPlayer && this.sonicBoomArmed) {
      this.sonicBoomArmed = false;
      p.game.effects._shake = Math.max(p.game.effects._shake || 0, 0.45);
      p.game.audio?.shellBoom?.(0.35);
    }
    if (mach < 0.9) this.sonicBoomArmed = true;
    this.prevMach = mach;

    if (this.vapor < 0.015) {
      if (this.mesh) this.mesh.visible = false;
      return;
    }
    this._ensure();
    if (!this.mesh) return;
    this.mesh.visible = true;
    const u = this.material.uniforms;
    u.uTime.value = this.time;
    u.uVapor.value = Math.min(1, this.vapor);
    // The mesh is a child of the aircraft: its local space is aircraft space.
    this.mesh.updateWorldMatrix(true, false);
    u.uInvModel.value.copy(this.mesh.matrixWorld).invert();
  }

  dispose() {
    if (this.mesh) {
      this.mesh.removeFromParent();
      this.mesh.geometry.dispose();
      this.material.dispose();
      this.mesh = null;
    }
  }
}

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a || 1)));
  return t * t * (3 - 2 * t);
}
