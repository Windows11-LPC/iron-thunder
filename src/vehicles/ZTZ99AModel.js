import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "../../vendor/addons/utils/BufferGeometryUtils.js";

/*
 * ZTZ-99A (ZTZ-99AG) by the Sketchfab author credited in
 * assets/ztz99a/license.txt — Sketchfab "Free Standard" licence: local /
 * prototype use only, the model file must not be redistributed on its own.
 *
 * The source scene is a flat pile of 432 mesh nodes with no turret assembly:
 *   hull   ~277 parts  (three coincident hull shells + skirts, tracks, ERA)
 *   turret ~135 parts  (shell, wedge armour, sights, RWS, smoke launchers)
 *   barrel   3 parts   (gun tube + muzzle cap)
 * We regroup them by their world-space bounds, bake the node transforms into
 * the vertices and merge everything by material so a tank costs ~2 dozen
 * draw calls instead of 432.
 *
 * Source quirks handled here:
 *  - accessor min/max are wrong, so GLTFLoader's cached bounding boxes lie;
 *    every geometry is re-measured from its actual vertices.
 *  - several nodes are mirrored (negative determinant).  Baking such a node
 *    flips triangle winding, which shades inside-out, so the index order is
 *    restored.
 *  - the hull is stacked three times (LOD-like duplicates); only the densest
 *    copy of an identical bounding box is kept.
 */

const MODEL_URL = new URL("../../assets/ztz99a/scene.gltf", import.meta.url).href;

// Measured from the source model (metres, +Z = forward, +Y = up).
const TURRET_PIVOT = new THREE.Vector3(0, 1.49, 0);
const BARREL_PIVOT = new THREE.Vector3(0, 1.76, 1.30);
const MUZZLE_Z = 6.21;
const MODEL_SCALE = 1.0;

let template = null;
let loadPromise = null;
let loadError = null;

function attributeKey(geometry) {
  return Object.keys(geometry.attributes).sort().join(",") + (geometry.index ? "|i" : "|n");
}

function triangleCount(geometry) {
  return geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
}

function classify(min, max) {
  const sx = max.x - min.x;
  const sz = max.z - min.z;
  const cx = (min.x + max.x) / 2;
  const cy = (min.y + max.y) / 2;

  // Gun tube: thin and running far forward, plus the muzzle cap at its tip.
  if (Math.abs(cx) < 0.4 && min.z > 1.0 && sz > 2.0 && sx < 0.6) return "barrel";
  if (min.z > 5.4 && Math.abs(min.x) < 0.3 && Math.abs(max.x) < 0.3) return "barrel";

  // Turret envelope: everything above the hull roof, inside the ring footprint
  // and short of the rear hull stowage rails.
  if (cy > 1.35 && min.x > -1.9 && max.x < 1.9 && sx < 2.5 &&
      min.z > -2.75 && max.z < 2.9 && max.y > 1.95) {
    return "turret";
  }
  return "hull";
}

function bake(part, offset) {
  const mesh = part.mesh;
  const geometry = mesh.geometry.clone();
  const det = mesh.matrixWorld.determinant();
  geometry.applyMatrix4(mesh.matrixWorld);

  if (det < 0) {
    if (!geometry.index) {
      const n = geometry.attributes.position.count;
      const indices = new Uint32Array(n);
      for (let i = 0; i < n; i++) indices[i] = i;
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    }
    const idx = geometry.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
    geometry.index.needsUpdate = true;
  }

  geometry.translate(-offset.x, -offset.y, -offset.z);
  geometry.computeBoundingSphere();
  return geometry;
}

