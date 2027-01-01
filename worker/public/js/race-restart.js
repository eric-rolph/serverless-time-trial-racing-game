// A long race that is stopped with a red flag goes on from a new standing start.
//
// As in the real rules: the order is the one at the red flag, and the gaps are gone. Everybody drives back through the
// pits, which ends the lap he was in. Cars that had been lapped get one lap back. Tyres may be changed and damage is
// repaired; a set fitted now counts as a kind of tyre, but not as a stop. The laps go on counting, and the clock of the
// race stands still. Penalties that are still open stay open. In the wet the safety car leads the first lap.
//
// The race is over at the red flag, with the order of that moment, when fewer than LEAST_LAPS would be left, when the
// winner is home or when the player cannot go on. Short races always end there.
//
//   stopOrder(race)     at the red flag: who was where
//   suspend(race)       once the cars have slowed down: phase "suspended"
//   lineUp(race)        puts the field on the grid, phase "grid_lights"; returns where the player stands
//   goAgain(race)       lights out
import { computeGridSlot } from "./ai-race.js";
import { isLong } from "./race-length.js";
import { newSets, readSet, writeSet } from "./tyre-sets.js";

export const HOLD_SEC = 12;   // the cars are seen slowing down for so long
export const LEAST_LAPS = 3;  // and so many laps must be left from the new start

const leaderLap = (race) => race.cars.reduce((lap, c) => c.retired ? lap : Math.max(lap, c.lap), race._ghostPlayer ? 0 : race.playerLap);
const playerIsOut = (race) => race.playerOut || race.playerCarLeft || race.playerCarTaken;

/** Will a race that is stopped now be started again? */
export const canGoOn = (race) => race.phase === "racing" && isLong(race.settings.laps) && !race._leaderHome && !playerIsOut(race) &&
  race.lapsExpected() - leaderLap(race) >= LEAST_LAPS;

/** The order at the red flag. Plain values: { atMs, lap, order: [id], down: [laps behind the leader] }. */
export function stopOrder(race) {
  const rows = race.getStandings().filter((r) => !r.retired), L = race.geom.totalLen, first = rows[0].totalDist;
  return { atMs: race.raceElapsedMs, lap: leaderLap(race), order: rows.map((r) => r.id), down: rows.map((r) => Math.max(0, Math.floor((first - r.totalDist) / L))) };
}

/** False when the player is out by now: then the race is over. */
export function suspend(race) {
  if (race.phase !== "red" || playerIsOut(race)) { race._halt = null; return false; }
  race.phase = "suspended";
  race.onLapProgress?.({ type: "race_suspended", lap: race._halt.lap + 1, laps: race.totalLaps, place: race._halt.order.filter((id) => id === "player" || !race._carById.get(id).retired).indexOf("player") + 1 });
  return true;
}

/** The player does not want to go on: the order of the red flag is the result. */
export function endHere(race) {
  race._halt = null;
  race.phase = "red";
  race.endCooldown();
}

/** A rival on the grid once more: whole, still and with the lap he begins. */
function place(race, c, pose, behind, lap) {
  const L = race.geom.totalLen, still = { v: 0, vLat: 0, ax: 0, ay: 0, slipYaw: 0, crab: 0, yawRate: 0, lift: 0, lightSec: 0, steerRad: 0, pitch: 0, roll: 0, gear: 1, prevGear: 1, rpm: 3800,
    throttle: 0, prevThrottle: 0, damage: 0, smoking: false, spinTimer: 0, spinVelYaw: 0, spinTurns: 0, shownSpin: 0, incidentCaution: 0, launchElapsed: 0, tactic: "hold", defendTimer: 0, atkOn: false, atkIdx: -2,
    atkPhase: 0, atkCool: 0, stalkIdx: -2, stalkDist: 0, shy: 0, recovered: 0, wingOpen: 0, boostOn: false, drs: false, draftLevel: 0, dirtyAirLevel: 0, brakeGlow: 0, overrunPop: 0, slipKind: 0, slipT: 0, slipNext: 0,
    lapDirty: false, offRoad: false, yieldTo: 0, giveBackTimer: 0, blueFlagTimer: 0, pressure: 0, lockupTimer: 0, lockupSide: 0, cornerYieldAx: Infinity, laneBrakeLimited: false, brakeZoneLocked: false,
    pitPhase: "track", pitReason: "", pitComing: "", pitChecked: 0, pitTimer: 0, pitHold: 0, pitThrough: false, pitWork: true, pitWait: 0, pitSide: 0, pitProg: 0, pitAt: 0, rejoin: 0, pitCrossedSF: false, pitPrevAlong: -999,
    plannedPitLap: 0, reactiveCoverLap: 0, _lastCloseToPlayerMs: -Infinity, passedHalf: false, sectorCheckIdx: 0, rolled: -1, late: 0 };
  Object.assign(c, still, { s: pose.s, prevS: pose.s, lat: pose.lat, targetLat: pose.lat, brakeZoneLockLat: pose.lat, yaw: pose.yaw, lap, lapsDone: lap - 1, gridAt: (lap - 1) * L, totalDist: (lap - 1) * L - behind });
  c.pos[0] = pose.pos[0]; c.pos[1] = pose.groundY; c.pos[2] = pose.pos[2];
  for (let k = 0; k < 3; k++) { c.was[k] = c.shown[k] = c.pos[k]; c.vel[k] = 0; }
}

