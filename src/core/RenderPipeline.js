import * as THREE from "three";

/*
 * Display-space post-processing pipeline for Iron Thunder.
 *
 * The game already applies ACES tone mapping + sRGB encoding when it renders
 * the scene to the canvas (and several custom ShaderMaterials write their
 * final colours directly), so the scene pass is left exactly as it was.  We
 * then copy the finished frame into a texture and run a small HDR-ish "glow"
 * chain in display space on top of it:
 *
 *   scene -> canvas (MSAA, ACES, sRGB)
 *   copyFramebufferToTexture -> sceneTex
 *   bright-pass + 2x separable gaussian blur at 1/4 resolution -> bloom
 *   composite: bloom + contrast/saturation grade + split toning
 *              + vignette + film grain -> canvas
 *
 * No extra scene render, no change to any material's colour space.  The copy
 * happens in the same task as the scene render, so it is valid even with
 * preserveDrawingBuffer=false.
 */

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BRIGHT_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform vec2 uTexel;
  uniform float uThreshold;
  varying vec2 vUv;
  float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
  void main() {
    // 4-tap box downsample (we are rendering at 1/4 resolution).
    vec3 c = texture2D(tScene, vUv).rgb;
    c += texture2D(tScene, vUv + vec2(uTexel.x, 0.0)).rgb;
    c += texture2D(tScene, vUv + vec2(0.0, uTexel.y)).rgb;
    c += texture2D(tScene, vUv + vec2(-uTexel.x, -uTexel.y)).rgb;
    c *= 0.25;
    float l = lum(c);
    float w = smoothstep(uThreshold, uThreshold + 0.28, l);
    gl_FragColor = vec4(c * w, 1.0);
  }
`;

const BLUR_FRAG = /* glsl */ `
  uniform sampler2D tMap;
  uniform vec2 uDir;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tMap, vUv).rgb * 0.227027;
    c += texture2D(tMap, vUv + uDir * 1.384615).rgb * 0.316216;
    c += texture2D(tMap, vUv - uDir * 1.384615).rgb * 0.316216;
    c += texture2D(tMap, vUv + uDir * 3.230769).rgb * 0.070270;
    c += texture2D(tMap, vUv - uDir * 3.230769).rgb * 0.070270;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform vec2 uResolution;
  uniform float uBloom;
  uniform float uTime;
  uniform float uVignette;
  uniform float uGrain;
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  void main() {
    vec3 base = texture2D(tScene, vUv).rgb;

    // Two-level bloom: tight hot core + wider soft halo.
    vec3 tight = texture2D(tBloom, vUv).rgb;
    vec3 wide = texture2D(tBloom, (vUv - 0.5) * 0.66 + 0.5).rgb;
    vec3 bloom = tight * 0.62 + wide * 0.38;
    vec3 col = base + bloom * uBloom;

    // Filmic grade: a little more contrast and saturation, warm highlights,
    // slightly cool shadows — keeps the dusty golden-hour palette but adds
    // separation between lit and shadowed surfaces.
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(l), col, 1.10);
    col = (col - 0.5) * 1.035 + 0.5;
    col = col * 1.06 + 0.008;
    col += vec3(0.014, 0.007, -0.007) * smoothstep(0.45, 1.0, l);
    col += vec3(-0.006, 0.002, 0.010) * (1.0 - smoothstep(0.0, 0.55, l));

    // Lens vignette (subtle, mostly at the corners).
    vec2 q = (vUv - 0.5) * vec2(1.0, 0.92);
    float vig = 1.0 - smoothstep(0.32, 0.82, length(q) * 1.28) * uVignette;
    col *= vig;

    // Fine animated film grain to hide 8-bit sky banding.
    float g = hash(gl_FragCoord.xy + fract(uTime) * 173.0) - 0.5;
    col += g * uGrain;

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

