// Races against rivals: the grid, how the rivals drive, contacts between cars, the timing of the race and its end.
//
// Rivals plan their line and pace in rival-pace.js, then steer and brake a
// two-axle car in rival-dynamics.js at the player's 400 Hz physics rate.

import * as THREE from "../vendor/three.module.js";
import { circuitGuide, smoothedCurvature } from "./track.js";
import { buildCar } from "./car.js";
import { HUB_F, HUB_X } from "./car-size.js";
import { RivalWheels } from "./rival-wheels.js";
import { DEFAULT_TEAM_ID, getRivalTeamLiveries, resolveTeamLivery } from "./liveries.js";
import { boxTeams, pitRepairs } from "./pit-lane.js";
import { pitLoss, replacementTyres, RIVAL_STOP_SEC, stopSavings } from "./pit-strategy.js";
import { KIND, pitRule, stopsDue, verdict } from "./pit-rules.js";
import { accountWords } from "./race-penalties.js";
import { clearPitSide, pitTrafficCap } from "./pit-traffic.js";
import { isLong, lapsOf, limitOf } from "./race-length.js";
import { habits, STOP_RISK_SEC, StintPlan } from "./rival-strategy.js";
import { leftKind, newSets, newShelf, RACE_SETS, swapSets } from "./tyre-sets.js";
import { canGoOn, goAgain, HOLD_SEC, stopOrder, suspend } from "./race-restart.js";
import {
  ADAPT_MAX, ADAPT_MIN, CAR, adaptPace, authorMs, boostAccel, brakeAccel, cornerShare, cornerSpeed, engineAccel, lapMsOn, levelAfterRace, levelFactor, levelFromSettings,
  STOP_LAPS, nearestLevel, paceOf, pickCast, raceWearRate, racingLine, seeded, solvePace, speedFactor, speedsFor, spread, standingLossMs, straightsAhead, styleOf,
  LIFE_WORN_THROUGH, tyreCondition, tyreLoad, tyresOf,
} from "./rival-pace.js";
import { CAR as SPEC } from "./car-data.js";
import { raceLifeFactor } from "./tyre-life.js";
import { mediumLaps } from "./surface-map.js";
import { PART_FLAG } from "./sim.js";
import { CAR_HALF_W, CAR_HALF_L, driveRival, rivalGear, carContact, strikeRival, barrierIndex } from "./rival-dynamics.js";
import { RaceStory } from "./race-story.js";
import { SafetyCar } from "./safety-car.js";
import { Stewards } from "./stewards.js";
import { ClosedLanes } from "./closed-lane.js";

// Match the parts checked by sWingAndMotor. The actuator can still be
// closing for several ticks after either front half or the rear wing goes.
const DRS_WINGS = PART_FLAG.FRONT_WING_L | PART_FLAG.FRONT_WING_R | PART_FLAG.REAR_WING;
export function hasDrsWings(parts) {
  return (parts & DRS_WINGS) === 0;
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapS = (s, total) => ((s % total) + total) % total;
const signedDeltaS = (fromS, toS, total) => {
  let d = toS - fromS;
  if (d > total * 0.5) d -= total;
  if (d < -total * 0.5) d += total;
  return d;
};

export { CAR_HALF_L, CAR_HALF_W };
export const CAR_MASS = CAR.mass;
const WHEEL_RADIUS = SPEC.wheelRadius;

// One worn front can decide a braking contest. Incomplete telemetry cannot
// support a claim that the whole set is fresher than the rival's.
function mostWornTyre(sim) {
  if (!sim?.tireWear) return 0;
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    const wear = sim.tireWear(i);
    if (!Number.isFinite(wear) || wear < 0 || wear > 1) return 0;
    worst = Math.max(worst, wear);
  }
  return worst;
}

// Keep the live phase bounded as before. A replay needs the complete turns
// too, or an accelerating car can appear to roll backwards between samples.
function rollWheels(c, dt) {
  const phase = c.spinRad + (c.v / WHEEL_RADIUS) * dt;
  c.spinTurns += Math.trunc(phase / (Math.PI * 2));
  c.spinRad = phase % (Math.PI * 2);
}

/** How far away a rival can still be heard, in metres. */
export const RIVAL_HEAR_M = 350;

const PLAYER = -1, NOBODY = -2;       // stand in for the index of a rival
const TOW_FAR = 75;                   // m behind another car where its tow begins
const CONTROL_SEC = 0.1;              // a driver works towards the speed he wants this far ahead
const LATE_GAIN = 2;                  // m/s extra before braking for the same apex
const PIT_GAP = 7.6;                   // m from the middle of one car to the middle of the next in the pit lane (the boxes are hardly further apart)
const PIT_PATIENCE = 6;                // s behind somebody who does not move before a rival drives round him
const PIT_BRAKE = 9.5, PIT_RESPONSE = 4.5; // m/s² when approaching a stop, speed controller gain in 1/s
const PIT_MARK = 0.6;                 // m before the stall centre where the last squeeze of brake starts
// Allow for the controller's response time. On the braking curve this
// demands PIT_BRAKE, then matches the speed of the car in front.
const pitApproach = (metres, speed) => Math.max(speed,
  Math.sqrt(speed * speed + 2 * PIT_BRAKE * Math.max(0, metres)) - PIT_BRAKE / PIT_RESPONSE);
const ATK_TOW = 1, ATK_OUT = 2;       // an attack: first in the tow, then alongside
const RIVAL_NEAR = 4.9, PASS_BUFFER = 1.8; // lane reservation in metres
const SLIP_WIDE = 1, SLIP_APEX = 2, SLIP_SPIN = 3;
const MISTAKES_PER_LAP = 1 / 11;
const COOLDOWN_SEC = 20;              // the others drive on this long after the player's flag
const RED_HOLD_SEC = 30;
const lapsDownLabel = (n) => n > 0 ? `+${n} ${n === 1 ? "lap" : "laps"}` : "";
const FIELD_CLOSE = 0.75;             // over a race the drivers are closer together than on their best day
const NEW_TYRES = 0.989;              // a qualifying lap against a race lap: new softs and an empty road
/** The tow behind another car, 0..1: full right behind it, gone TOW_FAR metres back. */
const towAt = (ds) => { const x = clamp((ds - 6) / (TOW_FAR - 6), 0, 1); return 1 - x * Math.sqrt(x); };

function wakeStrength(gap, absDLat, pSpd, absK) {
  const gapFac = clamp((1.2 - gap) / 0.95, 0, 1);
  const latFac = clamp(1 - absDLat / 3.6, 0.25, 1);
  const spdFac = clamp((pSpd - 30) / 22, 0.25, 1);
  const kFac = clamp((absK - 0.004) / 0.012, 0.30, 1);
  return gapFac * latFac * spdFac * kFac;
}

const dirtyAirAmount = strength => strength > 0.04 ? Math.min(1, strength) : 0;

// Scratch math objects (ZERO per-frame / per-tick heap allocations)
const _vU = new THREE.Vector3();
const _vT = new THREE.Vector3();
const _vS = new THREE.Vector3();
const _mBasis = new THREE.Matrix4();
const _qBase = new THREE.Quaternion();
const _qTilt = new THREE.Quaternion();
const _eTilt = new THREE.Euler(0, 0, 0, "YXZ");
const _projDefault = { idx: 0, s: 0, lat: 0 };

function isSInDrsZone(s, zone, totalLen) {
  const ws = wrapS(s, totalLen);
  if (zone.startS <= zone.endS) {
    return ws >= zone.startS && ws <= zone.endS;
  }
  return ws >= zone.startS || ws <= zone.endS;
}

/**
 * Pure deterministic circuit DRS zone detector (zero randomness).
 * Scans track curvature to select the 1–2 longest clean straights (|κ| < 0.0045, >= 180 m),
 * merging start/finish wrap-around straights and falling back cleanly to the longest straight
 * on compact circuits. Returns `[{ id, detectS, startS, endS, length }]`.
 */
export function computeCircuitDrsZones(track, precompGeom = null) {
  if (!track || !track.S || track.S < 4) return [];
  const S = track.S;
  let cumS = precompGeom?.cumS;
  let segLen = precompGeom?.segLen;
  let totalLen = precompGeom?.totalLen;
  let kappa = precompGeom?.kappa;

  if (!cumS || !segLen || !Number.isFinite(totalLen) || !kappa) {
    cumS = new Float64Array(S);
    segLen = new Float64Array(S);
    totalLen = 0;
    for (let i = 0; i < S; i++) {
      cumS[i] = totalLen;
      const a = track.center[i];
      const b = track.center[(i + 1) % S];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      segLen[i] = d > 1e-4 ? d : 2.5;
      totalLen += segLen[i];
    }
    kappa = smoothedCurvature(track, 7);
  }

  const collectRuns = (maxKappa) => {
    const runs = [];
    let i = 0;
    while (i < S) {
      if (Math.abs(kappa[i]) < maxKappa) {
        const startIdx = i;
        let lenM = 0;
        while (i < S && Math.abs(kappa[i]) < maxKappa) {
          lenM += segLen[i];
          i++;
        }
        runs.push({ startIdx, endIdx: i - 1, startS: cumS[startIdx], rawLen: lenM });
      } else {
        i++;
      }
    }
    // Merge wrap-around straight crossing S-1 -> 0
    if (runs.length >= 2 && runs[0].startIdx === 0 && runs[runs.length - 1].endIdx === S - 1) {
      const tail = runs.pop();
      runs[0] = {
        startIdx: tail.startIdx,
        endIdx: runs[0].endIdx,
        startS: tail.startS,
        rawLen: tail.rawLen + runs[0].rawLen,
      };
    }
    return runs;
  };

  const primaryRuns = collectRuns(0.0045);
  let selected = [];

  // Primary selection: up to 2 longest clean straights >= 180 m
  const eligible = primaryRuns
    .filter((r) => r.rawLen >= 180)
    .sort((a, b) => (b.rawLen - a.rawLen) || (a.startS - b.startS));

  const minMidSep = Math.max(90, totalLen * 0.08);
  for (let i = 0; i < eligible.length && selected.length < 2; i++) {
    const cand = eligible[i];
    const candMid = wrapS(cand.startS + cand.rawLen * 0.5, totalLen);
    let tooClose = false;
    for (let j = 0; j < selected.length; j++) {
      const selMid = wrapS(selected[j].startS + selected[j].rawLen * 0.5, totalLen);
      if (Math.abs(signedDeltaS(candMid, selMid, totalLen)) < minMidSep) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) selected.push(cand);
  }

  // Clean fallback on compact circuits: pick the single longest clean straight
  if (selected.length === 0) {
    let fallbackPool = primaryRuns.filter((r) => r.rawLen >= 35);
    if (fallbackPool.length === 0) {
      fallbackPool = collectRuns(0.010).filter((r) => r.rawLen >= 25);
    }
    if (fallbackPool.length > 0) {
      fallbackPool.sort((a, b) => (b.rawLen - a.rawLen) || (a.startS - b.startS));
      selected.push(fallbackPool[0]);
    } else {
      // Ultimate deterministic fallback for constant-curvature synthetic loops
      let minK = Infinity;
      let bestIdx = 0;
      for (let i = 0; i < S; i++) {
        const ak = Math.abs(kappa[i]);
        if (ak < minK) { minK = ak; bestIdx = i; }
      }
      const span = Math.max(40, Math.min(200, totalLen * 0.15));
      selected.push({ startIdx: bestIdx, endIdx: bestIdx, startS: cumS[bestIdx], rawLen: span });
    }
  }

  // Trim realistic activation entry/braking margins and sort deterministically by startS
  const detectLead = Math.min(140, Math.max(55, totalLen * 0.04));
  const zones = selected.map((r) => {
    const clampedRaw = Math.min(r.rawLen, totalLen * 0.85);
    const entryTrim = Math.min(20, clampedRaw * 0.10);
    const exitTrim = Math.min(25, clampedRaw * 0.12);
    const zoneLen = Math.max(25, clampedRaw - entryTrim - exitTrim);
    const startS = wrapS(r.startS + entryTrim, totalLen);
    const endS = wrapS(r.startS + entryTrim + zoneLen, totalLen);
    const detectS = wrapS(startS - detectLead, totalLen);
    return {
      id: 1,
      detectS: +detectS.toFixed(1),
      startS: +startS.toFixed(1),
      endS: +endS.toFixed(1),
      length: +zoneLen.toFixed(1),
    };
  });

  zones.sort((a, b) => a.startS - b.startS);
  for (let i = 0; i < zones.length; i++) {
    zones[i].id = i + 1;
  }
  return zones;
}

// ---------------------------------------------------------------------------
// Radio phrasebook: short, natural pit-wall / spotter lines with 2-4 rotating variants each.
// Frozen arrays + a per-line Uint8Array counter (AIRaceManager._line) keep selection zero-GC.
// Lines describe what the driver sees on track; they never mention AI difficulty mechanics.
// ---------------------------------------------------------------------------
const LINE_FINAL_LAP = 0;
const LINE_THREE_WIDE = 1;
const LINE_YELLOW = 2;
const LINE_BLUE = 3;
const LINE_CLEAR_LEFT = 4;
const LINE_CLEAR_RIGHT = 5;
const LINE_CAR_LEFT = 6;
const LINE_CAR_RIGHT = 7;
const LINE_TOW = 8;
const LINE_GRID_POLE = 9;
const LINE_GRID = 10;
const LINE_LAP = 11;
const LINE_PITS = 12;
const LINE_OUT = 13;
const LINE_BLUE_PLAYER = 14;
const LINE_SLIP = 15;
const LINE_STUCK = 16;
const LINE_COUNT = 17;

const SPOT_REMINDER_SEC = 3.25;        // once per continuous overlap, after the first warning
const FOUR = Object.freeze([0, 1, 2, 3]);
// The urgent ones are also there as sound clips, see URGENT_LINES in race-engineer.js
export const FINAL_LAP_LINES = Object.freeze([
  "Final lap. Bring it home.",
  "Last lap. Keep it clean.",
  "This is the last lap. No mistakes now.",
]);
export const THREE_WIDE_LINES = Object.freeze([
  "Three wide, three wide!",
  "Cars on both sides. Hold your line.",
  "Three wide, you're in the middle. Hold it.",
]);
export const YELLOW_LINES = Object.freeze([
  "Yellow, yellow. Slow car ahead.",
  "Yellow flag ahead. Slow down, no passing.",
  "Careful, yellow flag. Somebody is in trouble ahead.",
]);
// Blue flags are shown to the lapped car: the backmarker ahead has to let the player through.
export const BLUE_FLAG_LINES = Object.freeze([
  "Lapped car ahead. It has blue flags and will let you by.",
  "Slower car ahead with blue flags. It has to move over.",
  "Traffic ahead. Blue flags are out, it will let you by.",
]);
export const CLEAR_LEFT_LINES = Object.freeze(["Clear left.", "You're clear left.", "Clear on the left.", "Left is clear."]);
export const CLEAR_RIGHT_LINES = Object.freeze(["Clear right.", "You're clear right.", "Clear on the right.", "Right is clear."]);
export const CAR_LEFT_LINES = Object.freeze(["Car left.", "Car left, car left.", "Left side, car alongside.", "Car on your left."]);
export const CAR_RIGHT_LINES = Object.freeze(["Car right.", "Car right, car right.", "Right side, car alongside.", "Car on your right."]);
export const TOW_LINES = Object.freeze([
  "Good tow. Stay in it.",
  "You're in the tow, pull out late.",
  "Good slipstream here, use it.",
  "The tow is pulling you along. Wait for the braking zone.",
]);
const GRID_POLE_LINES = Object.freeze([
  "You start first. Get a good launch and cover the inside into turn 1.",
  "Pole position. Nail the start and turn 1 is yours.",
]);
export const DEFAULT_RACE_SETTINGS = Object.freeze({
  sessionMode: "trial",       // "trial" | "ai_race"
  raceFormat: "straight",     // "qualify_race" | "straight"
  placementMode: "random",    // "random" | "choose"
  chosenSlot: 4,              // 1-indexed P1..gridSize
  gridSize: 6,                // 4 | 6 | 8 total cars (player + 3..7 AI)
  laps: 3,                    // 3 | 5 | 10 | "sprint" | "quarter" | "half" | "full" (race-length.js)
  pitRules: null,             // "free" | "gp" | "1" | "2" | "3" stops; null: the usual one of the length (pit-rules.js)
  startTyre: "S",             // the player's first set in a long dry race: "S" | "M" | "H"
  skillMode: "adaptive",      // "adaptive" | "rookie" | "club" | "pro" | "alien"
  aggressionPreset: "realistic", // "realistic" | "clean" | "balanced" | "aggressive"
  level: null,                // 0..100; wins over skillMode unless that is "adaptive"
  gridOrder: "pace",          // "pace" | "reversed": the slowest car in front
  stewards: null,             // "off" | "warnings" | "full"; null picks warnings for easy fields and full for the others
  qualiFormat: "one",         // "one": a single lap from standstill | "laps": out-lap and timed flying laps
});

/** Compute exact world pose & track coordinates for staggered starting grid slot 0..7 (matches track.js). */
export function computeGridSlot(track, slotIndex, trackGeom) {
  const n = track.S;
  const slot = Math.max(0, Math.min(7, slotIndex | 0));
  const idxBack = (n - 3 - slot * 3 + n * 4) % n;
  const c = track.center[idxBack];
  const u = track.up[idxBack];
  const t = track.tangent[idxBack];
  // side = normalize(up x tangent), +side = driver left
  let sx = u[1] * t[2] - u[2] * t[1];
  let sy = u[2] * t[0] - u[0] * t[2];
  let sz = u[0] * t[1] - u[1] * t[0];
  const sl = Math.hypot(sx, sy, sz) || 1;
  sx /= sl; sy /= sl; sz /= sl;

  const lat = (slot % 2 === 0 ? -1 : 1) * Math.min(2.35, track.width[idxBack] * 0.23);
  const wx = c[0] + sx * lat;
  const wy = c[1] + sy * lat + 0.90; // matches vehicle.c spawn height (+0.90 m along up)
  const wz = c[2] + sz * lat;
  const yaw = Math.atan2(t[0], t[2]);
  const sMeters = trackGeom ? trackGeom.cumS[idxBack] : idxBack * 2.5;

  return {
    slot,
    sampleIdx: idxBack,
    s: sMeters,
    lat,
    pos: [wx, wy, wz],
    groundY: c[1] + sy * lat,
    yaw,
  };
}

/** Precompute O(1) track arclength table, curvature, racing line & unit frames for fast 400 Hz AI queries. */
export function buildTrackKinematics(track) {
  const S = track.S;
  const cumS = new Float64Array(S);
  const segLen = new Float64Array(S);
  const sideX = new Float32Array(S);
  const sideY = new Float32Array(S);
  const sideZ = new Float32Array(S);
  let total = 0;
  for (let i = 0; i < S; i++) {
    cumS[i] = total;
    const a = track.center[i];
    const b = track.center[(i + 1) % S];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLen[i] = d > 1e-4 ? d : 2.5;
    total += segLen[i];

    const u = track.up[i];
    const t = track.tangent[i];
    let sx = u[1] * t[2] - u[2] * t[1];
    let sy = u[2] * t[0] - u[0] * t[2];
    let sz = u[0] * t[1] - u[1] * t[0];
    const sl = Math.hypot(sx, sy, sz) || 1;
    sideX[i] = sx / sl;
    sideY[i] = sy / sl;
    sideZ[i] = sz / sl;
  }
  const kappa = smoothedCurvature(track, 7);
  const { lineOff } = circuitGuide(track);
  const geom = {
    S,
    totalLen: total,
    avgStep: total / S,
    cumS,
    segLen,
    sideX,
    sideY,
    sideZ,
    kappa,
    lineOff,
    drsZones: [],
  };
  // How a good club driver gets round: the time from any place to any other, for gaps in seconds
  for (const wet of [false, true]) {
    const line = racingLine(track, geom, wet), speeds = new Float64Array(S), cum = new Float64Array(S);
    const ms = lapMsOn(line, speedsFor(geom, line, 0.88, undefined, wet), wet, 1, speeds);
    for (let i = 0, t = 0; i < S; i++) {
      cum[i] = t;
      t += (2 * line.len[i]) / Math.max(8, speeds[i] + speeds[(i + 1) % S]);
      if (i === S - 1) geom[wet ? "refWetSec" : "refDrySec"] = t;
    }
    geom[wet ? "baseWetSpeeds" : "baseDrySpeeds"] = speeds;
    // When pinched off line there may be no room to open the next turn.
    geom[wet ? "laneWet" : "laneDry"] = speedsFor(geom, { kappa, len: segLen }, 0.97, undefined, wet);
    geom[wet ? "cumWetTime" : "cumDryTime"] = cum;
    // The author's lap, driven like a time trial from standstill
    geom[wet ? "refWetMs" : "refDryMs"] = authorMs(track, geom, wet) + standingLossMs(track, geom, wet);
    if (!(ms > 0)) throw new Error("no lap time for this circuit");
  }
  geom.cumTime = geom.cumDryTime;
  geom.drsZones = computeCircuitDrsZones(track, geom);
  return geom;
}

function sampleTrackAtS(track, geom, sRaw, out) {
  const S = geom.S;
  const s = wrapS(sRaw, geom.totalLen);
  let idx = Math.floor(s / geom.avgStep) % S;
  // Refine exact segment index around estimated station (typically 0-2 steps)
  for (let k = 0; k < 10; k++) {
    const lo = geom.cumS[idx];
    const hi = lo + geom.segLen[idx];
    if (s >= lo && s <= hi) break;
    if (s < lo) idx = (idx - 1 + S) % S;
    else idx = (idx + 1) % S;
  }
  const next = (idx + 1) % S;
  const f = clamp((s - geom.cumS[idx]) / geom.segLen[idx], 0, 1);
  const c0 = track.center[idx], c1 = track.center[next];
  const u0 = track.up[idx], u1 = track.up[next];
  const t0 = track.tangent[idx], t1 = track.tangent[next];

  out.idx = idx;
  out.cx = c0[0] + (c1[0] - c0[0]) * f;
  out.cy = c0[1] + (c1[1] - c0[1]) * f;
  out.cz = c0[2] + (c1[2] - c0[2]) * f;
  out.ux = u0[0] + (u1[0] - u0[0]) * f;
  out.uy = u0[1] + (u1[1] - u0[1]) * f;
  out.uz = u0[2] + (u1[2] - u0[2]) * f;
  out.tx = t0[0] + (t1[0] - t0[0]) * f;
  out.ty = t0[1] + (t1[1] - t0[1]) * f;
  out.tz = t0[2] + (t1[2] - t0[2]) * f;
  out.sx = geom.sideX[idx] + (geom.sideX[next] - geom.sideX[idx]) * f;
  out.sy = geom.sideY[idx] + (geom.sideY[next] - geom.sideY[idx]) * f;
  out.sz = geom.sideZ[idx] + (geom.sideZ[next] - geom.sideZ[idx]) * f;
  out.width = track.width[idx] + (track.width[next] - track.width[idx]) * f;
  out.kappa = geom.kappa[idx] + (geom.kappa[next] - geom.kappa[idx]) * f;
  out.lineOff = geom.lineOff[idx] + (geom.lineOff[next] - geom.lineOff[idx]) * f;
  return out;
}

function projectWorldToTrack(track, geom, wx, wz, hintIdx = 0, out = _projDefault) {
  const S = geom.S;
  // Keep the window fixed. Moving it after each match skips samples even at rest.
  const anchor = ((hintIdx % S) + S) % S;
  let bestI = anchor;
  let bestD2 = Infinity;
  // Local ±24 window first; fall back to full scan if far
  for (let k = -24; k <= 24; k++) {
    const i = (anchor + k + S) % S;
    const c = track.center[i];
    const dx = wx - c[0], dz = wz - c[2];
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) { bestD2 = d2; bestI = i; }
  }
  if (bestD2 > 45 * 45) {
    for (let i = 0; i < S; i++) {
      const c = track.center[i];
      const dx = wx - c[0], dz = wz - c[2];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestI = i; }
    }
  }
  const c = track.center[bestI];
  const t = track.tangent[bestI];
  const dx = wx - c[0], dz = wz - c[2];
  const lon = dx * t[0] + dz * t[2];
  const lat = dx * geom.sideX[bestI] + dz * geom.sideZ[bestI];
  out.idx = bestI;
  out.s = wrapS(geom.cumS[bestI] + lon, geom.totalLen);
  out.lat = lat;
  return out;
}

const aggressionScale = (preset, raw) =>
  preset === "clean" ? clamp(raw * 0.62, 0.14, 0.42)
    : preset === "balanced" ? clamp(0.24 + raw * 0.48, 0.25, 0.65)
      : preset === "aggressive" ? clamp(0.55 + raw * 0.36, 0.55, 0.82)
        : clamp(raw, 0.18, 0.68);
const cautionScale = (preset, raw) =>
  preset === "clean" ? clamp(raw + 0.08, 0.82, 0.96)
    : preset === "aggressive" ? clamp(raw - 0.14, 0.55, 0.84)
      : preset === "balanced" ? clamp(raw + 0.01, 0.74, 0.95)
        : clamp(raw, 0.76, 0.96);

/** Choose the available drivers, falling back to team names if nobody can start. */
function castFor(count, playerTeamId, out) {
  const field = pickCast(count, playerTeamId, out);
  if (field.length) return field;
  return getRivalTeamLiveries(playerTeamId).slice(0, count).map((t, i) => ({
    id: t.id, name: t.driver ?? t.code, code: t.code, number: t.number, teamId: t.id, style: "clean", pace: i * 0.25 - 0.7, wet: 0,
    aggression: 0.45, caution: 0.85, awareness: 0.92, optimism: 0.8, smoothness: 0.8, consistency: 0.88, defensiveBias: 0.5, draftingAffinity: 0.8,
  }));
}

/** Pace of the middle of the field as a share of the author's, from a setting or, for the adaptive field, the player's lap. */
function basePaceFor({ settings, lapMs, referenceMs }) {
  const level = levelFromSettings(settings);
  if (level !== null) return 1 / levelFactor(level);
  return lapMs > 15_000 && referenceMs > 15_000 ? paceOf(lapMs, referenceMs) : 1 / 1.18;
}

/** The field without a server: the same drivers and the same paces as worker/src/ai-race.ts. */
export function buildLocalFallbackGrid(req = {}) {
  const base = basePaceFor({ settings: req, lapMs: req.playerProfile?.bestLapMs, referenceMs: req.playerProfile?.referenceLapMs });
  const field = castFor(Math.round(clamp((req.gridSize ?? 6) - 1, 3, 7)), resolveTeamLivery(req.playerTeamId ?? DEFAULT_TEAM_ID).id, req.out);
  const mean = field.reduce((a, d) => a + d.pace, 0) / Math.max(1, field.length), preset = req.aggressionPreset ?? "realistic";
  return {
    source: "local-offline-fallback",
    model: "fixed-answers",
    trackBrief: req.wet
      ? "Smooth hands win in the rain, the throttle can wait."
      : "A good tow down the longest straight sets up the best passing place.",
    raceEngineerIntro: "Radio check. Watch the lights, and get a clean launch.",
    rivals: field.map(({ reserve: _reserve, ...d }) => {
      const skill = base / (1 + (d.pace - mean) / 100);
      return {
        ...d,
        team: resolveTeamLivery(d.teamId).name,
        skill: +clamp(skill, 0.62, 1.1).toFixed(4),
        wetSkill: +clamp(skill / (1 + d.wet / 100), 0.62, 1.1).toFixed(4),
        aggression: +aggressionScale(preset, d.aggression).toFixed(3),
        caution: +cautionScale(preset, d.caution).toFixed(3),
        defensiveBias: +aggressionScale(preset, d.defensiveBias).toFixed(3),
      };
    }),
  };
}

/** Fetch AI rival grid from Cloudflare Workers AI (/api/ai/grid) with fast timeout & offline fallback. */
export async function fetchAIGrid(req, timeoutMs = 4500) {
  if (typeof fetch !== "function") return buildLocalFallbackGrid(req);
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch("/api/ai/grid", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
      signal: ctrl?.signal,
    });
    if (!resp.ok) return buildLocalFallbackGrid(req);
    const data = await resp.json();
    if (!data || !Array.isArray(data.rivals) || data.rivals.length === 0) {
      return buildLocalFallbackGrid(req);
    }
    return data;
  } catch {
    return buildLocalFallbackGrid(req);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Build a lightweight 2D canvas broadcast tag sprite ("P2 · BRE") for AI cars (optional / clean). */
function createRivalTagSprite(code, colorHex) {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = 256;
  cv.height = 64;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    opacity: 0.88,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.18, 0.30, 1);
  sprite.position.set(0, 1.42, 0);

  const hexCss = "#" + (colorHex >>> 0).toString(16).padStart(6, "0");
  let lastLabel = "";
  const redraw = (pos, tagCode) => {
    const key = `${pos}|${tagCode}`;
    if (key === lastLabel) return;
    lastLabel = key;
    ctx.clearRect(0, 0, 256, 64);
    ctx.fillStyle = "rgba(8, 13, 22, 0.82)";
    ctx.beginPath();
    ctx.roundRect(12, 10, 232, 44, 8);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = hexCss;
    ctx.fillRect(18, 16, 8, 32);
    ctx.font = "700 24px 'JetBrains Mono', monospace";
    ctx.fillStyle = "#59e1d6";
    ctx.textBaseline = "middle";
    ctx.fillText(`P${pos}`, 36, 33);
    ctx.font = "700 26px 'Titillium Web', sans-serif";
    ctx.fillStyle = "#f5f8fc";
    ctx.fillText(tagCode, 96, 33);
    tex.needsUpdate = true;
  };
  redraw(1, code);
  sprite.userData.redraw = redraw;
  return sprite;
}

/**
 * Full multi-car AI Race controller: owns rival physics, car-to-car collisions,
 * Grid staging, slipstream tow, adaptive pace, live classification & 3D fleet.
 */
// Retirement: a hit this hard (m/s closing), or this much accumulated damage, ends a rival's race.
const RETIRE_APPROACH = 14.0;
const RETIRE_DAMAGE = 0.85;
const MAX_RETIRED = 2;
const FAIL_LAPS = 5;                  // from this length on an engine may give up
const RESCUE_VSC_MAX_SEC = 25; // one retirement must not slow the field for half the race
const WRECK_NONE = 0, WRECK_COASTING = 1, WRECK_STOPPED = 2, WRECK_REMOVED = 3;
const MAX_OBSTACLES = 10;
const STANDS = 3, BACK_V = 1.4, BACK_WAY = 4.5; // s after which nobody waits any longer behind something that does not move; m/s and m he goes back for it

// Drivers and stewards use the same flag zone, even when the car has
// rolled far enough off the road that nobody needs to steer round it.
function incidentYellowAt(s, car, length) {
  const incident = car.retired ? car.wreck !== WRECK_REMOVED : car.spinTimer > 0.4;
  if (!incident) return false;
  const d = signedDeltaS(s, car.s, length);
  return d > -10 && d < 90;
}

// The car is stationary on landing. Sweep the other vehicle over the
// next reaction interval against both axes of the landing footprint.
// Keep a margin for steering and the first suspension stroke.
const LIFT_CLEAR_SEC = 1.5;
function approachesLift(pose, x, y, z, yaw, vx, vz, halfL, halfW) {
  if (Number.isFinite(y) && Math.abs(y - pose[1]) > 3) return false;
  const dx = x - pose[0], dz = z - pose[2];
  const fx = Math.sin(pose[3]), fz = Math.cos(pose[3]);
  const c = Math.abs(Math.cos(yaw - pose[3])), s = Math.abs(Math.sin(yaw - pose[3]));
  let enter = 0, leave = LIFT_CLEAR_SEC;
  for (let a = 0; a < 2; a++) {
    const d = a ? dx * fz - dz * fx : dx * fx + dz * fz;
    const v = a ? vx * fz - vz * fx : vx * fx + vz * fz;
    const limit = 0.6 + (a ? CAR_HALF_W + c * halfW + s * halfL : CAR_HALF_L + c * halfL + s * halfW);
    if (Math.abs(v) < 1e-5) {
      if (Math.abs(d) > limit) return false;
    } else {
      const t0 = (-limit - d) / v, t1 = (limit - d) / v;
      enter = Math.max(enter, Math.min(t0, t1));
      leave = Math.min(leave, Math.max(t0, t1));
      if (enter > leave) return false;
    }
  }
  return true;
}