function mergeByMaterial(parts, offset) {
  const buckets = new Map();
  for (const part of parts) {
    const geometry = bake(part, offset);
    const material = part.mesh.material;
    const key = `${material.uuid}|${attributeKey(geometry)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material, geometries: [] };
      buckets.set(key, bucket);
    }
    bucket.geometries.push(geometry);
  }

  const out = [];
  for (const { material, geometries } of buckets.values()) {
    const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
    if (!merged) {
      // Attribute mismatch: fall back to one mesh per geometry.
      for (const geometry of geometries) out.push(new THREE.Mesh(geometry, material));
      continue;
    }
    if (geometries.length > 1) geometries.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    out.push(mesh);
  }
  return out;
}

function prepare(scene) {
  scene.updateMatrixWorld(true);

  const parts = [];
  scene.traverse(o => {
    if (!o.isMesh) return;
    // GLTFLoader caches the (incorrect) accessor bounds; re-measure.
    o.geometry.computeBoundingBox();
    const box = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
    parts.push({ mesh: o, box, cls: classify(box.min, box.max) });
  });

  if (!parts.length) throw new Error("ZTZ-99A model contains no meshes");

  // Drop coincident duplicates of the hull shell.
  const seen = new Map();
  const kept = [];
  for (const part of parts) {
    const key = [part.box.min.x, part.box.min.y, part.box.min.z, part.box.max.x, part.box.max.y, part.box.max.z]
      .map(v => v.toFixed(2)).join("|");
    const tris = triangleCount(part.mesh.geometry);
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, { part, tris });
      kept.push(part);
    } else if (tris > prev.tris) {
      const i = kept.indexOf(prev.part);
      if (i >= 0) kept[i] = part;
      seen.set(key, { part, tris });
    }
  }

  const groups = { hull: [], turret: [], barrel: [] };
  for (const part of kept) groups[part.cls].push(part);

  const root = new THREE.Group();
  root.name = "ztz99a";

  const hullGroup = new THREE.Group();
  hullGroup.name = "ztz99a-hull";
  root.add(hullGroup);
  for (const mesh of mergeByMaterial(groups.hull, new THREE.Vector3())) hullGroup.add(mesh);

  const turret = new THREE.Group();
  turret.name = "ztz99a-turret";
  turret.position.copy(TURRET_PIVOT);
  root.add(turret);
  for (const mesh of mergeByMaterial(groups.turret, TURRET_PIVOT)) turret.add(mesh);

  const barrelPivot = new THREE.Group();
  barrelPivot.name = "ztz99a-barrel-pivot";
  barrelPivot.position.copy(BARREL_PIVOT).sub(TURRET_PIVOT);
  turret.add(barrelPivot);

  const barrel = new THREE.Group();
  barrel.name = "ztz99a-barrel";
  barrelPivot.add(barrel);
  for (const mesh of mergeByMaterial(groups.barrel, BARREL_PIVOT)) barrel.add(mesh);

  const muzzle = new THREE.Object3D();
  muzzle.name = "ztz99a-muzzle";
  muzzle.position.set(0, 0, MUZZLE_Z - BARREL_PIVOT.z);
  barrel.add(muzzle);

  root.scale.setScalar(MODEL_SCALE);
  root.userData.refs = { turret, barrelPivot, barrel, muzzle, hull: hullGroup };
  root.userData.persistentAsset = true;
  root.userData.imported = true;
  // The gun tube is modelled at true scale, so it only needs a short recoil
  // stroke instead of the long slide used by the procedural tank.
  root.userData.recoilTravel = 0.45;

  // Traverse once more for shadow flags on anything that slipped through and
  // give the paint a slight lift so it reads under the battle lighting.
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (!m) continue;
      m.shadowSide = THREE.DoubleSide;
      if (m.map) m.map.anisotropy = 4;
      if (m.emissive && m.emissiveIntensity !== undefined) {
        m.emissive.setHex(0x0d0f0b);
        m.emissiveIntensity = 0.45;
      }
    }
  });

  return root;
}

export function preloadZTZ99A() {
  if (template) return Promise.resolve(template);
  if (loadError) return Promise.reject(loadError);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      MODEL_URL,
      gltf => {
        try {
          template = prepare(gltf.scene);
          resolve(template);
        } catch (err) {
          loadError = err;
          reject(err);
        }
      },
      undefined,
      err => {
        loadError = err;
        reject(err);
      }
    );
  });
  return loadPromise;
}

export function hasZTZ99AModel() {
  return !!template;
}

export function buildZTZ99AModel() {
  if (!template) return null;
  // Detach live refs from the template userData before cloning: three's
  // Object3D.copy would otherwise JSON-stringify the whole model graph.
  const savedUserData = template.userData;
  const plainUserData = { ...savedUserData };
  delete plainUserData.refs;
  template.userData = plainUserData;
  let root;
  try { root = template.clone(true); } finally { template.userData = savedUserData; }
  root.userData = { ...plainUserData, persistentAsset: true };

  // Re-resolve the animation refs inside the clone and give this tank its own
  // material instances so destroying one vehicle cannot darken the others.
  const refs = {};
  root.traverse(o => {
    if (o.name === "ztz99a-turret") refs.turret = o;
    else if (o.name === "ztz99a-barrel-pivot") refs.barrelPivot = o;
    else if (o.name === "ztz99a-barrel") refs.barrel = o;
    else if (o.name === "ztz99a-muzzle") refs.muzzle = o;
    else if (o.name === "ztz99a-hull") refs.hull = o;
    if (o.isMesh && o.material) {
      o.material = Array.isArray(o.material)
        ? o.material.map(m => m.clone())
        : o.material.clone();
      o.material.side = THREE.DoubleSide;
    }
  });
  root.userData.refs = refs;
  return root;
}
