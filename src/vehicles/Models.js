import * as THREE from "three";
import { buildJ16GLBModel } from "./J16Model.js";
import { buildJ20GLBModel } from "./J20Model.js";
import { buildHQ19Model } from "./HQ19Model.js";
import { buildWTModel, hasWTModel } from "./WTModels.js";
import { buildZTZ99AModel } from "./ZTZ99AModel.js";

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cylinder8: new THREE.CylinderGeometry(1, 1, 1, 8),
  cylinder12: new THREE.CylinderGeometry(1, 1, 1, 12),
  sphere12: new THREE.SphereGeometry(1, 12, 8),
  sphere16: new THREE.SphereGeometry(1, 16, 10)
};

function material(color, roughness = 0.82, metalness = 0.12) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function add(parent, geometry, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], shadow = true) {
  const m = new THREE.Mesh(geometry, mat);
  m.position.set(...pos);
  m.rotation.set(...rot);
  m.scale.set(...scale);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  parent.add(m);
  return m;
}

function box(parent, mat, size, pos, rot = [0, 0, 0], shadow = true) {
  return add(parent, GEO.box, mat, pos, rot, size, shadow);
}

function cyl(parent, mat, radius, height, pos, rot = [0, 0, 0], segments = 12, shadow = true) {
  const geo = segments === 8 ? GEO.cylinder8 : GEO.cylinder12;
  return add(parent, geo, mat, pos, rot, [radius, height, radius], shadow);
}

export function disposeObject(root) {
  if (root.userData?.persistentAsset) return;
  const geos = new Set();
  const mats = new Set();
  const textures = new Set();
  const shared = new Set(Object.values(GEO));
  root.traverse(o => {
    if (o.geometry && !shared.has(o.geometry)) geos.add(o.geometry);
    if (o.material) {
      const arr = Array.isArray(o.material) ? o.material : [o.material];
      arr.forEach(m => {
        mats.add(m);
        for (const k of Object.keys(m)) if (m[k]?.isTexture) textures.add(m[k]);
      });
    }
  });
  geos.forEach(g => g.dispose?.());
  mats.forEach(m => m.dispose?.());
  textures.forEach(t => t.dispose?.());
}

/* ------------------------------------------------------------------ */
/* Tanks                                                               */
/* ------------------------------------------------------------------ */
function buildSpaagModel(def) {
  const { length: L, width: W, hullHeight: H } = def.dims;
  const v = def.visual;
  const root = new THREE.Group();
  root.name = def.id;

  const hull = new THREE.Group();
  root.add(hull);

  const matBody = material(v.base, 0.88, 0.1);
  const matDark = material(v.accent, 0.92, 0.08);
  const matMetal = material(v.metal, 0.55, 0.45);
  const matTire = material(0x171815, 0.96, 0.02);
  const matGlass = material(0x1e2a2e, 0.2, 0.2);

  // 8x8 chassis.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const z = -L * 0.36 + (i * L * 0.72) / 3;
      cyl(hull, matTire, 0.52, 0.34, [side * (W / 2 - 0.08), 0.52, z], [0, 0, Math.PI / 2], 12);
      cyl(hull, matMetal, 0.2, 0.36, [side * (W / 2 - 0.08), 0.52, z], [0, 0, Math.PI / 2], 8);
    }
    box(hull, matDark, [0.16, 0.06, L * 0.92], [side * (W / 2 - 0.02), 1.0, 0], [0, 0, 0], false);
  }

  box(hull, matBody, [W * 0.9, 0.7, L * 0.95], [0, 1.15, 0]);
  box(hull, matBody, [W * 0.78, 0.45, L * 0.5], [0, 1.6, -L * 0.12]);
  box(hull, matDark, [W * 0.72, 0.55, L * 0.24], [0, 1.75, L * 0.33]);
  box(hull, matGlass, [W * 0.6, 0.3, 0.06], [0, 1.95, L * 0.44], [0, 0, 0], false);

  // Rotating turret with search radar and a 2x2 missile box.
  const turret = new THREE.Group();
  turret.position.set(0, H + 0.05, -L * 0.02);
  root.add(turret);

  cyl(turret, matDark, 0.62, 0.22, [0, 0.11, 0], [0, 0, 0], 12);
  box(turret, matBody, [1.2, 0.35, 1.2], [0, 0.35, 0]);

  cyl(turret, matMetal, 0.05, 0.7, [0, 0.85, -0.55], [0, 0, 0], 6);
  box(turret, matMetal, [1.0, 0.5, 0.06], [0, 1.15, -0.55], [0, 0, 0], false);
  box(turret, matDark, [0.9, 0.42, 0.02], [0, 1.15, -0.51], [0, 0, 0], false);

  const barrelPivot = new THREE.Group();
  barrelPivot.position.set(0, 0.55, 0.1);
  turret.add(barrelPivot);
  const barrel = new THREE.Group();
  barrelPivot.add(barrel);

  box(barrel, matDark, [0.95, 0.12, 0.8], [0, -0.05, 0.1]);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const y = 0.08 + i * 0.34;
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 1.7, 10, 1, true), matBody);
      tube.rotation.x = Math.PI / 2;
      tube.position.set(side * 0.28, y, 0.55);
      tube.castShadow = true;
      barrel.add(tube);
      const cap = new THREE.Mesh(new THREE.CircleGeometry(0.16, 10), matDark);
      cap.position.set(side * 0.28, y, 1.41);
      barrel.add(cap);
    }
  }

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.25, 1.45);
  barrel.add(muzzle);

  root.userData.refs = { turret, barrelPivot, muzzle, barrel, hull };
  return root;
}