export class AIRaceManager {
  constructor(track, { scene = null, heroAssets = null, sampleGroundHeight = null, pitLane = null, onCarContact = null, onRadio = null, onIncident = null, onLapProgress = null,
    onPlayerFlag = null, onClassified = null, onRedFlag = null, onSteward = null, canCoachPass = null } = {}) {
    this.track = track;
    this.geom = buildTrackKinematics(track);
    this.drsZones = this.geom.drsZones;
    this.scene = scene;
    this.heroAssets = heroAssets;
    this.sampleGroundHeight = sampleGroundHeight;
    this.pitLane = pitLane || null;
    this._pitPath = this._measurePitLane();
    this.onCarContact = onCarContact;
    this.onRadio = onRadio;
    this.canCoachPass = canCoachPass;
    this.onLapProgress = onLapProgress;
    this.onPlayerFlag = onPlayerFlag;   // ({ place, timeMs, lapMs, lapsDown, standings }): the player took the flag
    this.onClassified = onClassified;   // (row): somebody took the flag, the player included
    this.onRedFlag = onRedFlag;         // ({ reason })
    this.onSteward = onSteward;         // ({ who, text, seconds, reason, ... }); without it the stewards stay at home
    this.stewards = new Stewards({ mode: "off", onDecision: (d) => { this._standingsDirty = true; this.onSteward?.(d); } });
    this._limits = { count: 0, longestMs: 0, currentMs: 0 };
    this._stewardCtx = { race: this, dt: 0, off: false, limits: null };

    this.rivalAudioRange = RIVAL_HEAR_M;
    this.active = false;
    this.phase = "idle"; // "idle" | "qualifying" | "grid_lights" | "racing" | "cooldown" | "red" | "finished"
    this.wet = false;
    this.settings = { ...DEFAULT_RACE_SETTINGS };
    this.gridMeta = null;
    this.totalLaps = 3;
    this.scheduledLaps = 3;     // before the clock shortened the race
    this.limitMs = Infinity;    // race time after which the leader gets his last lap
    this.rule = pitRule("free", 3, 3);
    this.planned = false;       // the rivals plan their stops ahead (rival-strategy.js)
    this.playerKinds = 0;       // the kinds of tyre used so far (pit-rules.js, KIND)
    this.playerSets = [];       // [{ kind, lap }]: every set and the lap it went on
    this.playerGridSlot = 0; // 0-indexed (0 = P1 Pole)
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = 0;
    this.playerLapStartMs = 0;
    this.playerBestLapMs = null;
    this.playerFinishTimeMs = null;
    this.victoryLap = false;
    this._victoryStart = 0;
    this._lapHadVsc = false;
    this._lastLapMs = 0;
    this.lastPlayerLapClean = false;
    this.playerCarLeft = false; // nobody sits in it any more
    this.playerCarTaken = false; // it hangs on the crane or has been driven away: the place is empty
    this.playerOut = false;   // the others are home and the player's car goes nowhere: did not finish
    this._playerIdle = 0;     // s without getting any further since then
    this._playerIdleX = 0;
    this._playerIdleZ = 0;
    this.playerHintIdx = 0;
    this.playerPrevProgress = 0;
    this.playerPassedHalf = false;
    this.raceElapsedMs = 0;
    this.gridClockSec = 0;
    this.lapOffTracks = 0;
    this.lapContacts = 0;
    this.totalContacts = 0;
    this.rivalContacts = 0;
    this.rivalBarrierHits = 0;
    this.contactCooldowns = new Float32Array(8);
    this._pairReadyMs = new Float64Array(64);
    this._hit = {};
    this._playerBody = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, yawRate: 0 };
    this.basePace = 1 / 1.18;   // the middle of the field as a share of the author's pace, at the start ...
    this.pace = this.basePace;  // ... and now, once an adaptive field has seen the player drive
    this.referenceMs = null;    // the author's lap from standstill, if the game knows one
    this.playerPaceMs = 0;      // what the player laps in, 0 while unknown
    this.lastAdaptLap = 0;
    this._planWet = false;      // the weather the lap times of the field were worked out for
    this._ghostPlayer = false;  // the player is off the road or in the pits: nobody has to mind him
    this._leaderHome = false;
    this._playerLapsDone = 0;
    this._holdSec = 0;          // s left of driving on after the player's flag or a red flag
    this._redRows = null;       // the order when the race was stopped
    this._alone = false;        // the rest of a race is being worked out, without the player and without a sound
    this._qualiField = null;
    this._rand = Math.random;
    this._pitSaidMs = -1e9;
    this._gapNote = { ahead: "", gap: 0, behind: "", back: 0, green: false };
    this._playerSectors = new Float64Array(3);
    this._playerSectorFrom = 0;
    this._pitAhead = { gapM: Infinity, speed: 0 };
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.playerDraftBest = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this._playerWingMissing = false;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
    this.playerNextDrsM = 0;  // m to the next DRS zone; 0 in one, or when there is none
    this.playerDrsOpen = false;
    this.playerGapAheadSec = Infinity;
    this.playerCompound = "S";
    this.tyreWearRate = 1;      // for sim.setWear(): how much faster than real life tyres wear in this race
    this.tyreLife = false;      // a circuit whose tyres have a life: the kernel's tyre of package 7
    this.tyres = CAR.compounds; // grip and wear per compound, as rivals, engineer and pit window count them
    this._playerWears = false;
    this.playerPitStops = 0;
    this.playerOutLapTimer = 0;
    this._lastPlayerPitLap = 0;
    this._lastPlayerPitMs = -Infinity;
    this._qualiClockSec = 0;
    // Virtual Safety Car (VSC) live phase state (zero-GC mutable object)
    this.vsc = {
      active: false,
      remainingSec: 0,
      targetSpeedMps: 0,
      ending: false,
    };
    this._vscCooldownSec = 0;
    this._vscEndingAnnounced = false;
    this.sc = new SafetyCar(this); // the real one, for longer races
    this.story = new RaceStory(this);
    this._slipToldMs = this._stuckToldMs = -1e9; // when the engineer last said it
    this._scAt = { x: 0, z: 0, tx: 0, tz: 1, sx: 1, sz: 0 };
    this._scHitSec = 0;
    this._scDot = { pos: [0, 0, 0], hexCss: "#ffffff", code: "SC" };
    // Rescue scene state fed in from rescue.js by app.js: 0 none, 1 local yellow, 2 vehicles on or near the road
    this._rescueLevel = 0;
    this._rescueS = 0;
    this._rescueVsc = false;
    this._rescueVscSec = 0;
    this._obstacles = Array.from({ length: MAX_OBSTACLES }, () => ({ s: 0, lat: 0, v: 0, halfW: 1, halfL: 2.6, prevS: NaN, hint: 0 }));
    this._closed = new ClosedLanes();
    this._playerStoodSec = 0;
    this._obstacleCount = 0;
    this._obsProj = { idx: 0, s: 0, lat: 0 };
    this._wreckSample = { idx: 0, cx: 0, cy: 0, cz: 0, ux: 0, uy: 1, uz: 0, tx: 0, ty: 0, tz: 1, sx: 1, sy: 0, sz: 0, width: 12, kappa: 0, lineOff: 0 };
    this._worldColliders = null;
    this.retiredCount = 0;
    this.onIncident = onIncident; // ({ type: "ai_retired" | "ai_stopped", index, pos, severity, normal }) => void
    this._incidentEvent = { type: "", index: -1, pos: [0, 0, 0], normal: [0, 0, 0], severity: 0, code: "", cause: "" };
    this._cause = "";
    this._failCar = -1;
    this._failAt = 0;
    this._incidentTimes = new Float64Array(8);
    this._incidentCars = new Int16Array(8);
    this._incidentHead = 0;
    this._incidentCount = 0;
    this._playerAeroCtx = {
      inSlipstream: false,
      slipstreamAmt: 0,
      inDirtyAir: false,
      dirtyAirAmt: 0,
      drsEligible: false,
      drsZoneId: 0,
      aheadGapSec: Infinity,
    };
    this.playerSectorStates = new Uint8Array(3);
    this.sessionSectorBestsMs = new Float64Array(3).fill(Infinity);
    const cps = track.checkpoints ?? [];
    const cp0Idx = cps.length >= 1 ? (cps[0] % this.geom.S) : Math.floor(this.geom.S / 3);
    const cp1Idx = cps.length >= 2 ? (cps[1] % this.geom.S) : Math.floor((2 * this.geom.S) / 3);
    this._sectorS0 = this.geom.cumS[cp0Idx];
    this._sectorS1 = this.geom.cumS[cp1Idx];
    this.playerPrevSpeed = 0;
    this.playerAx = 0;
    this.playerVLat = 0;
    this.playerPosInit = false;

