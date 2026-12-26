/*
 * Per-vehicle model import switches.  Turning a model off falls back to the
 * procedural mesh (cheaper to load and render), persisted in localStorage.
 */
const STORAGE_KEY = "iron-thunder.model-settings";

const MODELS = [
  { id: "j16", label: "J-16" },
  { id: "j20", label: "J-20" },
  { id: "hq19", label: "红旗-19" },
  { id: "bf109f4", label: "Bf 109 F-4" },
  { id: "p51d", label: "P-51D-30" },
  { id: "su35", label: "Su-35S" },
  { id: "t34-85", label: "T-34-85" },
  { id: "tiger-h1", label: "Tiger H1" },
  { id: "q5", label: "强五D" }
];

let state = load();

function defaults() {
  const out = {};
  for (const m of MODELS) out[m.id] = true;
  return out;
}

function load() {
  const base = defaults();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      for (const key of Object.keys(base)) {
        if (typeof saved[key] === "boolean") base[key] = saved[key];
      }
    }
  } catch {
    /* ignore corrupt settings */
  }
  return base;
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* storage may be unavailable */
  }
}

export function isModelEnabled(id) {
  return state[id] !== false;
}

export function setModelEnabled(id, enabled) {
  if (!(id in state)) return;
  state[id] = !!enabled;
  persist();
}

export function getModelEntries() {
  return MODELS.map(m => ({ ...m, enabled: isModelEnabled(m.id) }));
}

export function resetModelSettings() {
  state = defaults();
  persist();
}
