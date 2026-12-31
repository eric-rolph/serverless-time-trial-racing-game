import { REV_SCALE } from "./rev-display.js";

// Keep gear selection, clutch slip and warnings in kernel units.
// Only the acoustic clock is in engine revolutions per minute.
// Match the display exactly above the clutch region. A smooth curve blends
// the static idle to the display scale with equal slope at the join.
export function soundRpm(rpm) {
  if (rpm >= 3200) return Math.min(15000, rpm * REV_SCALE);
  const x = Math.max(0, (rpm - 900) / 2300);
  const rise = 3200 * REV_SCALE - 3600;
  // The clutch can unload the engine before the car moves. Give the
  // crank room to climb on a brief tap. The extra term and its slope
  // both vanish at idle and when the clutch is fully engaged.
  return 3600 + x*x*(rise + (2300*REV_SCALE - 2*rise)*(x-1) + 9000*(1-x)**2);
}
