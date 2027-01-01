import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { isModelEnabled } from "../core/ModelSettings.js";
import { assetUrl } from "../core/AssetUrl.js";

/*
 * War-Thunder-style GLB imports (Sketchfab).  Each model is measured at load
 * time, rotated so its long axis lies on +Z, scaled to a real-world length and
 * centred; tanks additionally sit their tracks on y = 0.
 */
const DEFS = {
  // axis = which model axis runs nose→tail ("z" default, "x" for the Su-35)
  bf109f4: { file: "bf109.glb", length: 8.9, kind: "plane", axis: "z" },
  p51d: { file: "p51.glb", length: 9.8, kind: "plane", axis: "z" },
  su35: { file: "su35.glb", length: 21.9, kind: "plane", axis: "x", flip: true },
  "t34-85": { file: "t34.glb", length: 6.1, kind: "tank", axis: "x" },
  "tiger-h1": { file: "tiger.glb", length: 8.45, kind: "tank", axis: "z" },
  q5: { file: "q5.glb", length: 16.7, kind: "plane", axis: "x", flip: true },
  nuke: { file: "nuke.glb", length: 4.2, kind: "bomb", axis: "z" }
};

const templates = {};
const pending = {};
const failed = {};

/* Split a baked tank mesh into hull and turret by triangle centroid. */
function splitTankTurret(inner) {
  inner.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(inner);
  const size = bounds.getSize(new THREE.Vector3());
  const minY = bounds.min.y;
  const height = Math.max(0.01, size.y);
  const meshes = [];
  inner.traverse(o => { if (o.isMesh) meshes.push(o); });

  // Profile the hull width: the turret ring is where the silhouette suddenly
  // narrows (wide hull/tracks below, narrow turret above).  Median radius per
  // height layer keeps the thin gun barrel from skewing the measurement.
  const LAYERS = 40;
  const buckets = Array.from({ length: LAYERS }, () => []);
  const v = new THREE.Vector3();
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const li = Math.min(LAYERS - 1, Math.max(0, Math.floor((v.y - minY) / height * LAYERS)));
      buckets[li].push(Math.hypot(v.x, v.z));
    }
  }
  const medians = buckets.map(a => a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);
  let maxMed = 0;
  let maxLayer = 0;
  for (let i = 0; i < LAYERS; i++) {
    if (medians[i] > maxMed) { maxMed = medians[i]; maxLayer = i; }
  }
  // Only look above the widest slice: tracks/floor are narrow at the very
  // bottom and must not be mistaken for the turret ring.
  let turretLayer = LAYERS - 1;
  for (let i = maxLayer + 1; i < LAYERS; i++) {
    if (medians[i] > 0 && medians[i] < maxMed * 0.55) { turretLayer = i; break; }
  }
  // Clamp to the upper half so the split never cuts through the hull.
  const turretY = minY + Math.max(turretLayer / LAYERS, 0.54) * height;
  const radius = Math.max(size.x, size.z) * 0.62;

  // Turret pivot must sit on the turret's own centre, not the hull centre
  // (rear-mounted turrets would swing around the front otherwise).
  let px = 0, pz = 0, pn = 0;
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      if (v.y > turretY && Math.hypot(v.x, v.z) < radius) { px += v.x; pz += v.z; pn++; }
    }
  }
  const pivot = new THREE.Vector3(pn ? px / pn : 0, turretY, pn ? pz / pn : 0);
  const hullGroup = new THREE.Group();
  hullGroup.name = "wt-hull";
  const turretGroup = new THREE.Group();
  turretGroup.name = "wt-turret";
  turretGroup.position.copy(pivot);
  for (const mesh of meshes) {
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);
    const pos = geo.attributes.position;
    const index = geo.index;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    const hullIdx = [];
    const turIdx = [];
    for (let t = 0; t < triCount; t++) {
      const ia = index ? index.getX(t * 3) : t * 3;
      const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      let cx = 0, cy = 0, cz = 0;
      for (const i of [ia, ib, ic]) {
        v.fromBufferAttribute(pos, i);
        cx += v.x; cy += v.y; cz += v.z;
      }
      cx /= 3; cy /= 3; cz /= 3;
      // Turret + gun live above the hull roof and inside the centre disc.
      const inTurret = cy > turretY && Math.hypot(cx, cz) < radius;
      (inTurret ? turIdx : hullIdx).push(ia, ib, ic);
    }
    const build = (indices, offset) => {
      const g = geo.clone();
      g.setIndex(indices);
      if (offset) g.translate(-offset.x, -offset.y, -offset.z);
      const m = new THREE.Mesh(g, mesh.material);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };
    if (hullIdx.length) hullGroup.add(build(hullIdx, null));
    if (turIdx.length) turretGroup.add(build(turIdx, pivot));
  }
  return { hullGroup, turretGroup };
}

