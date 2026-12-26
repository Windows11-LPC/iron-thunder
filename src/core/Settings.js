/*
 * Graphics settings (resolution scale + shadows).  Changes broadcast a DOM
 * event that main.js listens for so the renderer updates immediately.
 */
const KEY = "iron-thunder.graphics";
const DEFAULTS = { pixelRatio: 1, shadows: true };

let state = load();

function load() {
  const base = { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (typeof saved.pixelRatio === "number") base.pixelRatio = saved.pixelRatio;
      if (typeof saved.shadows === "boolean") base.shadows = saved.shadows;
    }
  } catch {
    /* ignore */
  }
  return base;
}

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

export function getGraphics() {
  return { ...state };
}

export function setGraphics(patch) {
  state = { ...state, ...patch };
  persist();
  window.dispatchEvent(new CustomEvent("iron-settings-changed"));
}

export function applyGraphics(renderer) {
  if (!renderer) return;
  const g = getGraphics();
  const dpr = Math.min(window.devicePixelRatio || 1, g.pixelRatio);
  renderer.setPixelRatio(Math.max(0.4, dpr));
  renderer.shadowMap.enabled = g.shadows;
  renderer.shadowMap.needsUpdate = true;
}
