import * as THREE from "three";
import { buildMissileModel } from "../combat/MissileModel.js";

/*
 * External stores: the same physical missile mesh that is fired is mounted
 * under the wing on a pylon + launch rail.  The hardpoint mount position in
 * vehicle data is the missile centreline; the pylon fills the gap up to the
 * wing underside (wing underside = mount.y + 0.43 for the measured J-16/J-20
 * wings).
 */

const railMat = new THREE.MeshStandardMaterial({
  color: 0x4a5152, roughness: 0.55, metalness: 0.48
});
const braceMat = new THREE.MeshStandardMaterial({
  color: 0x2f3536, roughness: 0.62, metalness: 0.4
});

/** Visual length difference between the missile types (shared by stores and flying missiles). */
export function missileModelScale(id) {
  switch (id) {
    case "pl10": return 0.72;
    case "pl16": return 1.08;
    case "pl17": return 1.22;
    case "r73": return 0.82;
    default: return 1.0;
  }
}

/** A physical missile model (GLB when loaded, otherwise a procedural stand-in). */
export function buildStoreMissile(type) {
  const root = new THREE.Group();
  root.name = `store-missile-${type}`;
  const glb = buildMissileModel();
  if (glb) {
    root.add(glb);
  } else {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xc7c9ba, roughness: 0.45, metalness: 0.35 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x353932, roughness: 0.7 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 8), bodyMat);
    body.rotation.x = Math.PI / 2;
    root.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.4, 8), darkMat);
    nose.rotation.x = Math.PI / 2;
    nose.position.z = 1.4;
    root.add(nose);
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.025, 0.3), darkMat);
      fin.position.z = -0.95;
      fin.rotation.z = i * Math.PI / 4;
      root.add(fin);
    }
  }
  root.scale.setScalar(missileModelScale(type));
  return root;
}

/**
 * Build a pylon + launch rail(s) + attached missile(s), in aircraft-local
 * space.  `count` 2 produces a twin rack (two missiles side by side), as used
 * by the J-20's six under-wing stations.
 * Returns { group, missiles: [THREE.Group, ...] } with one entry per round.
 */
export function buildHardpointStore(type, count = 1) {
  const group = new THREE.Group();
  group.name = `hardpoint-${type}`;
  const offsets = [];
  for (let i = 0; i < count; i++) offsets.push((i - (count - 1) / 2) * 0.9);
  const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.21, 0.9), railMat);
  pylon.position.set(0, 0.325, 0.05);
  pylon.castShadow = true;
  group.add(pylon);
  if (count > 1) {
    // Cross-beam tying the two launcher rails to the common pylon.
    const beam = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.07, 0.72), railMat);
    beam.position.set(0, 0.235, 0.05);
    beam.castShadow = true;
    group.add(beam);
  }
  const missiles = [];
  for (const off of offsets) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 1.25), railMat);
    rail.position.set(off, 0.19, 0);
    rail.castShadow = true;
    group.add(rail);
    for (const z of [-0.42, 0.42]) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.035, 0.06), braceMat);
      brace.position.set(off, 0.155, z);
      group.add(brace);
    }
    const missile = buildStoreMissile(type);
    missile.position.x = off;
    group.add(missile);
    missiles.push(missile);
  }
  return { group, missiles };
}

/** True when the current model is the detailed GLB model without legacy static missiles. */
export function canAttachStores(plane) {
  const def = plane.def;
  if (!def.hardpoints) return false;
  if (!plane.refs) return false;
  // Procedural J-16/J-20 fallback already builds static missile meshes in
  // Models.js; leave those alone and only attach to GLB models.
  if (plane.refs.missiles && plane.refs.missiles.length > 0) return false;
  return !!plane.refs.glb;
}
