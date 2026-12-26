import * as THREE from "three";

/*
 * Split an aircraft model into severable airframe parts at runtime.
 *
 * Called lazily the first time the aircraft takes damage.  Every airframe mesh
 * is split by triangle centroid (in aircraft-local metres) into:
 *   fuselage | wingLeft (x < -wingStart) | wingRight (x > wingStart) | tail (z < tailZ)
 * The resulting part groups keep the original vertex attributes and materials;
 * afterburners / hardpoint stores / propellers are left untouched.
 *
 * Returns { fuselage, wingLeft, wingRight, tail } (each a THREE.Group or null).
 */
export function splitAircraftParts(plane) {
  if (plane.airframeParts) return plane.airframeParts;
  const model = plane.model;
  const def = plane.def;
  const p = def.plane || {};
  if (!model) return null;

  plane.object.updateMatrixWorld(true);
  model.updateMatrixWorld(true);
  const invObj = new THREE.Matrix4().copy(plane.object.matrixWorld).invert();

  const wingStart = (p.wingspan || 12) * 0.155;
  const tailZ = -(p.length || 18) * 0.28;
  const parts = {
    fuselage: new THREE.Group(),
    wingLeft: new THREE.Group(),
    wingRight: new THREE.Group(),
    tail: new THREE.Group()
  };
  parts.fuselage.name = "airframe-fuselage";
  parts.wingLeft.name = "airframe-wingLeft";
  parts.wingRight.name = "airframe-wingRight";
  parts.tail.name = "airframe-tail";

  const refs = plane.refs || {};
  const skipRoots = new Set();
  if (refs.propGroup) skipRoots.add(refs.propGroup);
  if (refs.blur) skipRoots.add(refs.blur);
  if (refs.afterburners) for (const ab of refs.afterburners) {
    if (ab?.group) skipRoots.add(ab.group);
    else if (ab?.isMesh) skipRoots.add(ab);
  }
  for (const s of plane.stations || []) {
    if (s.view?.group) skipRoots.add(s.view.group);
  }

  const skipped = new Set();
  for (const root of skipRoots) {
    root.traverse(o => skipped.add(o));
  }

  const meshes = [];
  model.traverse(o => {
    if (!o.isMesh || skipped.has(o)) return;
    // Skip hardpoint pylon groups and their store missiles (we hide them on sever).
    let a = o;
    while (a && a !== model) {
      if (a.userData?.afterburner) return;
      const n = a.name || "";
      if (n.startsWith("hardpoint-") || n.startsWith("store-missile")) return;
      a = a.parent;
    }
    meshes.push(o);
  });

  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
  const tmpM = new THREE.Matrix4();

  for (const mesh of meshes) {
    const geom = mesh.geometry;
    if (!geom || !geom.attributes?.position) continue;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const pos = geom.attributes.position;
    const index = geom.index;
    const triCount = (index ? index.count : pos.count) / 3 | 0;
    if (!triCount || triCount > 400000) continue;

    tmpM.multiplyMatrices(invObj, mesh.matrixWorld);
    const lists = { fuselage: [], wingLeft: [], wingRight: [], tail: [] };

    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      va.fromBufferAttribute(pos, i0).applyMatrix4(tmpM);
      vb.fromBufferAttribute(pos, i1).applyMatrix4(tmpM);
      vc.fromBufferAttribute(pos, i2).applyMatrix4(tmpM);
      const cx = (va.x + vb.x + vc.x) / 3;
      const cz = (va.z + vb.z + vc.z) / 3;
      let key;
      if (cz < tailZ) key = "tail";
      else if (cx > wingStart) key = "wingRight";
      else if (cx < -wingStart) key = "wingLeft";
      else key = "fuselage";
      lists[key].push(i0, i1, i2);
    }

    for (const key of Object.keys(lists)) {
      const idx = lists[key];
      if (!idx.length) continue;
      const g = geom.clone();
      g.clearGroups();
      // Positions/normals/uvs stay intact; only the index subset changes.
      g.setIndex(idx.length > 65535 ? new THREE.BufferAttribute(new Uint32Array(idx), 1) : new THREE.BufferAttribute(new Uint32Array(idx), 1));
      const m = new THREE.Mesh(g, mat);
      m.castShadow = mesh.castShadow;
      m.receiveShadow = mesh.receiveShadow;
      m.frustumCulled = mesh.frustumCulled;
      m.matrixAutoUpdate = false;
      m.matrix.copy(tmpM);
      m.matrixWorldNeedsUpdate = true;
      parts[key].add(m);
    }
  }

  // Remove the original airframe meshes (their geometry/material stays alive
  // via the new part meshes; we only drop the old mesh nodes).
  for (const mesh of meshes) {
    if (mesh.parent) mesh.parent.remove(mesh);
  }
  for (const key of Object.keys(parts)) {
    if (!parts[key].children.length) { parts[key] = null; continue; }
    model.add(parts[key]);
  }
  plane.airframeParts = parts;
  plane._airframePartsReady = true;
  return parts;
}
