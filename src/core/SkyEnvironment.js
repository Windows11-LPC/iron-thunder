import * as THREE from "three";

/*
 * A tiny procedural equirectangular sky environment used as scene.environment.
 *
 * The game previously had no environment map at all, so every MeshStandard /
 * MeshPhysical material only got direct light + hemisphere light and aircraft
 * skin looked completely matte.  This canvas paints a rough sky/ground dome
 * matching the in-game golden-hour palette (blue zenith, warm pale horizon,
 * olive ground) plus a hot sun blob at the direction of the visual sun
 * (-900, 620, 430), so glossy surfaces pick up a moving sky reflection and a
 * sun glint.  three.js converts it to PMREM internally.
 */
export function createSkyEnvironment() {
  const w = 1024, h = 512;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");

  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0.00, "#2f4864");
  g.addColorStop(0.20, "#4c6a82");
  g.addColorStop(0.38, "#93a3a8");
  g.addColorStop(0.47, "#d7c9a9");
  g.addColorStop(0.53, "#f3d49b");
  g.addColorStop(0.57, "#9e9569");
  g.addColorStop(0.70, "#5c6440");
  g.addColorStop(0.88, "#394126");
  g.addColorStop(1.00, "#252a19");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Bright sun + warm halo at the visual sun direction.
  // equirect u = atan2(z, x) / 2π + 0.5, v = asin(y) / π + 0.5.
  const dir = new THREE.Vector3(-900, 620, 430).normalize();
  const u = Math.atan2(dir.z, dir.x) / (Math.PI * 2) + 0.5;
  const v = Math.asin(dir.y) / Math.PI + 0.5;
  const sx = u * w, sy = (1 - v) * h;

  const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, 190);
  halo.addColorStop(0.0, "rgba(255,250,232,1)");
  halo.addColorStop(0.06, "rgba(255,244,206,0.98)");
  halo.addColorStop(0.22, "rgba(255,218,158,0.55)");
  halo.addColorStop(0.55, "rgba(255,190,120,0.16)");
  halo.addColorStop(1.0, "rgba(255,180,110,0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  // A few soft cloud bands near the horizon for reflection variation.
  const rng = (() => { let s = 91; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  for (let i = 0; i < 14; i++) {
    const cx = rng() * w;
    const cy = h * (0.30 + rng() * 0.14);
    const rx = 60 + rng() * 110;
    const ry = 10 + rng() * 18;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const cg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    cg.addColorStop(0, "rgba(255,248,230,0.36)");
    cg.addColorStop(0.5, "rgba(255,244,224,0.18)");
    cg.addColorStop(1, "rgba(255,244,224,0)");
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
