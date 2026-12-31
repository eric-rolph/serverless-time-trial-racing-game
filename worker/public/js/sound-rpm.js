import { REV_SCALE } from "./rev-display.js";

// Keep gear selection, clutch slip and warnings in kernel units.
// Only the acoustic clock is in engine revolutions per minute.
// Match the display exactly above the clutch region. A cubic blends
// the static idle to the display scale with equal slope at the join.
export function soundRpm(rpm) {
  if (rpm >= 3200) return Math.min(15000, rpm * REV_SCALE);
  const x = Math.max(0, (rpm - 900) / 2300);
  const rise = 3200 * REV_SCALE - 3600;
  return 3600 + x*x*(rise + (2300*REV_SCALE - 2*rise)*(x-1));
}
