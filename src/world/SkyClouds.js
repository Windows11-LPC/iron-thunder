import * as THREE from "three";

/*
 * SkyClouds.js — a self-contained volumetric cloud deck for the flight game.
 *
 * A single huge horizontal plane sits at the base of the cloud slab (y = 900 m,
 * 280 m thick) and follows the camera horizontally.  Every fragment casts a
 * ray from the camera through the plane and raymarches the slab (24 steps)
 * through animated 3D value-noise fBm: a 2D coverage field decides where the
 * cumulus banks live, a rotated 3D billow field carves their tops and holes,
 * and a cheap two-tap sun march gives warm-white lit rims and cool blue-grey
 * shadowed bases.  The result is alpha-blended over the existing gradient
 * sky / fog, with a soft horizon and distance fade so the deck dissolves into
 * haze instead of ending at a hard edge.
 *
 * One draw call, no external textures or update-loop hooks: the uniforms and
 * the camera-follow offset are refreshed from the mesh's onBeforeRender.
 *
 * Usage:
 *   import { addSkyClouds } from "./SkyClouds.js";
 *   addSkyClouds(scene);         // after the world (sky, fog, terrain) exists
 */

const CLOUD_BASE_Y = 900;
const CLOUD_THICKNESS = 320;
const CLOUD_LAYER_SIZE = 18000;
const CLOUD_STEPS = 28;
const CLOUD_MAX_PATH = 2600;

const VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorld;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorld = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  varying vec3 vWorld;

  uniform float uTime;
  uniform float uBase;
  uniform float uThickness;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform vec3 uShadeCol;
  uniform vec3 uGlowCol;

  // Density shape: g = cov * 0.56 + billow * 0.48 - 0.42 * heightFraction.
  // Empirically tuned for roughly 40-47% cloudy sky directions.
  const float SHAPE_LO = 0.548;
  const float SHAPE_HI = 0.628;
  const float SHAPE_H = 0.42;
  const float EXTINCTION = 0.100;

  // ---------------------------------------------------------------- hashing

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float hash13(vec3 p3) {
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.zyx + 31.32);
    return fract((p3.x + p3.y) * p3.z);
  }

  float vnoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float vnoise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);

    float n000 = hash13(i);
    float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash13(i + vec3(1.0, 1.0, 1.0));

    float a = mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y);
    float b = mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y);
    return mix(a, b, u.z);
  }

  // Large cloud-bank coverage: three 2D octaves (2.6 km / 1.3 km / 640 m).
  float fbm2(vec2 p) {
    float f = 0.55 * vnoise2(p);
    p = p * 2.07 + vec2(13.7, 7.1);
    f += 0.30 * vnoise2(p);
    p = p * 2.01 + vec2(3.1, 17.3);
    f += 0.15 * vnoise2(p);
    return f;
  }

  // Billows: four 3D octaves (740 / 370 / 180 / 90 m), mean ~0.5.  The
  // high-frequency octaves carry proportionally more weight than a textbook
  // fBm so the cumulus tops stay crisp and lumpy instead of turning to mush.
  float fbm3(vec3 p) {
    float f = 0.38 * vnoise3(p);
    p = p * 2.03 + vec3(13.7, 7.1, 4.3);
    f += 0.28 * vnoise3(p);
    p = p * 2.01 + vec3(3.1, 17.3, 9.7);
    f += 0.20 * vnoise3(p);
    p = p * 2.02 + vec3(7.9, 2.3, 15.1);
    f += 0.14 * vnoise3(p);
    return f;
  }

  // Two-octave version for the sun-shadow taps (keeps lighting affordable).
  float fbm3Low(vec3 p) {
    float f = 0.64 * vnoise3(p);
    p = p * 2.03 + vec3(13.7, 7.1, 4.3);
    f += 0.36 * vnoise3(p);
    return f;
  }

  // ------------------------------------------------------------------ field

  // Slow wind drift + a gentle vertical morph so the deck evolves over time.
  vec3 windPos(vec3 p) {
    return vec3(p.x + uTime * 5.2, p.y + uTime * 0.42, p.z + uTime * 2.6);
  }

  float coverageAt(vec3 q) {
    return fbm2(q.xz * 0.00036 + vec2(4.3, 1.9));
  }

  // Anisotropic, rotated coordinates: ~740 m wide billows, ~165 m tall lobes,
  // with four octaves taking the detail down to ~90 m.
  vec3 billowCoord(vec3 q) {
    vec2 r = vec2(0.8253 * q.x - 0.5646 * q.z, 0.5646 * q.x + 0.8253 * q.z);
    return vec3(r.x * 0.00135, q.y * 0.0060, r.y * 0.00135);
  }

  float shapeField(vec3 q, float hf, float cov, float billow) {
    return cov * 0.56 + billow * 0.48 - SHAPE_H * hf;
  }

  float densityFromShape(float g, float hf) {
    float d = smoothstep(SHAPE_LO, SHAPE_HI, g);
    // Soft, flat-ish cumulus bases (first ~15 m fade out).
    d *= smoothstep(0.0, 0.055, hf);
    return d;
  }

  void main() {
    vec3 ro = cameraPosition;
    vec3 rd = normalize(vWorld - ro);

    // The plane is the slab base, above the camera.  Sky rays only.
    float baseDelta = uBase - ro.y;
    if (baseDelta <= 0.0 || rd.y <= 0.004) discard;

    float tBase = baseDelta / rd.y;

    // Slab chord. Grazing rays are capped and handled by the horizon fade.
    float span = min(uThickness / rd.y, ${CLOUD_MAX_PATH.toFixed(1)});
    float ds = span / ${CLOUD_STEPS.toFixed(1)};

    // Interleaved gradient noise dither hides step banding without shimmering.
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

    vec3 acc = vec3(0.0);
    float trans = 1.0;
    float mu = dot(rd, uSunDir);
    float forward = pow(max(mu, 0.0), 3.0);

    for (int i = 0; i < ${CLOUD_STEPS}; i++) {
      if (trans < 0.02) break;

      float s = ds * (float(i) + jitter);
      vec3 sp = vWorld + rd * s;
      float hf = clamp(s * rd.y / uThickness, 0.0, 1.0);

      vec3 q = windPos(sp);
      float cov = coverageAt(q);
      float bil = fbm3(billowCoord(q));
      float g = shapeField(q, hf, cov, bil);
      float dens = densityFromShape(g, hf);

      if (dens > 0.004) {
        // --- two-tap sun shadow march (cheap, low-octave approximation) ---
        float sunTau = 0.0;

        vec3 p1 = sp + uSunDir * 30.0;
        float h1 = (p1.y - uBase) / uThickness;
        if (h1 > 0.0 && h1 < 1.0) {
          vec3 q1 = windPos(p1);
          float b1 = fbm3Low(billowCoord(q1));
          float g1 = cov * 0.56 + b1 * 0.48 - SHAPE_H * h1;
          float d1 = smoothstep(SHAPE_LO, SHAPE_HI, g1) * smoothstep(0.0, 0.05, h1);
          sunTau += d1 * 32.0;
        }

        vec3 p2 = sp + uSunDir * 94.0;
        float h2 = (p2.y - uBase) / uThickness;
        if (h2 > 0.0 && h2 < 1.0) {
          vec3 q2 = windPos(p2);
          float b2 = fbm3Low(billowCoord(q2));
          float g2 = cov * 0.56 + b2 * 0.48 - SHAPE_H * h2;
          float d2 = smoothstep(SHAPE_LO, SHAPE_HI, g2) * smoothstep(0.0, 0.05, h2);
          sunTau += d2 * 94.0;
        }

        float sunT = exp(-sunTau * EXTINCTION);

        // Ambient sky fill keeps shaded parts blue-grey; direct sun is warm.
        float lit = 0.14 + 0.86 * sunT;
        // Sun from above warms the upper half of the slab, giving the layer a
        // bright crown while the underside stays in cool ambient light.
        lit = clamp(lit + 0.20 * smoothstep(0.30, 0.95, hf) * (1.0 - sunT), 0.0, 1.0);
        vec3 col = mix(uShadeCol, uSunCol, lit);

        // Silver lining when looking toward the sun (edges glow warm).
        col += uGlowCol * forward * (0.22 + 0.65 * (1.0 - sunT));

        // Slight self-shadowing in the thickest cores.
        col *= 1.0 - 0.24 * dens;

        float ext = dens * EXTINCTION;
        float a = 1.0 - exp(-ext * ds);
        acc += trans * a * col;
        trans *= 1.0 - a;
      }
    }

    float alpha = 1.0 - trans;
    if (alpha < 0.003) discard;

    // Dissolve into the horizon / haze instead of ending at a hard edge.
    float horizonFade = smoothstep(0.008, 0.075, rd.y);
    float distanceFade = exp(-pow(tBase * 0.00019, 2.0));
    alpha *= horizonFade * distanceFade;
    if (alpha < 0.004) discard;

    gl_FragColor = vec4(acc / max(1.0 - trans, 0.0001), alpha);
  }
