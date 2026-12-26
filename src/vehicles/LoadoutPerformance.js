/*
 * Loadout -> aerodynamics coupling.
 *
 * Internal-bay rounds stay clean (no drag, no RCS change).  External rounds add
 * drag and - on low-observable airframes like the J-20 - raise the radar /
 * infrared signature toward a non-stealthy value.  This gives the hardpoint
 * editor a real trade-off: 18 missiles is not automatically the best loadout.
 */

export const STORE_DRAG = {
  pl15: 1.0,
  pl16: 1.05,
  pl17: 1.2,
  pl10: 0.55,
  bomb: 1.1,
  nuke: 1.5
};

/**
 * @param {object} def vehicle definition (from VEHICLES)
 * @param {string[]} [chosen] hardpoint type per station; defaults to def.__selectedLoadout / defaults
 */
export function computeLoadoutEffect(def, chosen) {
  const baseStealth = def?.plane?.stealth ?? 1;
  if (!def?.hardpoints) {
    return { externalCount: 0, internalCount: 0, drag: 0, maxSpeedMul: 1, accelMul: 1, stealth: baseStealth, baseStealth };
  }
  const sel = chosen || def.__selectedLoadout || def.hardpoints.map(h => h.default);
  let externalCount = 0;
  let internalCount = 0;
  let drag = 0;
  for (let i = 0; i < def.hardpoints.length; i++) {
    const type = sel[i];
    if (!type || type === "empty") continue;
    const hp = def.hardpoints[i];
    const count = hp.count || 1;
    if ((hp.kind || "external") === "internal") {
      internalCount += count;
    } else {
      externalCount += count;
      drag += count * (STORE_DRAG[type] ?? 1);
    }
  }
  // Up to -10% top speed and -18% throttle response with a heavy external load.
  const maxSpeedMul = 1 - Math.min(0.10, drag * 0.006);
  const accelMul = 1 - Math.min(0.18, drag * 0.010);
  // J-20 clean stealth is 0.42: each external round adds +0.015, capped at 0.60.
  // 12 external PL-15s: 0.42 + 12 * 0.015 = 0.60 (clean 6-round bay: 0.42).
  const stealth = def.plane?.stealth != null
    ? Math.min(0.60, baseStealth + externalCount * 0.015)
    : baseStealth;
  return { externalCount, internalCount, drag, maxSpeedMul, accelMul, stealth, baseStealth };
}
