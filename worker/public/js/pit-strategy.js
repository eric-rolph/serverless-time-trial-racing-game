// Forecast one stop at the end of this lap or any later lap. Damage, weather
// and the red flag are dealt with first by race control.
import { CAR, tyreCondition } from "./rival-pace.js";
import { computePitLossAndRejoin } from "./pit-lane.js";

export const RIVAL_STOP_SEC = 3;
export const replacementTyres = (compound, wet) => wet ? "W" : compound === "S" || compound === "W" ? "M" : "S";

/** Use the driver's pit-loss model with the rival's service time. Only credit
 * the part of the passage for which the rest of the field will still be slow. */
export function pitLoss(lane, length, lapSec, laneMetres, paceShare, slowSec) {
  const speed = length / lapSec;
  const green = computePitLossAndRejoin(0, length, speed, null, RIVAL_STOP_SEC, lane).pitLossSec;
  if (!(slowSec > 0 && paceShare < 1)) return { green, now: green };
  const slow = computePitLossAndRejoin(0, length, speed * paceShare, null, RIVAL_STOP_SEC, lane).pitLossSec;
  const passage = laneMetres / lane.speedLimitMps + RIVAL_STOP_SEC;
  return { green, now: green - Math.max(0, green - slow) * Math.min(1, slowSec / passage) };
}

/** Seconds saved by stopping now over keeping these tyres and over the best
 * later stop. Use the driver's own lap-time sensitivity to a speed change.
 * As in the race, the speed target scales with the square root of grip. */
export function stopSavings(car, lapsLeft, lapLoad, greenSec, nowSec) {
  const used = CAR.compounds[car.compound], fresh = CAR.compounds[replacementTyres(car.compound, false)];
  const sec = car.paceMs / 1000, exponent = car.paceSens * 0.5;
  let gain = 0, delay = Infinity;
  // Delaying one lap adds the next lap on the old set, and removes the
  // *last* lap on the replacement. Price all the windows in a single pass.
  for (let i = 0; i < lapsLeft; i++) {
    const oldWear = Math.min(1, car.tireWear + (i + 0.5) * lapLoad * used.wear);
    const newWear = Math.min(1, (lapsLeft - i - 0.5) * lapLoad * fresh.wear);
    gain += sec * ((used.grip * tyreCondition(oldWear)) ** exponent - (fresh.grip * tyreCondition(newWear)) ** exponent);
    if (i + 1 < lapsLeft) delay = Math.min(delay, gain + greenSec - nowSec);
  }
  return { stay: gain - nowSec, delay };
}