`;

export function addSkyClouds(scene) {
  const geometry = new THREE.PlaneGeometry(CLOUD_LAYER_SIZE, CLOUD_LAYER_SIZE, 1, 1);
  geometry.rotateX(-Math.PI / 2);

  const uniforms = {
    uTime: { value: 0 },
    uBase: { value: CLOUD_BASE_Y },
    uThickness: { value: CLOUD_THICKNESS },
    uSunDir: { value: new THREE.Vector3(-150, 210, 95).normalize() },
    // Raw display-space RGB, matched to the un-tonemapped gradient sky dome.
    uSunCol: { value: new THREE.Vector3(1.0, 0.95, 0.85) },
    uShadeCol: { value: new THREE.Vector3(0.40, 0.48, 0.60) },
    uGlowCol: { value: new THREE.Vector3(0.70, 0.51, 0.28) }
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    // The plane is only ever seen from below; skip three.js' automatic
    // two-pass transparent DoubleSide draw so the shader runs once.
    forceSinglePass: true,
    fog: false
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "sky-clouds";
  mesh.position.set(0, CLOUD_BASE_Y, 0);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  mesh.matrixAutoUpdate = true;

  // No external update loop: refresh time and re-centre the deck over the
  // camera right before it is drawn.  Sampling happens in world space, so the
  // clouds stay anchored in the world while the plane follows the viewer.
  mesh.onBeforeRender = (renderer, renderScene, camera) => {
    uniforms.uTime.value = performance.now() * 0.001;
    mesh.position.x = camera.position.x;
    mesh.position.z = camera.position.z;
    mesh.updateMatrixWorld();
  };

  scene.add(mesh);
  return mesh;
}
