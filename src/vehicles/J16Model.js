import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { isModelEnabled } from "../core/ModelSettings.js";
import { createAfterburner } from "./JetFlame.js";

/*
 * Shenyang J-16 "Hidden Dragon" by andertan (Sketchfab), CC-BY-4.0.
 * https://sketchfab.com/3d-models/shenyang-j16-hidden-dragon-2b950f910677457fbb52b6096f81e70b
 *
 * The source GLB is authored with +X as the nose direction and a roughly
 * 30-unit length.  We normalise it to the 21.9 m length used by the vehicle
 * data, rotate +X to the game's +Z forward axis, and centre it on the origin.
 */

const J16_URL = new URL("../../assets/J-16.glb", import.meta.url).href;
const J16_LENGTH = 21.9;

// Measured from the loaded mesh: the two nozzle lips sit at z = -8.9 with the
// engine centreline at y = -0.62, spaced ±1.12 m from the fuselage centre.
const NOZZLES = [
  { x: -1.12, y: -0.62, z: -8.9 },
  { x: 1.12, y: -0.62, z: -8.9 }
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

  // Twin afterburners, positioned on the measured nozzle lips (game-space
  // metres; the inner body is already scaled).  Plane.update drives them
  // through refs.afterburners.
  for (const nozzle of NOZZLES) {
    const ab = createAfterburner(nozzle);
    ab.group.traverse(o => {
      o.castShadow = false;
      o.receiveShadow = false;
    });
    root.add(ab.group);
  }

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
