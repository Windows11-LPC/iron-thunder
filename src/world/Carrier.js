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
  // A genuinely tileable wave field. The old diagonal gradient produced
  // visible square tiles when viewed low over the water from external cameras.
  const img = g.createImageData(256, 256);
  const TAU = Math.PI * 2;
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const u = x / 256, v = y / 256;
      const w1 = Math.sin(TAU * (u * 7 + v * 5 + 0.1)) * 0.42;
      const w2 = Math.sin(TAU * (u * 13 - v * 9 + 0.27)) * 0.27;
      const w3 = Math.sin(TAU * (u * 23 + v * 17 + 0.41)) * 0.16;
      const crest = Math.pow(Math.max(0, w1 + w2 * 0.75 + w3 * 0.5), 2.1);
      const idx = (y * 256 + x) * 4;
      img.data[idx] = 8 + crest * 12;
      img.data[idx + 1] = 50 + crest * 30;
      img.data[idx + 2] = 72 + crest * 34;
      img.data[idx + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  for (let i = 0; i < 90; i++) {
    const y = rng() * 256, x = rng() * 256, len = 12 + rng() * 48;
    g.strokeStyle = `rgba(${110 + rng() * 55},${170 + rng() * 55},${190 + rng() * 50},${0.035 + rng() * 0.08})`;
    g.lineWidth = 0.7 + rng() * 1.6;
    const cy = y - 2 - rng() * 3;
    for (const ox of [-256, 0, 256]) {
      for (const oy of [-256, 0, 256]) {
        g.beginPath();
        g.moveTo(x + ox, y + oy);
        g.quadraticCurveTo(x + ox + len * 0.5, cy + oy, x + ox + len, y + oy);
        g.stroke();
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(260, 260);
  tex.anisotropy = 8;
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

function addCylinderBetween(parent, mat, a, b, radius, shadow = true) {
  const delta = new THREE.Vector3().subVectors(b, a);
  const len = delta.length();
  if (len < 1e-4) return null;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 8), mat);
  mesh.position.copy(a).addScaledVector(delta, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/* A JBD panel hinged on the deck behind the launch position. The panel
 * rotates about its deck hinge so its face redirects jet exhaust upward. */
function addDeflector(parent, mats, cx, hingeZ, width) {
  const height = 4.8;
  const angle = 0.78;
  const pivot = new THREE.Group();
  pivot.name = "jet-blast-deflector";
  pivot.position.set(cx, 16.04, hingeZ);
  pivot.rotation.x = -angle;
  const panel = new THREE.Mesh(new THREE.BoxGeometry(width, height, 0.18), mats.panel);
  panel.position.y = height / 2;
  panel.castShadow = true;
  panel.receiveShadow = true;
  pivot.add(panel);
  for (const y of [0.38, height - 0.26]) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(width - 0.08, 0.16, 0.26), mats.edge);
    rib.position.set(0, y, 0.02);
    rib.castShadow = true;
    pivot.add(rib);
  }
  for (const x of [-width * 0.25, 0, width * 0.25]) {
    const seam = new THREE.Mesh(new THREE.BoxGeometry(0.1, height - 0.25, 0.2), mats.edge);
    seam.position.set(x, height / 2, 0.025);
    pivot.add(seam);
  }
  // Alternating yellow/black hazard blocks along the top of the front face.
  for (let i = 0; i < 10; i++) {
    if (i % 2) continue;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(width / 11, 0.3, 0.035), mats.yellow);
    stripe.position.set(-width * 0.45 + i * (width * 0.1), height - 0.62, 0.115);
    pivot.add(stripe);
  }
  parent.add(pivot);
  const hinge = new THREE.Mesh(new THREE.BoxGeometry(width + 0.3, 0.24, 0.5), mats.edge);
  hinge.position.set(cx, 16.12, hingeZ + 0.04);
  hinge.castShadow = true;
  parent.add(hinge);
  // Two hydraulic struts run from the deck behind the hinge to the back face.
  const cos = Math.cos(angle), sin = Math.sin(angle);
  for (const side of [-0.3, 0.3]) {
    const top = new THREE.Vector3(
      cx + width * side,
      16.04 + height * 0.64 * cos,
      hingeZ - height * 0.64 * sin - 0.12
    );
    const anchor = new THREE.Vector3(cx + width * side, 16.12, hingeZ - 5.4);
    addCylinderBetween(parent, mats.strut, anchor, top, 0.095);
  }
  return pivot;
}

function crewFigure(parent, mats, spec) {
  const { x, z, facing = 0, vest = 0xf2c230, helmet = 0xf3f0e6, pose = "stand", role = "甲板人员" } = spec;
  const g = new THREE.Group();
  g.name = "deck-crew";
  g.userData.crewRole = role;
  g.position.set(x, 16.035, z);
  g.rotation.y = facing;
  const vestMat = mats.vest(vest);
  const helmetMat = mats.helmet(helmet);
  const add = (mesh, shadow = true) => {
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };
  for (const side of [-1, 1]) {
    const leg = add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.72, 0.2), mats.pants));
    leg.position.set(side * 0.125, 0.46, 0);
    const boot = add(new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.14, 0.32), mats.boots));
    boot.position.set(side * 0.125, 0.07, 0.055);
  }
  const hips = add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.26), mats.pants));
  hips.position.y = 0.86;
  const torso = add(new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.58, 0.28), vestMat));
  torso.position.y = 1.18;
  for (const y of [1.05, 1.3]) {
    const band = add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.035, 0.3), mats.stripe), false);
    band.position.y = y;
  }
  const frontBand = add(new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.015), mats.stripe), false);
  frontBand.position.set(0, 1.18, 0.148);
  const neck = add(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.09, 8), mats.skin), false);
  neck.position.y = 1.5;
  const head = add(new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 8), mats.skin));
  head.position.y = 1.61;
  const helmetMesh = add(new THREE.Mesh(
    new THREE.SphereGeometry(0.155, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.56),
    helmetMat
  ), false);
  helmetMesh.position.y = 1.63;
  for (const side of [-1, 1]) {
    const ear = add(new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.13, 0.14), mats.dark), false);
    ear.position.set(side * 0.145, 1.59, 0);
  }
  const makeArm = side => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.315, 1.38, 0);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.075, 0.56, 7), vestMat);
    arm.position.y = -0.28;
    arm.castShadow = true;
    pivot.add(arm);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.07, 7, 5), mats.skin);
    hand.position.y = -0.58;
    hand.castShadow = true;
    pivot.add(hand);
    g.add(pivot);
    return pivot;
  };
  const armL = makeArm(-1), armR = makeArm(1);
  armL.rotation.z = -0.07;
  armR.rotation.z = 0.07;
  if (pose === "marshall") {
    armR.rotation.z = Math.PI * 0.94;
    armL.rotation.z = -Math.PI * 0.48;
  } else if (pose === "signal") {
    armR.rotation.z = Math.PI * 0.82;
    armL.rotation.z = -Math.PI * 0.12;
  }
  parent.add(g);
  return { group: g, armL, armR, baseL: armL.rotation.z, baseR: armR.rotation.z, pose };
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

  // Raised jet blast deflectors directly behind the launch start (runway
  // begins at local z=-140, aircraft tail around -150).
  const jbdMats = {
    panel: new THREE.MeshStandardMaterial({ color: 0x465258, roughness: 0.58, metalness: 0.5 }),
    edge: hullDark,
    yellow,
    strut: metal
  };
  const jbdPanels = [
    addDeflector(root, jbdMats, -10.5, -153.5, 8.9),
    addDeflector(root, jbdMats, -1.5, -153.5, 8.9)
  ];

  // Deck crew: colour-coded float coats, helmets and reflective bands.
  // They stand outside the runway and form a small launch crew around the
  // deflectors, the island and the port-side walkway.
  const vestMats = new Map(), helmetMats = new Map();
  const crewMats = {
    dark: new THREE.MeshStandardMaterial({ color: 0x14181a, roughness: 0.85 }),
    pants: new THREE.MeshStandardMaterial({ color: 0x1e2a33, roughness: 0.96 }),
    boots: new THREE.MeshStandardMaterial({ color: 0x101214, roughness: 0.9 }),
    skin: new THREE.MeshStandardMaterial({ color: 0xb98263, roughness: 0.9 }),
    stripe: new THREE.MeshStandardMaterial({ color: 0xe2e7e0, roughness: 0.45, metalness: 0.2 }),
    vest: color => {
      if (!vestMats.has(color)) vestMats.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.72 }));
      return vestMats.get(color);
    },
    helmet: color => {
      if (!helmetMats.has(color)) helmetMats.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 }));
      return helmetMats.get(color);
    }
  };
  const crewSpecs = [
    { x: 10.4, z: -130.5, facing: "plane", vest: 0xf2c230, helmet: 0xf3f0e6, pose: "marshall", role: "弹射指挥官" },
    { x: 8.0, z: -151.5, facing: "plane", vest: 0xe07a2e, helmet: 0xe7c84a, pose: "signal", role: "挡焰板操作员" },
    { x: 12.4, z: -111, facing: -Math.PI / 2, vest: 0x3fa45b, helmet: 0xf3f0e6, pose: "stand", role: "甲板机械员" },
    { x: 9.2, z: -84, facing: -Math.PI / 2, vest: 0x3a78c2, helmet: 0x3a78c2, pose: "stand", role: "系留作业员" },
    { x: 13.4, z: -36, facing: -Math.PI / 2, vest: 0xe8e6dc, helmet: 0xe8e6dc, pose: "stand", role: "安全观察员" },
    { x: -26.5, z: -118, facing: Math.PI / 2, vest: 0x3fa45b, helmet: 0xe7c84a, pose: "stand", role: "甲板机械员" },
    { x: -29, z: -72, facing: Math.PI / 2, vest: 0x8b5fbf, helmet: 0xf3f0e6, pose: "stand", role: "燃油保障员" },
    { x: -24, z: -18, facing: Math.PI / 2, vest: 0xc84b3e, helmet: 0xc84b3e, pose: "stand", role: "军械员" },
    { x: 12, z: 28, facing: -Math.PI / 2, vest: 0x3a78c2, helmet: 0xe7c84a, pose: "stand", role: "甲板引导员" },
    { x: -28.5, z: 44, facing: Math.PI / 2, vest: 0xf2c230, helmet: 0xf3f0e6, pose: "stand", role: "甲板军官" }
  ];
  const animated = [];
  for (const spec of crewSpecs) {
    if (spec.facing === "plane") spec.facing = Math.atan2(-6 - spec.x, -140 - spec.z);
    const fig = crewFigure(root, crewMats, spec);
    fig.group.userData.crewRole = spec.role;
    if (spec.pose === "marshall" || spec.pose === "signal") {
      animated.push({
        ...fig,
        phase: animated.length * 1.7,
        amp: spec.pose === "marshall" ? 0.22 : 0.12
      });
    }
  }

  return {
    ...CARRIER,
    root,
    jbdPanels,
    crewCount: crewSpecs.length,
    update(time) {
      for (const c of animated) {
        c.armR.rotation.z = c.baseR + Math.sin(time * 5.2 + c.phase) * c.amp;
        c.armL.rotation.z = c.baseL + Math.sin(time * 5.2 + c.phase + 1.25) * 0.07;
      }
    }
  };
}