export class RenderPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    this.width = 0;
    this.height = 0;

    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geo = new THREE.PlaneGeometry(2, 2);
    this.quad = new THREE.Mesh(geo, null);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this.sceneTex = null;
    this.bloomA = null;
    this.bloomB = null;
    this._size = new THREE.Vector2();

    this.brightMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        uTexel: { value: new THREE.Vector2(1 / 4, 1 / 4) },
        uThreshold: { value: 0.68 }
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BRIGHT_FRAG,
      depthTest: false,
      depthWrite: false
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tMap: { value: null },
        uDir: { value: new THREE.Vector2() }
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false
    });
    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        tBloom: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uBloom: { value: 0.66 },
        uTime: { value: 0 },
        uVignette: { value: 0.32 },
        uGrain: { value: 0.018 }
      },
      vertexShader: QUAD_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false
    });
    this.enabled = true;
  }

  _ensureSize() {
    this.renderer.getDrawingBufferSize(this._size);
    const w = Math.max(4, Math.floor(this._size.x));
    const h = Math.max(4, Math.floor(this._size.y));
    if (w === this.width && h === this.height && this.sceneTex) return;
    this.width = w;
    this.height = h;

    if (this.sceneTex) this.sceneTex.dispose();
    this.sceneTex = new THREE.FramebufferTexture(w, h);
    this.sceneTex.minFilter = THREE.LinearFilter;
    this.sceneTex.magFilter = THREE.LinearFilter;
    this.sceneTex.generateMipmaps = false;

    const bw = Math.max(2, Math.ceil(w / 4));
    const bh = Math.max(2, Math.ceil(h / 4));
    this.bw = bw;
    this.bh = bh;
    for (const key of ["bloomA", "bloomB"]) {
      if (this[key]) this[key].dispose();
      this[key] = new THREE.WebGLRenderTarget(bw, bh, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false
      });
    }
    this.brightMat.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.compositeMat.uniforms.uResolution.value.set(w, h);
  }

  _blur(src, dst, dx, dy) {
    this.blurMat.uniforms.tMap.value = src.texture;
    this.blurMat.uniforms.uDir.value.set(dx, dy);
    this.quad.material = this.blurMat;
    this.renderer.setRenderTarget(dst);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  render(scene, camera) {
    const r = this.renderer;
    if (!this.enabled) {
      r.setRenderTarget(null);
      r.render(scene, camera);
      return;
    }
    this._ensureSize();

    // 1. Scene pass: unchanged tone-mapped/sRGB canvas render.
    r.setRenderTarget(null);
    r.render(scene, camera);

    // 2. Snapshot the finished frame.
    r.copyFramebufferToTexture(this.sceneTex, null, 0);

    // 3. Bright-pass into 1/4-res bloom target.
    this.brightMat.uniforms.tScene.value = this.sceneTex;
    this.quad.material = this.brightMat;
    r.setRenderTarget(this.bloomA);
    r.render(this.quadScene, this.quadCamera);

    // 4. Separable gaussian, two iterations (tight + wide halo).
    const tx = 1 / this.bw;
    const ty = 1 / this.bh;
    this._blur(this.bloomA, this.bloomB, tx, 0);
    this._blur(this.bloomB, this.bloomA, 0, ty);
    this._blur(this.bloomA, this.bloomB, tx * 1.8, 0);
    this._blur(this.bloomB, this.bloomA, 0, ty * 1.8);

    // 5. Composite to screen.
    this.compositeMat.uniforms.tScene.value = this.sceneTex;
    this.compositeMat.uniforms.tBloom.value = this.bloomA.texture;
    this.compositeMat.uniforms.uTime.value = performance.now() * 0.001;
    this.quad.material = this.compositeMat;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCamera);
  }

  dispose() {
    this.sceneTex?.dispose();
    this.bloomA?.dispose();
    this.bloomB?.dispose();
    this.brightMat.dispose();
    this.blurMat.dispose();
    this.compositeMat.dispose();
    this.quad.geometry.dispose();
  }
}
