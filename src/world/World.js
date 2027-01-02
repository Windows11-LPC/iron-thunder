import * as THREE from "three";
import { MAP } from "../data/vehicles.js";
import { mulberry32, clamp, smoothstep, lerp, TAU } from "../core/Utils.js";
import { addScenery } from "./Scenery.js";
import { addSkyClouds } from "./SkyClouds.js";
import { addOcean, addCarrier } from "./Carrier.js";
import { createSkyEnvironment } from "../core/SkyEnvironment.js";

const SIZE = MAP.size;
const BOUNDARY = MAP.boundary ?? SIZE * 0.44;
const TERRAIN_CHUNK = 7000;
const TERRAIN_STEP = 2000;

/* Classic 2-D Perlin noise (seeded) for Minecraft-style terrain. */
function createPerlin(seed) {
  const rng = mulberry32(seed);
  const perm = new Uint8Array(512);
  const base = [];
  for (let i = 0; i < 256; i++) base[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = base[i & 255];
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  const mix = (a, b, t) => a + (b - a) * t;
  const grad = (h, x, y) => {
    const g = h & 7;
    const u = g < 4 ? x : y;
    const v = g < 4 ? y : x;
    return ((g & 1) ? -u : u) + ((g & 2) ? -2 * v : 2 * v);
  };
  return (x, y) => {
    const xi = Math.floor(x) & 255;
    const yi = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = fade(xf);
    const v = fade(yf);
    const aa = perm[perm[xi] + yi];
    const ab = perm[perm[xi] + yi + 1];
    const ba = perm[perm[xi + 1] + yi];
    const bb = perm[perm[xi + 1] + yi + 1];
    const x1 = mix(grad(aa, xf, yf), grad(ba, xf - 1, yf), u);
    const x2 = mix(grad(ab, xf, yf - 1), grad(bb, xf - 1, yf - 1), u);
    return mix(x1, x2, v);
  };
}

function makeNoiseTexture(size = 256, seed = 7) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(size, size);
  const rng = mulberry32(seed);
  for (let i = 0; i < size * size; i++) {
    const v = 176 + Math.floor(rng() * 62);
    const tint = rng() * 12;
    img.data[i * 4] = v - tint * 0.4;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v - tint;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  // Fine dirt flecks.
  for (let i = 0; i < 700; i++) {
    ctx.fillStyle = `rgba(64,58,36,${rng() * 0.17})`;
    const s = 1 + rng() * 2;
    ctx.fillRect(rng() * size, rng() * size, s, s);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(120, 120);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeCloudTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  for (let i = 0; i < 26; i++) {
    const x = 64 + (Math.random() - 0.5) * 70;
    const y = 64 + (Math.random() - 0.5) * 38;
    const r = 10 + Math.random() * 26;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(255,255,250,.18)");
    grad.addColorStop(1, "rgba(255,255,250,0)");
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class World {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.mode = options.mode === "sea" ? "sea" : "land";
    this.sea = this.mode === "sea";
    this.runway = null;
    this.carrier = null;
    this.ocean = null;
    this.oceanMap = null;
    this.time = 0;
    this.obstacles = [];
    this.roadPoints = [];
    this.flagMaterial = null;
    this.captureRing = null;
    this.clouds = [];
    this._rng = mulberry32(90210);
    this.noise = createPerlin(20261213);
    this.outposts = [
      { x: -760, z: -540, r: 0.3 },
      { x: 700, z: -500, r: -0.5 },
      { x: -690, z: 700, r: 0.8 },
      { x: 780, z: 650, r: -0.2 }
    ];

    this._buildSky();
    this._buildLights();
    // PBR environments: glossy surfaces (aircraft skin, canopy, metal) need an
    // env map to reflect the sky; without it everything looked matte.
    try {
      this.scene.environment = createSkyEnvironment();
      this.scene.environmentIntensity = 0.85;
    } catch (err) { console.warn("[IRON THUNDER] sky environment failed:", err); }
    if (this.sea) {
      // Open water, a stationary carrier and the shared sky. No land, roads,
      // village, capture point, scenery or ground-spawn airfield.
      const ocean = addOcean(this.scene);
      this.ocean = ocean.mesh;
      this.oceanMap = ocean.map;
      this.carrier = addCarrier(this.scene);
      this.runway = this.carrier.runway;
      this.outposts = [];
      this._buildClouds();
      try { addSkyClouds(this.scene); } catch (err) { console.warn("[IRON THUNDER] volumetric sky clouds failed:", err); }
      return;
    }
    // Long land runway starting close to the old blue airfield. It is also
    // levelled in heightAt() so every aircraft can complete a full ground roll.
    this.runway = {
      x: MAP.spawns.blue.x - 45,
      z: MAP.spawns.blue.z - 145,
      heading: 0,
      length: 300,
      width: 24
    };
    this._buildTerrain();
    this._buildRoads();
    this._buildVegetation();
    this._buildVillage();
    this._buildOutposts();
    this._buildCapturePoint();
    this._buildAirfield();
    this._buildClouds();
    this._buildAtmosphere();
    try { addScenery(this.scene, this); } catch (err) { console.warn("[IRON THUNDER] scenery build failed:", err); }
    try { addSkyClouds(this.scene); } catch (err) { console.warn("[IRON THUNDER] volumetric sky clouds failed:", err); }
  }

  /* ------------------------------ terrain ------------------------------ */
  heightAt(x, z) {
    if (this.sea) {
      const c = this.carrier;
      if (c && Math.abs(x - c.x) <= c.halfWidth && Math.abs(z - c.z) <= c.halfLength) return c.deckY;
      return 0;
    }
    const dist = Math.hypot(x - MAP.cap.x, z - MAP.cap.z);
    // Minecraft-ish octave stack: broad plateaus, rolling hills, fine grain.
    const n1 = this.noise(x * 0.0016, z * 0.0016);
    const n2 = this.noise(x * 0.0062 + 31.7, z * 0.0062 - 12.3);
    const n3 = this.noise(x * 0.019 - 7.1, z * 0.019 + 4.9);
    const ridge = 1 - Math.abs(this.noise(x * 0.0034 + 91.2, z * 0.0034 + 17.8));
    let h = n1 * 24 + n2 * 7.5 + n3 * 2.0 + ridge * ridge * 11;
    const r = Math.hypot(x, z);
    h += smoothstep(SIZE * 0.40, SIZE * 0.5, r) * 95;
    // Flat, defensible village square with a long approach ramp.
    const flatten = smoothstep(110, 30, dist);
    h = lerp(h, 0.3, flatten * 0.94);
    // Level deployment zones (wide so tanks do not spawn on a cliff).
    for (const key of ["blue", "red"]) {
      const s = MAP.spawns[key];
      const sd = Math.hypot(x - s.x, z - s.z);
      h = lerp(h, 0.2, smoothstep(170, 55, sd) * 0.97);
    }
    // Level the flank outpost pads so the houses do not float on a slope.
    for (const o of this.outposts) {
      const od = Math.hypot(x - o.x, z - o.z);
      h = lerp(h, 0.6, smoothstep(95, 28, od) * 0.92);
    }
    // Flatten a long strip under the land runway and its shoulders.
    if (this.runway) {
      const r = this.runway;
      const cx = r.x, cz = r.z + r.length * 0.5;
      const dx = Math.max(Math.abs(x - cx) - 16, 0);
      const dz = Math.max(Math.abs(z - cz) - (r.length * 0.5 + 4), 0);
      h = lerp(h, 0.2, smoothstep(86, 6, Math.hypot(dx, dz)) * 0.99);
    }
    return h;
  }

  normalAt(x, z) {
    if (this.sea) return new THREE.Vector3(0, 1, 0);
    const e = 0.65;
    const nx = this.heightAt(x - e, z) - this.heightAt(x + e, z);
    const nz = this.heightAt(x, z - e) - this.heightAt(x, z + e);
    return new THREE.Vector3(nx, 2 * e, nz).normalize();
  }

  /** True only in the naval theatre, outside the carrier's flight deck. */
  isWaterAt(x, z) {
    if (!this.sea) return false;
    const c = this.carrier;
    if (!c) return true;
    return !(Math.abs(x - c.x) <= c.halfWidth && Math.abs(z - c.z) <= c.halfLength);
  }

  _buildTerrain() {
    // A single high-detail chunk that follows the player.  The height field is
    // an infinite Perlin field, so the map is effectively as large as the
    // boundary — the mesh just slides along in 2 km steps.
    const seg = 360;
    const geo = new THREE.PlaneGeometry(TERRAIN_CHUNK, TERRAIN_CHUNK, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const colors = new Float32Array(geo.attributes.position.count * 3);
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshStandardMaterial({
      map: makeNoiseTexture(),
      vertexColors: true,
      roughness: 1,
      metalness: 0,
      color: 0xffffff
    });
    this.terrainGeo = geo;
    this.terrainCenter = new THREE.Vector3(0, 0, 0);
    this.terrain = new THREE.Mesh(geo, mat);
    this.terrain.receiveShadow = true;
    this.terrain.frustumCulled = false;
    this._positionTerrain(0, 0);
    this.scene.add(this.terrain);
  }

  _positionTerrain(cx, cz) {
    const geo = this.terrainGeo;
    const pos = geo.attributes.position;
    const colors = geo.attributes.color.array;
    const rng = mulberry32(4411 + Math.round(cx / 10) * 7 + Math.round(cz / 10) * 13);
    const c = new THREE.Color();
    const low = new THREE.Color(0x53623b);
    const high = new THREE.Color(0x737a52);
    const dirt = new THREE.Color(0x746b4d);
    const capColor = new THREE.Color(0x6b7049);
    for (let i = 0; i < pos.count; i++) {
      const wx = cx + pos.getX(i);
      const wz = cz + pos.getZ(i);
      const h = this.heightAt(wx, wz);
      pos.setY(i, h);
      const dist = Math.hypot(wx - MAP.cap.x, wz - MAP.cap.z);
      const slope = Math.abs(this.heightAt(wx + 1.4, wz) - h) + Math.abs(this.heightAt(wx, wz + 1.4) - h);
      const noise = rng();
      c.copy(low).lerp(high, clamp((h + 8) / 34, 0, 1) * 0.6 + noise * 0.25);
      if (slope > 0.6) c.lerp(dirt, clamp((slope - 0.6) * 0.35, 0, 0.38));
      if (dist < 24) c.lerp(capColor, 0.25);
      const shade = 0.82 + noise * 0.25;
      colors[i * 3] = c.r * shade;
      colors[i * 3 + 1] = c.g * shade;
      colors[i * 3 + 2] = c.b * shade;
    }
    pos.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    this.terrain.position.set(cx, 0, cz);
    this.terrainCenter.set(cx, 0, cz);
  }

  _buildSky() {
    const vertexShader = `
      varying vec3 vWorld;
      void main() {
        vWorld = (modelMatrix * vec4(position,1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }`;
    const fragmentShader = `
      varying vec3 vWorld;
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 bottomColor;
      void main() {
        float h = normalize(vWorld).y;
        vec3 c = mix(bottomColor, midColor, smoothstep(-0.05, 0.24, h));
        c = mix(c, topColor, smoothstep(0.18, 0.72, h));
        gl_FragColor = vec4(c, 1.0);
      }`;
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(2100, SIZE * 1.15), 32, 18),
      new THREE.ShaderMaterial({
        vertexShader, fragmentShader,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          topColor: { value: new THREE.Color(0x4f7391) },
          midColor: { value: new THREE.Color(0xaab6ac) },
          bottomColor: { value: new THREE.Color(0xd8c9a5) }
        }
      })
    );
    sky.name = "sky";
    sky.renderOrder = -10;
    this.scene.add(sky);
    this.sky = sky;

    const sunCanvas = document.createElement("canvas");
    sunCanvas.width = sunCanvas.height = 128;
    const ctx = sunCanvas.getContext("2d");
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255,250,224,1)");
    g.addColorStop(0.14, "rgba(255,243,194,.95)");
    g.addColorStop(0.45, "rgba(255,219,151,.28)");
    g.addColorStop(1, "rgba(255,215,150,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const sunTex = new THREE.CanvasTexture(sunCanvas);
    const sun = new THREE.Sprite(new THREE.SpriteMaterial({
      map: sunTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false
    }));
    sun.scale.setScalar(130);
    sun.position.set(-900, 620, 430);
    this.scene.add(sun);
    // Keep a handle so follow() can carry the sun sprite with the player.
    this.sunSprite = sun;

    this.scene.fog = new THREE.FogExp2(0xb8bda9, 0.00042);
  }

  _buildLights() {
    const hemi = new THREE.HemisphereLight(0xbfd6e8, 0x625e42, 1.22);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff0cc, 2.45);
    sun.position.set(-150, 210, 95);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    // The shadow frustum follows the player (World.follow).  It used to be
    // ±135 m around the ground point, which left aircraft at 280 m altitude
    // (their shadow lands ~200 m down-sun) outside the map.  Widen to ±300 m
    // and extend the far plane so planes and tall scenery cast ground shadows.
    sun.shadow.camera.left = -300;
    sun.shadow.camera.right = 300;
    sun.shadow.camera.top = 300;
    sun.shadow.camera.bottom = -300;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 950;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.045;
    sun.target.position.set(0, 0, 0);
    this.scene.add(sun, sun.target);
    this.sun = sun;

    const fill = new THREE.DirectionalLight(0x8da6ba, 0.35);
    fill.position.set(130, 70, -120);
    this.scene.add(fill);
  }

  /* ------------------------------- roads ------------------------------- */
  _makeRibbon(points, width, color, yOffset = 0.055) {
    const verts = [];
    const uvs = [];
    const indices = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      let dx = next.x - prev.x;
      let dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      const nx = -dz;
      const nz = dx;
      const half = width / 2;
      for (const side of [-1, 1]) {
        const x = p.x + nx * half * side;
        const z = p.z + nz * half * side;
        verts.push(x, this.heightAt(x, z) + yOffset, z);
        uvs.push(side < 0 ? 0 : 1, i / (points.length - 1) * 14);
      }
      if (i > 0) {
        const a = (i - 1) * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color, roughness: 1, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  _buildRoads() {
    const E = SIZE * 0.44;
    const route = [
      new THREE.Vector3(0, 0, -E),
      new THREE.Vector3(2, 0, -E * 0.8),
      new THREE.Vector3(-12, 0, -E * 0.58),
      new THREE.Vector3(-20, 0, -E * 0.36),
      new THREE.Vector3(-10, 0, -E * 0.17),
      new THREE.Vector3(MAP.cap.x, 0, MAP.cap.z),
      new THREE.Vector3(12, 0, E * 0.16),
      new THREE.Vector3(6, 0, E * 0.38),
      new THREE.Vector3(-4, 0, E * 0.62),
      new THREE.Vector3(2, 0, E)
    ];
    const curve = new THREE.CatmullRomCurve3(route, false, "catmullrom", 0.2);
    this.roadCurve = curve;
    this.roadPoints = curve.getPoints(260);
    this.scene.add(this._makeRibbon(this.roadPoints, 11.5, 0x5b5744, 0.04));
    this.scene.add(this._makeRibbon(this.roadPoints, 7.2, 0x7a7156, 0.075));

    // Two dirt tracks peeling off towards the flanks.
    const sideRoute = [
      new THREE.Vector3(-E * 0.58, 0, -E * 0.34),
      new THREE.Vector3(-E * 0.4, 0, -E * 0.27),
      new THREE.Vector3(-E * 0.2, 0, -E * 0.12),
      new THREE.Vector3(-22, 0, -10)
    ];
    const sideCurve = new THREE.CatmullRomCurve3(sideRoute, false, "catmullrom", 0.25);
    const sidePts = sideCurve.getPoints(80);
    this.scene.add(this._makeRibbon(sidePts, 6.5, 0x6c6249, 0.055));

    const sideRoute2 = [
      new THREE.Vector3(24, 0, 18),
      new THREE.Vector3(E * 0.18, 0, E * 0.14),
      new THREE.Vector3(E * 0.32, 0, E * 0.28),
      new THREE.Vector3(E * 0.3, 0, E * 0.34)
    ];
    const sideCurve2 = new THREE.CatmullRomCurve3(sideRoute2, false, "catmullrom", 0.25);
    this.scene.add(this._makeRibbon(sideCurve2.getPoints(70), 5.8, 0x6c6249, 0.055));

    // Tracks out to the flank outposts.
    for (const o of this.outposts) {
      const track = [
        new THREE.Vector3(MAP.cap.x, 0, MAP.cap.z),
        new THREE.Vector3(o.x * 0.32, 0, o.z * 0.28),
        new THREE.Vector3(o.x * 0.62, 0, o.z * 0.6),
        new THREE.Vector3(o.x, 0, o.z)
      ];
      const c = new THREE.CatmullRomCurve3(track, false, "catmullrom", 0.25);
      this.scene.add(this._makeRibbon(c.getPoints(50), 4.6, 0x6a6048, 0.05));
    }
  }

  _distanceToRoad(x, z) {
    let best = 999;
    for (let i = 0; i < this.roadPoints.length; i += 2) {
      const p = this.roadPoints[i];
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < best) best = d;
    }
    return best;
  }

  /* ---------------------------- vegetation ----------------------------- */
  _buildVegetation() {
    const rng = mulberry32(1337);
    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.34, 3.6, 6);
    const leafGeo = new THREE.ConeGeometry(2.2, 5.6, 7);
    const leafGeo2 = new THREE.ConeGeometry(1.55, 3.2, 7);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x423b2c, roughness: 1 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4a5b34, roughness: 1 });

    const positions = [];
    let attempts = 0;
    while (positions.length < 1500 && attempts < 18000) {
      attempts++;
      const x = (rng() - 0.5) * 5200;
      const z = (rng() - 0.5) * 5200;
      const distCap = Math.hypot(x - MAP.cap.x, z - MAP.cap.z);
      if (distCap < 28) continue;
      if (Math.hypot(x - MAP.spawns.blue.x, z - MAP.spawns.blue.z) < 34) continue;
      if (Math.hypot(x - MAP.spawns.red.x, z - MAP.spawns.red.z) < 34) continue;
      if (this._distanceToRoad(x, z) < 8) continue;
      if (Math.hypot(x, z) > BOUNDARY - 28) continue;
      positions.push({ x, z, s: 0.7 + rng() * 0.85, r: rng() * TAU });
    }

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, positions.length);
    const foliage = new THREE.InstancedMesh(leafGeo, leafMat, positions.length);
    const foliage2 = new THREE.InstancedMesh(leafGeo2, leafMat, positions.length);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    positions.forEach((t, i) => {
      const y = this.heightAt(t.x, t.z);
      dummy.position.set(t.x, y + 1.5 * t.s, t.z);
      dummy.rotation.set(0, t.r, 0);
      dummy.scale.set(t.s, t.s, t.s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, y + 4.8 * t.s, t.z);
      dummy.rotation.set(0, t.r + 0.3, 0);
      dummy.updateMatrix();
      foliage.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, y + 6.5 * t.s, t.z);
      dummy.rotation.set(0, t.r + 0.9, 0);
      dummy.updateMatrix();
      foliage2.setMatrixAt(i, dummy.matrix);

      const shade = 0.8 + rng() * 0.45;
      color.setRGB(0.33 * shade, 0.42 * shade, 0.24 * shade);
      foliage.setColorAt(i, color);
      color.multiplyScalar(1.18);
      foliage2.setColorAt(i, color);
    });
    trunks.castShadow = true;
    foliage.castShadow = true;
    foliage.receiveShadow = true;
    foliage2.castShadow = true;
    this.scene.add(trunks, foliage, foliage2);

    // Bushes.
    const bushGeo = new THREE.IcosahedronGeometry(0.9, 0);
    const bushMat = new THREE.MeshStandardMaterial({ color: 0x4a5434, roughness: 1, flatShading: true });
    const bushes = new THREE.InstancedMesh(bushGeo, bushMat, 820);
    for (let i = 0; i < 820; i++) {
      const x = (rng() - 0.5) * 5200;
      const z = (rng() - 0.5) * 5200;
      const y = this.heightAt(x, z);
      dummy.position.set(x, y + 0.55, z);
      dummy.rotation.set(rng(), rng() * TAU, rng() * 0.3);
      const s = 0.5 + rng() * 1.2;
      dummy.scale.set(s, s * 0.75, s);
      dummy.updateMatrix();
      bushes.setMatrixAt(i, dummy.matrix);
    }
    bushes.castShadow = true;
    this.scene.add(bushes);

    // Rocks.
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x6b6d5f, roughness: 0.98, flatShading: true });
    const rockPositions = [];
    for (let i = 0; i < 520 && rockPositions.length < 300; i++) {
      const x = (rng() - 0.5) * 5200;
      const z = (rng() - 0.5) * 5200;
      if (this._distanceToRoad(x, z) < 12) continue;
      if (Math.hypot(x - MAP.cap.x, z - MAP.cap.z) < 38) continue;
      if (Math.hypot(x - MAP.spawns.blue.x, z - MAP.spawns.blue.z) < 30) continue;
      if (Math.hypot(x - MAP.spawns.red.x, z - MAP.spawns.red.z) < 30) continue;
      rockPositions.push({ x, z, s: 0.3 + rng() * 1.1, rx: rng(), ry: rng() * TAU, rz: rng() });
    }
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockPositions.length);
    rockPositions.forEach((r, i) => {
      const y = this.heightAt(r.x, r.z);
      dummy.position.set(r.x, y + r.s * 0.32, r.z);
      dummy.rotation.set(r.rx, r.ry, r.rz);
      dummy.scale.set(r.s * 1.5, r.s * 0.7, r.s);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
    });
    rocks.castShadow = true;
    rocks.receiveShadow = true;
    this.scene.add(rocks);
  }

  /* ----------------------------- settlement ---------------------------- */
  _house(x, z, ry, w, d, h, wallColor, roofColor) {
    const group = new THREE.Group();
    const y = this.heightAt(x, z);
    group.position.set(x, y, z);
    group.rotation.y = ry;

    const wallMat = new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.95 });
    const roofMat = new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.9 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x4a3a29, roughness: 1 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x242a24, roughness: 0.3, metalness: 0.2 });

    const base = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
    base.position.y = h / 2;
    base.castShadow = base.receiveShadow = true;
    group.add(base);

    const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.01, Math.min(w, d) * 0.72, 2.1, 4), roofMat);
    roof.rotation.y = Math.PI / 4;
    roof.position.y = h + 1.02;
    roof.scale.set(1, 1, d / w);
    roof.castShadow = true;
    group.add(roof);

    const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.3, 0.5), new THREE.MeshStandardMaterial({ color: 0x6d6252, roughness: 1 }));
    chimney.position.set(w * 0.22, h + 1.5, -d * 0.18);
    chimney.castShadow = true;
    group.add(chimney);

    const door = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.0, 0.08), woodMat);
    door.position.set(-w * 0.18, 1.0, d / 2 + 0.03);
    group.add(door);

    for (const sx of [-w * 0.32, w * 0.28]) {
      const windowMesh = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.68, 0.06), glassMat);
      windowMesh.position.set(sx, 1.7, d / 2 + 0.04);
      group.add(windowMesh);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.82, 0.03), woodMat);
      frame.position.set(sx, 1.7, d / 2 + 0.01);
      group.add(frame);
    }

    this.scene.add(group);
    this.obstacles.push({
      minX: x - Math.max(w, d) * 0.53,
      maxX: x + Math.max(w, d) * 0.53,
      minZ: z - Math.max(w, d) * 0.53,
      maxZ: z + Math.max(w, d) * 0.53,
      type: "building"
    });
    return group;
  }

  _buildVillage() {
    this._house(-40, 28, 0.16, 9, 7, 4.2, 0x9a8f76, 0x5a4233);
    this._house(-57, 40, -0.1, 11, 8, 4.8, 0x8f856f, 0x544034);
    this._house(41, 23, -0.32, 8, 7, 4.0, 0xa0967f, 0x624634);
    this._house(57, 38, 0.22, 10, 8, 4.4, 0x988d75, 0x4b3d31);
    this._house(-47, -34, 0.5, 9, 6, 3.8, 0x918873, 0x5c4737);
    this._house(49, -46, 0.12, 12, 8, 5.0, 0x9d927c, 0x513f33);
    this._house(75, -4, 0.74, 7, 9, 4.0, 0x8b826d, 0x5e4636);

    // Church / landmark tower.
    const tower = new THREE.Group();
    const tx = -74, tz = 46;
    const ty = this.heightAt(tx, tz);
    tower.position.set(tx, ty, tz);
    tower.rotation.y = 0.16;
    const stone = new THREE.MeshStandardMaterial({ color: 0x958d7b, roughness: 0.95 });
    const roof = new THREE.MeshStandardMaterial({ color: 0x48423b, roughness: 0.9 });
    const nave = new THREE.Mesh(new THREE.BoxGeometry(11, 6, 17), stone);
    nave.position.y = 3; nave.castShadow = nave.receiveShadow = true; tower.add(nave);
    const spireBase = new THREE.Mesh(new THREE.BoxGeometry(5.5, 13, 5.5), stone);
    spireBase.position.set(0, 6.5, 7.5); spireBase.castShadow = true; tower.add(spireBase);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.8, 8, 4), roof);
    spire.position.set(0, 17, 7.5); spire.rotation.y = Math.PI / 4; spire.castShadow = true; tower.add(spire);
    const roofNave = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 6.4, 3.2, 3), roof);
    roofNave.rotation.y = Math.PI / 2; roofNave.position.y = 7.6; roofNave.castShadow = true; tower.add(roofNave);
    this.scene.add(tower);
    this.obstacles.push({ minX: tx - 7, maxX: tx + 7, minZ: tz - 10, maxZ: tz + 12, type: "building" });

    // Hay bales.
    const hayMat = new THREE.MeshStandardMaterial({ color: 0x9c8748, roughness: 1 });
    const rng = mulberry32(5150);
    for (let i = 0; i < 24; i++) {
      const x = (rng() - 0.5) * SIZE * 0.6;
      const z = (rng() - 0.5) * SIZE * 0.6;
      if (Math.hypot(x - MAP.cap.x, z - MAP.cap.z) < 30) continue;
      if (this._distanceToRoad(x, z) < 7) continue;
      const bale = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 1.3, 10), hayMat);
      bale.rotation.z = Math.PI / 2;
      bale.position.set(x, this.heightAt(x, z) + 0.84, z);
      bale.rotation.y = rng() * TAU;
      bale.castShadow = true;
      this.scene.add(bale);
    }

    // Fence posts around the village edge.
    const postMat = new THREE.MeshStandardMaterial({ color: 0x4b3c2b, roughness: 1 });
    const postGeo = new THREE.BoxGeometry(0.12, 1.1, 0.12);
    for (let i = 0; i < 38; i++) {
      const a = (i / 38) * TAU;
      const r = 19;
      const x = MAP.cap.x + Math.cos(a) * r;
      const z = MAP.cap.z + Math.sin(a) * r;
      if (i > 6 && i < 13) continue;
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(x, this.heightAt(x, z) + 0.55, z);
      post.rotation.y = a;
      this.scene.add(post);
    }
  }

  /* --------------------------- flank outposts -------------------------- */
  _buildOutposts() {
    const rng = mulberry32(7717);
    const tentMat = new THREE.MeshStandardMaterial({ color: 0x4d5441, roughness: 1 });
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x5c5039, roughness: 1 });
    const bagMat = new THREE.MeshStandardMaterial({ color: 0x887b55, roughness: 1 });
    const bagGeo = new THREE.BoxGeometry(1.25, 0.35, 0.55);
    const wallColors = [[0x9a8f76, 0x5a4233], [0x8f856f, 0x544034], [0x918873, 0x5c4737]];

    for (const o of this.outposts) {
      const pair = wallColors[Math.floor(rng() * wallColors.length)];
      this._house(o.x - 13, o.z - 8, o.r, 9, 7, 4.2, pair[0], pair[1]);
      this._house(o.x + 16, o.z + 10, o.r + 0.35, 8, 6.5, 3.9, pair[0], pair[1]);

      for (let i = 0; i < 2; i++) {
        const tx = o.x + (i - 0.5) * 22;
        const tz = o.z + 25;
        const tent = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 3.6, 2.8, 4), tentMat);
        tent.rotation.y = Math.PI / 4 + o.r;
        tent.position.set(tx, this.heightAt(tx, tz) + 1.4, tz);
        tent.scale.set(1.2, 1, 0.7);
        tent.castShadow = true;
        this.scene.add(tent);
      }

      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU;
        const bx = o.x + Math.cos(a) * 26;
        const bz = o.z + Math.sin(a) * 26;
        for (let row = 0; row < 2; row++) {
          const bag = new THREE.Mesh(bagGeo, bagMat);
          bag.position.set(bx, this.heightAt(bx, bz) + 0.2 + row * 0.31, bz);
          bag.rotation.y = -a + Math.PI / 2;
          bag.castShadow = true;
          this.scene.add(bag);
        }
      }

      for (let i = 0; i < 3; i++) {
        const crate = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.9, 1.0), crateMat);
        crate.position.set(o.x + 6 + i * 0.8, this.heightAt(o.x + 6, o.z - 18) + 0.45, o.z - 18 - i * 0.5);
        crate.rotation.y = i * 0.22;
        crate.castShadow = true;
        this.scene.add(crate);
      }
    }
  }

  /* --------------------------- capture point --------------------------- */
  _buildCapturePoint() {
    const { x, z, radius } = MAP.cap;
    const y = this.heightAt(x, z);

    const ringGeo = new THREE.RingGeometry(radius - 1.1, radius, 64);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xd0d94f, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(x, y + 0.12, z);
    this.scene.add(ring);
    this.captureRing = ring;

    const innerGeo = new THREE.CircleGeometry(radius - 1, 48);
    innerGeo.rotateX(-Math.PI / 2);
    const inner = new THREE.Mesh(innerGeo, new THREE.MeshBasicMaterial({
      color: 0xcbd44f, transparent: true, opacity: 0.035, depthWrite: false
    }));
    inner.position.set(x, y + 0.08, z);
    this.scene.add(inner);

    // Flagpole.
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x585a52, metalness: 0.5, roughness: 0.5 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.11, 7.5, 8), poleMat);
    pole.position.set(x, y + 3.75, z);
    pole.castShadow = true;
    this.scene.add(pole);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.8, 0.35, 8), new THREE.MeshStandardMaterial({ color: 0x58594d, roughness: 1 }));
    base.position.set(x, y + 0.18, z);
    this.scene.add(base);

    // Cloth flag.
    const flagGeo = new THREE.PlaneGeometry(4.2, 2.5, 14, 6);
    flagGeo.translate(2.1, 0, 0);
    const flagMat = new THREE.MeshStandardMaterial({
      color: 0x9da292, roughness: 0.9, side: THREE.DoubleSide
    });
    const flag = new THREE.Mesh(flagGeo, flagMat);
    flag.position.set(x + 0.04, y + 6.1, z);
    flag.rotation.y = -0.25;
    flag.castShadow = true;
    this.scene.add(flag);
    this.flag = flag;
    this.flagMaterial = flagMat;

    // Sandbag positions around the edge (visual cover).
    const bagMat = new THREE.MeshStandardMaterial({ color: 0x887b55, roughness: 1 });
    const bagGeo = new THREE.BoxGeometry(1.25, 0.35, 0.55);
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * TAU;
      if (i % 6 === 0) continue;
      const rx = x + Math.cos(a) * (radius - 3.5);
      const rz = z + Math.sin(a) * (radius - 3.5);
      const ry = this.heightAt(rx, rz);
      for (let row = 0; row < 2; row++) {
        const bag = new THREE.Mesh(bagGeo, bagMat);
        bag.position.set(rx, ry + 0.2 + row * 0.31, rz);
        bag.rotation.y = -a + Math.PI / 2;
        bag.castShadow = true;
        this.scene.add(bag);
      }
    }

    // A couple of supply crates.
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x5c5039, roughness: 1 });
    for (let i = 0; i < 4; i++) {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.9, 1.0), crateMat);
      crate.position.set(x + 14 + i * 0.7, y + 0.45, z + 10 - i * 0.4);
      crate.rotation.y = i * 0.22;
      crate.castShadow = true;
      this.scene.add(crate);
    }
  }

  _buildAirfield() {
    const s = MAP.spawns.blue;
    const rw = this.runway;
    // Segmented runway that follows the terrain instead of a floating slab.
    const runwayGeo = new THREE.PlaneGeometry(rw.width, rw.length, 8, 56);
    runwayGeo.rotateX(-Math.PI / 2);
    const rp = runwayGeo.attributes.position;
    const cz = rw.z + rw.length * 0.5;
    for (let i = 0; i < rp.count; i++) {
      const wx = rw.x + rp.getX(i);
      const wz = cz + rp.getZ(i);
      rp.setY(i, this.heightAt(wx, wz) + 0.06);
    }
    rp.needsUpdate = true;
    runwayGeo.computeVertexNormals();
    const runway = new THREE.Mesh(
      runwayGeo,
      new THREE.MeshStandardMaterial({ color: 0x565a4f, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 })
    );
    this.scene.add(runway);
    // Runway edge lines, threshold bars and the dashed centreline.
    const edgeMat = new THREE.MeshBasicMaterial({ color: 0xb9b8a2 });
    for (const x of [rw.x - rw.width * 0.5 + 0.75, rw.x + rw.width * 0.5 - 0.75]) {
      const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.42, rw.length - 4), edgeMat);
      edge.rotation.x = -Math.PI / 2;
      edge.position.set(x, this.heightAt(x, cz) + 0.14, cz);
      this.scene.add(edge);
    }
    const bars = 26;
    for (let i = 0; i < bars; i++) {
      const dash = new THREE.Mesh(
        new THREE.PlaneGeometry(1.2, 4.5),
        new THREE.MeshBasicMaterial({ color: 0xc7c5a9 })
      );
      dash.rotation.x = -Math.PI / 2;
      const dz = cz - (bars - 1) * 0.5 * 11 + i * 11;
      dash.position.set(rw.x, this.heightAt(rw.x, dz) + 0.16, dz);
      this.scene.add(dash);
    }
    for (const end of [rw.z + 7, rw.z + rw.length - 7]) {
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        const stripe = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 10), edgeMat);
        stripe.rotation.x = -Math.PI / 2;
        const sx = rw.x + i * 4.1;
        stripe.position.set(sx, this.heightAt(sx, end) + 0.15, end);
        this.scene.add(stripe);
      }
    }
    // Tent / hangar shapes.
    const tentMat = new THREE.MeshStandardMaterial({ color: 0x4d5441, roughness: 1 });
    for (let i = 0; i < 3; i++) {
      const tent = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 4.2, 3.2, 4), tentMat);
      tent.rotation.y = Math.PI / 4;
      const tx = s.x - 72 + i * 12, tz = s.z + 32;
      tent.position.set(tx, this.heightAt(tx, tz) + 1.6, tz);
      tent.scale.set(1.2, 1, 0.7);
      tent.castShadow = true;
      this.scene.add(tent);
    }
  }

  _buildClouds() {
    const tex = makeCloudTexture();
    const rng = mulberry32(801);
    for (let i = 0; i < 34; i++) {
      const mat = new THREE.SpriteMaterial({
        map: tex, transparent: true, opacity: 0.18 + rng() * 0.2,
        depthWrite: false, fog: false
      });
      const sprite = new THREE.Sprite(mat);
      const scale = 110 + rng() * 220;
      sprite.scale.set(scale, scale * 0.42, 1);
      sprite.position.set((rng() - 0.5) * SIZE * 0.7, 260 + rng() * 320, (rng() - 0.5) * SIZE * 0.7);
      this.scene.add(sprite);
      this.clouds.push({ sprite, speed: 1.4 + rng() * 2.6 });
    }
  }

  _buildAtmosphere() {
    // Distant birds for a sense of scale.
    const geo = new THREE.BufferGeometry();
    const count = 20;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 120 - 80;
      positions[i * 3 + 1] = 40 + Math.random() * 25;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 120 - 90;
    }
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.birds = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0x2f332c, size: 0.8, sizeAttenuation: true, transparent: true, opacity: 0.55
    }));
    this.scene.add(this.birds);
  }

  /* ------------------------------ runtime ------------------------------ */
  resolveCollision(pos, radius = 1.6) {
    // Buildings.
    for (const o of this.obstacles) {
      const cx = clamp(pos.x, o.minX, o.maxX);
      const cz = clamp(pos.z, o.minZ, o.maxZ);
      let dx = pos.x - cx;
      let dz = pos.z - cz;
      let d = Math.hypot(dx, dz);
      if (d < radius) {
        if (d < 0.0001) {
          dx = 1; dz = 0; d = 1;
        }
        const push = (radius - d);
        pos.x += (dx / d) * push;
        pos.z += (dz / d) * push;
      }
    }
    // Map edge.
    const r = Math.hypot(pos.x, pos.z);
    if (r > BOUNDARY - 18) {
      const s = (BOUNDARY - 18) / r;
      pos.x *= s;
      pos.z *= s;
    }
  }

  setFlagOwner(team) {
    if (!this.flagMaterial) return;
    const color = team === "blue" ? 0x5b9fd6 : team === "red" ? 0xc95343 : 0x9da292;
    this.flagMaterial.color.setHex(color);
    this.captureRing.material.color.setHex(team === "red" ? 0xc95343 : team === "blue" ? 0x6ba5cf : 0xd0d94f);
  }

  update(dt) {
    this.time += dt;
    if (this.carrier?.update) this.carrier.update(this.time);
    if (this.oceanMap) {
      // Two slowly drifting wave layers keep the water alive at low cost.
      this.oceanMap.offset.x += dt * 0.0009;
      this.oceanMap.offset.y += dt * 0.0017;
    }
    if (this.flag) {
      const pos = this.flag.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const wave = Math.sin(x * 1.7 + this.time * 3.6 + y * 0.8) * 0.16 * (x / 4.2);
        pos.setZ(i, wave + Math.sin(x * 3.2 + this.time * 2.1) * 0.04);
      }
      pos.needsUpdate = true;
      this.flag.geometry.computeVertexNormals();
    }
    if (this.captureRing) {
      this.captureRing.material.opacity = 0.33 + Math.sin(this.time * 2.2) * 0.09;
      this.captureRing.rotation.y += dt * 0.025;
    }
    for (const c of this.clouds) {
      c.sprite.position.x += c.speed * dt;
      if (c.sprite.position.x > SIZE * 0.7) c.sprite.position.x = -SIZE * 0.7;
    }
    if (this.birds) {
      this.birds.position.x += dt * 1.2;
      if (this.birds.position.x > 100) this.birds.position.x = -100;
    }
  }

  /** Keep the shadow-casting sun centred on the local battle area. */
  follow(x, z) {
    if (this.sun) {
      this.sun.position.set(x - 150, 210, z + 95);
      this.sun.target.position.set(x, 0, z);
      this.sun.target.updateMatrixWorld();
    }
    // The sky dome has a finite radius (8050 m) and the map allows flights up
    // to 60 km: if the dome stayed at the origin the camera's far plane cut
    // the far half of it away and the sky turned black.  Carry the dome (x/z)
    // and the visual sun sprite with the player instead.  Its world-space y
    // gradient still puts the horizon at y=0.
    if (this.sky) {
      this.sky.position.x = x;
      this.sky.position.z = z;
    }
    if (this.sunSprite) {
      this.sunSprite.position.set(x - 900, 620, z + 430);
    }
    // Slide the terrain chunk in 2 km steps when the player nears its edge.
    if (this.terrain && this.terrainCenter) {
      const cx = Math.round(x / TERRAIN_STEP) * TERRAIN_STEP;
      const cz = Math.round(z / TERRAIN_STEP) * TERRAIN_STEP;
      if (cx !== this.terrainCenter.x || cz !== this.terrainCenter.z) {
        this._positionTerrain(cx, cz);
      }
    }
  }

  /** Render a top-down map to a canvas, used by the HUD minimap. */
  createMinimapBackground(size = 384) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (this.sea) {
      // Blue-water chart with a stylised carrier marker at its real position.
      const grd = ctx.createLinearGradient(0, 0, size, size);
      grd.addColorStop(0, "#0a2c40");
      grd.addColorStop(0.5, "#0b3a50");
      grd.addColorStop(1, "#082639");
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, size, size);
      const wr = mulberry32(7321);
      ctx.strokeStyle = "rgba(150,205,220,.055)";
      ctx.lineWidth = Math.max(1, size / 420);
      for (let i = 0; i < 90; i++) {
        const x = wr() * size, y = wr() * size, len = (12 + wr() * 54) * size / 384;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + len * 0.5, y - 3, x + len, y);
        ctx.stroke();
      }
      const span = SIZE * 2;
      const c = this.carrier;
      if (c) {
        const cx = (c.x / span + 0.5) * size;
        const cy = (c.z / span + 0.5) * size;
        const w = Math.max(8, ((c.halfWidth * 2) / span) * size);
        const l = Math.max(30, ((c.halfLength * 2) / span) * size);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.fillStyle = "rgba(116,136,145,.96)";
        ctx.strokeStyle = "rgba(222,231,224,.72)";
        ctx.lineWidth = 1;
        ctx.fillRect(-w / 2, -l / 2, w, l);
        ctx.strokeRect(-w / 2, -l / 2, w, l);
        ctx.strokeStyle = "rgba(228,235,224,.7)";
        ctx.beginPath();
        ctx.moveTo(0, -l / 2 + 3);
        ctx.lineTo(0, l / 2 - 3);
        ctx.stroke();
        // Island (starboard side) and the bow taper.
        ctx.fillStyle = "rgba(37,48,54,.95)";
        ctx.fillRect(w * 0.2, -l * 0.23, Math.max(2, w * 0.24), l * 0.2);
        ctx.fillStyle = "rgba(208,217,79,.9)";
        ctx.beginPath();
        ctx.moveTo(0, l / 2 + 5);
        ctx.lineTo(-w * 0.34, l / 2 - 1);
        ctx.lineTo(w * 0.34, l / 2 - 1);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // Grid.
      ctx.strokeStyle = "rgba(210,220,225,.08)";
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const p = (i / 4) * size;
        ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
      }
      return canvas;
    }
    const img = ctx.createImageData(size, size);
    const span = SIZE * 2;
    const scale = span / size;
    const sample = Math.max(2, scale);
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const x = (px / size - 0.5) * span;
        const z = (py / size - 0.5) * span;
        const h = this.heightAt(x, z);
        const hx = this.heightAt(x + sample, z) - this.heightAt(x - sample, z);
        const hz = this.heightAt(x, z + sample) - this.heightAt(x, z - sample);
        const relief = clamp(1 + (-hx * 0.55 - hz * 0.35) / sample, 0.7, 1.22);
        const t = clamp((h + 24) / 88, 0, 1);
        const r = (48 + t * 39) * relief;
        const g = (60 + t * 43) * relief;
        const b = (38 + t * 24) * relief;
        const idx = (py * size + px) * 4;
        img.data[idx] = r; img.data[idx + 1] = g; img.data[idx + 2] = b; img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Roads.
    ctx.strokeStyle = "rgba(126,113,84,.85)";
    ctx.lineWidth = Math.max(1.5, size / 130);
    ctx.beginPath();
    this.roadPoints.forEach((p, i) => {
      const px = (p.x / span + 0.5) * size;
      const py = (p.z / span + 0.5) * size;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Buildings.
    ctx.fillStyle = "rgba(35,36,29,.9)";
    for (const o of this.obstacles) {
      const x = ((o.minX + o.maxX) / 2 / span + 0.5) * size;
      const y = ((o.minZ + o.maxZ) / 2 / span + 0.5) * size;
      const w = ((o.maxX - o.minX) / span) * size;
      const h = ((o.maxZ - o.minZ) / span) * size;
      ctx.fillRect(x - w / 2, y - h / 2, w, h);
    }

    // Grid.
    ctx.strokeStyle = "rgba(210,220,195,.08)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const p = (i / 4) * size;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
    }
    return canvas;
  }
}