export function buildTankModel(def) {
  if (hasWTModel(def.id)) return buildWTModel(def.id);
  if (def.id === "ztz99a") {
    const imported = buildZTZ99AModel();
    if (imported) return imported;
  }
  if (def.id === "hq19") {
    const imported = buildHQ19Model();
    if (imported) return imported;
  }
  if (def.type === "spaag") return buildSpaagModel(def);
  const { length: L, width: W, hullHeight: H, turretHeight: TH } = def.dims;
  const v = def.visual;
  const root = new THREE.Group();
  root.name = def.id;

  const hull = new THREE.Group();
  root.add(hull);

  const matBase = material(v.base, 0.88, 0.08);
  const matDark = material(v.accent, 0.92, 0.06);
  const matTrack = material(v.track, 0.97, 0.02);
  const matMetal = material(v.metal, 0.6, 0.45);
  const matRubber = material(0x171815, 0.95, 0.02);
  matBase.emissive.setHex(0x050604);
  matBase.emissiveIntensity = 0.8;
  matDark.emissive.setHex(0x030302);

  const halfW = W / 2;

  // Tracks and suspension ------------------------------------------------
  for (const side of [-1, 1]) {
    const x = side * (halfW - 0.26);
    box(hull, matTrack, [0.48, 0.68, L * 0.96], [x, 0.45, 0]);
    // Upper / lower track runs.
    box(hull, matDark, [0.5, 0.08, L * 0.98], [x, 0.79, 0]);
    box(hull, matDark, [0.5, 0.07, L * 0.98], [x, 0.11, 0]);
    // Tread links.
    for (let i = 0; i < 12; i++) {
      const z = -L * 0.44 + (i / 11) * L * 0.88;
      box(hull, matRubber, [0.52, 0.055, 0.11], [x, 0.845, z], [0, 0, 0], false);
    }
    // Road wheels.
    for (let i = 0; i < 5; i++) {
      const z = -L * 0.33 + (i / 4) * L * 0.63;
      cyl(hull, matMetal, 0.32, 0.14, [side * (halfW - 0.01), 0.4, z], [0, 0, Math.PI / 2], 12);
      cyl(hull, matRubber, 0.22, 0.15, [side * (halfW - 0.01), 0.4, z], [0, 0, Math.PI / 2], 12);
    }
    // Sprocket & idler.
    cyl(hull, matMetal, 0.34, 0.16, [side * (halfW - 0.01), 0.55, L * 0.43], [0, 0, Math.PI / 2], 8);
    cyl(hull, matMetal, 0.32, 0.16, [side * (halfW - 0.01), 0.55, -L * 0.43], [0, 0, Math.PI / 2], 8);
    // Fender.
    box(hull, matBase, [0.58, 0.06, L * 0.82], [side * (halfW - 0.3), 1.03, 0.04]);
    if (def.visual.style === "99a") {
      // Side skirts and reactive-armour blocks.
      box(hull, matDark, [0.12, 0.5, L * 0.78], [side * (halfW + 0.02), 0.64, 0.02]);
      for (let i = 0; i < 6; i++) {
        box(hull, matBase, [0.09, 0.2, 0.55], [side * (halfW + 0.09), 0.74, -L * 0.3 + i * L * 0.12], [0, 0, 0], false);
      }
      box(hull, matDark, [0.28, 0.16, 0.6], [side * (halfW - 0.48), 1.25, -L * 0.14], [0, 0, 0], false);
    }
    // Stowage.
    if (def.visual.style === "t34") {
      box(hull, matDark, [0.22, 0.22, 0.7], [side * (halfW + 0.03), 0.9, -L * 0.15]);
    }
  }

  // Hull -----------------------------------------------------------------
  box(hull, matBase, [W * 0.76, 0.56, L * 0.92], [0, 0.72, 0]);
  box(hull, matBase, [W * 0.84, 0.48, L * 0.63], [0, 1.12, -L * 0.09]);
  // Glacis.
  box(hull, matBase, [W * 0.8, 0.16, L * 0.33], [0, 1.07, L * 0.32], [0.53, 0, 0]);
  // Rear plate / engine deck.
  box(hull, matDark, [W * 0.79, 0.12, L * 0.24], [0, 1.27, -L * 0.32], [-0.08, 0, 0]);
  box(hull, matDark, [W * 0.7, 0.1, 0.3], [0, 0.94, -L * 0.64], [-0.45, 0, 0]);
  // Engine grilles.
  for (let i = -2; i <= 2; i++) {
    box(hull, matMetal, [0.05, 0.02, L * 0.17], [i * 0.28, 1.32, -L * 0.28], [0, 0, 0], false);
  }
  // Driver hatch / hull MG.
  cyl(hull, matDark, 0.21, 0.09, [-W * 0.24, 1.36, L * 0.21], [0, 0, 0], 12);
  cyl(hull, matMetal, 0.08, 0.5, [W * 0.28, 1.25, L * 0.35], [Math.PI / 2, 0, 0], 8);
  // Headlights.
  for (const side of [-1, 1]) {
    cyl(hull, matMetal, 0.09, 0.13, [side * W * 0.33, 1.22, L * 0.43], [Math.PI / 2, 0, 0], 8);
  }
  // Spare track links on glacis.
  for (let i = 0; i < 4; i++) {
    box(hull, matTrack, [0.33, 0.06, 0.12], [-W * 0.18 + i * 0.35, 1.16, L * 0.41], [0.53, 0, 0], false);
  }

  // Turret ---------------------------------------------------------------
  const turret = new THREE.Group();
  turret.position.set(0, H + 0.08, -L * 0.08);
  root.add(turret);

  const cast = def.visual.style === "t34";
  const tr = W * 0.31;
  const turretGeom = new THREE.CylinderGeometry(cast ? tr * 0.86 : tr * 0.94, tr, TH, cast ? 10 : 8);
  const turretMesh = add(turret, turretGeom, matBase, [0, TH / 2, 0], [0, cast ? Math.PI / 10 : 0, 0], def.visual.turretScale);
  turretMesh.castShadow = true;
  if (!cast) {
    box(turret, matBase, [W * 0.56, TH * 0.82, L * 0.28], [0, TH * 0.52, -L * 0.03]);
    box(turret, matDark, [W * 0.5, 0.08, L * 0.3], [0, TH * 0.96, -L * 0.08]);
  } else {
    // Rounded cast cheek plates.
    box(turret, matBase, [W * 0.5, TH * 0.7, L * 0.32], [0, TH * 0.45, -L * 0.02]);
  }
  if (def.visual.style === "99a") {
    // Wedge composite armour, sights and smoke launchers.
    for (const side of [-1, 1]) {
      box(turret, matBase, [W * 0.24, TH * 0.56, L * 0.26], [side * W * 0.17, TH * 0.5, L * 0.16], [0.08, side * 0.28, 0]);
      box(turret, matDark, [W * 0.22, 0.045, L * 0.17], [side * W * 0.17, TH * 0.76, L * 0.18], [0.08, side * 0.28, 0], false);
      for (let i = 0; i < 4; i++) {
        const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.3, 6), matDark);
        tube.rotation.set(0.5, side * 0.12, side * -0.55);
        tube.position.set(side * (W * 0.34), TH * 0.72, L * 0.05 - i * 0.13);
        turret.add(tube);
      }
      box(turret, matBase, [0.12, 0.12, 0.36], [side * W * 0.3, TH * 0.92, -L * 0.12], [0, 0, 0], false);
    }
    box(turret, matBase, [W * 0.3, TH * 0.35, L * 0.24], [0, TH * 0.82, L * 0.18], [0, 0, 0], false);
    // Commander panoramic sight.
    cyl(turret, matDark, 0.17, 0.18, [-W * 0.12, TH * 1.02, L * 0.08], [0, 0, 0], 8);
    box(turret, matMetal, [0.22, 0.14, 0.28], [-W * 0.12, TH * 1.12, L * 0.12], [0, 0, 0], false);
    // Remote weapon station.
    cyl(turret, matDark, 0.18, 0.08, [W * 0.08, TH * 1.02, -L * 0.05], [0, 0, 0], 8);
    box(turret, matMetal, [0.18, 0.12, 0.24], [W * 0.08, TH * 1.08, -L * 0.05], [0, 0, 0], false);
    // Digital-camo accent patches.
    for (let i = 0; i < 5; i++) {
      box(turret, matDark, [0.28, 0.015, 0.22], [-W * 0.25 + i * 0.25, TH * 0.985, -L * 0.2 + (i % 2) * 0.2], [0, 0, 0], false);
    }
  }
  // Turret rear bustle.
  box(turret, matDark, [W * 0.4, TH * 0.6, L * 0.26], [0, TH * 0.46, -L * 0.2]);
  // Mantlet.
  box(turret, matBase, [W * 0.28, TH * 0.62, 0.22], [0, TH * 0.5, L * 0.2]);
  // Commander cupola.
  cyl(turret, matBase, 0.25, 0.16, [W * 0.15, TH * 0.98, -L * 0.02], [0, 0, 0], 12);
  cyl(turret, matDark, 0.17, 0.05, [W * 0.15, TH * 1.06, -L * 0.02], [0, 0, 0], 12);
  // Loader hatch.
  cyl(turret, matDark, 0.2, 0.055, [-W * 0.16, TH * 0.94, -L * 0.04], [0, 0, 0], 12);
  // Antenna.
  add(turret, new THREE.CylinderGeometry(0.012, 0.006, 1.5, 4), matMetal, [W * 0.28, TH + 0.65, -L * 0.2]);
  // Turret number / stripe.
  box(turret, matDark, [W * 0.47, 0.08, 0.02], [0, TH * 0.72, L * 0.17], [0, 0, 0], false);

  // Gun ------------------------------------------------------------------
  const barrelPivot = new THREE.Group();
  barrelPivot.position.set(0, TH * 0.52, L * 0.22);
  turret.add(barrelPivot);

  const barrelLen = def.visual.style === "tiger" ? 5.2 : def.visual.style === "99a" ? 5.6 : 4.15;
  const barrelMat = matMetal;
  const barrel = new THREE.Group();
  barrelPivot.add(barrel);

  cyl(barrel, barrelMat, def.gun.caliber / 1000 * 0.67, barrelLen, [0, 0, barrelLen / 2 - 0.35], [Math.PI / 2, 0, 0], 12);
  // Reinforced base.
  cyl(barrel, barrelMat, 0.13, 0.75, [0, 0, 0.05], [Math.PI / 2, 0, 0], 12);
  if (def.visual.style === "tiger") {
    cyl(barrel, barrelMat, 0.16, 0.46, [0, 0, barrelLen - 0.36], [Math.PI / 2, 0, 0], 8);
    cyl(barrel, barrelMat, 0.12, 0.18, [0, 0, barrelLen - 0.08], [Math.PI / 2, 0, 0], 8);
  } else if (def.visual.style === "99a") {
    // Thermal sleeve, bore evacuator and muzzle brake.
    cyl(barrel, matDark, 0.115, 2.0, [0, 0, barrelLen * 0.55], [Math.PI / 2, 0, 0], 10);
    cyl(barrel, matBase, 0.15, 0.5, [0, 0, barrelLen * 0.42], [Math.PI / 2, 0, 0], 10);
    cyl(barrel, barrelMat, 0.17, 0.5, [0, 0, barrelLen - 0.42], [Math.PI / 2, 0, 0], 8);
    cyl(barrel, barrelMat, 0.1, 0.2, [0, 0, barrelLen - 0.05], [Math.PI / 2, 0, 0], 8);
  } else {
    cyl(barrel, barrelMat, 0.1, 0.26, [0, 0, barrelLen - 0.45], [Math.PI / 2, 0, 0], 8);
  }
  // Muzzle reference object.
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, barrelLen - 0.05);
  barrel.add(muzzle);

  // Coaxial MG.
  cyl(turret, matMetal, 0.035, 0.7, [W * 0.17, TH * 0.58, L * 0.32], [Math.PI / 2, 0, 0], 8);

  // Spare stowage & tools.
  for (const side of [-1, 1]) {
    box(turret, matDark, [0.18, 0.16, 0.5], [side * W * 0.26, TH * 0.98, -L * 0.16], [0, 0, 0], false);
  }

  root.userData.refs = { turret, barrelPivot, muzzle, barrel, hull };
  return root;
}

