// Forecast one stop at the end of this lap or any later lap. Damage, weather
// and the red flag are dealt with first by race control.
import { CAR, tyreCondition } from "./rival-pace.js";
import { computePitLossAndRejoin, GOOD_STOP_SEC } from "./pit-lane.js";

export const RIVAL_STOP_SEC = 3;
export const replacementTyres = (compound, wet, lapsLeft = 0) =>
  wet ? "W" : (!wet && lapsLeft >= 8 && compound !== "H") ? "H" : compound === "S" || compound === "W" ? "M" : "S";

/** Use the driver's pit-loss model with the rival's service time. Only credit
 * the part of the passage for which the rest of the field will still be slow. */
export function pitLoss(lane, length, lapSec, laneMetres, paceShare, slowSec, stopSec = RIVAL_STOP_SEC) {
  const speed = length / lapSec;
  const green = computePitLossAndRejoin(0, length, speed, null, stopSec, lane).pitLossSec;
  if (!(slowSec > 0 && paceShare < 1)) return { green, now: green, speed };
  const slow = computePitLossAndRejoin(0, length, speed * paceShare, null, stopSec, lane).pitLossSec;
  const passage = laneMetres / lane.speedLimitMps + stopSec;
  const covered = Math.min(1, slowSec / passage);
  return { green, now: green - Math.max(0, green - slow) * covered,
    speed: speed * (1 - (1 - paceShare) * covered) };
}

// Forecast a stop before entry. Once committed, show the stop itself instead
// of subtracting the full length of the lane a second time.
export function playerPitRejoin(pit, race, speed, repairSec, approachSpeed) {
  const lane = pit.pitLane, path = race._pitPath;
  if (!lane || pit.onPitAsphalt || race.playerInPits || pit.state === "servicing") return null;
  const length = race.geom.totalLen, dist = race.playerTotalDist;
  const stop = GOOD_STOP_SEC + repairSec;
  if (path && race.vsc?.active && !race.vsc.ending && !race.sc?.going) {
    const entry = lane.entryTrackIdx % race.geom.S;
    const cap = race._vscSpeedAt(entry);
    const ref = (race.wet ? race.geom.baseWetSpeeds : race.geom.baseDrySpeeds)[entry];
    const metres = ((path.sIn - dist) % length + length) % length;
    const arrival = metres / Math.max(10, Math.min(approachSpeed, cap));
    const remaining = race.sc?.on ? Infinity : race.vsc.remainingSec - arrival;
    if (remaining > 0 && cap > 0 && cap < ref) {
      const loss = pitLoss(lane, length, length / speed, path.len, cap / ref, remaining, stop);
      return pit.computePitLossAndRejoin(dist, length, loss.speed, race.cars, stop, loss.now);
    }
  }
  return pit.computePitLossAndRejoin(dist, length, speed, race.cars, stop);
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
