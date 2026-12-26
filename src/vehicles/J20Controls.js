import * as THREE from "three";

/*
 * J-20 animated control surfaces + real (bi-fold) weapons bays.
 *
 * The Sketchfab GLB has the whole airframe welded into one mesh, so there are
 * no separate nodes to rotate.  We cut triangles out of the hull geometry by
 * their centroid position in model space and re-parent them into pivot groups:
 *
 *   canardL/R  (z 0.9..3.6, |x| > 2.0)      pitch, hinged at the canard roots
 *   finL/R     (whole tail fin island)      twin canted tails, yaw about Y
 *   flaperonL/R(narrow strip behind zTE)    trailing-edge elevons, roll+pitch
 *   sideL/R    (fuselage flank z 1.1..2.6)  small side-bay doors near the intake
 *
 * The main bay is clipped out of the belly skin with extra cut planes, so its
 * position / size can be controlled precisely (x ±1.22, z -2.41..0.91,
 * y < -1.45).  Every clipped door polygon keeps the interpolated UV + normal
 * of the hull, so the doors use the original skin texture and line up again
 * when closed.  Each side's door is split at |x| = 0.60 into two leaves:
 * the outer leaf hinges on the belly edge, the inner leaf folds from the
 * outer leaf (double-folding door, both sides).
 *
 * A dark recessed bay (no floor -> looking in from below) sits behind the hole;
 * the recessed interior deliberately uses a bare dark material, no skin
 * texture.  Actual missile GLB models are populated later by J20Model (the
 * missile template may not be loaded yet when this template is built).
 */

const BAY = {
  xmin: -1.22, xmax: 1.22,
  ymax: -1.45,
  zmin: -2.41, zmax: 0.91,
  splitX: 0.60
};
// Side bays: a clean rectangle clipped out of the sloped flank (root space).
const SIDE = { xmin: 1.22, xmax: 1.95, ymin: -1.28, ymax: -0.68, zmin: 0.0, zmax: 2.1 };
const BAY_PIVOT_Y = -1.66;
const BAY_PIVOT_Z = (BAY.zmin + BAY.zmax) / 2;

const PIVOTS = {
  canardL: new THREE.Vector3(-1.9, -0.25, 2.55),
  canardR: new THREE.Vector3(1.9, -0.25, 2.55),
  finL: new THREE.Vector3(-1.8, -0.25, -7.9),
  finR: new THREE.Vector3(1.8, -0.25, -7.9),
  flaperonL: new THREE.Vector3(-3.3, -0.55, -6.6),
  flaperonR: new THREE.Vector3(3.3, -0.55, -6.6),
  bayLout: new THREE.Vector3(-BAY.xmax, BAY_PIVOT_Y, BAY_PIVOT_Z),
  bayLin: new THREE.Vector3(-BAY.splitX, BAY_PIVOT_Y, BAY_PIVOT_Z),
  bayRin: new THREE.Vector3(BAY.splitX, BAY_PIVOT_Y, BAY_PIVOT_Z),
  bayRout: new THREE.Vector3(BAY.xmax, BAY_PIVOT_Y, BAY_PIVOT_Z),
  // Side bays: hinge along the upper edge of the fuselage flank.
  sideL: new THREE.Vector3(-1.55, -0.70, 1.05),
  sideR: new THREE.Vector3(1.55, -0.70, 1.05)
};

function classify(c) {
  if (c.z > 0.9 && c.z < 3.6 && Math.abs(c.x) > 2.0) return c.x > 0 ? "canardR" : "canardL";
  // Whole all-moving tail fin (both upper and lower triangles of the fin
  // island).  The ventral structures BELOW it stay in the fixed core.
  if (c.z < -7.4 && c.z > -9.9 && Math.abs(c.x) > 1.88 && c.y > -0.38) return c.x >= 0 ? "finR" : "finL";
  // Trailing-edge flaperon: narrow strip behind the swept trailing edge curve.
  if (c.y > -1.0 && c.y < 0.2 && Math.abs(c.x) > 3.0 && c.z < -6.0) {
    const zte = -7.45 + 0.23 * (Math.abs(c.x) - 3.3);
    if (c.z < zte + 0.15) return c.x >= 0 ? "flaperonR" : "flaperonL";
  }
  return "core";
}

