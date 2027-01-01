import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { isModelEnabled } from "../core/ModelSettings.js";
import { installAfterburners } from "./JetFlame.js";
import { assetUrl } from "../core/AssetUrl.js";

/*
 * Shenyang J-16 "Hidden Dragon" by andertan (Sketchfab), CC-BY-4.0.
 * https://sketchfab.com/3d-models/shenyang-j16-hidden-dragon-2b950f910677457fbb52b6096f81e70b
 *
 * The source GLB is authored with +X as the nose direction and a roughly
 * 30-unit length.  We normalise it to the 21.9 m length used by the vehicle
 * data, rotate +X to the game's +Z forward axis, and centre it on the origin.
 */

const J16_URL = assetUrl("../../assets/J-16.glb", import.meta.url);
const J16_LENGTH = 21.9;

// Nozzle centres measured from the two engine-pod mesh islands of J-16.glb
// (game-space metres): left pod x -1.82..-0.50 / centre -1.16, right pod
// 0.51..1.73 / centre 1.12.  Lip-ring vertices (z -8.90..-8.96) span
// x 1.1 m / y 1.28 m -> centre y -1.46, lip z -8.94, radius ~0.55 m.
// (The pod bbox centre -1.70 was pulled down by ventral geometry.)
const NOZZLES = [
  { x: -1.20, y: -1.36, z: -8.94, radius: 0.45 },
  { x: 1.11, y: -1.36, z: -8.94, radius: 0.45 }
];

let template = null;
let loadPromise = null;
let loadError = null;

function prepare(scene) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = J16_LENGTH / Math.max(size.x, 0.001);

  const inner = new THREE.Group();
  inner.name = "j16-body";
  scene.position.set(-center.x, -center.y, -center.z);
  inner.add(scene);
  inner.scale.setScalar(scale);
  inner.rotation.y = -Math.PI / 2;

  scene.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (!m) continue;
      if (m.map) m.map.anisotropy = 4;
      if (m.transparent) continue;
      // Sketchfab's paint reads a little dark under the battle sun; lift the
      // shadow side without turning the baked panel detail into flat colour.
      if (m.emissive) {
        m.emissive.setHex(0x151712);
        m.emissiveIntensity = 0.55;
      }
    }
  });

  const root = new THREE.Group();
  root.name = "j16";
  root.add(inner);

  // Shared afterburner rig (blue WS-10 plumes) on the real nozzle lips.
  installAfterburners(root, NOZZLES, { blue: true });

  return root;
}

export function preloadJ16() {
  if (template) return Promise.resolve(template);
  if (loadError) return Promise.reject(loadError);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      J16_URL,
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

export function hasJ16Model() {
  return isModelEnabled("j16") && !!template;
}

export function buildJ16GLBModel() {
  if (!isModelEnabled("j16") || !template) return null;
  const root = template.clone(true);
  root.userData = { persistentAsset: true };

  // Each clone gets its own plume materials/uniforms so one aircraft cannot
  // drive another aircraft's afterburner.
  const afterburners = [];
  root.traverse(o => {
    if (!o.userData?.afterburner) return;
    const shell = o.getObjectByName("j16-ab-shell");
    const core = o.getObjectByName("j16-ab-core");
    const glow = o.getObjectByName("j16-ab-glow");
    const rings = o.getObjectByName("j16-ab-rings");
    for (const mesh of [shell, core, glow]) if (mesh) mesh.material = mesh.material.clone();
    if (rings) {
      for (const ring of rings.children) ring.material = ring.material.clone();
    }
    afterburners.push({
      group: o,
      shell,
      core,
      glow,
      rings,
      uniforms: shell.material.uniforms
    });
  });

  root.userData.refs = {
    propGroup: null,
    blur: null,
    bombs: [],
    missiles: [],
    glb: true,
    afterburners
  };
  return root;
}
