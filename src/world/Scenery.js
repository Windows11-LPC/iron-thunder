/**
 * Scenery.js — low-poly set dressing for Iron Thunder.
 *
 * Adds team airbases around the two spawns, a village ring around the central
 * capture point, roadside barns / checkpoints / power lines and a few wind
 * turbines on the surrounding hills.  Everything is deterministic, grounded
 * with world.heightAt(x, z) and merged into a handful of vertex-coloured
 * MeshStandardMaterial batches (one per material per region) so the whole set
 * costs only a few dozen draw calls.
 *
 * Usage (from World.js):
 *   import { addScenery } from "./Scenery.js";
 *   addScenery(this.scene, this);
 *
 * Only world.heightAt(x, z) is required.  No colliders, animations or state
 * are registered — this module is purely visual set dressing.
 */
import * as THREE from "three";
import { MAP } from "../data/vehicles.js";
import { mulberry32 } from "../core/Utils.js";

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;
const SCENERY_SEED = 0x5ce7e2;

/* ------------------------------- palette -------------------------------- */
const C = {
  // warm concrete / stone
  concrete: 0xa7a18e,
  concreteLight: 0xb9b39f,
  concreteWarm: 0x9c937f,
  concreteDark: 0x7c796a,
  stone: 0x958d7a,
  stoneDark: 0x746d5e,
  // olive drab
  olive: 0x60684a,
  oliveDark: 0x475038,
  oliveLight: 0x7b8360,
  // rust / timber / roofs
  rust: 0x9b5c3e,
  rustDark: 0x744431,
  rustLight: 0xb0704b,
  roofTin: 0x6e6a5c,
  roofRust: 0x83523b,
  roofBrown: 0x6a4a38,
  roofSlate: 0x565149,
  wood: 0x604c36,
  woodDark: 0x3f3226,
  woodLight: 0x7e6648,
  timberRed: 0x7d4f3c,
  timberRed2: 0x744a38,
  plasterA: 0xa99c81,
  plasterB: 0x9c9079,
  plasterC: 0xb0a48a,
  plasterD: 0x8f8570,
  // sandbags / earth / hay
  sandbag: 0x9c8d66,
  sandbagLight: 0xb1a27a,
  sandbagDark: 0x837550,
  earth: 0x6d6048,
  earthDark: 0x584d3a,
  hay: 0xa18b50,
  hayDark: 0x87733e,
  // surfacing
  asphalt: 0x4d4c44,
  line: 0xc4be9f,
  lineFaded: 0xa9a38a,
  hazard: 0xb4934b,
  // glass / metal
  glass: 0x1e292b,
  glassWarm: 0x6f6039,
  interior: 0x131511,
  offWhite: 0xcac5b5,
  steel: 0x6b6d64,
  steelLight: 0x8f9084,
  steelDark: 0x44463f,
  beacon: 0xb04832,
  amber: 0xc2913b,
  // team accents
  teamBlue: 0x4d6f87,
  teamRed: 0x984a38
};

/* ------------------------------ module state ----------------------------- */
const KINDS = ["struct", "metal", "glass", "cloth", "surface"];

let GEO = null;
let MATS = null;
let RNG = mulberry32(SCENERY_SEED);
let HEIGHT = () => 0;
let GROUP = null;
let REGION = null;

const ANCHORS = [];
const REGIONS = [];
const COUNTS = {};

const _colorCache = new Map();
const _srcCache = new Map();
const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _vec = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _normalMat = new THREE.Matrix3();
const _UP = new THREE.Vector3(0, 1, 0);

const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;

function bump(kind, n = 1) {
  COUNTS[kind] = (COUNTS[kind] || 0) + n;
}

function colorOf(value) {
  if (value && value.isColor) return value;
  let c = _colorCache.get(value);
  if (!c) {
    c = new THREE.Color(value);
    _colorCache.set(value, c);
  }
  return c;
}

function matrixAt(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _euler.set(rx, ry, rz);
  _quat.setFromEuler(_euler);
  _vec.set(x, y, z);
  _scale.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_vec, _quat, _scale);
}

/* -------------------------- unit geometry library ------------------------- */
function makeRoofGeometry() {
  // Unit gable roof, ridge along Z.  A = left eave back, B = ridge back,
  // C = ridge front, D = left eave front;  E..H mirror on the right side.
  const a = [-0.5, 0, -0.5], b = [0, 1, -0.5], c = [0, 1, 0.5], d = [-0.5, 0, 0.5];
  const e = [0.5, 0, -0.5], f = [0, 1, -0.5], g = [0, 1, 0.5], h = [0.5, 0, 0.5];
  const verts = [a, c, b, a, d, c, e, f, g, e, g, h];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts.flat(), 3));
  geo.computeVertexNormals();
  return geo;
}

function makeGableGeometry() {
  // Two triangles in the XY plane, facing +Z and -Z, to plug the roof ends.
  const verts = [
    [-0.5, 0, 0], [0.5, 0, 0], [0, 1, 0],
    [0.5, 0, 0], [-0.5, 0, 0], [0, 1, 0]
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts.flat(), 3));
  geo.computeVertexNormals();
  return geo;
}

function makeUnitGeometries() {
  const g = {};
  g.box = new THREE.BoxGeometry(1, 1, 1);
  g.cyl6 = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
  g.cyl8 = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
  g.cyl10 = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
  g.cyl12 = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
  g.taper6 = new THREE.CylinderGeometry(0.34, 0.5, 1, 6);
  g.taper8 = new THREE.CylinderGeometry(0.34, 0.5, 1, 8);
  g.pole = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
  g.turbTower = new THREE.CylinderGeometry(0.21, 0.5, 1, 10);
  g.cone6 = new THREE.ConeGeometry(0.5, 1, 6);
  g.cone8 = new THREE.ConeGeometry(0.5, 1, 8);
  g.ico = new THREE.IcosahedronGeometry(0.5, 0);
  // Half-cylinder arched roof: radius 0.5 on X, apex at +0.5 on Y, unit length on Z.
  g.arch = new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1, true, -HALF_PI, Math.PI);
  g.arch.rotateX(-HALF_PI);
  // Upper half disc in the XY plane; front faces +Z, back faces -Z.
  g.halfDisc = new THREE.CircleGeometry(0.5, 10, 0, Math.PI);
  g.halfDiscBack = g.halfDisc.clone().rotateY(Math.PI);
  g.roof = makeRoofGeometry();
  g.gable = makeGableGeometry();
  // Shallow radar dish bowl: radius 0.5, opening along +Y.
  g.dish = new THREE.LatheGeometry([
    new THREE.Vector2(0.06, 0.0),
    new THREE.Vector2(0.22, 0.012),
    new THREE.Vector2(0.37, 0.075),
    new THREE.Vector2(0.5, 0.2)
  ], 12);
  // Open windsock cone, wide end at -Y (rotated to point along X when used).
  g.sock = new THREE.CylinderGeometry(0.34, 0.5, 1, 8, 1, true);
  return g;
}

function geomData(geom) {
  let data = _srcCache.get(geom);
  if (!data) {
    const g = geom.index ? geom.toNonIndexed() : geom;
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position.array;
    data = {
      pos,
      nor: g.attributes.normal.array,
      count: g.attributes.position.count,
      tris: g.attributes.position.count / 3
    };
    _srcCache.set(geom, data);
  }
  return data;
}

function makeMaterials() {
  return {
    // Painted timber, concrete, masonry, sandbags, roofs, etc.
    struct: new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.92, metalness: 0.04, flatShading: true
    }),
    // Corrugated roofs, tanks, steel masts, turbine blades, wires.
    metal: new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.58, metalness: 0.34, flatShading: true
    }),
    // Windows, observation cabs, firing slits, warm lamps.
    glass: new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.26, metalness: 0.42, flatShading: true
    }),
    // Double-sided fabric / thin shells: radar dishes, windsocks.
    cloth: new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.88, metalness: 0.02, flatShading: true, side: THREE.DoubleSide
    }),
    // Terrain-hugging asphalt aprons / painted lines (polygon offset vs terrain).
    surface: new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 1.0, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    })
  };
}

/* ------------------------------- batching -------------------------------- */
class Batch {
  constructor(kind) {
    this.kind = kind;
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.tris = 0;
  }

  add(geom, matrix, colorValue) {
    const data = geomData(geom);
    const e = matrix.elements;
    _normalMat.getNormalMatrix(matrix);
    const n = _normalMat.elements;
    const col = colorOf(colorValue);
    const srcP = data.pos, srcN = data.nor;
    const P = this.pos, N = this.nor, Cc = this.col;
    const cr = col.r, cg = col.g, cb = col.b;
    for (let i = 0, j = 0; i < data.count; i++, j += 3) {
      const px = srcP[j], py = srcP[j + 1], pz = srcP[j + 2];
      P.push(
        e[0] * px + e[4] * py + e[8] * pz + e[12],
        e[1] * px + e[5] * py + e[9] * pz + e[13],
        e[2] * px + e[6] * py + e[10] * pz + e[14]
      );
      const nx = srcN[j], ny = srcN[j + 1], nz = srcN[j + 2];
      let tx = n[0] * nx + n[3] * ny + n[6] * nz;
      let ty = n[1] * nx + n[4] * ny + n[7] * nz;
      let tz = n[2] * nx + n[5] * ny + n[8] * nz;
      const l = Math.hypot(tx, ty, tz) || 1;
      N.push(tx / l, ty / l, tz / l);
      Cc.push(cr, cg, cb);
    }
    this.tris += data.tris;
  }

  toGeometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

function addGeom(kind, geom, matrix, colorValue) {
  if (!REGION) throw new Error("Scenery: no active region");
  const batch = REGION.batches[kind];
  if (!batch) throw new Error("Scenery: unknown material batch " + kind);
  batch.add(geom, matrix, colorValue);
}

function beginRegion(name, label) {
  const group = new THREE.Group();
  group.name = name;
  group.userData.scenery = true;
  group.userData.label = label;
  const batches = {};
  for (const k of KINDS) batches[k] = new Batch(k);
  REGION = { name, label, group, batches, triangles: 0 };
}

function endRegion() {
  const r = REGION;
  let regionTris = 0;
  for (const kind of KINDS) {
    const batch = r.batches[kind];
    if (batch.tris === 0) continue;
    const mesh = new THREE.Mesh(batch.toGeometry(), MATS[kind]);
    mesh.name = `scenery_${r.name}_${kind}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.scenery = true;
    mesh.userData.region = r.name;
    mesh.userData.materialKind = kind;
    r.group.add(mesh);
    regionTris += batch.tris;
  }
  r.triangles = regionTris;
  r.group.userData.triangles = regionTris;
  GROUP.add(r.group);
  REGIONS.push(r);
  REGION = null;
}

/* -------------------------- terrain-aware frame --------------------------- */
/**
 * A Frame is a local coordinate system anchored at (x, z), lifted so that its
 * floor sits just above the HIGHEST sampled ground point under its footprint.
 * A plinth built with `plinth()` runs down past the LOWEST point, so pieces
 * never float on a slope and never need terrain conforming.
 */
function beginFrame(name, kind, x, z, rot, hw, hd, opts = {}) {
  const c = Math.cos(rot), s = Math.sin(rot);
  let minH = Infinity, maxH = -Infinity;
  const sample = (lx, lz) => {
    const h = HEIGHT(x + lx * c + lz * s, z - lx * s + lz * c);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  };
  for (const ix of [-1, 0, 1]) for (const iz of [-1, 0, 1]) sample(ix * hw, iz * hd);
  sample(-hw, 0); sample(hw, 0); sample(0, -hd); sample(0, hd);
  if (!Number.isFinite(minH)) { minH = 0; maxH = 0; }

  const pad = opts.pad ?? 0.24;
  const yTop = maxH + pad;
  const base = new THREE.Matrix4().compose(
    new THREE.Vector3(x, yTop, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rot, 0)),
    new THREE.Vector3(1, 1, 1)
  );

  const frame = {
    name, kind, x, z, rot, y: yTop, hw, hd,
    groundMin: minH, groundMax: maxH, drop: yTop - minH, base,

    add(k, geom, lx, ly, lz, sx = 1, sy = 1, sz = 1, colorValue = 0xffffff, extra = null) {
      const local = matrixAt(lx, ly, lz,
        extra && extra.rx ? extra.rx : 0,
        extra && extra.ry ? extra.ry : 0,
        extra && extra.rz ? extra.rz : 0,
        sx, sy, sz);
      local.premultiply(this.base);
      addGeom(k, geom, local, colorValue);
      return this;
    },

    /** Box whose bottom face is at local y = yBottom. */
    box(k, colorValue, w, h, d, lx, yBottom, lz, extra = null) {
      return this.add(k, GEO.box, lx, yBottom + h / 2, lz, w, h, d, colorValue, extra);
    },

    /** Concrete footing / plinth that fills the gap down to the lowest terrain point. */
    plinth(w, d, colorValue, top = 0.14, grow = 0.7, depth = 1.0) {
      const h = this.drop + top + depth;
      return this.box("struct", colorValue, w + grow, h, d + grow, 0, top - h, 0);
    },

    /** Local -> world position (grounding y is included). */
    point(lx, ly, lz) {
      return new THREE.Vector3(x + lx * c + lz * s, yTop + ly, z - lx * s + lz * c);
    }
  };

  ANCHORS.push({
    name, kind, region: REGION ? REGION.name : "",
    x: round2(x), z: round2(z), rot: round3(rot), y: round3(yTop),
    groundMin: round3(minH), groundMax: round3(maxH),
    halfW: round2(hw), halfD: round2(hd)
  });
  return frame;
}

/* ----------------------- terrain-hugging ground strips -------------------- */
function addGroundStrip(kind, cx, cz, width, length, rot, yOffset, colorValue, opts = {}) {
  const rows = Math.max(1, opts.rows ?? Math.ceil(length / 6));
  const cols = Math.max(1, opts.cols ?? Math.max(1, Math.ceil(width / 4)));
  const c = Math.cos(rot), s = Math.sin(rot);
  const batch = REGION.batches[kind];
  const col = colorOf(colorValue);
  const pts = [];
  const eps = 1.5;
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= cols; j++) {
      const u = -length / 2 + (i / rows) * length;
      const v = -width / 2 + (j / cols) * width;
      const wx = cx + v * c + u * s;
      const wz = cz - v * s + u * c;
      const wy = HEIGHT(wx, wz) + yOffset;
      const dx = (HEIGHT(wx + eps, wz) - HEIGHT(wx - eps, wz)) / (2 * eps);
      const dz = (HEIGHT(wx, wz + eps) - HEIGHT(wx, wz - eps)) / (2 * eps);
      let nx = -dx, ny = 1, nz = -dz;
      const l = Math.hypot(nx, ny, nz) || 1;
      pts.push({ x: wx, y: wy, z: wz, nx: nx / l, ny: ny / l, nz: nz / l });
    }
  }
  const stride = cols + 1;
  const tri = (p) => {
    batch.pos.push(p.x, p.y, p.z);
    batch.nor.push(p.nx, p.ny, p.nz);
    batch.col.push(col.r, col.g, col.b);
  };
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = pts[i * stride + j];
      const b = pts[(i + 1) * stride + j];
      const c2 = pts[(i + 1) * stride + j + 1];
      const d = pts[i * stride + j + 1];
      tri(a); tri(b); tri(c2);
      tri(a); tri(c2); tri(d);
      batch.tris += 2;
    }
  }
}

/** Thin box beam between two world-space points (wires, guy ropes). */
function addBeam(kind, p1, p2, thick, colorValue) {
  const dir = new THREE.Vector3().subVectors(p2, p1);
  const len = dir.length();
  if (len < 1e-4) return;
  dir.multiplyScalar(1 / len);
  const q = new THREE.Quaternion().setFromUnitVectors(_UP, dir);
  const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(thick, len, thick));
  addGeom(kind, GEO.box, m, colorValue);
}

/* ------------------------------ airbase bits ------------------------------ */
function buildHangar(name, x, z, rot, opts = {}) {
  bump("hangar");
  const w = opts.w ?? 19;
  const d = opts.d ?? 20;
  const wallH = opts.wallH ?? 5.2;
  const rise = opts.rise ?? 5.9;
  const accent = opts.accent ?? C.teamBlue;
  const wallCol = opts.wall ?? C.concrete;
  const roofCol = opts.roof ?? C.roofTin;

  const f = beginFrame(name, "hangar", x, z, rot, w / 2 + 1.0, d / 2 + 0.75, { pad: 0.24 });
  const F = 0.14;
  const halfW = w / 2, halfD = d / 2;
  f.plinth(w, d, C.concreteDark, F, 1.0);

  // --- walls ---
  const t = 0.62;
  f.box("struct", wallCol, t, wallH, d, -(halfW - t / 2), F, 0);
  f.box("struct", wallCol, t, wallH, d, halfW - t / 2, F, 0);
  f.box("struct", wallCol, w, wallH, t, 0, F, -(halfD - t / 2));

  const dw = Math.min(w * 0.64, 12.8);
  const dh = wallH - 0.95;
  const pierW = Math.max(1.4, (w - dw) / 2);
  for (const sx of [-1, 1]) {
    f.box("struct", wallCol, pierW, wallH, t, sx * (dw / 2 + pierW / 2), F, halfD - t / 2);
  }
  f.box("struct", wallCol, dw, wallH - dh, t, 0, F + dh, halfD - t / 2);

  // --- dark open doorway with slatted doors ---
  f.box("struct", C.interior, dw - 0.1, dh, 0.5, 0, F, halfD - 1.25);
  for (const sx of [-0.36, -0.12, 0.12, 0.36]) {
    f.box("struct", 0x242822, 0.24, dh, 0.18, sx * dw, F, halfD - 1.0);
  }
  f.box("struct", 0x242822, dw, 0.26, 0.24, 0, F + dh - 0.44, halfD - 0.98);

  // --- header markings, olive dado, buttresses ---
  f.box("struct", accent, dw + 0.1, 0.3, 0.14, 0, F + dh + 0.22, halfD + 0.05);
  f.box("struct", C.offWhite, 1.8, 0.42, 0.1, -dw * 0.25, F + dh + 0.62, halfD + 0.06);
  for (const sx of [-1, 1]) {
    f.box("struct", C.oliveDark, 0.74, 1.05, d * 0.94, sx * (halfW - t / 2), F, 0);
    f.box("struct", C.oliveDark, pierW + 0.08, 1.05, 0.73, sx * (dw / 2 + pierW / 2), F, halfD - t / 2);
  }
  for (const bz of [-d * 0.31, 0, d * 0.31]) {
    for (const sx of [-1, 1]) {
      f.box("struct", C.concreteDark, 0.55, wallH * 0.9, 0.82, sx * (halfW + 0.22), F, bz);
    }
  }
  f.box("metal", C.amber, 0.4, 0.2, 0.22, dw / 2 + 0.9, F + dh - 0.3, halfD + 0.12);

  // --- arched metal roof, end caps and ribs ---
  const roofBase = F + wallH;
  f.add("metal", GEO.arch, 0, roofBase, 0, w + 1.0, 2 * rise, d + 1.2, roofCol);
  f.add("metal", GEO.halfDisc, 0, roofBase, halfD + 0.6, w + 1.0, 2 * rise, 1, roofCol);
  f.add("metal", GEO.halfDiscBack, 0, roofBase, -(halfD + 0.6), w + 1.0, 2 * rise, 1, roofCol);
  for (const rz of [-d * 0.33, 0, d * 0.33]) {
    f.add("metal", GEO.arch, 0, roofBase, rz, w + 1.16, 2 * (rise + 0.07), 0.42, C.steelDark);
  }
  // ridge ventilator and a wide painted team band wrapped across the arch
  const ventW = Math.min(5.2, w * 0.3);
  f.box("metal", C.steelDark, ventW, 0.6, 2.8, 0, roofBase + rise - 0.18, 0);
  f.box("metal", C.steelLight, ventW * 0.8, 0.16, 1.9, 0, roofBase + rise + 0.4, 0);
  f.add("metal", GEO.arch, 0, roofBase, halfD - 2.9, w + 1.08, 2 * (rise + 0.045), 3.0, accent);
  return f;
}

function buildTower(name, x, z, rot, opts = {}) {
  bump("control_tower");
  const accent = opts.accent ?? C.teamBlue;
  const f = beginFrame(name, "control_tower", x, z, rot, 4.8, 4.8, { pad: 0.26 });
  const F = 0.15;
  f.plinth(8.0, 8.0, C.concreteDark, F, 1.1);

  // base block with doorway and small windows
  const baseH = 4.0;
  f.box("struct", C.concrete, 6.4, baseH, 6.1, 0, F, 0);
  f.box("struct", C.oliveDark, 6.56, 0.82, 6.26, 0, F, 0);
  f.box("struct", C.woodDark, 1.15, 2.05, 0.16, 0.35, F + 0.05, 3.12);
  f.box("struct", C.concreteLight, 1.9, 0.24, 0.9, 0.35, F - 0.02, 3.55);
  f.box("metal", C.steelDark, 2.9, 0.16, 1.5, 0.35, F + 2.75, 3.72);
  for (const sx of [-1, 1]) f.box("metal", C.steelDark, 0.12, 2.6, 0.12, 0.35 + sx * 1.28, F, 4.28);
  for (const sx of [-2.1, 2.1]) f.box("glass", C.glass, 0.82, 0.72, 0.1, sx, F + 2.55, 3.08);

  // shaft with corner pilasters and slit windows
  const shaftH = 11.3;
  const shaftY = F + baseH;
  f.box("struct", C.concreteLight, 4.3, shaftH, 4.3, 0, shaftY, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("struct", C.concrete, 0.52, shaftH, 0.52, sx * 2.12, shaftY, sz * 2.12);
  }
  for (const sy of [shaftY + 2.2, shaftY + 7.2]) {
    f.box("glass", C.glass, 0.5, 1.1, 0.08, 0, sy, 2.17);
    f.box("glass", C.glass, 0.08, 1.1, 0.5, 2.17, sy, 0);
    f.box("glass", C.glass, 0.08, 1.1, 0.5, -2.17, sy, 0);
  }
  f.box("struct", accent, 4.66, 0.72, 4.66, 0, shaftY + shaftH - 0.78, 0);

  // cantilevered glass cab
  const cabBase = shaftY + shaftH + 0.45;
  f.box("struct", C.concreteDark, 7.5, 0.45, 7.5, 0, shaftY + shaftH, 0);
  const cabH = 2.5;
  f.box("glass", C.glass, 6.5, cabH, 6.5, 0, cabBase, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("metal", C.steelDark, 0.28, cabH + 0.08, 0.28, sx * 3.26, cabBase - 0.04, sz * 3.26);
  }
  for (const sx of [-1, 1]) {
    f.box("metal", C.steelDark, 0.17, cabH + 0.08, 0.13, sx * 1.08, cabBase - 0.04, 3.26);
    f.box("metal", C.steelDark, 0.13, cabH + 0.08, 0.17, sx * 1.08, cabBase - 0.04, -3.26);
    f.box("metal", C.steelDark, 0.13, cabH + 0.08, 0.17, 3.26, cabBase - 0.04, sx * 1.08);
    f.box("metal", C.steelDark, 0.13, cabH + 0.08, 0.17, -3.26, cabBase - 0.04, sx * 1.08);
  }

  // canopy roof, railing, radar bar, mast, beacon and team flag
  const roofY = cabBase + cabH;
  f.box("metal", C.steelDark, 8.7, 0.32, 8.7, 0, roofY, 0);
  f.box("struct", C.concrete, 7.1, 0.36, 7.1, 0, roofY + 0.32, 0);
  const railY = roofY + 0.68;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("metal", C.steelDark, 0.1, 1.0, 0.1, sx * 3.92, railY, sz * 3.92);
  }
  for (const sz of [-1, 1]) f.box("metal", C.steelDark, 7.94, 0.09, 0.09, 0, railY + 0.96, sz * 3.92);
  for (const sx of [-1, 1]) f.box("metal", C.steelDark, 0.09, 0.09, 7.94, sx * 3.92, railY + 0.96, 0);

  f.add("metal", GEO.pole, 0, railY + 4.4, 0, 0.24, 8.8, 0.24, C.steel);
  f.box("metal", C.steel, 2.7, 0.11, 0.11, 0, railY + 7.0, 0);
  f.box("metal", C.steel, 0.11, 0.11, 2.1, 0, railY + 6.2, 0);
  f.add("struct", GEO.ico, 0, railY + 8.82, 0, 0.62, 0.62, 0.62, C.beacon);

  f.add("metal", GEO.pole, 2.3, railY + 0.7, -2.6, 0.34, 1.4, 0.34, C.steelDark);
  f.box("metal", C.offWhite, 2.4, 0.46, 0.3, 2.3, railY + 1.32, -2.6, { ry: 0.5 });

  const fx = 3.3, fz = -3.3;
  f.add("metal", GEO.pole, fx, railY + 3.1, fz, 0.12, 6.2, 0.12, C.steel);
  f.box("struct", accent, 1.9, 1.02, 0.08, fx + 0.98, railY + 5.05, fz);
  return f;
}

function buildBunker(name, x, z, rot, opts = {}) {
  bump("bunker");
  const accent = opts.accent ?? C.teamBlue;
  const f = beginFrame(name, "bunker", x, z, rot, 4.15, 2.85, { pad: 0.22 });
  const F = 0.14;
  f.plinth(7.4, 4.6, C.concreteDark, F, 0.7);
  f.box("struct", C.concrete, 6.8, 2.55, 4.0, 0, F, 0);
  f.box("struct", C.concreteDark, 7.6, 0.4, 4.8, 0, F + 2.55, 0);
  f.box("struct", C.olive, 5.0, 0.36, 3.0, 0.25, F + 2.95, -0.1);
  f.box("struct", C.oliveDark, 2.2, 0.34, 1.9, -1.9, F + 3.31, 0.15);
  for (const sx of [-1.65, 1.65]) f.box("glass", C.interior, 1.45, 0.3, 0.12, sx, F + 1.62, 2.0);
  f.box("glass", C.interior, 0.12, 0.3, 1.15, 3.4, F + 1.62, 0);
  f.box("glass", C.interior, 0.12, 0.3, 1.15, -3.4, F + 1.62, 0);
  f.box("struct", C.woodDark, 0.95, 1.95, 0.14, 2.1, F, -2.02);
  f.box("struct", C.concreteLight, 1.3, 0.2, 0.55, 2.1, F - 0.04, -2.4);
  f.box("metal", C.steelDark, 0.95, 0.14, 0.95, 1.5, F + 3.31, -0.3);
  f.add("metal", GEO.cyl8, -2.4, F + 3.55, -0.9, 0.55, 0.85, 0.55, C.steel);
  f.add("metal", GEO.pole, -2.4, F + 4.5, -0.9, 0.1, 2.2, 0.1, C.steelDark);
  f.box("struct", accent, 1.25, 0.3, 0.09, 0, F + 2.12, 2.06);
  return f;
}

function buildFuelDepot(name, x, z, rot, opts = {}) {
  bump("fuel_depot");
  const accent = opts.accent ?? C.teamBlue;
  const f = beginFrame(name, "fuel_depot", x, z, rot, 8.9, 5.9, { pad: 0.22 });
  const F = 0.12;
  f.plinth(17.0, 10.8, C.concrete, F, 0.0);

  // low bund wall around the tank pad
  const bundH = 0.62;
  f.box("struct", C.concreteDark, 17.0, bundH, 0.36, 0, F, 5.22);
  f.box("struct", C.concreteDark, 17.0, bundH, 0.36, 0, F, -5.22);
  f.box("struct", C.concreteDark, 0.36, bundH, 10.44, -8.32, F, 0);
  f.box("struct", C.concreteDark, 0.36, bundH, 10.44, 8.32, F, 0);

  const tanks = [
    { lx: -5.15, lz: 0.2, r: 2.25, h: 5.9, col: C.offWhite, band: C.rust },
    { lx: 0.35, lz: -0.7, r: 2.45, h: 6.5, col: C.oliveLight, band: accent },
    { lx: 5.85, lz: 0.35, r: 2.1, h: 5.6, col: C.offWhite, band: C.rustDark }
  ];
  for (const t of tanks) {
    bump("fuel_tank");
    const baseTop = F + 0.4;
    f.add("metal", GEO.cyl10, t.lx, F + 0.2, t.lz, t.r * 2 + 0.42, 0.4, t.r * 2 + 0.42, C.steelDark);
    f.add("struct", GEO.cyl12, t.lx, baseTop + t.h / 2, t.lz, t.r * 2, t.h, t.r * 2, t.col);
    f.add("metal", GEO.cone8, t.lx, baseTop + t.h + 0.42, t.lz, t.r * 2, 0.84, t.r * 2, C.roofTin);
    f.add("metal", GEO.cyl10, t.lx, baseTop + t.h * 0.28, t.lz, t.r * 2 + 0.1, 0.22, t.r * 2 + 0.1, t.band);
    f.add("metal", GEO.cyl10, t.lx, baseTop + t.h * 0.74, t.lz, t.r * 2 + 0.1, 0.22, t.r * 2 + 0.1, C.steelDark);
    // ladder on the tank face and hatch above the dome
    f.box("metal", C.steelDark, 0.36, t.h * 0.86, 0.12, t.lx + t.r * 0.56, baseTop + 0.3, t.lz + t.r + 0.02);
    f.box("metal", C.steelDark, 0.24, 0.86, 0.24, t.lx + t.r * 0.56, baseTop + t.h + 0.2, t.lz + t.r * 0.5);
    // riser from manifold
    f.add("metal", GEO.cyl8, t.lx, baseTop + 0.92, t.lz + t.r + 0.36, 0.2, 0.95, 0.2, C.steel);
  }

  // manifold pipe, pump house and hazard plate
  f.add("metal", GEO.cyl8, -0.6, F + 0.98, 2.72, 0.3, 12.4, 0.3, C.steel, { rz: HALF_PI });
  f.box("struct", C.olive, 1.9, 1.5, 1.2, 7.1, F, -3.1);
  f.box("metal", C.steelDark, 2.1, 0.18, 1.4, 7.1, F + 1.5, -3.1);
  f.box("struct", accent, 1.94, 0.28, 1.24, 7.1, F + 1.15, -3.1);
  f.box("glass", C.glass, 0.7, 0.32, 0.08, 7.1, F + 1.02, -2.48);
  f.box("struct", C.hazard, 1.2, 0.5, 0.08, 3.1, F + 0.75, -5.17);
  return f;
}

function buildRadar(name, x, z, rot, opts = {}) {
  bump("radar_station");
  const accent = opts.accent ?? C.teamBlue;
  const f = beginFrame(name, "radar_station", x, z, rot, 5.4, 5.4, { pad: 0.24 });
  const F = 0.14;
  f.plinth(9.6, 9.6, C.concrete, F, 0.8);

  // equipment cabin
  f.box("struct", C.concrete, 4.0, 2.6, 3.2, -2.4, F, -2.1);
  f.box("struct", accent, 4.04, 0.32, 3.24, -2.4, F + 2.1, -2.1);
  f.box("metal", C.steelDark, 4.4, 0.2, 3.6, -2.4, F + 2.6, -2.1);
  f.box("glass", C.glass, 1.3, 0.62, 0.1, -3.0, F + 1.5, -0.46);
  f.box("glass", C.glass, 0.1, 0.62, 1.0, -0.36, F + 1.5, -2.2);
  f.box("struct", C.woodDark, 0.9, 1.9, 0.12, -1.2, F, -0.44);

  // pedestal + yoke
  const px = 1.6, pz = 1.3;
  f.add("struct", GEO.cyl8, px, F + 0.5, pz, 2.0, 1.0, 2.0, C.concreteDark);
  f.add("metal", GEO.cyl8, px, F + 1.65, pz, 1.35, 2.3, 1.35, C.steel);
  const yokeY = F + 2.8;
  f.box("metal", C.steelDark, 2.6, 0.36, 1.8, px, yokeY, pz);
  for (const sx of [-0.95, 0.95]) f.box("metal", C.steel, 0.36, 1.4, 0.55, px + sx, yokeY + 0.36, pz);

  // tilted dish + feed horn
  const tilt = 0.62;
  const dishY = yokeY + 1.05;
  const dishScale = 7.2;
  f.add("cloth", GEO.dish, px, dishY, pz, dishScale, dishScale, dishScale, C.offWhite, { rx: tilt });
  const ax = Math.sin(tilt), ay = Math.cos(tilt);
  const feedD = 3.1;
  f.add("metal", GEO.pole, px, dishY + ay * feedD * 0.55, pz + ax * feedD * 0.55, 0.24, feedD * 1.1, 0.24, C.steel, { rx: tilt });
  f.add("struct", GEO.ico, px, dishY + ay * feedD, pz + ax * feedD, 0.46, 0.46, 0.46, C.steelDark);
  f.add("metal", GEO.pole, px, dishY - 0.5, pz - 0.8, 0.2, 1.8, 0.2, C.steelDark, { rx: -0.35 });
  return f;
}

function buildWindsock(name, x, z, rot, opts = {}) {
  bump("windsock");
  const f = beginFrame(name, "windsock", x, z, rot, 0.7, 0.7, { pad: 0.1 });
  const F = 0.12;
  f.box("struct", C.concreteDark, 0.8, f.drop + 0.55, 0.8, 0, F - (f.drop + 0.55), 0);
  f.add("metal", GEO.pole, 0, F + 2.0, 0, 0.14, 4.0, 0.14, C.steelDark);
  f.add("struct", GEO.ico, 0, F + 4.05, 0, 0.26, 0.26, 0.26, C.steelDark);
  f.add("cloth", GEO.sock, 1.35, F + 3.82, 0, 1.12, 2.6, 1.12, opts.color ?? C.rustLight, { rz: -HALF_PI });
  return f;
}

/* ------------------------------- props ----------------------------------- */
function buildSandbagWall(name, x, z, rot, length, opts = {}) {
  bump("sandbag_wall");
  const rows = opts.rows ?? 2;
  const crown = opts.crown ?? false;
  const f = beginFrame(name, "sandbag_wall", x, z, rot, length / 2 + 0.38, 0.82, { pad: 0.12 });
  const top = 0.08;
  const baseH = f.drop + top + 0.6;
  f.box("struct", C.earth, length + 0.55, baseH, 1.45, 0, top - baseH, 0);

  const n = Math.max(2, Math.round(length / 1.32));
  const bagW = (length / n) * 1.06;
  for (let r = 0; r < rows; r++) {
    const count = r === 0 ? n : Math.max(1, n - 1);
    const span = r === 0 ? length / n : length / Math.max(1, n - 1);
    for (let i = 0; i < count; i++) {
      const u = -length / 2 + (i + 0.5) * span;
      const col = (i + r) % 3 === 0 ? C.sandbagDark : ((i + r) % 2 === 0 ? C.sandbagLight : C.sandbag);
      f.box("struct", col, bagW, 0.34, 0.62, u + (r ? 0.05 : 0), top + r * 0.29, r % 2 ? 0.06 : -0.04, { ry: (RNG() - 0.5) * 0.12 });
    }
  }
  if (crown) {
    const cn = Math.max(1, n - 2);
    for (let i = 0; i < cn; i++) {
      const u = -length * 0.34 + (i + 0.5) * ((length * 0.68) / cn);
      f.box("struct", i % 2 ? C.sandbag : C.sandbagDark, bagW * 0.96, 0.32, 0.58, u, top + rows * 0.29, 0.02, { ry: (RNG() - 0.5) * 0.14 });
    }
  }
  return f;
}

function buildCrates(name, x, z, rot, opts = {}) {
  bump("crate_cluster");
  const count = Math.min(opts.count ?? 4, 5);
  const f = beginFrame(name, "crate_cluster", x, z, rot, 2.75, 2.35, { pad: 0.08 });
  const top = 0.07;
  const baseH = f.drop + top + 0.55;
  f.box("struct", C.earthDark, 5.0, baseH, 4.2, 0, top - baseH, 0);
  const layout = [
    [-1.35, 0.25, 1.35, 1.05, 1.10, 0.08],
    [-0.05, 0.10, 1.15, 0.95, 1.00, -0.16],
    [1.25, 0.30, 1.20, 0.90, 1.12, 0.22],
    [-0.90, -1.05, 1.35, 0.88, 1.15, -0.05],
    [0.65, -1.00, 1.05, 0.82, 0.95, 0.30]
  ];
  for (let i = 0; i < count; i++) {
    const [lx, lz, w, h, d, ry] = layout[i];
    f.box("struct", i % 2 ? C.wood : C.woodLight, w, h, d, lx, top, lz, { ry });
    f.box("struct", C.woodDark, w + 0.04, 0.1, d + 0.04, lx, top + h - 0.12, lz, { ry });
  }
  if (count >= 4) {
    f.box("struct", C.wood, 1.0, 0.82, 0.95, -1.32, top + 1.05, 0.29, { ry: 0.28 });
    f.box("struct", C.olive, 1.08, 0.12, 0.9, 0.0, top + 1.04, 0.12, { ry: -0.16 });
  }
  return f;
}

/* ------------------------------- village --------------------------------- */
function buildHouse(name, x, z, rot, opts) {
  bump("house");
  const w = opts.w, d = opts.d, wallH = opts.wallH, roofH = opts.roofH;
  const two = wallH > 5.0;
  const wallCol = opts.wall;
  const roofCol = opts.roof;
  const trim = opts.trim ?? C.woodDark;
  const f = beginFrame(name, "house", x, z, rot, w / 2 + 0.62, d / 2 + 0.95, { pad: 0.24 });
  const F = 0.15;

  f.plinth(w, d, opts.plinth ?? C.stoneDark, F, 1.05);
  f.box("struct", wallCol, w, wallH, d, 0, F, 0);
  f.box("struct", trim, w + 0.14, 0.2, d + 0.14, 0, F + wallH - 0.25, 0);
  if (two) f.box("struct", trim, w + 0.14, 0.22, d + 0.14, 0, F + wallH * 0.52, 0);

  // gable roof + gable walls
  const roofY = F + wallH;
  f.add("struct", GEO.roof, 0, roofY, 0, w + 1.1, roofH, d + 1.1, roofCol);
  f.add("struct", GEO.gable, 0, roofY, d / 2 + 0.012, w, roofH, 1, wallCol);
  f.add("struct", GEO.gable, 0, roofY, -(d / 2 + 0.012), w, roofH, 1, wallCol);

  // chimney with cap
  const chX = (opts.chimneyX ?? 0.27) * w;
  const chZ = (opts.chimneyZ ?? -0.2) * d;
  const chH = roofH + 1.35;
  const chY = roofY + roofH * 0.3;
  f.box("struct", C.stoneDark, 0.72, chH, 0.72, chX, chY, chZ);
  f.box("struct", C.concreteDark, 0.86, 0.16, 0.86, chX, chY + chH, chZ);

  // front door + canopy + step (+Z is the front)
  const doorX = w * 0.24;
  f.box("struct", C.woodDark, 1.08, 2.0, 0.14, doorX, F + 0.02, d / 2 + 0.05);
  f.box("struct", trim, 1.36, 0.16, 0.16, doorX, F + 2.02, d / 2 + 0.07);
  f.box("struct", C.concreteLight, 1.5, 0.2, 0.82, doorX, F - 0.03, d / 2 + 0.38);
  f.box("struct", roofCol, 1.95, 0.14, 0.95, doorX, F + 2.32, d / 2 + 0.46);

  const win = (face, u, yc, sw, sh, o = {}) => {
    const warm = o.warm ? C.glassWarm : C.glass;
    const fw = sw + 0.26, fh = sh + 0.26;
    const yb = yc - fh / 2;
    if (face === "front") {
      f.box("struct", trim, fw, fh, 0.08, u, yb, d / 2 + 0.03);
      f.box("glass", warm, sw, sh, 0.1, u, yb + 0.13, d / 2 + 0.06);
      if (o.shutters) {
        for (const sx of [-1, 1]) {
          f.box("struct", o.shutters, 0.25, sh + 0.08, 0.06, u + sx * (sw / 2 + 0.27), yc - (sh + 0.08) / 2, d / 2 + 0.04);
        }
      }
      f.box("struct", trim, fw + 0.16, 0.1, 0.16, u, yb - 0.08, d / 2 + 0.08);
    } else if (face === "back") {
      f.box("struct", trim, fw, fh, 0.08, u, yb, -d / 2 - 0.03);
      f.box("glass", warm, sw, sh, 0.1, u, yb + 0.13, -d / 2 - 0.06);
    } else {
      const sx = face === "right" ? 1 : -1;
      f.box("struct", trim, 0.08, fh, fw, sx * (w / 2 + 0.03), yb, u);
      f.box("glass", warm, 0.1, sh, sw, sx * (w / 2 + 0.06), yb + 0.13, u);
      if (o.shutters) {
        for (const sz of [-1, 1]) {
          f.box("struct", o.shutters, 0.06, sh + 0.08, 0.25, sx * (w / 2 + 0.04), yc - (sh + 0.08) / 2, u + sz * (sw / 2 + 0.27));
        }
      }
    }
  };

  const shutterCol = opts.shutters ?? C.oliveDark;
  win("front", -w * 0.28, F + 1.82, 0.66, 0.8, { shutters: RNG() < 0.65 ? shutterCol : null, warm: RNG() < 0.3 });
  win("front", -w * 0.04, F + 1.82, 0.66, 0.8, { warm: RNG() < 0.25 });
  win("right", d * 0.12, F + 1.82, 0.62, 0.76, { shutters: RNG() < 0.4 ? shutterCol : null, warm: RNG() < 0.2 });
  win("left", -d * 0.1, F + 1.82, 0.62, 0.76, { warm: RNG() < 0.25 });
  win("back", w * 0.16, F + 1.82, 0.62, 0.76, { warm: RNG() < 0.2 });
  if (two) {
    win("front", -w * 0.27, F + wallH * 0.5 + 1.72, 0.66, 0.8, { shutters: RNG() < 0.5 ? shutterCol : null, warm: RNG() < 0.3 });
    win("front", w * 0.12, F + wallH * 0.5 + 1.72, 0.66, 0.8, { warm: RNG() < 0.2 });
    win("right", 0, F + wallH * 0.5 + 1.72, 0.62, 0.76, { warm: RNG() < 0.2 });
    win("left", 0, F + wallH * 0.5 + 1.72, 0.62, 0.76, { warm: RNG() < 0.2 });
  } else {
    // small attic vent in the gable
    win("front", 0.02, roofY + roofH * 0.36, 0.46, 0.52, {});
  }
  return f;
}

function buildRuin(name, x, z, rot, opts = {}) {
  bump("ruin");
  const w = opts.w ?? 9.2, d = opts.d ?? 7.0;
  const f = beginFrame(name, "ruin", x, z, rot, w / 2 + 0.75, d / 2 + 0.75, { pad: 0.22 });
  const F = 0.13;
  f.plinth(w + 0.3, d + 0.3, C.concreteDark, F, 0.9);
  f.box("struct", C.stoneDark, w - 0.7, 0.14, d - 0.7, 0, F - 0.02, 0);
  const t = 0.5;
  const wx = (cx, cz, len, h, col) => f.box("struct", col, len, h, t, cx, F, cz);
  const wz = (cx, cz, len, h, col) => f.box("struct", col, t, h, len, cx, F, cz);

  // back wall chunks
  wx(-w * 0.31, -d / 2 + t / 2, w * 0.38, 2.9, C.stone);
  wx(-w * 0.02, -d / 2 + t / 2, w * 0.22, 1.55, C.stoneDark);
  wx(w * 0.30, -d / 2 + t / 2, w * 0.36, 2.25, C.stone);
  // left wall tall corner + low stub
  wz(-w / 2 + t / 2, -d * 0.24, d * 0.48, 3.5, C.stone);
  wz(-w / 2 + t / 2, d * 0.28, d * 0.36, 1.15, C.stoneDark);
  // front stubs leaving a broken doorway gap
  wx(-w * 0.38, d / 2 - t / 2, w * 0.24, 1.75, C.stoneDark);
  wx(w * 0.36, d / 2 - t / 2, w * 0.26, 1.35, C.stone);
  // jagged broken tops
  wx(-w * 0.43, -d / 2 + t / 2, w * 0.10, 3.35, C.stoneDark);
  wx(w * 0.36, -d / 2 + t / 2, w * 0.12, 2.62, C.stoneDark);
  f.box("struct", C.stoneDark, 0.92, 0.8, 0.55, -w / 2 + 0.45, F + 3.5, -d * 0.1, { ry: 0.12 });
  // fallen roof beams
  f.box("struct", C.woodDark, 0.2, 5.4, 0.2, 1.1, F + 1.15, -0.5, { rz: 0.82, ry: 0.25 });
  f.box("struct", C.woodDark, 0.18, 3.0, 0.18, -0.8, F + 0.35, 1.2, { rz: -0.3, ry: 0.5 });
  // rubble blocks
  const rubble = [
    [-1.8, 0.7, 0.72], [0.7, 1.3, 0.55], [2.3, -0.9, 0.62], [-0.6, -1.4, 0.48], [1.6, 2.1, 0.4]
  ];
  for (const [rx, rz, s] of rubble) {
    f.box("struct", RNG() < 0.4 ? C.rustDark : C.stoneDark, s, s * 0.72, s * 0.86, rx, F + 0.02, rz, { ry: RNG() * TAU, rz: (RNG() - 0.5) * 0.3 });
  }
  return f;
}

function buildWaterTower(name, x, z, rot, opts = {}) {
  bump("water_tower");
  const accent = opts.accent ?? C.rust;
  const f = beginFrame(name, "water_tower", x, z, rot, 3.9, 3.9, { pad: 0.24 });
  const F = 0.14;
  f.plinth(6.4, 6.4, C.concreteDark, F, 0.6);

  const legH = 8.6, legOff = 2.25;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("struct", C.woodDark, 0.4, legH, 0.4, sx * legOff, F, sz * legOff);
    f.box("struct", C.stoneDark, 0.86, 0.42, 0.86, sx * legOff, F - 0.02, sz * legOff);
  }
  // ring beams
  for (const by of [2.85, 5.7]) {
    for (const s of [-1, 1]) {
      f.box("struct", C.wood, 4.9, 0.2, 0.2, 0, F + by, s * legOff);
      f.box("struct", C.wood, 0.2, 0.2, 4.9, s * legOff, F + by, 0);
    }
  }
  // diagonals on all four faces
  for (const s of [-1, 1]) {
    f.box("struct", C.wood, 5.6, 0.15, 0.15, 0, F + 2.85, s * legOff, { rz: 0.58 });
    f.box("struct", C.wood, 0.15, 0.15, 5.6, s * legOff, F + 2.85, 0, { rx: 0.58 });
    f.box("struct", C.wood, 5.6, 0.15, 0.15, 0, F + 5.7, s * legOff, { rz: -0.58 });
    f.box("struct", C.wood, 0.15, 0.15, 5.6, s * legOff, F + 5.7, 0, { rx: -0.58 });
  }

  const platY = F + legH;
  f.box("struct", C.wood, 5.8, 0.3, 5.8, 0, platY, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("metal", C.steelDark, 0.1, 1.0, 0.1, sx * 2.7, platY + 0.3, sz * 2.7);
  }
  for (const s of [-1, 1]) {
    f.box("metal", C.steelDark, 5.5, 0.09, 0.09, 0, platY + 1.28, s * 2.7);
    f.box("metal", C.steelDark, 0.09, 0.09, 5.5, s * 2.7, platY + 1.28, 0);
  }

  // tank, hoops, roof
  const tankY = platY + 0.3;
  const tankH = 4.5, tankR = 3.05;
  f.add("metal", GEO.cyl12, 0, tankY + tankH / 2, 0, tankR * 2, tankH, tankR * 2, C.offWhite);
  f.add("metal", GEO.cyl12, 0, tankY + 0.9, 0, tankR * 2 + 0.1, 0.2, tankR * 2 + 0.1, C.rust);
  f.add("metal", GEO.cyl12, 0, tankY + 3.3, 0, tankR * 2 + 0.1, 0.2, tankR * 2 + 0.1, C.steelDark);
  f.box("struct", C.rustDark, 0.75, 2.3, 0.12, tankR * 0.66, tankY + 1.55, tankR * 0.62, { ry: -0.78 });
  f.add("metal", GEO.cone8, 0, tankY + tankH + 0.95, 0, tankR * 2 + 0.5, 1.9, tankR * 2 + 0.5, C.roofRust);
  f.add("metal", GEO.pole, 0, tankY + tankH + 2.35, 0, 0.14, 1.4, 0.14, C.steelDark);
  f.add("struct", GEO.ico, 0, tankY + tankH + 3.08, 0, 0.34, 0.34, 0.34, accent);

  // downpipe with foot elbow
  f.add("metal", GEO.cyl8, 2.45, F + legH / 2 - 0.2, 2.2, 0.26, legH - 0.6, 0.26, C.steelDark);
  f.add("metal", GEO.cyl8, 2.45, F + 0.25, 2.45, 0.26, 0.85, 0.26, C.steelDark, { rx: HALF_PI });

  // ladder on the -X face
  for (const sz of [-0.36, 0.36]) f.box("metal", C.steelDark, 0.1, legH - 0.2, 0.1, -(legOff + 0.25), F + 0.2, sz);
  for (let i = 0; i < 6; i++) f.box("metal", C.steelDark, 0.1, 0.08, 0.8, -(legOff + 0.25), F + 0.85 + i * 1.15, 0);
  return f;
}

function buildRadioMast(name, x, z, rot, opts = {}) {
  bump("radio_mast");
  const accent = opts.accent ?? C.rust;
  const f = beginFrame(name, "radio_mast", x, z, rot, 3.55, 3.45, { pad: 0.24 });
  const F = 0.14;
  f.plinth(4.4, 3.6, C.concreteDark, F, 0.7);

  // equipment shed
  f.box("struct", C.concrete, 2.1, 2.15, 1.75, 1.75, F, 0.95);
  f.box("metal", C.steelDark, 2.5, 0.18, 2.15, 1.75, F + 2.15, 0.95);
  f.box("struct", accent, 2.14, 0.3, 1.79, 1.75, F + 1.55, 0.95);
  f.box("glass", C.glass, 0.62, 0.55, 0.08, 1.75, F + 1.0, 1.86);
  f.box("struct", C.woodDark, 0.8, 1.85, 0.1, 2.25, F, 1.86);

  // 4-section lattice mast (square plan, tapered slightly by section)
  const mastH = 24.0, secs = 4, secH = mastH / secs;
  const half0 = 0.78, half1 = 0.32;
  const halfAt = (i) => half0 + (half1 - half0) * (i / secs);
  for (let si = 0; si < secs; si++) {
    const y0 = F + si * secH;
    const hb = halfAt(si), ht = halfAt(si + 1);
    const hm = (hb + ht) / 2;
    const ym = y0 + secH / 2;
    const col = si >= 2 ? accent : C.steel;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      // legs: approximated as vertical posts of the section's mean half-width
      f.box("metal", col, 0.16, secH, 0.16, sx * hm, y0, sz * hm);
    }
    // horizontal ring at the top of the section
    for (const s of [-1, 1]) {
      f.box("metal", C.steelDark, ht * 2, 0.11, 0.11, 0, y0 + secH - 0.08, s * ht);
      f.box("metal", C.steelDark, 0.11, 0.11, ht * 2, s * ht, y0 + secH - 0.08, 0);
    }
    // one diagonal per face
    const diagLen = Math.hypot(ht * 2, secH);
    const ang = Math.atan2(ht * 2, secH);
    for (const s of [-1, 1]) {
      f.box("metal", C.steelDark, 0.09, diagLen, 0.09, 0, ym - diagLen * 0.5 + diagLen * 0.5, s * hm, { rz: s > 0 ? ang : -ang });
      f.box("metal", C.steelDark, 0.09, diagLen, 0.09, s * hm, ym - diagLen * 0.5 + diagLen * 0.5, 0, { rx: s > 0 ? -ang : ang });
    }
  }
  // top pole, antenna panels, beacon
  f.add("metal", GEO.pole, 0, F + mastH + 1.6, 0, 0.2, 3.2, 0.2, C.steelDark);
  f.box("metal", C.steel, 1.6, 0.1, 0.1, 0, F + mastH + 2.1, 0);
  for (const sx of [-1, 1]) f.box("metal", C.offWhite, 0.2, 1.5, 0.22, sx * 0.48, F + mastH - 2.0, 0);
  f.add("struct", GEO.ico, 0, F + mastH + 3.4, 0, 0.42, 0.42, 0.42, C.beacon);

  // guy anchors + wires
  const topY = F + mastH - 4.0;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const ax = sx * 3.0, az = sz * 3.0;
    const h = f.drop + 1.05;
    f.box("struct", C.concreteDark, 0.62, h, 0.62, ax, F + 0.32 - h, az);
    const pTop = f.point(sx * 0.5, topY, sz * 0.5);
    const pBase = f.point(ax, F + 0.36, az);
    addBeam("metal", pTop, pBase, 0.05, C.steelDark);
  }
  return f;
}

/* ------------------------------- roadside -------------------------------- */
function buildBarn(name, x, z, rot, opts = {}) {
  bump("barn");
  const w = opts.w ?? 12, d = opts.d ?? 18;
  const wallH = opts.wallH ?? 4.8, roofH = opts.roofH ?? 4.0;
  const wallCol = opts.wall ?? C.timberRed;
  const roofCol = opts.roof ?? C.roofTin;
  const siloX = w / 2 + 2.9, siloZ = -d * 0.24;
  const f = beginFrame(name, "barn", x, z, rot, w / 2 + 5.9, d / 2 + 3.0, { pad: 0.26 });
  const F = 0.15;

  f.plinth(w, d, C.stoneDark, F, 1.0);
  f.box("struct", wallCol, w, wallH, d, 0, F, 0);
  f.box("struct", C.stone, w + 0.1, 0.75, d + 0.1, 0, F, 0);
  // corner timbers and eave beam
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("struct", C.woodDark, 0.28, wallH, 0.28, sx * (w / 2 - 0.05), F, sz * (d / 2 - 0.05));
  }
  f.box("struct", C.woodDark, w + 0.18, 0.22, d + 0.18, 0, F + wallH - 0.26, 0);
  // vertical battens on the front elevation
  for (const sx of [-0.4, -0.16, 0.16, 0.4]) {
    f.box("struct", C.woodDark, 0.1, wallH - 0.9, 0.1, sx * w, F + 0.78, d / 2 + 0.03);
  }
  // gable roof + ridge cap + patch
  const roofY = F + wallH;
  f.add("struct", GEO.roof, 0, roofY, 0, w + 1.4, roofH, d + 1.4, roofCol);
  f.add("struct", GEO.gable, 0, roofY, d / 2 + 0.015, w, roofH, 1, wallCol);
  f.add("struct", GEO.gable, 0, roofY, -(d / 2 + 0.015), w, roofH, 1, wallCol);
  f.box("struct", C.steelDark, 0.3, 0.16, d + 1.5, 0, roofY + roofH - 0.06, 0);
  const slope = Math.atan2(roofH, w / 2);
  f.box("struct", opts.patch ?? C.roofRust, 2.6, 0.1, 3.4, w * 0.17, roofY + roofH * 0.6, -d * 0.14, { rz: -slope });

  // big double doors on the +Z front
  const doorW = w * 0.2, doorH = Math.min(3.5, wallH - 1.25);
  for (const sx of [-1, 1]) {
    f.box("struct", C.woodDark, doorW, doorH, 0.16, sx * (doorW / 2 + 0.04), F, d / 2 + 0.07);
    f.box("struct", C.wood, doorW - 0.2, 0.18, 0.18, sx * (doorW / 2 + 0.04), F + doorH - 0.36, d / 2 + 0.1);
    f.box("struct", C.wood, doorW - 0.2, 0.18, 0.18, sx * (doorW / 2 + 0.04), F + 0.3, d / 2 + 0.1);
    // leaf diagonal
    const diagL = Math.hypot(doorW - 0.2, doorH - 0.6);
    const diagA = Math.atan2(doorW - 0.2, doorH - 0.6);
    f.box("struct", C.wood, 0.14, diagL, 0.18, sx * (doorW / 2 + 0.04), F + 0.3 + (doorH - 0.6 - diagL) / 2, d / 2 + 0.14, { rz: sx * diagA });
  }
  f.box("struct", C.woodDark, doorW * 2 + 0.7, 0.28, 0.24, 0, F + doorH, d / 2 + 0.08);

  // hayloft door + hoist beam in the gable
  f.box("struct", C.woodDark, 1.9, 1.7, 0.08, 0, F + wallH + 0.32, d / 2 + 0.04);
  f.box("struct", C.interior, 1.5, 1.3, 0.12, 0, F + wallH + 0.52, d / 2 + 0.07);
  f.box("struct", C.woodDark, 0.18, 0.18, 2.2, 0, F + wallH + roofH - 0.22, d / 2 + 0.95);

  // side windows
  for (const sx of [-1, 1]) {
    for (const wz of [-d * 0.24, d * 0.2]) {
      f.box("struct", C.woodDark, 0.08, 1.05, 0.95, sx * (w / 2 + 0.04), F + 2.15, wz);
      f.box("glass", C.glass, 0.1, 0.76, 0.66, sx * (w / 2 + 0.07), F + 2.3, wz);
    }
  }

  // round silo on the right side
  f.box("struct", C.stoneDark, 5.9, f.drop + F + 0.8, 5.9, siloX, F - (f.drop + F + 0.8), siloZ);
  const siloBase = F;
  f.add("struct", GEO.cyl10, siloX, siloBase + 4.5, siloZ, 5.0, 9.0, 5.0, opts.silo ?? C.concreteLight);
  f.add("metal", GEO.cyl10, siloX, siloBase + 2.2, siloZ, 5.1, 0.2, 5.1, C.steelDark);
  f.add("metal", GEO.cyl10, siloX, siloBase + 6.6, siloZ, 5.1, 0.2, 5.1, C.steelDark);
  f.add("metal", GEO.cone8, siloX, siloBase + 9.0 + 0.95, siloZ, 5.8, 1.9, 5.8, opts.patch ?? C.roofRust);
  f.add("metal", GEO.pole, siloX, siloBase + 10.95 + 0.6, siloZ, 0.12, 1.2, 0.12, C.steelDark);
  f.box("struct", C.steelDark, 1.1, 2.1, 0.16, siloX, siloBase, siloZ + 2.48);
  f.box("struct", C.woodDark, 0.36, 8.0, 0.12, siloX + 1.75, siloBase + 0.8, siloZ + 1.75, { ry: -0.6 });

  // gravel yard with hay bales in front-right
  const padH = f.drop + F + 0.6;
  f.box("struct", C.earth, 5.0, padH, 3.2, 2.9, F - padH, d / 2 + 1.4);
  const bales = [
    [1.7, 1.6, 0], [3.1, 1.5, 0], [4.3, 2.0, 1], [2.4, 1.62, 1]
  ];
  for (const [bx, bz, stacked] of bales) {
    const by = F + 0.53 + stacked * 1.0;
    f.add("struct", GEO.cyl6, bx, by, d / 2 + bz, 1.06, 1.28, 1.06, stacked ? C.hayDark : C.hay, { rz: HALF_PI });
  }
  return f;
}

function buildBoom(name, x, z, rot, opts = {}) {
  bump("boom_gate");
  const L = opts.length ?? 6.2;
  const f = beginFrame(name, "boom_gate", x, z, rot, 0.85, 0.95, { pad: 0.12 });
  const F = 0.1;
  const baseH = f.drop + 0.55;
  f.box("struct", C.concreteDark, 1.15, baseH, 1.15, 0, F - baseH, 0);
  f.box("struct", C.steelDark, 0.3, 1.5, 0.3, 0, F, 0);
  f.box("metal", C.hazard, 0.34, 0.24, 0.34, 0, F + 0.45, 0);
  f.box("struct", C.steelDark, 0.55, 0.5, 0.7, 0, F + 0.55, -0.55);
  const segs = 8, segLen = L / segs;
  for (let i = 0; i < segs; i++) {
    f.box("struct", i % 2 ? C.offWhite : C.hazard, 0.24, 0.26, segLen * 0.94, 0, F + 1.05, 0.2 + segLen * (i + 0.5));
  }
  f.box("struct", C.beacon, 0.3, 0.32, 0.14, 0, F + 1.02, 0.2 + L + 0.05);
  f.box("metal", C.steelDark, 0.3, 0.3, 0.3, 0, F + 0.76, 2.2);
  f.box("glass", C.glassWarm, 0.2, 0.16, 0.2, 0, F + 0.62, 2.2);
  return f;
}

function buildCheckpoint(name, x, z, rot, opts = {}) {
  bump("checkpoint");
  const accent = opts.accent ?? C.hazard;
  const f = beginFrame(name, "checkpoint", x, z, rot, 7.7, 4.0, { pad: 0.24 });
  const F = 0.15;
  const padH = f.drop + F + 0.9;

  // ---- guard hut (local +X side, facing the road / +Z) ----
  const hx = 3.5, hz = -1.9, hw = 4.0, hd = 3.0, hH = 2.7;
  f.box("struct", C.concreteDark, hw + 1.0, padH, hd + 1.0, hx, F - padH, hz);
  f.box("struct", C.concrete, hw, hH, hd, hx, F, hz);
  f.box("metal", C.steelDark, hw + 0.8, 0.24, hd + 0.8, hx, F + hH, hz, { rx: 0.09 });
  f.box("struct", accent, hw + 0.84, 0.26, 0.1, hx, F + hH - 0.3, hz + hd / 2 + 0.43);
  // window + frame on the front wall
  f.box("struct", C.woodDark, 1.5, 1.05, 0.08, hx - 0.8, F + 1.33, hz + hd / 2 + 0.02);
  f.box("glass", C.glass, 1.25, 0.8, 0.1, hx - 0.8, F + 1.45, hz + hd / 2 + 0.05);
  // door + step
  f.box("struct", C.woodDark, 0.92, 2.0, 0.14, hx + 1.0, F, hz + hd / 2 + 0.06);
  f.box("struct", accent, 0.92, 0.22, 0.1, hx + 1.0, F + 1.72, hz + hd / 2 + 0.08);
  f.box("struct", C.concreteLight, 1.35, 0.18, 0.7, hx + 1.0, F - 0.05, hz + hd / 2 + 0.47);
  // side window + roof vent pipe
  f.box("glass", C.glass, 0.08, 0.62, 0.82, hx - hw / 2 - 0.05, F + 1.5, hz);
  f.add("metal", GEO.cyl8, hx + 1.4, F + hH + 0.5, hz - 0.8, 0.32, 0.9, 0.32, C.steelDark);

  // ---- watchtower (local -X side) ----
  bump("watchtower");
  const tx = -5.2, tz = -1.5;
  f.box("struct", C.concreteDark, 4.3, padH, 4.3, tx, F - padH, tz);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("struct", C.woodDark, 0.28, 5.4, 0.28, tx + sx * 1.3, F, tz + sz * 1.3);
  }
  // diagonal wind braces on all four faces
  const brL = Math.hypot(2.6, 5.4), brA = Math.atan2(2.6, 5.4);
  for (const s of [-1, 1]) {
    f.box("struct", C.wood, 0.14, brL, 0.14, tx, F + 2.7 - brL / 2, tz + s * 1.3, { rz: s * brA });
    f.box("struct", C.wood, 0.14, brL, 0.14, tx + s * 1.3, F + 2.7 - brL / 2, tz, { rx: -s * brA });
  }
  const legTop = F + 5.4;
  f.box("struct", C.wood, 3.7, 0.28, 3.7, tx, legTop, tz);
  f.box("struct", accent, 3.76, 0.2, 3.76, tx, legTop + 0.04, tz);
  const py = legTop + 0.28;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("metal", C.steelDark, 0.1, 1.0, 0.1, tx + sx * 1.72, py, tz + sz * 1.72);
  }
  for (const s of [-1, 1]) {
    f.box("metal", C.steelDark, 3.5, 0.08, 0.08, tx, py + 0.94, tz + s * 1.72);
    f.box("metal", C.steelDark, 0.08, 0.08, 3.5, tx + s * 1.72, py + 0.94, tz);
  }
  // roof posts, mono-pitch roof, searchlight
  const roofBase = py + 2.15;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    f.box("struct", C.woodDark, 0.14, 2.2, 0.14, tx + sx * 1.65, py, tz + sz * 1.65);
  }
  f.box("metal", C.steelDark, 4.1, 0.2, 4.3, tx, roofBase, tz, { rx: 0.1 });
  f.box("struct", C.oliveDark, 3.9, 0.12, 4.1, tx, roofBase + 0.2, tz, { rx: 0.1 });
  f.box("metal", C.steelDark, 0.45, 0.42, 0.7, tx + 1.2, py + 1.05, tz + 1.25);
  f.box("glass", C.glassWarm, 0.34, 0.32, 0.1, tx + 1.2, py + 1.1, tz + 1.63);
  // ladder on the far side
  for (const sz of [-0.34, 0.34]) f.box("metal", C.steelDark, 0.09, 5.45, 0.09, tx - 1.74, F + 0.1, tz + sz);
  for (let i = 0; i < 4; i++) f.box("metal", C.steelDark, 0.09, 0.08, 0.8, tx - 1.74, F + 0.9 + i * 1.25, tz);

  // ---- boom gate, sandbag walls and supply crates in front (toward the road) ----
  const bp = f.point(0.3, 0, 3.6);
  buildBoom(name + "_boom", bp.x, bp.z, rot, { length: 6.2 });
  const sa = f.point(3.7, 0, 2.85);
  const sb = f.point(-3.7, 0, 2.85);
  buildSandbagWall(name + "_bags_a", sa.x, sa.z, rot - 0.06, 3.9, {});
  buildSandbagWall(name + "_bags_b", sb.x, sb.z, rot + 0.06, 3.9, {});
  const cr = f.point(0.4, 0, -6.3);
  buildCrates(name + "_crates", cr.x, cr.z, rot + 0.35, { count: 3 });
  return f;
}

function buildPowerLine(name, poles, opts = {}) {
  const attaches = [];
  const wireCol = opts.wire ?? C.steelDark;
  poles.forEach((p, i) => {
    bump("power_pole");
    const f = beginFrame(`${name}_pole_${i + 1}`, "power_pole", p.x, p.z, p.rot ?? 0, 0.65, 0.65, { pad: 0.1 });
    const F = 0.05, H = 9.3;
    // pole (buried 0.6 m) and concrete collar
    f.add("struct", GEO.taper6, 0, H / 2 - 0.6, 0, 0.44, H + 1.2, 0.44, C.woodDark);
    const collarH = f.drop + 0.6;
    f.box("struct", C.concreteDark, 0.64, collarH, 0.64, 0, F - collarH, 0);
    // crossarm and knee braces (three primary conductors ride the top arm)
    f.box("struct", C.wood, 3.0, 0.16, 0.18, 0, H - 0.95, 0);
    for (const s of [-1, 1]) f.box("struct", C.wood, 0.1, 1.2, 0.1, s * 0.42, H - 1.52, 0, { rz: s * 0.72 });
    // insulators + wire attachment points
    const pts = [];
    for (const ix of [-1.32, 0, 1.32]) {
      f.box("struct", C.offWhite, 0.16, 0.34, 0.16, ix, H - 0.8, 0);
      pts.push(f.point(ix, H - 0.46, 0));
    }
    if (p.transformer) {
      f.add("metal", GEO.cyl8, 0.66, H - 2.6, 0.4, 0.72, 1.15, 0.72, C.steel);
      f.box("metal", C.steelDark, 0.8, 0.14, 0.8, 0.66, H - 1.5, 0.4);
    }
    attaches.push(pts);
  });
  // overhead wires between consecutive poles
  for (let i = 1; i < attaches.length; i++) {
    for (let k = 0; k < attaches[i].length; k++) {
      addBeam("metal", attaches[i - 1][k], attaches[i][k], 0.052, wireCol);
    }
  }
}

/* ------------------------------- skyline --------------------------------- */
function buildTurbine(name, x, z, rot, opts = {}) {
  bump("wind_turbine");
  const hubH = opts.hubH ?? 38;
  const accent = opts.accent ?? C.rust;
  const f = beginFrame(name, "wind_turbine", x, z, rot, 4.2, 4.2, { pad: 0.26 });
  const F = 0.16;
  f.plinth(6.8, 6.8, C.concreteDark, F, 0.8, 1.6);

  // tapered tower (bottom radius 2.45, top radius ~1.03) and painted hoops
  f.add("metal", GEO.turbTower, 0, F + hubH / 2, 0, 4.9, hubH, 4.9, C.offWhite);
  const radiusAt = (h) => 2.45 + (1.029 - 2.45) * (h / hubH);
  const band1H = hubH * 0.5, band2H = hubH * 0.9;
  f.add("metal", GEO.cyl10, 0, F + band1H, 0, radiusAt(band1H) * 2 + 0.09, 1.9, radiusAt(band1H) * 2 + 0.09, accent);
  f.add("metal", GEO.cyl10, 0, F + band2H, 0, radiusAt(band2H) * 2 + 0.09, 1.4, radiusAt(band2H) * 2 + 0.09, C.rustDark);

  // base door + small plate
  f.box("struct", C.steelDark, 1.0, 2.2, 0.22, 0, F, 2.34);
  f.box("struct", accent, 1.16, 0.2, 0.18, 0, F + 2.25, 2.36);

  // nacelle, hub and blades
  const hubY = F + hubH + 0.95;
  f.box("metal", C.offWhite, 2.3, 2.0, 4.5, 0, hubY - 1.0, -0.45);
  f.box("metal", accent, 2.36, 0.3, 4.56, 0, hubY - 0.2, -0.45);
  f.box("metal", C.steelDark, 2.0, 0.22, 3.6, 0, hubY - 1.05, -0.45);
  f.add("metal", GEO.cyl8, 0, hubY + 0.05, 2.15, 1.9, 1.6, 1.9, C.offWhite, { rx: HALF_PI });
  f.add("struct", GEO.ico, 0, hubY + 0.05, 3.0, 0.8, 0.8, 0.8, accent);

  const zPlane = 2.62;
  const rz0 = opts.rotor ?? 0.3;
  for (let i = 0; i < 3; i++) {
    const a = rz0 + i * TAU / 3;
    const dx = Math.cos(a), dy = Math.sin(a);
    const innerL = 7.4, innerR = 4.35;
    const outerL = 9.1, outerR = 12.55;
    const tipL = 1.15, tipR = 16.35;
    f.box("metal", C.offWhite, 0.95, innerL, 0.26, dx * innerR, hubY + 0.05 + dy * innerR - innerL / 2, zPlane, { rz: a - HALF_PI });
    f.box("metal", C.offWhite, 0.62, outerL, 0.2, dx * outerR, hubY + 0.05 + dy * outerR - outerL / 2, zPlane, { rz: a - HALF_PI });
    f.box("metal", accent, 0.66, tipL, 0.22, dx * tipR, hubY + 0.05 + dy * tipR - tipL / 2, zPlane, { rz: a - HALF_PI });
  }
  f.add("metal", GEO.pole, 0, hubY + 1.22, -1.4, 0.1, 0.7, 0.1, C.steelDark);
  f.add("struct", GEO.ico, 0, hubY + 1.62, -1.4, 0.34, 0.34, 0.34, C.beacon);
  return f;
}

/* --------------------------- region compositions -------------------------- */
function buildBlueBase() {
  const S = MAP.spawns.blue;
  const accent = C.teamBlue;

  buildHangar("blue_hangar_1", S.x + 44, S.z - 32, -HALF_PI, { accent, wall: C.concrete, roof: C.roofTin });
  buildHangar("blue_hangar_2", S.x + 44, S.z + 2, -HALF_PI, { accent, wall: C.concreteWarm, roof: C.roofTin });
  buildHangar("blue_hangar_3", S.x + 44, S.z + 36, -HALF_PI, { accent, wall: C.concrete, roof: C.roofRust });

  buildTower("blue_control_tower", S.x - 28, S.z - 56, 0.45, { accent });
  buildFuelDepot("blue_fuel_depot", S.x + 42, S.z - 52, 0.04, { accent });
  buildRadar("blue_radar", S.x + 66, S.z - 10, -0.55, { accent });

  buildBunker("blue_bunker_1", S.x + 28, S.z + 56, 0.15, { accent });
  buildBunker("blue_bunker_2", S.x + 62, S.z + 26, -0.3, { accent });
  buildBunker("blue_bunker_3", S.x - 26, S.z - 44, 0.2, { accent });
  buildBunker("blue_bunker_4", S.x + 22, S.z - 54, -0.25, { accent });

  buildWindsock("blue_windsock", S.x - 19.5, S.z - 50, 0.5, {});
  buildSandbagWall("blue_sandbags_entrance_e", S.x + 11.5, S.z + 62, 0.03, 7.0, { crown: true });
  buildSandbagWall("blue_sandbags_entrance_w", S.x - 10.5, S.z + 64, 0.03, 6.5, {});
  buildSandbagWall("blue_sandbags_fuel", S.x + 37, S.z - 61, 0.05, 5.5, {});
  buildCrates("blue_crates_hangar", S.x + 47, S.z - 15, 0.3, { count: 5 });
  buildCrates("blue_crates_gate", S.x + 36, S.z + 52, -0.2, { count: 4 });

  // concrete apron in front of the hangars + bay guide lines + edge stripe
  addGroundStrip("surface", S.x + 30.2, S.z + 3, 11.5, 102, 0, 0.13, C.concreteWarm, { rows: 18, cols: 2 });
  for (const dz of [-32, 2, 36]) {
    addGroundStrip("surface", S.x + 29.4, S.z + dz, 0.32, 9.6, HALF_PI, 0.19, C.hazard, { rows: 3, cols: 1 });
  }
  addGroundStrip("surface", S.x + 25.0, S.z + 3, 0.28, 98, 0, 0.19, C.lineFaded, { rows: 16, cols: 1 });
}

function buildRedBase() {
  const S = MAP.spawns.red;
  const accent = C.teamRed;

  buildHangar("red_hangar_1", S.x - 44, S.z - 34, HALF_PI, { accent, wall: C.concreteWarm, roof: C.roofTin });
  buildHangar("red_hangar_2", S.x - 44, S.z, HALF_PI, { accent, wall: C.concrete, roof: C.roofRust });
  buildHangar("red_hangar_3", S.x - 44, S.z + 34, HALF_PI, { accent, wall: C.concrete, roof: C.roofTin });

  buildTower("red_control_tower", S.x + 24, S.z + 58, -2.75, { accent });
  buildFuelDepot("red_fuel_depot", S.x - 38, S.z - 54, 0.04, { accent });
  buildRadar("red_radar", S.x - 66, S.z + 10, 0.55, { accent });

  buildBunker("red_bunker_1", S.x + 24, S.z - 54, 0.5, { accent });
  buildBunker("red_bunker_2", S.x + 14, S.z - 62, 0.15, { accent });
  buildBunker("red_bunker_3", S.x - 62, S.z - 22, 0.3, { accent });
  buildBunker("red_bunker_4", S.x - 30, S.z + 56, -0.2, { accent });

  buildWindsock("red_windsock", S.x + 15, S.z + 48, 0.5, {});
  buildSandbagWall("red_sandbags_entrance_e", S.x - 2.2, S.z - 62, -0.02, 7.0, { crown: true });
  buildSandbagWall("red_sandbags_entrance_w", S.x - 22.2, S.z - 64, -0.02, 6.5, {});
  buildSandbagWall("red_sandbags_south", S.x + 13, S.z + 66, 0.4, 5.5, {});
  buildCrates("red_crates_hangar", S.x - 39, S.z - 18, 0.4, { count: 5 });
  buildCrates("red_crates_gate", S.x + 13, S.z - 50, 0.2, { count: 4 });

  // concrete apron in front of the hangars + bay guide lines + edge stripe
  addGroundStrip("surface", S.x - 30.2, S.z - 2, 11.4, 102, 0, 0.13, C.concreteWarm, { rows: 18, cols: 2 });
  for (const dz of [-34, 0, 34]) {
    addGroundStrip("surface", S.x - 29.6, S.z + dz, 0.32, 9.4, HALF_PI, 0.19, C.hazard, { rows: 3, cols: 1 });
  }
  addGroundStrip("surface", S.x - 25.0, S.z - 2, 0.28, 98, 0, 0.19, C.lineFaded, { rows: 16, cols: 1 });

  // Red-team runway.  Kept slightly further east/north of the spawn pad so the
  // strip sits in a natural clearing between the pre-existing tree instances.
  const rx = S.x + 65, rz = S.z - 10;
  addGroundStrip("surface", rx, rz, 18, 110, 0, 0.14, C.asphalt, { rows: 22, cols: 3 });
  addGroundStrip("surface", rx - 8.1, rz, 0.34, 104, 0, 0.2, C.lineFaded, { rows: 18, cols: 1 });
  addGroundStrip("surface", rx + 8.1, rz, 0.34, 104, 0, 0.2, C.lineFaded, { rows: 18, cols: 1 });
  for (let i = 0; i < 9; i++) {
    addGroundStrip("surface", rx, rz - 42.4 + i * 10.6, 0.9, 4.8, 0, 0.2, C.line, { rows: 1, cols: 1 });
  }
  for (const tz of [rz - 49, rz + 49]) {
    for (const dx of [-6.6, -2.2, 2.2, 6.6]) {
      addGroundStrip("surface", rx + dx, tz, 1.05, 4.0, 0, 0.2, C.line, { rows: 1, cols: 1 });
    }
  }
}

function buildVillage() {
  const houses = [
    { name: "village_house_1", x: 28, z: 50, rot: -2.72, w: 9.6, d: 7.4, wallH: 3.75, roofH: 2.5, wall: C.plasterA, roof: C.roofBrown, shutters: C.oliveDark, chimneyX: 0.28, chimneyZ: -0.2 },
    { name: "village_house_2", x: -12, z: 64, rot: 2.91, w: 8.6, d: 7.0, wallH: 5.9, roofH: 2.4, wall: C.plasterB, roof: C.roofRust, shutters: C.woodDark, chimneyX: -0.26, chimneyZ: 0.16 },
    { name: "village_house_3", x: -15, z: -78, rot: 0.251, w: 8.4, d: 6.6, wallH: 3.6, roofH: 2.3, wall: C.plasterD, roof: C.roofSlate, shutters: C.rustDark, chimneyX: -0.24, chimneyZ: 0.18 },
    { name: "village_house_4", x: -30, z: -56, rot: 0.58, w: 9.8, d: 7.6, wallH: 4.0, roofH: 2.6, wall: C.plasterA, roof: C.roofSlate, shutters: C.oliveDark, chimneyX: 0.27, chimneyZ: -0.2 },
    { name: "village_house_5", x: -48, z: -8, rot: 1.494, w: 8.8, d: 6.8, wallH: 3.8, roofH: 2.4, wall: C.plasterC, roof: C.roofBrown, shutters: C.rustDark, chimneyX: -0.28, chimneyZ: -0.18 },
    { name: "village_house_6", x: 29, z: -62, rot: -0.407, w: 9.0, d: 7.2, wallH: 5.8, roofH: 2.4, wall: C.plasterB, roof: C.roofSlate, shutters: C.rustDark, chimneyX: 0.25, chimneyZ: 0.18 },
    { name: "village_house_7", x: 70, z: 18, rot: -1.892, w: 9.2, d: 7.4, wallH: 3.9, roofH: 2.5, wall: C.plasterD, roof: C.roofRust, shutters: C.oliveDark, chimneyX: 0.26, chimneyZ: -0.18 },
    { name: "village_house_8", x: -86, z: -4, rot: HALF_PI, w: 8.6, d: 6.8, wallH: 3.6, roofH: 2.4, wall: C.plasterA, roof: C.roofBrown, shutters: C.oliveDark, chimneyX: -0.26, chimneyZ: -0.18 }
  ];
  for (const h of houses) {
    const { name, ...opts } = h;
    opts.rot += (RNG() - 0.5) * 0.1;
    buildHouse(name, opts.x, opts.z, opts.rot, opts);
  }

  buildWaterTower("village_water_tower", 20, -44, 0.4, { accent: C.rust });
  buildRadioMast("village_radio_mast", 44, -76, 0.3, { accent: C.rust });

  buildRuin("village_ruin_1", -66, -16, 0.6, { w: 9.6, d: 7.4 });
  buildRuin("village_ruin_2", 68, -64, -0.35, { w: 9.2, d: 7.2 });
  buildRuin("village_ruin_3", 88, 36, 2.2, { w: 8.6, d: 6.8 });

  buildSandbagWall("village_sandbags_east", 18, 34, -0.05, 5.0, { crown: true });
  buildSandbagWall("village_sandbags_west", -25, 38, 0.1, 4.6, {});
  buildCrates("village_crates", 18, 78, 0.2, { count: 4 });
}

function buildRoadside() {
  buildBarn("roadside_barn_north", 7, -720, -HALF_PI + 0.02, {
    wall: C.timberRed, roof: C.roofTin, silo: C.concreteLight, patch: C.roofRust
  });
  buildBarn("roadside_barn_south", 40, 520, -HALF_PI - 0.02, {
    w: 11.5, d: 17, wallH: 4.6, roofH: 3.8, wall: C.timberRed2, roof: C.roofBrown, silo: C.concrete, patch: C.roofSlate
  });
  buildBarn("roadside_barn_far_south", -30, 1470, HALF_PI + 0.02, {
    wall: C.timberRed, roof: C.roofTin, silo: C.concreteLight, patch: C.roofRust
  });

  buildCheckpoint("roadside_checkpoint_north", -15.0, -307.7, 1.6, { accent: C.hazard });
  buildCheckpoint("roadside_checkpoint_south", 21.0, 343.8, -1.56, { accent: C.hazard });

  const northPoles = [
    { x: -26.1, z: -890, rot: 0.02 },
    { x: -25.1, z: -830, rot: 0.02 },
    { x: -24.0, z: -770, rot: 0.02 },
    { x: -22.9, z: -710, rot: 0.02, transformer: true },
    { x: -21.7, z: -650, rot: 0.02 },
    { x: -20.5, z: -590, rot: 0.02 },
    { x: -19.3, z: -530, rot: 0.02 }
  ];
  const southPoles = [
    { x: 2.7, z: 470, rot: -0.01 },
    { x: 2.7, z: 530, rot: -0.01 },
    { x: 2.3, z: 590, rot: -0.01 },
    { x: 1.8, z: 650, rot: -0.01 },
    { x: 1.3, z: 710, rot: -0.01, transformer: true },
    { x: 0.8, z: 770, rot: -0.01 },
    { x: 0.2, z: 830, rot: -0.01 }
  ];
  buildPowerLine("roadside_powerline_north", northPoles);
  buildPowerLine("roadside_powerline_south", southPoles);
}

function buildSkyline() {
  buildTurbine("skyline_turbine_west", -540, -740, 0.55, { hubH: 38, rotor: 0.35 });
  buildTurbine("skyline_turbine_east", 540, -260, 0.25, { hubH: 40, rotor: 1.4 });
  buildTurbine("skyline_turbine_south", -220, 700, 0.8, { hubH: 37, rotor: -0.5 });
}

/* --------------------------------- entry --------------------------------- */
/**
 * Build and attach all scenery.
 * @param {THREE.Scene} scene  Scene to add the "scenery" group to.
 * @param {{heightAt:(x:number,z:number)=>number}} world  World height provider.
 * @returns {THREE.Group} the "scenery" group (userData.scenery === true).
 */
export function addScenery(scene, world) {
  if (!scene || typeof scene.add !== "function") {
    throw new Error("addScenery(scene, world): scene.add is required");
  }
  const heightFn = world && typeof world.heightAt === "function"
    ? (x, z) => world.heightAt(x, z)
    : () => 0;
  HEIGHT = (x, z) => {
    const h = heightFn(x, z);
    return Number.isFinite(h) ? h : 0;
  };

  // reset all per-build state so repeated calls are deterministic
  RNG = mulberry32(SCENERY_SEED);
  ANCHORS.length = 0;
  REGIONS.length = 0;
  for (const k of Object.keys(COUNTS)) delete COUNTS[k];
  GEO = GEO || makeUnitGeometries();
  MATS = makeMaterials();

  GROUP = new THREE.Group();
  GROUP.name = "scenery";
  GROUP.userData.scenery = true;
  GROUP.userData.seed = SCENERY_SEED;

  beginRegion("airbase_blue", "Blue-team airbase");
  buildBlueBase();
  endRegion();

  beginRegion("airbase_red", "Red-team airbase");
  buildRedBase();
  endRegion();

  beginRegion("village", "Central village & forward outpost");
  buildVillage();
  endRegion();

  beginRegion("roadside", "Roadside barns, checkpoints, power lines & watchtowers");
  buildRoadside();
  endRegion();

  beginRegion("skyline", "Hilltop wind turbines");
  buildSkyline();
  endRegion();

  let totalTris = 0;
  for (const r of REGIONS) totalTris += r.triangles;
  GROUP.userData.triangles = totalTris;
  GROUP.userData.counts = { ...COUNTS };
  GROUP.userData.regions = REGIONS.map((r) => ({
    name: r.name, label: r.label, triangles: r.triangles
  }));
  GROUP.userData.anchors = ANCHORS.slice();

  scene.add(GROUP);
  REGION = null;
  return GROUP;
}