/* ------------------------- polygon clipping helpers ----------------------- */

function lerpVert(a, b, t) {
  return {
    p: a.p.clone().lerp(b.p, t),
    n: a.n.clone().lerp(b.n, t),
    uv: { x: a.uv.x + (b.uv.x - a.uv.x) * t, y: a.uv.y + (b.uv.y - a.uv.y) * t }
  };
}

/** Split a convex polygon by f(v) >= 0.  Returns both halves. */
function splitPoly(poly, f) {
  const inside = [], outside = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const fa = f(a), fb = f(b);
    // A vertex lying ON the cutting plane belongs to BOTH halves.  Omitting it
    // from one side (the old bug) opened slivers along the bay cut lines.
    if (fa >= -1e-7) inside.push(a);
    if (fa <= 1e-7) outside.push(a);
    if ((fa > 1e-7 && fb < -1e-7) || (fa < -1e-7 && fb > 1e-7)) {
      const t = fa / (fa - fb);
      const v = lerpVert(a, b, t);
      inside.push(v);
      outside.push(v);
    }
  }
  return { inside, outside };
}

function polyArea(poly) {
  let s = 0;
  for (let i = 1; i < poly.length - 1; i++) {
    const a = poly[i].p.clone().sub(poly[0].p);
    const b = poly[i + 1].p.clone().sub(poly[0].p);
    s += a.cross(b).length() * 0.5;
  }
  return s;
}