    /** @type {Array<any>} */
    this.cars = [];
    this.playerTeam = resolveTeamLivery(DEFAULT_TEAM_ID);
    this._meshPool = new Map(); // teamId -> prebuilt THREE.Group
    this._carById = new Map();  // rival id -> carState (rebuilt only on setupRace)
    this._sampleBuf = { idx: 0, cx: 0, cy: 0, cz: 0, ux: 0, uy: 1, uz: 0, tx: 0, ty: 0, tz: 1, sx: 1, sy: 0, sz: 0, width: 12, kappa: 0, lineOff: 0 };
    this._projBuf = { idx: 0, s: 0, lat: 0 };
    this._obsScratch = {
      speedCap: Infinity,
      cornerCap: Infinity,
      slipstream: 0,
      dirtyAir: 0,
      sideBlockedL: false,
      sideBlockedR: false,
      lateBrakeShare: 0,
      squeezeLat: 0,
      hasSqueeze: false,
      evadeLat: 0,
      evadeDs: Infinity,
      localYellow: false,
      closeCall: false,
      hunterDs: Infinity,
      hunterV: 0,
      hunterIdx: NOBODY,
      aheadIdx: NOBODY,
      aheadDs: Infinity,
      blueFlagTrigger: false,
      blueFlagBlocked: false,
      blueFlagYieldSign: 0,
      blueFlagPlayer: false,
      minGapAheadSec: Infinity,
    };
    // The place a car is in, for everything that looks at its neighbours
    this._env = { line: 0, idx: 0, maxLat: 4, agg: 0.5, caution: 0.8, gapLat: 2.5, toCorner: 0, turn: 0, cornerNear: false, lap1: false, kappa: 0, slipSide: 1 };
    // Bends added up, for the mean bend over a piece of road
    this._bends = new Float64Array(this.geom.S + 1);
    for (let i = 0; i < this.geom.S; i++) this._bends[i + 1] = this._bends[i] + this.geom.kappa[i];
    this._straightsDry = straightsAhead(this.geom, racingLine(track, this.geom));
    this._straightsWet = straightsAhead(this.geom, racingLine(track, this.geom, true));
    this._telBuf = {
      rpm: 1200,
      gear: 1,
      speed: 0,
      speedKmh: 0,
      throttle: 0,
      brake: 0,
      steerAngle: 0,
      rimAngle: 0,
      steer: 0,
      wetness: 0,
      wingPosition: 0,
      drs: false,
      backfire: 0,
      latG: 0,
      lonG: 0,
      timeSec: 0,
    };
    this._nearestScratch = [];
    this._nearestPool = Array.from({ length: 8 }, () => ({
      id: "",
      dist: 0,
      pan: 0,
      doppler: 1,
      rpm: 1200,
      throttle: 0,
      speed: 0,
      gear: 1,
      brake: 0,
      draft: 0,
      pop: 0,
      lockup: 0,
      x: 0,
      y: 0,
      z: 0,
    }));
    this._minimapScratch = [];
    this._minimapPool = Array.from({ length: 8 }, () => ({ pos: null, hexCss: "#ffffff", code: "" }));
    this._stepSec = 1 / 400;
    this._steppedSec = 0; // race time since the last picture
    this._pictureSec = 0; // how far the picture is past the last step but one
    this._syncOut = { nearestAudio: this._nearestScratch, minimapDots: this._minimapScratch };
    this._syncInactiveOut = { nearestAudio: null, minimapDots: null };
    this._standingsScratch = [];
    this._standingsPool = Array.from({ length: 8 }, () => ({
      id: "",
      isPlayer: false,
      name: "",
      code: "",
      number: 0,
      hexCss: "#ffffff",
      style: "",
      tactic: "hold",
      lap: 1,
      totalDist: 0,
      finished: false,
      finishTimeMs: null,
      damage: 0,
      pos: 1,
      gapSec: 0,
      lapsDone: 0,
      lapsDown: 0,
      gapLabel: "",
      penaltySec: 0,
      hurt: 0,
      gridSlot: 0,
      inPit: false,
      outLap: false,
      pitStops: 0,
      compound: "S",
      bestLapMs: null,
      drs: false,
      sectorStates: new Uint8Array(3),
    }));
    this._standingsDirty = true;
    this._lastRawPlayerName = "YOU";
    this._cachedPlayerName = "YOU";
    this._cachedPlayerCode = "YOU";
    this._vfxPool = Array.from({ length: 8 }, () => ({
      id: "",
      pos: null,
      vel: null,
      yaw: 0,
      v: 0,
      brake: 0,
      throttle: 0,
      brakeGlow: 0,
      rpm: 1200,
      gear: 1,
      spinTimer: 0,
      pitPhase: "track",
      wet: false,
      overrunPop: 0,
      damage: 0,
      steerRad: 0,
      rainLightPhase: 0,
      lockupIntensity: 0,
      lockupSide: 0,
    }));
    this._vfxOut = [];
    this.spotterState = {
      carLeft: false,
      carRight: false,
      clearPending: false,
      threeWide: false,
      yellowAhead: false,
      blueFlagAhead: false,
      blueFlagFor: "",     // code of the leader who is about to lap the player
      slipstreamTow: false,
      vscActive: false,
      nearestLeftDist: Infinity,
      nearestRightDist: Infinity,
      activeCode: null,
      lastMessage: "",
      lastEventTime: -999,
    };
    this._spotterEvent = { code: "", message: "", text: "", priority: 0, timeSec: 0 };
    // Zero-GC per-line rotation counters (index into the frozen SPOTTER_LINES / ENGINEER_LINES arrays)
    this._lineSeq = new Uint8Array(LINE_COUNT);
    this._resetSpotter();
  }

  _resetSpotter() {
    const s = this.spotterState;
    s.carLeft = false;
    s.carRight = false;
    s.clearPending = false;
    s.threeWide = false;
    s.yellowAhead = false;
    s.blueFlagAhead = false;
    s.blueFlagFor = "";
    this._spotterLastBlueForPlayer = -999;
    this._pitSaidMs = -1e9;
    this._gapNote.ahead = this._gapNote.behind = "";
    this._playerSectors.fill(0);
    this._playerSectorFrom = 0;
    s.slipstreamTow = false;
    s.vscActive = false;
    s.nearestLeftDist = Infinity;
    s.nearestRightDist = Infinity;
    s.activeCode = null;
    s.lastMessage = "";
    s.lastEventTime = -999;
    this._spotterLeftHold = 0;
    this._spotterRightHold = 0;
    this._spotterLeftClearHold = 0;
    this._spotterRightClearHold = 0;
    this._spotterYellowHold = 0;
    this._spotterBlueFlagHold = 0;
    this._spotterDraftHold = 0;
    this._spotterHadLeft = false;
    this._spotterHadRight = false;
    this._spotterAnnouncedThreeWide = false;
    this._spotterFinalLapPending = false;
    this._spotterFinalLapSent = false;
    this._spotterLastAnyTime = -999;
    this._spotterReminded = false;
    this._spotterLastYellow = -999;
    this._spotterLastBlueFlag = -999;
    this._spotterLastDraft = -999;
  }

  /** Pre-allocate distinct fictional team AI car meshes so mid-drive WebGL compiles stay strictly 0! */
  ensureFleetPool(profiles = null, count = profiles?.length ?? 7) {
    if (!this.scene) return;
    profiles ??= getRivalTeamLiveries(this.playerTeam.id);
    for (let i = 0; i < Math.min(count, profiles.length); i++) {
      const p = profiles[i];
      const team = resolveTeamLivery(p.teamId ?? p);
      const key = team.id;
      if (this._meshPool.has(key)) continue;
      const mesh = buildCar(team, 1, true, false, this.heroAssets, { rival: true, movingHubs: true });
      mesh.visible = false;
      mesh.userData.isAICar = true;
      const badgeHex = team.id === "nocturne" ? team.accentHex : team.primaryHex;
      const tag = createRivalTagSprite(p.code ?? team.code, badgeHex);
      if (tag) {
        mesh.add(tag);
        mesh.userData.tagSprite = tag;
      }
      this.scene.add(mesh);
      if (this.scene.isScene) (this._fleetWheels ??= new RivalWheels(this.scene)).add(mesh);
      this._meshPool.set(key, mesh);
    }
  }

  /** Build one more car of the field ahead of a race. Returns it, or null when all of them exist. */
  addFleetCar() {
    const teams = getRivalTeamLiveries(this.playerTeam.id), next = teams.find((t) => !this._meshPool.has(resolveTeamLivery(t.teamId ?? t).id));
    if (!next) return null;
    this.ensureFleetPool([next], 1);
    return this._meshPool.get(resolveTeamLivery(next.teamId ?? next).id) ?? null;
  }

  /** Hide all AI cars cleanly when returning to Time Trial or Menu. */
  deactivate() {
    this.active = false;
    this.phase = "idle";
    this._redRows = null;
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.playerDraftBest = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this._playerWingMissing = false;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
    this.playerNextDrsM = 0;  // m to the next DRS zone; 0 in one, or when there is none
    this.playerDrsOpen = false;
    this.playerGapAheadSec = Infinity;
    this.playerOutLapTimer = 0;
    this._lastPlayerPitLap = 0;
    this._lastPlayerPitMs = -Infinity;
    this._qualiClockSec = 0;
    this._resetVsc();
    this.gridClockSec = 0;
    this._standingsDirty = true;
    this._resetSpotter();
    for (const mesh of this._meshPool.values()) {
      mesh.visible = false;
    }
    this.cars.length = 0;
    this._carById.clear();
    this._vfxOut.length = 0;
  }

  /** Prepare an AI grid (uses Cloudflare Workers AI response or fallback) and compute standing grid poses. */
  setupRace(gridResponse, settings = {}, { wet = false, qualifyingLapMs = null, playerTeamId = DEFAULT_TEAM_ID, playerBestMs = null, referenceMs = null, tyreLife = false, grid = null } = {}) {
    this.settings = { ...DEFAULT_RACE_SETTINGS, ...settings };
    this.wet = !!wet;
    this.totalLaps = this.scheduledLaps = lapsOf(this.settings.laps, this.geom.totalLen);
    this.limitMs = limitOf(this.settings.laps);
    this.rule = pitRule(this.settings.pitRules, this.settings.laps, this.totalLaps);
    this.planned = Boolean(this._pitPath) && (isLong(this.settings.laps) || this.rule.kind !== "free");
    this.servedInPits = this.planned; // penalties too (race-penalties.js)
    this.playerTeam = resolveTeamLivery(playerTeamId);
    this._planWet = this.wet;
    const seed = Number.isFinite(this.settings.seed) ? this.settings.seed : Math.floor(Math.random() * 4294967296);
    this._rand = seeded(seed);
    this.settings.seed = seed;
    // Now and then an engine gives up in a longer race: whose and where is settled before the start
    const luck = seeded(seed ^ 0x5fa11);
    this._failCar = this.totalLaps >= FAIL_LAPS && this.settings.failures !== false && luck() < Math.min(0.5, 0.12 + 0.03 * this.totalLaps) ? Math.floor(luck() * 7) : -1;
    this._failAt = this.totalLaps * this.geom.totalLen * (0.2 + 0.45 * luck());
    for (let i = 0; i < LINE_COUNT; i++) this._lineSeq[i] = Math.imul(seed + i, 0x9e3779b1) >>> 24; // not the same words first in every race
    this.gridMeta = gridResponse ?? buildLocalFallbackGrid({ ...this.settings, playerTeamId: this.playerTeam.id, wet: this.wet });
    const quali = grid ?? (qualifyingLapMs > 15_000 && this._qualiField?.key === this._fieldKey() ? this._qualiField : null);
    if (quali) this.basePace = quali.basePace;
    const rivals = quali?.rivals ?? this._field(this.gridMeta.rivals, qualifyingLapMs ?? playerBestMs, referenceMs);
    const totalCars = rivals.length + 1;

    // The grid: everybody where his qualifying lap puts him, the player too if he has set one
    const reversed = this.settings.gridOrder === "reversed";
    const sortedRivals = [...rivals].sort((a, b) => (reversed ? b.qualiMs - a.qualiMs : a.qualiMs - b.qualiMs));
    if (qualifyingLapMs && qualifyingLapMs > 15_000) {
      const faster = rivals.filter((r) => r.qualiMs < qualifyingLapMs).length;
      this.playerGridSlot = reversed ? totalCars - 1 - faster : faster;
    } else if (this.settings.placementMode === "choose") {
      this.playerGridSlot = clamp((Number(this.settings.chosenSlot) || 1) - 1, 0, totalCars - 1);
    } else {
      this.playerGridSlot = Math.floor(this._rand() * totalCars);
    }
    if (grid) this.playerGridSlot = grid.slot; // a race that is driven on (race-save.js)

    this.ensureFleetPool(rivals);
    for (const mesh of this._meshPool.values()) mesh.visible = false;

    this.cars = [];
    this._carById.clear();
    this.pace = this.basePace;
    this.playerPaceMs = qualifyingLapMs > 15_000 ? qualifyingLapMs - standingLossMs(this.track, this.geom, this.wet) : 0;
    if (quali && this.settings.skillMode === "adaptive") this.pace = adaptPace(this.pace, this.playerPaceMs, this._authorFlyingMs());
    this.lastAdaptLap = 0;
    this._leaderHome = false;
    this._playerLapsDone = 0;
    this._redRows = null;
    this.stewards.reset(!this.onSteward && !this.settings.stewards ? "off"
      : this.settings.stewards ?? (this.basePace < 1 / levelFactor(30) ? "warnings" : "full"));

    // With only a few laps to go nobody stops and everybody is on the same tyre
    const DRY_COMPOUNDS = this.totalLaps >= 5 ? ["S", "M", "S", "M", "H", "S", "M"] : ["S"];
    // On a circuit whose tyres have a life the race matches it to its distance (tyre-life.js); "real" is the other choice.
    this.tyreWearRate = tyreLife ? raceLifeFactor(this.totalLaps * this.geom.totalLen, this.settings.tyreWear === "real")
      : raceWearRate(this.geom, this.totalLaps);
    this.tyreLife = !!tyreLife;
    this.tyres = tyresOf(this.tyreLife, mediumLaps(this.track.bytes), this.geom); // how long a set lasts on this circuit
    this._playerWears = false;
    this.sessionSectorBestsMs.fill(Infinity);
    this.playerSectorStates.fill(0);
    this.playerCompound = this.wet ? "W" : isLong(this.settings.laps) && KIND[this.settings.startTyre] < KIND.W ? this.settings.startTyre : "S";
    this.playerKinds = KIND[this.playerCompound];
    this.playerSets = [{ kind: this.playerCompound, lap: 1 }];
    this.limitedSets = this.planned && this.rule.kind === "gp" && isLong(this.settings.laps);
    this.playerShelf = this.limitedSets ? newShelf(this.playerCompound) : null; // the sets that are not on the car (tyre-sets.js)
    this._halt = null;      // a red flag after which the race goes on (race-restart.js)
    this.resumed = false;   // the field stands on the grid for that
    this.gridLap = 1;       // the lap the last standing start began
    const tasteRand = seeded(seed ^ 0x71ce5);
    this.playerPitStops = 0;
    this.playerOutLapTimer = 0;
    let rCursor = 0;
    for (let slot = 0; slot < totalCars; slot++) {
      if (slot === this.playerGridSlot) continue;
      const prof = sortedRivals[rCursor++];
      if (!prof) continue;
      const pose = computeGridSlot(this.track, slot, this.geom);
      const mesh = this._meshPool.get(prof.teamId) ?? null;
      if (mesh) mesh.visible = true;

      // Initial negative progress offset behind start/finish line so start-line crossing opens Lap 1 cleanly
      const distBehindStart = signedDeltaS(pose.s, 0, this.geom.totalLen); // positive meters behind line
      const towerHex = prof.teamId === "nocturne" ? prof.accentHex : prof.colorHex;
      const compound = this.wet ? "W" : DRY_COMPOUNDS[this.cars.length % DRY_COMPOUNDS.length];
      const plannedPitLap = (!this.wet && this.totalLaps >= STOP_LAPS && compound !== "H")
        ? clamp(Math.round(this.totalLaps * ((compound === "S" ? 0.34 : 0.55) + ((slot * 37) % 10) * 0.01)), 2, this.totalLaps - 1)
        : 0;
      const launchBite = clamp(
        0.91 + (((slot * 47 + Math.round(prof.optimism * 100)) % 19) / 18) * 0.14 + this._rand() * 0.04,
        0.91,
        1.09,
      );
      const carState = {
        idx: this.cars.length,
        id: prof.id,
        code: prof.code,
        profile: prof,
        hexCss: "#" + (towerHex >>> 0).toString(16).padStart(6, "0"),
        mesh,
        gridSlot: slot,
        startGridLat: pose.lat,
        s: pose.s,
        lat: pose.lat,
        targetLat: pose.lat,
        v: 0,
        vLat: 0,
        ax: 0,
        yaw: pose.yaw,
        slipYaw: 0,
        crab: 0,      // angle of the nose to the road
        yawRate: 0,
        fixed: false,
        nextWallHit: 0,
        ay: 0,
        lift: 0,      // height over the road's own surface
        lightSec: 0,  // how much longer the brake light stays on
        was: [...pose.pos],   // where he was a step ago
        shown: [...pose.pos], // where he is drawn
        steerRad: 0,
        spinRad: 0,
        spinTurns: 0,
        shownSpin: 0,
        pitch: 0,
        roll: 0,
        gear: 1,
        prevGear: 1,
        rpm: 3800,
        throttle: 0,
        prevThrottle: 0,
        onIt: 1, brake: 1, braking: 1, // the pedal, and the share of what the tyres hold just now
        brakeGlow: 0,
        overrunPop: 0,
        draftLevel: 0,
        dirtyAirLevel: 0,
        drs: false,
        damage: 0,
        smoking: false,
        baseCaution: prof.caution,
        awareness: prof.awareness,
        incidentCaution: 0,
        spinTimer: 0,
        spinVelYaw: 0,
        launchBite,
        launchDelay: 0.12 + (1 - prof.optimism) * 0.16 + ((slot * 37) % 11) * 0.011 + this._rand() * 0.06,
        launchElapsed: 0,
        tactic: "hold",
        defendTimer: 0,
        defendLat: 0,
        defendUsedOnStraight: false,
        // Racecraft: whom he follows, whom he attacks and how far that has got
        styleNow: styleOf(prof.style),
        nerve: clamp((prof.aggression - 0.15) / 0.6, 0, 1),
        stalkIdx: NOBODY,
        stalkDist: 0,
        atkOn: false,
        atkIdx: NOBODY,
        atkPhase: 0,
        atkSide: 0,
        atkT: 0,
        atkCool: 0,
        atkLook: 0,    // s until he works out again how far he would get
        atkSees: 0,
        atkWay: 0,
        energy: 1,
        recovered: 0,
        wingOpen: 0,
        boostOn: false,
        shy: 0,        // s left of keeping well away from the player after a touch
        shyLift: 1.1,
        attacks: 0,
        defences: 0,
        mistakes: 0,
        // Mistakes: at most one is laid out per lap, he makes it at the first corner after `slipAt`
        slipKind: 0,
        slipQuiet: false,
        slipNext: 0,
        slipAt: 0,
        slipT: 0,
        slipSide: 1,
        lapDirty: false,
        lapsDone: 0,
        hurt: 0,
        offRoad: false,
        yieldTo: 0,    // s in which he has to give back a place he won under yellow
        giveBackTimer: 0,
        blueFlagTimer: 0,
        blueFlagYieldSide: 1,
        pressure: 0,
        lockupTimer: 0,
        lockupSide: 0,
        cornerYieldAx: Infinity,
        laneBrakeLimited: false,
        brakeZoneLocked: false,
        brakeZoneLockLat: pose.lat,
        noisePhase: (slot + 1) * 1.93,
        rainLightPhase: ((slot * 1.37 + 0.43) % (Math.PI * 2)) / 20,
        lap: 1,
        lapStartMs: 0,
        lastLapMs: null,
        bestLapMs: Infinity,
        sectorCheckIdx: 0,
        sectorStartMs: 0,
        sectorBestsMs: new Float64Array(3).fill(Infinity),
        lastSectors: new Float64Array(3),
        sectorStates: new Uint8Array(3),
        compound,
        kinds: KIND[compound],
        sets: [{ kind: compound, lap: 1 }],
        shelf: this.limitedSets ? newShelf(compound) : null,
        gridAt: 0,     // race distance at the line of his last standing start
        habits: this.planned ? habits(prof, tasteRand) : null,
        stints: null,  // his plan of the race, made when it is first needed
        tireTempC: this.wet ? 48 : 54,
        tireWear: 0,
        pitStops: 0,
        plannedPitLap,
        reactiveCoverLap: 0,
        _lastCloseToPlayerMs: -Infinity,
        pitReason: "",
        // Pre-allocated qualifying tower schedule slots (used in qualify_race)
        qStartOffsetSec: 0,
        qBankerLapMs: Infinity,
        qHotLapMs: Infinity,
        qStage: 0,
        qBankerMarks: new Float64Array(3),
        qHotMarks: new Float64Array(3),
        qBankerSectors: new Float64Array(3),
        qHotSectors: new Float64Array(3),
        totalDist: -Math.max(0, distBehindStart),
        prevS: pose.s,
        passedHalf: false,
        finished: false,
        finishTimeMs: null,
        pos: [pose.pos[0], pose.groundY, pose.pos[2]],
        vel: [0, 0, 0],
        planDry: null,
        planWet: null,
        line: null,
        plan: null,       // the speeds he dares along his line
        apex: null,       // sample of the next slowest point, for every sample
        spare: 0.1,       // share of the brakes he does not use on a normal lap
        late: 0,          // how much of that he uses now
        rolled: -1,       // the corner for which chance has already been asked whether the pressure tells
        stint: 0,         // slow change of form over some laps
        paceSens: -0.7,
        paceMul: 1,       // on those speeds: the lap he is having, and an adaptive field that has moved
        lapShare: 0,
        share: 1,
        deploy: 0,
        paceMs: 0,
        racePos: slot + 1,
        gapSec: 0,
        retired: false,
        wreck: WRECK_NONE,
        wreckSide: 1,
        wreckExtra: 1.7,
        wreckYaw: 0,
        wreckClock: 0,
        wreckLook: 0,
        wreckTight: false,
        wreckPosed: false,
        stoodSec: 0,      // so long he has not moved
        backing: 0,       // metres he still goes back
        pitPhase: "track", // "track" | "entering" | "pitting" | "exiting"
        rejoin: 0,         // metres in which he keeps to the side after the pits
        pitTimer: 0,
        pitAt: 0,      // m along the pit lane
        pitSide: 0,    // m beside its middle, while he drives round somebody
        pitWait: 0,    // s behind somebody who does not move
        pitComing: "", // why he is about to turn in
        pitChecked: 0, // last approach priced, negative under a safety car
        pitProg: 0,
        pitEntryStartPos: [pose.pos[0], pose.groundY, pose.pos[2]],
        pitEntryBlendLen: 12,
        pitEntryDist: 0,
        pitCrossedSF: false,
        pitPrevAlong: -999,
        pitThrough: false, // a drive-through: past the box without stopping
        pitHold: 0,        // s of a penalty in the time he stands
        pitWork: true,     // and whether the crew may touch the car afterwards
        _lodVisKey: -1,
        _lodNextTelT: 0,
        _lodFrame: slot & 1,
        ...(() => {
          const rivalBoxes = (this.pitLane?.boxes || []).filter((b) => !b.isPlayer);
          const teams = boxTeams(this.pitLane?.boxes || []), own = (id) => rivalBoxes.find((b) => teams[this.pitLane.boxes.indexOf(b)] === id);
          // in front of the garage of his team; the house team finds the one that the team of the player left
          const box = own(prof.teamId) ?? own(this.playerTeam.id) ?? rivalBoxes[this.cars.length % rivalBoxes.length] ?? null;
          return { pitBox: box, pitBoxAlong: box ? box.along : 0 };
        })(),
      };
      this._usePlan(carState);
      this._planLap(carState);
      this.cars.push(carState);
      this._carById.set(prof.id, carState);
      this._poseBody(carState);
      this._syncCarVisual(carState, 0.016, 0);
    }

    const playerPose = computeGridSlot(this.track, this.playerGridSlot, this.geom);
    const playerBehind = signedDeltaS(playerPose.s, 0, this.geom.totalLen);
    this.playerHintIdx = playerPose.sampleIdx;
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = -Math.max(0, playerBehind);
    this.playerPrevProgress = 0;
    this.playerPassedHalf = false;
    this.playerLapStartMs = 0;
    this.playerBestLapMs = null;
    this.playerFinishTimeMs = null;
    this.victoryLap = false;
    this._victoryStart = 0;
    this.playerOut = this.playerCarLeft = false;
    this._playerIdle = 0;
    this._peaceSec = 0;     // s in which nobody starts an attack on the player
    this.raceElapsedMs = 0;
    this.gridClockSec = 0;
    this.lapOffTracks = 0;
    this.lapContacts = 0;
    this.totalContacts = 0;
    this.rivalContacts = 0;
    this.rivalBarrierHits = 0;
    this.contactCooldowns.fill(0);
    this._pairReadyMs.fill(0);
    if (this._worldColliders) this._barriers ??= barrierIndex(this._worldColliders);
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.playerDraftBest = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this._playerWingMissing = false;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
    this.playerNextDrsM = 0;  // m to the next DRS zone; 0 in one, or when there is none
    this.playerDrsOpen = false;
    this.playerGapAheadSec = Infinity;
    this.playerOutLapTimer = 0;
    this._lastPlayerPitLap = 0;
    this._lastPlayerPitMs = -Infinity;
    this._qualiClockSec = 0;
    this._resetVsc();
    this.playerPrevSpeed = 0;
    this.playerAx = 0;
    this.playerVLat = 0;
    this.playerPosInit = false;
    this._standingsDirty = true;
    this._resetSpotter();
    this.active = true;
    this.phase = "grid_lights";

    return {
      playerPose,
      playerGridPos: this.playerGridSlot + 1,
      totalCars,
      rivals: sortedRivals,
    };
  }

  /** The author's flying lap: from the game's reference (driven from standstill) or worked out from the circuit. */
  _authorFlyingMs(wet = this.wet) {
    const own = authorMs(this.track, this.geom, wet);
    if (!(this.referenceMs > 15_000)) return own;
    const dry = this.referenceMs - standingLossMs(this.track, this.geom);
    return wet ? dry * (own / authorMs(this.track, this.geom)) : dry;
  }

  /**
   * The rivals of this race with their lap times. Who they are always comes from the cast: a name that arrives from
   * anywhere else is never shown. `lapMs` is the best lap of the player from standstill, for a field that adapts to him.
   */
  _field(raw, lapMs, referenceMs) {
    raw = Array.isArray(raw) && raw.length ? raw.slice(0, 7) : [];
    if (referenceMs > 15_000) this.referenceMs = referenceMs;
    const want = castFor(raw.length || 5, this.playerTeam.id, this.settings.out);
    const known = want.length === raw.length && raw.every((r) => want.some((d) => d.id === r?.id));
    const mean = raw.reduce((a, r) => a + (Number(r?.skill) || 0), 0) / Math.max(1, raw.length);
    const level = levelFromSettings(this.settings);
    const author = this._authorFlyingMs();
    this.basePace = level !== null ? 1 / levelFactor(level)
      : lapMs > 15_000 ? paceOf(lapMs - standingLossMs(this.track, this.geom, this.wet), author)
        : clamp(mean || 1 / 1.18, ADAPT_MIN, ADAPT_MAX);
    const loss = this.settings.qualiFormat === "laps" ? 0 : standingLossMs(this.track, this.geom, this.wet);
    return want.map((who, i) => {
      const r = (known ? raw.find((x) => x.id === who.id) : raw[i]) ?? who;
      const num = (v, d, lo, hi) => clamp(Number.isFinite(v) ? v : d, lo, hi);
      const share = r.skill > 0 && mean > 0 ? 1 + FIELD_CLOSE * (r.skill / mean - 1) : 1;
      const rain = this.wet && r.skill > 0 && r.wetSkill > 0 ? clamp(r.wetSkill / r.skill, 0.94, 1.06) : 1;
      const form = clamp(0.006 * 1.6 * spread(this._rand), -0.006, 0.006); // the form of the day
      const pace = (this.basePace * share * rain) / (1 + form);
      const t = resolveTeamLivery(who.teamId);
      const p = {
        ...who, skill: this.basePace * share, wetSkill: this.basePace * share * (r.skill > 0 && r.wetSkill > 0 ? r.wetSkill / r.skill : 1),
        aggression: num(r.aggression, who.aggression, 0.14, 0.96),
        smoothness: num(r.smoothness, who.smoothness, 0.25, 0.96),
        caution: num(r.caution, who.caution, 0.55, 0.96),
        awareness: num(r.awareness, who.awareness, 0.72, 0.98),
        optimism: num(r.optimism, who.optimism, 0.4, 1),
        consistency: num(r.consistency, who.consistency, 0.4, 1),
        defensiveBias: num(r.defensiveBias, who.defensiveBias, 0.1, 0.95),
        teamId: t.id, team: t.name, colorHex: t.primaryHex, accentHex: t.accentHex, helmetHex: t.helmetHex, number: t.number,
        form, paceMs: author / pace, qualiMs: 0,
      };
      p.qualiMs = Math.round(this.rivalLapMs(p) * (1 + 0.013 * spread(this._rand)) + loss); // one lap: somebody always gets it wrong
      return p;
    });
  }

  /** A fast lap of the field these settings would make (ms), for the estimate on the setup page. */
  fieldLapMs(settings, bestMs = null, referenceMs = null, wet = this.wet) {
    const level = levelFromSettings(settings), own = this.referenceMs;
    if (referenceMs > 15_000) this.referenceMs = referenceMs;
    const author = this._authorFlyingMs(wet);
    this.referenceMs = own;
    return author / (level !== null ? 1 / levelFactor(level) : bestMs > 15_000 ? paceOf(bestMs - standingLossMs(this.track, this.geom, wet), author) : 1 / 1.18);
  }

  /** What a qualifying field was made for; the race takes it over if nothing of this has changed. */
  _fieldKey() {
    const s = this.settings;
    return [s.gridSize, s.skillMode, s.level, s.aggressionPreset, s.qualiFormat, this.playerTeam.id, this.wet, (s.out ?? []).join("+")].join("|");
  }

  /** The flying lap this rival can do on new soft tyres, in ms: the lap he really drives in a race, not a wish. */
  rivalLapMs(profile, wet = this.wet) {
    let ms = profile.paceMs;
    if (wet !== this.wet) ms *= this._authorFlyingMs(wet) / this._authorFlyingMs(this.wet);
    return ms * NEW_TYRES;
  }

  /** Dry or wet speeds for one rival, worked out when they are first needed. */
  _usePlan(c) {
    const key = this.wet ? "planWet" : "planDry";
    if (!c[key]) {
      const ms = c.profile.paceMs * (this._planWet === this.wet ? 1 : this._authorFlyingMs(this.wet) / this._authorFlyingMs(this._planWet));
      c[key] = solvePace(this.track, this.geom, ms, c.styleNow, this.wet);
    }
    const p = c[key];
    c.line = p.line;
    c.plan = p.plan;
    c.paceSens = p.sens;
    c.share = cornerShare(p.grip, c.styleNow);
    c.deploy = p.deploy;
    c.spare = p.spare;
    c.apex = p.apex;
    c.paceMs = p.lapMs;
    this._mixPace(c);
  }

  /** All that changes a rival's speeds during a race, as one factor. */
  _mixPace(c) {
    c.paceMul = speedFactor(c.lapShare + this.basePace / this.pace - 1, c.paceSens);
  }

  /** Nobody drives flat out for a whole race: alone on the road he looks after the car, in a fight he gives all. */
  _raceShare(c) {
    if (this.totalLaps < 3 || c.lap >= this.totalLaps - 1 || c.lap < 2) return 0;
    let ahead = Infinity, behind = Infinity;
    for (let j = -1; j < this.cars.length; j++) {
      const o = j < 0 ? null : this.cars[j];
      if (o === c || (o ? o.retired || o.pitPhase !== "track" : this._ghostPlayer)) continue;
      const d = (o ? o.totalDist : this.playerTotalDist) - c.totalDist;
      if (d > 0) ahead = Math.min(ahead, d); else behind = Math.min(behind, -d);
    }
    const sec = this.geom.totalLen / this.refLapSec; // m a second
    if (Math.min(ahead, behind) < 1.4 * sec) return -0.001;
    // The one who leads knows the gap to the next car, and does no more than he has to
    return ahead === Infinity ? 0.009 * clamp(behind / sec - 1.4, 0, 1.6) / 1.6 : ahead > 6 * sec && behind > 4 * sec ? 0.003 : 0;
  }

  /** What the coming lap of a rival will be like: a little quicker or slower, and now and then a mistake. */
  _planLap(c) {
    const consistency = c.profile.consistency, rand = this._rand;
    c.stint = 0.6 * c.stint + 0.003 * spread(rand); // some spells of a race go better than others
    c.lapShare = 0.0055 * (1.4 - consistency) * 2 * spread(rand) + c.stint + this._raceShare(c);
    c.lapDirty = false;
    c.slipNext = 0;
    if (rand() < MISTAKES_PER_LAP * (2.3 - 1.5 * consistency) * (1 + 0.5 * c.pressure)) {
      const kind = rand();
      c.slipNext = kind < 0.55 ? SLIP_WIDE : kind < 0.85 ? SLIP_APEX : SLIP_SPIN;
      c.slipAt = (0.08 + 0.8 * rand()) * this.geom.totalLen;
    }
    this._mixPace(c);
  }

  /** The plan of his stops for the tyres of this weather. */
  _stints(c) {
    const P = this._pitPath, wet = this.wet, laps = this.scheduledLaps;
    const free = this.limitedSets && Boolean(c.kinds & KIND.W); // after wet tyres two kinds are no longer asked for
    if (c.stints?.wet !== wet || c.stints.free !== free) {
      const loss = pitLoss(this.pitLane, this.geom.totalLen, c.paceMs / 1000, P.len, 1, 0).green;
      c.stints = { wet, free, plan: new StintPlan({ laps, load: P.lapLoad * this.tyreWearRate, tyres: this.tyres, lapSec: c.paceMs / 1000,
        sens: c.paceSens, lossSec: (loss + STOP_RISK_SEC) * c.habits.stop, rule: free ? pitRule("free") : this.rule, wet, taste: c.habits.taste,
        sets: this.limitedSets ? RACE_SETS : null }) };
    }
    return c.stints.plan;
  }

  /** Laps this race will have: the clock can end a long one early. */
  lapsExpected() {
    if (!(this.limitMs < Infinity) || this.totalLaps < this.scheduledLaps) return this.totalLaps;
    let lead = this.playerLap - 1, at = this.playerLapStartMs;
    for (const c of this.cars) if (!c.retired && c.lap - 1 > lead) { lead = c.lap - 1; at = c.lapStartMs; }
    if (lead < 2 || !(at > 0)) return this.totalLaps;
    return Math.min(this.totalLaps, Math.floor(this.limitMs * lead / at) + 2);
  }

  /** The time is up: whoever leads finishes his lap and drives one more. */
  _timeUp() {
    let lap = this._ghostPlayer ? 0 : this.playerLap;
    for (const c of this.cars) if (!c.retired) lap = Math.max(lap, c.lap);
    this.limitMs = Infinity;
    if (lap + 1 >= this.totalLaps) return;
    this.totalLaps = lap + 1;
    this.onRadio?.("The time is up. One more lap after this one.", "race-control");
  }

  /** A new set goes on a rival's car. In the box he may have crossed the line already. */
  _newTyres(c, lap = null) {
    const left = Math.max(1, this.lapsExpected() - c.lap + (c.pitCrossedSF ? 1 : 0));
    let kind = this.planned ? this._stints(c).next(left, c.kinds, this.rule.stops - c.pitStops, c.shelf && newSets(c.shelf)).kind
      : replacementTyres(c.compound, this.wet, Math.max(0, this.totalLaps - c.lap));
    let wear = 0;
    if (c.shelf) ({ kind, wear } = swapSets(c.shelf, kind || leftKind(c.shelf, this.wet), { kind: c.compound, wear: c.tireWear }));
    c.compound = kind;
    c.tireWear = wear;
    c.kinds |= KIND[c.compound];
    c.sets.push({ kind: c.compound, lap: lap ?? (c.pitCrossedSF ? c.lap : c.lap + 1), ...(wear ? { used: true } : {}) });
  }

  /** Difficulty from 0 to 100; during a race the field changes its pace from here on. */
  setLevel(level) {
    const l = clamp(Number(level) || 0, 0, 100);
    this.settings.level = l;
    this.settings.skillMode = nearestLevel(l).id;
    if (!this.active || !this.cars.length) return l;
    this.pace = clamp(1 / levelFactor(l), 0.62, 1.1);
    for (const c of this.cars) if (c.plan) this._mixPace(c);
    return l;
  }

  /** After a race that was too easy or too hard: { level, name } to offer for the next one, or null. */
  levelAdvice() {
    const rows = this.getStandings(), i = rows.findIndex((r) => r.isPlayer);
    const level = levelFromSettings(this.settings);
    if (level === null || i < 0 || rows[i].retired) return null;
    const next = i === 0 ? rows[1] : rows[i - 1];
    if (!next || next.retired) return null;
    const cars = rows.filter((r) => !r.retired).length;
    const to = levelAfterRace(level, i + 1, cars, Math.abs(next.gapSec - rows[i].gapSec), this.refLapSec);
    return to === null ? null : { level: to, name: nearestLevel(to).name, harder: to > level };
  }

  /** The grid message of the engineer. */
  getGridRadioCallout(gridPos = this.playerGridSlot + 1) {
    const p = Math.max(1, Math.round(gridPos || 1));
    if (p === 1) return this._line(LINE_GRID_POLE, GRID_POLE_LINES);
    const v = this._line(LINE_GRID, FOUR) & 1;
    if (p <= 3) {
      return v === 0
        ? `P${p} on the grid. Eyes on the lights, and get a good launch.`
        : `Starting P${p}. Clean getaway, and stay out of trouble into turn 1.`;
    }
    return v === 0
      ? `P${p} on the grid. Keep it clean into turn 1, there's time.`
      : `Starting P${p}. Get through the start, then go after them.`;
  }

  /** Zero-GC rotating variant pick: per-line counter indexing a frozen phrase array. */
  _line(id, arr) {
    const seq = this._lineSeq;
    if (!seq) return arr[0];
    const i = seq[id] % arr.length;
    seq[id] = (seq[id] + 1) & 0xff;
    return arr[i];
  }

  /** Zero-GC micro-sector cumulative reference time lookup along the track (seconds). */
  _distToRefTimeSec(totalDist) {
    const geom = this.geom;
    const totalLen = geom.totalLen;
    const S = geom.S;
    const cumTime = this.wet ? geom.cumWetTime : geom.cumDryTime;
    const lapSec = this.wet ? geom.refWetSec : geom.refDrySec;
    const laps = Math.floor(totalDist / totalLen);
    const sInLap = totalDist - laps * totalLen;
    let idx = Math.floor(sInLap / geom.avgStep) % S;
    if (idx < 0) idx += S;
    for (let k = 0; k < 10; k++) {
      const lo = geom.cumS[idx];
      const hi = lo + geom.segLen[idx];
      if (sInLap >= lo && sInLap <= hi) break;
      if (sInLap < lo) idx = (idx - 1 + S) % S;
      else idx = (idx + 1) % S;
    }
    const f = clamp((sInLap - geom.cumS[idx]) / geom.segLen[idx], 0, 1);
    const t0 = cumTime[idx];
    const t1 = idx + 1 < S ? cumTime[idx + 1] : lapSec;
    return laps * lapSec + t0 + (t1 - t0) * f;
  }

  /** Current total reference lap time in seconds (dry or wet micro-sector table). */
  get refLapSec() {
    return this.wet ? this.geom.refWetSec : this.geom.refDrySec;
  }

  /** Compute accurate micro-sector time gap in seconds between two race distances (positive = aheadDist leads). */
  _timeGapSec(aheadDist, behindDist) {
    return this._distToRefTimeSec(aheadDist) - this._distToRefTimeSec(behindDist);
  }

  /**
   * Zero-GC micro-sector relative track gap in seconds wrapped into [-refLapSec * 0.5, +refLapSec * 0.5].
   * Positive = car is ahead of player on track; negative = car is behind player.
   * Ensures Timing Tower, Battle Pill, and Relative Box (F2) agree 100% on every gap!
   */
  getRelativeTimeSec(carS, playerS = this.playerTotalDist) {
    const lapSec = this.refLapSec;
    if (!(lapSec > 0) || !Number.isFinite(carS) || !Number.isFinite(playerS)) return 0;
    let dt = this._distToRefTimeSec(carS) - this._distToRefTimeSec(playerS);
    const half = lapSec * 0.5;
    if (dt > half || dt < -half) {
      dt = ((((dt + half) % lapSec) + lapSec) % lapSec) - half;
    }
    return dt;
  }

  /** Release standing start brakes on Lights Out! */
  goGreen() {
    if (!this.active) return;
    if (this.resumed) { goAgain(this); return; }
    this.phase = "racing";
    this.raceElapsedMs = 0;
    this.playerLapStartMs = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this._playerWingMissing = false;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
    this.playerNextDrsM = 0;  // m to the next DRS zone; 0 in one, or when there is none
    this.playerDrsOpen = false;
    this.playerGapAheadSec = Infinity;
    this.playerOutLapTimer = 0;
    this._lastPlayerPitLap = 0;
    this._lastPlayerPitMs = -Infinity;
    this._resetVsc();
    this.sessionSectorBestsMs.fill(Infinity);
    this.playerSectorStates.fill(0);
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.lapStartMs = 0;
      c.lastLapMs = null;
      c.bestLapMs = Infinity;
      c.sectorCheckIdx = 0;
      c.sectorStartMs = 0;
      c.sectorBestsMs.fill(Infinity);
      c.sectorStates.fill(0);
      c.giveBackTimer = c.blueFlagTimer = 0;
      c.pressure = 0;
      c.lockupTimer = 0;
      c.lockupSide = 0;
      c.drs = false;
      c.dirtyAirLevel = 0;
      c.reactiveCoverLap = 0;
      c.pitChecked = 0;
      c._lastCloseToPlayerMs = -Infinity;
    }
    this._standingsDirty = true;
    this._resetSpotter();
  }

  _resetVsc(keepRescue = false) {
    this.vsc.active = false;
    this.vsc.remainingSec = 0;
    this.vsc.targetSpeedMps = 0;
    this.vsc.ending = false;
    this._vscCooldownSec = 0;
    this._vscEndingAnnounced = false;
    this._slipToldMs = this._stuckToldMs = -1e9;
    this.sc.reset();
    this.story.reset();
    this._incidentTimes.fill(-999);
    this._incidentCars.fill(-99);
    this._incidentHead = 0;
    this._incidentCount = 0;
    if (keepRescue) return;
    this._rescueLevel = 0;
    this._rescueVsc = false;
    this._rescueVscSec = 0;
    this._obstacleCount = 0;
    for (const o of this._obstacles) o.prevS = NaN;
    this._closed.set(null);
    this._playerStoodSec = 0;
    this.retiredCount = 0;
  }

  /** Reuse the player’s barriers. Build the index only for a race. */
  setWorldColliders(list) {
    this._worldColliders = Array.isArray(list) ? list : null;
    this._barriers = null;
  }

  /**
   * Rescue scene in progress at arclength `s`. Level 1 holds a local yellow there; level 2 (vehicles moving on
   * or beside the road) holds a virtual safety car outside the usual length and cooldown, up to RESCUE_VSC_MAX_SEC.
   */
  setRescueCaution(caution) {
    let level = caution ? Math.max(0, Math.min(2, caution.level | 0)) : 0;
    if (level === 0) this._rescueVscSec = 0;
    else if (level === 2 && this._rescueVscSec >= RESCUE_VSC_MAX_SEC) level = 1; // from here a local yellow must do
    if (level > 0 && Number.isFinite(caution.s)) this._rescueS = wrapS(caution.s, this.geom.totalLen);
    const was = this._rescueLevel;
    this._rescueLevel = level;
    if (!this.active || this.phase !== "racing") return;
    if (level === 2 && !this.vsc.active && !(this.raceElapsedMs - this.sc.overAt < 20000)) { // not in the moment of the green flag
      if (!this.callSafetyCar() && this.triggerVsc(25)) this._rescueVsc = true;
    } else if (level < 2 && was === 2 && this._rescueVsc && this.vsc.active) {
      // Vehicles are clear of the road: run the normal "ending" countdown from here.
      this.vsc.remainingSec = Math.min(this.vsc.remainingSec, 3.5);
      this._rescueVsc = false;
    }
  }

  /** Called only while the player awaits a marshal lift. */
  rejoinClear(pose, vehicles) {
    const site = projectWorldToTrack(this.track, this.geom, pose[0], pose[2], this.playerHintIdx, this._obsProj);
    for (const c of this.cars) {
      if (c.wreck === WRECK_REMOVED) continue;
      if (approachesLift(pose, c.pos[0], c.pos[1], c.pos[2], c.yaw, c.vel[0], c.vel[2], CAR_HALF_L, CAR_HALF_W)) return false;
      // A straight-line sweep misses an approach around a bend or over
      // a crest. Check the rival's road station as well, across lap zero.
      if (c.pitPhase !== "track" || c.retired) continue;
      const ds = signedDeltaS(c.s, site.s, this.geom.totalLen);
      if (ds > 0 && ds < 2 * CAR_HALF_L + LIFT_CLEAR_SEC * c.v &&
          Math.abs(c.lat - site.lat) < 2 * CAR_HALF_W + 0.6 + Math.abs(c.vLat) * LIFT_CLEAR_SEC) return false;
    }
    if (this.sc.on && this.sc.phase !== "gone") {
      const ds = signedDeltaS(this.sc.s, site.s, this.geom.totalLen);
      // The safety car can cross to the pit side as it accelerates
      // (up to 4 m/s²). Hold both edges until it has passed.
      if (ds >= -6 && ds <= 6 + LIFT_CLEAR_SEC * this.sc.v + 2 * LIFT_CLEAR_SEC ** 2) return false;
    }
    if (vehicles) for (const o of vehicles) {
      if (o?.active && approachesLift(pose, o.x, o.y, o.z, o.yaw || 0, o.vx || 0, o.vz || 0, o.halfL || 2, o.halfW || 1)) return false;
    }
    return true;
  }

  /** The stretches where a rescue crew works, and which lane is open there (closed-lane.js). */
  setClosures(list) { this._closed.set(list); }
  /** Is everybody on that side of him (1 left, -1 right) standing too, and more than half a car further back? */
  _leads(c, side) {
    const total = this.geom.totalLen;
    for (const o of this.cars) {
      if (o === c || o.wreck === 3 || (o.lat - c.lat) * side < 0 || Math.abs(o.lat - c.lat) > 4) continue;
      let d = (o.s - c.s) % total; if (d > total / 2) d -= total; else if (d < -total / 2) d += total;
      if (d > -3.2 && d < 7 || d > -9 && d <= -3.2 && o.v > 1.5) return false;
    }
    return true;
  }

  /** Rescue vehicles (pooled list of { active, x, z, halfL, halfW, yaw }) for the rivals to steer round. */
  setObstacles(list, dtSec = 0) {
    let n = 0;
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length && n < MAX_OBSTACLES; i++) {
        const o = list[i];
        if (!o || !o.active || !Number.isFinite(o.x) || !Number.isFinite(o.z)) continue;
        const slot = this._obstacles[n++];
        const pr = projectWorldToTrack(this.track, this.geom, o.x, o.z, slot.hint, this._obsProj);
        slot.hint = pr.idx;
        const ds = signedDeltaS(slot.prevS, pr.s, this.geom.totalLen);
        slot.v = dtSec > 1e-4 && Number.isFinite(slot.prevS) && Math.abs(ds) < 5 ? clamp(ds / dtSec, -5, 40) : 0;
        slot.prevS = pr.s;
        slot.s = pr.s;
        // Half width as seen across the road, so a vehicle parked at an angle takes its real space
        const tan = this.track.tangent[pr.idx];
        const rel = (o.yaw || 0) - Math.atan2(tan[0], tan[2]);
        slot.halfW = Math.abs(Math.cos(rel)) * (o.halfW || 1) + Math.abs(Math.sin(rel)) * (o.halfL || 2);
        slot.halfL = Math.abs(Math.cos(rel)) * (o.halfL || 2) + Math.abs(Math.sin(rel)) * (o.halfW || 1);
        slot.lat = pr.lat;
      }
    }
    for (let i = n; i < this._obstacleCount; i++) this._obstacles[i].prevS = NaN;
    this._obstacleCount = n;
  }

  /** Can this rival's race end here? At most two per race, never on the last lap, and never the last one running. */
  _canRetire(c) {
    if (this.phase !== "racing" || c.retired || c.finished || c.pitPhase !== "track") return false;
    if (this.raceElapsedMs < 4000 || this.retiredCount >= MAX_RETIRED) return false;
    if (this.playerLap >= this.totalLaps || c.lap >= this.totalLaps) return false;
    return this.cars.length - this.retiredCount >= 2;
  }

  _spotBlocked(x, z, r) {
    const list = this._worldColliders;
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      const dx = x - w.pos[0], dz = z - w.pos[2];
      const reach = r + Math.max(w.half[0], w.half[2]) * 1.42;
      if (dx * dx + dz * dz > reach * reach) continue;
      const cy = Math.cos(w.yaw), sy = Math.sin(w.yaw);
      const lx = Math.abs(dx * cy - dz * sy) - w.half[0], lz = Math.abs(dx * sy + dz * cy) - w.half[2];
      if (lx < r && lz < r) return true;
    }
    return false;
  }

  /** The engine is gone: no crash, the car rolls out with smoke behind it. Never with somebody close behind, and not in a bend. */
  _breakDown(c, index) {
    if (this.vsc.active || Math.abs(this.geom.kappa[this.idxAt(c.s)]) > 0.006 || !this._canRetire(c)) return;
    const L = this.geom.totalLen;
    // At a shared speed, leave enough room for the 6.6 m/s² coast and
    // 1.75 s to react. A car closing fast needs the extra distance too.
    if (!this._ghostPlayer && wrapS(c.s - this.playerTotalDist, L) < 28 + 1.75 * Math.max(0, this.playerPrevSpeed - c.v)) return;
    for (const o of this.cars) if (o !== c && !o.retired && wrapS(c.s - o.s, L) < 17 + 1.75 * Math.max(0, o.v - c.v)) return;
    const damage = c.damage;
    this._failCar = -1;
    this._cause = "engine";
    this._retire(c, index, 0.5);
    this._cause = "";
    c.damage = Math.max(damage, 0.15);
    c.smoking = true;
  }

  /** Ends a rival's race: it coasts to the verge and stays there as a wreck for the rescue crews. */
  _retire(c, index, severity, nx = 0, nz = 0, lateralKick = 0, always = false) {
    if (!(always ? !c.retired && c.pitPhase === "track" : this._canRetire(c))) return false;
    c.retired = true;
    c.yawRate = 0;
    c.wreck = WRECK_COASTING;
    c.wreckClock = 0;
    c.wreckLook = 0;
    c.wreckTight = false;
    c.wreckPosed = false;
    c.damage = Math.max(c.damage, RETIRE_DAMAGE);
    c.spinTimer = 0;
    c.drs = false;
    c.wingOpen = 0;
    c.defendTimer = c.giveBackTimer = c.blueFlagTimer = c.lockupTimer = c.slipKind = c.slipNext = c.rejoin = 0;
    c.atkOn = c.boostOn = false;
    this.retiredCount++;
    // Where it will come to rest: the side it is already heading for, unless a barrier or a drop is in the way there.
    const stopDist = Math.max(12, (c.v * c.v) / 15);
    const at = sampleTrackAtS(this.track, this.geom, wrapS(c.s + stopDist, this.geom.totalLen), this._wreckSample);
    const heading = c.lat + (c.vLat + lateralKick) * 1.2;
    const first = heading >= 0 ? 1 : -1;
    c.wreckSide = first;
    c.wreckExtra = 0.9;
    search: for (let k = 0; k < 6; k++) {
      const side = k < 3 ? first : -first;
      const extra = k % 3 === 0 ? 1.7 : k % 3 === 1 ? 1.3 : 0.9;
      const lat = side * (at.width * 0.5 + extra);
      const x = at.cx + at.sx * lat, z = at.cz + at.sz * lat;
      const gy = this.sampleGroundHeight ? this.sampleGroundHeight(x, z) : at.cy + at.sy * lat;
      if (Number.isFinite(gy) && Math.abs(gy - (at.cy + at.sy * lat)) > 0.9) continue;
      if (this._spotBlocked(x, z, 1.15)) continue;
      c.wreckSide = side;
      c.wreckExtra = extra;
      break search;
    }
    // It ends up at an angle to the road, more so after a harder hit
    c.wreckYaw = clamp((c.slipYaw + c.wreckSide * 0.25) * (0.8 + severity * 0.6), -0.95, 0.95);
    this._standingsDirty = true;
    this._emitIncident("ai_retired", c, index, severity, nx, nz);
    if (this._cause === "engine") this.onRadio?.([`Engine failure for ${c.profile.code}. Yellow flags, the car is rolling out.`, `${c.profile.code} has smoke from the engine and is out. Careful there.`,
      `${c.profile.code} is slow, the engine has gone. Yellow flags.`, `No power for ${c.profile.code}, the race is over there. Watch for the car.`][this._line(LINE_OUT, FOUR)], "race-control");
    else this.onRadio?.([`${c.profile.code} is out. Yellow flags, watch for the car beside the road.`, `${c.profile.code} is out of the race. Slow down where the car stands.`,
      `That's the end of the race for ${c.profile.code}. Careful when you come past.`, `${c.profile.code} has stopped for good. Yellow flags there.`][this._line(LINE_OUT, FOUR)], "race-control");
    return true;
  }

  _emitIncident(type, c, index, severity, nx = 0, nz = 0) {
    if (!this.onIncident) return;
    const ev = this._incidentEvent;
    ev.type = type;
    ev.index = index;
    ev.severity = severity;
    ev.code = c.profile.code;
    ev.cause = this._cause;
    ev.pos[0] = c.pos[0]; ev.pos[1] = c.pos[1]; ev.pos[2] = c.pos[2];
    ev.normal[0] = nx; ev.normal[1] = 0; ev.normal[2] = nz;
    this.onIncident(ev);
  }

  /** Coasting, sliding and finally standing still at the verge. Another hit can move a stopped wreck again. */
  _stepWreck(c, index, sample, halfW, dt) {
    if (c.wreck === WRECK_REMOVED) return;
    c.wreckClock += dt;
    c.throttle = 0;
    c.brake = c.braking = 0;
    c.brakeGlow = Math.max(0, c.brakeGlow - dt * 0.4);
    c.rpm = Math.max(0, c.rpm - 5200 * dt);
    c.draftLevel = c.dirtyAirLevel = 0;
    const target = c.wreckSide * (halfW + c.wreckExtra);
    // Barriers come and go along the verge: look a few metres ahead now and then and tuck in beside them.
    if (c.wreck === WRECK_COASTING && --c.wreckLook <= 0 && Math.abs(c.lat) > halfW - 1.5) {
      c.wreckLook = 12;
      const ahead = 1.6 + c.v * 0.22, lat = c.lat + clamp(target - c.lat, -1.2, 1.2);
      const bx = sample.cx + sample.sx * c.lat, bz = sample.cz + sample.sz * c.lat;
      const ax = sample.cx + sample.sx * lat + sample.tx * ahead, az = sample.cz + sample.sz * lat + sample.tz * ahead;
      c.wreckTight = this._spotBlocked(ax, az, 1.15) || this._spotBlocked(bx, bz, 1.15);
      if (c.wreckTight) c.wreckExtra = Math.max(-0.4, c.wreckExtra - 0.35);
      else if (c.wreckExtra < 0.9 && !this._spotBlocked(ax + sample.sx * c.wreckSide * 0.5, az + sample.sz * c.wreckSide * 0.5, 1.15)) c.wreckExtra += 0.25;
    }
    // Still in the way: keep rolling. Beside a barrier it has to do with what room there is.
    const onRoad = Math.abs(c.lat) < halfW + Math.min(0.7, c.wreckExtra - 0.1) || (c.wreckTight && c.wreckClock < 14);
    if (c.wreck === WRECK_COASTING) {
      // A broken car drags itself down; it keeps rolling slowly until it is off the tarmac.
      let dec = (this.wet ? 5.0 : 6.6) + (onRoad ? 0 : 3.2);
      if (onRoad && c.v < 5.5) dec = 0;
      c.v = Math.max(onRoad ? Math.min(c.v, 3.2) : 0, c.v - dec * dt);
      if (onRoad && c.v < 3.2) c.v = Math.min(3.2, c.v + 2.0 * dt);
      const want = clamp((target - c.lat) * 1.1, -1, 1) * Math.min(5.0, 0.6 + c.v * 0.30);
      c.vLat += (want - c.vLat) * Math.min(1, 3.2 * dt);
      if (c.v < 0.25 && Math.abs(c.vLat) < 0.7) {
        c.v = 0;
        c.vLat = 0;
        c.wreck = WRECK_STOPPED;
        c.wreckClock = 0;
      }
    } else if (c.v > 0 || c.vLat !== 0) {
      c.v = Math.max(0, c.v - 11 * dt);
      const lv = Math.max(0, Math.abs(c.vLat) - 9 * dt);
      c.vLat = c.vLat >= 0 ? lv : -lv;
    }
    c.ax = c.v > 0.2 ? -6 : 0;
    c.lat = clamp(c.lat + c.vLat * dt, -(halfW + 3.0), halfW + 3.0);
    const turning = Math.min(1, (0.35 + c.v * 0.10) * dt);
    if (c.v > 0) c.slipYaw += (c.wreckYaw - c.slipYaw) * turning;
    c.steerRad += (c.wreckSide * 0.22 - c.steerRad) * Math.min(1, 4 * dt);
    rollWheels(c, dt);
    c.pitch += (0 - c.pitch) * Math.min(1, 6 * dt);
    c.roll += (c.wreckSide * -0.02 - c.roll) * Math.min(1, 4 * dt);
    const ds = c.v * dt;
    c.s = wrapS(c.s + ds, this.geom.totalLen);
    if (!c.wreckPosed) this._updateCarWorldPos(c, sample);
    if (c.wreck === WRECK_STOPPED && c.wreckClock === 0) this._emitIncident("ai_stopped", c, index, clamp(c.damage, 0.8, 1.1));
  }

  /** The crane holds the wreck: rescue.js gives the pose, app.js forwards it. Null hands it back to the ground. */
  setWreckPose(index, pos, quat = null) {
    const c = this.cars[index];
    if (!c || !c.retired || c.wreck === WRECK_REMOVED) return false;
    c.wreckPosed = !!pos;
    if (pos) {
      c.pos[0] = pos.x; c.pos[1] = pos.y; c.pos[2] = pos.z;
      if (c.mesh) {
        c.mesh.position.set(pos.x, pos.y + 0.30, pos.z);
        if (quat) c.mesh.quaternion.copy(quat);
      }
    }
    return true;
  }

  /** The wreck has been taken away. */
  removeWreck(index) {
    const c = this.cars[index];
    if (!c || !c.retired) return false;
    c.wreck = WRECK_REMOVED;
    c.v = 0; c.vLat = 0;
    c.vel[0] = c.vel[1] = c.vel[2] = 0;
    if (c.mesh) c.mesh.visible = false;
    return true;
  }

  /** Zero-GC lookup of the active official circuit DRS zone containing station `s` (or null). */
  _findActiveDrsZone(s) {
    const zones = this.drsZones;
    if (!zones || !zones.length) return null;
    const totalLen = this.geom.totalLen;
    for (let i = 0; i < zones.length; i++) {
      if (isSInDrsZone(s, zones[i], totalLen)) return zones[i];
    }
    return null;
  }

  /** Dynamically update track wet/dry state during live weather crossover (triggers reactive AI wet/slick stops!). */
  setWet(wet) {
    this.wet = Boolean(wet);
    this._standingsDirty = true;
    for (const c of this.cars) if (c.plan) this._usePlan(c);
  }

  // Race control can call a safety car between a physics step and the
  // spotter poll. Withdraw the old instruction before the announcement.
  _neutralSpotter() {
    this.spotterState.vscActive = true;
    this.spotterState.blueFlagAhead = false;
    this.spotterState.blueFlagFor = "";
    this._spotterBlueFlagHold = 0;
  }

  /** Trigger a Virtual Safety Car (VSC) period (15–18 s default) capping AI pace to ~62% and opening a cheap pit window. */
  triggerVsc(durationSec = 16.5) {
    if (!this.active || this.phase !== "racing") return false;
    const dur = clamp(Number.isFinite(durationSec) ? durationSec : 16.5, 5.0, 25.0);
    const refSec = this.wet ? this.geom.refWetSec : this.geom.refDrySec;
    const avgRaceV = this.geom.totalLen / Math.max(10, refSec);
    this.vsc.active = true;
    this._lapHadVsc = true;
    this.vsc.remainingSec = dur;
    this.vsc.targetSpeedMps = Math.max(20, avgRaceV * 0.62);
    this.vsc.ending = dur <= 3.5;
    this._vscEndingAnnounced = false;
    // (VSC radio is announced exactly once here; the spotter poll no longer repeats it.)
    this._neutralSpotter();
    this.onRadio?.("Virtual safety car. Slow down and hold your place.", "race-control", "vsc");
    return true;
  }

  /** The real safety car, in a race that is long enough for it. False: only the virtual one is possible. */
  callSafetyCar(leads = false) {
    if (this.vsc.active || this._vscCooldownSec > 0 || !(leads ? this.sc.lead() : this.sc.call())) return false;
    this.vsc.active = true;
    this.vsc.ending = false;
    this.vsc.remainingSec = 0;
    this._vscEndingAnnounced = this._rescueVsc = false;
    this._lapHadVsc = true;
    this._neutralSpotter();
    this.onRadio?.(leads ? "It is wet. We start behind the safety car, no passing." : "Safety car is out. Close up to the queue, no passing.", "race-control", "safety_car");
    return true;
  }

  /** The leader has crossed the line after a safety car. */
  _safetyCarOver() {
    this.vsc.active = this.vsc.ending = false;
    this.vsc.targetSpeedMps = 0;
    this._vscCooldownSec = 45;
    this.onRadio?.("Green flag. Go, go, go.", "race-control", "green_flag");
  }

  /** Is the player's car in the pit lane? */
  get playerInPits() { return Number.isFinite(this._pitPath?.playerAt); }

  /** Where the safety car is drawn: the road under it, the way ahead and to its left. */
  safetyCarAt() {
    const at = this._scAt, sm = sampleTrackAtS(this.track, this.geom, this.sc.s - this.sc.v * (this._backSec ?? 0), this._wreckSample), lat = this.sc.lat;
    at.x = sm.cx + sm.sx * lat; at.y = sm.cy + sm.sy * lat; at.z = sm.cz + sm.sz * lat;
    at.tx = sm.tx; at.ty = sm.ty; at.tz = sm.tz; at.sx = sm.sx; at.sy = sm.sy; at.sz = sm.sz;
    at.lean = -sm.kappa * this.sc.v * this.sc.v;
    at.steer = -sm.kappa * 2.85;
    return at;
  }

  /** Sample of the track at arclength `s`. */
  idxAt(s) {
    const { S, cumS, segLen, avgStep, totalLen } = this.geom, at = wrapS(s, totalLen);
    let i = Math.min(S - 1, Math.floor(at / avgStep));
    while (i > 0 && at < cumS[i]) i--;
    while (i < S - 1 && at >= cumS[i] + segLen[i]) i++;
    return i;
  }

  /** Is `s` in a place where nobody may overtake? */
  isYellowAt(s) {
    if (this.vsc.active) return true;
    const L = this.geom.totalLen;
    if (this._rescueLevel > 0) {
      const d = signedDeltaS(s, this._rescueS, L);
      if (d > -14 && d < 150) return true;
    }
    for (let i = 0; i < this.cars.length; i++) {
      if (incidentYellowAt(s, this.cars[i], L)) return true;
    }
    return false;
  }

  /** Leave the channel to the spotter until both sides have stayed clear. */
  _clearForPass(c) {
    const spot = this.spotterState;
    return this.playerPosInit && Number.isFinite(this.playerTotalDist) && Number.isFinite(this.playerPrevSpeed) && this.playerPrevSpeed >= 10 &&
      !this._ghostPlayer && !this.playerInPits && !this.vsc.active && !this.sc.on && !spot.yellowAhead &&
      !spot.carLeft && !spot.carRight && this._spotterLeftClearHold >= 0.45 && this._spotterRightClearHold >= 0.45 &&
      c.pitPhase === "track" && !c.pitComing && c.rejoin <= 0 && !c.retired && !c.finished && c.spinTimer === 0 &&
      Number.isFinite(c.totalDist) && Number.isFinite(c.s) && Number.isFinite(c.v) && c.v >= 11 && this.canCoachPass?.() !== false;
  }

  /** Code for the engineer's secondary lockup call, or silence after a race report. */
  getRivalLockupAhead(player) {
    if (!this.active || this.phase !== "racing" || !(this.raceElapsedMs - this._slipToldMs > 5000) ||
        !Number.isFinite(player?.speed) || player.speed < 10 || !player.pos || !player.quat) return "";

    const q = player.quat, p = player.pos, len = this.geom.totalLen;
    let best = 44, code = "", here;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      // Spins share the smoke timer. Only a current braking mistake qualifies.
      if (!(c?.lockupTimer > 0.08 && c.lockupTimer <= 0.45) || (c.slipKind !== SLIP_WIDE && c.slipKind !== SLIP_APEX) ||
          c.slipQuiet || !c.pos || !c.code || !this._clearForPass(c)) continue;
      // The spotter owns the first five metres. Across a hairpin, a short
      // straight-line distance can hide a long way round by road.
      here ??= wrapS(this.playerTotalDist, len);
      const ds = signedDeltaS(here, c.s, len);
      if (!(ds >= 5 && ds < 46)) continue;
      const fx = 2 * (q[0] * q[2] + q[3] * q[1]), fz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
      const dx = c.pos[0] - p[0], dz = c.pos[2] - p[2], forward = dx * fx + dz * fz;
      if (forward > 3 && forward < best && dx * dx + dz * dz < 46 * 46) {
        best = forward;
        code = c.code;
      }
    }
    return code;
  }

  /** Speed everybody keeps to at a place while the virtual safety car is out. */
  _vscSpeedAt(idx) {
    if (this.sc.on) return this.sc.limitAt(idx);
    return Math.max(20, (this.wet ? this.geom.baseWetSpeeds : this.geom.baseDrySpeeds)[idx] * 0.62);
  }

  /** Record a heavy incident on `carKey` (-1 = player, 0..7 = AI index); triggers VSC if >=2 distinct cars crash within 2.5 s. */
  _recordHeavyIncident(carKey, timeSec) {
    if (this.phase !== "racing" || this.raceElapsedMs < 1500) return;
    const times = this._incidentTimes;
    const cars = this._incidentCars;
    const h = this._incidentHead;
    times[h] = timeSec;
    cars[h] = carKey;
    this._incidentHead = (h + 1) & 7;
    if (this._incidentCount < 8) this._incidentCount++;

    if (this.vsc.active || this._vscCooldownSec > 0) return;
    let distinct = 0;
    for (let i = 0; i < this._incidentCount; i++) {
      if (timeSec - times[i] > 2.5) continue;
      const cid = cars[i];
      let seenBefore = false;
      for (let j = 0; j < i; j++) {
        if (timeSec - times[j] <= 2.5 && cars[j] === cid) {
          seenBefore = true;
          break;
        }
      }
      if (!seenBefore) distinct++;
      if (distinct >= 2) break;
    }
    if (distinct >= 2) {
      const dur = 15.0 + ((this.totalContacts * 7 + (h * 3)) % 4) * 0.9; // 15.0..17.7 s
      this.triggerVsc(dur);
    }
  }

  /**
   * Only the wake used by the player's front wing at 400 Hz. Keep the stronger of
   * the estimate before rivals moved and the reference-time gap after they moved.
   * The latter uses interpolated curvature and the player's lap even for lapped cars.
   */
  getPlayerDirtyAir(playerSpeed = null) {
    if (!this.active || this.phase !== "racing") return 0;
    let best = this.playerDirtyAirBest;
    const pSpd = Number.isFinite(playerSpeed) ? playerSpeed : this.playerPrevSpeed;
    if (!(pSpd > 30) || !this.cars.length || best >= 1) return dirtyAirAmount(best);

    const base = this.playerTotalDist, len = this.geom.totalLen, s = wrapS(base, len);
    const absK = Math.abs(sampleTrackAtS(this.track, this.geom, s, this._sampleBuf).kappa);
    if (!(absK > 0.004)) return dirtyAirAmount(best);

    const lat = this._projBuf.lat;
    let playerTime;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.pitPhase !== "track" || c.spinTimer > 0 || !(c.v > 22)) continue;
      const ds = signedDeltaS(s, c.s, len);
      if (ds <= 0.5 || ds > 120) continue;
      const absDLat = Math.abs(c.lat - lat);
      if (!(absDLat < 3.6)) continue;
      playerTime ??= this._distToRefTimeSec(base);
      const gap = this._distToRefTimeSec(base + ds) - playerTime;
      if (gap > 0 && gap < 1.2) {
        const da = wakeStrength(gap, absDLat, pSpd, absK);
        if (da > best) best = da;
      }
    }
    return dirtyAirAmount(best);
  }

  /**
   * Zero-allocation live player aero context for AI Race mode.
   * Returns `{ inSlipstream, slipstreamAmt, inDirtyAir, dirtyAirAmt, drsEligible, drsZoneId, aheadGapSec }`.
   */
  getPlayerAeroContext(playerS = null, playerSpeed = null, curvature = null) {
    const out = this._playerAeroCtx;
    if (!this.active || this.phase !== "racing") {
      out.inSlipstream = false;
      out.slipstreamAmt = 0;
      out.inDirtyAir = false;
      out.dirtyAirAmt = 0;
      out.drsEligible = false;
      out.drsZoneId = 0;
      out.aheadGapSec = Infinity;
      return out;
    }

    const totalLen = this.geom.totalLen;
    const hasExplicitS = Number.isFinite(playerS);
    const pS = hasExplicitS ? wrapS(playerS, totalLen) : wrapS(this.playerTotalDist, totalLen);
    const pSpd = Number.isFinite(playerSpeed) ? playerSpeed : this.playerPrevSpeed;
    const absK = Number.isFinite(curvature)
      ? Math.abs(curvature)
      : Math.abs(sampleTrackAtS(this.track, this.geom, pS, this._sampleBuf).kappa);

    let minGapSec = Infinity;
    let bestSlip = 0;
    let bestDirty = 0;
    const pLat = this._projBuf.lat;
    const baseDist = this.playerTotalDist;

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.pitPhase !== "track" || c.spinTimer > 0) continue;
      const ds = signedDeltaS(pS, c.s, totalLen);
      if (ds <= 0.5 || ds > 120.0) continue;
      const gap = this._timeGapSec(baseDist + ds, baseDist);
      if (gap > 0 && gap < minGapSec) minGapSec = gap;
      const absDLat = Math.abs(c.lat - pLat);
      if (ds > 3.5 && ds < 30.0 && c.v > 20 && absDLat < 1.95) {
        const tow = (1 - (ds - 3.5) / 26.5) * (1 - absDLat / 1.95);
        if (tow > bestSlip) bestSlip = tow;
      }
      if (gap > 0 && gap < 1.2 && pSpd > 30 && absK > 0.004 && c.v > 22 && absDLat < 3.6) {
        const da = wakeStrength(gap, absDLat, pSpd, absK);
        if (da > bestDirty) bestDirty = da;
      }
    }

    const slipAmt = clamp(hasExplicitS ? bestSlip : Math.max(bestSlip, this.playerDraftBest), 0, 1);
    const dirtyAmt = clamp(hasExplicitS ? bestDirty : Math.max(bestDirty, this.playerDirtyAirBest), 0, 1);
    const drsZone = this._findActiveDrsZone(pS);
    const drsZoneId = drsZone ? drsZone.id : 0;
    const drsEligible = !this.wet && !this.vsc.active && !this._playerWingMissing && drsZoneId > 0;

    out.inSlipstream = slipAmt > 0.05 && pSpd > 20;
    out.slipstreamAmt = out.inSlipstream ? slipAmt : 0;
    out.inDirtyAir = dirtyAmt > 0.04;
    out.dirtyAirAmt = out.inDirtyAir ? dirtyAmt : 0;
    out.drsEligible = drsEligible;
    out.drsZoneId = drsZoneId;
    out.aheadGapSec = minGapSec;
    return out;
  }

  /**
   * Prepare live rival qualifying tower schedule for `qualify_race` (keeps 3D rival meshes hidden
   * so player drives solo on track while `#raceTower` populates live rival sectors & flying laps!).
   */
  startQualifying(gridResponse = null, settings = {}, { wet = false, playerTeamId = DEFAULT_TEAM_ID, playerBestMs = null, referenceMs = null } = {}) {
    this.settings = { ...DEFAULT_RACE_SETTINGS, ...settings, raceFormat: "qualify_race" };
    this.wet = !!wet;
    this.playerTeam = resolveTeamLivery(playerTeamId);
    this.gridMeta = gridResponse ?? buildLocalFallbackGrid({ ...this.settings, playerTeamId: this.playerTeam.id, wet: this.wet });
    this._planWet = this.wet;
    this._rand = seeded(Number.isFinite(this.settings.seed) ? this.settings.seed : Math.floor(Math.random() * 4294967296));
    const totalLen = this.geom.totalLen;
    const s0Frac = clamp(this._sectorS0 / Math.max(1, totalLen), 0.22, 0.44);
    const s1Frac = clamp((this._sectorS1 - this._sectorS0) / Math.max(1, totalLen), 0.22, 0.44);
    const s2Frac = Math.max(0.16, 1 - s0Frac - s1Frac);

    for (const mesh of this._meshPool.values()) mesh.visible = false;
    this.cars = [];
    this._carById.clear();
    this.sessionSectorBestsMs.fill(Infinity);
    this.playerSectorStates.fill(0);
    this.playerBestLapMs = null;
    this.playerFinishTimeMs = null;
    this.victoryLap = false;
    this._victoryStart = 0;
    this.playerOut = this.playerCarLeft = false;
    this._playerIdle = 0;
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = 0;
    this.playerCompound = this.wet ? "W" : "S";
    this.playerPitStops = 0;
    this.playerOutLapTimer = 0;
    this._qualiClockSec = 0;
    this._resetVsc();

    // The race that follows starts with these drivers and these lap times
    const field = this._field(this.gridMeta.rivals, playerBestMs, referenceMs);
    this._qualiField = { key: this._fieldKey(), basePace: this.basePace, rivals: field };
    const flying = this.settings.qualiFormat === "laps";
    const refMs = field.reduce((a, r) => a + r.qualiMs, 0) / Math.max(1, field.length);

    for (let i = 0; i < field.length; i++) {
      const prof = field[i];
      const towerHex = prof.teamId === "nocturne" ? prof.accentHex : prof.colorHex;
      // Two attempts: the better one counts. From standstill there is only one, driven at the same time as the player's.
      const hotMs = prof.qualiMs, firstMs = Math.round(hotMs * (1.004 + 0.008 * this._rand()));
      const secondBetter = this._rand() < 0.7;
      const aMs = flying ? (secondBetter ? firstMs : hotMs) : hotMs, bMs = secondBetter ? hotMs : firstMs;
      const startOff = flying ? (refMs / 1000) * 1.22 + i * 4.5 : 0.8 + i * 1.6;
      const split = (ms) => {
        const lead = (this._rand() - 0.5) * 0.008, a = Math.round(ms * (s0Frac + lead)), b = Math.round(ms * (s1Frac - lead / 2));
        return new Float64Array([a, b, ms - a - b]);
      };
      const marks = (from, sec) => new Float64Array([from + sec[0] / 1000, from + (sec[0] + sec[1]) / 1000, from + (sec[0] + sec[1] + sec[2]) / 1000]);
      const aSec = split(aMs), bSec = split(bMs), aMarks = marks(startOff, aSec), bMarks = marks(aMarks[2], bSec);
      if (!flying) bMarks.fill(Infinity);

      const carState = {
        idx: i,
        id: prof.id,
        code: prof.code,
        profile: prof,
        hexCss: "#" + (towerHex >>> 0).toString(16).padStart(6, "0"),
        mesh: null,
        gridSlot: i,
        gridAt: 0,
        s: 0,
        lat: 0,
        v: 0,
        vLat: 0,
        ax: 0,
        yaw: 0,
        steerRad: 0,
        spinRad: 0,
        spinTurns: 0,
        shownSpin: 0,
        gear: 1,
        rpm: 1200,
        throttle: 0,
        onIt: 1, brake: 0, braking: 0,
        brakeGlow: 0,
        overrunPop: 0,
        draftLevel: 0,
        dirtyAirLevel: 0,
        drs: false,
        damage: 0,
        smoking: false,
        spinTimer: 0,
        tactic: "push",
        lap: 1,
        lastLapMs: null,
        bestLapMs: Infinity,
        sectorCheckIdx: 0,
        sectorStartMs: 0,
        sectorBestsMs: new Float64Array(3).fill(Infinity),
        lastSectors: new Float64Array(3),
        sectorStates: new Uint8Array(3),
        compound: this.wet ? "W" : "S",
        tireTempC: 86,
        tireWear: 0,
        pitStops: 0,
        plannedPitLap: 0,
        reactiveCoverLap: 0,
        _lastCloseToPlayerMs: -Infinity,
        pitReason: "",
        totalDist: 0,
        finished: false,
        finishTimeMs: null,
        pos: [0, 0, 0],
        was: [0, 0, 0],
        shown: [0, 0, 0],
        vel: [0, 0, 0],
        racePos: i + 1,
        gapSec: 0,
        pitPhase: "track",
        lockupTimer: 0,
        lockupSide: 0,
        rainLightPhase: 0,
        qStartOffsetSec: startOff,
        qBankerLapMs: aMs,
        qHotLapMs: bMs,
        qStage: 0,
        qBankerMarks: aMarks,
        qHotMarks: bMarks,
        qBankerSectors: aSec,
        qHotSectors: bSec,
      };
      this.cars.push(carState);
      this._carById.set(prof.id, carState);
    }

    this.active = true;
    this.phase = "qualifying";
    this._standingsDirty = true;
    return this.getStandings();
  }

  /**
   * Zero-GC live Qualifying Tower simulation tick during `qualify_race`.
   * Progressively populates rival sector colors (yellow/green/purple) and flying lap times
   * so `#raceTower` comes alive during qualifying instead of sitting static!
   */
  stepQualifyingTower(dtSec, lapProgress = 0, playerBestMs = null) {
    if (!this.cars.length || this.phase !== "qualifying") {
      this.startQualifying(this.gridMeta, this.settings, { wet: this.wet, playerTeamId: this.playerTeam?.id ?? DEFAULT_TEAM_ID });
    }
    const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
    this._qualiClockSec += dt;
    const prog = clamp(Number.isFinite(lapProgress) ? lapProgress : 0, 0, 1);
    this.playerProgress = prog;
    if (Number.isFinite(playerBestMs) && playerBestMs > 0) {
      if (this.playerBestLapMs === null || playerBestMs < this.playerBestLapMs) {
        this.playerBestLapMs = Math.round(playerBestMs);
        this._standingsDirty = true;
      }
    }

    const refSec = this.wet ? this.geom.refWetSec : this.geom.refDrySec;
    const effTime = this._qualiClockSec;
    let changed = false;

    const applySector = (c, sIdx, durMs) => {
      if (sIdx === 0) {
        c.sectorStates[1] = 0;
        c.sectorStates[2] = 0;
      }
      if (durMs < this.sessionSectorBestsMs[sIdx]) {
        this.sessionSectorBestsMs[sIdx] = durMs;
        if (durMs < c.sectorBestsMs[sIdx]) c.sectorBestsMs[sIdx] = durMs;
        c.sectorStates[sIdx] = 3; // purple
      } else if (durMs < c.sectorBestsMs[sIdx]) {
        c.sectorBestsMs[sIdx] = durMs;
        c.sectorStates[sIdx] = 2; // green
      } else {
        c.sectorStates[sIdx] = 1; // yellow
      }
    };

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.qStage >= 6) continue;
      // Stages 0..2 = banker lap S1/S2/S3; Stages 3..5 = flying hot lap S1/S2/S3
      while (c.qStage < 6) {
        const isHot = c.qStage >= 3;
        const sIdx = isHot ? (c.qStage - 3) : c.qStage;
        const markT = isHot ? c.qHotMarks[sIdx] : c.qBankerMarks[sIdx];
        if (effTime < markT) break;
        const secMs = isHot ? c.qHotSectors[sIdx] : c.qBankerSectors[sIdx];
        applySector(c, sIdx, secMs);
        if (sIdx === 2) {
          const lapMs = isHot ? c.qHotLapMs : c.qBankerLapMs;
          c.lastLapMs = lapMs;
          if (lapMs < c.bestLapMs) c.bestLapMs = lapMs;
          c.lap = isHot ? 2 : 1;
        }
        c.qStage++;
        changed = true;
      }
    }

    if (changed) this._standingsDirty = true;
    return this.getStandings();
  }

  /** Zero-GC per-sector timing classifier (1=yellow, 2=green PB, 3=purple session best). */
  _recordCarSector(c, sectorIdx, nowMs) {
    const dur = nowMs - c.sectorStartMs;
    c.sectorStartMs = nowMs;
    if (sectorIdx === 0) {
      c.sectorStates[1] = 0;
      c.sectorStates[2] = 0;
    }
    c.lastSectors[sectorIdx] = dur;
    if (dur > 1500) {
      if (dur < this.sessionSectorBestsMs[sectorIdx]) {
        this.sessionSectorBestsMs[sectorIdx] = dur;
        if (dur < c.sectorBestsMs[sectorIdx]) c.sectorBestsMs[sectorIdx] = dur;
        c.sectorStates[sectorIdx] = 3;
      } else if (dur < c.sectorBestsMs[sectorIdx]) {
        c.sectorBestsMs[sectorIdx] = dur;
        c.sectorStates[sectorIdx] = 2;
      } else {
        c.sectorStates[sectorIdx] = 1;
      }
    }
  }

  // Road timing follows forward travel, including a slide. The pit lane
  // crosses its own timing plane and retired cars can still roll.
  _timeOnTrack(c, prevS, totalLen) {
    if (c.finished || c.retired || c.pitPhase !== "track" ||
        (this.phase !== "racing" && this.phase !== "cooldown")) return;
    if (c.sectorCheckIdx === 0 && prevS < this._sectorS0 && c.s >= this._sectorS0 && c.s < totalLen * 0.85) {
      this._recordCarSector(c, 0, this.raceElapsedMs);
      c.sectorCheckIdx = 1;
    } else if (c.sectorCheckIdx === 1 && prevS < this._sectorS1 && c.s >= this._sectorS1 && c.s < totalLen * 0.95) {
      this._recordCarSector(c, 1, this.raceElapsedMs);
      c.sectorCheckIdx = 2;
    }
    const frac = c.s / totalLen;
    if (frac > 0.35 && frac < 0.72) c.passedHalf = true;
    if (c.passedHalf && prevS > totalLen * 0.80 && c.s < totalLen * 0.20) {
      c.passedHalf = false;
      this._completeCarLap(c, this.raceElapsedMs);
    }
  }

  /** Zero-GC AI lap crossing timer & best-lap recorder. */
  _completeCarLap(c, nowMs) {
    c.recovered = 0;
    if (c.sectorCheckIdx <= 2) {
      this._recordCarSector(c, 2, nowMs);
    }
    const lapMs = Math.round(nowMs - c.lapStartMs);
    c.lapStartMs = nowMs;
    c.sectorStartMs = nowMs;
    c.sectorCheckIdx = 0;
    if (lapMs > 12_000) {
      c.lastLapMs = lapMs;
      if (lapMs < c.bestLapMs) c.bestLapMs = lapMs;
    }
    if (c.finished) return;
    c.lapsDone = c.lap;
    if (c.lap >= this.totalLaps || this._leaderHome) {
      c.finished = true;
      c.finishTimeMs = Math.round(nowMs);
      this._leaderHome = true;
      this._standingsDirty = true;
      this.stewards.atFlag(c.idx);
      if (this.onClassified) this.onClassified(this.getStandings().find((r) => r.id === c.profile.id));
    } else {
      if (c.pitPhase === "track") this.stewards.overLine(this, c.idx);
      c.lap++;
      this._planLap(c);
    }
  }

  /** The race does not wait for ever for a car that is stuck: once the first rival is home, 25 s on the spot end it. */
  _watchForStrandedPlayer(dt, x, z, speed) {
    let home = false, allOut = this.cars.length > 0;
    for (let i = 0; i < this.cars.length; i++) {
      if (this.cars[i].finished) home = true;
      if (!this.cars[i].retired) allOut = false;
    }
    if (!home && !allOut) return;
    if (this._playerIdle === 0 || Math.hypot(x - this._playerIdleX, z - this._playerIdleZ) > 8) {
      this._playerIdleX = x;
      this._playerIdleZ = z;
      this._playerIdle = 0;
    }
    const was = Math.ceil(25 - this._playerIdle);
    this._playerIdle += dt;
    const left = Math.ceil(25 - this._playerIdle);
    if (left !== was && left <= 15 && left > 0) this.onLapProgress?.({ type: "last_call", seconds: left, home });
    // Someone who drives on in the last second needs a moment to get anywhere
    if (this._playerIdle < 25 || (speed > 2 && this._playerIdle < 30)) return;
    this.playerOut = true;
    this._endRace(0);
  }

  /** The player crosses the line for the last time. With a listener for it the field drives on for a while. */
  _playerFlag(lap, lapMs) {
    this.playerFinishTimeMs = Math.round(this.raceElapsedMs);
    this._leaderHome = true;
    this._lastLapMs = lapMs;
    this._standingsDirty = true;
    this.stewards.atFlag(PLAYER);
    this.phase = "cooldown";
    this._holdSec = COOLDOWN_SEC;
    if (!this.onPlayerFlag) { this._endRace(lapMs); return; }
    const standings = this.getStandings(), row = standings.find((r) => r.isPlayer);
    this.onClassified?.(row);
    this.onPlayerFlag({ place: row.pos, timeMs: this.playerFinishTimeMs, lapMs, lapsDown: row.lapsDown, lap, standings });
  }

  /** Extend the ordinary run-off only for a confirmed local winner.
   * A time penalty can still move an unfinished rival ahead at the line. */
  startVictoryLap() {
    if (this.phase !== "cooldown" || this.victoryLap || this._alone || this.playerCarTaken ||
        this.vsc.active || this.sc.on || this.playerInPits) return false;
    const winner = this.getStandings()[0];
    if (!winner?.isPlayer || !winner.finished || winner.retired || winner.penaltySec > 0 ||
        winner.lapsDone !== this.totalLaps) return false;
    this.victoryLap = true;
    this._victoryStart = this.playerTotalDist;
    // Leave room for a gentle lap, with a limit for a car going in circles.
    this._holdSec = Math.max(150, Math.min(480, this._lastLapMs * .003));
    return true;
  }

  /** Ends the time after the flag at once, for a player who wants his result. */
  endCooldown() {
    if (this.phase === "cooldown" || this.phase === "red") this._endRace();
  }

  _endRace(lapMs = this._lastLapMs ?? 0) {
    if (this._halt && suspend(this)) return;
    this.victoryLap = false;
    if (!this._redRows) this._driveHome();
    const red = Boolean(this._redRows);
    this.phase = "finished";
    this._standingsDirty = true;
    this.onLapProgress?.({ type: "race_finished", lap: this.playerLap, lapMs, red, standings: this.getStandings() });
  }

  /**
   * Whoever is still on the road is driven to the line in the background, a lap in a few hundredths of a second, so that
   * every time in the result comes from a crossing. The cars on the screen stay where they are.
   */
  _driveHome() {
    const rest = this.cars.filter((c) => !c.finished && !c.retired && c.plan);
    if (!rest.length) return;
    const now = this.raceElapsedMs, phase = this.phase, dist = this.playerTotalDist, vsc = { ...this.vsc };
    this.sc.reset();
    const stepped = this._steppedSec, stepSec = this._stepSec;
    const heard = { onRadio: this.onRadio, onIncident: this.onIncident, onCarContact: this.onCarContact, onLapProgress: this.onLapProgress, onClassified: this.onClassified };
    this.onRadio = this.onIncident = this.onCarContact = this.onLapProgress = this.onClassified = null;
    const before = this.cars.map((c) => ({
      ...c, mesh: null, pos: [...c.pos], was: [...c.was], shown: [...c.shown], vel: [...c.vel], sectorBestsMs: c.sectorBestsMs.slice(), sectorStates: c.sectorStates.slice(),
      pitEntryStartPos: [...c.pitEntryStartPos],
    }));
    const bests = this.sessionSectorBestsMs.slice(), still = this._still ??= { pos: [0, 0, 0], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
    const at = this.track.center[this.playerHintIdx];
    still.pos[0] = at[0]; still.pos[1] = at[1]; still.pos[2] = at[2];
    this._alone = true;
    this._leaderHome = true;
    this.phase = "racing";
    this.vsc.active = false;
    const until = now + 1000 * 6 * this.refLapSec;
    while (this.raceElapsedMs < until && rest.some((c) => !c.finished && !c.retired)) this.stepPhysics(0.02, null, still);
    this._alone = false;
    this.phase = phase;
    this.raceElapsedMs = now;
    this.playerTotalDist = dist;
    this.playerPosInit = false;
    this._steppedSec = stepped;
    this._stepSec = stepSec;
    Object.assign(this.vsc, vsc);
    Object.assign(this, heard);
    this.sessionSectorBestsMs.set(bests);
    const rows = [];
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i], { finished, finishTimeMs, lapsDone, bestLapMs, lastLapMs, pitStops, compound, kinds } = c;
      Object.assign(c, before[i], { mesh: c.mesh, finishTimeMs, lapsDone, bestLapMs, lastLapMs });
      if (finished && !before[i].finished) {
        c.finished = true;
        // The parked model still wears its old tyres. Its classification
        // includes work completed on the way to the timing line.
        c.finishService = { pitStops, compound, kinds };
        rows.push(c.profile.id);
      }
    }
    this._standingsDirty = true;
    if (this.onClassified) for (const r of this.getStandings().filter((x) => rows.includes(x.id))) this.onClassified(r);
  }

  /**
   * Stops the race, for example after a serious accident: everybody slows down and comes back to the pits. A long race is
   * started again (race-restart.js); otherwise the order at this moment is the result. `holdSec` is how long the cars are still seen driving.
   */
  redFlag({ reason = "", holdSec = RED_HOLD_SEC } = {}) {
    if (!this.active || (this.phase !== "racing" && this.phase !== "cooldown")) return false;
    const story = this.story, kept = (this._halt = canGoOn(this) ? stopOrder(this) : null) && { ...story };
    this._redRows = this._stoppedRows();
    this.phase = "red";
    this.victoryLap = false;
    this._holdSec = kept ? Math.min(HOLD_SEC, holdSec) : holdSec;
    this._resetVsc(true);
    if (kept) Object.assign(story, kept); // it goes on
    this._resetSpotter();
    this.onRadio?.(kept ? "Red flag. Slow down. The race will be started again." : "Red flag, the race is stopped. Slow down and bring the car back to the pits.", "race-control", "red_flag");
    this.onRedFlag?.({ reason, goesOn: Boolean(kept) });
    return true;
  }

  /** The driver of a rival's car is hurt: his race is over, and `out` keeps him from starting until somebody clears it. */
  markHurt(index, { level = 1 } = {}) {
    const c = this.cars[index];
    if (!c) return null;
    c.hurt = Math.max(c.hurt ?? 0, level);
    if (!c.retired) this._retire(c, index, 1, 0, 0, 0, true);
    this._standingsDirty = true;
    return c.profile.id;
  }

  /** Record player's completed sector (0..2) against the live field session bests (returns 1=yellow, 2=green, 3=purple). */
  recordPlayerSector(sectorIdx, sectorMs, isPersonalBest = false) {
    const idx = sectorIdx | 0;
    if (idx < 0 || idx > 2 || !Number.isFinite(sectorMs) || sectorMs <= 0) return 0;
    if (idx === 0) {
      this.playerSectorStates[1] = 0;
      this.playerSectorStates[2] = 0;
    }
    let state = 1;
    if (sectorMs < this.sessionSectorBestsMs[idx]) {
      this.sessionSectorBestsMs[idx] = sectorMs;
      state = 3;
    } else if (isPersonalBest) {
      state = 2;
    }
    this.playerSectorStates[idx] = state;
    this._standingsDirty = true;
    return state;
  }

  /** Record a completed service and let nearby rivals consider an undercut. */
  /** Limited sets: takes one of this kind from the player's shelf for the one that came off, { kind, wear, state }. */
  takePlayerSet(kind, old) { return this.playerShelf ? swapSets(this.playerShelf, kind, old) : null; }

  /** `used`: the set has been driven on before. */
  recordPlayerPitStop(compound = "M", used = false) {
    if (this.phase === "racing" || this.phase === "qualifying") this.playerPitStops++; // a set fitted while the race is stopped is no stop
    this._lastPlayerPitLap = this.playerLap;
    this._lastPlayerPitMs = this.raceElapsedMs;
    if (this.wet) {
      this.playerCompound = "W";
    } else {
      const c = typeof compound === "string" ? compound.toUpperCase() : "";
      if (c === "S" || c === "M" || c === "H") {
        this.playerCompound = c;
      } else {
        this.playerCompound = this.playerCompound === "S" ? "M" : "S";
      }
    }
    this.playerOutLapTimer = 12.0;
    this.playerKinds |= KIND[this.playerCompound];
    this.playerSets.push({ kind: this.playerCompound, lap: this.playerLap, ...(used ? { used } : {}) });

    // A close rival can move a worthwhile stop forward to cover the player.
    if (this.phase === "racing" && this.playerLap >= 2 && this.playerLap < this.totalLaps) {
      for (let i = 0; i < this.cars.length; i++) {
        const car = this.cars[i];
        if (car.pitPhase !== "track" || car.finished || car.lap >= this.totalLaps) continue;
        if (car.pitStops >= this.playerPitStops) continue;
        const curGap = Math.abs(this._timeGapSec(car.totalDist, this.playerTotalDist));
        const wasCloseBeforePit = (this.raceElapsedMs - car._lastCloseToPlayerMs) <= 22_000;
        if (curGap <= 2.6 || wasCloseBeforePit) {
          const coverLap = Math.min(this.totalLaps - 1, Math.max(car.lap, this.playerLap + 1));
          if (coverLap >= 2 && coverLap < this.totalLaps) {
            car.reactiveCoverLap = coverLap;
          }
        }
      }
    }
    this._standingsDirty = true;
  }

  /** The HUD, standings and radio report operational straight mode. */
  setPlayerDrs(open = false) {
    this.playerDrsOpen = Boolean(open) && !this._playerWingMissing;
  }

  /** The way through the pit lane: metres up to each point of it, and the stretch of track beside it. */
  _measurePitLane() {
    const wps = this.pitLane?.waypoints;
    if (!wps || wps.length < 4) return null;
    const cum = new Float64Array(wps.length);
    for (let i = 1; i < wps.length; i++) cum[i] = cum[i - 1] + Math.max(0.5, Math.hypot(wps[i][0] - wps[i - 1][0], wps[i][2] - wps[i - 1][2]));
    // Local tangents for yaw and a speed envelope for the actual bends on
    // either side of the limiter. Brake before a tight bend, not at its apex.
    const tx = new Float64Array(wps.length), tz = new Float64Array(wps.length);
    const speeds = new Float64Array(wps.length).fill(34);
    for (let i = wps.length - 1; i >= 0; --i) {
      const a = wps[Math.max(0, i - 1)], b = wps[i], c = wps[Math.min(wps.length - 1, i + 1)];
      const dx = c[0] - a[0], dz = c[2] - a[2], span = Math.hypot(dx, dz) || 1;
      tx[i] = dx / span;
      tz[i] = dz / span;
      if (i && i + 1 < wps.length) {
        const cross = (b[0] - a[0]) * (c[2] - b[2]) - (b[2] - a[2]) * (c[0] - b[0]);
        const k = 2 * Math.abs(cross) / (span * (cum[i] - cum[i - 1]) * (cum[i + 1] - cum[i]));
        speeds[i] = Math.min(speeds[i], Math.sqrt(16 / Math.max(.001, k)));
      }
      if (i + 1 < wps.length) speeds[i] = Math.min(speeds[i], Math.sqrt(speeds[i + 1] ** 2 + 20 * (cum[i + 1] - cum[i])));
    }
    const { cumS, S, totalLen } = this.geom, sIn = cumS[this.pitLane.entryTrackIdx % S], sOut = cumS[this.pitLane.exitTrackIdx % S];
    let lapLoad = 0;
    for (let i = 0; i < S; i++) lapLoad += tyreLoad(this.geom.segLen[i], Math.abs(this.geom.kappa[i]));
    return { cum, tx, tz, speeds, len: cum[wps.length - 1], sIn, sOut, along: wrapS(sOut - sIn, totalLen), lapLoad, playerAt: NaN, playerSide: 0, playerV: 0 };
  }

  /** Where the player's car is in the pit lane (m from its entry, NaN outside), and how far beside its middle. */
  _findPlayerInPits(pos, v) {
    const P = this._pitPath, wps = this.pitLane.waypoints;
    P.playerAt = NaN;
    const dx0 = pos[0] - this.pitLane.base[0], dz0 = pos[2] - this.pitLane.base[2];
    if (dx0 * dx0 + dz0 * dz0 > (P.len * .5 + 40) ** 2) return;
    // A car in a parallel box is clear of the fast lane even on the
    // intermediate-width apron. A driver straddling the line still counts.
    const sep = Math.abs(this.pitLane.laneZ - this.pitLane.boxZ);
    let best = (sep >= 2.8 ? Math.min(3.4, sep - .45) : 3.4) ** 2;
    for (let i = 1; i < wps.length; i++) {
      const a = wps[i - 1], b = wps[i], len = P.cum[i] - P.cum[i - 1], ex = (b[0] - a[0]) / len, ez = (b[2] - a[2]) / len;
      const dx = pos[0] - a[0], dz = pos[2] - a[2], f = dx * ex + dz * ez;
      if (f < -0.5 || f > len + 0.5) continue;
      const side = dx * ez - dz * ex;
      if (side * side < best) { best = side * side; P.playerAt = P.cum[i - 1] + f; P.playerSide = side; P.playerV = v; }
    }
  }

  /** Metres to the next car ahead of the player in the pit lane and its speed in m/s; Infinity when the way is free. */
  pitCarAhead(out = this._pitAhead) {
    out.gapM = Infinity;
    out.speed = 0;
    const at = this._pitPath?.playerAt;
    if (!(at >= 0)) return out;
    const parallelLane = Math.abs((this.pitLane?.boxZ ?? -2.15) - (this.pitLane?.laneZ ?? -2.65)) >= 2.8;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.pitPhase === "track" || c.pitSide > 1.5 || c.pitSide < -1.5) continue;
      if (parallelLane && c.pitPhase === "pitting") continue;
      const gap = c.pitAt - at;
      if (gap > 0 && gap < out.gapM) { out.gapM = gap; out.speed = c.v; }
    }
    return out;
  }

  /** Speed a car may do in the pit lane because of the one ahead of it. Keeps count of how long it has been waiting. */
  _pitQueue(c, limit, dt) {
    const P = this._pitPath;
    const parallelLane = Math.abs((this.pitLane?.boxZ ?? -2.15) - (this.pitLane?.laneZ ?? -2.65)) >= 2.8;
    let gap = Infinity, v = 0, parked = false;
    for (let i = 0; i < this.cars.length; i++) {
      const o = this.cars[i];
      if (o === c || o.pitPhase === "track") continue;
      if (parallelLane && o.pitPhase === "pitting" && !(c.pitPhase === "entering" && Math.abs(o.pitBoxAlong - c.pitBoxAlong) < 7.0)) continue;
      const d = o.pitAt - c.pitAt;
      if (d > 0 && d < gap) {
        gap = d;
        v = o.pitPhase === "pitting" ? 0 : o.v;
        // His box is a known stop. Don't count on him rolling beyond it
        // just because he's still shedding speed on the way in.
        if (o.pitPhase === "entering" && !o.pitThrough) v = Math.min(v, Math.sqrt(2 * PIT_BRAKE * Math.max(0, o.pitBoxAlong - PIT_MARK - o.pitPrevAlong)));
      }
    }
    // The player counts like everybody else, unless this driver is already on his way round him
    const d = P.playerAt - c.pitAt;
    if (d > -PIT_GAP && d < gap && c.pitWait >= PIT_PATIENCE) {
      const free = P.playerSide > 0 ? -1 : 1;
      c.pitSide += clamp(P.playerSide + free * 2.05 - c.pitSide, -2.2 * dt, 2.2 * dt);
      return Math.abs(c.pitSide - P.playerSide) > 1.96 ? 5 : d > 5.2 ? 0.9 : 0;
    }
    if (d > 0 && d < gap) { gap = d; v = P.playerV; parked = v < 0.6; }
    if (c.pitWait < PIT_PATIENCE || d < -PIT_GAP || !(d < 60)) {
      if (parked && gap < PIT_GAP + 1.5) c.pitWait += dt;
      else if (c.v > 2) c.pitWait = 0;
      c.pitSide += clamp(-c.pitSide, -1.5 * dt, 1.5 * dt);
    }
    if (gap > 60) return limit;
    // A driver can reach the first occupied stall before the speed limiter
    // alone has slowed him. Use the same 9.5 m/s² approach as for his own
    // box, then ease into the queue at the speed of the car in front.
    const room = gap - PIT_GAP;
    return clamp(v + room * 1.6, 0, Math.min(limit, pitApproach(room, v)));
  }

  /** Is somebody coming past the box, so that a car has to wait before it leaves? */
  _pitReleaseBlocked(c) {
    const P = this._pitPath;
    for (let i = 0; i < this.cars.length; i++) {
      const o = this.cars[i];
      if (o === c || o.pitPhase === "track" || o.v < 0.6) continue;
      const d = c.pitAt - o.pitAt;
      if (d > -PIT_GAP && d < 2 * CAR_HALF_L + o.v * 1.1) return true;
    }
    const d = c.pitAt - P.playerAt;
    // A parked player can be driven round by _pitQueue. Moving traffic
    // always has priority, even when the service finished four seconds ago.
    return d > -PIT_GAP && d < 2 * CAR_HALF_L + P.playerV * 1.1 && (P.playerV >= 0.6 || c.pitTimer > -4);
  }

  /** Time waiting behind drivers already committed to a box on the way
   * to ours. A car on the same lap but clear of the lane costs nothing. */
  _pitDelay(c, arrival) {
    const P = this._pitPath, limit = this.pitLane.speedLimitMps;
    const parallelLane = Math.abs((this.pitLane?.boxZ ?? -2.15) - (this.pitLane?.laneZ ?? -2.65)) >= 2.8;
    const clear = RIVAL_STOP_SEC + limit / 9; // stationary service and launch at 9 m/s²
    let delay = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const o = this.cars[i];
      if (o === c || o.finished || o.retired || o.pitBoxAlong > c.pitBoxAlong + PIT_GAP) continue;
      if (parallelLane && Math.abs(o.pitBoxAlong - c.pitBoxAlong) >= 7.0) continue;
      if (o.pitPhase === "track") {
        if (!o.pitComing || signedDeltaS(c.s, o.s, this.geom.totalLen) < 0) continue;
        const metres = signedDeltaS(o.s, P.sIn, this.geom.totalLen);
        const lead = Math.max(0, arrival - Math.max(0, metres) / Math.max(10, o.v));
        delay += Math.max(0, clear - lead);
      } else if (o.pitPhase === "entering" || o.pitPhase === "pitting") {
        const left = o.pitPhase === "pitting" ? Math.max(0, o.pitTimer) + limit / 9 : clear;
        delay += Math.max(0, left - arrival - o.pitAt / limit);
      }
    }
    if (P.playerAt >= 0 && P.playerV < 0.6) {
      delay += Math.max(0, PIT_PATIENCE - arrival - P.playerAt / limit);
    }
    return delay;
  }

  /** Why a car should stop at the end of this lap, or "". */
  _pitReason(c, metres) {
    if (this.phase === "red") return "red";
    if (this._leaderHome || c.lap >= this.totalLaps) return "";
    if (this.stewards.orderOf(c.idx) && !this.vsc.active) return "penalty";
    if (c.damage > 0.30) return "damage";
    if (this.wet ? c.compound !== "W" : c.compound === "W") return "weather";
    if (this.wet && !this.planned) return "";
    // Honour an explicit short stint, but never copy a rival's repair stop.
    const planned = c.plannedPitLap > 0 && c.lap >= c.plannedPitLap && !c.pitStops;
    // Where a tyre that is worn through comes apart (the player's does), nobody stays out on one that will not
    // last another lap, however short the race is.
    if (this.tyreLife) {
      const lap = (this._pitPath?.lapLoad ?? 0) * (this._playerWears ? this.tyreWearRate : 1) * (this.tyres[c.compound]?.wear ?? 0);
      if (lap > 0 && c.tireWear + 1.1 * lap >= LIFE_WORN_THROUGH && c.tireWear + (this.totalLaps - c.lap) * lap >= LIFE_WORN_THROUGH) return "strategy";
    }
    if (this.totalLaps < STOP_LAPS && !this.planned) return planned ? "strategy" : "";
    if (c.lap < 2) return "";
    // One forecast on the approach, and one more if the field slows in
    // time to turn in. Still check flags, damage and weather every tick.
    const neutral = this.vsc.active && !this.vsc.ending && !this.sc.going;
    if (Math.abs(c.pitChecked) === c.lap && (!neutral || c.pitChecked < 0 || metres < 40 + 2.2 * c.v)) return "";
    c.pitChecked = neutral ? -c.lap : c.lap;
    const length = this.geom.totalLen, P = this._pitPath;
    let first = this._alone || this.playerCarTaken ? c.totalDist : this.playerTotalDist;
    for (const o of this.cars) if (!o.retired) first = Math.max(first, o.totalDist);
    const left = this.lapsExpected() - c.lap - Math.floor(Math.max(0, first - c.totalDist) / length);
    if (left <= 0) return "";
    const entry = this.pitLane.entryTrackIdx % this.geom.S;
    const cap = neutral ? (this.sc.on ? this.sc.paceFor(c, c.s, c.v, this.idxAt(c.s)) : this._vscSpeedAt(entry)) : Infinity;
    const arrival = Math.max(0, metres) / Math.max(10, Math.min(c.v, cap));
    const slowSec = !neutral ? 0 : this.sc.on ? Infinity : this.vsc.remainingSec - arrival;
    const loss = pitLoss(this.pitLane, length, c.paceMs / 1000, P.len, cap / this.geom.baseDrySpeeds[entry], slowSec);
    if (this.planned) {
      const due = stopsDue(this.rule, c.kinds, c.pitStops), cover = c.reactiveCoverLap > 0 && c.lap >= c.reactiveCoverLap && c.pitStops < this.playerPitStops;
      const won = this._stints(c).saving({ kind: c.compound, wear: c.tireWear, left, used: c.kinds, due: this.rule.stops - c.pitStops, fresh: c.shelf && newSets(c.shelf),
        nowSec: (loss.now + STOP_RISK_SEC) * c.habits.stop + this._pitDelay(c, arrival) });
      // Close behind somebody a little early is worth it: new tyres in clear air win the place (undercut). What the
      // rules ask for is never left to the last lap, where a car in the way could cost the race.
      const near = c.tireWear > 0.4 && this._timeGapSec(this._distAhead(c), c.totalDist) < 1.5;
      if (won < -(cover ? 2 : 0) - (near ? 1 : 0) - c.habits.early && !(due && left <= due + 1)) return "";
      return cover ? "cover" : loss.now < loss.green ? "vsc" : "strategy";
    }
    const load = P.lapLoad * (this._playerWears ? this.tyreWearRate : 1);
    const saving = stopSavings(c, left, load, loss.green, loss.now + this._pitDelay(c, arrival), this.tyres);
    const cover = c.reactiveCoverLap > 0 && c.lap >= c.reactiveCoverLap && c.pitStops < this.playerPitStops;
    // Demand a clear gain over finishing this stint. In a close call
    // between two stops, favour a planned lap or covering an undercut.
    if (saving.stay < 0.4 || saving.delay < (cover ? -0.5 : planned ? -0.25 : 0)) return "";
    return cover ? "cover" : loss.now < loss.green ? "vsc" : "strategy";
  }

  /** Race distance of the next car on the road ahead in the order, Infinity for the one who leads. */
  _distAhead(c) {
    let d = this._ghostPlayer || this.playerTotalDist <= c.totalDist ? Infinity : this.playerTotalDist;
    for (const o of this.cars) if (o !== c && !o.retired && o.pitPhase === "track" && o.totalDist > c.totalDist && o.totalDist < d) d = o.totalDist;
    return d;
  }

  /** Says who comes in, if it matters to the player: somebody near him, or the one who leads. */
  _pitRadio(c) {
    if (c.pitReason === "red" || !this.onRadio) return;
    const near = Math.abs(this._timeGapSec(c.totalDist, this.playerTotalDist)) < 8.5, code = c.profile.code;
    if (!near && this.raceElapsedMs - this._pitSaidMs < 40000) return;
    this._pitSaidMs = this.raceElapsedMs;
    const v = this._line(LINE_PITS, FOUR);
    const tyres = this.wet ? "wet tyres" : c.pitReason === "weather" ? "dry tyres" : "new tyres";
    const text = c.pitReason === "penalty" ? `${code} is in the pits for a penalty.` : c.pitReason === "damage" ? [`${code} comes in for repairs.`, `${code} is in the pits with damage.`, `${code} has damage and has to stop.`, `${code} stops with a broken car.`][v]
      : c.pitReason === "cover" ? [`${code} stops right after you. Push now.`, `${code} is in as well. This lap decides it.`, `${code} answers with a stop as well.`, `${code} follows you in. Fast lap now, please.`][v]
        : [`${code} is in the pits for ${tyres}.`, `${code} stops for ${tyres}.`, `${tyres[0].toUpperCase()}${tyres.slice(1)} for ${code}, coming in now.`, `${code} has turned into the pits.`][v];
    this.onRadio(text, "pit-control");
  }

  /** Zero-GC check whether any pitting AI car is approaching in the pit fast lane near Box #27 (for unsafe-release hold). */
  isPitFastLaneBlocked(playerAlong = null, rangeM = 28.0) {
    if (!this.active || !this.pitLane) return false;
    const pl = this.pitLane;
    const boxAlong = Number.isFinite(playerAlong) ? playerAlong : (pl.playerBox?.along ?? 0);
    const base = pl.base;
    const th0 = pl.th0;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.pitPhase !== "entering" && c.pitPhase !== "exiting") continue;
      if (c.v < 2.2) continue;
      const cAlong = (c.pos[0] - base[0]) * th0[0] + (c.pos[2] - base[2]) * th0[2];
      if (cAlong >= boxAlong - rangeM && cAlong <= boxAlong + 7.5) return true;
    }
    return false;
  }

  /** Step all AI cars + car-to-car collision solver + slipstream at 400 Hz (dt = 0.0025 s).
   *  Optional 5th arg `litLights` (0..5) drives authentic 5-light standing-grid launch choreography. */
  stepPhysics(dt, playerSim, playerState, isOffTrack = false, litLights = 0) {
    if (!this.active || this.phase === "suspended") return;
    this._standingsDirty = true;
    this._steppedSec += dt;
    this._stepSec = dt;
    if (this._peaceSec > 0) this._peaceSec -= dt;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.was[0] = c.pos[0]; c.was[1] = c.pos[1]; c.was[2] = c.pos[2];
    }
    if (this.phase === "grid_lights") this.gridClockSec += dt;
    if (isOffTrack && this.phase === "racing") this.lapOffTracks += dt;

    for (let i = 0; i < this.contactCooldowns.length; i++) {
      if (this.contactCooldowns[i] > 0) this.contactCooldowns[i] = Math.max(0, this.contactCooldowns[i] - dt);
    }

    // Track player continuous race distance, lap crossings & track-frame kinematics (zero GC!)
    const pProj = projectWorldToTrack(this.track, this.geom, playerState.pos[0], playerState.pos[2], this.playerHintIdx, this._projBuf);
    this.playerHintIdx = pProj.idx;
    // Tyres that wear in this race wear for everybody: the rivals wait until the player's car shows it too
    if (!this._playerWears && this.tyreWearRate > 1 && mostWornTyre(playerSim) > 0) this._playerWears = true;
    const wearRate = this._playerWears ? this.tyreWearRate : 1;
    const pTan = this.track.tangent[pProj.idx];
    const pSx = this.geom.sideX[pProj.idx];
    const pSz = this.geom.sideZ[pProj.idx];
    const pVx = playerState.linVel[0];
    const pVz = playerState.linVel[2];
    const pSpeed = Math.hypot(pVx, pVz);
    const pVLon = Math.max(0, pVx * pTan[0] + pVz * pTan[2]);
    const pVLatRaw = pVx * pSx + pVz * pSz;
    if (this._pitPath && this.phase !== "grid_lights") this._findPlayerInPits(playerState.pos, pSpeed);
    if (this.playerPosInit && dt > 1e-5) {
      const rawAx = clamp((pVLon - this.playerPrevSpeed) / dt, -26, 16);
      this.playerAx += (rawAx - this.playerAx) * Math.min(1, 18 * dt);
      this.playerVLat += (pVLatRaw - this.playerVLat) * Math.min(1, 22 * dt);
    } else {
      this.playerAx = 0;
      this.playerVLat = pVLatRaw;
      this.playerPosInit = true;
    }
    this.playerPrevSpeed = pVLon;
    this._playerStoodSec = pSpeed < 0.5 && this.phase === "racing" ? this._playerStoodSec + dt : 0;

    const prevS = wrapS(this.playerTotalDist, this.geom.totalLen);
    let dsPlayer = signedDeltaS(prevS, pProj.s, this.geom.totalLen);
    if (Math.abs(dsPlayer) > 60) {
      // Put back on the road or thrown a long way: where he is counts, not where he was
      const before = !this.playerPassedHalf && this.playerPrevProgress > 0.8 ? 1 : 0;
      dsPlayer = (this.playerLap - 1 - before) * this.geom.totalLen + pProj.s - this.playerTotalDist;
    }
    this._ghostPlayer = this._alone || this.playerCarTaken || Math.abs(pProj.lat) > this.track.width[pProj.idx] * 0.5 + 4;

    const live = this.phase === "racing" || this.phase === "cooldown" || this.phase === "red";
    if (live) {
      this.raceElapsedMs += dt * 1000;
      if (this.phase !== "racing" && !this._alone && (this._holdSec -= dt) <= 0) {
        this._endRace();
        return;
      }
      if (this.playerOutLapTimer > 0) this.playerOutLapTimer = Math.max(0, this.playerOutLapTimer - dt);
      this.playerTotalDist += dsPlayer;
      const frac = wrapS(pProj.s, this.geom.totalLen) / this.geom.totalLen;
      if (this.victoryLap && !this._alone && dsPlayer > 0 && dsPlayer < 60 &&
          this.playerPrevProgress > .8 && frac < .2 &&
          this.playerTotalDist - this._victoryStart > .9 * this.geom.totalLen) {
        this._endRace();
        return;
      }
      if (this.phase === "racing" && dsPlayer > 0 && dsPlayer < 60) {
        if (prevS < this._sectorS0 && pProj.s >= this._sectorS0) this._playerSector(0, this.raceElapsedMs);
        else if (prevS < this._sectorS1 && pProj.s >= this._sectorS1) this._playerSector(1, this.raceElapsedMs);
      }
      if (frac > 0.35 && frac < 0.72) this.playerPassedHalf = true;
      if (this.phase === "racing" && !this._alone && this.playerPassedHalf && this.playerPrevProgress > 0.80 && frac < 0.20) {
        const lapMs = Math.round(this.raceElapsedMs - this.playerLapStartMs);
        if (lapMs > 12_000) {
          if (this.playerBestLapMs === null || lapMs < this.playerBestLapMs) this.playerBestLapMs = lapMs;
          const completedLap = this.playerLap;
          this.playerLapStartMs = this.raceElapsedMs;
          this.playerPassedHalf = false;
          this._playerLapsDone = completedLap;
          if (completedLap >= this.totalLaps || this._leaderHome) {
            this._playerFlag(completedLap, lapMs);
            if (this.phase === "finished") return;
          } else {
            if (!this.playerInPits) this.stewards.overLine(this, PLAYER);
            this.playerLap = completedLap + 1;
            if (this.playerLap === this.totalLaps && this.totalLaps > 1 && !this._spotterFinalLapSent) {
              this._spotterFinalLapPending = true;
            }
            this._playerSector(2, this.raceElapsedMs);
            this._afterPlayerLap(completedLap, lapMs, playerSim);
            this.onLapProgress?.({ type: "lap_complete", lap: completedLap, nextLap: this.playerLap, lapMs });
          }
        }
      }
      this.playerPrevProgress = frac;
      this.playerProgress = frac;
      if (this.phase === "racing" && !this._alone) this._watchForStrandedPlayer(dt, playerState.pos[0], playerState.pos[2], pSpeed);
      if (this.raceElapsedMs >= this.limitMs && this.phase === "racing" && !this._leaderHome) this._timeUp();

      // Advance Virtual Safety Car (VSC) countdown & ending warnings
      if (this._vscCooldownSec > 0) this._vscCooldownSec = Math.max(0, this._vscCooldownSec - dt);
      if (this.sc.on) {
        this.sc.step(dt);
        if (this.sc.on) this.vsc.targetSpeedMps = Math.min(this.sc.limitAt(pProj.idx), this.sc.paceFor(null, pProj.s, pVLon, pProj.idx) + 1.5);
      } else if (this.vsc.active) {
        if (this._rescueVsc) this._rescueVscSec += dt;
        this.vsc.remainingSec = Math.max(this._rescueLevel >= 2 ? 6.0 : 0, this.vsc.remainingSec - dt);
        this.vsc.targetSpeedMps = this._vscSpeedAt(pProj.idx);
        this.vsc.ending = this.vsc.remainingSec > 0 && this.vsc.remainingSec <= 3.5;
        if (this.vsc.ending && !this._vscEndingAnnounced) {
          this._vscEndingAnnounced = true;
          this.onRadio?.("Virtual safety car ends in a moment. Get ready.", "race-control", "vsc_end");
        }
        if (this.vsc.remainingSec <= 0) {
          this.vsc.active = false;
          this.vsc.ending = false;
          this.vsc.targetSpeedMps = 0;
          this._vscCooldownSec = 35.0;
          this._rescueVsc = false;
          this.onRadio?.("Green flag. Go, go, go.", "race-control", "green_flag");
        }
      }
    }

    let playerDraftBest = 0;
    let playerDraftPan = 0;
    let playerDirtyAirBest = 0;
    let playerMinGapAheadSec = Infinity;
    const absPlayerK = Math.abs(this.geom.kappa[pProj.idx]);
    let spotLeft = false;
    let spotRight = false;
    let spotYellow = false;
    let spotBlueFlag = false;
    let blueForPlayer = NOBODY;
    let nearLeftDist = Infinity;
    let nearRightDist = Infinity;
    const totalLen = this.geom.totalLen;
    const S = this.geom.S;
    const lights = clamp(Number.isFinite(litLights) ? Math.floor(litLights) : 0, 0, 5);

    // Step each AI rival
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (this.phase === "grid_lights") {
        if (c.overrunPop > 0) c.overrunPop = Math.max(0, c.overrunPop - dt * 5.8);
        // Staged 5-light standing-grid launch choreography (backward-compatible when litLights === 0)
        if (lights >= 5) {
          // Light 5: launch-control hold (5900..6500 RPM) with per-car 18..24 Hz ignition-cut flutter
          const holdRpm = 5900 + ((i * 137) % 601);
          const flutterHz = 18 + (i % 7);
          const lcWave = Math.sin(this.gridClockSec * flutterHz * Math.PI * 2 + i * 1.1);
          c.rpm = holdRpm + lcWave * 190;
          c.throttle = 0.76 + 0.14 * (0.5 + 0.5 * lcWave);
        } else if (lights >= 3) {
          // Lights 3-4: staggered clutch-bite climb (4800 -> 6300 RPM)
          const stageFrac = lights === 3 ? 0.35 : 0.82;
          const perCarOffset = ((i * 31) % 7) * 0.04;
          const targetRpm = 4800 + (6300 - 4800) * clamp(stageFrac + perCarOffset, 0, 1);
          const flutter = Math.sin(this.gridClockSec * (11 + (i % 4) * 2) + i) * 140;
          c.rpm += (targetRpm + flutter - c.rpm) * Math.min(1, 7.5 * dt);
          c.throttle = clamp((c.rpm - 2600) / 4200, 0.35, 0.85);
        } else if (lights >= 1) {
          // Lights 1-2: warm-up throttle stabs + exhaust overrun pops
          const ph = this.gridClockSec * (3.6 + (i % 3) * 0.7) + i * 1.47;
          const stab = Math.pow(Math.max(0, Math.sin(ph)), 4);
          const prevThr = c.throttle;
          c.throttle = 0.12 + 0.68 * stab;
          c.rpm = 3100 + 2750 * stab + 220 * Math.sin(ph * 3.1);
          if (prevThr > 0.55 && c.throttle < 0.35) {
            c.overrunPop = Math.max(c.overrunPop, 0.72);
          }
        } else {
          // Legacy organic revving on starting grid when litLights omitted
          const ph = this.gridClockSec * (5.2 + (i % 3) * 0.9) + i * 1.47;
          const blip = Math.pow(0.5 + 0.5 * Math.sin(ph), 2) * 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(ph * 2.3 + i));
          c.rpm = 3400 + 1750 * blip;
          c.throttle = 0.18 + 0.42 * blip;
        }
        c.brake = 1;
        c.brakeGlow = 0;
        c.ax = 0;
        continue;
      }

      if (c.launchElapsed < c.launchDelay) {
        c.launchElapsed += dt;
        c.rpm = 5400 + (c.launchBite - 1) * 2400;
        c.throttle = 0.72;
        c.brake = 0.35;
        c.ax = 0;
        continue;
      }

      // A spin or pit stop skips normal driving and ends the corner yield.
      const lastYieldAx = c.cornerYieldAx;
      c.cornerYieldAx = Infinity;
      const lastLaneLimit = c.laneBrakeLimited;
      c.laneBrakeLimited = false;
      if (c.incidentCaution > 0) c.incidentCaution = Math.max(0, c.incidentCaution - (0.25 / 14) * dt);
      if (c.overrunPop > 0) c.overrunPop = Math.max(0, c.overrunPop - dt * 5.8);
      if (c.shy > 0) c.shy -= dt;
      if (c.blueFlagTimer > 0) c.blueFlagTimer = Math.max(0, c.blueFlagTimer - dt);
      if (c.giveBackTimer > 0) c.giveBackTimer = Math.max(0, c.giveBackTimer - dt);
      if (c.lockupTimer > 0) c.lockupTimer = Math.max(0, c.lockupTimer - dt);

      let sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
      let halfW = sample.width * 0.5;
      let maxLat = Math.max(2.0, halfW - 1.15);
      const prof = c.profile;
      const effAgg = clamp(prof.aggression, 0.12, 0.92);
      const effDef = clamp(prof.defensiveBias + (c.tactic === "defend" ? 0.12 : 0), 0.10, 0.95);

      if (c.retired) {
        this._stepWreck(c, i, sample, halfW, dt);
        const dsWreck = signedDeltaS(pProj.s, c.s, totalLen);
        if (c.wreck !== WRECK_REMOVED && dsWreck > 8 && dsWreck < 110) spotYellow = true;
        continue;
      }
      if (i === this._failCar && c.totalDist > this._failAt) this._breakDown(c, i);

      // 1. Spin / incident recovery dynamics
      if (c.spinTimer > 0) {
        c.spinTimer = Math.max(0, c.spinTimer - dt);
        const dec = this.wet ? 8.5 : 11.5;
        c.v = Math.max(0, c.v - dec * dt);
        c.ax = -dec;
        c.slipYaw += c.spinVelYaw * dt;
        c.spinVelYaw *= Math.exp(-3.4 * dt);
        c.vLat *= Math.exp(-2.8 * dt);
        c.lat = clamp(c.lat + c.vLat * dt, -(halfW + 4.5), halfW + 4.5);
        const dsSpin = c.v * dt; // it slides on the way it was going, whichever way it points
        const prevCarS = c.s;
        c.s = wrapS(c.s + dsSpin, totalLen);
        c.totalDist += dsSpin;
        this._timeOnTrack(c, prevCarS, totalLen);
        c.throttle = 0;
        c.brake = 0.85;
        if (c.spinTimer <= 0) {
          c.slipYaw = Math.atan2(Math.sin(c.slipYaw), Math.cos(c.slipYaw));
          c.spinVelYaw = 0;
          c.slipKind = 0;
        }
        this._updateCarWorldPos(c, sample);
        // Feed local yellow spotter for spun car ahead of player
        const dsSpinAhead = signedDeltaS(pProj.s, c.s, totalLen);
        if (dsSpinAhead > 8 && dsSpinAhead < 75) spotYellow = true;
        continue;
      }

      // Smooth yaw recovery after light bumps
      c.slipYaw *= Math.exp(-(Math.abs(c.slipYaw) > 0.35 ? 1.9 : 6.5) * dt); // turning round again takes a while

      // 1b. Reactive AI Pit Wall: heavy front-wing damage (> 0.30), rain crossover, undercut cover, VSC cheap stop, or planned stint stop
      if (this.phase === "racing" || this.phase === "red") {
        const gapToPlayerAbs = Math.abs(this._timeGapSec(c.totalDist, this.playerTotalDist));
        if (gapToPlayerAbs <= 2.6 && c.pitPhase === "track") {
          c._lastCloseToPlayerMs = this.raceElapsedMs;
          // A driver who catches the player after a stop may also want to cover.
          if (
            this._lastPlayerPitLap >= 2
            && c.lap >= 2
            && c.lap < this.totalLaps
            && c.pitStops < this.playerPitStops
            && c.reactiveCoverLap === 0
            && (this.raceElapsedMs - this._lastPlayerPitMs) <= 45_000
          ) {
            c.reactiveCoverLap = Math.min(this.totalLaps - 1, Math.max(c.lap, this._lastPlayerPitLap + 1));
          }
        }
      }
      if (this.pitLane && this.pitLane.waypoints?.length >= 4) {
        if (c.pitPhase === "track" && (c.lap < this.totalLaps || this.phase === "red") && !c.finished) {
          const entryS = this.geom.cumS[this.pitLane.entryTrackIdx % S], dsToEntry = signedDeltaS(c.s, entryS, totalLen);
          if (dsToEntry > 220 || dsToEntry < -8 || (c.pitComing === "penalty" && this.vsc.active)) c.pitComing = ""; // not behind a safety car
          else if (!c.pitComing || this.phase === "red") c.pitComing = this._pitReason(c, dsToEntry);
          if (c.pitComing && dsToEntry <= Math.max(1, c.v * dt)) {
            let entryBlocked = false;
            if (this.phase !== "red") {
              const side = this.pitLane.sideOut;
              const edgeLat = side * maxLat;
              if (side * (edgeLat - c.lat) > 1.6) {
                for (let j = 0; j < this.cars.length; j++) {
                  const o = this.cars[j];
                  if (o === c || o.retired || o.pitPhase !== "track") continue;
                  const dso = signedDeltaS(c.s, o.s, totalLen);
                  if (dso >= -5 && dso <= 9
                    && side * o.lat > side * c.lat + 0.5
                    && side * o.lat <= side * edgeLat + 1.5) {
                    entryBlocked = true;
                    break;
                  }
                }
              }
            }
            if (entryBlocked) {
              c.pitComing = "";
              c.pitChecked = 0;
            } else {
              c.pitPhase = "entering";
              c.pitReason = c.pitComing;
              this.stewards.intoLane(this, c.idx);
              c.pitThrough = c.pitReason === "penalty" && this.stewards.orderOf(c.idx).kind === "through";
              c.pitWork = true;
              c.pitAt = 0;
              c.pitComing = "";
              c.pitProg = 0;
              c.pitTimer = 0;
              c.pitWait = c.pitSide = 0;
              c.drs = false;
              c.wingOpen = 0;
              c.pitEntryStartPos[0] = c.pos[0];
              c.pitEntryStartPos[1] = c.pos[1];
              c.pitEntryStartPos[2] = c.pos[2];
              const wp0 = this.pitLane.waypoints[0];
              const latJump = Math.hypot(wp0[0] - c.pos[0], wp0[2] - c.pos[2]);
              c.pitEntryBlendLen = clamp(latJump * 2.2 + 8.0, 8.0, 22.0);
              c.pitEntryDist = 0;
              c.pitCrossedSF = false;
              c.pitPrevAlong = (c.pos[0] - this.pitLane.base[0]) * this.pitLane.th0[0] + (c.pos[2] - this.pitLane.base[2]) * this.pitLane.th0[2];
              this._pitRadio(c);
            }
          }
        }
        if (c.pitPhase !== "track") {
          const wps = this.pitLane.waypoints;
          const totalSegs = wps.length - 1;
          const pitLimit = this.pitLane.speedLimitMps; // 80 km/h
          const th0 = this.pitLane.th0;
          const fwdOut = this.pitLane.fwdOut;
          const base = this.pitLane.base;
          const stallZOff = (c.pitBox?.zOff ?? this.pitLane.boxZ) - this.pitLane.laneZ;
          if (c.pitPhase === "pitting") {
            c.v = Math.max(0, c.v - 18 * dt);
            c.ax = c.v > 0.1 ? -18 : 0;
            c.throttle = 0;
            c.brake = 0.85;
            c.brakeGlow = Math.max(0, c.brakeGlow - dt * 0.45);
            if (this.phase !== "red") c.pitTimer -= dt; // a stopped race ends in the box
            if (c.pitHold > 0 && c.pitTimer <= (c.pitWork ? RIVAL_STOP_SEC : 0)) { // he has stood long enough
              this.stewards.stood({ work: c.pitWork }, c.idx);
              c.pitHold = 0;
              this._standingsDirty = true;
            }
            if (this.phase !== "red" && c.pitTimer <= 0 && !this._pitReleaseBlocked(c)) {
              if (c.pitWork) {
                c.damage = 0;
                c.pitStops++;
                c.tireTempC = 66;
                c.plannedPitLap = 0;
                c.reactiveCoverLap = 0;
                this._newTyres(c);
              }
              c.pitPhase = "exiting";
            }
          } else {
            const P = this._pitPath;
            // A first-row box needs braking on the entry road itself. Waiting
            // for the limiter can bring the car to its box still doing 16 m/s.
            const inLimit = c.pitPrevAlong > this.pitLane.limitInAlong - 2 && c.pitPrevAlong < this.pitLane.limitOutAlong;
            const toBox = c.pitPhase === "entering" && !c.pitThrough ? c.pitBoxAlong - PIT_MARK - c.pitPrevAlong : Infinity;
            const seg = Math.min(totalSegs - 1, Math.floor(c.pitProg));
            const bend = P.speeds[seg] + (P.speeds[seg + 1] - P.speeds[seg]) * (c.pitProg - seg);
            // Build speed on the exit road once clear of the limit line.
            // The last stretch of a long return can take more than 80 km/h.
            const road = inLimit ? pitLimit * .995 : c.pitPhase === "entering"
              ? Math.sqrt(pitLimit * pitLimit + 24 * Math.max(0, this.pitLane.limitInAlong - 2 - c.pitPrevAlong)) * .98
              : this.phase === "red" ? pitLimit : 32;
            const parallel = Math.abs(stallZOff) >= 2.8;
            const shift = c.pitPrevAlong - (c.pitBoxAlong - PIT_MARK);
            const intoBox = c.pitPhase === "entering" && !c.pitThrough;
            const u = clamp((intoBox ? shift + 6.5 : shift) / 6.5, 0, 1);
            const slope = parallel && !c.pitThrough ? stallZOff * 6 * u * (1 - u) / 6.5 : 0;
            const turn = !parallel || c.pitThrough ? Infinity : intoBox
              ? Math.sqrt(6 ** 2 + 18 * Math.max(0, toBox - 7))
              : shift < 6.5 ? 6 : Infinity;
            const toStop = Math.max(0.35, pitApproach(toBox, 0)); // creep up to the mark
            const targetPitV = this._pitQueue(c, Math.min(road, bend, turn, toStop), dt);
            // Finish the stop with the wheels still on the road. Starting
            // service as soon as the nose reaches its mark froze the car
            // in place while the tachometer and wheel spin kept moving.
            const stopping = toBox <= 0;
            const pitAx = stopping ? -Math.min(PIT_BRAKE, c.v / dt) :
              clamp((targetPitV - c.v) * PIT_RESPONSE, -20, 9);
            c.ax = pitAx;
            c.v = Math.max(0, c.v + pitAx * dt);
            if (inLimit && c.v > pitLimit) c.v = pitLimit;
            c.throttle = stopping || c.v > targetPitV ? 0 : c.v < targetPitV ? 0.45 : 0.15;
            c.brake = stopping ? 0.85 : c.v > targetPitV + 1.0 ? 0.55 : 0;
            // pitAt is distance along the reference line. A driver crossing
            // between lanes spends part of the speed budget moving sideways.
            // Carry the exact remainder over a waypoint of a different length.
            const dsPit = (c.v - (stopping ? pitAx * dt * .5 : 0)) * dt / Math.sqrt(1 + slope * slope);
            c.pitEntryDist += dsPit;
            c.pitAt += dsPit;
            let segment = seg;
            while (segment + 1 < totalSegs && c.pitAt >= P.cum[segment + 1]) ++segment;
            c.pitProg = segment + (c.pitAt - P.cum[segment]) / (P.cum[segment + 1] - P.cum[segment]);
            // Beside the pit lane the track is a little longer or shorter: his place in the race goes by the track
            const dsRace = dsPit * P.along / P.len;
            c.totalDist += dsRace;
            c.s = wrapS(c.s + dsRace, totalLen);
            const curIdx = Math.min(totalSegs - 1, Math.floor(c.pitProg));
            const curF = clamp(c.pitProg - curIdx, 0, 1);
            const cA = wps[curIdx], cB = wps[curIdx + 1];
            const rawWx = cA[0] + (cB[0] - cA[0]) * curF;
            const rawWz = cA[2] + (cB[2] - cA[2]) * curF;
            const alongPit = (rawWx - base[0]) * th0[0] + (rawWz - base[2]) * th0[2];
            // Gate lap counter strictly on actual Start/Finish line crossing (along = 0)!
            if (c.pitPrevAlong < 0 && alongPit >= 0) {
              c.pitCrossedSF = true;
              if (c.passedHalf) {
                c.passedHalf = false;
                this._completeCarLap(c, this.raceElapsedMs);
              }
            }
            c.pitPrevAlong = alongPit;
            if (stopping && c.v <= 1e-6) {
              c.v = c.ax = 0;
              c.pitPhase = "pitting";
              const stand = this.stewards.atBox(c.idx); // a penalty first, then the work
              c.pitHold = stand.sec;
              c.pitWork = stand.work;
              c.pitTimer = stand.sec + (stand.work ? RIVAL_STOP_SEC : 0);
              c.pitWait = 0;
            }
            if (c.pitThrough && c.pitPhase === "entering" && alongPit > c.pitBoxAlong + 12 && alongPit > this.pitLane.limitInAlong + 12) {
              c.pitPhase = "exiting"; // past his box without stopping
              this.stewards.wentThrough(c.idx);
              this._standingsDirty = true;
            }
            if (c.pitProg >= totalSegs) {
              // Blend cleanly back onto racing track at exact pitLane.exitTrackIdx throat edge (zero step jump!)
              const exitIdx = this.pitLane.exitTrackIdx % S;
              c.pitPhase = "track";
              const slip = signedDeltaS(c.s, this.geom.cumS[exitIdx], totalLen);
              c.totalDist += slip;
              c.s = this.geom.cumS[exitIdx];
              c.lat = this.pitLane.sideOut * Math.max(2.2, this.track.width[exitIdx] * 0.5 - 0.35);
              c.vLat = 0;
              c.crab = c.yawRate = c.steerRad = 0;
              c.rejoin = 400;
              sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
              halfW = sample.width * 0.5;
              maxLat = Math.max(2.0, halfW - 1.15);
              if (!c.pitCrossedSF && c.passedHalf) {
                c.passedHalf = false;
                this._completeCarLap(c, this.raceElapsedMs);
              }
            }
          }
          if (c.pitPhase !== "track") {
            const segIdx = Math.min(totalSegs - 1, Math.floor(c.pitProg));
            const fSeg = clamp(c.pitProg - segIdx, 0, 1);
            const a = wps[segIdx], b = wps[segIdx + 1];
            let wx = a[0] + (b[0] - a[0]) * fSeg;
            let wz = a[2] + (b[2] - a[2]) * fSeg;
            const P = this._pitPath;
            let dirX = P.tx[segIdx] + (P.tx[segIdx + 1] - P.tx[segIdx]) * fSeg;
            let dirZ = P.tz[segIdx] + (P.tz[segIdx + 1] - P.tz[segIdx]) * fSeg;
            // Smooth Hermite lateral entry blend eliminates sideways teleport when leaving racing line
            if (c.pitPhase === "entering" && c.pitEntryDist < c.pitEntryBlendLen) {
              const u = clamp(c.pitEntryDist / c.pitEntryBlendLen, 0, 1);
              const h = u * u * (3 - 2 * u);
              const startOffX = c.pitEntryStartPos[0] - wps[0][0];
              const startOffZ = c.pitEntryStartPos[2] - wps[0][2];
              wx += startOffX * (1 - h);
              wz += startOffZ * (1 - h);
              const dh = 6 * u * (1 - u) / c.pitEntryBlendLen;
              dirX -= startOffX * dh;
              dirZ -= startOffZ * dh;
            }
            // Smooth pull-in / pull-out into angled numbered pit stall pocket
            const alongNow = (wx - base[0]) * th0[0] + (wz - base[2]) * th0[2];
            const parallelLane = Math.abs(stallZOff) >= 2.8;
            const stopAlong = c.pitBoxAlong - PIT_MARK;
            const pullIn = parallelLane ? 6.5 : 9.5;
            const pullOut = parallelLane ? 6.5 : 8.5;
            let stallBlend = 0;
            let dBlend_dAlong = 0;
            let stallAngle = 0;
            if (c.pitPhase === "pitting") {
              stallBlend = 1;
              dBlend_dAlong = 0;
              stallAngle = parallelLane ? 0 : 0.05 * this.pitLane.sideOut;
            } else if (c.pitPhase === "entering" && !c.pitThrough && alongNow > stopAlong - pullIn) {
              const u = clamp((alongNow - (stopAlong - pullIn)) / pullIn, 0, 1);
              stallBlend = u * u * (3 - 2 * u);
              dBlend_dAlong = (6 * u * (1 - u)) / pullIn;
              if (!parallelLane) stallAngle = (0.05 * stallBlend - 0.14 * Math.sin(u * Math.PI)) * this.pitLane.sideOut;
            } else if (c.pitPhase === "exiting" && !c.pitThrough && alongNow < stopAlong + pullOut) {
              const u = clamp((alongNow - stopAlong) / pullOut, 0, 1);
              stallBlend = 1 - u * u * (3 - 2 * u);
              dBlend_dAlong = -(6 * u * (1 - u)) / pullOut;
              if (!parallelLane) stallAngle = (0.05 * stallBlend + 0.14 * Math.sin(u * Math.PI)) * this.pitLane.sideOut;
            }
            const blendScale = clamp(1.2 - Math.abs(c.pitSide), 0, 1); // not into his box while he is still beside somebody
            stallBlend *= blendScale;
            if (stallBlend > 0.001) {
              wx += fwdOut[0] * stallZOff * stallBlend;
              wz += fwdOut[2] * stallZOff * stallBlend;
            }
            wx += dirZ * c.pitSide;
            wz -= dirX * c.pitSide;
            const gy = this.sampleGroundHeight ? this.sampleGroundHeight(wx, wz) : (a[1] + (b[1] - a[1]) * fSeg);
            c.pos[0] = wx;
            c.pos[1] = Number.isFinite(gy) ? gy : a[1];
            c.pos[2] = wz;
            if (parallelLane) {
              const latSlope = stallZOff * dBlend_dAlong * blendScale;
              const yaw = Math.atan2(dirX + fwdOut[0] * latSlope, dirZ + fwdOut[2] * latSlope);
              // A wheel steers into and then out of the S. It is the change
              // of heading, not displacement from the lane, that steers it.
              const turn = Math.atan2(Math.sin(yaw - c.yaw), Math.cos(yaw - c.yaw));
              const steer = c.v > .5 ? clamp(Math.atan(3.45 * turn / (c.v * dt)), -.5, .5) : 0;
              c.steerRad += (steer - c.steerRad) * Math.min(1, 18 * dt);
              c.yaw = yaw;
            } else {
              c.yaw = Math.atan2(dirX, dirZ) + stallAngle;
              c.steerRad = clamp(stallAngle * 1.8, -0.45, 0.45);
            }
            c.vel[0] = Math.sin(c.yaw) * c.v;
            c.vel[1] = 0;
            c.vel[2] = Math.cos(c.yaw) * c.v;
            rollWheels(c, dt);
            c.gear = Math.max(1, Math.min(2, Math.round(c.v / 14) + 1));
            c.rpm = clamp(1800 + c.v * 210, 1200, 6200);
            continue;
          }
        }
      }

      // 2. The line this driver takes, seen a moment ahead so that he turns in on time
      const line = c.line, style = c.styleNow;
      c.noisePhase += dt * (0.28 + (1 - prof.smoothness) * 0.35);
      const wander = (1 - prof.consistency) * 0.9 * Math.sin(c.noisePhase) + (1 - prof.smoothness) * 0.2 * Math.sin(c.noisePhase * 2.7);
      const absKNow = Math.abs(sample.kappa);
      const at = sample.idx + clamp((c.s - this.geom.cumS[sample.idx]) / this.geom.segLen[sample.idx], 0, 1);
      const lineAt = at + (style.shift + 1 + c.v * 0.06) / this.geom.avgStep, lineIdx = (Math.floor(lineAt) + S) % S, lineF = lineAt - Math.floor(lineAt);
      const baseLine = line.off[lineIdx] + (line.off[(lineIdx + 1) % S] - line.off[lineIdx]) * lineF;
      let desiredLat = clamp(baseLine + wander, -maxLat, maxLat);
      let onLine = true; // still the racing line, or already something else (a pass, a defence, room for a neighbour)?

      // Off the grid everybody keeps his column first and joins the line over the next 260 m
      if (c.totalDist - c.gridAt < 260) {
        const keep = clamp(1 - Math.max(0, c.totalDist) / 260, 0, 1) * 0.85;
        desiredLat += (clamp(c.startGridLat, -maxLat, maxLat) - desiredLat) * keep;
      }
      if (absKNow > 0.012) c.defendUsedOnStraight = false; // one defensive move per straight

      // 3. The cars around him
      const lap1Pack = c.totalDist - c.gridAt < 700;
      const effCaution = clamp(
        c.baseCaution + (lap1Pack ? 0.22 : 0) + (this.wet ? 0.09 : 0) + c.damage * 0.22 + c.incidentCaution,
        0.45, 0.99,
      );
      const straight = this.wet ? this._straightsWet : this._straightsDry;
      const env = this._env;
      c.stoodSec = c.v < 0.3 && c.backing <= 0 && this.phase === "racing" ? c.stoodSec + dt : 0;
      if (c.backing > 0) { this._backUp(c, sample, halfW, dt); continue; }
      env.idx = sample.idx;
      env.line = baseLine;
      env.maxLat = maxLat;
      env.agg = effAgg;
      env.caution = effCaution;
      env.gapLat = 2.36 + (1 - effAgg) * 0.34 + (this.wet ? 0.15 : 0);
      env.toCorner = straight.left[sample.idx];
      env.turn = straight.turn[sample.idx];
      env.cornerNear = absKNow > 0.0075 || env.toCorner < 14 + c.v * 0.9;
      env.lap1 = lap1Pack;
      env.kappa = sample.kappa;
      const brakeIdx = (sample.idx + Math.round((10 + c.v) / this.geom.avgStep)) % S;
      const braking = c.braking > 0.2 || (c.v > 24 && c.v - c.plan[brakeIdx] * c.paceMul > 5);

      const obs = this._obsScratch;
      obs.speedCap = Infinity;
      obs.cornerCap = Infinity;
      obs.slipstream = 0;
      obs.dirtyAir = 0;
      obs.sideBlockedL = false;
      obs.sideBlockedR = false;
      obs.lateBrakeShare = 0;
      obs.squeezeLat = desiredLat;
      obs.hasSqueeze = false;
      obs.evadeLat = desiredLat;
      obs.evadeDs = Infinity;
      obs.standDs = Infinity;
      obs.localYellow = false;
      obs.closeCall = false;
      obs.hunterDs = Infinity;
      obs.hunterV = 0;
      obs.hunterIdx = NOBODY;
      obs.blueFlagTrigger = false;
      obs.blueFlagBlocked = false;
      obs.blueFlagYieldSign = 0;
      obs.blueFlagPlayer = false;
      obs.aheadIdx = NOBODY;
      obs.aheadDs = Infinity;
      obs.minGapAheadSec = Infinity;

      if (!this._ghostPlayer) {
        this._see(c, env, PLAYER, pProj.s, pProj.lat, pVLon, this.playerVLat, this.playerAx, this._playerStoodSec > STANDS, this.playerTotalDist);
      }
      const playerAlongside = obs.sideBlockedL || obs.sideBlockedR;

      // What this car means for the player: tow, wake, DRS, and the spotter's calls
      const dsPlayerToCar = signedDeltaS(pProj.s, c.s, totalLen);
      const dLatPlayerToCar = c.lat - pProj.lat; // + = the rival is to the player's LEFT
      const absDLatP = Math.abs(dLatPlayerToCar);
      if (dsPlayerToCar > 0.5 && dsPlayerToCar < 120.0) {
        const gapP = dsPlayerToCar / Math.max(8, 0.5 * (pSpeed + c.v));
        if (gapP < playerMinGapAheadSec) playerMinGapAheadSec = gapP;
        if (gapP < 1.2 && pSpeed > 30 && absPlayerK > 0.004 && c.v > 22 && absDLatP < 3.6) {
          const da = clamp((1.2 - gapP) / 0.95, 0, 1) * clamp(1 - absDLatP / 3.6, 0.25, 1)
            * clamp((pSpeed - 30) / 22, 0.25, 1) * clamp((absPlayerK - 0.004) / 0.012, 0.30, 1);
          if (da > playerDirtyAirBest) playerDirtyAirBest = da;
        }
      }
      if (dsPlayerToCar > 3.5 && dsPlayerToCar < TOW_FAR && c.v > 20 && absDLatP < 1.95) {
        const tow = towAt(dsPlayerToCar) * (1 - absDLatP / 1.95);
        if (tow > playerDraftBest) {
          playerDraftBest = tow;
          playerDraftPan = clamp(-dLatPlayerToCar / 1.95, -1, 1); // -1 = the car ahead is to the left
        }
      }
      if (Math.abs(dsPlayerToCar) < 5.0 && absDLatP < 4.2) {
        if (dLatPlayerToCar > 0.4) {
          spotLeft = true;
          if (absDLatP < nearLeftDist) nearLeftDist = absDLatP;
        } else if (dLatPlayerToCar < -0.4) {
          spotRight = true;
          if (absDLatP < nearRightDist) nearRightDist = absDLatP;
        }
      }
      if (dsPlayerToCar > 8 && dsPlayerToCar < 75 && c.v < 11 && this.raceElapsedMs > 4000 && !c.finished && !this.sc.on
        && c.v < 0.6 * (this.wet ? this.geom.baseWetSpeeds : this.geom.baseDrySpeeds)[sample.idx]) spotYellow = true; // slower than this bend asks for

      let pitCap = Infinity;
      for (let j = 0; j < this.cars.length; j++) {
        if (j === i) continue;
        const o = this.cars[j];
        // The two roads briefly share an edge. See a driver approaching
        // that point even while the pit path still controls his car.
        if ((o.pitComing || o.rejoin > 0 || o.pitPhase === "entering" || o.pitPhase === "exiting")
            && this._pitPath && !o.retired && !c.pitComing && c.rejoin <= 0) {
          const P = this._pitPath, entry = !!o.pitComing || o.pitPhase === "entering", gate = entry ? P.sIn : P.sOut;
          const left = o.pitPhase === "track" ? signedDeltaS(o.s, gate, totalLen) : entry ? -o.pitAt : P.len - o.pitAt;
          pitCap = Math.min(pitCap, pitTrafficCap(c.v, signedDeltaS(c.s, gate, totalLen), o.v, left, entry, Math.min(32, Math.sqrt(o.v ** 2 + 16 * Math.max(0, left)))));
        }
        if (!this.vsc.active && incidentYellowAt(c.s, o, totalLen)) obs.localYellow = true;
        if (o.pitPhase !== "track") continue;
        if (o.retired && (o.wreck === WRECK_REMOVED || Math.abs(o.lat) > halfW + 1.2)) continue; // off the road: the yellow covers it
        this._see(c, env, j, o.s, o.lat, o.v, o.vLat, o.ax, o.spinTimer > 0 || o.retired || o.stoodSec > STANDS, o.retired ? c.totalDist : o.totalDist);
      }

      // Rescue vehicles that take part of the road: steer round their inner edge like a stopped car
      for (let j = 0; j < this._obstacleCount; j++) {
        const o = this._obstacles[j];
        const inner = Math.abs(o.lat) - o.halfW;
        if (inner > halfW + 0.4) continue;
        const edgeLat = (o.lat >= 0 ? 1 : -1) * (inner + 1.0);
        // A lorry is longer than a car: he sees the end that is nearer to him, as if a car stood there
        const more = Math.max(0, o.halfL - 2.6), off = clamp(signedDeltaS(o.s, c.s, totalLen), -more, more);
        this._see(c, env, NOBODY, wrapS(o.s + off, totalLen), edgeLat, Math.max(0, o.v), 0, 0, true, c.totalDist);
      }
      // Rescue scene ahead: lift, hold position, no passing until the car is past it
      if (this._rescueLevel > 0) {
        const dsScene = signedDeltaS(c.s, this._rescueS, totalLen);
        if (dsScene > -14 && dsScene < 150) obs.localYellow = true;
      }
      if (obs.closeCall) c.incidentCaution = Math.max(c.incidentCaution, 0.10);

      // Both cars must clear the yellow. Cancel an earlier move as well,
      // or it can steer into a rescue vehicle instead of avoiding it.
      const holdBlue = this.vsc.active || obs.localYellow || obs.blueFlagBlocked || obs.evadeDs < Infinity || this.phase === "red";
      if (holdBlue) c.blueFlagTimer = 0;
      else if (obs.blueFlagTrigger) {
        c.blueFlagTimer = 2.4;
        c.blueFlagYieldSide = obs.blueFlagYieldSign || 1;
        c.defendTimer = 0;
        c.atkOn = false;
        if (obs.blueFlagPlayer) spotBlueFlag = true;
      }
      if (!holdBlue && dsPlayerToCar < -4 && -dsPlayerToCar < 1.2 * Math.max(15, c.v)
          && !c.finished && c.totalDist - this.playerTotalDist > totalLen * 0.65) blueForPlayer = i;
      if (!holdBlue && c.blueFlagTimer > 0 && dsPlayerToCar > 2 && dsPlayerToCar < 48
          && this.playerTotalDist - c.totalDist > totalLen * 0.65) spotBlueFlag = true;
      // A steward's order still applies under caution. Keep its own
      // half-second margin after returning the place.
      if (c.yieldTo > 0) {
        c.blueFlagYieldSide = c.lat >= pProj.lat ? 1 : -1;
        c.giveBackTimer = 0.5;
      }
      const yielding = c.blueFlagTimer > 0 || c.giveBackTimer > 0;

      // Being hunted wears on a driver
      c.pressure = clamp(c.pressure + (obs.hunterDs < 5 + c.v * 0.65 && !yielding ? 0.22 : -0.16) * dt, 0, 1);

      // 3b. Attack and defence
      const neutral = this.vsc.active || obs.localYellow || yielding || this.phase === "red" || c.finished || c.pitComing !== "";
      const attackLat = this._attack(c, env, neutral, dt);
      if (yielding) {
        desiredLat = clamp(c.blueFlagYieldSide * Math.max(1.8, maxLat - 0.55), -maxLat, maxLat);
        onLine = false;
      } else if (obs.evadeDs < Infinity) {
        desiredLat = obs.evadeLat;
        onLine = false;
      } else if (c.pitComing && signedDeltaS(c.s, this._pitPath.sIn, totalLen) < 85 + 2.5 * c.v) {
        desiredLat = this.pitLane.sideOut * maxLat;
        onLine = false;
      } else if (c.rejoin > 0) { // out of the pits: the line belongs to those at full speed until he is up to it
        c.rejoin = c.v > 0.78 * (this.wet ? this.geom.baseWetSpeeds : this.geom.baseDrySpeeds)[env.idx] ? 0 : c.rejoin - c.v * dt;
        desiredLat = this.pitLane.sideOut * maxLat;
        onLine = false;
      } else if (attackLat === attackLat) { // not NaN
        desiredLat = clamp(attackLat, -maxLat, maxLat);
        onLine = false;
      } else if (!neutral && this._wantsToDefend(c, env, effDef, braking)) {
        c.defendLat = clamp((env.turn > 0 ? -1 : 1) * Math.max(0, maxLat - 2.65), -maxLat, maxLat); // room for a car stays outside
        c.defendTimer = 2.2 + 1.4 * effDef;
        c.defendUsedOnStraight = true;
        c.defences++;
      }
      if (c.defendTimer > 0) {
        c.defendTimer = obs.sideBlockedL || obs.sideBlockedR || neutral ? 0 : Math.max(0, c.defendTimer - dt);
        if (!obs.localYellow && attackLat !== attackLat && obs.evadeDs === Infinity) { desiredLat = c.defendLat; onLine = false; }
      }

      // Behind the safety car: weaving on the straights keeps the tyres warm
      if (this.sc.on && !this.sc.going && onLine && c.v > 16 && env.toCorner > 50 && !obs.sideBlockedL && !obs.sideBlockedR) {
        desiredLat = clamp(baseLine * 0.4 + 1.7 * Math.sin(this.raceElapsedMs * 0.0024 + i * 1.9), -maxLat, maxLat);
        onLine = false;
      }

      // 3c. Nobody is perfect
      const slip = this._stepMistake(c, i, env, sample, halfW, dt);
      if (c.retired || c.spinTimer > 0) continue;
      if (slip !== 0 && !obs.hasSqueeze) {
        if (c.slipKind === SLIP_WIDE) desiredLat = clamp(-env.slipSide * (halfW + 0.5), -(halfW + 0.7), halfW + 0.7);
        else desiredLat = clamp(desiredLat - env.slipSide * 2.4, -maxLat, maxLat);
        onLine = false;
      }

      // No moving about under braking, unless somebody needs the room or he is the one who attacks
      const holdLane = braking && absKNow <= 0.012 && c.v > 22 && slip === 0 &&
        !(c.atkOn && c.atkPhase === ATK_OUT) && obs.evadeDs === Infinity && !yielding;
      // In rain a driver abandoning a tow can still be closing on a third car.
      // Keep the braking lane while that car occupies the return to the line.
      if (holdLane && onLine && c.brakeZoneLocked && this.wet && !neutral && !playerAlongside &&
          c.atkPhase === ATK_TOW && c.atkCool > 0 && c.atkIdx >= 0 &&
          obs.aheadIdx >= 0 && obs.aheadIdx !== c.atkIdx && obs.aheadDs < RIVAL_NEAR + PASS_BUFFER) {
        const next = this.cars[obs.aheadIdx];
        if (c.v > next.v && Math.abs(desiredLat - next.lat) < env.gapLat &&
            Math.abs(c.brakeZoneLockLat - next.lat) >= env.gapLat) onLine = false;
      }
      if (holdLane && !onLine) {
        if (!c.brakeZoneLocked) {
          c.brakeZoneLocked = true;
          c.brakeZoneLockLat = clamp(c.targetLat, -maxLat, maxLat);
        }
        desiredLat = c.brakeZoneLockLat;
      } else {
        c.brakeZoneLocked = false;
      }

      if (pitCap < Infinity) {
        const safe = clearPitSide(obs, this.pitLane.sideOut, maxLat - env.gapLat - 0.9, c.lat, desiredLat, pitCap);
        if (safe !== desiredLat) { desiredLat = safe; onLine = false; }
      }
      if (obs.hasSqueeze) { desiredLat = obs.squeezeLat; onLine = false; }
      if (obs.sideBlockedL && desiredLat > c.lat) { desiredLat = c.lat; onLine = false; }
      if (obs.sideBlockedR && desiredLat < c.lat) { desiredLat = c.lat; onLine = false; }
      const edge = slip !== 0 || c.shy > 0 ? halfW + 0.7 : maxLat;
      c.targetLat = clamp(desiredLat, -edge, edge);
      // Where a rescue crew works only one lane is open
      const closed = this._closed;
      const first = closed.any && c.v < 5; // side by side before the one open lane and both wait: whoever is ahead by most of a car goes first
      if (closed.any && closed.look(c.s, c.lat, c.v, c.targetLat, halfW, maxLat, totalLen, obs.sideBlockedL && !(first && this._leads(c, 1)), obs.sideBlockedR && !(first && this._leads(c, -1)))) {
        c.targetLat = closed.lat; onLine = false;
        obs.speedCap = Math.min(obs.speedCap, closed.cap);
        if (!closed.clear && closed.ahead > -2.6) obs.standDs = Math.min(obs.standDs, closed.ahead + 2.6);
      }
      // He has stood behind something that does not move, too close to turn out: back a little, then round it
      if (c.stoodSec > STANDS && obs.standDs < 9.5 && this._roomBehind(c, pProj)) { c.backing = BACK_WAY; c.stoodSec = 0; continue; }

      const slipstream = obs.slipstream;

      // Turbulent air behind another car costs grip in fast corners
      let dirtyLoss = 0;
      c.dirtyAirLevel = 0;
      if (obs.dirtyAir > 0.01 && c.v > 30 && absKNow > 0.004) {
        const ramp = clamp((c.v - 30) / 22, 0.25, 1) * clamp((absKNow - 0.004) / 0.012, 0.30, 1);
        dirtyLoss = 0.01 * obs.dirtyAir * ramp;
        c.dirtyAirLevel = obs.dirtyAir * ramp;
      }

      // Tyres: compound, wear and temperature, with the numbers of the player's car
      const comp = this.tyres[c.compound] ?? this.tyres.M;
      c.tireWear = Math.min(1, c.tireWear + wearRate * comp.wear * tyreLoad(c.v * dt, absKNow) * (1 + 0.16 * c.dirtyAirLevel));
      const warmRef = this.wet ? 70 : 78;
      const targetTemp = this.wet ? 74 : 88;
      const isCaution = !!(this.vsc?.active || this.sc?.on);
      if (isCaution) {
        const coolTo = this.wet ? 54 : 62;
        if (c.tireTempC > coolTo) c.tireTempC = Math.max(coolTo, c.tireTempC - 1.1 * dt);
      } else if (c.v > 4) {
        const loadWork = clamp(c.v / 55, 0, 1) * (0.65 + 0.55 * clamp(absKNow * 45 + c.braking, 0, 1.4));
        const heatCap = targetTemp + Math.min(16, c.dirtyAirLevel * 10 + (slip !== 0 ? 8 : 0));
        if (c.tireTempC < heatCap) {
          c.tireTempC = Math.min(heatCap, c.tireTempC + (1.65 + 1.2 * loadWork) * dt);
        } else if (c.tireTempC > targetTemp) {
          c.tireTempC = Math.max(targetTemp, c.tireTempC - 0.85 * dt);
        }
      }
      const coldDeficit = c.tireTempC < warmRef ? clamp((warmRef - c.tireTempC) / 24, 0, 1) : 0;
      const grip = comp.grip * tyreCondition(c.tireWear) * (1 - 0.07 * coldDeficit);

      // 4. How fast: what he dares here (plan), and what the car can do (the player's own engine)
      const inPiece = clamp((c.s - this.geom.cumS[sample.idx]) / this.geom.segLen[sample.idx], 0, 1);
      const ahead = Math.max(0, (1.0 + c.v * CONTROL_SEC) / this.geom.avgStep + inPiece - 0.5);
      const k0 = (sample.idx + (ahead | 0)) % S, kf = ahead - (ahead | 0);
      let targetV = (c.plan[k0] + (c.plan[(k0 + 1) % S] - c.plan[k0]) * kf) * c.paceMul * Math.sqrt(grip * (1 - dirtyLoss));
      // Away from his line the bend is tighter than the plan thinks
      const lineDev = Math.abs(c.lat - baseLine);
      if (lineDev > 0.9) {
        const w = clamp((lineDev - 0.9) / 2, 0, 1);
        for (let k = 0; k < 3; k++) {
          const at = inPiece + (c.v * k * 0.35) / this.geom.avgStep, i0 = (sample.idx + (at | 0)) % S;
          const kap = this.geom.kappa[i0] + (this.geom.kappa[(i0 + 1) % S] - this.geom.kappa[i0]) * (at - (at | 0));
          const lane = cornerSpeed(kap / Math.max(0.5, 1 + kap * c.lat), c.share * grip * c.paceMul * c.paceMul, this.wet) + k * 0.35 * 9;
          if (lane < targetV) targetV += (lane - targetV) * w;
        }
      }
      // Brakes later than on his own, down to the same speed at the slowest point
      const plannedV = targetV;
      if (c.late > 0) {
        const left = wrapS(this.geom.cumS[c.apex[sample.idx]] - c.s, totalLen);
        if (left < 150) targetV = Math.min(targetV + LATE_GAIN, Math.sqrt(targetV * targetV + 2 * c.late * brakeAccel(c.v, this.wet) * left));
      }
      const laneRequired = !onLine || lineDev > 0.9;
      if (laneRequired || lastLaneLimit) {
        const lane = this.wet ? this.geom.laneWet : this.geom.laneDry;
        const laneV = (lane[k0] + (lane[(k0 + 1) % S] - lane[k0]) * kf) * Math.sqrt(grip);
        // A sampled line can step past the car and back while the same lane
        // stays blocked. Hold only the clipped defensive bonus for one lateral
        // sample, then restore it over the next. Mandatory caps always win.
        const defending = this.wet && env.cornerNear && !playerAlongside && !c.atkOn && c.late > 0;
        if (laneRequired) {
          c.laneBrakeLimited = defending && plannedV <= laneV && targetV > laneV;
          targetV = Math.min(targetV, laneV);
        } else if (defending && plannedV <= laneV && targetV > laneV) {
          const step = Math.abs(line.slope[lineIdx]) * this.geom.avgStep;
          const room = Math.abs(c.lat - desiredLat);
          if (room < 2 * step) {
            c.laneBrakeLimited = true;
            targetV = laneV + (targetV - laneV) * Math.max(0, room / step - 1);
          }
        }
      }
      if (c.tactic === "conserve") targetV *= 0.985;
      targetV *= 1 - 0.004 * c.pressure; // his eyes are in the mirrors
      if (slip !== 0) targetV *= c.slipKind === SLIP_WIDE ? 0.93 : 0.965;
      if (obs.localYellow) targetV *= 0.82;
      if (c.pitComing) {
        const left = Math.max(0, signedDeltaS(c.s, this._pitPath.sIn, totalLen));
        targetV = Math.min(targetV, Math.sqrt(Math.min(30, this._pitPath.speeds[0]) ** 2 + 2 * 10 * left));
      }
      if (yielding) targetV *= 0.94;
      if (this.sc.on) targetV = Math.min(targetV, this.sc.paceFor(c, c.s, c.v, sample.idx));
      else if (this.vsc.active) targetV = Math.min(targetV * 0.95, this._vscSpeedAt(sample.idx));
      // Lift below the caution pace so a player obeying the limit can pass.
      if (c.yieldTo > 0) targetV *= 0.8;
      // Gentle slowing after the flag applies to the cooldown target only.
      // Corner entrances and traffic still require the full brake envelope.
      if (this.phase === "red" || c.finished) {
        const cruise = this.phase === "red" ? 25 : targetV * 0.6;
        targetV = Math.min(targetV, Math.max(cruise, c.v - 5 * CONTROL_SEC));
      }
      // Alongside another rival, a few centimetres or crossing the late-brake
      // threshold can flip right of way every tick. Give this voluntary lift
      // one control horizon for a full pedal sweep. Other limits still win
      // immediately, including the player and cars closing in the same lane.
      if (playerAlongside) obs.speedCap = Math.min(obs.speedCap, obs.cornerCap);
      else if (obs.cornerCap < Infinity || lastYieldAx < Infinity) {
        const free = Math.max(0, engineAccel(c.v, this.wet) + boostAccel(c.v));
        const stop = brakeAccel(c.v, this.wet);
        const wanted = clamp((obs.cornerCap - c.v) / CONTROL_SEC, -stop, free);
        const last = Math.min(lastYieldAx, free);
        const step = (free + stop) * dt / CONTROL_SEC;
        const nextAx = last + clamp(wanted - last, -step, step);
        if (nextAx < free) {
          c.cornerYieldAx = nextAx;
          obs.speedCap = Math.min(obs.speedCap, c.v + CONTROL_SEC * nextAx);
        }
      }
      const dmgFactor = 1 - 0.24 * c.damage;
      targetV = Math.min(targetV * Math.sqrt(dmgFactor), obs.speedCap);
      if (Math.abs(c.slipYaw) > 0.3) targetV = Math.min(targetV, 5.5); // still pointing the wrong way

      // Recover grip before trying to get back on line. A driver who has
      // run wide cannot keep accelerating simply because the next plan
      // sample is a straight.
      const outwards = c.lat * c.vLat > 0 ? Math.abs(c.vLat) : 0;
      const runout = Math.abs(c.lat) + outwards * (0.15 + outwards / 22);
      if (c.offRoad) targetV = Math.min(targetV, 12);
      else if (runout > halfW && outwards > 3) targetV = Math.min(targetV, Math.max(12, c.v - 1.5));

      const drsZone = !this.wet && !neutral ? this._findActiveDrsZone(c.s) : null;
      c.drs = drsZone !== null && c.v > 38 && absKNow < 0.0065 && c.braking < 0.1 && targetV > c.v;
      const launch = 1 + (c.launchBite - 1) * (1 - clamp(c.v / 28, 0, 1));
      const motor = neutral ? 0 : c.boostOn ? 1 : c.deploy;
      const demand = (targetV - c.v) / CONTROL_SEC;

      // 5. Aim for the lane. Tyre slip, yaw inertia and brake demand decide
      // whether the car makes it. A change of lane is a calmer move.
      const latErr = c.targetLat - c.lat;
      // His hands change over from one to the other in a quarter of a second
      c.onIt += clamp((onLine ? 1 : 0) - c.onIt, -4 * dt, 4 * dt);
      const ffV = (line.slope[lineIdx] + (line.slope[(lineIdx + 1) % S] - line.slope[lineIdx]) * lineF) * c.v * c.onIt;
      const calm = 3.6 + (1 - prof.smoothness) * 1.8, stiff = calm + (9 - calm) * c.onIt;
      const soft = 3.7 + prof.smoothness * 0.8, damp = soft + (6 - soft) * c.onIt;
      // He turns for the mean of the road from here to a good half second ahead: early and slowly, as people do
      const step = c.v / this.geom.avgStep, turnIn = c.v * c.v * (sample.kappa - this._bend(at - 0.1 * step, at + 0.6 * step + 0.5));
      const laneAx = clamp(latErr * stiff + (ffV - c.vLat) * damp + turnIn, -16, 16);
      c.draftLevel = slipstream;
      driveRival(c, dt, this.wet, sample, demand, laneAx, grip, launch, motor);
      c.lightSec = c.braking > 0.1 ? 0.15 : c.lightSec - dt;
      if (!c.lapDirty && (obs.speedCap < c.v + 0.5 || !onLine)) c.lapDirty = true;
      rollWheels(c, dt);
      c.pitch += (clamp(-c.ax * 0.0032, -0.042, 0.042) - c.pitch) * Math.min(1, 10 * dt);
      c.roll += (clamp(c.ay * 0.0028, -0.055, 0.055) - c.roll) * Math.min(1, 10 * dt);
      // Kinetic carbon-ceramic disc thermal model (heating ~ brake * v^2, convective airflow + rain cooling)
      const vNormSq = clamp((c.v * c.v) / (60 * 60), 0, 1.45);
      const heatRate = (c.braking > 0.15 && c.v > 10) ? c.braking * vNormSq * 3.4 : 0;
      const coolRate = (0.28 + c.v * 0.011 + (this.wet ? 0.32 : 0)) * c.brakeGlow;
      c.brakeGlow = clamp(c.brakeGlow + (heatRate - coolRate) * dt, 0, 1);

      rivalGear(c);
      if (c.gear < c.prevGear && c.rpm > 4400) {
        c.overrunPop = Math.max(c.overrunPop, 0.95);
      } else if (c.gear > c.prevGear && c.throttle > 0.72 && c.v > 18) {
        c.overrunPop = Math.max(c.overrunPop, 0.58);
      } else if (c.prevThrottle > 0.65 && c.throttle < 0.15 && c.rpm > 5200) {
        c.overrunPop = Math.max(c.overrunPop, 0.65);
      }
      c.prevGear = c.gear;
      c.prevThrottle = c.throttle;

      // Advance arclength, live sector splits & lap counter
      // Outside of a bend the way is longer than along the middle of the road
      const ds = (c.v * dt) / clamp(1 + sample.kappa * c.lat, 0.75, 1.35);
      const prevCarS = c.s;
      c.s = wrapS(c.s + ds, totalLen);
      c.totalDist += ds;
      c.offRoad = Math.abs(c.lat) - CAR_HALF_W > halfW;
      this._timeOnTrack(c, prevCarS, totalLen);

      this._updateCarWorldPos(c, sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf));
    }

    // Update exposed player draft metric, dirty-air wake, official DRS zone eligibility, wake pan & live spotter state (zero GC!)
    const playerDrsZone = (this.phase === "racing" && !this.wet && !this.vsc.active)
      ? this._findActiveDrsZone(pProj.s)
      : null;
    this.playerNextDrsM = 0;
    if (!playerDrsZone && this.phase === "racing" && !this.wet && !this.vsc.active) {
      let next = Infinity;
      for (let i = 0; i < this.drsZones.length; i++) next = Math.min(next, wrapS(this.drsZones[i].startS - pProj.s, totalLen));
      if (next < Infinity) this.playerNextDrsM = next;
    }
    this.playerDraftBest = this.phase === "racing" ? playerDraftBest : 0;
    this.playerDraftPan = (this.phase === "racing" && playerDraftBest > 0.01) ? playerDraftPan : 0;
    this.playerDirtyAirBest = this.phase === "racing" ? playerDirtyAirBest : 0;
    this.playerGapAheadSec = this.phase === "racing" ? playerMinGapAheadSec : Infinity;
    this.playerDrsZoneId = playerDrsZone ? playerDrsZone.id : 0;
    this.playerDrsEligible = this.phase === "racing"
      && !this.wet
      && !this.vsc.active
      && this.playerDrsZoneId > 0;
    const spot = this.spotterState;
    spot.carLeft = this.phase === "racing" && spotLeft;
    spot.carRight = this.phase === "racing" && spotRight;
    spot.threeWide = spot.carLeft && spot.carRight;
    spot.yellowAhead = this.phase === "racing" && spotYellow;
    const blue = (spotBlueFlag || blueForPlayer !== NOBODY) && this.phase === "racing"
      && !this._ghostPlayer && !this.playerInPits && !this.isYellowAt(pProj.s);
    spot.blueFlagAhead = blue && spotBlueFlag;
    spot.blueFlagFor = blue && blueForPlayer !== NOBODY ? this.cars[blueForPlayer].code : "";
    spot.slipstreamTow = this.phase === "racing" && playerDraftBest > 0.35 && pSpeed > 32 && !this.vsc.active;
    spot.vscActive = this.phase === "racing" && this.vsc.active;
    spot.nearestLeftDist = spot.carLeft ? nearLeftDist : Infinity;
    spot.nearestRightDist = spot.carRight ? nearRightDist : Infinity;
    if (this.phase === "racing") {
      if (spot.carLeft) {
        this._spotterLeftHold += dt;
        this._spotterLeftClearHold = 0;
      } else {
        this._spotterLeftHold = 0;
        this._spotterLeftClearHold += dt;
      }
      if (spot.carRight) {
        this._spotterRightHold += dt;
        this._spotterRightClearHold = 0;
      } else {
        this._spotterRightHold = 0;
        this._spotterRightClearHold += dt;
      }
      if (spot.yellowAhead) this._spotterYellowHold += dt;
      else this._spotterYellowHold = 0;
      if (spot.blueFlagAhead) this._spotterBlueFlagHold += dt;
      else this._spotterBlueFlagHold = 0;
      if (spot.slipstreamTow) this._spotterDraftHold += dt;
      else this._spotterDraftHold = 0;
      if (this._spotterLeftClearHold >= 0.45 || this._spotterRightClearHold >= 0.45) this._spotterAnnouncedThreeWide = false;
    }

    // Apply aerodynamic slipstream / symmetric dirty-air front downforce wake + official DRS drag reduction to player car (ABI 1.7!)
    if (this.phase === "racing" && playerSim?.setDraftFactor) {
      // The kernel handles both wings. Only the wake belongs here.
      const targetDrag = clamp(1 - CAR.towDrag * playerDraftBest, 0.80, 1.0);
      const dirtyAeroPenalty = playerDirtyAirBest > 0.01 ? (0.06 + 0.04 * playerDirtyAirBest) : 0;
      const targetAero = clamp(1 - 0.06 * playerDraftBest - dirtyAeroPenalty, 0.82, 1.0);
      this.playerDraftDrag += (targetDrag - this.playerDraftDrag) * Math.min(1, 8 * dt);
      this.playerDraftAero += (targetAero - this.playerDraftAero) * Math.min(1, 8 * dt);
      playerSim.setDraftFactor(this.playerDraftDrag, this.playerDraftAero);
    }

    if (this.sc.on && live && !this._ghostPlayer) {
      const at = this._scAt, sm = sampleTrackAtS(this.track, this.geom, this.sc.s, this._sampleBuf);
      at.x = sm.cx + sm.sx * this.sc.lat; at.z = sm.cz + sm.sz * this.sc.lat; at.tx = sm.tx; at.tz = sm.tz; at.sx = sm.sx; at.sz = sm.sz;
      if (this._scHitSec > 0) this._scHitSec -= dt;
      else if (this.sc.touch(playerSim, playerState, at)) this._scHitSec = 0.14;
    }

    // 6. Two-way rigid-body car-to-car collision resolution (Player <-> AI & AI <-> AI)
    if (live) this._resolveCarCollisions(playerSim, playerState);
    // A contact above can detach a wing on this tick. Keep the zone ID for
    // track position, but suppress both the current cue and advance advice.
    this._playerWingMissing = !hasDrsWings(playerSim?.partFlags?.());
    if (this._playerWingMissing) {
      this.playerDrsEligible = false;
      this.playerDrsOpen = false;
      this.playerNextDrsM = 0;
    }
    if (this.phase === "racing") this.story.step(dt);
    if (this.phase === "racing" && !this._alone && this.stewards.mode !== "off") {
      const ctx = this._stewardCtx;
      ctx.dt = dt;
      ctx.off = isOffTrack && !this._ghostPlayer;
      ctx.gone = this.playerCarLeft; // nobody sits in the player's car any more
      ctx.limits = playerSim?.limits?.(this._limits) ?? null;
      this.stewards.step(ctx);
    }
  }

  /**
   * What one car makes of another: tow and wake, room beside it, who has the corner, and how close it may come.
   * `oi` is the index of the other car, PLAYER, or NOBODY for something standing in the road. Fills _obsScratch.
   */
  _see(c, env, oi, oS, oLat, oV, oVLat, oAx, stuck, oDist) {
    const obs = this._obsScratch;
    const ds = signedDeltaS(c.s, oS, this.geom.totalLen); // + = ahead of us
    if (ds > 130 || ds < -130) return;
    const dLat = oLat - c.lat;                            // + = to our left
    const absDLat = Math.abs(dLat);
    const isPlayer = oi === PLAYER;

    if (ds > 0.5 && !stuck) {
      const gap = ds / Math.max(8, 0.5 * (c.v + oV));
      if (gap < obs.minGapAheadSec) obs.minGapAheadSec = gap;
      if (ds < obs.aheadDs) { obs.aheadDs = ds; obs.aheadIdx = oi; }
      if (ds > 3.0 && gap < 1.2 && absDLat < 3.4 && oV > 22) {
        const da = clamp((1.2 - gap) / 0.95, 0, 1) * clamp(1 - absDLat / 3.4, 0.25, 1);
        if (da > obs.dirtyAir) obs.dirtyAir = da;
      }
      if (ds > 3.5 && ds < TOW_FAR && absDLat < 1.85 && oV > 22) {
        const tow = towAt(ds) * (1 - absDLat / 1.85);
        if (tow > obs.slipstream) obs.slipstream = tow;
      }
    }
    if (ds < -4.5 && !stuck && oV > 15 && -ds < obs.hunterDs) {
      obs.hunterDs = -ds; obs.hunterV = oV; obs.hunterIdx = oi;
    }

    // At least most of a lap down with a faster car right behind
    if (!this.sc.on && oDist - c.totalDist > this.geom.totalLen * 0.65 && ds < -2.0 && ds > -(10 + c.v) && !stuck) {
      if (this.isYellowAt(oS) || (isPlayer && this.playerInPits)) obs.blueFlagBlocked = true;
      obs.blueFlagTrigger = true;
      obs.blueFlagYieldSign = env.turn ? env.turn : (c.lat >= 0 ? 1 : -1); // to the outside of the next corner
      if (isPlayer) obs.blueFlagPlayer = true;
    }
    if (c.v > 8 && Math.abs(ds) < 4.75 && absDLat < 2.1) obs.closeCall = true;

    // Something slow or spinning ahead: lift and go round it where there is more room
    const crawls = ds > 1.0 && ds < clamp(28 + c.v * 0.72, 34, 74) && (stuck || this._crawls(env, ds, oV, c));
    if (crawls || (ds > 1.0 && ds < 120 && c.v - oV > 12 && this._isSlow(env, ds, oV, c))) {
      if (crawls) obs.localYellow = true;
      if (ds < obs.evadeDs) {
        const side = env.maxLat - oLat >= oLat + env.maxLat ? 1 : -1;
        obs.evadeDs = ds;
        obs.evadeLat = clamp(oLat + side * (env.gapLat + 0.9), -env.maxLat, env.maxLat);
      }
    }

    // Never into the back of anybody: keep the speed from which the gap still reaches
    if (ds > 0 && ds < 70) {
      const closing = c.v - oV;
      const tLook = clamp(ds / Math.max(8, closing), 0.12, 0.95);
      const inLane = absDLat < 2.2;
      if (inLane || Math.abs(dLat + (oVLat - c.vLat) * tLook) < 2.1) {
        const bold = c.stalkIdx === oi && c.stalkDist > 250; // he has studied this gearbox for a while
        const stands = stuck && oV < 1;
        if (stands && absDLat < 1.9 && ds < obs.standDs) obs.standDs = ds;
        const room = (isPlayer ? 6.4 + env.caution * 2.2 : bold ? 5.1 : 5.4 + env.caution * 1.3)
          + (env.lap1 ? 2.6 : 0) + (this.wet ? 1.8 : 0) + (c.shy > 0 && isPlayer ? 3 : 0)
          + (stands ? 6 : 0) // room to turn out from a standstill
          + Math.max(0, closing) * (0.16 + (1 - c.awareness) * 0.24)
          + (oAx < -6 ? clamp((-oAx - 6) * 0.25, 0, isPlayer ? 4.5 : 2.4) * (0.7 + 0.45 * env.caution) : 0);
        const dec = (isPlayer ? 0.55 : 0.72) * brakeAccel(oV, this.wet) * (1.06 - 0.22 * env.caution);
        // Closer than that already: hold the gap, behind the player open it again
        const vSafe = ds > room ? Math.sqrt(oV * oV + 2 * dec * (ds - room)) : isPlayer ? Math.max(0, oV - (room - ds) * 1.4) : oV;
        // Almost stopped behind something that will not move: creep round it. At a speed of nothing no wheel steers, and he
        // would stand there for the rest of the race
        const queues = oi >= 0 && !this.cars[oi].retired && this.cars[oi].stoodSec < 14; // he only waits himself and may want to come back a little: leave him the room
        const creep = !stands || c.v > 4 ? 0 : absDLat > 1.6 ? 2.5 : clamp(0.8 * (ds - (queues ? 11 : 5.4)), 0, 3.5);
        obs.speedCap = Math.min(obs.speedCap, Math.max(creep, inLane ? vSafe : vSafe + 1.4));
        if (absDLat < (stands && c.v <= 4 ? 1.6 : 2.05)) {
          const close = 5.2, lift = 1.5;
          if (ds < close) obs.speedCap = Math.min(obs.speedCap, Math.max(0, oV - lift));
          else if (this.wet && ds < close + 0.5 * lift * CONTROL_SEC && oi >= 0 && !stuck &&
              oV > 12 && closing <= 12 && env.cornerNear && env.kappa * dLat > 0 && !this.sc.on && !this.vsc.active) {
            // On the shorter inside arc we can catch a faster car. Ease out of
            // the lift over the gap a linear release gains in one control interval.
            obs.speedCap = Math.min(obs.speedCap, oV - lift + 2 * (ds - close) / CONTROL_SEC);
          }
        }
      }
    }

    // Beside us; nose to tail in the same lane is something else
    const near = isPlayer ? 6.4 : RIVAL_NEAR;
    if (ds < near && ds > -near && (absDLat > 1.5 || Math.abs(ds) < 4.2)) {
      const side = dLat >= 0 ? -1 : 1; // the side of him that we are on
      obs.lateBrakeShare = 1;
      if (dLat >= 0) obs.sideBlockedL = true; else obs.sideBlockedR = true;
      if (isPlayer && !stuck) {
        // The player owes us nothing. Leave him a car's width, look where he is going, and lift rather than touch.
        const his = oLat + oVLat * 0.45, want = 3.05 + (c.shy > 0 ? 0.7 : 0);
        const edge = env.maxLat + 0.9;
        if ((c.lat - his) * side < want) {
          const safe = clamp(his + side * want, -edge, edge);
          obs.squeezeLat = safe;
          obs.hasSqueeze = true;
          const left = Math.min((safe - his) * side, (c.lat + c.vLat * 0.3 - his) * side);
          if (ds > -3.2 && left < 2.5) obs.speedCap = Math.min(obs.speedCap, Math.max(0, oV - 2 - (2.5 - left) * 4));
        }
        if (c.shy > c.shyLift && ds > -3.2) obs.speedCap = Math.min(obs.speedCap, Math.max(0, oV - 3.5));
      } else if (absDLat < env.gapLat) {
        const safe = clamp(oLat + side * env.gapLat, -env.maxLat, env.maxLat);
        obs.squeezeLat = obs.hasSqueeze ? 0.5 * (obs.squeezeLat + safe) : safe;
        obs.hasSqueeze = true;
      }
      // Who has the corner: the one on the inside, if he is at least half alongside. The other one leaves it to him.
      // Rivals who are level fight it out: whoever is outside may stay there as long as he keeps his nose in front of
      // the other one's rear wheels, and each leaves the other a lane.
      if (env.cornerNear && env.turn && !stuck && oV >= 10 && Math.abs(ds) < 4.9) {
        const inside = env.turn > 0 ? -1 : 1, weInside = (c.lat - oLat) * inside > 0;
        let yieldV = Infinity;
        if (weInside) {
          if (ds > 3.6 && !(c.late > 0 && c.braking > 0.2)) yieldV = oV * 0.955;
        } else if (ds > (isPlayer || env.lap1 ? -2.0 - 1.6 * env.caution : -2.6 + 1.8 * c.nerve)) {
          yieldV = Math.max(8, oV * 0.97 - (ds > 0 ? 0.6 : 0));
        }
        if (isPlayer) obs.speedCap = Math.min(obs.speedCap, yieldV);
        else obs.cornerCap = Math.min(obs.cornerCap, yieldV);
      }
      return;
    }
    // Past him, but not clear of his nose yet: hold the lane
    if (ds <= -near && ds > -(near + PASS_BUFFER) && absDLat < env.gapLat + 0.9) {
      // Keep the lane reserved. In rain, ease off defensive late braking
      // over the distance its speed bonus adds in one control interval.
      const share = this.wet && !isPlayer && !stuck
        ? Math.min(1, (near + PASS_BUFFER + ds) / (LATE_GAIN * CONTROL_SEC)) : 1;
      obs.lateBrakeShare = Math.max(obs.lateBrakeShare, share);
      if (dLat > 0) obs.sideBlockedL = true; else obs.sideBlockedR = true;
    }
  }

  /** Is a car much slower than anybody would be at its place? A hairpin or a crowded start is no reason to swerve. */
  _crawls(env, ds, oV, c) {
    if (this.sc.on && this.stewards.owes(this.cars.indexOf(c))) return oV < 0.85 * this.sc.v; // the player lets him by again
    if (oV > (this.sc.on ? 6 : 12)) return false;
    if (c.totalDist - c.gridAt < 150) return oV < 2.5 && c.v > 5;
    const base = this.wet ? this.geom.baseWetSpeeds : this.geom.baseDrySpeeds;
    return oV < 0.5 * base[(env.idx + Math.round(ds / this.geom.avgStep)) % this.geom.S];
  }

  /** Running, but far below the pace of the place: just out of the pits, or picking up speed after a mistake. */
  _isSlow(env, ds, oV, c) {
    if (this.vsc.active || c.totalDist - c.gridAt < 400) return false;
    const base = this.wet ? this.geom.baseWetSpeeds : this.geom.baseDrySpeeds;
    return oV < 0.62 * base[(env.idx + Math.round(ds / this.geom.avgStep)) % this.geom.S];
  }

  /**
   * How far behind the other car he would be at the slowest point of the next braking zone, in metres from middle to
   * middle, if he went for it now with all he has: tow, battery and late brakes. Both cars are driven there in the head,
   * piece by piece of the road. Infinity when there is no such place within reach. The way to his own braking point is
   * left in `_toBrake`.
   */
  _reach(c, env, ds, oV) {
    const { S, segLen, avgStep } = this.geom, plan = c.plan, mul = c.paceMul, o = c.atkIdx === PLAYER ? null : this.cars[c.atkIdx];
    // The player's speeds are not known: like his own, as much faster or slower as their laps are
    const his = o ? o.plan : plan, hisMul = o ? o.paceMul : mul * (this.playerPaceMs > 0 ? speedFactor(this.playerPaceMs / c.paceMs - 1, c.paceSens) : 1);
    const lunge = this._lunge(c), first = env.idx, start = Math.max(1, Math.round(ds / avgStep));
    this._toBrake = Infinity;
    // Where it is: the first place that takes at least 9 m/s off him
    let at = -1, way = 0, top = c.v, v = c.v;
    for (let k = 1; way < 900; k++) {
      const i = (first + k) % S, len = segLen[(i - 1 + S) % S], lim = plan[i] * mul;
      way += len;
      const free = Math.sqrt(v * v + 2 * engineAccel(v, this.wet) * len);
      if (this._toBrake === Infinity && lim < Math.min(free, v) - 0.4) this._toBrake = way;
      v = Math.min(free, lim);
      if (v > top) { top = v; this._toBrake = Infinity; }
      if (c.apex[i] === i && top - lim > 9) { at = i; break; }
    }
    if (at < 0) return Infinity;
    if (this._toBrake === Infinity) this._toBrake = 0;
    const n = (at - first + S) % S;
    if (n <= start) return Infinity; // the other one is there already
    let mine = 0.14, theirs = 0, left = way, u = oV, spark = c.energy * CAR.boostSec;
    v = c.v;
    for (let k = 1; k <= n; k++) {
      const i = (first + k) % S, len = segLen[(i - 1 + S) % S];
      left -= len;
      const B = brakeAccel(v, this.wet);
      let lim = plan[i] * mul;
      if (left < 150) lim = Math.min(lim + 2, Math.sqrt(lim * lim + 2 * lunge * B * left));
      let push = engineAccel(v, this.wet) + CAR.drag * v * v * CAR.towDrag * 0.5;
      if (spark > 0) { push += boostAccel(v); spark -= len * boostAccel(v) / CAR.boost; }
      const nv = Math.max(Math.min(lim, Math.sqrt(v * v + 2 * push * len)), Math.sqrt(Math.max(9, v * v - 1.9 * B * len)));
      mine += (2 * len) / (v + nv);
      v = nv;
      if (k > start) {
        const nu = Math.min(his[i] * hisMul, Math.sqrt(u * u + 2 * (engineAccel(u, this.wet) + (o ? o.deploy : 0.15) * boostAccel(u)) * len));
        theirs += (2 * len) / (u + nu);
        u = Math.max(4, nu);
      }
    }
    return (mine - theirs) * plan[at] * mul;
  }

  /** The share of the brakes he adds in a lunge: more with more nerve, less in the rain and against novice players. */
  _lunge(c) {
    const lvl = levelFromSettings(this.settings);
    const playerMul = lvl >= 85 ? 1.0 : lvl >= 60 ? 0.85 : 0.6;
    return c.spare * (0.5 + 0.5 * c.nerve) * (this.wet ? 0.6 : 1) * (c.atkIdx === PLAYER ? playerMul : 1);
  }

  /** The lateral place an attack wants, or NaN. A driver commits once and then sees it through or gives it up. */
  _attack(c, env, neutral, dt) {
    const obs = this._obsScratch;
    if (c.atkCool > 0) c.atkCool -= dt;
    c.boostOn = false;
    c.late = 0;

    // Following: how long has he been looking at the same gearbox?
    const oi = obs.aheadIdx, gap = obs.minGapAheadSec;
    if (oi !== NOBODY && gap < 0.95) {
      if (c.stalkIdx !== oi) { c.stalkIdx = oi; c.stalkDist = 0; }
      c.stalkDist += c.v * dt;
    } else if (gap > 1.5 || oi !== c.stalkIdx) {
      c.stalkDist = 0;
      c.stalkIdx = NOBODY;
    }

    if (!c.atkOn) {
      if (neutral || c.damage > 0.35 || c.shy > 0 || c.slipKind !== 0) return NaN;
      // Under attack himself: battery on the straight, and the last one to brake
      const beside = obs.sideBlockedL || obs.sideBlockedR;
      if (!env.lap1 && beside) c.late = c.spare * (0.25 + 0.55 * c.nerve) * (this.wet ? 0.6 * obs.lateBrakeShare : 1) * (this._ghostPlayer || obs.hunterIdx !== PLAYER ? 1 : 0.6);
      if ((beside || (obs.hunterDs < c.v * 0.5 && obs.hunterV > c.v - 0.5)) && c.profile.defensiveBias > 0.55 && env.toCorner > 60 && Math.abs(env.kappa) < 0.006 && c.energy > 0.2) c.boostOn = true;
      if (c.atkCool > 0 || oi === NOBODY || (oi === PLAYER && this._peaceSec > 0)) return NaN;
      if (env.toCorner < 60 || Math.abs(env.kappa) > 0.006 || obs.aheadDs > 48 || (env.lap1 && c.totalDist < 350)) return NaN;
      const his = oi === PLAYER ? this.playerPaceMs : this.cars[oi].paceMs, hisV = oi === PLAYER ? this.playerPrevSpeed : this.cars[oi].v;
      const quicker = his > 0 ? his / c.paceMs - 1 : 0; // share of a lap he could go faster
      const closing = c.v - hisV;
      const need = this.geom.totalLen * clamp(0.5 - 0.42 * c.nerve - 12 * Math.max(0, quicker), 0.04, 0.5);
      const lvl = levelFromSettings(this.settings);
      const stalkMul = lvl >= 85 ? 1.0 : lvl >= 60 ? 1.18 : 1.5;
      const boldPlayer = lvl >= 85 ? (3 + 2 * c.nerve) : lvl >= 60 ? (2 + 1.8 * c.nerve) : (1 + 1.6 * c.nerve);
      if (!(closing > 2.2 || c.stalkDist > need * (oi === PLAYER ? stalkMul : 1))) return NaN;
      if ((c.atkLook -= dt) > 0) return NaN; // ten times a second is often enough to think about it
      c.atkLook = 0.1;
      c.atkIdx = oi;
      c.atkSees = this._reach(c, env, obs.aheadDs, hisV);
      c.atkWay = this._toBrake;
      if (c.atkSees > (oi === PLAYER ? boldPlayer : 3 + 2 * c.nerve)) return NaN;
      c.atkOn = true;
      c.atkPhase = ATK_TOW;
      c.atkSide = 0;
      c.atkT = 0;
      c.attacks++;
    }

    const player = c.atkIdx === PLAYER, o = player ? null : this.cars[c.atkIdx];
    const oS = player ? this._projBuf.s : o.s, oLat = player ? this._projBuf.lat : o.lat, oV = player ? this.playerPrevSpeed : o.v;
    const ds = signedDeltaS(c.s, oS, this.geom.totalLen);
    c.atkT += dt;
    if (ds < -(player ? 8 : 6.2)) { // through
      c.atkOn = false; c.atkCool = 4; c.stalkDist = 0;
      if (player) {
        const lvl = levelFromSettings(this.settings);
        this._peaceSec = lvl >= 85 ? 1.5 : lvl >= 60 ? 4 : 14;
      }
      if (o && c.v > 15) { o.atkCool = 0; o.stalkIdx = c.idx; o.stalkDist = 900 * o.nerve; } // and the other one wants it back
      return NaN;
    }
    const inCorner = Math.abs(env.kappa) > 0.0085, closing = c.v - oV;
    // How far apart they will be at the slowest point: metres shrink as both slow down for it
    const slow = c.plan[c.apex[env.idx]] * c.paceMul, there = ds * Math.min(1, slow / Math.max(5, c.v)), brakes = c.braking > 0.2 && c.v > slow + 1.5;
    if (neutral || c.atkT > 24 || ds > 60 || c.shy > 0 || (!player && (o.pitPhase !== "track" || o.retired))
      || (c.atkPhase === ATK_OUT && inCorner && (brakes ? there > (player ? 4.2 : 5.5) : ds > (player ? 4.2 : 5)))) {
      c.atkOn = false;
      c.atkCool = 2 + 9 * (1 - c.nerve);
      return NaN;
    }
    c.boostOn = !inCorner && env.toCorner > 15;
    if (c.atkPhase === ATK_TOW) {
      // Stay in the tow until it is time to get alongside for the corner, unless there is a run on him
      if ((c.atkLook -= dt) <= 0) { c.atkLook = 0.1; c.atkSees = this._reach(c, env, ds, oV); c.atkWay = this._toBrake; }
      const at = c.atkSees, run = closing > 2 && ds < 9.5 + closing * 1.1;
      if (!run && c.atkWay > c.v) return oLat;
      const inside = env.turn > 0 ? -1 : 1, want = env.gapLat + (player ? 0.75 : 0.35), bold = player ? 1 + 1.6 * c.nerve : 3 + 2 * c.nerve;
      // The inside of the next corner if there is room for a car, otherwise round the outside, but only level with him
      const side = (run || at < bold) && this._laneFree(c, env, oLat + inside * want, ds) ? inside
        : (run || at < 1.5) && this._laneFree(c, env, oLat - inside * want, ds) ? -inside : 0;
      if (!side) {
        if (c.atkWay > 0.5 * c.v) return oLat;
        c.atkOn = false; // no way past here; he waits for the next place
        c.atkCool = 1;
        return NaN;
      }
      c.atkSide = side;
      c.atkPhase = ATK_OUT;
    }
    if (there < 7) c.late = this._lunge(c);
    // Beside him, or on the line that he would take anyway where that is further away from the other car
    const lane = oLat + c.atkSide * (env.gapLat + (player ? 0.75 : 0.35));
    return c.atkSide > 0 ? Math.max(lane, env.line) : Math.min(lane, env.line);
  }

  /** Mean bend of the road from place `a` to `b`, counted in samples; both may lie beyond the line. */
  _bend(a, b) {
    const S = this.geom.S, sum = this._bends;
    const upTo = (x) => { const n = Math.floor(x), i = ((n % S) + S) % S; return Math.floor(n / S) * sum[S] + sum[i] + (sum[i + 1] - sum[i]) * (x - n); };
    return (upTo(b) - upTo(a)) / (b - a);
  }

  /** Is there a lane at `lat`, on the road and with nobody in it? */
  _laneFree(c, env, lat, ds) {
    if (Math.abs(lat) > env.maxLat) return false;
    const L = this.geom.totalLen, far = ds + 14;
    if (c.atkIdx !== PLAYER && !this._ghostPlayer) {
      const d = signedDeltaS(c.s, this._projBuf.s, L);
      if (d > -6 && d < far && Math.abs(this._projBuf.lat - lat) < 2.6) return false;
    }
    for (let j = 0; j < this.cars.length; j++) {
      const o = this.cars[j];
      if (o === c || j === c.atkIdx || o.pitPhase !== "track" || o.wreck === WRECK_REMOVED) continue;
      const d = signedDeltaS(c.s, o.s, L);
      if (d > -6 && d < far && Math.abs(o.lat - lat) < 2.3) return false;
    }
    return true;
  }

  /** Runs wide, misses the apex or half spins the car. Returns the kind of mistake that is under way, or 0. */
  _stepMistake(c, index, env, sample, halfW, dt) {
    if (c.slipKind) {
      c.slipT -= dt;
      env.slipSide = c.slipSide;
      if (c.slipT <= 0) c.slipKind = 0;
      return c.slipKind;
    }
    if (this.phase !== "racing" || c.finished) return 0;
    // Somebody in his mirrors for a while: once in a few laps he brakes a little too late, and the door is open
    const next = c.apex[env.idx];
    let forced = c.rolled === -2 - next;
    if (c.rolled !== next && !forced && c.braking > 0.4) {
      c.rolled = next;
      if (c.pressure > 0.6 && c.v > 1.3 * c.plan[next] && this._rand() < 0.055 * (1.5 - c.profile.consistency) * c.pressure) {
        c.rolled = -2 - next;
        c.slipNext = SLIP_WIDE;
        c.slipAt = c.s;
        forced = true;
      }
    }
    if (!c.slipNext || c.s < c.slipAt) return 0;
    if (c.s > c.slipAt + 0.3 * this.geom.totalLen) { c.slipNext = 0; return 0; } // no fitting corner came
    const obs = this._obsScratch;
    if (Math.abs(env.kappa) < 0.011 || c.v < 13 || c.v > 48 || this.vsc.active || env.lap1) return 0;
    // Not with somebody beside him, and a spin only with an empty road behind
    if (obs.sideBlockedL || obs.sideBlockedR || obs.hunterDs < (c.slipNext === SLIP_SPIN ? 45 : forced ? 5 : 9)) return 0;
    const inside = env.kappa > 0 ? -1 : 1, kind = c.slipNext;
    c.slipNext = 0;
    c.slipKind = kind;
    c.slipSide = env.slipSide = inside;
    c.mistakes++;
    const lead = c.totalDist - this.playerTotalDist, code = c.profile.code;
    // An opening missed in the pits or under yellow stays quiet for the
    // rest of this lock. A spin is a hazard even when passing is unsafe.
    c.slipQuiet = kind !== SLIP_SPIN && (obs.localYellow || !this._clearForPass(c));
    if (this.onRadio && !this._ghostPlayer && !this._alone && !c.slipQuiet && (kind === SLIP_SPIN ? lead > 2 : lead >= 5) &&
        lead < 1.8 * Math.max(20, this.playerPrevSpeed) && this.raceElapsedMs > this._slipToldMs + 25_000) {
      this._slipToldMs = this.raceElapsedMs;
      this.onRadio((kind === SLIP_SPIN ? [`${code} spins! Mind the car.`, `${code} has lost it. Go past.`, `${code} is sideways, find the gap.`, `${code} spins in front of you!`]
        : forced ? [`${code} cracks! Go now.`, `${code} ran wide, that was you. Go!`, `The pressure works, ${code} is wide.`, `${code} braked too late. There's the door.`]
          : [`${code} is wide, go now.`, `Mistake by ${code}. Take it.`, `${code} missed the corner. Go!`, `${code} leaves the door open.`])[this._line(LINE_SLIP, FOUR)], "engineer");
    }
    c.lapDirty = true;
    c.atkOn = false;
    c.lockupTimer = 0.45;
    c.lockupSide = inside;
    if (kind === SLIP_SPIN) {
      c.slipT = 9;
      c.spinTimer = 1.25;
      c.spinVelYaw = inside * (6.4 + 1.6 * this._rand()); // about half way round, the tail going out
      c.vLat = -inside * 2.2;
    } else {
      c.slipT = kind === SLIP_WIDE ? 1.7 : 1.2;
    }
    return kind;
  }

  /** One move to the inside per straight, early enough and only against somebody who is really coming. */
  _wantsToDefend(c, env, effDef, braking) {
    const obs = this._obsScratch;
    if (c.defendUsedOnStraight || c.defendTimer > 0 || env.lap1 || braking || c.damage > 0.35 || c.shy > 0 || c.atkOn) return false;
    if (effDef < 0.36 || obs.sideBlockedL || obs.sideBlockedR || Math.abs(env.kappa) > 0.006) return false;
    if (env.toCorner < 60 || env.toCorner > 60 + 260 * effDef || !env.turn) return false;
    return obs.hunterDs > 7 && obs.hunterDs < 9 + c.v * 0.42 * effDef && obs.hunterV - c.v > 0.7;
  }

  /** Nobody within BACK_WAY behind him, neither a rival nor the player. */
  _roomBehind(c, player) {
    const L = this.geom.totalLen, far = 2 * CAR_HALF_L + 1.2 + BACK_WAY;
    for (const o of this.cars) {
      if (o === c || o.wreck === WRECK_REMOVED || o.pitPhase !== "track") continue;
      const d = signedDeltaS(o.s, c.s, L);
      if (d > 0 && d < far + o.v * 4 && Math.abs(o.lat - c.lat) < 3) return false;
    }
    const d = signedDeltaS(player.s, c.s, L);
    return this._ghostPlayer || !(d > 0 && d < far + this.playerPrevSpeed * 4 && Math.abs(player.lat - c.lat) < 3);
  }
  /** Backwards at walking pace, the tail a little to the side away from where he wants to go next, so that the nose points there. */
  _backUp(c, sample, halfW, dt) {
    const ds = Math.min(BACK_V, 0.4 + (BACK_WAY - c.backing) * 1.5, 0.3 + c.backing * 1.5) * dt, way = clamp((c.targetLat - c.lat) * 0.5, -1, 1);
    c.backing = Math.max(0, c.backing - ds);
    c.v = ds / dt; rollWheels(c, -dt); c.v = 0; c.vLat = 0; c.yawRate = 0;
    c.steerRad += (-0.35 * way - c.steerRad) * Math.min(1, 5 * dt);
    c.crab += (0.22 * way - c.crab) * Math.min(1, ds * 0.9);
    c.lat = clamp(c.lat - c.crab * ds, -halfW, halfW);
    c.s = wrapS(c.s - ds, this.geom.totalLen); c.totalDist -= ds;
    c.throttle = 0.1; c.brake = c.braking = 0; c.ax = 0; c.rpm = 1700; c.lapDirty = true;
    this._updateCarWorldPos(c, sample);
  }

  _updateCarWorldPos(c, sample) {
    const wx = sample.cx + sample.sx * c.lat;
    const wz = sample.cz + sample.sz * c.lat;
    const gy = this.sampleGroundHeight ? this.sampleGroundHeight(wx, wz) : (sample.cy + sample.sy * c.lat);
    c.pos[0] = wx;
    // The road itself is smooth. What the ground beside it adds comes in softly, or he hops on every seam
    const road = sample.cy + sample.sy * c.lat;
    if (Number.isFinite(gy)) c.lift += (gy - road - c.lift) * Math.min(1, 20 * this._stepSec);
    c.pos[1] = road + c.lift;
    c.pos[2] = wz;
    const headingYaw = Math.atan2(sample.tx, sample.tz) + c.crab + c.slipYaw;
    c.yaw = headingYaw;
    c.vel[0] = sample.tx * c.v + sample.sx * c.vLat;
    c.vel[1] = 0;
    c.vel[2] = sample.tz * c.v + sample.sz * c.vLat;
  }

  _rivalHit(c, i, approach, nx, nz) {
    c.incidentCaution = Math.max(c.incidentCaution, 0.25);
    c.atkOn = false;
    if (approach < 4.6) return;
    c.damage = clamp(c.damage + clamp((approach - 4.6) * 0.042, 0.03, 0.42), 0, 1);
    if (approach > 8.5) this._recordHeavyIncident(i, this.raceElapsedMs * 0.001);
    if (c.pitPhase !== "track" || c.retired) return;
    if (approach >= RETIRE_APPROACH || c.damage > RETIRE_DAMAGE) {
      this._retire(c, i, clamp(0.55 + approach * 0.024, 0.8, 1.25), nx, nz);
    }
    // A high yaw impulse can spin the car. A centred hit need not do so.
    if (!c.retired && Math.abs(c.yawRate) > 2.8) {
      c.spinTimer = clamp(Math.abs(c.yawRate) * 0.25, 0.9, 2.4);
      c.spinVelYaw = c.yawRate;
      c.yawRate = 0;
    }
  }

  _resolveCarCollisions(playerSim, playerState) {
    const p = this._playerBody, q = playerState.quat, h = this._hit;
    p.pos[0] = playerState.pos[0]; p.pos[1] = playerState.pos[1] - 0.45; p.pos[2] = playerState.pos[2];
    p.vel[0] = playerState.linVel[0]; p.vel[2] = playerState.linVel[2];
    p.yaw = Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
    p.yawRate = playerState.angVel?.[1] ?? 0;
    for (const c of this.cars) c.fixed = c.pitPhase !== "track"; // the pit path is constrained

    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i];
      if (a.wreck === WRECK_REMOVED || a.wreckPosed) continue;
      const walls = !a.fixed && !a.retired && this._barriers?.(a.pos);
      if (walls) for (const wall of walls) {
        if (!carContact(a, wall, h)) continue;
        strikeRival(a, sampleTrackAtS(this.track, this.geom, a.s, this._sampleBuf), h.jx, h.jz, h.dwA);
        if (h.approach >= 0.35 && this.raceElapsedMs >= a.nextWallHit) {
          a.nextWallHit = this.raceElapsedMs + 140;
          this.rivalBarrierHits++;
          this._rivalHit(a, i, h.approach, h.nx, h.nz);
        }
      }
      // The player and every rival use the same contact manifold. A heavy
      // Box3D hit delivers its impulse over several ticks. Allow this before
      // solving a second hit. Damage and radio calls have a longer cooldown.
      if (!this._alone && !this.playerCarTaken && this.contactCooldowns[i] <= 0.104 && carContact(p, a, h)) {
        const road = sampleTrackAtS(this.track, this.geom, a.s, this._sampleBuf);
        const hit = this.contactCooldowns[i] <= 0 && h.approach >= 0.35;
        const hitY = playerState.pos[1];
        playerSim?.applyCarContact?.(h.x, hitY, h.z, h.jx / h.impulse, 0, h.jz / h.impulse,
          hit ? Math.min(150, h.approach) : Math.min(4.5, h.approach), h.impulse, i + 1);
        p.vel[0] += h.jx / CAR_MASS;
        p.vel[2] += h.jz / CAR_MASS;
        p.yawRate += h.dwA;
        const lateralBefore = a.vLat * (road.sx * h.nx + road.sz * h.nz);
        strikeRival(a, road, -h.jx, -h.jz, h.dwB);
        if (hit) {
          const locZ = (p.pos[0] - a.pos[0]) * Math.sin(p.yaw) + (p.pos[2] - a.pos[2]) * Math.cos(p.yaw);
          if (this.stewards.mode !== "off") {
            if (Math.abs(locZ) > 3) this.stewards.contact({ front: locZ > 0 ? PLAYER : i, back: locZ > 0 ? i : PLAYER, approach: h.approach });
            else if (h.approach > 1.2 && lateralBefore > 0.6) this.stewards.excuse(PLAYER);
          }
          this._rivalHit(a, i, h.approach, -h.nx, -h.nz);
          if (h.approach >= 9.6) this._recordHeavyIncident(PLAYER, this.raceElapsedMs * 0.001);
          a.shy = 1.7;
          this.contactCooldowns[i] = h.approach >= 4.6 ? 0.14 : 0.1;
          this.lapContacts++;
          this.totalContacts++;
          this.onCarContact?.({
            worldPos: [h.x, hitY, h.z], normal: [h.nx, 0, h.nz], approachSpeed: h.approach,
            impulse: h.impulse, index: i, retired: a.retired, rival: a.profile, lightRub: h.approach < 4.6,
          });
        }
      }
      for (let j = i + 1; j < this.cars.length; ++j) {
        const b = this.cars[j];
        if (b.wreck === WRECK_REMOVED || b.wreckPosed || !carContact(a, b, h)) continue;
        strikeRival(a, sampleTrackAtS(this.track, this.geom, a.s, this._sampleBuf), h.jx, h.jz, h.dwA);
        strikeRival(b, sampleTrackAtS(this.track, this.geom, b.s, this._sampleBuf), -h.jx, -h.jz, h.dwB);
        const pair = 8 * i + j;
        if (this._pairReadyMs[pair] > this.raceElapsedMs || h.approach < 0.35) continue;
        this._pairReadyMs[pair] = this.raceElapsedMs + 140;
        this.rivalContacts++;
        const ds = signedDeltaS(a.s, b.s, this.geom.totalLen);
        if (h.approach > 4.6 && Math.abs(ds) > 3 && !this._alone) this.stewards.contact({ front: ds > 0 ? j : i, back: ds > 0 ? i : j, approach: h.approach });
        this._rivalHit(a, i, h.approach, h.nx, h.nz);
        this._rivalHit(b, j, h.approach, -h.nx, -h.nz);
      }
    }
  }

  /** A lap of the player is done: an adaptive field takes note of his pace, and the rivals make up their minds. */
  _afterPlayerLap(lap, lapMs, playerSim) {
    if (lap <= this.lastAdaptLap) return;
    this.lastAdaptLap = lap;
    // Only a clean lap says how fast somebody is
    const clean = this.lapOffTracks < 0.4 && this.lapContacts === 0 && this._lastPlayerPitLap !== lap && this._lastPlayerPitLap !== lap - 1 && !this._lapHadVsc;
    const flying = lapMs - (lap === this.gridLap ? standingLossMs(this.track, this.geom, this.wet) : 0);
    if (clean || !this.playerPaceMs) this.playerPaceMs = flying;
    if (clean && this.settings.skillMode === "adaptive") {
      this.pace = adaptPace(this.pace, flying, this._authorFlyingMs());
      for (const c of this.cars) if (c.plan) this._mixPace(c);
    }
    this.lastPlayerLapClean = clean;
    this.lapOffTracks = 0;
    this.lapContacts = 0;
    const late = this.totalLaps > 1 && lap >= this.totalLaps - 1;
    for (const c of this.cars) {
      const gap = this._timeGapSec(c.totalDist, this.playerTotalDist), style = c.profile.style;
      c.tactic = c.damage > 0.35 ? "conserve"
        : gap > 0 && gap < 1.3 ? (style === "defensive" || late ? "defend" : "push")
          : gap < 0 && gap > -1.4 ? (style === "late_braker" || style === "charger" ? "push" : "draft")
            : late ? "push" : "hold";
    }
    const said = this._lapRadio(lap, playerSim);
    this._lapHadVsc = this.vsc.active;
    if (said) this.onRadio?.(said, "engineer");
  }

  /** One line after a lap: a warning after contact, or how the race stands. The last lap has its own call. */
  _lapRadio(lap, playerSim) {
    const left = this.totalLaps - lap;
    if (left < 1 || (left === 1 && (this._spotterFinalLapSent || this._spotterFinalLapPending))) return "";
    const rows = this.getStandings(), i = rows.findIndex((r) => r.isPlayer);
    if (i < 0) return "";
    const ahead = i > 0 && !rows[i - 1].retired ? rows[i - 1] : null, behind = rows[i + 1] && !rows[i + 1].retired ? rows[i + 1] : null;
    const gap = ahead ? rows[i].gapSec - ahead.gapSec : Infinity, back = behind ? behind.gapSec - rows[i].gapSec : Infinity;
    const T = this._gapNote, same = ahead && T.ahead === ahead.id, sameBack = behind && T.behind === behind.id;
    const won = same ? T.gap - gap : 0, lost = sameBack ? T.back - back : 0;
    // Following the queue under caution isn't evidence of two laps stuck in traffic.
    const green = !this._lapHadVsc && !this.vsc.active && !this.sc.on;
    const stuck = same && gap < 1.6 && T.gap < 1.6 && green && T.green;
    T.green = green;
    T.ahead = ahead?.id ?? ""; T.gap = gap;
    T.behind = behind?.id ?? ""; T.back = back;
    // Behind the same car for two laps: tyres are the way past
    const his = stuck && this.totalLaps >= STOP_LAPS && left > 2 && this.raceElapsedMs > this._stuckToldMs + 150_000 ? this._carById.get(ahead.id) : null;
    const wear = his && this.tyreWearRate > 0 ? mostWornTyre(playerSim) : 0;
    // The standings still include cars committed to a stop. Check the road
    // and leave the channel to the spotter or the repair call when needed.
    if (wear > 0 && this.phase === "racing" && this._clearForPass(his) && his.totalDist - this.playerTotalDist >= 5 &&
        !this.isYellowAt(wrapS(this.playerTotalDist, this.geom.totalLen)) && !this.isYellowAt(his.s) &&
        Number.isFinite(his.tireWear) && his.tireWear >= 0 && his.tireWear <= 1 && !pitRepairs({}, playerSim).repairSec) {
      const text = !this.playerPitStops && this.pitLane && this._pitPath && !his.pitStops && wear > 0.35 ? [`You're stuck behind ${ahead.code}. Stop first and use the new tyres.`, `Two laps behind ${ahead.code}. An early stop could win the place.`]
        : wear <= 0.35 && his.tireWear > wear + 0.15 ? [`${ahead.code} has older tyres than you. Brake late and try it.`, `Your tyres are fresher than those of ${ahead.code}. Now is the time.`] : null;
      if (text) { this._stuckToldMs = this.raceElapsedMs; return text[this._line(LINE_STUCK, FOUR) & 1]; }
    }
    const v = this._line(LINE_LAP, FOUR);
    // What helps most comes first: the lap just driven against the car ahead, sector by sector on every other lap
    const slow = ahead && gap < 25 ? this._slowSector(ahead.id) : null;
    if (slow && (lap & 1) === 0) {
      const where = ["the first", "the second", "the last"][slow.sector], by = slow.sec.toFixed(1);
      return [`You lose ${by} to ${ahead.code} in ${where} sector.`, `${ahead.code} is ${by} quicker in ${where} sector. There is your time.`,
        `Look at ${where} sector: ${by} slower than ${ahead.code}.`, `${where[0].toUpperCase()}${where.slice(1)} sector costs you ${by} on ${ahead.code}.`][v];
    }
    if (same && gap < 25 && won > 0.25) {
      return [`You took ${won.toFixed(1)} off ${ahead.code} on that lap. ${gap.toFixed(1)} to go.`, `Good lap. ${ahead.code} is ${gap.toFixed(1)} ahead, that lap was ${won.toFixed(1)} quicker.`,
        `${won.toFixed(1)} gained on ${ahead.code}. The gap is ${gap.toFixed(1)}.`, `You're catching ${ahead.code}: ${gap.toFixed(1)} now, ${won.toFixed(1)} less than last time.`][v];
    }
    if (sameBack && back < 8 && lost > 0.25) {
      return [`${behind.code} is coming, ${back.toFixed(1)} behind and ${lost.toFixed(1)} a lap quicker.`, `${behind.code} took ${lost.toFixed(1)} off you on that lap and is ${back.toFixed(1)} behind.`,
        `Watch ${behind.code}, only ${back.toFixed(1)} behind now.`, `The car behind is closing: ${behind.code}, ${back.toFixed(1)}.`][v];
    }
    if (same && gap < 25 && won < -0.25) {
      return [`${ahead.code} pulled away by ${(-won).toFixed(1)}. The gap is ${gap.toFixed(1)}.`, `You lost ${(-won).toFixed(1)} to ${ahead.code} on that lap.`,
        `${ahead.code} is ${gap.toFixed(1)} ahead now, ${(-won).toFixed(1)} more than before.`, `That lap was ${(-won).toFixed(1)} slower than ${ahead.code}.`][v];
    }
    if (this.totalLaps > 20 && lap % 5) return ""; // nothing new: in a long race that is not worth a call every lap
    if (i === 0) {
      if (!(back < 60)) return "";
      return [`You lead by ${back.toFixed(1)}. ${left} ${left === 1 ? "lap" : "laps"} to go.`, `${back.toFixed(1)} to ${behind.code} behind you. Keep it tidy.`,
        `First place, ${back.toFixed(1)} clear.`, `Nobody near: ${behind.code} is ${back.toFixed(1)} behind.`][v];
    }
    if (!(gap < 60)) return "";
    return [`P${i + 1}, ${gap.toFixed(1)} behind ${ahead.code}.`, `${ahead.code} is ${gap.toFixed(1)} ahead of you. ${left} ${left === 1 ? "lap" : "laps"} to go.`,
      `Gap to ${ahead.code} is ${gap.toFixed(1)}.`, `You're P${i + 1}. The next car is ${ahead.code}, ${gap.toFixed(1)} up the road.`][v];
  }

  /** The sector in which the player lost most to a rival on the lap just finished, or null when it was close. */
  _slowSector(id) {
    const c = this._carById.get(id), mine = this._playerSectors;
    if (!c || !c.lastSectors || !(mine[2] > 0)) return null;
    let sector = -1, sec = 0.2;
    for (let i = 0; i < 3; i++) {
      const d = (mine[i] - c.lastSectors[i]) / 1000;
      if (c.lastSectors[i] > 0 && d > sec && d < 12) { sec = d; sector = i; }
    }
    return sector < 0 ? null : { sector, sec };
  }

  /** The player crossed a timing line: 0 and 1 on the lap, 2 at the end of it. */
  _playerSector(i, nowMs) {
    this._playerSectors[i] = nowMs - this._playerSectorFrom;
    this._playerSectorFrom = nowMs;
  }

  /** The TV camera needs this frame's bodies before the lens can point at one.
   * Lights, wheels and audio then use the resulting camera position. */
  poseField(dtSec) {
    // A picture falls between two steps. The player's car is drawn there too: without this a rival beside him
    // jumps to and fro by the way of one step, 20 cm at full speed.
    const step = this._stepSec;
    if (this._steppedSec > 0 || dtSec < step) this._pictureSec = clamp(this._pictureSec + dtSec - this._steppedSec, 0, step);
    this._steppedSec = 0;
    const between = this._pictureSec / step;
    this._backSec = (1 - between) * step;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.wreck === WRECK_REMOVED) {
        if (c.mesh) c.mesh.visible = false;
        continue;
      }
      // Between his last two steps, unless he has been put somewhere else
      const mx = c.pos[0] - c.was[0], my = c.pos[1] - c.was[1], mz = c.pos[2] - c.was[2];
      const back = mx * mx + my * my + mz * mz < 1 ? 1 - between : 0;
      c.shown[0] = c.pos[0] - mx * back; c.shown[1] = c.pos[1] - my * back; c.shown[2] = c.pos[2] - mz * back;
      c.shownSpin = c.spinRad - (back * step * c.v) / WHEEL_RADIUS;
      this._poseBody(c);
    }
  }

  syncVisuals(dtSec, playerPos, playerQuat, playerVel, timeSec, headlightIntensity = 0, camPos = null, camRight = null, camVel = null, camForward = null, posed = false, contact = null) {
    if (!this.active) return this._syncInactiveOut;

    // Cached zero-GC standings refresh also updates c.racePos & c.gapSec directly on every AI car
    this.getStandings();

    if (!posed) this.poseField(dtSec);
    // Listener pose & velocity (camera-relative when provided, else player-car-relative)
    const useCam3D = Boolean(camPos);
    const lx = camPos ? (camPos.x !== undefined ? camPos.x : camPos[0]) : playerPos[0];
    const ly = camPos ? (camPos.y !== undefined ? camPos.y : camPos[1]) : (playerPos[1] ?? 0);
    const lz = camPos ? (camPos.z !== undefined ? camPos.z : camPos[2]) : playerPos[2];
    const lvx = camVel ? (camVel.x !== undefined ? camVel.x : camVel[0]) : playerVel[0];
    const lvy = camVel ? (camVel.y !== undefined ? camVel.y : camVel[1]) : (playerVel[1] ?? 0);
    const lvz = camVel ? (camVel.z !== undefined ? camVel.z : camVel[2]) : playerVel[2];
    const hasCamFwd = Boolean(camForward);
    const fX = hasCamFwd ? (camForward.x !== undefined ? camForward.x : camForward[0]) : 0;
    const fY = hasCamFwd ? (camForward.y !== undefined ? camForward.y : camForward[1]) : 0;
    const fZ = hasCamFwd ? (camForward.z !== undefined ? camForward.z : camForward[2]) : 0;

    let rX, rY, rZ;
    if (camRight) {
      // Three.js camera local +X points to viewer's RIGHT -> positive StereoPanner pan!
      rX = camRight.x !== undefined ? camRight.x : camRight[0];
      rY = camRight.y !== undefined ? camRight.y : camRight[1];
      rZ = camRight.z !== undefined ? camRight.z : camRight[2];
    } else {
      // Player car local +X is driver LEFT -> listener RIGHT is -pR!
      const qx = playerQuat[0], qy = playerQuat[1], qz = playerQuat[2], qw = playerQuat[3];
      rX = -(1 - 2 * (qy * qy + qz * qz));
      rY = 0;
      rZ = -(2 * (qx * qz - qy * qw));
    }

    const nearest = this._nearestScratch;
    nearest.length = 0;
    const dots = this._minimapScratch;
    dots.length = 0;
    if (this.sc.on) {
      const at = this.safetyCarAt(), dot = this._scDot;
      dot.pos[0] = at.x; dot.pos[1] = at.y; dot.pos[2] = at.z;
      dots.push(dot);
    }
    let nearestCount = 0;

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.wreck === WRECK_REMOVED) { // taken away: nothing to see, to hear or to find on the map
        if (c.mesh) c.mesh.visible = false;
        contact?.(i, null);
        continue;
      }
      const dx = c.pos[0] - lx;
      const dy = useCam3D ? (c.pos[1] - ly) : 0;
      const dz = c.pos[2] - lz;
      const dist = useCam3D ? Math.hypot(dx, dy, dz) : Math.hypot(dx, dz);
      const behindCam = hasCamFwd && dist > 16 && ((dx * fX + dy * fY + dz * fZ) / dist) < -0.25;

      const road = contact?.(i, c.mesh);
      this._syncCarVisual(c, dtSec, timeSec, headlightIntensity, dist, behindCam, road);

      const dot = this._minimapPool[i];
      if (dot) {
        dot.pos = c.pos;
        dot.hexCss = c.hexCss;
        dot.code = c.profile.code;
        dots.push(dot);
      }

      const tagSprite = c.mesh?.userData?.tagSprite;
      if (tagSprite?.material) {
        tagSprite.material.opacity = c.wreck || this.playerCarLeft || dist < 4.5 ? 0.0 : dist < 9.0 ? ((dist - 4.5) / 4.5) * 0.85 : dist > 75 ? 0.0 : 0.85;
      }

      const silent = c.retired && c.rpm < 500; // its engine is off
      if (!silent && dist < this.rivalAudioRange && nearestCount < this._nearestPool.length) {
        const inv = dist > 0.2 ? 1 / dist : 0;
        const pan = clamp((dx * rX + dy * rY + dz * rZ) * inv, -0.95, 0.95);
        const relClosing = ((lvx - c.vel[0]) * dx + (lvy - c.vel[1]) * dy + (lvz - c.vel[2]) * dz) * inv;
        const doppler = clamp(343 / (343 - clamp(relClosing, -95, 95)), 0.72, 1.32);
        const slot = this._nearestPool[nearestCount++];
        slot.id = c.profile.id;
        slot.x = c.pos[0]; slot.y = c.pos[1] + 0.45; slot.z = c.pos[2];
        slot.dist = dist;
        slot.pan = pan;
        slot.doppler = doppler;
        slot.rpm = c.rpm;
        slot.throttle = c.throttle;
        slot.speed = c.v;
        slot.gear = c.gear;
        slot.brake = c.brake;
        slot.draft = c.draftLevel;
        slot.pop = c.overrunPop;
        slot.lockup = c.lockupTimer > 0 ? clamp(c.lockupTimer / 0.45, 0, 1) : 0;
        nearest.push(slot);
      }
    }

    if (nearest.length > 1) {
      nearest.sort((a, b) => a.dist - b.dist);
    }
    return this._syncOut;
  }

  /** Off the road a wreck leans with the ground it stands on, not with the track's camber. */
  _groundUp(c, sample) {
    if (!this.sampleGroundHeight || Math.abs(c.lat) < sample.width * 0.5 - 0.5) return;
    const x = c.pos[0], z = c.pos[2], d = 1.2;
    const hx = this.sampleGroundHeight(x + d, z) - this.sampleGroundHeight(x - d, z);
    const hz = this.sampleGroundHeight(x, z + d) - this.sampleGroundHeight(x, z - d);
    if (!Number.isFinite(hx) || !Number.isFinite(hz)) return;
    const nx = clamp(-hx / (2 * d), -0.6, 0.6), nz = clamp(-hz / (2 * d), -0.6, 0.6);
    const inv = 1 / Math.hypot(nx, 1, nz);
    sample.ux = nx * inv; sample.uy = inv; sample.uz = nz * inv;
    // Keep the tangent on that plane so the basis stays square
    const dot = sample.tx * sample.ux + sample.ty * sample.uy + sample.tz * sample.uz;
    sample.tx -= dot * sample.ux; sample.ty -= dot * sample.uy; sample.tz -= dot * sample.uz;
  }

  _poseBody(c) {
    const mesh = c.mesh;
    if (!mesh || c.wreckPosed || c.wreck === WRECK_REMOVED) return;
    const sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
    if (c.retired) this._groundUp(c, sample);
    if (c.pitPhase !== "track") {
      _vU.set(0, 1, 0);
      _vT.set(Math.sin(c.yaw), 0, Math.cos(c.yaw)).normalize();
      _vS.crossVectors(_vU, _vT).normalize();
      _mBasis.makeBasis(_vS, _vU, _vT);
      _qBase.setFromRotationMatrix(_mBasis);
      _eTilt.set(c.pitch, 0, 0, "YXZ");
    } else {
      _vU.set(sample.ux, sample.uy, sample.uz).normalize();
      _vT.set(sample.tx, sample.ty, sample.tz).normalize();
      _vS.crossVectors(_vU, _vT).normalize();
      _vT.crossVectors(_vS, _vU).normalize();
      _mBasis.makeBasis(_vS, _vU, _vT);
      _qBase.setFromRotationMatrix(_mBasis);
      const extraYaw = c.slipYaw + c.crab;
      // The unloaded corner has only the static spring compression
      // to give. Ease the visual lean toward that stop before lifting it.
      const travel = Math.abs(c.pitch) * HUB_F + Math.abs(c.roll) * HUB_X;
      const lean = c.retired ? 1 : .04627 / Math.hypot(.04627, travel);
      _eTilt.set(c.pitch * lean, extraYaw, c.roll * lean, "YXZ");
    }
    _qTilt.setFromEuler(_eTilt);
    mesh.quaternion.copy(_qBase).multiply(_qTilt);
    mesh.position.set(c.shown[0], c.shown[1] + 0.30, c.shown[2]);
    mesh.userData.pitCar = c;
    mesh.userData.rivalStation = sample.idx;
    c.shownCurvature = sample.kappa;
  }

  _syncCarVisual(c, dtSec, timeSec = 0, headlightIntensity = 0, dist = 0, behindCam = false, road = null) {
    const mesh = c.mesh;
    if (!mesh || c.wreckPosed || c.wreck === WRECK_REMOVED) return;

    const tNow = Number.isFinite(timeSec) ? timeSec : 0;
    const wetness = this.wet ? 1 : 0;
    const drsFlag = Boolean(c.drs);

    // Distance/Frustum Telemetry LOD: skip expensive cockpit IK, steering wheel & interior LEDs > 35 m away or behind camera!
    const nearFull = dist <= 35 && !behindCam;
    if (behindCam && dist > 18) {
      mesh.userData.tagSprite?.userData?.redraw?.(c.racePos, c.profile.code);
      return;
    }

    const lodFrame = (c._lodFrame = (c._lodFrame + 1) & 3);
    if (nearFull || dist <= 60 || (lodFrame & 1) === 0) {
      mesh.userData.setWheelPose?.(c.steerRad, c.shownSpin, c.brakeGlow, wetness, c.v, 1, null,
        c.pitPhase === "track" && !c.retired ? road : null);
    }
    mesh.userData.pitPose?.(mesh); // a crew at work on it holds its wheels

    const braking = c.lightSec > 0 || c.brake > 0.2;
    const visKey = (braking ? 1 : 0)
      | (drsFlag ? 2 : 0)
      | (c.overrunPop > 0.08 ? 4 : 0)
      | (wetness > 0.35 ? 8 : 0)
      | (headlightIntensity > 0.3 ? 16 : 0);
    const needFarExteriorSync = !nearFull && dist <= 115 && (
      visKey !== c._lodVisKey
      || (wetness > 0.35 && dist <= 95 && tNow >= c._lodNextTelT)
      || (c.overrunPop > 0.08 && tNow >= c._lodNextTelT)
    );
    if (nearFull || needFarExteriorSync) {
      c._lodVisKey = visKey;
      c._lodNextTelT = tNow + 0.125;
      const tel = this._telBuf;
      tel.rpm = c.rpm;
      tel.gear = c.gear;
      tel.speed = c.v;
      tel.speedKmh = c.v * 3.6;
      tel.throttle = c.throttle;
      tel.brake = braking ? Math.max(0.1, c.brake) : 0;
      tel.steerAngle = nearFull ? c.steerRad : 0;
      tel.rimAngle = nearFull ? c.steerRad * 2.4 : 0;
      tel.steer = nearFull ? clamp(c.steerRad / 0.52, -1, 1) : 0;
      tel.wetness = wetness;
      tel.wingPosition = c.wingOpen;
      tel.drs = drsFlag;
      tel.backfire = c.overrunPop;
      tel.latG = (nearFull && c.pitPhase === "track") ? clamp(-(c.v * c.v * c.shownCurvature) / 9.81, -3.2, 3.2) : 0;
      tel.lonG = nearFull ? clamp(c.ax / 9.81, -3.2, 3.2) : 0;
      tel.cameraMode = "chase";
      tel.timeSec = tNow + c.rainLightPhase;
      mesh.userData.updateTelemetry?.(tel);
      mesh.userData.setHeadlights?.(headlightIntensity);
    }
    mesh.userData.tagSprite?.userData?.redraw?.(c.racePos, c.profile.code);
  }

  /**
   * Zero-GC simulator-style proximity & race-event spotter poll.
   * Returns a pre-allocated `{ code, message, text, priority, timeSec }` event or `null`.
   */
  pollSpotterEvent(timeSec) {
    if (!this.active || this.phase !== "racing" || this.playerCarLeft) return null;
    const t = Number.isFinite(timeSec) ? timeSec : this.raceElapsedMs * 0.001;
    const spot = this.spotterState;
    const sinceAny = t - this._spotterLastAnyTime;

    let code = "";
    let msg = "";
    let priority = 0;

    // A side becomes occupied quickly. Clearing takes longer, so one missed
    // sample (or a gap between cars) cannot send the driver into traffic.
    const clearL = !spot.carLeft && this._spotterLeftClearHold >= 0.45;
    const clearR = !spot.carRight && this._spotterRightClearHold >= 0.45;
    if (spot.threeWide && this._spotterLeftHold >= 0.08 && this._spotterRightHold >= 0.08 &&
        !this._spotterAnnouncedThreeWide) {
      this._spotterAnnouncedThreeWide = this._spotterHadLeft = this._spotterHadRight = true;
      this._spotterReminded = false;
      code = "three_wide";
      msg = this._line(LINE_THREE_WIDE, THREE_WIDE_LINES);
      priority = 3;
    } else if (spot.carLeft && !spot.carRight && !this._spotterHadLeft && this._spotterLeftHold >= 0.11) {
      this._spotterHadLeft = true;
      this._spotterReminded = false;
      code = "car_left";
      msg = this._line(LINE_CAR_LEFT, CAR_LEFT_LINES);
      priority = 2;
    } else if (spot.carRight && !spot.carLeft && !this._spotterHadRight && this._spotterRightHold >= 0.11) {
      this._spotterHadRight = true;
      this._spotterReminded = false;
      code = "car_right";
      msg = this._line(LINE_CAR_RIGHT, CAR_RIGHT_LINES);
      priority = 2;
    } else if (this._spotterFinalLapPending && !this._spotterFinalLapSent && !spot.yellowAhead && sinceAny >= 1.05) {
      this._spotterFinalLapPending = false;
      this._spotterFinalLapSent = true;
      code = "final_lap";
      msg = this._line(LINE_FINAL_LAP, FINAL_LAP_LINES);
      priority = 3;
    } else if (
      spot.yellowAhead
      && this._spotterYellowHold >= 0.14
      && (t - this._spotterLastYellow) >= 7.0
      && sinceAny >= 0.8
    ) {
      this._spotterLastYellow = t;
      code = "yellow_ahead";
      msg = this._line(LINE_YELLOW, YELLOW_LINES);
      priority = 3;
    } else if (
      spot.blueFlagAhead
      && this._spotterBlueFlagHold >= 0.12
      && (t - this._spotterLastBlueFlag) >= 8.0
      && sinceAny >= 1.0
    ) {
      this._spotterLastBlueFlag = t;
      code = "blue_flag";
      msg = this._line(LINE_BLUE, BLUE_FLAG_LINES);
      priority = 2;
    } else if (spot.blueFlagFor && t - this._spotterLastBlueForPlayer >= 20 && sinceAny >= 0.8) {
      this._spotterLastBlueForPlayer = t;
      code = "blue_flag_player";
      msg = [`Blue flag. ${spot.blueFlagFor} is a lap ahead, make room.`, `Blue flags for you. Let ${spot.blueFlagFor} through.`,
        `${spot.blueFlagFor} is lapping you. Move over when it is safe.`, `Leader behind, it's ${spot.blueFlagFor}. Leave room.`][this._line(LINE_BLUE_PLAYER, FOUR)];
      priority = 2;
    } else if (this._spotterHadLeft && this._spotterHadRight && clearL && clearR && sinceAny >= 0.8) {
      this._spotterHadLeft = this._spotterHadRight = false;
      code = "clear_both";
      msg = "Both sides clear.";
      priority = 2;
    } else if (this._spotterHadLeft && clearL && (!this._spotterHadRight || spot.carRight) && sinceAny >= 0.8) {
      this._spotterHadLeft = false;
      code = "clear_left";
      msg = this._line(LINE_CLEAR_LEFT, CLEAR_LEFT_LINES);
      priority = 2;
    } else if (this._spotterHadRight && clearR && (!this._spotterHadLeft || spot.carLeft) && sinceAny >= 0.8) {
      this._spotterHadRight = false;
      code = "clear_right";
      msg = this._line(LINE_CLEAR_RIGHT, CLEAR_RIGHT_LINES);
      priority = 2;
    } else if (!this._spotterReminded && sinceAny >= SPOT_REMINDER_SEC &&
        (spot.carLeft && clearR && this._spotterLeftHold >= SPOT_REMINDER_SEC ||
         spot.carRight && clearL && this._spotterRightHold >= SPOT_REMINDER_SEC)) {
      this._spotterReminded = true;
      code = spot.carLeft ? "still_left" : "still_right";
      msg = spot.carLeft ? "Still left." : "Still right.";
      priority = 2;
    } else if (
      spot.slipstreamTow && !this.vsc.active && !spot.yellowAhead
      && !spot.carLeft
      && !spot.carRight
      && this._spotterDraftHold >= 0.45
      && (t - this._spotterLastDraft) >= 12.0
      && sinceAny >= 2.4
    ) {
      this._spotterLastDraft = t;
      code = "slipstream";
      msg = this._line(LINE_TOW, TOW_LINES);
      priority = 1;
    }

    if (!code) return null;
    this._spotterLastAnyTime = t;
    // Keep the radio free through the gap between a lost side reading
    // and the corresponding confirmed clear, even if a flag intervenes.
    spot.clearPending = this._spotterHadLeft || this._spotterHadRight;
    spot.activeCode = code;
    spot.lastMessage = msg;
    spot.lastEventTime = t;
    const ev = this._spotterEvent;
    ev.code = code;
    ev.message = msg;
    ev.text = msg;
    ev.priority = priority;
    ev.timeSec = t;
    return ev;
  }

  /**
   * Zero-GC pre-allocated array of active AI car VFX telemetry snapshots for effects.js
   * (spray plumes, hot brake discs, skid smoke, exhaust pops).
   */
  getRivalVfxSnapshot() {
    const out = this._vfxOut;
    if (!this.active) {
      out.length = 0;
      return out;
    }
    const n = Math.min(this.cars.length, this._vfxPool.length);
    out.length = n;
    for (let i = 0; i < n; i++) {
      const c = this.cars[i];
      const slot = this._vfxPool[i];
      slot.id = c.profile.id;
      slot.pos = c.shown;
      slot.vel = c.vel;
      slot.yaw = c.yaw;
      slot.v = c.v;
      slot.brake = c.brake;
      slot.throttle = c.throttle;
      slot.brakeGlow = c.brakeGlow;
      slot.rpm = c.rpm;
      slot.gear = c.gear;
      slot.spinTimer = c.spinTimer;
      slot.pitPhase = c.pitPhase;
      slot.wet = this.wet;
      slot.overrunPop = c.overrunPop;
      slot.damage = c.wreck === WRECK_REMOVED ? 0 : c.damage;
      slot.retired = c.retired;
      slot.steerRad = c.steerRad;
      slot.rainLightPhase = c.rainLightPhase;
      slot.lockupIntensity = c.lockupTimer > 0 ? clamp(c.lockupTimer / 0.45, 0, 1) : 0;
      slot.lockupSide = c.lockupSide;
      out[i] = slot;
    }
    return out;
  }

  /** What the pit rules make of somebody who has taken the flag (pit-rules.js). */
  _judge(row, used, stops) {
    const v = row.finished && !row.retired && this.phase !== "qualifying" ? verdict(this.rule, used, stops) : null;
    row.disqualified = Boolean(v?.disqualified);
    row.ruling = v?.reason ?? "";
    row.penaltySec += v?.seconds ?? 0;
    row.served = this.servedInPits && this.phase !== "qualifying" ? accountWords(row.isPlayer ? this.stewards.player : this.stewards.rivals[this._carById.get(row.id).idx]) : "";
  }

  /**
   * The order of a race that was stopped for good: as it stood, with the time penalties and what the pit rules cost
   * (30 s instead of a disqualification).
   */
  _stoppedRows() {
    const home = this._leaderHome; // whoever has the flag already is classified as in any race
    const rows = this.getStandings().map((r) => {
      const c = r.isPlayer ? null : this._carById.get(r.id);
      const v = r.retired || r.finished ? null : verdict(this.rule, c ? c.kinds : this.playerKinds, r.pitStops, true);
      return { ...r, finished: !r.retired, sectorStates: r.sectorStates.slice(), ruling: v?.reason ?? r.ruling, penaltySec: r.penaltySec + (v?.seconds ?? 0) };
    });
    if (home || rows.every((r) => !r.penaltySec)) return rows;
    const at = (r) => r.gapSec + r.penaltySec;
    rows.sort((a, b) => a.retired || b.retired ? a.retired - b.retired : at(a) - at(b));
    const first = at(rows[0]);
    rows.forEach((r, i) => { r.pos = i + 1; if (!r.retired) r.gapSec = at(r) - first; });
    return rows;
  }

  /** Compute live sorted race standings (P1..P_N) with gaps in seconds (cached & zero-GC!). */
  getStandings(playerName) {
    if (playerName !== undefined && playerName !== this._lastRawPlayerName) {
      this._lastRawPlayerName = playerName;
      const cleanName = playerName || "YOU";
      this._cachedPlayerName = cleanName;
      this._cachedPlayerCode = cleanName.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "YOU";
      // Update existing cached player row in-place if standings are already clean
      if (!this._standingsDirty) {
        const rows = this._standingsScratch;
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].isPlayer) {
            rows[i].name = this._cachedPlayerName;
            rows[i].code = this._cachedPlayerCode;
            break;
          }
        }
      }
    }

    if (this._redRows) return this._redRows;
    const expectedLen = this.cars.length + 1;
    const rows = this._standingsScratch;
    if (!this._standingsDirty && rows.length === expectedLen) {
      return rows;
    }

    rows.length = 0;
    const pTeam = this.playerTeam ?? resolveTeamLivery(DEFAULT_TEAM_ID);
    const pHex = pTeam.id === "nocturne" ? pTeam.accentHex : pTeam.primaryHex;
    const pRow = this._standingsPool[0];
    pRow.id = "player";
    pRow.isPlayer = true;
    pRow.name = this._cachedPlayerName;
    pRow.code = this._cachedPlayerCode;
    pRow.number = pTeam.number;
    pRow.hexCss = "#" + (pHex >>> 0).toString(16).padStart(6, "0");
    pRow.style = "human";
    pRow.tactic = "hold";
    pRow.lap = this.playerLap;
    pRow.totalDist = this.playerTotalDist;
    pRow.finished = this.playerFinishTimeMs !== null && !this.playerOut;
    pRow.lapsDone = this._playerLapsDone;
    pRow.hurt = 0;
    pRow.penaltySec = this.stewards.player.seconds;
    pRow.retired = this.playerOut;
    pRow.finishTimeMs = this.playerFinishTimeMs;
    pRow.sets = this.playerSets;
    this._judge(pRow, this.playerKinds, this.playerPitStops);
    pRow.damage = 0;
    pRow.pos = 1;
    pRow.gapSec = 0;
    pRow.gridSlot = this.playerGridSlot;
    pRow.inPit = false;
    pRow.outLap = this.playerOutLapTimer > 0 && this.playerPitStops > 0;
    pRow.pitStops = this.playerPitStops;
    pRow.compound = this.wet ? "W" : this.playerCompound;
    pRow.bestLapMs = this.playerBestLapMs;
    pRow.drs = this.phase === "racing" && this.playerDrsOpen;
    pRow.sectorStates[0] = this.playerSectorStates[0];
    pRow.sectorStates[1] = this.playerSectorStates[1];
    pRow.sectorStates[2] = this.playerSectorStates[2];
    rows.push(pRow);

    const nCars = Math.min(this.cars.length, this._standingsPool.length - 1);
    for (let i = 0; i < nCars; i++) {
      const c = this.cars[i];
      const row = this._standingsPool[i + 1];
      row.id = c.profile.id;
      row.isPlayer = false;
      row.name = c.profile.name;
      row.code = c.profile.code;
      row.number = c.profile.number;
      row.hexCss = c.hexCss;
      row.style = c.profile.style;
      row.tactic = c.tactic;
      row.lap = c.lap;
      row.totalDist = c.totalDist;
      row.finished = c.finished;
      row.lapsDone = c.lapsDone ?? 0;
      row.hurt = c.hurt ?? 0;
      row.penaltySec = this.phase === "qualifying" ? 0 : this.stewards.rivals[i].seconds;
      row.retired = c.retired;
      row.finishTimeMs = c.finishTimeMs;
      row.damage = c.damage;
      row.pos = 1;
      row.gapSec = 0;
      row.gridSlot = c.gridSlot;
      row.inPit = c.pitPhase !== "track";
      row.outLap = c.tireTempC < (this.wet ? 70 : 78) && c.pitStops > 0;
      row.pitStops = c.finishService?.pitStops ?? c.pitStops;
      row.compound = c.finishService?.compound ?? c.compound;
      row.bestLapMs = Number.isFinite(c.bestLapMs) ? c.bestLapMs : null;
      row.drs = c.drs;
      row.sectorStates[0] = c.sectorStates[0];
      row.sectorStates[1] = c.sectorStates[1];
      row.sectorStates[2] = c.sectorStates[2];
      row.sets = c.sets;
      this._judge(row, c.finishService?.kinds ?? c.kinds, row.pitStops);
      rows.push(row);
    }

    if (this.phase === "qualifying") {
      rows.sort((a, b) => {
        const aHas = Number.isFinite(a.bestLapMs) && a.bestLapMs > 0;
        const bHas = Number.isFinite(b.bestLapMs) && b.bestLapMs > 0;
        if (aHas && bHas) return a.bestLapMs - b.bestLapMs;
        if (aHas !== bHas) return aHas ? -1 : 1;
        const aSec = (a.sectorStates[0] > 0 ? 1 : 0) + (a.sectorStates[1] > 0 ? 1 : 0) + (a.sectorStates[2] > 0 ? 1 : 0);
        const bSec = (b.sectorStates[0] > 0 ? 1 : 0) + (b.sectorStates[1] > 0 ? 1 : 0) + (b.sectorStates[2] > 0 ? 1 : 0);
        if (aSec !== bSec) return bSec - aSec;
        return a.gridSlot - b.gridSlot;
      });
    } else {
      const L = this.geom.totalLen;
      rows.sort((a, b) => {
        if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1;
        if (a.retired !== b.retired) return a.retired ? 1 : -1;
        if (a.finished && b.finished) return b.lapsDone - a.lapsDone || (a.finishTimeMs - b.finishTimeMs) + 1000 * (a.penaltySec - b.penaltySec);
        return (b.finished ? b.lapsDone * L : b.totalDist) - (a.finished ? a.lapsDone * L : a.totalDist);
      });
    }

    const leader = rows[0];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      r.pos = i + 1;
      r.lapsDown = r.finished && leader.finished && !r.retired ? Math.max(0, leader.lapsDone - r.lapsDone) : 0;
      r.gapLabel = lapsDownLabel(r.lapsDown);
      if (i === 0 || r.retired || r.disqualified) {
        r.gapSec = 0;
      } else if (this.phase === "qualifying") {
        const lMs = leader.bestLapMs;
        r.gapSec = (Number.isFinite(r.bestLapMs) && r.bestLapMs > 0 && Number.isFinite(lMs) && lMs > 0)
          ? Math.max(0, (r.bestLapMs - lMs) / 1000)
          : 0;
      } else if (r.finished && leader.finished) {
        r.gapSec = Math.max(0, ((r.finishTimeMs ?? 0) - (leader.finishTimeMs ?? 0)) / 1000 + r.penaltySec - leader.penaltySec);
      } else if (leader.finished) { // the winner is home, whatever his car does now: time since then and the way left
        r.gapSec = Math.max(0, (this.raceElapsedMs - leader.finishTimeMs) / 1000 + this._timeGapSec(leader.lapsDone * this.geom.totalLen, r.totalDist));
      } else {
        r.gapSec = Math.max(0, this._timeGapSec(leader.totalDist, r.totalDist));
      }
      if (!r.isPlayer) {
        const car = this._carById.get(r.id);
        if (car) {
          car.racePos = r.pos;
          car.gapSec = r.gapSec;
        }
      }
    }
    this._standingsDirty = false;
    return rows;
  }
}