function prepare(scene, def) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  const inner = new THREE.Group();
  inner.name = "wt-inner";
  scene.position.set(-center.x, -center.y, -center.z);
  inner.add(scene);

  // Put the nose/tail axis on Z.  Wingspans are often longer than the
  // fuselage, so pick the axis explicitly per model instead of using max().
  const axis = def.axis || "z";
  if (axis === "x") inner.rotation.y = Math.PI / 2;
  if (def.flip) inner.rotation.y += Math.PI;
  const longAxis = axis === "x" ? size.x : size.z;
  const scale = def.length / Math.max(0.01, longAxis);
  inner.scale.setScalar(scale);

  // Tanks stand on the ground plane; aircraft stay centred on their altitude.
  if (def.kind === "tank") {
    inner.position.y = (size.y * scale) / 2;
  }

  scene.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.map) m.map.anisotropy = 4;
      // Sketchfab exports often ship fully metallic PBR: without an env map
      // that renders almost black, so knock metalness down.
      if (typeof m.metalness === "number") m.metalness = Math.min(m.metalness, 0.25);
      if (typeof m.roughness === "number") m.roughness = Math.max(m.roughness, 0.55);
      if (m.emissive) {
        m.emissive.setHex(0x0a0b08);
        m.emissiveIntensity = 0.3;
      }
    }
  });

  const root = new THREE.Group();
  root.name = def.file.replace(".glb", "");
  let hullPart = inner;
  let turretPart = inner;
  if (def.kind === "tank") {
    try {
      const split = splitTankTurret(inner);
      if (split.turretGroup.children.length > 0) {
        hullPart = split.hullGroup;
        turretPart = split.turretGroup;
        root.add(hullPart, turretPart);
      } else {
        root.add(inner);
      }
    } catch (err) {
      console.warn("[IRON THUNDER] turret split failed:", err);
      root.add(inner);
    }
  } else {
    root.add(inner);
  }
  // The baked GLB has no separate turret, so aiming uses an invisible
  // hierarchy on the hull roof (Tank/Plane expect muzzle.parent to exist).
  if (def.kind === "tank" && turretPart !== inner) {
    const barrelPivot = new THREE.Group();
    barrelPivot.name = "wt-barrelPivot";
    const barrel = new THREE.Group();
    barrel.name = "wt-barrel";
    const muzzle = new THREE.Object3D();
    muzzle.name = "wt-muzzle";
    muzzle.position.set(0, 0, 3.6);
    barrel.add(muzzle);
    barrelPivot.add(barrel);
    turretPart.add(barrelPivot);
    root.userData.refs = { turret: turretPart, barrelPivot, barrel, muzzle, hull: hullPart };
  } else {
    const turret = new THREE.Group();
    turret.position.set(0, 2.2, 0);
    const barrelPivot = new THREE.Group();
    const barrel = new THREE.Group();
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, 3.6);
    barrel.add(muzzle);
    barrelPivot.add(barrel);
    turret.add(barrelPivot);
    root.add(turret);
    root.userData.refs = { turret, barrelPivot, barrel, muzzle, hull: inner };
  }
  root.userData.persistentAsset = true;
  root.userData.imported = true;
  return root;
}

export function preloadWTModel(id) {
  const def = DEFS[id];
  if (!isModelEnabled(id)) return Promise.reject(new Error("disabled"));
  if (!def) return Promise.reject(new Error("no wt model for " + id));
  if (templates[id]) return Promise.resolve(templates[id]);
  if (failed[id]) return Promise.reject(failed[id]);
  if (pending[id]) return pending[id];
  const url = assetUrl(`../../assets/wt/${def.file}`, import.meta.url, {
    cdn: !["su35.glb", "t34.glb", "tiger.glb"].includes(def.file)
  });
  pending[id] = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      url,
      gltf => {
        try {
          templates[id] = prepare(gltf.scene, def);
          resolve(templates[id]);
        } catch (err) {
          failed[id] = err;
          reject(err);
        }
      },
      undefined,
      err => {
        failed[id] = err;
        reject(err);
      }
    );
  });
  return pending[id];
}

export function hasWTModel(id) {
  return isModelEnabled(id) && !!templates[id];
}

export function buildWTModel(id) {
  const template = templates[id];
  if (!isModelEnabled(id) || !template) return null;
  // three r170's Object3D.copy JSON-clones userData.  Our template keeps live
  // sub-objects in userData.refs (turret / hull / muzzle ...), so cloning it
  // with refs attached serializes the whole scene graph and every texture
  // (canvas.toDataURL) — freezing the tab for tens of seconds per vehicle.
  // Detach the refs while cloning and re-attach them to the new clone below.
  const savedUserData = template.userData;
  const plainUserData = { ...savedUserData };
  delete plainUserData.refs;
  template.userData = plainUserData;
  let root;
  try { root = template.clone(true); } finally { template.userData = savedUserData; }
  let inner = null;
  root.traverse(o => { if (o.name === "wt-inner") inner = o; });
  root.userData = { ...plainUserData, persistentAsset: true, imported: true };
  const find = name => {
    let found = null;
    root.traverse(o => { if (o.name === name) found = o; });
    return found;
  };
  const turret = find("wt-turret") || find("wt-inner");
  const hull = find("wt-hull") || find("wt-inner");
  let barrelPivot = find("wt-barrelPivot");
  let barrel = find("wt-barrel");
  let muzzle = find("wt-muzzle");
  if (!barrelPivot || !barrel || !muzzle) {
    // Fall back to an invisible chain on the hull roof (planes / failed split).
    barrelPivot = new THREE.Group();
    barrel = new THREE.Group();
    muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0, 3.6);
    barrel.add(muzzle);
    barrelPivot.add(barrel);
    if (turret) turret.add(barrelPivot);
    else root.add(barrelPivot);
  }
  root.userData.refs = { turret, barrelPivot, barrel, muzzle, hull };
  root.traverse(o => {
    if (o.isMesh && o.material) {
      o.material = Array.isArray(o.material) ? o.material.map(m => m.clone()) : o.material.clone();
    }
  });
  return root;
}