/* ------------------------------------------------------------------ */
/* Aircraft                                                            */
/* ------------------------------------------------------------------ */
function makeWingGeometry(spec, span, rootChord, tipChord, thickness, sweep = 0) {
  const shape = new THREE.Shape();
  const half = span / 2;
  const tipX = half;
  if (spec === "elliptical") {
    shape.moveTo(-tipX, tipChord * 0.12);
    shape.quadraticCurveTo(-half * 0.46, rootChord * 0.58, 0, rootChord * 0.56);
    shape.quadraticCurveTo(half * 0.46, rootChord * 0.58, tipX, tipChord * 0.12);
    shape.lineTo(tipX, -tipChord * 0.34);
    shape.quadraticCurveTo(half * 0.44, -rootChord * 0.6, 0, -rootChord * 0.58);
    shape.quadraticCurveTo(-half * 0.44, -rootChord * 0.6, -tipX, -tipChord * 0.34);
    shape.closePath();
  } else {
    shape.moveTo(-tipX, tipChord * 0.28);
    shape.lineTo(0, rootChord * 0.5);
    shape.lineTo(tipX, tipChord * 0.28 - sweep);
    shape.lineTo(tipX, -tipChord * 0.42 - sweep);
    shape.lineTo(0, -rootChord * 0.5);
    shape.lineTo(-tipX, -tipChord * 0.42);
    shape.closePath();
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelSize: 0.035,
    bevelThickness: 0.035,
    bevelSegments: 1,
    curveSegments: 8
  });
  geo.rotateX(Math.PI / 2);
  geo.translate(0, thickness / 2, 0);
  geo.computeVertexNormals();
  return geo;
}