function polysToGeometry(polys) {
  const pos = [], nor = [], uv = [], idx = [];
  for (const poly of polys) {
    if (poly.length < 3) continue;
    const base = pos.length / 3;
    for (const v of poly) {
      pos.push(v.p.x, v.p.y, v.p.z);
      const n = v.n.clone();
      if (n.lengthSq() < 1e-10) n.set(0, -1, 0); else n.normalize();
      nor.push(n.x, n.y, n.z);
      uv.push(v.uv.x, v.uv.y);
    }
    for (let i = 1; i < poly.length - 1; i++) idx.push(base, base + i, base + i + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Axis-aligned box with one face removed (so it is open toward the viewer). */
function boxWithOpenFace(w, h, d, openAxis) {
  const g = new THREE.BoxGeometry(w, h, d);
  const idx = g.index;
  const pos = g.attributes.position;
  const keep = [];
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
    const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
    let remove = false;
    if (openAxis === "bottom") remove = cy < -h / 2 + 1e-4;
    else if (openAxis === "px") remove = cx > w / 2 - 1e-4;
    else if (openAxis === "nx") remove = cx < -w / 2 + 1e-4;
    if (!remove) keep.push(a, b, c);
  }
  g.setIndex(keep);
  return g;
}

function buildBayCavity(root) {
  const bay = new THREE.Group();
  bay.name = "j20-bay-cavity";
  // White weapons-bay interior: the lining box sits 2 cm inside the cut hole
  // (so it can never poke through the closed skin) and covers the whole bay
  // footprint — looking in through the opened doors shows white walls/ceiling
  // instead of gaps or through-the-hull holes.
  const shellMat = new THREE.MeshStandardMaterial({
    color: 0xf4f4ef, roughness: 0.9, metalness: 0.0, emissive: 0x6e6e6a, emissiveIntensity: 0.8, side: THREE.DoubleSide
  });

  {
    const w = 2.40, h = 0.80, d = 3.30;
    const geo = boxWithOpenFace(w, h, d, "bottom");
    const shell = new THREE.Mesh(geo, shellMat);
    shell.name = "j20-bay-shell";
    shell.position.set(0, -1.30, -0.75);
    shell.receiveShadow = true;
    bay.add(shell);
  }
  const rackMat = new THREE.MeshStandardMaterial({ color: 0x333836, roughness: 0.6, metalness: 0.45 });
  const railGeo = new THREE.BoxGeometry(2.0, 0.05, 0.08);
  for (const z of [-1.9, -0.75, 0.4]) {
    const rail = new THREE.Mesh(railGeo, rackMat);
    rail.position.set(0, -1.08, z);
    bay.add(rail);
  }
  const bayMissiles = new THREE.Group();
  bayMissiles.name = "j20-bay-missiles";
  bay.add(bayMissiles);

  // Side bays: shallow white sleeve behind each flank window (0.24 m deep,
  // kept fully inboard of the flank skin at x <= 1.22 so it never pokes out).
  for (const side of [-1, 1]) {
    const geo = boxWithOpenFace(0.24, 0.56, 2.04, side > 0 ? "px" : "nx");
    const shell = new THREE.Mesh(geo, shellMat);
    shell.name = side > 0 ? "j20-sidebay-shell-r" : "j20-sidebay-shell-l";
    shell.position.set(side * 1.10, -0.98, 1.05);
    shell.receiveShadow = true;
    bay.add(shell);
  }
  const sideMissiles = new THREE.Group();
  sideMissiles.name = "j20-sidebay-missiles";
  bay.add(sideMissiles);

  root.add(bay);
}

export function installJ20Controls(root) {
  root.updateMatrixWorld(true);
  let hull = null;
  root.traverse(o => { if (o.isMesh && o.name.includes("Hull")) hull = o; });
  if (!hull) return;

  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  hull.updateWorldMatrix(true, false);
  const M = new THREE.Matrix4().multiplyMatrices(invRoot, hull.matrixWorld);
  const N3 = new THREE.Matrix3().getNormalMatrix(M);
  const geo = hull.geometry;
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uvs = geo.attributes.uv;
  const idx = geo.index;
  const triCount = (idx ? idx.count : pos.count) / 3 | 0;

  // Pre-transform vertices to root space (only 3k verts on the J-20 hull).
  const lp = new Array(pos.count), ln = new Array(pos.count), lu = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    lp[i] = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(M);
    ln[i] = nor ? new THREE.Vector3().fromBufferAttribute(nor, i).applyMatrix3(N3).normalize() : new THREE.Vector3(0, 1, 0);
    lu[i] = uvs ? { x: uvs.getX(i), y: uvs.getY(i) } : { x: 0, y: 0 };
  }

  const lists = {
    core: [], canardL: [], canardR: [], finL: [], finR: [],
    flaperonL: [], flaperonR: []
  };
  // Polygon accumulators for clipped pieces.
  const doorPolys = { bayLout: [], bayLin: [], bayRin: [], bayRout: [] };
  const sideDoorPolys = { sideL: [], sideR: [] };
  const corePolys = [];
  const _dbg = { cand: 0, candArea: 0, doorArea: 0, coreArea: 0, dropped: 0, droppedN: 0 };

  // Half-space tests for the main bay: keep points inside the door box.
  const { xmin, xmax, ymax, zmin, zmax, splitX } = BAY;
  const clipPlanes = [
    v => v.p.z - zmin,        // z >= zmin
    v => zmax - v.p.z,        // z <= zmax
    v => v.p.x - xmin,        // x >= xmin
    v => xmax - v.p.x,        // x <= xmax
    v => ymax - v.p.y,        // y <= ymax
    v => -splitX - v.p.x,     // x <= -splitX
    v => v.p.x + splitX,      // x >= -splitX
    v => -v.p.x,              // x <= 0
    v => v.p.x,               // x >= 0
    v => splitX - v.p.x,      // x <= splitX
    v => v.p.x - splitX       // x >= splitX
  ];

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const a = lp[i0], b = lp[i1], c = lp[i2];
    const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3, cz = (a.z + b.z + c.z) / 3;

    // Main bay: any triangle overlapping the belly door box is clipped exactly
    // (the inside part becomes door polygons, the rest stays on the hull).
    const minX = Math.min(a.x, b.x, c.x), maxX = Math.max(a.x, b.x, c.x);
    const minY = Math.min(a.y, b.y, c.y), maxY = Math.max(a.y, b.y, c.y);
    const minZ = Math.min(a.z, b.z, c.z), maxZ = Math.max(a.z, b.z, c.z);
    const bayCandidate =
      Math.abs(cx) < 1.3 && cy < -1.35 && maxY < -1.2 &&
      minX < xmax && maxX > xmin && minZ < zmax && maxZ > zmin;
    if (bayCandidate) {
      const tri = [
        { p: a.clone(), n: ln[i0].clone(), uv: { x: lu[i0].x, y: lu[i0].y } },
        { p: b.clone(), n: ln[i1].clone(), uv: { x: lu[i1].x, y: lu[i1].y } },
        { p: c.clone(), n: ln[i2].clone(), uv: { x: lu[i2].x, y: lu[i2].y } }
      ];
      // Partition the triangle into the four door leaves + remainder (the
      // remainder may itself be split into several pieces by the cut planes).
      _dbg.cand++; _dbg.candArea += polyArea(tri);
      let pieces = [tri];
      for (const f of clipPlanes) {
        const next = [];
        for (const poly of pieces) {
          const { inside, outside } = splitPoly(poly, f);
          if (inside.length >= 3) next.push(inside);
          if (outside.length >= 3) next.push(outside);
        }
        pieces = next;
      }
      const inDoor = (poly) => {
        let sx = 0, sy = 0, sz = 0;
        for (const v of poly) { sx += v.p.x; sy += v.p.y; sz += v.p.z; }
        const n = poly.length;
        const ax = sx / n, ay = sy / n, az = sz / n;
        return az > zmin + 0.002 && az < zmax - 0.002 && ax > xmin + 0.002 && ax < xmax - 0.002 && ay < ymax - 0.002;
      };
      for (const poly of pieces) {
        const _ar = polyArea(poly);
        if (_ar < 1e-5) { _dbg.dropped += _ar; _dbg.droppedN++; continue; }
        if (inDoor(poly)) {
          _dbg.doorArea += _ar;
          let sx = 0;
          for (const v of poly) sx += v.p.x;
          const ax = sx / poly.length;
          const key = ax < -splitX ? "bayLout" : ax < 0 ? "bayLin" : ax < splitX ? "bayRin" : "bayRout";
          doorPolys[key].push(poly);
        } else {
          _dbg.coreArea += _ar;
          corePolys.push(poly);
        }
      }
      continue;
    }

    // Side bays: exact rectangular window clipped out of the sloped flank.
    const bMinX = Math.min(Math.abs(minX), Math.abs(maxX));
    const bMaxX = Math.max(Math.abs(minX), Math.abs(maxX));
    const sideCandidate =
      Math.abs(cx) > 1.18 && Math.abs(cx) < 2.0 && cy < -0.45 && cy > -1.55 &&
      bMaxX > SIDE.xmin && bMinX < SIDE.xmax &&
      maxY > SIDE.ymin && minY < SIDE.ymax &&
      maxZ > SIDE.zmin && minZ < SIDE.zmax;
    if (sideCandidate) {
      const sgn = cx >= 0 ? 1 : -1;
      const tri = [
        { p: a.clone(), n: ln[i0].clone(), uv: { x: lu[i0].x, y: lu[i0].y } },
        { p: b.clone(), n: ln[i1].clone(), uv: { x: lu[i1].x, y: lu[i1].y } },
        { p: c.clone(), n: ln[i2].clone(), uv: { x: lu[i2].x, y: lu[i2].y } }
      ];
      const planes = [
        v => sgn * v.p.x - SIDE.xmin,
        v => SIDE.xmax - sgn * v.p.x,
        v => v.p.y - SIDE.ymin,
        v => SIDE.ymax - v.p.y,
        v => v.p.z - SIDE.zmin,
        v => SIDE.zmax - v.p.z
      ];
      let pieces = [tri];
      for (const f of planes) {
        const next = [];
        for (const poly of pieces) {
          const { inside, outside } = splitPoly(poly, f);
          if (inside.length >= 3) next.push(inside);
          if (outside.length >= 3) next.push(outside);
        }
        pieces = next;
      }
      for (const poly of pieces) {
        if (polyArea(poly) < 1e-5) continue;
        let sx = 0, sy = 0, sz = 0;
        for (const v of poly) { sx += v.p.x; sy += v.p.y; sz += v.p.z; }
        const nn = poly.length;
        const ax = sx / nn, ay = sy / nn, az = sz / nn;
        if (Math.abs(ax) > SIDE.xmin + 0.002 && Math.abs(ax) < SIDE.xmax - 0.002 &&
            ay > SIDE.ymin + 0.002 && ay < SIDE.ymax - 0.002 &&
            az > SIDE.zmin + 0.002 && az < SIDE.zmax - 0.002) {
          sideDoorPolys[ax >= 0 ? "sideR" : "sideL"].push(poly);
        } else {
          corePolys.push(poly);
        }
      }
      continue;
    }

    lists[classify({ x: cx, y: cy, z: cz })].push(i0, i1, i2);
  }

  // Glossy stealth-paint skin: upgrade the matte GLB hull material to a
  // clear-coated physical material so the sky env map gives reflections.
  const baseMat = Array.isArray(hull.material) ? hull.material[0] : hull.material;
  let mat = baseMat;
  if (baseMat && baseMat.isMeshStandardMaterial) {
    const pm = new THREE.MeshPhysicalMaterial({
      map: baseMat.map || null,
      color: baseMat.color ? baseMat.color.clone() : new THREE.Color(0xffffff),
      roughness: 0.36,
      metalness: 0.28,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.45,
      side: THREE.DoubleSide
    });
    if (baseMat.normalMap) {
      pm.normalMap = baseMat.normalMap;
      pm.normalScale.copy(baseMat.normalScale || new THREE.Vector2(1, 1));
    }
    if (baseMat.roughnessMap) pm.roughnessMap = baseMat.roughnessMap;
    if (baseMat.metalnessMap) pm.metalnessMap = baseMat.metalnessMap;
    if (baseMat.aoMap) pm.aoMap = baseMat.aoMap;
    if (baseMat.emissiveMap) {
      pm.emissiveMap = baseMat.emissiveMap;
      pm.emissive.copy(baseMat.emissive);
      pm.emissiveIntensity = baseMat.emissiveIntensity;
    }
    mat = pm;
  }
  // White inner faces: the inside of the bay doors / bay lining is all white.
  const innerMat = new THREE.MeshStandardMaterial({ color: 0xe9e9e4, roughness: 0.9, metalness: 0.0, emissive: 0x545452, emissiveIntensity: 0.7, side: THREE.DoubleSide });

  // Build the ordinary (index-subset) groups first.
  const pivotGroups = {};
  for (const key of Object.keys(lists)) {
    if (!lists[key].length) continue;
    const g = geo.clone();
    g.clearGroups();
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(lists[key]), 1));
    g.applyMatrix4(M);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = hull.castShadow;
    m.receiveShadow = hull.receiveShadow;
    m.frustumCulled = false;
    if (key === "core") {
      m.name = "j20-airframe-core";
      root.add(m);
    } else {
      const pivot = PIVOTS[key];
      let m2 = null;
      if (key === "sideL" || key === "sideR") {
        // 8 cm thick leaf: duplicate the skin shell offset inward, dark metal back.
        const g2 = g.clone();
        g2.translate(key === "sideL" ? 0.08 : -0.08, 0, 0);
        g.translate(-pivot.x, -pivot.y, -pivot.z);
        g2.translate(-pivot.x, -pivot.y, -pivot.z);
        m2 = new THREE.Mesh(g2, innerMat);
        m2.frustumCulled = false;
      } else {
        g.translate(-pivot.x, -pivot.y, -pivot.z);
      }
      const pivotGroup = new THREE.Group();
      pivotGroup.name = `j20-cs-${key}`;
      pivotGroup.position.copy(pivot);
      pivotGroup.userData.j20Control = key;
      pivotGroup.add(m);
      if (m2) pivotGroup.add(m2);
      pivotGroups[key] = pivotGroup;
    }
  }

  // Clipped core remainder (belly skin around the bay hole).
  if (corePolys.length) {
    const m = new THREE.Mesh(polysToGeometry(corePolys), mat);
    m.name = "j20-airframe-core-bayrest";
    m.castShadow = hull.castShadow;
    m.receiveShadow = hull.receiveShadow;
    m.frustumCulled = false;
    root.add(m);
  }

  // Four bi-fold door leaves.
  for (const key of ["bayLout", "bayLin", "bayRin", "bayRout"]) {
    const polys = doorPolys[key];
    if (!polys.length) continue;
    const pivot = PIVOTS[key];
    const g = polysToGeometry(polys);
    // Double-skin leaf: outer skin keeps the original UV texture, a dark inner
    // shell 8 cm deeper toward the fuselage gives the door real thickness.
    const g2 = g.clone();
    g2.translate(0, 0.08, 0);
    g.translate(-pivot.x, -pivot.y, -pivot.z);
    g2.translate(-pivot.x, -pivot.y, -pivot.z);
    const m = new THREE.Mesh(g, mat);
    m.name = `j20-cs-${key}-mesh`;
    m.castShadow = false;
    m.receiveShadow = hull.receiveShadow;
    m.frustumCulled = false;
    const m2 = new THREE.Mesh(g2, innerMat);
    m2.frustumCulled = false;
    const pivotGroup = new THREE.Group();
    pivotGroup.name = `j20-cs-${key}`;
    pivotGroup.position.copy(pivot);
    pivotGroup.userData.j20Control = key;
    pivotGroup.add(m);
    pivotGroup.add(m2);
    pivotGroups[key] = pivotGroup;
  }
  // Inner leaves are children of their outer leaf, hinged at the split line.
  for (const [innerKey, outerKey] of [["bayLin", "bayLout"], ["bayRin", "bayRout"]]) {
    const inner = pivotGroups[innerKey], outer = pivotGroups[outerKey];
    if (inner && outer) {
      inner.position.sub(outer.position);
      outer.add(inner);
      inner.userData.j20Control = innerKey;
    } else if (inner) {
      root.add(inner);
    }
  }
  // Side bay doors: rectangular clipped panels, 8 cm thick (dark inner shell).
  for (const key of ["sideL", "sideR"]) {
    const polys = sideDoorPolys[key];
    if (!polys.length) continue;
    const pivot = PIVOTS[key];
    const sgn = key === "sideL" ? -1 : 1;
    const g = polysToGeometry(polys);
    const g2 = g.clone();
    g2.translate(-sgn * 0.08, 0, 0);
    g.translate(-pivot.x, -pivot.y, -pivot.z);
    g2.translate(-pivot.x, -pivot.y, -pivot.z);
    const m = new THREE.Mesh(g, mat);
    m.name = `j20-cs-${key}-mesh`;
    m.castShadow = false;
    m.receiveShadow = hull.receiveShadow;
    m.frustumCulled = false;
    const m2 = new THREE.Mesh(g2, innerMat);
    m2.frustumCulled = false;
    const pivotGroup = new THREE.Group();
    pivotGroup.name = `j20-cs-${key}`;
    pivotGroup.position.copy(pivot);
    pivotGroup.userData.j20Control = key;
    pivotGroup.add(m);
    pivotGroup.add(m2);
    pivotGroups[key] = pivotGroup;
  }
  // Add every top-level hinge group (canards, tail fins, flaperons, bay outer
  // leaves, side doors).  bayLin/bayRin are children of their outer leaf.
  for (const key of ["canardL", "canardR", "finL", "finR", "flaperonL", "flaperonR",
    "bayLout", "bayRout", "sideL", "sideR"]) {
    if (pivotGroups[key]) root.add(pivotGroups[key]);
  }
  hull.removeFromParent();

  buildBayCavity(root);
}
