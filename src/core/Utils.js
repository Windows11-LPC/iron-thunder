export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (v - a) / (b - a);
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
export const moveTowards = (a, b, maxDelta) => {
  if (Math.abs(b - a) <= maxDelta) return b;
  return a + Math.sign(b - a) * maxDelta;
};
export const wrapAngle = a => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};
export const angleDifference = (a, b) => wrapAngle(b - a);
export const deg = r => r * 180 / Math.PI;
export const rad = d => d * Math.PI / 180;
export const randomRange = (a, b) => a + Math.random() * (b - a);
export const randomInt = (a, b) => Math.floor(randomRange(a, b + 1));
export const pick = arr => arr[Math.floor(Math.random() * arr.length)];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function formatTime(seconds) {
  seconds = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function clampToCircle(x, z, radius) {
  const d = Math.hypot(x, z);
  if (d > radius) {
    const s = radius / d;
    return { x: x * s, z: z * s };
  }
  return { x, z };
}

/** Ray-sphere intersection. Returns distance along normalized dir, or -1. */
export function raySphere(origin, dir, center, radius) {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const oz = origin.z - center.z;
  const b = ox * dir.x + oy * dir.y + oz * dir.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const h = b * b - c;
  if (h < 0) return -1;
  const s = Math.sqrt(h);
  const t0 = -b - s;
  const t1 = -b + s;
  if (t0 >= 0) return t0;
  if (t1 >= 0) return t1;
  return -1;
}

/** Closest points between a segment and a sphere centre. Returns t (0..1) or -1. */
export function segmentSphere(prev, next, center, radius) {
  const dx = next.x - prev.x;
  const dy = next.y - prev.y;
  const dz = next.z - prev.z;
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq < 1e-9) return prev.distanceTo(center) <= radius ? 0 : -1;
  let t = ((center.x - prev.x) * dx + (center.y - prev.y) * dy + (center.z - prev.z) * dz) / lenSq;
  t = clamp(t, 0, 1);
  const px = prev.x + dx * t;
  const py = prev.y + dy * t;
  const pz = prev.z + dz * t;
  const dSq = (px - center.x) ** 2 + (py - center.y) ** 2 + (pz - center.z) ** 2;
  return dSq <= radius * radius ? t : -1;
}

export function pointInsideCircle(x, z, cx, cz, radius) {
  return (x - cx) ** 2 + (z - cz) ** 2 <= radius * radius;
}

export function formatNumber(n) {
  return Math.round(n).toLocaleString("en-US");
}
