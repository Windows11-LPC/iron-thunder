import * as THREE from "three";
import { mulberry32 } from "../core/Utils.js";

/* Naval theatre: open ocean plus a stationary carrier the player can launch
 * from (and land back on). Deck-local +Z is the bow / take-off direction. */

export const CARRIER = {
  x: 0, z: -80,
  deckY: 16,
  halfWidth: 38,
  halfLength: 163,
  runway: { x: -6, z: -220, heading: 0, length: 280 }
};

function oceanTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const rng = mulberry32(4407);
  const grd = g.createLinearGradient(0, 0, 256, 256);
  grd.addColorStop(0, "#0b4660");
  grd.addColorStop(0.5, "#0e5672");
  grd.addColorStop(1, "#093b55");
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) {
    const y = rng() * 256, x = rng() * 256, len = 12 + rng() * 48;
    g.strokeStyle = `rgba(${110 + rng() * 55},${170 + rng() * 55},${190 + rng() * 50},${0.035 + rng() * 0.08})`;
    g.lineWidth = 0.7 + rng() * 1.6;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + len * 0.5, y - 2 - rng() * 3, x + len, y);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(420, 420);
  tex.anisotropy = 4;
  return tex;
}

export function addOcean(scene) {
  const map = oceanTexture();
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(20000, 20000),
    new THREE.MeshStandardMaterial({
      map, color: 0xffffff, roughness: 0.32, metalness: 0.28, envMapIntensity: 0.95
    })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0;
  mesh.receiveShadow = true;
  scene.add(mesh);
  return { mesh, map };
}

function addBox(parent, mat, w, h, d, x, y, z, shadow = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export function addCarrier(scene) {
  const root = new THREE.Group();
  root.name = "aircraft-carrier";
  root.position.set(CARRIER.x, 0, CARRIER.z);
  scene.add(root);

  const hull = new THREE.MeshStandardMaterial({ color: 0x465158, roughness: 0.7, metalness: 0.38 });
  const hullDark = new THREE.MeshStandardMaterial({ color: 0x283239, roughness: 0.8, metalness: 0.3 });
  const boot = new THREE.MeshStandardMaterial({ color: 0x562f2d, roughness: 0.8, metalness: 0.16 });
  const deck = new THREE.MeshStandardMaterial({ color: 0x354045, roughness: 0.9, metalness: 0.14 });
  const white = new THREE.MeshStandardMaterial({ color: 0xdde0d4, roughness: 0.85 });
  const yellow = new THREE.MeshStandardMaterial({ color: 0xd0a83b, roughness: 0.8 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x79858b, roughness: 0.48, metalness: 0.6 });

  // Main hull, red boot topping and a tapered bow.
  addBox(root, hull, 48, 12.5, 270, 0, 7.2, -8);
  addBox(root, boot, 49, 2.2, 272, 0, 1.1, -8);
  const bowWidths = [46, 40, 33, 25, 16, 7];
  for (let i = 0; i < bowWidths.length; i++) {
    const w = bowWidths[i];
    addBox(root, hull, w, 11.5, 13, 0, 6.9, 134 + i * 11);
    addBox(root, boot, w + 0.6, 2.1, 13, 0, 1.05, 134 + i * 11);
  }
  // The broad flight deck overhangs the hull on both sides.
  addBox(root, deck, 76, 1.8, 326, 0, 15.1, 0);
  addBox(root, hullDark, 78, 0.9, 2.2, 0, 14.7, -163);
  addBox(root, hullDark, 78, 0.7, 2.0, 0, 15.4, 163);

  // White runway edge lines and the dashed centreline.
  for (const x of [-6 - 12.4, -6 + 12.4]) addBox(root, white, 0.55, 0.035, 278, x, 16.03, 0, false);
  for (let z = -137; z <= 136; z += 12) addBox(root, white, 0.46, 0.04, 6.2, -6, 16.04, z, false);
  // Two launch tracks on the forward half of the deck.
  for (const x of [-10.5, -1.5]) addBox(root, hullDark, 0.42, 0.04, 128, x, 16.05, -73, false);
  addBox(root, yellow, 30, 0.04, 0.55, -6, 16.05, -137, false);
  for (let i = -7; i <= 7; i++) addBox(root, yellow, 1.5, 0.045, 3.8, -6 + i * 2.35, 16.055, 142, false).rotation.y = 0.55;

  // Starboard island: hangar block, bridge, mast and radar panels.
  const ix = 25, iz = -70;
  addBox(root, hull, 12, 13, 36, ix, 22.5, iz);
  addBox(root, hullDark, 14, 2.0, 38, ix, 29.8, iz);
  addBox(root, hull, 10, 5.2, 21, ix - 0.3, 33.1, iz - 2);
  addBox(root, hullDark, 11.4, 0.8, 23, ix - 0.3, 36.0, iz - 2);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.75, 15, 8), metal);
  mast.position.set(ix, 43.2, iz - 6);
  mast.castShadow = true;
  root.add(mast);
  addBox(root, metal, 7.5, 0.6, 0.8, ix, 48, iz - 6);
  addBox(root, hullDark, 5.5, 2.4, 0.32, ix, 44.5, iz - 7);
  // Port-side elevator outlines.
  for (const z of [-76, 35]) {
    addBox(root, hullDark, 15, 0.045, 19, -33, 16.045, z, false);
    addBox(root, deck, 13.2, 0.05, 17.2, -33, 16.055, z, false);
  }

  // Foamy wake trailing from the stern.
  const wake = new THREE.Mesh(
    new THREE.PlaneGeometry(34, 420, 1, 8),
    new THREE.MeshBasicMaterial({ color: 0xd9eff2, transparent: true, opacity: 0.15, depthWrite: false })
  );
  wake.rotation.x = -Math.PI / 2;
  wake.position.set(0, 0.055, -356);
  root.add(wake);

  return { ...CARRIER, root };
}
