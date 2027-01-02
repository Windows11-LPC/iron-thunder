import * as THREE from "three";

/*
 * Cut a welded aircraft model into fuselage, left/right wings and tail at
 * runtime. Triangles crossing a cut plane are clipped (not sorted whole);
 * texture coordinates and other vertex attributes are interpolated along the
 * new edges. The outer skin therefore keeps its original material and texture.
 *
 * Each exposed section is triangulated once per source mesh and cut plane,
 * then divided at the remaining cut planes and assigned to both neighbouring
 * parts. This also closes the junctions where, for example, a wing-root cap
 * meets the horizontal tail section, without overlapping coplanar faces.
 *
 * Stored geometry uses model-local coordinates. Cut positions are evaluated in
 * aircraft-local metres.
 */
export function splitAircraftParts(plane) {
  if (plane.airframeParts) return plane.airframeParts;
  const model = plane.model;
  if (!model) return null;
  const p = plane.def.plane || {};

  plane.object.updateMatrixWorld(true);
  model.updateMatrixWorld(true);
  const invObj = new THREE.Matrix4().copy(plane.object.matrixWorld).invert();
  const invModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const modelToPlane = new THREE.Matrix4().multiplyMatrices(invObj, model.matrixWorld);
  const e = modelToPlane.elements;
  const rows = [
    new THREE.Vector3(e[0], e[4], e[8]),
    new THREE.Vector3(e[1], e[5], e[9]),
    new THREE.Vector3(e[2], e[6], e[10])
  ];
  const shift = new THREE.Vector3(e[12], e[13], e[14]);
  function boundary(id, axis, at) {
    const n = rows[axis].clone();
    // Aircraft-local axis coordinate = rawN·p + shift[axis].
    const d = at - shift.getComponent(axis);
    return { id, normal: n.clone().normalize(), eval: v => n.dot(v) - d };
  }
  const wingStart = (p.wingspan || 12) * 0.155;
  const tailZ = -(p.length || 18) * 0.28;
  const boundaries = {
    left: boundary("left", 0, -wingStart),
    right: boundary("right", 0, wingStart),
    tail: boundary("tail", 2, tailZ)
  };

  const parts = {
    fuselage: new THREE.Group(),
    wingLeft: new THREE.Group(),
    wingRight: new THREE.Group(),
    tail: new THREE.Group()
  };
  for (const key of Object.keys(parts)) parts[key].name = `airframe-${key}`;

  // f-plane -> which side of that plane each part occupies (+1 / -1).
  const regions = {
    fuselage: { tail: 1, left: 1, right: -1 },
    wingLeft: { tail: 1, left: -1 },
    wingRight: { tail: 1, right: 1 },
    tail: { tail: -1 }
  };
  // Parts which actually meet at each cut plane. On an x-plane the rear
  // section stays whole as "tail", so it contributes no cap there.
  const planeRegions = {
    tail: { pos: ["fuselage", "wingLeft", "wingRight"], neg: ["tail"] },
    left: { pos: ["fuselage"], neg: ["wingLeft"] },
    right: { pos: ["wingRight"], neg: ["fuselage"] }
  };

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
  // Rigged control surfaces and bay interiors have their own hinge groups.
  // Keep them whole (rather than clipping them into static skin geometry) and
  // move each hinge with the airframe section it belongs to below.
  const controlOwners = {
    canardL: "wingLeft", flaperonL: "wingLeft",
    canardR: "wingRight", flaperonR: "wingRight",
    finL: "tail", finR: "tail",
    bayLout: "fuselage", bayLin: "fuselage", bayRin: "fuselage", bayRout: "fuselage",
    sideL: "fuselage", sideR: "fuselage"
  };
  const riggedControls = [];
  if (refs.controls) for (const key of Object.keys(controlOwners)) {
    const node = refs.controls[key];
    if (!node) continue;
    skipRoots.add(node);
    riggedControls.push([node, controlOwners[key]]);
  }
  const bayCavity = model.getObjectByName("j20-bay-cavity");
  if (bayCavity) skipRoots.add(bayCavity);
  const skipped = new Set();
  for (const root of skipRoots) root.traverse(o => skipped.add(o));

  const meshes = [];
  model.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position || skipped.has(o)) return;
    let a = o;
    while (a && a !== model) {
      if (a.userData?.afterburner) return;
      const n = a.name || "";
      if (n.startsWith("hardpoint-") || n.startsWith("store-missile")) return;
      a = a.parent;
    }
    meshes.push(o);
  });

  const bounds = new THREE.Box3();
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      bounds.expandByPoint(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
    }
  }
  const diagonal = Math.max(bounds.getSize(new THREE.Vector3()).length(), 1);
  const planeEps = diagonal * 1e-7;
  const weld = diagonal * 1e-5;
  const areaEps = diagonal * diagonal * 1e-14;

  function pointKey(v) {
    return `${Math.round(v.x / weld)},${Math.round(v.y / weld)},${Math.round(v.z / weld)}`;
  }

  function lerpVertex(a, b, t) {
    const attrs = {};
    for (const name of Object.keys(a.attrs)) {
      const aa = a.attrs[name], bb = b.attrs[name];
      const out = new Float64Array(aa.length);
      // Interpolate in each triangle's own attribute space: UVs on opposite
      // sides of a seam must not be mixed with each other.
      for (let i = 0; i < out.length; i++) out[i] = aa[i] + (bb[i] - aa[i]) * t;
      attrs[name] = out;
    }
    return { p: a.p.clone().lerp(b.p, t), attrs };
  }

  function polygonArea(poly) {
    let area = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (let i = 1; i < poly.length - 1; i++) {
      a.subVectors(poly[i].p, poly[0].p);
      b.subVectors(poly[i + 1].p, poly[0].p);
      area += a.cross(b).length() * 0.5;
    }
    return area;
  }

  /** Keep both halves of a convex polygon; a polygon lying on the plane stays on +. */
  function clipPolygon(poly, b) {
    const f = poly.map(v => b.eval(v.p));
    let positive = false, negative = false;
    for (const v of f) {
      if (v > planeEps) positive = true;
      else if (v < -planeEps) negative = true;
    }
    if (!negative) return { pos: poly, neg: [] };
    if (!positive) return { pos: [], neg: poly };
    const pos = [], neg = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], c = poly[(i + 1) % poly.length];
      const fa = f[i], fc = f[(i + 1) % poly.length];
      if (fa >= -planeEps) pos.push(a);
      if (fa <= planeEps) neg.push(a);
      if ((fa > planeEps && fc < -planeEps) || (fa < -planeEps && fc > planeEps)) {
        const v = lerpVertex(a, c, fa / (fa - fc));
        pos.push(v);
        neg.push(v);
      }
    }
    return { pos, neg };
  }

  /** Where a source triangle crosses a plane; null when it only touches it. */
  function sectionSegment(tri, b) {
    const f = [b.eval(tri[0].p), b.eval(tri[1].p), b.eval(tri[2].p)];
    let positive = false, negative = false, onPlane = 0;
    for (let i = 0; i < 3; i++) {
      if (f[i] > planeEps) positive = true;
      else if (f[i] < -planeEps) negative = true;
      else onPlane++;
    }
    if (onPlane === 3) return null;
    if (!(positive && negative) && onPlane < 2) return null;
    const pts = [];
    function add(p) {
      if (pts.every(q => q.distanceToSquared(p) > weld * weld)) pts.push(p.clone());
    }
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      const fa = f[i], fb = f[j];
      if (Math.abs(fa) <= planeEps) add(tri[i].p);
      if ((fa > planeEps && fb < -planeEps) || (fa < -planeEps && fb > planeEps)) {
        add(lerpVertex(tri[i], tri[j], fa / (fa - fb)).p);
      }
    }
    return pts.length === 2 ? pts : null;
  }

  /**
   * Recover closed contours from the section segments, triangulate outer
   * contours and their holes, and return model-local triangles facing +normal.
   */
  function triangulateSection(segments, b) {
    const n = b.normal;
    let u;
    if (Math.abs(n.x) < 0.9) u = new THREE.Vector3(1, 0, 0);
    else u = new THREE.Vector3(0, 1, 0);
    u.addScaledVector(n, -u.dot(n)).normalize();
    const v = n.clone().cross(u); // u × v = +normal

    const pairs = new Map();
    for (const edge of segments) {
      const ka = pointKey(edge[0]), kb = pointKey(edge[1]);
      if (ka === kb) continue;
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      // Shared triangle edges lie inside a section: two occurrences cancel.
      if (pairs.has(k)) pairs.delete(k);
      else pairs.set(k, [edge[0].clone(), edge[1].clone()]);
    }
    const nodes = new Map();
    const half = [];
    const outgoing = new Map();
    for (const [, [pa, pb]] of pairs) {
      const ka = pointKey(pa), kb = pointKey(pb);
      if (!nodes.has(ka)) nodes.set(ka, { key: ka, p: pa });
      if (!nodes.has(kb)) nodes.set(kb, { key: kb, p: pb });
      const ab = { from: ka, to: kb, twin: half.length + 1, used: false };
      const ba = { from: kb, to: ka, twin: half.length, used: false };
      half.push(ab, ba);
      for (const h of [ab, ba]) {
        if (!outgoing.has(h.from)) outgoing.set(h.from, []);
        outgoing.get(h.from).push(h);
      }
    }
    const planar = new Map();
    for (const [k, node] of nodes) planar.set(k, { x: node.p.dot(u), y: node.p.dot(v) });
    for (const [k, list] of outgoing) {
      const a = planar.get(k);
      list.sort((h1, h2) => {
        const b1 = planar.get(h1.to), b2 = planar.get(h2.to);
        return Math.atan2(b1.y - a.y, b1.x - a.x) - Math.atan2(b2.y - a.y, b2.x - a.x);
      });
    }

    const loops = [];
    for (const start of half) {
      if (start.used) continue;
      const chain = [];
      let h = start, guard = 0, closed = false;
      while (h && !h.used && guard++ <= half.length + 1) {
        h.used = true;
        chain.push(nodes.get(h.from));
        const around = outgoing.get(h.to);
        const at = around.indexOf(half[h.twin]);
        // The clockwise neighbour of the reverse edge traces a face on the
        // left. This also separates contours touching at a T-junction.
        h = around[(at - 1 + around.length) % around.length];
        if (h === start) { closed = true; break; }
      }
      if (!closed || chain.length < 3) continue;
      let area2 = 0;
      for (let i = 0; i < chain.length; i++) {
        const a = planar.get(chain[i].key), c = planar.get(chain[(i + 1) % chain.length].key);
        area2 += a.x * c.y - c.x * a.y;
      }
      // Bounded faces are CCW in the right-handed basis; the outside walk is negative.
      if (area2 > areaEps) loops.push(chain);
    }

    const poly = loops.map(loop => {
      const pts = loop.map(node => ({ x: node.p.dot(u), y: node.p.dot(v), p: node.p }));
      let area2 = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], c = pts[(i + 1) % pts.length];
        area2 += a.x * c.y - c.x * a.y;
      }
      return { pts, area: Math.abs(area2) * 0.5, parent: -1, depth: 0 };
    });
    // A few source meshes are made from open panels or have a modelled seam
    // exactly on a cut plane. Their raw section is a zero-area tree rather than
    // an outline. Close it with the planar convex hull of the cut points so the
    // damaged wing/tail is still visibly solid instead of leaving a hole.
    let hullFallback = false;
    if (!poly.length && nodes.size >= 3) {
      const links = new Map();
      for (const key of nodes.keys()) links.set(key, []);
      for (const [, [pa, pb]] of pairs) {
        const a = pointKey(pa), b = pointKey(pb);
        links.get(a).push(b); links.get(b).push(a);
      }
      const visited = new Set();
      const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
      for (const seed of nodes.keys()) {
        if (visited.has(seed)) continue;
        visited.add(seed);
        const todo = [seed], component = [];
        while (todo.length) {
          const key = todo.pop();
          component.push(nodes.get(key));
          for (const other of links.get(key)) if (!visited.has(other)) { visited.add(other); todo.push(other); }
        }
        if (component.length < 3) continue;
        const pts = component.map(node => ({ x: node.p.dot(u), y: node.p.dot(v), p: node.p }));
        pts.sort((a, b) => a.x - b.x || a.y - b.y);
        const lower = [], upper = [];
        for (const q of pts) {
          while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= areaEps) lower.pop();
          lower.push(q);
        }
        for (let i = pts.length - 1; i >= 0; i--) {
          const q = pts[i];
          while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= areaEps) upper.pop();
          upper.push(q);
        }
        const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
        let area2 = 0;
        for (let i = 0; i < hull.length; i++) {
          const a = hull[i], c = hull[(i + 1) % hull.length];
          area2 += a.x * c.y - c.x * a.y;
        }
        if (hull.length >= 3 && area2 > areaEps) {
          poly.push({ pts: hull, area: area2 * 0.5, parent: -1, depth: 0 });
          hullFallback = true;
        }
      }
    }
    function inside(pt, contour) {
      let yes = false;
      for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
        const a = contour[i], c = contour[j];
        if ((a.y > pt.y) !== (c.y > pt.y) &&
          pt.x < (c.x - a.x) * (pt.y - a.y) / (c.y - a.y) + a.x) yes = !yes;
      }
      return yes;
    }
    for (let i = 0; i < poly.length; i++) {
      let parent = -1;
      for (let j = 0; j < poly.length; j++) {
        if (i === j || poly[j].area <= poly[i].area) continue;
        if (!inside(poly[i].pts[0], poly[j].pts)) continue;
        if (parent < 0 || poly[j].area < poly[parent].area) parent = j;
      }
      poly[i].parent = parent;
    }
    for (let i = 0; i < poly.length; i++) {
      let at = poly[i].parent;
      while (at >= 0) { poly[i].depth++; at = poly[at].parent; }
    }

    const triangles = [];
    for (let i = 0; i < poly.length; i++) {
      if (poly[i].depth % 2 !== 0) continue;
      const outer = poly[i];
      const holeLoops = [];
      for (let j = 0; j < poly.length; j++) {
        if (poly[j].parent === i && poly[j].depth % 2 === 1) holeLoops.push(poly[j]);
      }
      const contour = outer.pts.map(q => new THREE.Vector2(q.x, q.y));
      const holes = holeLoops.map(h => h.pts.map(q => new THREE.Vector2(q.x, q.y)));
      const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
      const all = outer.pts.concat(...holeLoops.map(h => h.pts));
      const a = new THREE.Vector3(), c = new THREE.Vector3();
      for (const [ia0, ib0, ic0] of faces) {
        let ia = ia0, ib = ib0, ic = ic0;
        a.subVectors(all[ib].p, all[ia].p);
        c.subVectors(all[ic].p, all[ia].p);
        if (a.cross(c).dot(n) < 0) [ib, ic] = [ic, ib];
        triangles.push([all[ia].p.clone(), all[ib].p.clone(), all[ic].p.clone()]);
      }
    }
    triangles.fallback = hullFallback;
    return triangles;
  }

  const capMaterial = new THREE.MeshStandardMaterial({
    color: 0x4b5054, roughness: 0.7, metalness: 0.38, side: THREE.DoubleSide
  });
  const capCounts = { fuselage: 0, wingLeft: 0, wingRight: 0, tail: 0 };
  let fallbackSections = 0;
  const va = new THREE.Vector3();
  let meshIndex = 0;

  for (const mesh of meshes) {
    const geom = mesh.geometry;
    const pos = geom.attributes.position;
    const index = geom.index;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const triCount = (index ? index.count : pos.count) / 3 | 0;
    if (!triCount || triCount > 400000) continue;
    const meshToModel = new THREE.Matrix4().multiplyMatrices(invModel, mesh.matrixWorld);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(meshToModel);
    const directionMatrix = new THREE.Matrix3().setFromMatrix4(meshToModel);
    const attrInfo = [];
    for (const name of Object.keys(geom.attributes)) {
      if (name === "position") continue;
      const attr = geom.attributes[name];
      if (attr?.array && attr.itemSize) attrInfo.push({ name, source: attr, size: attr.itemSize });
    }
    const cache = new Array(pos.count);
    function sourceVertex(i) {
      if (cache[i]) return cache[i];
      const attrs = {};
      for (const a of attrInfo) {
        const out = new Float64Array(a.size);
        if (a.name === "normal") {
          va.fromBufferAttribute(a.source, i).applyMatrix3(normalMatrix).normalize();
          out[0] = va.x; out[1] = va.y; out[2] = va.z;
        } else if (a.name === "tangent" && a.size === 4) {
          va.fromBufferAttribute(a.source, i).applyMatrix3(directionMatrix).normalize();
          out[0] = va.x; out[1] = va.y; out[2] = va.z;
          out[3] = a.source.array[i * 4 + 3];
        } else {
          for (let c = 0; c < a.size; c++) out[c] = a.source.array[i * a.size + c];
        }
        attrs[a.name] = out;
      }
      return (cache[i] = {
        p: new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(meshToModel),
        attrs
      });
    }

    const bins = {};
    for (const key of Object.keys(regions)) bins[key] = { position: [], attrs: {}, index: [] };
    function pushPoly(key, poly) {
      if (poly.length < 3 || polygonArea(poly) <= areaEps) return;
      const bin = bins[key];
      const base = bin.position.length / 3;
      const names = Object.keys(poly[0].attrs);
      for (const name of names) if (!bin.attrs[name]) bin.attrs[name] = [];
      for (const vert of poly) {
        bin.position.push(vert.p.x, vert.p.y, vert.p.z);
        for (const name of names) {
          const arr = bin.attrs[name], data = vert.attrs[name];
          if (name === "normal") {
            const len = Math.hypot(data[0], data[1], data[2]) || 1;
            arr.push(data[0] / len, data[1] / len, data[2] / len);
          } else for (let c = 0; c < data.length; c++) arr.push(data[c]);
        }
      }
      for (let i = 1; i < poly.length - 1; i++) bin.index.push(base, base + i, base + i + 1);
    }

    const sections = { tail: [], left: [], right: [] };
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      const tri = [sourceVertex(i0), sourceVertex(i1), sourceVertex(i2)];
      if (polygonArea(tri) <= areaEps) continue;
      for (const id of Object.keys(boundaries)) {
        const seg = sectionSegment(tri, boundaries[id]);
        if (seg) sections[id].push(seg);
      }
      // Tail first, then left wing, then right wing; the remainder is body.
      const tailCut = clipPolygon(tri, boundaries.tail);
      if (tailCut.neg.length) pushPoly("tail", tailCut.neg);
      if (!tailCut.pos.length) continue;
      const leftCut = clipPolygon(tailCut.pos, boundaries.left);
      if (leftCut.neg.length) pushPoly("wingLeft", leftCut.neg);
      if (!leftCut.pos.length) continue;
      const rightCut = clipPolygon(leftCut.pos, boundaries.right);
      if (rightCut.pos.length) pushPoly("wingRight", rightCut.pos);
      if (rightCut.neg.length) pushPoly("fuselage", rightCut.neg);
    }

    for (const key of Object.keys(regions)) {
      const bin = bins[key];
      if (!bin.index.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(bin.position, 3));
      for (const name of Object.keys(bin.attrs)) {
        const size = bin.attrs[name].length / (bin.position.length / 3);
        g.setAttribute(name, new THREE.Float32BufferAttribute(bin.attrs[name], size));
      }
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(bin.index), 1));
      const m = new THREE.Mesh(g, mat);
      m.name = `${mesh.name || "airframe"}-${key}`;
      m.castShadow = mesh.castShadow;
      m.receiveShadow = mesh.receiveShadow;
      m.frustumCulled = mesh.frustumCulled;
      parts[key].add(m);
    }

    const glass = mat.transparent && (mat.opacity < 0.98 || (mat.transmission || 0) > 0);
    if (!glass) {
      const capBins = {};
      for (const id of Object.keys(boundaries)) {
        const triangles = triangulateSection(sections[id], boundaries[id]);
        if (triangles.fallback) fallbackSections++;
        if (!triangles.length) continue;
        for (const side of ["pos", "neg"]) {
          const sign = side === "pos" ? 1 : -1;
          const outward = boundaries[id].normal.clone().multiplyScalar(-sign);
          for (const key of planeRegions[id][side]) {
            const binKey = `${id}:${key}`;
            for (const tri of triangles) {
              let poly = tri.map(p => ({ p: p.clone(), attrs: {} }));
              // Section triangles face +normal; positive-side caps face -normal.
              if (sign > 0) poly.reverse();
              for (const [otherId, want] of Object.entries(regions[key])) {
                if (otherId === id) continue;
                const cut = clipPolygon(poly, boundaries[otherId]);
                poly = want > 0 ? cut.pos : cut.neg;
                if (poly.length < 3) break;
              }
              if (poly.length < 3 || polygonArea(poly) <= areaEps) continue;
              if (!capBins[binKey]) capBins[binKey] = { key, id, outward, position: [], index: [] };
              const bin = capBins[binKey];
              const base = bin.position.length / 3;
              for (const vert of poly) bin.position.push(vert.p.x, vert.p.y, vert.p.z);
              for (let i = 1; i < poly.length - 1; i++) bin.index.push(base, base + i, base + i + 1);
            }
          }
        }
      }
      for (const bin of Object.values(capBins)) {
        if (!bin.index.length) continue;
        const n = bin.outward;
        let u;
        if (Math.abs(n.x) < 0.9) u = new THREE.Vector3(1, 0, 0);
        else u = new THREE.Vector3(0, 1, 0);
        u.addScaledVector(n, -u.dot(n)).normalize();
        const v = n.clone().cross(u);
        let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
        for (let i = 0; i < bin.position.length; i += 3) {
          va.set(bin.position[i], bin.position[i + 1], bin.position[i + 2]);
          const x = va.dot(u), y = va.dot(v);
          minU = Math.min(minU, x); maxU = Math.max(maxU, x);
          minV = Math.min(minV, y); maxV = Math.max(maxV, y);
        }
        const du = Math.max(maxU - minU, 1e-6), dv = Math.max(maxV - minV, 1e-6);
        const uv = [], nr = [];
        for (let i = 0; i < bin.position.length; i += 3) {
          va.set(bin.position[i], bin.position[i + 1], bin.position[i + 2]);
          uv.push((va.dot(u) - minU) / du, (va.dot(v) - minV) / dv);
          nr.push(n.x, n.y, n.z);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(bin.position, 3));
        geometry.setAttribute("normal", new THREE.Float32BufferAttribute(nr, 3));
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(bin.index), 1));
        const cap = new THREE.Mesh(geometry, capMaterial);
        cap.name = `airframe-cut-${bin.key}-${bin.id}-${meshIndex}`;
        cap.userData.cutCap = true;
        cap.userData.cutPart = bin.key;
        cap.userData.cutPlane = bin.id;
        cap.castShadow = true;
        cap.receiveShadow = true;
        parts[bin.key].add(cap);
        capCounts[bin.key]++;
      }
    }
    meshIndex++;
  }

  // Drop obsolete mesh nodes. The clipped skin still references the original
  // material (and its textures), so every live part shares those resources.
  for (const mesh of meshes) if (mesh.parent) mesh.parent.remove(mesh);
  for (const key of Object.keys(parts)) {
    if (!parts[key].children.length) { parts[key] = null; continue; }
    model.add(parts[key]);
  }
  model.updateMatrixWorld(true);
  for (const [node, owner] of riggedControls) {
    if (parts[owner] && node.parent !== parts[owner]) parts[owner].attach(node);
  }
  if (bayCavity && parts.fuselage && bayCavity.parent !== parts.fuselage) {
    parts.fuselage.attach(bayCavity);
  }
  plane.airframeParts = parts;
  plane.airframeCutStats = { diagonal, caps: capCounts, meshes: meshIndex, fallbackSections };
  plane._airframePartsReady = true;
  return parts;
}
