import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { assetUrl } from "../core/AssetUrl.js";
import { isModelEnabled } from "../core/ModelSettings.js";

/*
 * HQ-19 air defence system by Chenzoss (Sketchfab), CC BY 4.0.
 * https://sketchfab.com/3d-models/hq-19-air-defence-system-a1e765bed9814e7cafda462e9dfd8c68
 *
 * The source GLB is a single baked vehicle (no separate turret node) with a
 * +Z long axis after Sketchfab's Z-up conversion.  We scale it to 11 m and
 * centre it; the SAM carrier keeps its procedural turret pivot for aiming.
 */

const HQ19_URL = assetUrl("../../assets/HQ19.glb", import.meta.url);
const HQ19_LENGTH = 11.0;

let template = null;
let loadPromise = null;
let loadError = null;

function prepare(scene) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = HQ19_LENGTH / Math.max(size.z, 0.001);

  const inner = new THREE.Group();
  inner.name = "hq19-body";
  // Sit the wheels on y = 0 (the tank's ground plane), not the bbox centre.
  scene.position.set(-center.x, -box.min.y, -center.z);
  inner.add(scene);
  inner.scale.setScalar(scale);

  scene.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (!m) continue;
      if (m.map) m.map.anisotropy = 4;
      if (m.emissive) {
        m.emissive.setHex(0x0d0f0b);
        m.emissiveIntensity = 0.4;
      }
    }
  });

  const root = new THREE.Group();
  root.name = "hq19";
  root.add(inner);
  root.userData.refs = {
    turret: new THREE.Group(),
    barrelPivot: new THREE.Group(),
    barrel: new THREE.Group(),
    muzzle: new THREE.Object3D(),
    hull: inner
  };
  root.userData.persistentAsset = true;
  root.userData.imported = true;
  return root;
}

export function preloadHQ19() {
  if (template) return Promise.resolve(template);
  if (loadError) return Promise.reject(loadError);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      HQ19_URL,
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

export function hasHQ19Model() {
  return isModelEnabled("hq19") && !!template;
}

export function buildHQ19Model() {
  if (!isModelEnabled("hq19") || !template) return null;
  // See WTModels.buildWTModel: never let Object3D.copy JSON-serialize
  // userData.refs (live scene-graph objects) while cloning the template.
  const savedUserData = template.userData;
  const plainUserData = { ...savedUserData };
  delete plainUserData.refs;
  template.userData = plainUserData;
  let root;
  try { root = template.clone(true); } finally { template.userData = savedUserData; }
  root.userData = { ...plainUserData, persistentAsset: true };

  // Re-resolve the animation refs inside the clone (same pattern as the J-16).
  const refs = {
    turret: new THREE.Group(),
    barrelPivot: new THREE.Group(),
    barrel: new THREE.Group(),
    muzzle: new THREE.Object3D(),
    hull: null
  };
  root.traverse(o => {
    if (o.name === "hq19-body") refs.hull = o;
    if (o.isMesh && o.material) {
      o.material = Array.isArray(o.material)
        ? o.material.map(m => m.clone())
        : o.material.clone();
    }
  });

  // The baked mesh has no movable turret, so aiming happens on an invisible
  // pivot placed on the launcher roof: the missile leaves from the right spot
  // even though the hull mesh itself keeps its baked pose.
  refs.turret.position.set(0, 3.1, -0.8);
  root.add(refs.turret);
  refs.turret.add(refs.barrelPivot);
  refs.barrelPivot.add(refs.barrel);
  refs.barrel.add(refs.muzzle);
  refs.muzzle.position.set(0, 0.4, 2.2);

  root.userData.refs = refs;
  return root;
}