function makeFinGeometry(height, rootChord, tipChord, sweep, thickness) {
  const shape = new THREE.Shape();
  shape.moveTo(-rootChord * 0.5, 0);
  shape.lineTo(rootChord * 0.5, 0);
  shape.lineTo(tipChord * 0.2 - sweep, height);
  shape.lineTo(-tipChord * 0.5 - sweep, height);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelSize: 0.025,
    bevelThickness: 0.025,
    bevelSegments: 1
  });
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function buildJetModel(def) {
  if (def.id === "j16") {
    const glb = buildJ16GLBModel();
    if (glb) return glb;
  }
  if (def.id === "j20") {
    const glb = buildJ20GLBModel();
    if (glb) return glb;
  }
  const p = def.plane;
  const v = def.visual;
  const root = new THREE.Group();
  root.name = def.id;

  const matBody = material(v.base, 0.46, 0.35);
  const matDark = material(v.accent, 0.55, 0.25);
  const matMetal = material(v.metal, 0.38, 0.55);
  const matGlass = new THREE.MeshPhysicalMaterial({
    color: 0x1b2b31, roughness: 0.12, metalness: 0.2,
    transparent: true, opacity: 0.72, side: THREE.DoubleSide
  });
  const matRubber = material(0x141513, 0.96, 0.02);

  // Main fuselage.
  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.55, 12.5, 12), matBody);
  fuselage.rotation.x = Math.PI / 2;
  fuselage.position.z = 0.3;
  fuselage.castShadow = true;
  root.add(fuselage);

  // Nose radome and pitot.
  const radome = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.78, 2.4, 12), matDark);
  radome.rotation.x = Math.PI / 2;
  radome.position.z = 6.75;
  root.add(radome);
  const noseTip = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.0, 12), matDark);
  noseTip.rotation.x = Math.PI / 2;
  noseTip.position.z = 8.35;
  root.add(noseTip);
  const pitot = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.6, 6), matMetal);
  pitot.rotation.x = Math.PI / 2;
  pitot.position.z = 9.2;
  root.add(pitot);

  // Twin engine nacelles.
  const afterburners = [];
  for (const side of [-1, 1]) {
    const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.5, 4.6, 10), matBody);
    nacelle.rotation.x = Math.PI / 2;
    nacelle.position.set(side * 1.18, -0.25, -3.4);
    nacelle.castShadow = true;
    root.add(nacelle);
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.34, 0.5, 10), matMetal);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(side * 1.18, -0.25, -5.85);
    root.add(nozzle);
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.3, 1.8, 8),
      new THREE.MeshBasicMaterial({
        color: 0xffa24a, transparent: true, opacity: 0.0,
        blending: THREE.AdditiveBlending, depthWrite: false
      })
    );
    flame.rotation.x = -Math.PI / 2;
    flame.position.set(side * 1.18, -0.25, -6.8);
    root.add(flame);
    afterburners.push(flame);
  }

  // Wings and LERX.
  const wing = new THREE.Mesh(
    makeWingGeometry("straight", p.wingspan, 3.8, 1.0, 0.13, 3.05),
    matBody
  );
  wing.position.set(0, -0.16, -0.6);
  wing.castShadow = true;
  root.add(wing);
  for (const side of [-1, 1]) {
    box(root, matBody, [2.4, 0.1, 0.85], [side * 1.8, -0.08, 2.35], [0, side * -0.42, 0]);
    box(root, matDark, [0.1, 0.06, 0.7], [side * 1.25, -0.04, 2.15], [0, 0, 0], false);
  }

  // Tailplane.
  const tailplane = new THREE.Mesh(
    makeWingGeometry("straight", 6.2, 1.9, 0.62, 0.09, 0.9),
    matBody
  );
  tailplane.position.set(0, -0.05, -5.0);
  root.add(tailplane);

  // Twin canted vertical tails.
  for (const side of [-1, 1]) {
    const fin = new THREE.Mesh(makeFinGeometry(2.25, 2.3, 0.7, 1.0, 0.09), matBody);
    fin.position.set(side * 1.28, 0.1, -5.2);
    fin.rotation.z = side * -0.14;
    fin.castShadow = true;
    root.add(fin);
    const rudder = new THREE.Mesh(makeFinGeometry(1.7, 0.8, 0.42, 0.15, 0.05), matDark);
    rudder.position.set(side * 1.34, 0.18, -5.85);
    rudder.rotation.z = side * -0.14;
    root.add(rudder);
  }

  // Canopy (tandem two-seat).
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), matGlass);
  canopy.scale.set(0.58, 0.36, 2.05);
  canopy.position.set(0, 0.66, 2.55);
  root.add(canopy);
  const canopyFrame = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.018, 6, 16, Math.PI), matMetal);
  canopyFrame.rotation.y = Math.PI / 2;
  canopyFrame.position.set(0, 0.9, 2.55);
  canopyFrame.scale.z = 1.0;
  root.add(canopyFrame);

  // Intakes / LERX underside.
  for (const side of [-1, 1]) {
    box(root, matDark, [0.55, 0.38, 2.1], [side * 0.88, -0.45, 2.25], [0, side * 0.12, 0]);
    box(root, matMetal, [0.46, 0.12, 0.4], [side * 0.88, -0.5, 3.1], [0, 0, 0], false);
  }

  // Wing pylons, missiles and bombs.
  const missiles = [];
  const missilePositions = [
    [-4.7, -0.35, -0.2], [-2.7, -0.35, -0.1], [2.7, -0.35, -0.1], [4.7, -0.35, -0.2],
    [-3.6, -0.55, -0.9], [3.6, -0.55, -0.9]
  ];
  for (const [x, y, z] of missilePositions) {
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.22, 0.8), matMetal);
    pylon.position.set(x, y + 0.16, z);
    root.add(pylon);
    const missile = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 2.6, 6), material(0xbfc4b2, 0.5, 0.3));
    body.rotation.x = Math.PI / 2;
    missile.add(body);
    const seeker = new THREE.Mesh(new THREE.SphereGeometry(0.09, 6, 4), matDark);
    seeker.position.z = 1.32;
    missile.add(seeker);
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.02, 0.32), matDark);
      fin.position.z = -0.85;
      fin.rotation.z = i * Math.PI / 2;
      missile.add(fin);
    }
    missile.position.set(x, y + 0.04, z);
    root.add(missile);
    missiles.push(missile);
  }

  const bombs = [];
  for (const side of [-1, 1]) {
    const bomb = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.22, 1.0, 8), material(0x4a4a3e, 0.9, 0.1));
    body.rotation.x = Math.PI / 2;
    bomb.add(body);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.03, 0.34), matDark);
    fin.position.z = -0.5;
    bomb.add(fin);
    bomb.position.set(side * 1.15, -0.75, 0.8);
    root.add(bomb);
    bombs.push(bomb);
  }

  // Small red markings on the wings.
  for (const side of [-1, 1]) {
    const star = new THREE.Mesh(new THREE.CircleGeometry(0.25, 5), new THREE.MeshBasicMaterial({ color: 0xb53f32, side: THREE.DoubleSide }));
    star.rotation.x = -Math.PI / 2;
    star.position.set(side * 5.2, -0.285, -0.6);
    root.add(star);
  }

  // Gun barrels at the wing roots.
  for (const side of [-1, 1]) {
    const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.2, 6), matMetal);
    gun.rotation.x = Math.PI / 2;
    gun.position.set(side * 1.5, -0.3, 1.3);
    root.add(gun);
  }

  root.userData.refs = {
    propGroup: null,
    blur: null,
    bombs,
    missiles,
    afterburners
  };
  root.traverse(o => {
    if (o.material && o.material.emissive && o.material !== matGlass) {
      o.material.emissive.setHex(0x0a0c0a);
      o.material.emissiveIntensity = 0.7;
    }
  });
  return root;
}

