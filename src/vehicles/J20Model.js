import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { isModelEnabled } from "../core/ModelSettings.js";
import { installAfterburners } from "./JetFlame.js";
import { installJ20Controls } from "./J20Controls.js";
import { buildStoreMissile } from "./Stores.js";
import { hasMissileModel, preloadMissile } from "../combat/MissileModel.js";
import { assetUrl } from "../core/AssetUrl.js";

/*
 * Chengdu J-20 by 42manako (Sketchfab), CC BY-NC 4.0.
 * https://sketchfab.com/3d-models/chengdu-j-20-224b80788fd84ca2aff5cd0ec824f784
 *
 * The source GLB is authored with +Z as the nose and a 4.25-unit length, so it
 * only needs uniform scaling and centring — no axis rotation.
 */

const J20_URL = assetUrl("../../assets/J20.glb", import.meta.url);
const J20_LENGTH = 20.3;

// Measured from the mesh: nozzle lips at z = -2.12 (≈ -10.1 m after scaling),
// engine centreline y ≈ -0.48, spaced ±0.95 m.
// Nozzle lips measured from the aft-facing disc clusters of the hull mesh:
// both exhaust rings are centred at x = ±0.63, y = -0.46, lip plane z = -8.72
// (ring radius ≈ 0.27 m).  The earlier ±0.95 / z -10.05 pair and the ±1.665
// pair were both outside the real rings.
const NOZZLES = [
  { x: -0.63, y: -0.46, z: -8.72, radius: 0.27 },
  { x: 0.63, y: -0.46, z: -8.72, radius: 0.27 }
];

let template = null;
let loadPromise = null;
let loadError = null;

function prepare(scene) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = J20_LENGTH / Math.max(size.z, 0.001);

  const inner = new THREE.Group();
  inner.name = "j20-body";
  scene.position.set(-center.x, -center.y, -center.z);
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
      if (m.transparent) continue;
      if (m.emissive) {
        m.emissive.setHex(0x121511);
        m.emissiveIntensity = 0.5;
      }
    }
  });

  const root = new THREE.Group();
  root.name = "j20";
  root.add(inner);

  // Shared afterburner rig (blue plumes) on the measured J-20 nozzle lips.
  installAfterburners(root, NOZZLES, { blue: true });

  // Split the welded Sketchfab hull into the animated control surfaces and
  // bi-fold weapons-bay doors.  This must run before the template is cloned:
  // without it the model still renders, but every door/control stays part of
  // the static hull and no bay can ever open.
  try { installJ20Controls(root); } catch (err) {
    console.warn("[IRON THUNDER] J-20 control surfaces unavailable:", err);
  }

  return root;
}

export function preloadJ20() {
  if (template) return Promise.resolve(template);
  if (loadError) return Promise.reject(loadError);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      J20_URL,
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

export function hasJ20Model() {
  return isModelEnabled("j20") && !!template;
}

/**
 * Put the real missile GLB models in the recessed bays (the missile template
 * may still be loading when the J-20 template is first built, so this is run
 * at spawn time and retried once preloadMissile resolves).
 */
function makeAlignedMissile(type, targetLen) {
  const m = buildStoreMissile(type);
  m.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(m);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const holder = new THREE.Group();
  holder.add(m);
  m.position.sub(center);
  // The shipped missile GLB is already nose-+Z (fins at the low-z end), so
  // keep yaw at exactly 0 deg and only normalise the length.
  holder.rotation.set(0, 0, 0);
  holder.scale.setScalar(targetLen / Math.max(size.x, size.y, size.z));
  return holder;
}

function fillBayMissiles(root) {
  if (!hasMissileModel()) return false;
  const bay = root.getObjectByName("j20-bay-missiles");
  if (bay && !bay.children.length) {
    for (const x of [-0.66, -0.22, 0.22, 0.66]) {
      const m = makeAlignedMissile("pl15", 3.5);
      m.position.set(x, -1.31, -0.78);
      bay.add(m);
    }
  }
  const side = root.getObjectByName("j20-sidebay-missiles");
  if (side && !side.children.length) {
    for (const sx of [-1, 1]) {
      const m = makeAlignedMissile("pl10", 2.6);
      m.position.set(sx * 1.30, -0.98, 1.05);
      m.userData.sideBayX = sx * 1.30;
      side.add(m);
    }
  }
  return true;
}

export function buildJ20GLBModel() {
  if (!isModelEnabled("j20")) return null;
  if (!template) return null;
  const root = template.clone(true);
  root.userData = { persistentAsset: true };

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

  const controls = {};
  for (const key of ["canardL", "canardR", "finL", "finR", "flaperonL", "flaperonR",
    "bayLout", "bayLin", "bayRin", "bayRout", "sideL", "sideR"]) {
    const o = root.getObjectByName(`j20-cs-${key}`);
    if (o) controls[key] = o;
  }
  // Main bay: two bi-fold leaves per side (outer hinge + inner fold leaf).
  const bayDoors = (controls.bayLout || controls.bayRout)
    ? {
        leftOuter: controls.bayLout || null,
        leftInner: controls.bayLin || null,
        rightOuter: controls.bayRout || null,
        rightInner: controls.bayRin || null
      }
    : null;
  const sideBayDoors = (controls.sideL || controls.sideR)
    ? { left: controls.sideL || null, right: controls.sideR || null }
    : null;

  // Real missile GLB models inside the bays.
  if (!fillBayMissiles(root)) {
    preloadMissile().then(() => fillBayMissiles(root)).catch(() => {});
  }

  root.userData.refs = {
    propGroup: null,
    blur: null,
    bombs: [],
    missiles: [],
    glb: true,
    controls,
    bayDoors,
    sideBayDoors,
    afterburners
  };
  return root;
}
