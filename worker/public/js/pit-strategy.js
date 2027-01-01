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

/** Forecast the lap when the worst tyre reaches the grip cliff and the
 * latest lap before it is nearly spent. Project to pit entry, including a
 * partial out-lap. A forecast is not a mandatory stop or a weather model. */
export function playerStopWindow(race, wear, compound, next) {
  const path = race._pitPath, length = race.geom.totalLen;
  const { playerLap, playerTotalDist } = race, totalLaps = race.lapsExpected?.() ?? race.totalLaps;
  const rate = path?.lapLoad * race.tyreWearRate;
  const tyres = race.tyres ?? CAR.compounds;
  const loss = rate * tyres[compound]?.wear;
  if (!(length > 0 && loss > 0 && Number.isFinite(wear) && Number.isFinite(path.sIn))) return null;
  // Grid slots may start behind s=0. At the line the next entry is almost
  // a lap away. Once past entry, do not advertise a stop on this lap.
  const entry = ((path.sIn % length) + length) % length;
  const progress = playerTotalDist - (playerLap - 1) * length;
  const first = playerLap + (progress > entry ? 1 : 0);
  const last = totalLaps - 1;
  if (first > last) return { closed: true };
  if (wear + loss * (totalLaps - playerTotalDist / length) <= .75) return { finish: true };
  const atEntry = wear + loss * ((entry - progress) / length + first - playerLap);
  const latest = limit => Math.min(last, first + Math.max(0, Math.floor((limit - atEntry) / loss)));
  const end = latest(.90);
  // Avoid suggesting an early stop that will immediately require another.
  const fresh = rate * tyres[next]?.wear;
  const toFinish = fresh > 0 ? Math.ceil(totalLaps + 1 - entry / length - .90 / fresh) : first;
  return { start: Math.min(end, Math.max(toFinish, latest(.75))), end, another: toFinish > end };
}

// The radio and rejoin display read the same approach. Consume this
// scratch result synchronously so a radio check need not allocate or
// recompute the traffic forecast between display updates.
const approach = { arrival: 0, remaining: 0, pace: 1 };
function cautionAtEntry(lane, race, approachSpeed) {
  const path = race._pitPath;
  if (!path || !race.vsc?.active || race.vsc.ending || race.sc?.going) return null;
  const entry = lane.entryTrackIdx % race.geom.S;
  const cap = race._vscSpeedAt(entry);
  const ref = (race.wet ? race.geom.baseWetSpeeds : race.geom.baseDrySpeeds)[entry];
  if (!(cap > 0 && cap < ref)) return null;
  const length = race.geom.totalLen;
  const metres = ((path.sIn - race.playerTotalDist) % length + length) % length;
  approach.arrival = metres / Math.max(10, Math.min(approachSpeed, cap));
  approach.remaining = race.sc?.on ? Infinity : race.vsc.remainingSec - approach.arrival;
  approach.pace = cap / ref;
  return approach.remaining > 0 ? approach : null;
}

// Seconds to this lap's entry. A brief overlap can change the displayed
// cost, but only call a window with at least a tyre stop's worth of cover.
export function playerPitWindowSec(pit, race, speed) {
  if (race.phase !== "racing" || race._leaderHome || race.playerLap >= race.totalLaps ||
      !pit.pitLane || pit.boxRequested || pit.onPitAsphalt || pit.state === "servicing" || race.playerInPits ||
      !Number.isFinite(speed) || speed < 10) return 0;
  const slow = cautionAtEntry(pit.pitLane, race, speed);
  if (!slow || (!race.sc?.on && !Number.isFinite(slow.remaining))) return 0;
  const length = race.geom.totalLen;
  const progress = race.playerTotalDist - (race.playerLap - 1) * length;
  const entry = ((race._pitPath.sIn % length) + length) % length;
  // Compare radio thresholds at telemetry precision. Subtracting several
  // laps from a distance otherwise moves identical times across a boundary.
  return progress < entry && Math.fround(slow.remaining) >= GOOD_STOP_SEC ? Math.fround(slow.arrival) : 0;
}

// Forecast a stop before entry. Once committed, show the stop itself instead
// of subtracting the full length of the lane a second time.
export function playerPitRejoin(pit, race, speed, repairSec, approachSpeed) {
  const lane = pit.pitLane, path = race._pitPath;
  if (!lane || pit.onPitAsphalt || race.playerInPits || pit.state === "servicing") return null;
  const length = race.geom.totalLen, dist = race.playerTotalDist;
  const stop = GOOD_STOP_SEC + repairSec;
  const slow = cautionAtEntry(lane, race, approachSpeed);
  if (slow) {
    const loss = pitLoss(lane, length, length / speed, path.len, slow.pace, slow.remaining, stop);
    return pit.computePitLossAndRejoin(dist, length, loss.speed, race.cars, stop, loss.now);
  }
  return pit.computePitLossAndRejoin(dist, length, speed, race.cars, stop);
}

/** Seconds saved by stopping now over keeping these tyres and over the best
 * later stop. Use the driver's own lap-time sensitivity to a speed change.
 * As in the race, the speed target scales with the square root of grip. */
export function stopSavings(car, lapsLeft, lapLoad, greenSec, nowSec, tyres = CAR.compounds) {
  const used = tyres[car.compound], fresh = tyres[replacementTyres(car.compound, false)];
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