export function buildPlaneModel(def, options = {}) {
  if (!options.procedural && hasWTModel(def.id)) return buildWTModel(def.id);
  if (def.visual.style === "j16" || def.visual.style === "j20") return buildJetModel(def);
  const p = def.plane;
  const v = def.visual;
  const root = new THREE.Group();
  root.name = def.id;

  const matBody = material(v.base, 0.5, 0.24);
  const matDark = material(v.accent, 0.56, 0.2);
  const matMetal = material(v.metal, 0.45, 0.38);
  matBody.emissive.setHex(0x161813);
  matBody.emissiveIntensity = 0.85;
  matDark.emissive.setHex(0x080907);
  matDark.emissiveIntensity = 0.8;
  matMetal.emissive.setHex(0x050605);
  const matGlass = new THREE.MeshPhysicalMaterial({
    color: 0x203137, roughness: 0.18, metalness: 0.1,
    transparent: true, opacity: 0.72, side: THREE.DoubleSide
  });
  const matRubber = material(0x161715, 0.96, 0.02);

  // Fuselage.
  const fus = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.58, 6.8, 12, 1, false), matBody);
  fus.rotation.x = Math.PI / 2;
  fus.position.z = 0.2;
  fus.castShadow = true;
  root.add(fus);

  // Nose & tail cone.
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.42, 1.2, 12), matBody);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 4.02;
  root.add(nose);
  const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.8, 12), matDark);
  spinner.rotation.x = Math.PI / 2;
  spinner.position.z = 4.82;
  spinner.castShadow = true;
  root.add(spinner);

  const tailCone = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.34, 1.4, 10), matBody);
  tailCone.rotation.x = Math.PI / 2;
  tailCone.position.z = -3.9;
  root.add(tailCone);

  // Wing.
  const wingSpec = v.style === "p51" ? "elliptical" : "straight";
  const wing = new THREE.Mesh(
    makeWingGeometry(wingSpec, p.wingspan, 1.12, v.style === "p51" ? 0.42 : 0.58, 0.11, v.style === "p51" ? 0.34 : 0.7),
    matBody
  );
  wing.position.set(0, -0.24, -0.1);
  wing.castShadow = true;
  root.add(wing);

  // Wing root fairings.
  for (const side of [-1, 1]) {
    box(root, matBody, [1.5, 0.16, 1.1], [side * 0.9, -0.2, -0.1], [0, 0, side * -0.02]);
  }

  // Tailplane.
  const tailplane = new THREE.Mesh(makeWingGeometry("straight", p.wingspan * 0.34, 0.55, 0.26, 0.08, 0.18), matBody);
  tailplane.position.set(0, 0.05, -3.35);
  root.add(tailplane);

  // Vertical fin.
  const fin = new THREE.Mesh(makeFinGeometry(1.45, 1.15, 0.42, 0.45, 0.09), matBody);
  fin.position.set(0, 0.12, -3.72);
  fin.castShadow = true;
  root.add(fin);
  // Rudder.
  const rudder = new THREE.Mesh(makeFinGeometry(1.15, 0.5, 0.35, 0.1, 0.05), matDark);
  rudder.position.set(0, 0.17, -4.2);
  root.add(rudder);

  // Cockpit canopy.
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), matGlass);
  canopy.scale.set(0.45, 0.38, 1.0);
  canopy.position.set(0, 0.43, 0.25);
  root.add(canopy);
  // Canopy frame.
  for (let i = -1; i <= 1; i++) {
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.018, 6, 16, Math.PI), matMetal);
    frame.rotation.y = Math.PI / 2;
    frame.position.set(0, 0.55, 0.25 + i * 0.42);
    root.add(frame);
  }

  // Propeller.
  const propGroup = new THREE.Group();
  propGroup.position.z = 5.18;
  root.add(propGroup);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.24, 8), matMetal);
  hub.rotation.x = Math.PI / 2;
  propGroup.add(hub);
  for (let i = 0; i < 3; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.0, 0.04), matRubber);
    blade.position.y = 0;
    blade.rotation.z = (i / 3) * Math.PI * 2;
    propGroup.add(blade);
  }
  const blur = new THREE.Mesh(
    new THREE.CircleGeometry(1.05, 32),
    new THREE.MeshBasicMaterial({ color: 0x90917f, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })
  );
  blur.position.z = 0.01;
  propGroup.add(blur);

  // Exhausts.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.22, 6), matMetal);
      ex.rotation.x = Math.PI / 2;
      ex.position.set(side * 0.4, 0.08, 2.5 + i * 0.42);
      root.add(ex);
    }
  }

  // Radiator / belly scoop.
  box(root, matMetal, [0.55, 0.26, 1.25], [0, -0.42, 0.0]);
  box(root, matDark, [0.4, 0.1, 0.9], [0, -0.57, -0.05]);

  // Wing guns.
  for (const side of [-1, 1]) {
    for (let i = 0; i < (v.style === "p51" ? 3 : 1); i++) {
      const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.9, 6), matMetal);
      gun.rotation.x = Math.PI / 2;
      gun.position.set(side * (1.2 + i * 0.32), -0.16, 0.7);
      root.add(gun);
    }
  }

  // Bomb pylons.
  const bombObjects = [];
  const bombCount = p.bombs;
  for (let i = 0; i < bombCount; i++) {
    const side = bombCount === 1 ? 1 : (i === 0 ? -1 : 1);
    const bomb = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.9, 8), material(0x4b4a3d, 0.9, 0.1));
    body.rotation.x = Math.PI / 2;
    bomb.add(body);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.02, 0.3), matDark);
    fin.position.z = -0.5;
    bomb.add(fin);
    bomb.position.set(side * 1.7, -0.5, -0.05);
    root.add(bomb);
    bombObjects.push(bomb);
  }

  // Landing gear (retracted fairings).
  for (const side of [-1, 1]) {
    box(root, matBody, [0.12, 0.16, 1.2], [side * 1.0, -0.3, 0.4]);
  }
  const tailWheel = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 8), matRubber);
  tailWheel.rotation.z = Math.PI / 2;
  tailWheel.position.set(0, -0.3, -3.4);
  root.add(tailWheel);

  // Accent stripe on the nose.
  const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.425, 0.425, 0.28, 12, 1, true), matDark);
  stripe.rotation.x = Math.PI / 2;
  stripe.position.z = 3.55;
  root.add(stripe);

  root.userData.refs = { propGroup, blur, bombs: bombObjects, wing };
  return root;
}

