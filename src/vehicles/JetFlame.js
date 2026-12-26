import * as THREE from "three";

/* Shared afterburner plume for the imported jets (J-16 / J-20). */

export const AB_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// A jet plume is a long cylinder that fades out, not a hard cone: alpha falls
// off along the length, the colour cools from blue-white at the nozzle to
// orange/red in the tail, and the rim stays soft.
export const AB_FRAG = `
  uniform float uIntensity;
  uniform float uTime;
  uniform float uBoost;
  uniform vec3 uWarm;
  uniform vec3 uHot;
  uniform vec3 uWarmTail;
  uniform vec3 uCoolTail;
  uniform float uBlue;
  varying vec2 vUv;

  void main() {
    float t = clamp(vUv.y, 0.0, 1.0);
    // Nozzle: white-blue (boost) or bright amber (military); mid: orange;
    // tail: dark ember.  Fixed stops keep the plume reading as fire instead
    // of washing out to grey when the colours are mixed.
    vec3 hotWarm = mix(vec3(1.0, 0.72, 0.30), vec3(1.0, 0.86, 0.62), uBoost);
    vec3 midWarm = vec3(1.0, 0.40, 0.07);
    vec3 emberWarm = vec3(0.26, 0.035, 0.01);
    // Blue afterburner (J-20): white-cyan core -> electric blue -> deep blue tail.
    vec3 hotBlue = mix(vec3(0.62, 0.82, 1.0), vec3(0.86, 0.95, 1.0), uBoost);
    vec3 midBlue = vec3(0.20, 0.48, 1.0);
    vec3 emberBlue = vec3(0.04, 0.11, 0.42);
    vec3 hot = mix(hotWarm, hotBlue, uBlue);
    vec3 mid = mix(midWarm, midBlue, uBlue);
    vec3 ember = mix(emberWarm, emberBlue, uBlue);
    vec3 col = mix(hot, mid, smoothstep(0.02, 0.32, t));
    col = mix(col, ember, smoothstep(0.34, 1.0, t));
    float fade = pow(1.0 - t, 1.3);
    float flicker = 0.9 + 0.1 * sin(t * 34.0 - uTime * 27.0 + vUv.x * 6.28);
    float a = fade * uIntensity * flicker;
    gl_FragColor = vec4(col, a);
  }
`;

export function createAfterburner(nozzle, opts = {}) {
  const blue = !!opts.blue;
  // Nozzle radius drives every piece of the rig so the glow disc never pokes
  // through the airframe (J-20 nozzle r≈0.27 m, J-16 r≈0.55 m).
  const R = opts.radius || 0.3;
  const group = new THREE.Group();
  group.name = "j16-afterburner";
  group.userData.afterburner = true;
  group.position.set(nozzle.x, nozzle.y, nozzle.z);

  const uniforms = {
    uIntensity: { value: 0.2 },
    uTime: { value: 0 },
    uBoost: { value: 0 },
    uWarm: { value: new THREE.Color(0xffb44e) },
    uHot: { value: new THREE.Color(0x6ab8ff) },
    uWarmTail: { value: new THREE.Color(0x8a1e08) },
    uCoolTail: { value: new THREE.Color(0xff6a1e) },
    uBlue: { value: blue ? 1 : 0 }
  };
  const shellMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: AB_VERT,
    fragmentShader: AB_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  // Cylinder axis: +Y is the tail after the -90° rotation, so the wide end
  // points aft and the nozzle-sized end stays at the lip.
  const shell = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 1.25, R, 1, 20, 1, true),
    shellMat
  );
  shell.name = "j16-ab-shell";
  shell.rotation.x = -Math.PI / 2;
  shell.position.z = -0.5;
  shell.frustumCulled = false;
  group.add(shell);

  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xcfe8ff,
    transparent: true,
    opacity: 0.0,
    blending: THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const core = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.6, R * 0.45, 0.34, 14, 1, true), coreMat);
  core.name = "j16-ab-core";
  core.rotation.x = -Math.PI / 2;
  core.position.z = -0.17;
  core.frustumCulled = false;
  group.add(core);

  // Nozzle glow disc.
  const glowMat = new THREE.MeshBasicMaterial({
    color: blue ? 0x8fc6ff : 0xffb066,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const glow = new THREE.Mesh(new THREE.CircleGeometry(R * 0.95, 20), glowMat);
  glow.name = "j16-ab-glow";
  glow.position.z = -0.04;
  group.add(glow);

  // Shock diamonds (Mach rings), placed as fractions of the plume length so
  // they stay inside the flame when the plume stretches with boost.
  const rings = new THREE.Group();
  rings.name = "j16-ab-rings";
  rings.visible = false;
  for (let i = 0; i < 4; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: blue ? (i % 2 === 0 ? 0xd6e8ff : 0x7fb6ff) : (i % 2 === 0 ? 0xa8d8ff : 0xffa25a),
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(R * (0.6 - i * 0.05), R * 0.04, 6, 22), mat);
    ring.position.z = -(0.06 + i * 0.06);
    rings.add(ring);
  }
  group.add(rings);

  return { group, shell, core, glow, rings, uniforms };
}


/**
 * Shared afterburner rig for every jet model: given nozzle lip positions in
 * model-root space, create the twin plumes (blue or warm) and attach them.
 * Jet models only need to measure their nozzle centres; flame construction,
 * shadows and colours live here.
 */
export function installAfterburners(root, nozzles, opts = {}) {
  const blue = opts.blue !== false;
  for (const nozzle of nozzles) {
    const ab = createAfterburner(nozzle, { blue, radius: nozzle.radius ?? opts.radius });
    ab.group.traverse(o => {
      o.castShadow = false;
      o.receiveShadow = false;
    });
    root.add(ab.group);
  }
}