/** New tyres for a rival if they are worth it: the change is free now. */
function tyresFor(race, c, lap) {
  c.tireTempC = race.wet ? 48 : 54;
  if (race.wet ? c.compound !== "W" : c.compound === "W") { race._newTyres(c, lap); return; }
  if (!race.planned || race.wet) { if (c.tireWear > 0.05) race._newTyres(c, lap); return; }
  const left = Math.max(1, race.lapsExpected() - lap + 1), due = race.rule.stops - c.pitStops;
  // saving() counts a stop, which this is not
  const won = race._stints(c).saving({ kind: c.compound, wear: c.tireWear, left, used: c.kinds, due: due + 1, nowSec: 0, fresh: c.shelf && newSets(c.shelf) });
  if (won > 0.5) race._newTyres(c, lap);
}

/**
 * Everybody on the grid in the order of the red flag. Returns { pose, lap, slot } for the player; his tyres are
 * changed by whoever has his car (recordPlayerPitStop, which counts no stop now).
 */
export function lineUp(race) {
  const halt = race._halt, first = halt.lap + 1, L = race.geom.totalLen, out = {}, story = { ...race.story };
  let slot = 0;
  race._halt = null;
  race._redRows = null;
  // Nobody waits for a clock that stands still
  if (race.limitMs < Infinity) race.limitMs += race.raceElapsedMs - halt.atMs;
  const gone = race.retiredCount;
  race._resetVsc();
  race.retiredCount = gone;
  Object.assign(race.story, story);
  race._resetSpotter();
  race.phase = "grid_lights";
  race.resumed = true;
  race.gridClockSec = 0;
  halt.order.forEach((id, i) => {
    const c = id === "player" ? null : race._carById.get(id);
    if (c?.retired) return; // out while the cars slowed down
    const pose = computeGridSlot(race.track, slot++, race.geom), lap = first - Math.max(0, halt.down[i] - 1);
    const behind = ((-pose.s % L) + L) % L;
    if (c) {
      place(race, c, pose, behind, lap);
      race._planLap(c);
      tyresFor(race, c, lap);
      race._poseBody(c);
      race._syncCarVisual(c, 0.016, 0);
      return;
    }
    Object.assign(race, { playerLap: lap, gridLap: lap, _playerLapsDone: lap - 1, playerTotalDist: (lap - 1) * L - behind, playerHintIdx: pose.sampleIdx, playerProgress: 0, playerPrevProgress: 0, playerPassedHalf: false,
      playerPosInit: false, playerPrevSpeed: 0, playerAx: 0, playerVLat: 0, _playerIdle: 0, _peaceSec: 0, playerDraftDrag: 1, playerDraftAero: 1, playerOutLapTimer: 0, _lastPlayerPitLap: 0, _lastPlayerPitMs: -Infinity });
    Object.assign(out, { pose, lap, slot });
  });
  race.cars.forEach((c, i) => { if (c.retired) race.removeWreck(i); });
  race.contactCooldowns.fill(0);
  race._pairReadyMs.fill(0);
  const st = race.stewards;
  st._cases.length = st._hits.length = 0;
  st._order.fill(0);
  st._limits = null;
  for (const f of [st.player, ...st.rivals]) Object.assign(f, { off: 0, on: 9, counted: false, hitAt: -99, ahead: 0, lane: false });
  race._standingsDirty = true;
  return out;
}

/**
 * The car of the player on his place: whole, with a set of `kind` from his shelf or, without one, on the tyres it had.
 * Returns the kind that is on it.
 */
export function placeCar(race, sim, { pose }, kind = "") {
  const old = readSet(sim, race.playerCompound), set = kind ? race.takePlayerSet(kind, old) ?? { kind, wear: 0 } : old;
  sim.setCompound?.({ S: 0, H: 2 }[set.kind] ?? 1);
  sim.setWear?.(race.tyreWearRate);
  sim.setGridPose(pose.pos[0], pose.pos[1], pose.pos[2], pose.yaw);
  writeSet(sim, set);
  if (kind) race.recordPlayerPitStop(set.kind, set.wear > 0);
  return set.kind;
}

/** Lights out for the second time. */
export function goAgain(race) {
  const now = race.raceElapsedMs;
  race.resumed = false;
  race.phase = "racing";
  race.playerLapStartMs = now;
  race.playerSectorStates.fill(0);
  for (const c of race.cars) { c.lapStartMs = c.sectorStartMs = now; c.sectorStates.fill(0); }
  race._standingsDirty = true;
  race._vscCooldownSec = 0;
  if (race.wet) race.callSafetyCar(true);
}