export function buildAwacsModel(def) {
  const root = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xa9b2b6, roughness: 0.62, metalness: 0.25 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x272d31, roughness: 0.8 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x18262e, roughness: 0.3, metalness: 0.5 });

  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.1, 30, 16), bodyMat);
  fuselage.rotation.x = Math.PI / 2;
  root.add(fuselage);

  const nose = new THREE.Mesh(new THREE.ConeGeometry(2.1, 7, 16), bodyMat);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 18.5;
  root.add(nose);

  const tailCone = new THREE.Mesh(new THREE.ConeGeometry(2.1, 8, 16), bodyMat);
  tailCone.rotation.x = -Math.PI / 2;
  tailCone.position.z = -19;
  root.add(tailCone);

  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.2, 4.2), glassMat);
  cockpit.position.set(0, 1.55, 15.2);
  root.add(cockpit);

  const wing = new THREE.Mesh(new THREE.BoxGeometry(46, 0.7, 7.2), bodyMat);
  wing.position.set(0, 0.4, 1.5);
  root.add(wing);

  const hStab = new THREE.Mesh(new THREE.BoxGeometry(17, 0.5, 3.2), bodyMat);
  hStab.position.set(0, 0.5, -15.5);
  root.add(hStab);

  for (const side of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.6, 5.2, 3.4), bodyMat);
    fin.position.set(side * 1.6, 3.4, -16.5);
    fin.rotation.z = side * 0.22;
    root.add(fin);
  }

  // Rotating rotodome.
  const pylon = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.2, 3.2), darkMat);
  pylon.position.set(0, 3.0, 4);
  root.add(pylon);
  const dish = new THREE.Group();
  const dome = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.8, 1.1, 24), bodyMat);
  dome.position.y = 4.6;
  dish.add(dome);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(4.82, 4.82, 0.22, 24), darkMat);
  band.position.y = 4.6;
  dish.add(band);
  root.add(dish);

  for (const side of [-1, 1]) {
    for (const zz of [4.5, -2.5]) {
      const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 4.6, 10), darkMat);
      engine.rotation.x = Math.PI / 2;
      engine.position.set(side * 9.5, -0.9, zz);
      root.add(engine);
    }
  }

  root.traverse(o => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });
  root.userData.radarDish = dish;
  root.userData.refs = {
    turret: new THREE.Group(),
    barrelPivot: new THREE.Group(),
    barrel: new THREE.Group(),
    muzzle: new THREE.Object3D(),
    hull: root
  };
  return root;
}

export function buildVehicleModel(def, options = {}) {
  if (def.type === "awacs") return buildAwacsModel(def);
  if (def.type === "plane") return buildPlaneModel(def, options);
  return buildTankModel(def);
}
