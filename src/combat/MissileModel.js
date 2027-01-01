import * as THREE from "three";
import { GLTFLoader } from "../../vendor/addons/loaders/GLTFLoader.js";
import { assetUrl } from "../core/AssetUrl.js";

/*
 * Sky Flash missile by Lame3D models (Sketchfab), CC-BY-4.0.
 * https://sketchfab.com/3d-models/sky-flash-missle-4a5ca7ad65ad457bbfd95a8915d9c62f
 *
 * Used as the visual stand-in for the PL-15 / PL-16 / PL-17 loadout.  The
 * source is a stylised model: we keep its nose/tail orientation, non-uniformly
 * slim it to missile proportions, and use its diffuse texture directly.
 */

const MISSILE_URL = assetUrl("../../assets/missle.glb", import.meta.url);
const MISSILE_LENGTH = 3.6;

let template = null;
let loadPromise = null;
let loadError = null;

function prepare(gltf, texture) {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const center = box.getCenter(new THREE.Vector3());

  scene.position.set(-center.x, -center.y, -center.z);

  // The source mesh is authored ~38.6 deg yawed relative to its nose (+Z):
  // the principal long axis points toward -X.  Rotate it so the missile's long
  // axis (and X axis) line up exactly with the aircraft's X/Z axes.  Applies to
  // flying missiles, pylon stores and bay rounds alike.
  scene.updateMatrixWorld(true);
  {
    const v = new THREE.Vector3();
    let cx = 0, cz = 0, n = 0;
    scene.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const pa = o.geometry.attributes.position;
      for (let i = 0; i < pa.count; i += 2) {
        v.fromBufferAttribute(pa, i).applyMatrix4(o.matrixWorld);
        cx += v.x; cz += v.z; n++;
      }
    });
    cx /= Math.max(1, n); cz /= Math.max(1, n);
    let sxx = 0, sxz = 0, szz = 0;
    scene.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const pa = o.geometry.attributes.position;
      for (let i = 0; i < pa.count; i += 2) {
        v.fromBufferAttribute(pa, i).applyMatrix4(o.matrixWorld);
        const dx = v.x - cx, dz = v.z - cz;
        sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
      }
    });
    const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    let ax = Math.cos(theta), az = Math.sin(theta);
    if (az < 0) { ax = -ax; az = -az; }
    const yaw = Math.atan2(ax, az);
    scene.rotation.y -= yaw;
    scene.updateMatrixWorld(true);
    const c2 = new THREE.Box3().setFromObject(scene).getCenter(new THREE.Vector3());
    scene.position.sub(c2);
    scene.updateMatrixWorld(true);
  }
  const alignedBox = new THREE.Box3().setFromObject(scene);

  scene.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = false;
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (!m) continue;
      if (texture) {
        m.map = texture;
        m.color.setHex(0xffffff);
      } else {
        m.color.setHex(0xbfc3b4);
      }
      m.roughness = 0.52;
      m.metalness = 0.22;
      m.needsUpdate = true;
    }
  });

  const inner = new THREE.Group();
  inner.add(scene);
  // Source nose already points along +Z, which is the game's missile forward.
  // Keep the rotation untouched so the seeker points the right way.
  const lengthScale = MISSILE_LENGTH / Math.max(0.001, alignedBox.getSize(new THREE.Vector3()).z);
  inner.scale.set(2.0, 2.0, lengthScale);

  const root = new THREE.Group();
  root.name = "missile-glb";
  root.add(inner);
  return root;
}

export function preloadMissile() {
  if (template) return Promise.resolve(template);
  if (loadError) return Promise.reject(loadError);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      MISSILE_URL,
      async gltf => {
        try {
          let texture = null;
          try {
            // The source uses the legacy specular-glossiness extension for its
            // diffuse texture, which r170's loader does not map automatically.
            texture = await gltf.parser.getDependency("texture", 0);
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.anisotropy = 4;
          } catch (err) {
            console.warn("[IRON THUNDER] missile diffuse texture unavailable:", err);
          }
          template = prepare(gltf, texture);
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

export function hasMissileModel() {
  return !!template;
}

export function buildMissileModel() {
  if (!template) return null;
  const root = template.clone(true);
  root.userData = { persistentAsset: true };
  return root;
}
