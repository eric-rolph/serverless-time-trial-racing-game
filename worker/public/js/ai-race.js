// Multi-Car Tactical AI Race Engine + Cloudflare Workers AI Adaptive Strategist.
//
// Features:
//   - FIA staggered 2-wide standing grid alignment (exact match to track.js grid boxes)
//   - Full 400 Hz physics-coupled AI rival fleet (AR-01 powertrain, grip envelope,
//     wet scaling, aerodynamic slipstream tow, damage deceleration & spin recovery)
//   - iRacing-plus racecraft genome per driver: skill, aggression, optimism,
//     smoothness, consistency, defensiveBias, draftingAffinity, racecraft style
//   - Two-way rigid-body car-to-car collision solver coupling AI <-> Player
//     (via sim.wasm ABI 1.7 sim_apply_car_contact) and AI <-> AI:
//       * Light racing rubs (< 4.6 m/s closing): clean bump recoil, 0 structural damage
//       * Medium shunts (4.6–10.2 m/s): realistic denting, sparks, minor aero/handling loss
//       * Heavy collisions (>= 10.2 m/s): full BeamNG damage, spin-out & yellow-flag avoidance
//   - Adaptive Skill Convergence: smooth rubber-band-free local + Cloudflare Workers AI
//     (`/api/ai/grid`, `/api/ai/adapt`) telemetry loop that never exceeds $0.00 free tier.

import * as THREE from "../vendor/three.module.js";
import { circuitGuide, smoothedCurvature } from "./track.js";
import { speedPlan } from "./guide-lap.js";
import { buildCar } from "./car.js";
import { DEFAULT_TEAM_ID, getRivalTeamLiveries, resolveTeamLivery } from "./liveries.js";

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapS = (s, total) => ((s % total) + total) % total;
const signedDeltaS = (fromS, toS, total) => {
  let d = toS - fromS;
  if (d > total * 0.5) d -= total;
  if (d < -total * 0.5) d += total;
  return d;
};

// Matches vehicle.c AR-01 physical dimensions & mass
export const CAR_HALF_W = 0.95;
export const CAR_HALF_L = 2.20;
export const CAR_MASS = 1350;
const WHEEL_RADIUS = 0.33;
const GEAR_RATIOS = [9.8, 9.8, 7.9, 6.06, 4.77, 3.75, 2.95];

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

  // Primary FIA-style selection: up to 2 longest clean straights >= 180 m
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
const LINE_FINAL_LEAD = 11;
const LINE_FINAL_PODIUM = 12;
const LINE_CONTACT = 13;
const LINE_GOOD_LAP = 14;
const LINE_SCRUFFY_LAP = 15;
const LINE_LEADING = 16;
const LINE_CHASING = 17;
const LINE_COUNT = 18;

const TWO_VARIANTS = Object.freeze([0, 1]);
export const FINAL_LAP_LINES = Object.freeze([
  "Final lap. Bring it home.",
  "Last lap, mate. Keep it clean.",
  "This is the last lap. Eyes up, no mistakes.",
]);
export const THREE_WIDE_LINES = Object.freeze([
  "Three wide, three wide!",
  "Cars both sides — hold your line.",
  "Three wide, you're in the middle. Hold it.",
]);
export const YELLOW_LINES = Object.freeze([
  "Yellow ahead, car stopped on track.",
  "Yellow, yellow. Slow car ahead.",
  "Careful, yellow flag. Someone's in trouble ahead.",
]);
// Blue flags are shown to the LAPPED car: the backmarker ahead has to let the player through.
export const BLUE_FLAG_LINES = Object.freeze([
  "Backmarker ahead, he's got blues. He'll let you by.",
  "Lapped car ahead, blue flags out for him.",
  "Traffic ahead. He's been shown blues, he'll move over.",
]);
export const CLEAR_LEFT_LINES = Object.freeze(["Clear left.", "You're clear left.", "Clear on the left."]);
export const CLEAR_RIGHT_LINES = Object.freeze(["Clear right.", "You're clear right.", "Clear on the right."]);
export const CAR_LEFT_LINES = Object.freeze(["Car left.", "Car left, car left.", "Left side, he's alongside."]);
export const CAR_RIGHT_LINES = Object.freeze(["Car right.", "Car right, car right.", "Right side, he's alongside."]);
export const TOW_LINES = Object.freeze([
  "Nice tow. Stay in it.",
  "You're in the tow, pull out late.",
  "Good slipstream here, use it.",
]);
const GRID_POLE_LINES = Object.freeze([
  "Pole position. Good launch, and cover the inside into Turn 1.",
  "We're on pole. Nail the start and own Turn 1.",
]);
const FINAL_LAP_LEAD_LINES = Object.freeze([
  "Last lap. Hit your marks and bring it home.",
  "Final lap, you're leading. No heroics, just clean.",
]);
const FINAL_LAP_PODIUM_LINES = Object.freeze([
  "Last lap. Stay close and look for the tow.",
  "Final lap. Anything can happen, keep pushing.",
]);
const CONTACT_LINES = Object.freeze([
  "Bit of contact there. Keep it clean, we need that front wing.",
  "Careful wheel-to-wheel. Give them room on entry.",
  "Easy on the contact, mate. No need to risk the wing.",
]);
const GOOD_LAP_LINES = Object.freeze([
  "Good lap. That's the pace, keep it up.",
  "Strong lap, mate. Keep doing exactly that.",
  "Lovely, that's quick. More of the same.",
]);
const SCRUFFY_LAP_LINES = Object.freeze([
  "Bit scruffy that lap. Reset, and focus on clean exits.",
  "Lost a bit there. Smooth on the throttle out of the slow corners.",
  "No drama. Settle in and get the exits right.",
]);

export const DEFAULT_RACE_SETTINGS = Object.freeze({
  sessionMode: "trial",       // "trial" | "ai_race"
  raceFormat: "straight",     // "qualify_race" | "straight"
  placementMode: "random",    // "random" | "choose"
  chosenSlot: 4,              // 1-indexed P1..gridSize
  gridSize: 6,                // 4 | 6 | 8 total cars (player + 3..7 AI)
  laps: 3,                    // 3 | 5 | 10
  skillMode: "adaptive",      // "adaptive" | "rookie" | "club" | "pro" | "alien"
  aggressionPreset: "realistic", // "realistic" | "clean" | "balanced" | "aggressive"
});

const FALLBACK_RIVALS = [
  { id: "ai-1", teamId: "kronos", name: "Lukas Brenner", code: "BRE", number: 11, team: "Kronos Aeroworks", colorHex: 0xeef2f8, accentHex: 0x0e52c8, helmetHex: 0xf4f7fc, skill: 0.93, aggression: 0.28, caution: 0.94, awareness: 0.96, optimism: 0.76, smoothness: 0.91, consistency: 0.92, defensiveBias: 0.42, draftingAffinity: 0.74, wetSkill: 0.95, style: "clean", bio: "Clinical apex precision and clean wheel-to-wheel discipline." },
  { id: "ai-2", teamId: "solara", name: "Mateo Alvarez", code: "ALV", number: 4, team: "Solara Papaya GP", colorHex: 0xf26a10, accentHex: 0x1ce4f2, helmetHex: 0xffd230, skill: 0.91, aggression: 0.56, caution: 0.78, awareness: 0.90, optimism: 0.85, smoothness: 0.72, consistency: 0.85, defensiveBias: 0.54, draftingAffinity: 0.86, wetSkill: 0.89, style: "late_braker", bio: "Calculated threshold braker setting up clean passes before turn-in." },
  { id: "ai-3", teamId: "thornhill", name: "Callum Fraser", code: "FRA", number: 18, team: "Thornhill British Works", colorHex: 0x09583e, accentHex: 0xc9f227, helmetHex: 0x14b878, skill: 0.89, aggression: 0.46, caution: 0.86, awareness: 0.93, optimism: 0.72, smoothness: 0.84, consistency: 0.89, defensiveBias: 0.82, draftingAffinity: 0.68, wetSkill: 0.90, style: "defensive", bio: "Disciplined single-move defender; always leaves racing room." },
  { id: "ai-4", teamId: "kurokawa", name: "Kenji Sato", code: "SAT", number: 63, team: "Kurokawa Racing", colorHex: 0xf4f5f8, accentHex: 0xdc1c26, helmetHex: 0xf4f5f8, skill: 0.87, aggression: 0.42, caution: 0.88, awareness: 0.94, optimism: 0.78, smoothness: 0.86, consistency: 0.90, defensiveBias: 0.50, draftingAffinity: 0.92, wetSkill: 0.89, style: "opportunistic", bio: "Patient slipstream tactician passing cleanly down long straights." },
  { id: "ai-5", teamId: "nocturne", name: "Soren Lindqvist", code: "LIN", number: 77, team: "Nocturne Gold Special", colorHex: 0x0d1016, accentHex: 0xe4ba52, helmetHex: 0x161a24, skill: 0.85, aggression: 0.65, caution: 0.72, awareness: 0.86, optimism: 0.88, smoothness: 0.64, consistency: 0.82, defensiveBias: 0.64, draftingAffinity: 0.82, wetSkill: 0.83, style: "charger", bio: "Committed exit-switchback hunter who respects braking zones." },
  { id: "ai-6", teamId: "marlin", name: "Claire Moreau", code: "MOR", number: 14, team: "Marlin Heritage", colorHex: 0x4eb8e8, accentHex: 0xf46e18, helmetHex: 0x4eb8e8, skill: 0.83, aggression: 0.25, caution: 0.95, awareness: 0.97, optimism: 0.72, smoothness: 0.93, consistency: 0.94, defensiveBias: 0.38, draftingAffinity: 0.78, wetSkill: 0.88, style: "clean", bio: "Silky trail-braker with A-license safety rating and wet mastery." },
  { id: "ai-7", teamId: "hyperion", name: "Marco Bellini", code: "BEL", number: 31, team: "Hyperion Brawnworks", colorHex: 0xcfd6e0, accentHex: 0xc8ff1a, helmetHex: 0xc8ff1a, skill: 0.81, aggression: 0.52, caution: 0.82, awareness: 0.91, optimism: 0.82, smoothness: 0.78, consistency: 0.86, defensiveBias: 0.58, draftingAffinity: 0.88, wetSkill: 0.82, style: "opportunistic", bio: "Reads traffic ahead and executes crisp over-under exits." },
];

/** Compute exact world pose & track coordinates for FIA staggered starting grid slot 0..7 (matches track.js). */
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
  const baseDrySpeeds = speedPlan(track, 10.6, 11.4);
  const baseWetSpeeds = speedPlan(track, 7.6, 8.2);
  // Precompute micro-sector cumulative reference time tables along the track (seconds)
  const cumDryTime = new Float64Array(S);
  const cumWetTime = new Float64Array(S);
  let refDrySec = 0;
  let refWetSec = 0;
  for (let i = 0; i < S; i++) {
    cumDryTime[i] = refDrySec;
    cumWetTime[i] = refWetSec;
    refDrySec += segLen[i] / Math.max(10, baseDrySpeeds[i]);
    refWetSec += segLen[i] / Math.max(8, baseWetSpeeds[i]);
  }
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
    baseDrySpeeds,
    baseWetSpeeds,
    cumTime: cumDryTime,
    cumDryTime,
    cumWetTime,
    refDrySec,
    refWetSec,
    refDryMs: Math.round(refDrySec * 1000),
    refWetMs: Math.round(refWetSec * 1000),
    drsZones: [],
  };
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
  let bestI = ((hintIdx % S) + S) % S;
  let bestD2 = Infinity;
  // Local ±24 window first; fall back to full scan if far
  for (let k = -24; k <= 24; k++) {
    const i = (bestI + k + S) % S;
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

/** Deterministic local fallback matching worker/src/ai-race.ts schema when offline. */
export function buildLocalFallbackGrid(req) {
  const rivalCount = Math.round(clamp((req.gridSize ?? 6) - 1, 3, 7));
  const mode = req.skillMode ?? "adaptive";
  const base = mode === "rookie" ? 0.76
    : mode === "club" ? 0.86
      : mode === "pro" ? 0.96
        : mode === "alien" ? 1.04
          : clamp(req.playerProfile?.recentSkill ?? 0.89, 0.72, 1.06);
  const preset = req.aggressionPreset ?? "realistic";
  const scaleAgg = (raw) =>
    preset === "clean" ? clamp(raw * 0.62, 0.14, 0.42)
      : preset === "balanced" ? clamp(0.24 + raw * 0.48, 0.25, 0.65)
        : preset === "aggressive" ? clamp(0.55 + raw * 0.36, 0.55, 0.82)
          : clamp(raw, 0.18, 0.68);
  const adaptiveBoost = mode === "adaptive" ? 0.04 : 0.0;
  const scaleCaution = (raw) =>
    preset === "clean" ? clamp(raw + 0.08, 0.82, 0.96)
      : preset === "aggressive" ? clamp(raw - 0.14, 0.55, 0.84)
        : preset === "balanced" ? clamp(raw + adaptiveBoost + 0.01, 0.74, 0.95)
          : clamp(raw + adaptiveBoost, 0.76, 0.96);
  const rivals = [];
  for (let i = 0; i < rivalCount; i++) {
    const p = FALLBACK_RIVALS[i % FALLBACK_RIVALS.length];
    const frac = rivalCount > 1 ? i / (rivalCount - 1) : 0.5;
    const skill = clamp(base + (0.5 - frac) * 0.08, 0.62, 1.08);
    const awareness = clamp(p.awareness + (skill - 0.85) * 0.18, 0.72, 0.98);
    rivals.push({
      ...p,
      skill: +skill.toFixed(3),
      aggression: +scaleAgg(p.aggression).toFixed(3),
      caution: +scaleCaution(p.caution).toFixed(3),
      awareness: +awareness.toFixed(3),
      defensiveBias: +scaleAgg(p.defensiveBias).toFixed(3),
    });
  }
  rivals.sort((a, b) => b.skill - a.skill);
  return {
    source: "local-offline-fallback",
    model: "apex-local-strategist",
    trackBrief: "Clean air off the line is critical. Use the slipstream down the main straight and protect the inside into Turn 1.",
    raceEngineerIntro: mode === "adaptive"
      ? "Radio check. Grid is set — watch the lights, clean launch into Turn 1."
      : `Radio check. ${mode.toUpperCase()} field on the grid — eyes on the lights, clean getaway.`,
    rivals,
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

/** Fetch post-lap adaptive telemetry adjustment & Race Engineer radio from Cloudflare Workers AI (/api/ai/adapt). */
export async function fetchAIAdapt(req, timeoutMs = 2200) {
  if (typeof fetch !== "function") return null;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch("/api/ai/adapt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
      signal: ctrl?.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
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
 * FIA grid staging, slipstream tow, adaptive pace, live classification & 3D fleet.
 */
// Retirement: a hit this hard (m/s closing), or this much accumulated damage, ends a rival's race.
const RETIRE_APPROACH = 14.0;
const RETIRE_DAMAGE = 0.85;
const MAX_RETIRED = 2;
const RESCUE_VSC_MAX_SEC = 25; // one retirement must not slow the field for half the race
const WRECK_NONE = 0, WRECK_COASTING = 1, WRECK_STOPPED = 2, WRECK_REMOVED = 3;
const MAX_OBSTACLES = 8;

export class AIRaceManager {
  constructor(track, { scene = null, heroAssets = null, sampleGroundHeight = null, pitLane = null, onCarContact = null, onRadio = null, onIncident = null, onLapProgress = null } = {}) {
    this.track = track;
    this.geom = buildTrackKinematics(track);
    this.drsZones = this.geom.drsZones;
    this.scene = scene;
    this.heroAssets = heroAssets;
    this.sampleGroundHeight = sampleGroundHeight;
    this.pitLane = pitLane || null;
    this.onCarContact = onCarContact;
    this.onRadio = onRadio;
    this.onLapProgress = onLapProgress;

    this.active = false;
    this.phase = "idle"; // "idle" | "qualifying" | "grid_lights" | "racing" | "finished"
    this.wet = false;
    this.settings = { ...DEFAULT_RACE_SETTINGS };
    this.gridMeta = null;
    this.totalLaps = 3;
    this.playerGridSlot = 0; // 0-indexed (0 = P1 Pole)
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = 0;
    this.playerLapStartMs = 0;
    this.playerBestLapMs = null;
    this.playerFinishTimeMs = null;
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
    this.contactCooldowns = new Float32Array(8);
    this.adaptiveSkillOffset = 0;
    this.adaptiveBaseSkill = 0.89;
    this.lastAdaptLap = 0;
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.playerDraftBest = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
    this.playerDrsOpen = false;
    this.playerGapAheadSec = Infinity;
    this.playerCompound = "S";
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
    // Rescue scene state fed in from rescue.js by app.js: 0 none, 1 local yellow, 2 vehicles on or near the road
    this._rescueLevel = 0;
    this._rescueS = 0;
    this._rescueVsc = false;
    this._rescueVscSec = 0;
    this._obstacles = Array.from({ length: MAX_OBSTACLES }, () => ({ s: 0, lat: 0, v: 0, halfW: 1, prevS: NaN, hint: 0 }));
    this._obstacleCount = 0;
    this._obsProj = { idx: 0, s: 0, lat: 0 };
    this._wreckSample = { idx: 0, cx: 0, cy: 0, cz: 0, ux: 0, uy: 1, uz: 0, tx: 0, ty: 0, tz: 1, sx: 1, sy: 0, sz: 0, width: 12, kappa: 0, lineOff: 0 };
    this._worldColliders = null;
    this.retiredCount = 0;
    this.onIncident = onIncident; // ({ type: "ai_retired" | "ai_stopped", index, pos, severity, normal }) => void
    this._incidentEvent = { type: "", index: -1, pos: [0, 0, 0], normal: [0, 0, 0], severity: 0, code: "" };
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
    this._pitCarsPerLap = new Int32Array(25);
    const cps = track.checkpoints ?? [];
    const cp0Idx = cps.length >= 1 ? (cps[0] % this.geom.S) : Math.floor(this.geom.S / 3);
    const cp1Idx = cps.length >= 2 ? (cps[1] % this.geom.S) : Math.floor((2 * this.geom.S) / 3);
    this._sectorS0 = this.geom.cumS[cp0Idx];
    this._sectorS1 = this.geom.cumS[cp1Idx];
    this.playerPrevSpeed = 0;
    this.playerAx = 0;
    this.playerVLat = 0;
    this.playerPosInit = false;
    this.playerPaceEma = 0.89;

    /** @type {Array<any>} */
    this.cars = [];
    this.playerTeam = resolveTeamLivery(DEFAULT_TEAM_ID);
    this._meshPool = new Map(); // teamId -> prebuilt THREE.Group
    this._carById = new Map();  // rival id -> carState (rebuilt only on setupRace)
    this._sampleBuf = { idx: 0, cx: 0, cy: 0, cz: 0, ux: 0, uy: 1, uz: 0, tx: 0, ty: 0, tz: 1, sx: 1, sy: 0, sz: 0, width: 12, kappa: 0, lineOff: 0 };
    this._projBuf = { idx: 0, s: 0, lat: 0 };
    this._obsScratch = {
      speedCap: Infinity,
      slipstream: 0,
      dirtyAir: 0,
      sideBlockedL: false,
      sideBlockedR: false,
      squeezeLat: 0,
      hasSqueeze: false,
      overtakeLat: 0,
      hasOvertake: false,
      overtakePriority: Infinity,
      localYellow: false,
      closeCall: false,
      defendTrigger: false,
      defendInsideSign: 0,
      huntedClose: false,
      blueFlagTrigger: false,
      blueFlagYieldSign: 0,
      blueFlagPlayer: false,
      feintTargetLat: 0,
      feintSwitchLat: 0,
      hasFeintTarget: false,
      minGapAheadSec: Infinity,
      lateBrakeLunge: false,
    };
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
      drsOpen: 0,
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
    }));
    this._minimapScratch = [];
    this._minimapPool = Array.from({ length: 8 }, () => ({ pos: null, hexCss: "#ffffff", code: "" }));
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
      threeWide: false,
      yellowAhead: false,
      blueFlagAhead: false,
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
    s.threeWide = false;
    s.yellowAhead = false;
    s.blueFlagAhead = false;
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
    this._spotterLastThreeWide = -999;
    this._spotterLastLeft = -999;
    this._spotterLastRight = -999;
    this._spotterLastYellow = -999;
    this._spotterLastBlueFlag = -999;
    this._spotterLastDraft = -999;
  }

  /** Pre-allocate distinct fictional team AI car meshes so mid-drive WebGL compiles stay strictly 0! */
  ensureFleetPool(profiles = FALLBACK_RIVALS, count = profiles.length) {
    if (!this.scene) return;
    for (let i = 0; i < count; i++) {
      const p = profiles[i];
      const team = resolveTeamLivery(p.teamId ?? p);
      const key = team.id;
      if (this._meshPool.has(key)) continue;
      const mesh = buildCar(team, 1, true, false, this.heroAssets, { rival: true });
      mesh.visible = false;
      mesh.userData.isAICar = true;
      const badgeHex = team.id === "nocturne" ? team.accentHex : team.primaryHex;
      const tag = createRivalTagSprite(p.code ?? team.code, badgeHex);
      if (tag) {
        mesh.add(tag);
        mesh.userData.tagSprite = tag;
      }
      this.scene.add(mesh);
      this._meshPool.set(key, mesh);
    }
  }

  /** Hide all AI cars cleanly when returning to Time Trial or Menu. */
  deactivate() {
    this.active = false;
    this.phase = "idle";
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.playerDraftBest = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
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
  setupRace(gridResponse, settings = {}, { wet = false, qualifyingLapMs = null, playerTeamId = DEFAULT_TEAM_ID } = {}) {
    this.settings = { ...DEFAULT_RACE_SETTINGS, ...settings };
    this.wet = !!wet;
    this.totalLaps = Math.max(1, Math.min(20, Number(this.settings.laps) || 3));
    this.playerTeam = resolveTeamLivery(playerTeamId);
    this.gridMeta = gridResponse ?? buildLocalFallbackGrid(this.settings);
    const rawRivals = this.gridMeta.rivals ?? [];
    // Guarantee every AI rival wears a unique fictional team livery distinct from the player's chosen team!
    const distinctRivalTeams = getRivalTeamLiveries(this.playerTeam.id);
    const rivals = rawRivals.map((r, idx) => {
      const t = distinctRivalTeams[idx % distinctRivalTeams.length];
      const aggVal = clamp(Number.isFinite(r.aggression) ? r.aggression : 0.45, 0.14, 0.96);
      const smVal = clamp(Number.isFinite(r.smoothness) ? r.smoothness : 0.80, 0.25, 0.96);
      const cautionVal = Number.isFinite(r.caution)
        ? clamp(r.caution, 0.55, 0.96)
        : clamp(0.94 - aggVal * 0.34, 0.55, 0.95);
      const awarenessVal = Number.isFinite(r.awareness)
        ? clamp(r.awareness, 0.72, 0.98)
        : clamp(0.76 + smVal * 0.20, 0.72, 0.98);
      return {
        ...r,
        aggression: aggVal,
        smoothness: smVal,
        caution: cautionVal,
        awareness: awarenessVal,
        teamId: t.id,
        team: t.name,
        colorHex: t.primaryHex,
        accentHex: t.accentHex,
        helmetHex: t.helmetHex,
        number: t.number,
      };
    });
    const totalCars = rivals.length + 1;

    // Determine player starting grid slot (0-indexed: 0 = P1 Pole)
    if (qualifyingLapMs && qualifyingLapMs > 15_000) {
      // Seed grid slot strictly from real qualifying lap vs rival expected qualifying pace!
      const refMs = this.wet ? this.geom.refWetMs : this.geom.refDryMs;
      const playerPaceSkill = clamp(refMs / qualifyingLapMs, 0.62, 1.12);
      if (this.settings.skillMode === "adaptive") {
        // Calibrate rival grid cleanly around player's real qualifying lap!
        const avgRival = rivals.reduce((a, r) => a + r.skill, 0) / Math.max(1, rivals.length);
        const shift = clamp(playerPaceSkill - avgRival, -0.18, 0.18);
        for (const r of rivals) {
          r.skill = +clamp(r.skill + shift, 0.62, 1.09).toFixed(3);
        }
      }
      let slot = 0;
      for (const r of rivals) {
        const effSkill = this.wet ? r.wetSkill : r.skill;
        if (effSkill > playerPaceSkill) slot++;
      }
      this.playerGridSlot = clamp(slot, 0, totalCars - 1);
    } else if (this.settings.placementMode === "choose") {
      this.playerGridSlot = clamp((Number(this.settings.chosenSlot) || 1) - 1, 0, totalCars - 1);
    } else {
      // Random grid placement (P1..P_N)
      this.playerGridSlot = Math.floor(Math.random() * totalCars);
    }

    this.ensureFleetPool(rivals);
    for (const mesh of this._meshPool.values()) mesh.visible = false;

    this.cars = [];
    this._carById.clear();
    this.adaptiveBaseSkill = rivals.reduce((a, r) => a + r.skill, 0) / Math.max(1, rivals.length);
    this.adaptiveSkillOffset = 0;
    this.playerPaceEma = this.adaptiveBaseSkill;
    this.lastAdaptLap = 0;

    // Assign remaining staggered grid slots to rivals ordered by skill
    const DRY_COMPOUNDS = ["S", "M", "S", "M", "H", "S", "M"];
    this.sessionSectorBestsMs.fill(Infinity);
    this.playerSectorStates.fill(0);
    this._pitCarsPerLap.fill(0);
    this.playerCompound = this.wet ? "W" : "S";
    this.playerPitStops = 0;
    this.playerOutLapTimer = 0;
    const sortedRivals = [...rivals].sort((a, b) => b.skill - a.skill);
    let rCursor = 0;
    for (let slot = 0; slot < totalCars; slot++) {
      if (slot === this.playerGridSlot) continue;
      const prof = sortedRivals[rCursor++];
      if (!prof) continue;
      const pose = computeGridSlot(this.track, slot, this.geom);
      const mesh = this._meshPool.get(prof.teamId) ?? null;
      if (mesh) mesh.visible = true;

      // Per-driver speed plan tuned by Optimism (braking depth) + Skill + Wet Skill
      const effSkill = this.wet ? (prof.wetSkill ?? prof.skill) : prof.skill;
      const latG = (this.wet ? 7.3 : 10.2) * (0.78 + 0.28 * effSkill) * (0.94 + 0.09 * prof.optimism);
      const brkG = (this.wet ? 7.8 : 11.0) * (0.80 + 0.25 * effSkill) * (0.90 + 0.16 * prof.optimism);
      const plan = speedPlan(this.track, latG, brkG);

      // Initial negative progress offset behind start/finish line so start-line crossing opens Lap 1 cleanly
      const distBehindStart = signedDeltaS(pose.s, 0, this.geom.totalLen); // positive meters behind line
      const towerHex = prof.teamId === "nocturne" ? prof.accentHex : prof.colorHex;
      const compound = this.wet ? "W" : DRY_COMPOUNDS[this.cars.length % DRY_COMPOUNDS.length];
      const plannedPitLap = (!this.wet && this.totalLaps >= 5 && compound === "S")
        ? clamp(Math.round(this.totalLaps * (0.45 + ((slot * 37) % 18) * 0.01)), 2, this.totalLaps - 1)
        : 0;
      const launchBite = clamp(
        0.91 + (((slot * 47 + Math.round(prof.optimism * 100)) % 19) / 18) * 0.14 + Math.random() * 0.04,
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
        steerRad: 0,
        spinRad: 0,
        pitch: 0,
        roll: 0,
        gear: 1,
        prevGear: 1,
        rpm: 3800,
        throttle: 0,
        prevThrottle: 0,
        brake: 1,
        brakeGlow: 0,
        overrunPop: 0,
        draftLevel: 0,
        dirtyAirLevel: 0,
        drs: false,
        damage: 0,
        baseCaution: prof.caution,
        awareness: prof.awareness,
        incidentCaution: 0,
        spinTimer: 0,
        spinVelYaw: 0,
        launchBite,
        launchDelay: 0.12 + (1 - prof.optimism) * 0.16 + ((slot * 37) % 11) * 0.011 + Math.random() * 0.06,
        launchElapsed: 0,
        tactic: "hold",
        skillBonus: 0,
        aggressionBonus: 0,
        defensiveBonus: 0,
        defendTimer: 0,
        defendLat: 0,
        defendUsedOnStraight: false,
        feintTimer: 0,
        feintSide: 0,
        feintCooldown: 0,
        blueFlagTimer: 0,
        blueFlagYieldSide: 1,
        pressure: 0,
        mistakeCooldown: 12 + ((slot * 7) % 9),
        lockupTimer: 0,
        lockupSide: 0,
        lateBrakeTimer: 0,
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
        sectorStates: new Uint8Array(3),
        compound,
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
        plan,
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
        pitPhase: "track", // "track" | "entering" | "pitting" | "exiting"
        pitTimer: 0,
        pitProg: 0,
        pitEntryStartPos: [pose.pos[0], pose.groundY, pose.pos[2]],
        pitEntryBlendLen: 12,
        pitEntryDist: 0,
        pitCrossedSF: false,
        pitPrevAlong: -999,
        _lodVisKey: -1,
        _lodNextTelT: 0,
        _lodFrame: slot & 1,
        ...(() => {
          const rivalBoxes = (this.pitLane?.boxes || []).filter((b) => !b.isPlayer);
          const box = rivalBoxes.length ? rivalBoxes[this.cars.length % rivalBoxes.length] : null;
          return { pitBox: box, pitBoxAlong: box ? box.along : 0 };
        })(),
      };
      this.cars.push(carState);
      this._carById.set(prof.id, carState);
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
    this.playerOut = false;
    this._playerIdle = 0;
    this.raceElapsedMs = 0;
    this.gridClockSec = 0;
    this.lapOffTracks = 0;
    this.lapContacts = 0;
    this.totalContacts = 0;
    this.contactCooldowns.fill(0);
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.playerDraftBest = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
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

  /** Authentic F1 Race Engineer standing-grid radio briefing for the player's starting slot. */
  getGridRadioCallout(gridPos = this.playerGridSlot + 1) {
    const p = Math.max(1, Math.round(gridPos || 1));
    if (p === 1) return this._line(LINE_GRID_POLE, GRID_POLE_LINES);
    const v = this._line(LINE_GRID, TWO_VARIANTS);
    if (p <= 3) {
      return v === 0
        ? `P${p} on the grid. Eyes on the lights, and get a good launch.`
        : `Starting P${p}. Clean getaway, and stay out of trouble into Turn 1.`;
    }
    return v === 0
      ? `P${p} on the grid. Keep it clean into Turn 1, it's a long race.`
      : `Starting P${p}. Survive the start, then we go hunting.`;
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

  /** Check longitudinal clearance ahead in target passing lane across ALL other cars (multi-car pack awareness). */
  _isPassLaneClear(c, targetLat, checkAheadM, pProj, playerV) {
    const totalLen = this.geom.totalLen;
    // Check player car
    const dsP = signedDeltaS(c.s, pProj.s, totalLen);
    if (dsP > -3.2 && dsP < checkAheadM && Math.abs(pProj.lat - targetLat) < 2.25 && playerV < c.v + 3.0) {
      return false;
    }
    // Check all other on-track AI cars
    for (let j = 0; j < this.cars.length; j++) {
      const o = this.cars[j];
      if (o === c || o.pitPhase !== "track") continue;
      const dsO = signedDeltaS(c.s, o.s, totalLen);
      if (dsO > -3.2 && dsO < checkAheadM && Math.abs(o.lat - targetLat) < 2.25 && o.v < c.v + 3.0) {
        return false;
      }
    }
    return true;
  }

  /** Release standing start brakes on FIA Lights Out! */
  goGreen() {
    if (!this.active) return;
    this.phase = "racing";
    this.raceElapsedMs = 0;
    this.playerLapStartMs = 0;
    this.playerDraftPan = 0;
    this.playerDirtyAirBest = 0;
    this.playerDrsEligible = false;
    this.playerDrsZoneId = 0;
    this.playerDrsOpen = false;
    this.playerGapAheadSec = Infinity;
    this.playerOutLapTimer = 0;
    this._lastPlayerPitLap = 0;
    this._lastPlayerPitMs = -Infinity;
    this._resetVsc();
    this.sessionSectorBestsMs.fill(Infinity);
    this.playerSectorStates.fill(0);
    this._pitCarsPerLap.fill(0);
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.lapStartMs = 0;
      c.lastLapMs = null;
      c.bestLapMs = Infinity;
      c.sectorCheckIdx = 0;
      c.sectorStartMs = 0;
      c.sectorBestsMs.fill(Infinity);
      c.sectorStates.fill(0);
      c.feintTimer = 0;
      c.feintSide = 0;
      c.feintCooldown = 0;
      c.blueFlagTimer = 0;
      c.pressure = 0;
      c.lockupTimer = 0;
      c.lockupSide = 0;
      c.lateBrakeTimer = 0;
      c.drs = false;
      c.dirtyAirLevel = 0;
      c.reactiveCoverLap = 0;
      c._lastCloseToPlayerMs = -Infinity;
    }
    this._standingsDirty = true;
    this._resetSpotter();
  }

  _resetVsc() {
    this.vsc.active = false;
    this.vsc.remainingSec = 0;
    this.vsc.targetSpeedMps = 0;
    this.vsc.ending = false;
    this._vscCooldownSec = 0;
    this._vscEndingAnnounced = false;
    this._incidentTimes.fill(-999);
    this._incidentCars.fill(-99);
    this._incidentHead = 0;
    this._incidentCount = 0;
    this._rescueLevel = 0;
    this._rescueVsc = false;
    this._rescueVscSec = 0;
    this._obstacleCount = 0;
    for (const o of this._obstacles) o.prevS = NaN;
    this.retiredCount = 0;
  }

  /** World colliders are only read once per retirement, to find a verge spot that is not inside a barrier. */
  setWorldColliders(list) {
    this._worldColliders = Array.isArray(list) ? list : null;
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
    if (level === 2 && !this.vsc.active) {
      if (this.triggerVsc(25)) this._rescueVsc = true;
    } else if (level < 2 && was === 2 && this._rescueVsc && this.vsc.active) {
      // Vehicles are clear of the road: run the normal "ending" countdown from here.
      this.vsc.remainingSec = Math.min(this.vsc.remainingSec, 3.5);
      this._rescueVsc = false;
    }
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

  /** Ends a rival's race: it coasts to the verge and stays there as a wreck for the rescue crews. */
  _retire(c, index, severity, nx = 0, nz = 0, lateralKick = 0) {
    if (!this._canRetire(c)) return false;
    c.retired = true;
    c.wreck = WRECK_COASTING;
    c.wreckClock = 0;
    c.wreckLook = 0;
    c.wreckTight = false;
    c.wreckPosed = false;
    c.damage = Math.max(c.damage, RETIRE_DAMAGE);
    c.spinTimer = 0;
    c.drs = false;
    c.defendTimer = c.feintTimer = c.blueFlagTimer = c.lockupTimer = c.lateBrakeTimer = 0;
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
    this.onRadio?.(`${c.profile.code} is out of the race — yellow flags, mind the car at the side of the track.`, "race-control");
    return true;
  }

  _emitIncident(type, c, index, severity, nx = 0, nz = 0) {
    if (!this.onIncident) return;
    const ev = this._incidentEvent;
    ev.type = type;
    ev.index = index;
    ev.severity = severity;
    ev.code = c.profile.code;
    ev.pos[0] = c.pos[0]; ev.pos[1] = c.pos[1]; ev.pos[2] = c.pos[2];
    ev.normal[0] = nx; ev.normal[1] = 0; ev.normal[2] = nz;
    this.onIncident(ev);
  }

  /** Coasting, sliding and finally standing still at the verge. Another hit can move a stopped wreck again. */
  _stepWreck(c, index, sample, halfW, dt) {
    if (c.wreck === WRECK_REMOVED) return;
    c.wreckClock += dt;
    c.throttle = 0;
    c.brake = 0;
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
    c.spinRad = (c.spinRad + (c.v / WHEEL_RADIUS) * dt) % (Math.PI * 2);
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
  }

  /** Trigger a Virtual Safety Car (VSC) period (15–18 s default) capping AI pace to ~62% and opening a cheap pit window. */
  triggerVsc(durationSec = 16.5) {
    if (!this.active || this.phase !== "racing") return false;
    const dur = clamp(Number.isFinite(durationSec) ? durationSec : 16.5, 5.0, 25.0);
    const refSec = this.wet ? this.geom.refWetSec : this.geom.refDrySec;
    const avgRaceV = this.geom.totalLen / Math.max(10, refSec);
    this.vsc.active = true;
    this.vsc.remainingSec = dur;
    this.vsc.targetSpeedMps = Math.max(20, avgRaceV * 0.62);
    this.vsc.ending = dur <= 3.5;
    this._vscEndingAnnounced = false;
    // (VSC radio is announced exactly once here; the spotter poll no longer repeats it.)
    this.spotterState.vscActive = true;
    this.onRadio?.("Virtual Safety Car is out — slow to the delta, and remember we've got a cheap pit window here.", "race-control");
    return true;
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
        const gapFac = clamp((1.2 - gap) / 0.95, 0, 1);
        const latFac = clamp(1 - absDLat / 3.6, 0.25, 1);
        const spdFac = clamp((pSpd - 30) / 22, 0.25, 1);
        const kFac = clamp((absK - 0.004) / 0.012, 0.30, 1);
        const da = gapFac * latFac * spdFac * kFac;
        if (da > bestDirty) bestDirty = da;
      }
    }

    const slipAmt = clamp(hasExplicitS ? bestSlip : Math.max(bestSlip, this.playerDraftBest), 0, 1);
    const dirtyAmt = clamp(hasExplicitS ? bestDirty : Math.max(bestDirty, this.playerDirtyAirBest), 0, 1);
    const drsZone = this._findActiveDrsZone(pS);
    const drsZoneId = drsZone ? drsZone.id : 0;
    const drsEligible = !this.wet
      && !this.vsc.active
      && this.playerTotalDist > 260
      && drsZoneId > 0
      && minGapSec < 1.0;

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
  startQualifying(gridResponse = null, settings = {}, { wet = false, playerTeamId = DEFAULT_TEAM_ID } = {}) {
    this.settings = { ...DEFAULT_RACE_SETTINGS, ...settings, raceFormat: "qualify_race" };
    this.wet = !!wet;
    this.playerTeam = resolveTeamLivery(playerTeamId);
    this.gridMeta = gridResponse ?? buildLocalFallbackGrid(this.settings);
    const rawRivals = this.gridMeta.rivals ?? [];
    const distinctRivalTeams = getRivalTeamLiveries(this.playerTeam.id);
    const refSec = this.wet ? this.geom.refWetSec : this.geom.refDrySec;
    const refMs = refSec * 1000;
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
    this.playerOut = false;
    this._playerIdle = 0;
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = 0;
    this.playerCompound = this.wet ? "W" : "S";
    this.playerPitStops = 0;
    this.playerOutLapTimer = 0;
    this._qualiClockSec = 0;
    this._resetVsc();

    const sortedRivals = rawRivals.map((r, idx) => {
      const t = distinctRivalTeams[idx % distinctRivalTeams.length];
      return {
        ...r,
        teamId: t.id,
        team: t.name,
        colorHex: t.primaryHex,
        accentHex: t.accentHex,
        helmetHex: t.helmetHex,
        number: t.number,
      };
    }).sort((a, b) => b.skill - a.skill);

    for (let i = 0; i < sortedRivals.length; i++) {
      const prof = sortedRivals[i];
      const effSkill = clamp(this.wet ? (prof.wetSkill ?? prof.skill) : prof.skill, 0.62, 1.12);
      const hotMs = Math.round(refMs / effSkill);
      const bankerDelta = 1.012 + ((i * 7 + 3) % 5) * 0.0025;
      const bankerMs = Math.round(hotMs * bankerDelta);
      const towerHex = prof.teamId === "nocturne" ? prof.accentHex : prof.colorHex;
      const startOff = 0.6 + i * 1.45;
      // Scale virtual banker & hot lap schedule inside ~0.95 of a single qualifying lap so #raceTower fills live!
      const bSpanSec = refSec * (0.44 + ((i * 5) % 4) * 0.025);
      const hSpanSec = refSec * (0.42 + ((i * 3) % 4) * 0.02);
      const bMarks = new Float64Array([
        startOff + bSpanSec * s0Frac,
        startOff + bSpanSec * (s0Frac + s1Frac),
        startOff + bSpanSec,
      ]);
      const hBase = startOff + bSpanSec + 1.4;
      const hMarks = new Float64Array([
        hBase + hSpanSec * s0Frac,
        hBase + hSpanSec * (s0Frac + s1Frac),
        hBase + hSpanSec,
      ]);
      const sBias = (((i * 11) % 7) - 3) * 0.006;
      const bS0 = Math.round(bankerMs * (s0Frac + sBias));
      const bS1 = Math.round(bankerMs * (s1Frac - sBias * 0.5));
      const bS2 = Math.max(1600, bankerMs - bS0 - bS1);
      const hS0 = Math.round(hotMs * (s0Frac + sBias * 0.6));
      const hS1 = Math.round(hotMs * (s1Frac - sBias * 0.4));
      const hS2 = Math.max(1600, hotMs - hS0 - hS1);

      const carState = {
        idx: i,
        id: prof.id,
        code: prof.code,
        profile: prof,
        hexCss: "#" + (towerHex >>> 0).toString(16).padStart(6, "0"),
        mesh: null,
        gridSlot: i,
        s: 0,
        lat: 0,
        v: 0,
        vLat: 0,
        ax: 0,
        yaw: 0,
        steerRad: 0,
        spinRad: 0,
        gear: 1,
        rpm: 1200,
        throttle: 0,
        brake: 0,
        brakeGlow: 0,
        overrunPop: 0,
        draftLevel: 0,
        dirtyAirLevel: 0,
        drs: false,
        damage: 0,
        spinTimer: 0,
        tactic: "push",
        lap: 1,
        lastLapMs: null,
        bestLapMs: Infinity,
        sectorCheckIdx: 0,
        sectorStartMs: 0,
        sectorBestsMs: new Float64Array(3).fill(Infinity),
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
        vel: [0, 0, 0],
        racePos: i + 1,
        gapSec: 0,
        pitPhase: "track",
        lockupTimer: 0,
        lockupSide: 0,
        rainLightPhase: 0,
        qStartOffsetSec: startOff,
        qBankerLapMs: bankerMs,
        qHotLapMs: hotMs,
        qStage: 0,
        qBankerMarks: bMarks,
        qHotMarks: hMarks,
        qBankerSectors: new Float64Array([bS0, bS1, bS2]),
        qHotSectors: new Float64Array([hS0, hS1, hS2]),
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
    const effTime = Math.max(this._qualiClockSec, prog * (refSec * 1.04));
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

  /** Zero-GC AI lap crossing timer & best-lap recorder. */
  _completeCarLap(c, nowMs) {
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
    if (!c.finished && c.lap >= this.totalLaps) {
      c.finished = true;
      c.finishTimeMs = Math.round(nowMs);
    } else if (!c.finished) {
      c.lap++;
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
    this.phase = "finished";
    this._standingsDirty = true;
    this.onLapProgress?.({ type: "race_finished", lap: this.playerLap, lapMs: 0, standings: this.getStandings() });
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

  /** Record a completed player pit service stop, compound swap (`S`/`M`/`H`), 12s OUT-lap badge,
   *  and alert the Reactive AI Pit Wall to cover undercuts on the next lap when within 2.6 s past lap 2. */
  recordPlayerPitStop(compound = "M") {
    this.playerPitStops++;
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

    // Reactive AI Pit Wall: rivals within 2.6 s past lap 2 box on the next lap to cover the player's undercut!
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

  /** Inform AI race aero controller when player DRS flap is open so setDraftFactor combines tow + DRS cleanly. */
  setPlayerDrs(open = false) {
    this.playerDrsOpen = Boolean(open);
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
   *  Optional 5th arg `litLights` (0..5) drives authentic 5-light FIA standing-grid launch choreography. */
  stepPhysics(dt, playerSim, playerState, isOffTrack = false, litLights = 0) {
    if (!this.active) return;
    this._standingsDirty = true;
    if (this.phase === "grid_lights") this.gridClockSec += dt;
    if (isOffTrack && this.phase === "racing") this.lapOffTracks += dt;

    for (let i = 0; i < this.contactCooldowns.length; i++) {
      if (this.contactCooldowns[i] > 0) this.contactCooldowns[i] = Math.max(0, this.contactCooldowns[i] - dt);
    }

    // Track player continuous race distance, lap crossings & track-frame kinematics (zero GC!)
    const pProj = projectWorldToTrack(this.track, this.geom, playerState.pos[0], playerState.pos[2], this.playerHintIdx, this._projBuf);
    this.playerHintIdx = pProj.idx;
    const pTan = this.track.tangent[pProj.idx];
    const pSx = this.geom.sideX[pProj.idx];
    const pSz = this.geom.sideZ[pProj.idx];
    const pVx = playerState.linVel[0];
    const pVz = playerState.linVel[2];
    const pSpeed = Math.hypot(pVx, pVz);
    const pVLon = Math.max(0, pVx * pTan[0] + pVz * pTan[2]);
    const pVLatRaw = pVx * pSx + pVz * pSz;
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

    const prevS = wrapS(this.playerTotalDist, this.geom.totalLen);
    let dsPlayer = signedDeltaS(prevS, pProj.s, this.geom.totalLen);
    if (Math.abs(dsPlayer) > 60) dsPlayer = 0;

    if (this.phase === "racing") {
      this.raceElapsedMs += dt * 1000;
      if (this.playerOutLapTimer > 0) this.playerOutLapTimer = Math.max(0, this.playerOutLapTimer - dt);
      this.playerTotalDist += dsPlayer;
      const frac = wrapS(pProj.s, this.geom.totalLen) / this.geom.totalLen;
      if (frac > 0.35 && frac < 0.72) this.playerPassedHalf = true;
      if (this.playerPassedHalf && this.playerPrevProgress > 0.80 && frac < 0.20) {
        const lapMs = Math.round(this.raceElapsedMs - this.playerLapStartMs);
        if (lapMs > 12_000) {
          if (this.playerBestLapMs === null || lapMs < this.playerBestLapMs) this.playerBestLapMs = lapMs;
          const completedLap = this.playerLap;
          this.playerLapStartMs = this.raceElapsedMs;
          this.playerPassedHalf = false;
          if (completedLap >= this.totalLaps) {
            this.playerFinishTimeMs = Math.round(this.raceElapsedMs);
            this.phase = "finished";
            this.onLapProgress?.({ type: "race_finished", lap: completedLap, lapMs, standings: this.getStandings() });
          } else {
            this.playerLap = completedLap + 1;
            if (this.playerLap === this.totalLaps && this.totalLaps > 1 && !this._spotterFinalLapSent) {
              this._spotterFinalLapPending = true;
            }
            this._triggerAdaptiveUpdate(completedLap, lapMs);
            this.onLapProgress?.({ type: "lap_complete", lap: completedLap, nextLap: this.playerLap, lapMs });
          }
        }
      }
      this.playerPrevProgress = frac;
      this.playerProgress = frac;
      if (this.phase === "racing") this._watchForStrandedPlayer(dt, playerState.pos[0], playerState.pos[2], pSpeed);

      // Real-time rubber-band-free Adaptive Pace Smoothing (tracks player's real speed vs track reference curve)
      if (this.settings.skillMode === "adaptive" && this.raceElapsedMs > 8000 && !this.vsc.active) {
        const refV = this.wet ? this.geom.baseWetSpeeds[pProj.idx] : this.geom.baseDrySpeeds[pProj.idx];
        if (pSpeed > 12 && !isOffTrack && refV > 12) {
          const instSkill = clamp(pSpeed / refV, 0.62, 1.14);
          this.playerPaceEma += (instSkill - this.playerPaceEma) * Math.min(1, 0.12 * dt);
        }
        const targetOffset = clamp(this.playerPaceEma - this.adaptiveBaseSkill, -0.22, 0.16);
        const maxStep = 0.008 * dt;
        const deltaOff = clamp(targetOffset - this.adaptiveSkillOffset, -maxStep, maxStep);
        this.adaptiveSkillOffset = clamp(this.adaptiveSkillOffset + deltaOff, -0.22, 0.16);
      }

      // Advance Virtual Safety Car (VSC) countdown & ending warnings
      if (this._vscCooldownSec > 0) this._vscCooldownSec = Math.max(0, this._vscCooldownSec - dt);
      if (this.vsc.active) {
        if (this._rescueVsc) this._rescueVscSec += dt;
        this.vsc.remainingSec = Math.max(this._rescueLevel >= 2 ? 6.0 : 0, this.vsc.remainingSec - dt);
        const localBaseV = this.wet ? this.geom.baseWetSpeeds[pProj.idx] : this.geom.baseDrySpeeds[pProj.idx];
        this.vsc.targetSpeedMps = Math.max(20, localBaseV * 0.62);
        this.vsc.ending = this.vsc.remainingSec > 0 && this.vsc.remainingSec <= 3.5;
        if (this.vsc.ending && !this._vscEndingAnnounced) {
          this._vscEndingAnnounced = true;
          this.onRadio?.("VSC ending any second now — get ready to go back to racing speed.", "race-control");
        }
        if (this.vsc.remainingSec <= 0) {
          this.vsc.active = false;
          this.vsc.ending = false;
          this.vsc.targetSpeedMps = 0;
          this._vscCooldownSec = 35.0;
          this._rescueVsc = false;
          this.onRadio?.("Green flag, VSC is over — push now!", "race-control");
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
        // Staged 5-light FIA standing-grid launch choreography (backward-compatible when litLights === 0)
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

      if (c.incidentCaution > 0) c.incidentCaution = Math.max(0, c.incidentCaution - (0.25 / 14) * dt);
      if (c.overrunPop > 0) c.overrunPop = Math.max(0, c.overrunPop - dt * 5.8);
      if (c.feintCooldown > 0) c.feintCooldown = Math.max(0, c.feintCooldown - dt);
      if (c.feintTimer > 0) c.feintTimer = Math.max(0, c.feintTimer - dt);
      if (c.blueFlagTimer > 0) c.blueFlagTimer = Math.max(0, c.blueFlagTimer - dt);
      if (c.mistakeCooldown > 0) c.mistakeCooldown = Math.max(0, c.mistakeCooldown - dt);
      if (c.lockupTimer > 0) c.lockupTimer = Math.max(0, c.lockupTimer - dt);
      if (c.lateBrakeTimer > 0) c.lateBrakeTimer = Math.max(0, c.lateBrakeTimer - dt);

      let sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
      let halfW = sample.width * 0.5;
      let maxLat = Math.max(2.0, halfW - 1.15);
      const prof = c.profile;
      const effAgg = clamp(prof.aggression + c.aggressionBonus, 0.12, 0.92);
      const effDef = clamp(prof.defensiveBias + c.defensiveBonus, 0.10, 0.95);
      const effSkill = clamp(
        (this.wet ? prof.wetSkill : prof.skill) + this.adaptiveSkillOffset + c.skillBonus,
        0.58,
        1.10,
      );

      if (c.retired) {
        this._stepWreck(c, i, sample, halfW, dt);
        const dsWreck = signedDeltaS(pProj.s, c.s, totalLen);
        if (c.wreck !== WRECK_REMOVED && dsWreck > 8 && dsWreck < 110) spotYellow = true;
        continue;
      }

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
        const dsSpin = c.v * Math.cos(c.slipYaw) * dt;
        c.s = wrapS(c.s + dsSpin, totalLen);
        c.totalDist += dsSpin;
        c.throttle = 0;
        c.brake = 0.85;
        if (c.spinTimer <= 0) {
          c.slipYaw *= 0.25;
          c.spinVelYaw = 0;
        }
        this._updateCarWorldPos(c, sample);
        // Feed local yellow spotter for spun car ahead of player
        const dsSpinAhead = signedDeltaS(pProj.s, c.s, totalLen);
        if (dsSpinAhead > 8 && dsSpinAhead < 75) spotYellow = true;
        continue;
      }

      // Smooth yaw recovery after light bumps
      c.slipYaw *= Math.exp(-6.5 * dt);

      // 1b. Reactive AI Pit Wall: heavy front-wing damage (> 0.30), rain crossover, undercut cover, VSC cheap stop, or planned stint stop
      if (this.phase === "racing") {
        const gapToPlayerAbs = Math.abs(this._timeGapSec(c.totalDist, this.playerTotalDist));
        if (gapToPlayerAbs <= 2.6 && c.pitPhase === "track") {
          c._lastCloseToPlayerMs = this.raceElapsedMs;
          // If player already pitted on a previous lap and we're still within undercut range past lap 2, cover next pass!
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
        if (c.pitPhase === "track" && c.lap < this.totalLaps) {
          const wantDamagePit = c.damage > 0.30;
          const wantWeatherPit = !wantDamagePit && ((this.wet && c.compound !== "W") || (!this.wet && c.compound === "W"));
          const lapSlot = clamp(c.lap, 0, this._pitCarsPerLap.length - 1);
          const wantCoverPit = !wantDamagePit
            && !wantWeatherPit
            && c.reactiveCoverLap > 0
            && c.lap >= c.reactiveCoverLap
            && c.pitStops < Math.max(1, this.playerPitStops)
            && this._pitCarsPerLap[lapSlot] < 3;
          const wantVscPit = !wantDamagePit
            && !wantWeatherPit
            && !wantCoverPit
            && this.vsc.active
            && c.plannedPitLap > 0
            && c.pitStops === 0
            && c.lap >= 2
            && c.lap >= c.plannedPitLap - 1
            && this._pitCarsPerLap[lapSlot] < 2;
          const wantStrategicPit = !wantDamagePit
            && !wantWeatherPit
            && !wantCoverPit
            && !wantVscPit
            && c.plannedPitLap > 0
            && c.pitStops === 0
            && c.lap >= c.plannedPitLap
            && this._pitCarsPerLap[lapSlot] < 2;
          if (wantDamagePit || wantWeatherPit || wantCoverPit || wantVscPit || wantStrategicPit) {
            const entryS = this.geom.cumS[this.pitLane.entryTrackIdx % S];
            const dsToEntry = signedDeltaS(c.s, entryS, totalLen);
            if (dsToEntry >= -8 && dsToEntry <= 14) {
              c.pitPhase = "entering";
              c.pitProg = 0;
              c.pitTimer = 0;
              c.pitReason = wantDamagePit ? "damage"
                : wantWeatherPit ? "weather"
                  : wantCoverPit ? "cover"
                    : wantVscPit ? "vsc"
                      : "strategy";
              c.drs = false;
              c.pitEntryStartPos[0] = c.pos[0];
              c.pitEntryStartPos[1] = c.pos[1];
              c.pitEntryStartPos[2] = c.pos[2];
              const wp0 = this.pitLane.waypoints[0];
              const latJump = Math.hypot(wp0[0] - c.pos[0], wp0[2] - c.pos[2]);
              c.pitEntryBlendLen = clamp(latJump * 2.2 + 8.0, 8.0, 22.0);
              c.pitEntryDist = 0;
              c.pitCrossedSF = false;
              c.pitPrevAlong = (c.pos[0] - this.pitLane.base[0]) * this.pitLane.th0[0] + (c.pos[2] - this.pitLane.base[2]) * this.pitLane.th0[2];
              if (wantDamagePit) {
                this.onRadio?.(`${prof.code} is diving in for a new front wing — watch for pit-lane traffic.`, "pit-control");
              } else if (wantWeatherPit) {
                this._pitCarsPerLap[lapSlot]++;
                this.onRadio?.(`${prof.code} is boxing for ${this.wet ? "Wets" : "Slicks"} — track's right on the crossover.`, "pit-control");
              } else if (wantCoverPit) {
                this._pitCarsPerLap[lapSlot]++;
                this.onRadio?.(`${prof.code} just pitted to cover your undercut — push on the in-lap!`, "pit-control");
              } else if (wantVscPit) {
                this._pitCarsPerLap[lapSlot]++;
                this.onRadio?.(`${prof.code} jumped into the pits under the VSC for a cheap stop.`, "pit-control");
              } else {
                this._pitCarsPerLap[lapSlot]++;
                const gapToPlayer = Math.abs(this._timeGapSec(c.totalDist, this.playerTotalDist));
                if (gapToPlayer < 8.5) {
                  const nextCompName = c.compound === "S" ? "Mediums" : "Softs";
                  this.onRadio?.(`${prof.code} just boxed for fresh ${nextCompName} — watch out for the undercut.`, "pit-control");
                }
              }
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
            c.pitTimer -= dt;
            if (c.pitTimer <= 0) {
              c.damage = 0;
              c.pitStops++;
              c.tireWear = 0;
              c.tireTempC = 66;
              c.plannedPitLap = 0;
              c.reactiveCoverLap = 0;
              if (this.wet) {
                c.compound = "W";
              } else if (c.compound === "W") {
                c.compound = "M";
              } else {
                c.compound = c.compound === "S" ? "M" : "S";
              }
              c.pitPhase = "exiting";
            }
          } else {
            const targetPitV = c.pitPhase === "entering" ? pitLimit * 0.94 : pitLimit * 0.98;
            const pitAx = clamp((targetPitV - c.v) * 4.5, -14, 9);
            c.ax = pitAx;
            c.v = clamp(c.v + pitAx * dt, 4, pitLimit);
            c.throttle = c.v < targetPitV ? 0.45 : 0.15;
            c.brake = c.v > targetPitV + 1.0 ? 0.55 : 0;
            // Advance smoothly along pitLane.waypoints by meters traveled
            const segIdx = Math.min(totalSegs - 1, Math.floor(c.pitProg));
            const a = wps[segIdx], b = wps[segIdx + 1];
            const segDist = Math.max(0.5, Math.hypot(b[0] - a[0], b[2] - a[2]));
            const dsPit = c.v * dt;
            c.pitProg += dsPit / segDist;
            c.pitEntryDist += dsPit;
            c.totalDist += dsPit;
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
            if (c.pitPhase === "entering" && alongPit >= c.pitBoxAlong - 0.6) {
              c.pitPhase = "pitting";
              c.pitTimer = 3.0;
            }
            if (c.pitProg >= totalSegs) {
              // Blend cleanly back onto racing track at exact pitLane.exitTrackIdx throat edge (zero step jump!)
              const exitIdx = this.pitLane.exitTrackIdx % S;
              c.pitPhase = "track";
              c.s = this.geom.cumS[exitIdx];
              c.lat = this.pitLane.sideOut * Math.max(2.2, this.track.width[exitIdx] * 0.5 - 0.35);
              c.vLat = 0;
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
            const tx = b[0] - a[0], tz = b[2] - a[2];
            const tLen = Math.hypot(tx, tz) || 1;
            const dirX = tx / tLen, dirZ = tz / tLen;
            // Smooth Hermite lateral entry blend eliminates sideways teleport when leaving racing line
            if (c.pitPhase === "entering" && c.pitEntryDist < c.pitEntryBlendLen) {
              const u = clamp(c.pitEntryDist / c.pitEntryBlendLen, 0, 1);
              const h = u * u * (3 - 2 * u);
              const startOffX = c.pitEntryStartPos[0] - wps[0][0];
              const startOffZ = c.pitEntryStartPos[2] - wps[0][2];
              wx += startOffX * (1 - h);
              wz += startOffZ * (1 - h);
            }
            // Smooth pull-in / pull-out into angled numbered pit stall pocket
            const alongNow = (wx - base[0]) * th0[0] + (wz - base[2]) * th0[2];
            let stallBlend = 0;
            let stallAngle = 0;
            if (c.pitPhase === "pitting") {
              stallBlend = 1;
              stallAngle = 0.05 * this.pitLane.sideOut;
            } else if (c.pitPhase === "entering" && alongNow > c.pitBoxAlong - 9.5) {
              const u = clamp((alongNow - (c.pitBoxAlong - 9.5)) / 9.5, 0, 1);
              stallBlend = u * u * (3 - 2 * u);
              stallAngle = -0.14 * Math.sin(u * Math.PI) * this.pitLane.sideOut;
            } else if (c.pitPhase === "exiting" && alongNow < c.pitBoxAlong + 8.5) {
              const u = clamp((alongNow - c.pitBoxAlong) / 8.5, 0, 1);
              stallBlend = 1 - u * u * (3 - 2 * u);
              stallAngle = 0.14 * Math.sin(u * Math.PI) * this.pitLane.sideOut;
            }
            if (stallBlend > 0.001) {
              wx += fwdOut[0] * stallZOff * stallBlend;
              wz += fwdOut[2] * stallZOff * stallBlend;
            }
            const gy = this.sampleGroundHeight ? this.sampleGroundHeight(wx, wz) : (a[1] + (b[1] - a[1]) * fSeg);
            c.pos[0] = wx;
            c.pos[1] = Number.isFinite(gy) ? gy : a[1];
            c.pos[2] = wz;
            c.yaw = Math.atan2(dirX, dirZ) + stallAngle;
            c.steerRad = clamp(stallAngle * 1.8, -0.45, 0.45);
            c.vel[0] = dirX * c.v;
            c.vel[1] = 0;
            c.vel[2] = dirZ * c.v;
            c.spinRad = (c.spinRad + (c.v / WHEEL_RADIUS) * dt) % (Math.PI * 2);
            c.gear = Math.max(1, Math.min(2, Math.round(c.v / 14) + 1));
            c.rpm = clamp(1800 + c.v * 210, 1200, 6200);
            continue;
          }
        }
      }

      // 2. Ideal racing line (wet shifts outward off slick rubbered groove!) + organic human micro-variation
      c.noisePhase += dt * (0.28 + (1 - prof.smoothness) * 0.35);
      const microVar = (1 - prof.consistency) * 0.55 * Math.sin(c.noisePhase) + (1 - prof.smoothness) * 0.22 * Math.sin(c.noisePhase * 2.7);
      const absKNow = Math.abs(sample.kappa);
      let baseLine;
      if (this.wet) {
        const outsideSign = sample.kappa > 0.004 ? 1 : (sample.kappa < -0.004 ? -1 : 0);
        const wetCornerBlend = clamp((absKNow - 0.004) / 0.018, 0, 1);
        const wetShift = outsideSign * wetCornerBlend * Math.min(2.1, maxLat * 0.42);
        baseLine = 0.22 * sample.lineOff + wetShift;
      } else {
        baseLine = 0.62 * sample.lineOff;
      }
      let desiredLat = clamp(baseLine + microVar, -maxLat, maxLat);

      // Opening-lap Turn 1 staggered corridor fanning: preserve 2-wide/3-wide spacing across first 260 m
      if (c.lap === 1 && c.totalDist < 260) {
        const t1CorridorBlend = clamp(1 - Math.max(0, c.totalDist) / 260, 0, 1);
        const corridorLat = clamp(c.startGridLat, -maxLat, maxLat);
        desiredLat = desiredLat + (corridorLat - desiredLat) * t1CorridorBlend * 0.85;
      }

      // Reset FIA single-defensive-move allowance once the car enters a corner
      if (absKNow > 0.015) {
        c.defendUsedOnStraight = false;
      }

      // 3. SOTA iRacing + GT Sophy self-preserving multi-car racecraft awareness (zero GC!)
      const lap1Pack = c.lap === 1 && c.totalDist < 700;
      const lap1Caution = lap1Pack ? 0.22 : 0;
      const wetCaution = this.wet ? 0.09 : 0;
      const dmgCaution = c.damage * 0.22;
      const effCaution = clamp(c.baseCaution + lap1Caution + wetCaution + dmgCaution + c.incidentCaution, 0.45, 0.99);
      const awareness = c.awareness;
      const minGapLat = 2.48 + (1 - effAgg) * 0.52 + (effCaution - 0.5) * 0.35 + (this.wet ? 0.22 : 0);

      // Multi-point upcoming curvature scan (~25-65 m ahead scaled by speed) for Vortex of Danger & 60 m braking lock
      const lookMin = 8;
      const lookMax = Math.min(34, Math.max(18, Math.round((24 + 0.68 * c.v) / this.geom.avgStep)));
      let peakUpcomingK = 0;
      let peakUpcomingDist = 999;
      for (let step = lookMin; step <= lookMax; step += 2) {
        const kVal = this.geom.kappa[(sample.idx + step) % S];
        if (Math.abs(kVal) > Math.abs(peakUpcomingK)) {
          peakUpcomingK = kVal;
          peakUpcomingDist = step * this.geom.avgStep;
        }
      }
      const approachingCorner = Math.abs(peakUpcomingK) > 0.011;
      const brakeLookIdx = (sample.idx + Math.min(30, Math.max(8, Math.round(58 / this.geom.avgStep)))) % S;
      const inBrakingZone60m = (approachingCorner && peakUpcomingDist <= 60)
        || ((c.plan[sample.idx] - c.plan[brakeLookIdx]) > 8.5 && c.v > 24)
        || (c.brake > 0.28 && c.v > 22);

      const obs = this._obsScratch;
      obs.speedCap = Infinity;
      obs.slipstream = 0;
      obs.dirtyAir = 0;
      obs.sideBlockedL = false;
      obs.sideBlockedR = false;
      obs.squeezeLat = desiredLat;
      obs.hasSqueeze = false;
      obs.overtakeLat = desiredLat;
      obs.hasOvertake = false;
      obs.overtakePriority = Infinity;
      obs.localYellow = false;
      obs.closeCall = false;
      obs.defendTrigger = false;
      obs.defendInsideSign = 0;
      obs.huntedClose = false;
      obs.blueFlagTrigger = false;
      obs.blueFlagYieldSign = 0;
      obs.blueFlagPlayer = false;
      obs.feintTargetLat = desiredLat;
      obs.feintSwitchLat = desiredLat;
      obs.hasFeintTarget = false;
      obs.minGapAheadSec = Infinity;
      obs.lateBrakeLunge = false;

      // Evaluate player as spatial obstacle (with predictive braking, pack lane clearance, blue flags & lateral drift tracking)
      this._evalObstacle(
        c, sample, maxLat, effAgg, effDef, effCaution, awareness, minGapLat,
        peakUpcomingK, peakUpcomingDist, approachingCorner, lap1Pack,
        pProj.s, pProj.lat, pVLon, this.playerVLat, this.playerAx, false,
        inBrakingZone60m, pProj, pVLon, this.playerTotalDist, true,
      );

      // Feed player's slipstream tow, wake pan, DRS 1.0s detection & live proximity spotter from THIS on-track AI car
      const dsPlayerToCar = signedDeltaS(pProj.s, c.s, totalLen);
      const dLatPlayerToCar = c.lat - pProj.lat; // + = AI car is to player's LEFT
      const absDLatP = Math.abs(dLatPlayerToCar);
      if (dsPlayerToCar > 0.5 && dsPlayerToCar < 120.0) {
        const gapP = this._timeGapSec(this.playerTotalDist + dsPlayerToCar, this.playerTotalDist);
        if (gapP > 0 && gapP < playerMinGapAheadSec) playerMinGapAheadSec = gapP;
        // Symmetric dirty-air cornering wake for player (< 1.2 s ahead, speed > 30 m/s, |κ| > 0.004)
        if (gapP > 0 && gapP < 1.2 && pSpeed > 30 && absPlayerK > 0.004 && c.v > 22 && absDLatP < 3.6) {
          const gapFacP = clamp((1.2 - gapP) / 0.95, 0, 1);
          const latFacP = clamp(1 - absDLatP / 3.6, 0.25, 1);
          const spdFacP = clamp((pSpeed - 30) / 22, 0.25, 1);
          const kFacP = clamp((absPlayerK - 0.004) / 0.012, 0.30, 1);
          const daP = gapFacP * latFacP * spdFacP * kFacP;
          if (daP > playerDirtyAirBest) playerDirtyAirBest = daP;
        }
      }
      if (dsPlayerToCar > 3.5 && dsPlayerToCar < 30.0 && c.v > 20) {
        if (absDLatP < 1.95) {
          const towP = (1 - (dsPlayerToCar - 3.5) / 26.5) * (1 - absDLatP / 1.95);
          if (towP > playerDraftBest) {
            playerDraftBest = towP;
            // Stereo pan convention: -1 = LEFT (car ahead is to player's left), +1 = RIGHT
            playerDraftPan = clamp(-dLatPlayerToCar / 1.95, -1, 1);
          }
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
      if (dsPlayerToCar > 8 && dsPlayerToCar < 75 && c.v < 11 && this.raceElapsedMs > 4000) {
        spotYellow = true;
      }

      // Evaluate all other on-track AI rivals (skip pitting cars so pit entry never has phantom blockers!)
      for (let j = 0; j < this.cars.length; j++) {
        if (j === i) continue;
        const o = this.cars[j];
        if (o.pitPhase !== "track") continue;
        if (o.retired && (o.wreck === WRECK_REMOVED || Math.abs(o.lat) > halfW + 1.2)) continue; // off the road: the yellow covers it
        this._evalObstacle(
          c, sample, maxLat, effAgg, effDef, effCaution, awareness, minGapLat,
          peakUpcomingK, peakUpcomingDist, approachingCorner, lap1Pack,
          o.s, o.lat, o.v, o.vLat, o.ax, o.spinTimer > 0 || o.retired,
          inBrakingZone60m, pProj, pVLon, o.retired ? c.totalDist : o.totalDist, false,
        );
      }

      // Rescue vehicles that take part of the road: steer round their inner edge like a stopped car
      for (let j = 0; j < this._obstacleCount; j++) {
        const o = this._obstacles[j];
        const inner = Math.abs(o.lat) - o.halfW;
        if (inner > halfW + 0.4) continue;
        const edgeLat = (o.lat >= 0 ? 1 : -1) * (inner + 1.0);
        this._evalObstacle(
          c, sample, maxLat, effAgg, effDef, effCaution, awareness, minGapLat,
          peakUpcomingK, peakUpcomingDist, approachingCorner, lap1Pack,
          o.s, edgeLat, Math.max(0, o.v), 0, 0, true,
          inBrakingZone60m, pProj, pVLon, c.totalDist, false,
        );
      }
      // Rescue scene ahead: lift, hold position, no passing until the car is past it
      if (this._rescueLevel > 0) {
        const dsScene = signedDeltaS(c.s, this._rescueS, totalLen);
        if (dsScene > -14 && dsScene < 150) obs.localYellow = true;
      }

      if (obs.closeCall) {
        c.incidentCaution = Math.max(c.incidentCaution, 0.16);
      }

      // FIA Blue-Flag yielding for lapped backmarkers when a leader closes within 34 m
      if (obs.blueFlagTrigger) {
        c.blueFlagTimer = 2.4;
        c.blueFlagYieldSide = obs.blueFlagYieldSign || 1;
        c.defendTimer = 0;
        c.feintTimer = 0;
        if (obs.blueFlagPlayer) spotBlueFlag = true;
      }
      if (c.blueFlagTimer > 0 && dsPlayerToCar > 2 && dsPlayerToCar < 48 && (this.playerTotalDist - c.totalDist) > totalLen * 0.65) {
        spotBlueFlag = true;
      }

      // Build/decay driver pressure from being hunted within 0.65 s behind
      if (obs.huntedClose && c.blueFlagTimer <= 0) {
        c.pressure = clamp(c.pressure + 0.22 * dt, 0, 1);
      } else {
        c.pressure = clamp(c.pressure - 0.16 * dt, 0, 1);
      }

      // Abort any active defense immediately on overlap, significant damage, or blue flag
      if (obs.sideBlockedL || obs.sideBlockedR || c.damage > 0.35 || c.blueFlagTimer > 0) {
        c.defendTimer = 0;
      }

      if (c.blueFlagTimer > 0) {
        desiredLat = clamp(c.blueFlagYieldSide * Math.max(1.8, maxLat - 0.55), -maxLat, maxLat);
      } else if (!this.vsc.active && c.feintTimer > 0 && obs.hasFeintTarget && !obs.hasSqueeze && !inBrakingZone60m) {
        // Drafting feint: briefly show a nose 0.85 m outside before switching decisively inside!
        desiredLat = obs.feintTargetLat;
      } else if (!this.vsc.active && c.feintTimer <= 0 && c.feintCooldown > 11.5 && obs.hasFeintTarget && !obs.hasSqueeze && !inBrakingZone60m) {
        desiredLat = obs.feintSwitchLat;
      } else if (!this.vsc.active && obs.hasOvertake) {
        desiredLat = obs.overtakeLat;
      } else if (
        !this.vsc.active
        && obs.defendTrigger
        && !c.defendUsedOnStraight
        && c.defendTimer <= 0
        && !lap1Pack
        && !inBrakingZone60m
        && c.brake < 0.15
        && c.damage <= 0.35
        && c.blueFlagTimer <= 0
        && !obs.sideBlockedL
        && !obs.sideBlockedR
      ) {
        // Strict FIA single defensive move per straight — always leave a full car's width outside!
        c.defendLat = clamp(obs.defendInsideSign * Math.max(0, maxLat - 2.65), -maxLat, maxLat);
        c.defendTimer = 2.6;
        c.defendUsedOnStraight = true;
      }

      if (c.defendTimer > 0) {
        c.defendTimer = Math.max(0, c.defendTimer - dt);
        if (!obs.hasSqueeze && !obs.hasOvertake && c.blueFlagTimer <= 0) desiredLat = c.defendLat;
      }

      if (obs.lateBrakeLunge) {
        c.lateBrakeTimer = 0.65;
      }

      // Pressure & late-brake-lunge inside-front lockup drift (briefly runs slightly wide, strictly respecting sideBlockedL/R & maxLat!)
      const warmRef = this.wet ? 70 : 78;
      const coldLockRisk = c.tireTempC < warmRef ? clamp((warmRef - c.tireTempC) / 24, 0, 1) : 0;
      const lungeActive = obs.lateBrakeLunge || c.lateBrakeTimer > 0;
      const lungeLockDrive = lungeActive ? (0.28 + 0.55 * coldLockRisk + 0.40 * c.pressure) : 0;
      const effLockDrive = Math.max(c.pressure > 0.52 ? c.pressure : 0, lungeLockDrive);
      if (
        c.lockupTimer <= 0
        && c.mistakeCooldown <= 0
        && effLockDrive > 0.26
        && c.brake > 0.55
        && c.v > 24
        && Math.abs(peakUpcomingK) > 0.015
        && !lap1Pack
        && c.blueFlagTimer <= 0
        && !obs.sideBlockedL
        && !obs.sideBlockedR
      ) {
        const lockChance = (0.18 + 0.42 * (1 - prof.consistency)) * effLockDrive * (1 + 0.45 * coldLockRisk) * dt * 2.4;
        if (Math.random() < lockChance) {
          c.lockupTimer = 0.40 + Math.random() * 0.20;
          c.lockupSide = peakUpcomingK > 0 ? -1 : 1; // inside-front wheel
          c.mistakeCooldown = 18.0 + Math.random() * 8.0;
          // Now and then a driver under real pressure loses it completely (at most one such exit per race)
          if (c.pressure > 0.7 && c.v > 34 && this.retiredCount === 0 && this.totalLaps >= 3 && Math.random() < 0.10) {
            this._retire(c, i, 0.95, 0, 0, peakUpcomingK > 0 ? 3 : -3);
            continue;
          }
        }
      }
      if (c.lockupTimer > 0 && !obs.hasSqueeze) {
        const widePush = -c.lockupSide * 0.95 * clamp(c.lockupTimer / 0.45, 0, 1);
        desiredLat = clamp(desiredLat + widePush, -maxLat, maxLat);
      }

      // FIA anti-moving-under-braking: lock lateral target inside 60 m of heavy braking zones
      // (released immediately on corner turn-in, pre-brake lunge entry, squeeze room preservation, yellow-flag evasion, or blue flag!)
      if (inBrakingZone60m && absKNow <= 0.014 && !obs.localYellow && c.blueFlagTimer <= 0 && c.lockupTimer <= 0 && !(obs.lateBrakeLunge && c.brake < 0.22)) {
        if (!c.brakeZoneLocked) {
          c.brakeZoneLocked = true;
          c.brakeZoneLockLat = clamp(c.lat, -maxLat, maxLat);
        }
        if (!obs.hasSqueeze) {
          desiredLat = c.brakeZoneLockLat;
        }
      } else {
        c.brakeZoneLocked = false;
      }

      if (obs.hasSqueeze) desiredLat = obs.squeezeLat;
      if (obs.sideBlockedL && desiredLat > c.lat) desiredLat = c.lat;
      if (obs.sideBlockedR && desiredLat < c.lat) desiredLat = c.lat;
      c.targetLat = clamp(desiredLat, -maxLat, maxLat);

      const slipstream = obs.slipstream;
      const speedCap = obs.speedCap;

      // Symmetric Dirty-Air Cornering Wake: < 1.2 s behind in medium/high-speed corners (v > 30 m/s, |κ| > 0.004)
      // incurs physical 6–10% cornering latG grip loss (v_corner ~ sqrt(1 - latGLoss))!
      let dirtyAirLatGLoss = 0;
      if (obs.dirtyAir > 0.01 && c.v > 30 && absKNow > 0.004) {
        const spdRamp = clamp((c.v - 30) / 22, 0.25, 1);
        const kRamp = clamp((absKNow - 0.004) / 0.012, 0.30, 1);
        dirtyAirLatGLoss = (0.06 + 0.04 * obs.dirtyAir) * spdRamp * kRamp;
        c.dirtyAirLevel = obs.dirtyAir * spdRamp * kRamp;
      } else {
        c.dirtyAirLevel = 0;
      }

      // Tire wear & cold start/out-lap thermal warmup model (54 C grid / 66 C pit exit -> 88 C optimal over Sector 1-2)
      const wearRate = c.compound === "S" ? 0.000048 : c.compound === "H" ? 0.000022 : 0.000032;
      c.tireWear = clamp(c.tireWear + (c.v * dt) * wearRate * (1 + absKNow * 40) * (1 + 0.16 * c.dirtyAirLevel), 0, 1);
      const targetTemp = this.wet ? 74 : 88;
      if (c.tireTempC < targetTemp && c.v > 4) {
        const loadWork = clamp(c.v / 55, 0, 1) * (0.65 + 0.55 * clamp(absKNow * 45 + c.brake, 0, 1.4));
        c.tireTempC = Math.min(targetTemp, c.tireTempC + (1.65 + 1.2 * loadWork) * dt);
      }
      const compoundPace = c.compound === "S" ? 1.014 : c.compound === "H" ? 0.991 : 1.0;
      const wearPace = 1 - 0.055 * c.tireWear * c.tireWear;
      const coldDeficit = c.tireTempC < warmRef ? clamp((warmRef - c.tireTempC) / 24, 0, 1) : 0;
      const coldFactor = 1 - 0.052 * coldDeficit;

      // 4. Longitudinal AR-01 powertrain + braking + official DRS zones + dirty air + VSC delta + off-line grip/curvature penalty
      const lookIdx = (sample.idx + Math.max(2, Math.round((4 + 0.25 * c.v) / this.geom.avgStep))) % S;
      let targetV = c.plan[lookIdx] * (0.94 + 0.14 * (effSkill - 0.85)) * compoundPace * wearPace * coldFactor;
      if (dirtyAirLatGLoss > 0) {
        targetV *= Math.sqrt(Math.max(0.86, 1 - dirtyAirLatGLoss));
      }
      if (c.tactic === "push") targetV *= 1.018;
      else if (c.tactic === "conserve") targetV *= 0.965;
      else if (c.tactic === "draft" && slipstream > 0.15) targetV *= 1.008;
      if (lungeActive && !this.vsc.active) targetV *= 1.025; // +2.5% decisive late-brake entry depth when lunging inside!
      // Realistic off-line lateral grip & curvature penalty (tighter inside radius / outer marbles / wet rubbered groove)
      const lineDev = Math.abs(c.lat - baseLine);
      const offLineFrac = clamp((lineDev - 0.65) / Math.max(2.0, maxLat), 0, 1);
      const curveFactor = clamp((absKNow - 0.004) / 0.022, 0, 1);
      const offLinePenalty = offLineFrac * (0.022 + 0.082 * curveFactor) * (this.wet ? 1.25 : 1.0);
      targetV *= (1 - offLinePenalty);
      if (obs.localYellow) targetV *= 0.82; // 18% local yellow speed lift around incidents!
      if (c.blueFlagTimer > 0) targetV *= 0.90; // Blue-flag throttle lift until leader clears
      // Virtual Safety Car (VSC) delta: cap AI pace cleanly to ~62% race pace!
      if (this.vsc.active) {
        targetV *= 0.62;
      }
      // Structural damage realistically slows the AI car (aero drag + mechanical loss)
      const dmgFactor = 1 - 0.24 * c.damage;

      // Official Circuit DRS Zones Aerodynamic Physics: compute BEFORE longitudinal speed integration!
      const drsZone = (!this.wet && !this.vsc.active && c.pitPhase === "track") ? this._findActiveDrsZone(c.s) : null;
      c.drs = drsZone !== null
        && c.totalDist > 260
        && c.v > 42
        && absKNow < 0.0065
        && (obs.minGapAheadSec < 1.0 || slipstream > 0.22)
        && c.brake < 0.1
        && !obs.localYellow
        && c.blueFlagTimer <= 0;
      const drsDragMul = c.drs ? 0.90 : 1.0;        // -10% aero drag
      const drsTopSpeedMul = c.drs ? 1.032 : 1.0;   // +3.2% top-speed gain
      if (c.drs) targetV *= drsTopSpeedMul;

      targetV = Math.min(targetV * dmgFactor, speedCap);

      // Authentic AR-01 top-end acceleration (including realistic 1st-gear launch clutch traction & per-race launchBite) & braking
      const vErr = targetV - c.v;
      const towBoost = 1 + 0.085 * slipstream;
      const launchBiteBlend = 1 + (c.launchBite - 1) * (1 - clamp(c.v / 28, 0, 1));
      const launchTraction = (0.72 + 0.28 * clamp(c.v / 16, 0, 1)) * launchBiteBlend;
      const maxAccel = (this.wet ? 6.8 : 9.4) * launchTraction * (1 / (1 + 0.011 * c.v)) * dmgFactor * (0.86 + 0.16 * effSkill);
      const dragDecel = (0.42 / CAR_MASS) * (1 - 0.16 * slipstream) * drsDragMul * c.v * c.v;
      const maxBrake = (this.wet ? 10.5 : 16.5) * (0.86 + 0.14 * prof.optimism) * (1 - 0.06 * coldDeficit) * (c.lockupTimer > 0 ? 0.86 : 1.0);

      let ax = 0;
      if (vErr > 0.35) {
        c.throttle = clamp(0.25 + vErr * 0.22, 0, 1);
        if (c.blueFlagTimer > 0) c.throttle *= 0.88;
        c.brake = 0;
        ax = c.throttle * maxAccel * towBoost - dragDecel;
      } else if (vErr < -0.35) {
        c.throttle = 0;
        c.brake = clamp((-vErr - 0.2) * 0.30, 0, 1);
        ax = -c.brake * maxBrake - dragDecel;
      } else {
        c.throttle = c.blueFlagTimer > 0 ? 0.21 : 0.25;
        c.brake = 0;
        ax = (c.blueFlagTimer > 0 ? 0.17 : 0.2) * maxAccel - dragDecel;
      }

      const maxTopSpeed = (this.wet ? 64 : 74) * (1 + 0.045 * slipstream) * drsTopSpeedMul * dmgFactor;
      c.v = clamp(c.v + ax * dt, 0, maxTopSpeed);
      c.ax = ax;
      c.draftLevel = slipstream;

      // 5. Lateral steering response (Smoothness governs fluid arc vs snappy darting)
      const latErr = c.targetLat - c.lat;
      const latStiff = 3.2 + (1 - prof.smoothness) * 2.4;
      const latDamp = 3.1 + prof.smoothness * 1.4;
      const maxLatRate = clamp(2.8 + c.v * 0.11, 2.5, 6.2);
      const aLat = clamp(latErr * latStiff - c.vLat * latDamp, -14, 14);
      c.vLat = clamp(c.vLat + aLat * dt, -maxLatRate, maxLatRate);
      c.lat = clamp(c.lat + c.vLat * dt, -(halfW + 3.0), halfW + 3.0);

      // Visual steering (positive steerRad = LEFT; kappa > 0 = RIGHT turn -> subtract kappa!) & outward body roll
      const yawRate = c.v * sample.kappa;
      const targetSteer = clamp(Math.atan2(c.vLat, Math.max(6, c.v)) - sample.kappa * 2.6, -0.45, 0.45);
      c.steerRad += (targetSteer - c.steerRad) * Math.min(1, 14 * dt);
      c.spinRad = (c.spinRad + (c.v / WHEEL_RADIUS) * dt) % (Math.PI * 2);
      c.pitch += (clamp(-ax * 0.0032, -0.042, 0.042) - c.pitch) * Math.min(1, 10 * dt);
      // Outward body roll: right turn (kappa > 0) leans top of car toward +X (LEFT) -> negative roll around +Z!
      const targetRoll = clamp(-(c.v * yawRate) * 0.0028 + aLat * 0.0016, -0.055, 0.055);
      c.roll += (targetRoll - c.roll) * Math.min(1, 10 * dt);
      // Kinetic carbon-ceramic disc thermal model (heating ~ brake * v^2, convective airflow + rain cooling)
      const vNormSq = clamp((c.v * c.v) / (60 * 60), 0, 1.45);
      const heatRate = (c.brake > 0.15 && c.v > 10) ? c.brake * vNormSq * 3.4 : 0;
      const coolRate = (0.28 + c.v * 0.011 + (this.wet ? 0.32 : 0)) * c.brakeGlow;
      c.brakeGlow = clamp(c.brakeGlow + (heatRate - coolRate) * dt, 0, 1);

      // Authentic 6-speed sequential RPM tracking + downshift, high-RPM upshift ignition-cut & lift exhaust pops
      const wheelOmega = c.v / WHEEL_RADIUS;
      let g = c.gear;
      while (g < 6 && wheelOmega * GEAR_RATIOS[g] * 9.5493 > 6850) g++;
      while (g > 1 && wheelOmega * GEAR_RATIOS[g - 1] * 9.5493 < 6500 && wheelOmega * GEAR_RATIOS[g] * 9.5493 < 4600) g--;
      c.gear = g;
      c.rpm = clamp(Math.max(1150, wheelOmega * GEAR_RATIOS[g] * 9.5493), 900, 7500);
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
      const ds = c.v * dt;
      const prevCarS = c.s;
      c.s = wrapS(c.s + ds, totalLen);
      c.totalDist += ds;
      if (c.sectorCheckIdx === 0 && prevCarS < this._sectorS0 && c.s >= this._sectorS0 && c.s < totalLen * 0.85) {
        this._recordCarSector(c, 0, this.raceElapsedMs);
        c.sectorCheckIdx = 1;
      } else if (c.sectorCheckIdx === 1 && prevCarS < this._sectorS1 && c.s >= this._sectorS1 && c.s < totalLen * 0.95) {
        this._recordCarSector(c, 1, this.raceElapsedMs);
        c.sectorCheckIdx = 2;
      }
      const cFrac = c.s / totalLen;
      if (cFrac > 0.35 && cFrac < 0.72) c.passedHalf = true;
      if (c.passedHalf && prevCarS > totalLen * 0.80 && c.s < totalLen * 0.20) {
        c.passedHalf = false;
        this._completeCarLap(c, this.raceElapsedMs);
      }

      this._updateCarWorldPos(c, sample);
    }

    // Update exposed player draft metric, dirty-air wake, official DRS zone eligibility, wake pan & live spotter state (zero GC!)
    const playerDrsZone = (this.phase === "racing" && !this.wet && !this.vsc.active)
      ? this._findActiveDrsZone(pProj.s)
      : null;
    this.playerDraftBest = this.phase === "racing" ? playerDraftBest : 0;
    this.playerDraftPan = (this.phase === "racing" && playerDraftBest > 0.01) ? playerDraftPan : 0;
    this.playerDirtyAirBest = this.phase === "racing" ? playerDirtyAirBest : 0;
    this.playerGapAheadSec = this.phase === "racing" ? playerMinGapAheadSec : Infinity;
    this.playerDrsZoneId = playerDrsZone ? playerDrsZone.id : 0;
    this.playerDrsEligible = this.phase === "racing"
      && !this.wet
      && !this.vsc.active
      && this.playerTotalDist > 260
      && this.playerDrsZoneId > 0
      && playerMinGapAheadSec < 1.0;
    const spot = this.spotterState;
    spot.carLeft = this.phase === "racing" && spotLeft;
    spot.carRight = this.phase === "racing" && spotRight;
    spot.threeWide = spot.carLeft && spot.carRight;
    spot.yellowAhead = this.phase === "racing" && spotYellow;
    spot.blueFlagAhead = this.phase === "racing" && spotBlueFlag;
    spot.slipstreamTow = this.phase === "racing" && playerDraftBest > 0.35 && pSpeed > 32;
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
      if (!spot.threeWide) this._spotterAnnouncedThreeWide = false;
    }

    // Apply aerodynamic slipstream / symmetric dirty-air front downforce wake + official DRS drag reduction to player car (ABI 1.7!)
    if (this.phase === "racing" && playerSim?.setDraftFactor) {
      const drsMulDrag = (this.playerDrsOpen && this.playerDrsEligible) ? 0.90 : 1.0;
      const drsMulAero = (this.playerDrsOpen && this.playerDrsEligible) ? 0.92 : 1.0;
      const targetDrag = clamp((1 - 0.14 * playerDraftBest) * drsMulDrag, 0.80, 1.0);
      const dirtyAeroPenalty = playerDirtyAirBest > 0.01 ? (0.06 + 0.04 * playerDirtyAirBest) : 0;
      const targetAero = clamp((1 - 0.06 * playerDraftBest - dirtyAeroPenalty) * drsMulAero, 0.82, 1.0);
      this.playerDraftDrag += (targetDrag - this.playerDraftDrag) * Math.min(1, 8 * dt);
      this.playerDraftAero += (targetAero - this.playerDraftAero) * Math.min(1, 8 * dt);
      playerSim.setDraftFactor(this.playerDraftDrag, this.playerDraftAero);
    }

    // 6. Two-way rigid-body car-to-car collision resolution (Player <-> AI & AI <-> AI)
    if (this.phase === "racing") {
      this._resolveCarCollisions(playerSim, playerState);
    }
  }

  /**
   * Zero-GC hoisted spatial racecraft evaluator (iRacing + GT Sophy self-preserving rules):
   *   - Continuous 55 m predictive TTC braking envelope (NEVER skipped inside |ds| < 5.1!)
   *   - Vortex of Danger & corner-commitment law (forbids inside divebombs, prepares exit switchback)
   *   - Generous open-wheel racing room side-by-side + never cutting across a passed car's nose
   *   - Local yellow avoidance + clean single-move inside defense (corrected kappa/side signs)
   */
  _evalObstacle(
    c,
    sample,
    maxLat,
    effAgg,
    effDef,
    effCaution,
    awareness,
    minGapLat,
    peakUpcomingK,
    peakUpcomingDist,
    approachingCorner,
    lap1Pack,
    otherS,
    otherLat,
    otherV,
    otherVLat,
    otherAx,
    otherSpinning,
    inBrakingZone60m = false,
    pProj = null,
    playerV = 0,
    otherTotalDist = 0,
    otherIsPlayer = false,
  ) {
    const obs = this._obsScratch;
    const totalLen = this.geom.totalLen;
    const ds = signedDeltaS(c.s, otherS, totalLen); // + = other car is AHEAD
    const dLat = otherLat - c.lat;                  // + = other car is to our LEFT
    const absDLat = Math.abs(dLat);

    // Track closest on-track car ahead in seconds for official DRS 1.0s detection & symmetric dirty-air wake (< 1.2s)
    if (ds > 0.5 && ds < 110.0 && !otherSpinning) {
      const gapAhead = this._timeGapSec(c.totalDist + ds, c.totalDist);
      if (gapAhead > 0 && gapAhead < obs.minGapAheadSec) obs.minGapAheadSec = gapAhead;
      if (ds > 3.0 && gapAhead > 0 && gapAhead < 1.2 && absDLat < 3.4 && otherV > 22) {
        const gapFac = clamp((1.2 - gapAhead) / 0.95, 0, 1);
        const latFac = clamp(1 - absDLat / 3.4, 0.25, 1);
        const da = gapFac * latFac;
        if (da > obs.dirtyAir) obs.dirtyAir = da;
      }
    }

    // Slipstream tow detection (3.5 m .. 32 m ahead in narrow wake)
    if (ds > 3.5 && ds < 32.0 && absDLat < 1.85 && otherV > 22 && !otherSpinning) {
      const tow = (1 - (ds - 3.5) / 28.5) * (1 - absDLat / 1.85);
      if (tow > obs.slipstream) obs.slipstream = tow;
    }

    // Hunted closely within 0.65 s behind -> builds lockup pressure under heavy braking
    if (ds < -4.5 && ds > -(c.v * 0.65 + 5.0) && !otherSpinning && otherV > 15) {
      obs.huntedClose = true;
    }

    // FIA Blue-Flag detection: >= 1 lap down (otherTotalDist - c.totalDist > 0.65 * lap) & leader closing within 34 m
    if ((otherTotalDist - c.totalDist) > totalLen * 0.65 && ds < -2.0 && ds > -34.0 && !otherSpinning) {
      const bfK = Math.abs(peakUpcomingK) > 0.008 ? peakUpcomingK : sample.kappa;
      const apexInsideSign = bfK > 0 ? -1 : (bfK < 0 ? 1 : (c.lat >= 0 ? -1 : 1));
      obs.blueFlagTrigger = true;
      obs.blueFlagYieldSign = -apexInsideSign; // yield opposite upcoming corner apex!
      if (otherIsPlayer) obs.blueFlagPlayer = true;
    }

    // Close-call proximity memory (< 0.35 m edge-to-edge clearance while moving -> immediate self-preservation!)
    if (c.v > 8 && Math.abs(ds) < 4.75 && absDLat < 2.25) {
      obs.closeCall = true;
    }

    // Local Yellow Flag corridor (speed-scaled 34..68 m lookahead for spun or very slow car ahead -> lift & steer wide!)
    const yellowLook = clamp(28.0 + c.v * 0.72, 34.0, 68.0);
    if (ds > 1.0 && ds < yellowLook && (otherSpinning || (otherV < 12 && (c.v > 16 || (ds < 18 && c.v > 3))))) {
      obs.localYellow = true;
      const leftRoom = maxLat - otherLat;
      const rightRoom = otherLat - (-maxLat);
      const evadeSign = leftRoom >= rightRoom ? 1 : -1;
      const evadeLat = clamp(otherLat + evadeSign * (minGapLat + 0.90), -maxLat, maxLat);
      if (ds < obs.overtakePriority) {
        obs.overtakePriority = ds;
        obs.overtakeLat = evadeLat;
        obs.hasOvertake = true;
      }
    }

    // Continuous Physics-Based Predictive TTC Braking Envelope (0 .. 55 m ahead)
    // ALWAYS runs BEFORE side-by-side return so AI NEVER drives through a car's rear wing!
    if (ds > 0 && ds < 55.0) {
      const closing = c.v - otherV;
      const tLook = clamp(ds / Math.max(8, closing > 0 ? closing : 8), 0.12, 0.95);
      const predAbsDLat = Math.abs(dLat + (otherVLat - c.vLat) * tLook);
      const inLaneNow = absDLat < 2.25;
      const inLanePred = predAbsDLat < 2.15;

      if (inLaneNow || inLanePred) {
        const reactionT = 0.16 + (1 - awareness) * 0.24;
        const comfDecel = (this.wet ? 7.4 : 11.8) * (1.06 - 0.22 * effCaution);
        const safeGap = 5.4
          + effCaution * 3.0
          + (c.lap === 1 && c.totalDist < 650 ? 3.2 : 0)
          + (this.wet ? 2.2 : 0);
        const brakeAntic = otherAx < -4.0
          ? clamp((-otherAx - 4.0) * 0.48, 0, 5.5) * (0.7 + 0.45 * effCaution)
          : 0;
        const reactionDist = Math.max(0, closing) * reactionT;
        const usableDist = Math.max(0, ds - safeGap - reactionDist - brakeAntic);
        const vSafe = Math.sqrt(Math.max(0, otherV * otherV + 2 * comfDecel * usableDist));
        obs.speedCap = Math.min(obs.speedCap, inLaneNow ? vSafe : vSafe + 1.4);

        // Hard anti-rear-end shield inside 5.2 m!
        if (ds < 5.2 && absDLat < 2.05) {
          obs.speedCap = Math.min(obs.speedCap, Math.max(0, otherV - 1.5));
        }
      }
    }

    // Side-by-side overlap ("Leave generous open-wheel racing room!")
    if (Math.abs(ds) < 4.9) {
      if (dLat >= 0) obs.sideBlockedL = true;
      else obs.sideBlockedR = true;
      if (absDLat < minGapLat) {
        const pushDir = dLat >= 0 ? -1 : 1;
        const safeLat = clamp(otherLat + pushDir * minGapLat, -maxLat, maxLat);
        obs.squeezeLat = obs.hasSqueeze ? 0.5 * (obs.squeezeLat + safeLat) : safeLat;
        obs.hasSqueeze = true;
      }
      // GT Sophy Vortex of Danger guard: if trailing nose (ds > 2.0, NOT axle-to-axle!) on inside entering corner, back out!
      if (approachingCorner && ds > 2.0 && !otherSpinning && otherV >= 12) {
        const insideSign = peakUpcomingK > 0 ? -1 : 1;
        if ((c.lat - otherLat) * insideSign > 0) {
          obs.speedCap = Math.min(obs.speedCap, otherV * (0.955 + 0.025 * (1 - effCaution)));
        }
      }
      // Yield gently on disadvantaged outside of tight corner when trailing slightly
      if (ds > 0.3 && Math.abs(sample.kappa) > 0.011) {
        const insideSignNow = sample.kappa > 0 ? -1 : 1;
        const weAreOutside = (c.lat - otherLat) * insideSignNow < 0;
        if (weAreOutside && (effCaution > 0.70 || effAgg < 0.55)) {
          obs.speedCap = Math.min(obs.speedCap, otherV * (0.965 + 0.025 * (1 - effCaution)));
        }
      }
      return;
    }

    // Never cut across a passed car's nose: hold passing lane until cleanly > 6.5 m clear ahead!
    if (ds <= -4.9 && ds > -6.5 && absDLat < minGapLat + 0.85) {
      if (dLat > 0) obs.sideBlockedL = true;
      else obs.sideBlockedR = true;
    }

    // Approaching car ahead (4.9 .. 34 m): Vortex of Danger law & clean overtaking
    if (ds >= 4.9 && ds < 34.0) {
      const closing = c.v - otherV;
      const leftRoom = maxLat - otherLat;
      const rightRoom = otherLat - (-maxLat);

      // GT Sophy "Vortex of Danger" & Driver-Genome Late-Braking Commitment Law:
      // Allow clean decisive inside lunges before turn-in for committed drivers with clear inside room;
      // otherwise set up an over-under exit switchback!
      if (approachingCorner && !otherSpinning && otherV >= 12) {
        const insideSign = peakUpcomingK > 0 ? -1 : 1; // kappa > 0 right turn -> inside is -1 (driver RIGHT)!
        const outsideSign = -insideSign;
        const insideRoom = insideSign > 0 ? leftRoom : rightRoom;
        const outsideRoom = outsideSign > 0 ? leftRoom : rightRoom;
        const timeToOverlap = closing > 0.5 ? (ds - 2.0) / closing : 99;
        const distAtOverlap = c.v * timeToOverlap;
        const lungeLat = clamp(otherLat + insideSign * (minGapLat + 0.35), -maxLat, maxLat);
        const insideLaneClear = insideRoom >= minGapLat + 0.35
          && (!pProj || this._isPassLaneClear(c, lungeLat, clamp(16 + Math.max(0, closing) * 1.2, 16, 36), pProj, playerV));
        const canCompleteBeforeBrake = !lap1Pack
          && c.damage < 0.25
          && (effAgg >= 0.48 || c.profile.style === "late_braker" || c.profile.style === "charger")
          && closing > 2.2
          && distAtOverlap < Math.max(0, peakUpcomingDist - 10)
          && insideLaneClear;

        if (canCompleteBeforeBrake) {
          obs.lateBrakeLunge = true;
          if (ds < obs.overtakePriority) {
            obs.overtakePriority = ds;
            obs.overtakeLat = lungeLat;
            obs.hasOvertake = true;
          }
          return;
        }

        const switchbackLat = clamp(
          otherLat + outsideSign * Math.min(1.4, Math.max(0, outsideRoom * 0.45)),
          -maxLat,
          maxLat,
        );
        const vortexMargin = 6.4 + effCaution * 3.2;
        if (ds < vortexMargin + 8.0 && absDLat < 2.6) {
          obs.speedCap = Math.min(obs.speedCap, otherV + Math.max(0, (ds - vortexMargin) * 0.40));
        }
        if (ds < obs.overtakePriority) {
          obs.overtakePriority = ds;
          obs.overtakeLat = switchbackLat;
          obs.hasOvertake = true;
        }
        return;
      }

      // Clean straightaway / pre-turn-in overtake when wide clear lane exists
      // Engagement width strictly exceeds minGapLat so AI NEVER oscillates/swerves back into the car mid-pass!
      const passEngageLat = minGapLat + 0.55;
      if (otherSpinning || otherV < 12 || closing > 1.3 || (ds < 16 && absDLat < passEngageLat)) {
        if (absDLat < passEngageLat) {
          const upcomingK = this.geom.kappa[(sample.idx + 12) % this.geom.S];
          const needWidth = minGapLat + 0.55;
          const rawPassLeft = leftRoom >= needWidth;
          const rawPassRight = rightRoom >= needWidth;
          const laneCheckM = clamp(18 + Math.max(0, closing) * 1.4, 18, 42);
          const candLeftLat = clamp(otherLat + (minGapLat + 0.40), -maxLat, maxLat);
          const candRightLat = clamp(otherLat - (minGapLat + 0.40), -maxLat, maxLat);
          const canPassLeft = rawPassLeft && (otherSpinning || otherV < 12 || !pProj
            || this._isPassLaneClear(c, candLeftLat, laneCheckM, pProj, playerV));
          const canPassRight = rawPassRight && (otherSpinning || otherV < 12 || !pProj
            || this._isPassLaneClear(c, candRightLat, laneCheckM, pProj, playerV));
          // Inside of left turn (upcomingK < 0) is LEFT (+1); inside of right turn (upcomingK > 0) is RIGHT (-1)!
          const preferLeft = upcomingK < -0.008
            ? canPassLeft
            : (upcomingK > 0.008 ? !canPassRight : leftRoom >= rightRoom);

          // If already committed to one side (absDLat >= 1.75), hold that passing lane cleanly without flip-flopping!
          const alreadyOffsetSign = absDLat >= 1.75 ? (dLat >= 0 ? -1 : 1) : 0;
          const alreadyCanHold = alreadyOffsetSign === 1 ? canPassLeft : (alreadyOffsetSign === -1 ? canPassRight : false);

          if (alreadyCanHold || canPassLeft || canPassRight || otherSpinning || otherV < 12) {
            const passSign = alreadyCanHold
              ? alreadyOffsetSign
              : (preferLeft && canPassLeft)
                ? 1
                : (canPassRight ? -1 : (canPassLeft ? 1 : (leftRoom >= rightRoom ? 1 : -1)));
            const passLat = clamp(otherLat + passSign * (minGapLat + 0.40), -maxLat, maxLat);
            // Drafting feint ("showing a nose"): on straights when agg > 0.45 and trailing 10..20 m in tow with both lanes clear
            if (
              effAgg > 0.45
              && !lap1Pack
              && !approachingCorner
              && !inBrakingZone60m
              && Math.abs(sample.kappa) < 0.008
              && c.damage <= 0.35
              && c.blueFlagTimer <= 0
              && ds >= 10.0 && ds <= 20.0
              && obs.slipstream > 0.25
              && canPassLeft && canPassRight
              && !alreadyCanHold
            ) {
              if (c.feintTimer <= 0 && c.feintCooldown <= 0) {
                c.feintSide = -passSign;
                c.feintTimer = 0.42;
                c.feintCooldown = 14.0;
              }
              if (c.feintTimer > 0 || c.feintCooldown > 11.5) {
                obs.hasFeintTarget = true;
                obs.feintTargetLat = clamp(otherLat + c.feintSide * 0.85, -maxLat, maxLat);
                obs.feintSwitchLat = clamp(otherLat - c.feintSide * (minGapLat + 0.40), -maxLat, maxLat);
              }
            }
            const effDraft = clamp(c.profile.draftingAffinity + (c.tactic === "draft" ? 0.15 : 0), 0.25, 1.0);
            const pullOutDist = clamp(
              11.0 + effDraft * 6.5 + Math.max(0, closing) * 1.35 + (otherSpinning ? 14 : 0),
              11.0,
              34.0,
            );
            if (ds < obs.overtakePriority) {
              obs.overtakePriority = ds;
              if (ds < pullOutDist || alreadyCanHold || otherSpinning || otherV < 12) {
                obs.overtakeLat = passLat;
                obs.hasOvertake = true;
              } else if (effDraft > 0.55 && !lap1Pack) {
                obs.overtakeLat = clamp(otherLat, -maxLat, maxLat); // tuck into slipstream cleanly
                obs.hasOvertake = true;
              }
            }
          } else if ((c.profile.draftingAffinity + (c.tactic === "draft" ? 0.15 : 0)) > 0.45 && !lap1Pack && ds < obs.overtakePriority) {
            // Both lanes blocked by multi-car pack ahead — hold clean tow and wait for daylight!
            obs.overtakePriority = ds;
            obs.overtakeLat = clamp(otherLat, -maxLat, maxLat);
            obs.hasOvertake = true;
          }
        }
      }
      return;
    }

    // Disciplined speed-scaled single-move inside line defense (disabled on overlap, damage > 0.35, or blue flag!)
    const defTailRange = 14.0 + c.v * 0.28;
    const defThresh = c.tactic === "defend" ? 0.36 : 0.50;
    if (
      ds < -5.2 && ds > -defTailRange
      && effDef > defThresh
      && !c.defendUsedOnStraight
      && c.defendTimer <= 0
      && c.damage <= 0.35
      && c.blueFlagTimer <= 0
      && !lap1Pack
      && !inBrakingZone60m
      && Math.abs(sample.kappa) < 0.012
      && c.brake < 0.15
    ) {
      const defLookSteps = Math.min(44, Math.max(14, Math.round((22 + c.v * 0.72) / this.geom.avgStep)));
      const upcomingK = this.geom.kappa[(sample.idx + defLookSteps) % this.geom.S];
      if (Math.abs(upcomingK) > 0.012 && (otherV - c.v) > 0.8) {
        // Inside of right turn (upcomingK > 0) is -1 (driver RIGHT); inside of left turn (upcomingK < 0) is +1 (driver LEFT)!
        obs.defendTrigger = true;
        obs.defendInsideSign = upcomingK > 0 ? -1 : 1;
      }
    }
  }

  _updateCarWorldPos(c, sample) {
    const wx = sample.cx + sample.sx * c.lat;
    const wz = sample.cz + sample.sz * c.lat;
    const gy = this.sampleGroundHeight ? this.sampleGroundHeight(wx, wz) : (sample.cy + sample.sy * c.lat);
    c.pos[0] = wx;
    c.pos[1] = Number.isFinite(gy) ? gy : (sample.cy + sample.sy * c.lat);
    c.pos[2] = wz;
    const headingYaw = Math.atan2(sample.tx, sample.tz) + Math.atan2(c.vLat, Math.max(8, c.v)) * 0.65 + c.slipYaw;
    c.yaw = headingYaw;
    c.vel[0] = sample.tx * c.v + sample.sx * c.vLat;
    c.vel[1] = 0;
    c.vel[2] = sample.tz * c.v + sample.sz * c.vLat;
  }

  _resolveCarCollisions(playerSim, playerState) {
    const px = playerState.pos[0], py = playerState.pos[1], pz = playerState.pos[2];
    const pvx = playerState.linVel[0], pvz = playerState.linVel[2];
    const q = playerState.quat;
    const pFx = 2 * (q[0] * q[2] + q[3] * q[1]);
    const pFz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
    const pRx = 1 - 2 * (q[1] * q[1] + q[2] * q[2]);
    const pRz = 2 * (q[0] * q[2] - q[3] * q[1]);

    // Player <-> AI car contacts (skip pitting AI cars so pit entry/lane stays cleanly ghosted)
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.pitPhase !== "track" || c.wreck === WRECK_REMOVED || c.wreckPosed) continue;
      const dx = px - c.pos[0];
      const dz = pz - c.pos[2];
      if (dx * dx + dz * dz > 26) continue; // fast broad-phase (5.1 m radius)

      // Express relative displacement in player's local XZ frame for tight OBB overlap
      const locX = dx * pRx + dz * pRz;
      const locZ = dx * pFx + dz * pFz;
      const penX = CAR_HALF_W * 2.02 - Math.abs(locX);
      const penZ = CAR_HALF_L * 1.98 - Math.abs(locZ);
      if (penX <= 0 || penZ <= 0) continue;

      // Minimum translation axis normal pointing FROM AI car INTO player car
      let nx, nz, pen;
      if (penX < penZ) {
        const sgn = locX >= 0 ? 1 : -1;
        nx = pRx * sgn;
        nz = pRz * sgn;
        pen = penX;
      } else {
        const sgn = locZ >= 0 ? 1 : -1;
        nx = pFx * sgn;
        nz = pFz * sgn;
        pen = penZ;
      }

      // Relative closing speed along separation normal (> 0 = approaching)
      const rvx = c.vel[0] - pvx;
      const rvz = c.vel[2] - pvz;
      const closing = Math.max(0, rvx * nx + rvz * nz);

      // Gentle position separation on the AI car so hulls never visually interpenetrate
      const sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
      const sepLat = -(nx * sample.sx + nz * sample.sz) * (pen * 0.65 + 0.04);
      const sepLon = -(nx * sample.tx + nz * sample.tz) * (pen * 0.55);
      c.lat = clamp(c.lat + sepLat, -(sample.width * 0.5 + 3.5), sample.width * 0.5 + 3.5);
      c.s = wrapS(c.s + sepLon, this.geom.totalLen);
      c.totalDist += sepLon;

      if (this.contactCooldowns[i] > 0) continue;
      const effApproach = Math.max(closing, pen * 6.5);
      if (effApproach < 0.35) continue;

      // Reduced mass m_eff = m/2; light rub restitution 0.28, firmer shunt 0.38
      const mEff = CAR_MASS * 0.5;
      const restitution = effApproach < 4.6 ? 0.26 : 0.36;
      const impulseMag = clamp(mEff * (1 + restitution) * effApproach, 260, 14500);

      const hitX = 0.5 * (px + c.pos[0]);
      const hitY = Math.max(py, c.pos[1] + 0.45);
      const hitZ = 0.5 * (pz + c.pos[2]);

      // Apply symmetric real Box3D impulse + tuned wheel-to-wheel damage to PLAYER!
      playerSim?.applyCarContact?.(hitX, hitY, hitZ, nx, 0, nz, effApproach, impulseMag, i + 1);

      // Symmetric momentum reaction & tuned damage on the AI car!
      const dvAi = impulseMag / CAR_MASS;
      const dLatAi = -(nx * sample.sx + nz * sample.sz) * dvAi;
      const dLonAi = -(nx * sample.tx + nz * sample.tz) * dvAi;
      c.vLat = clamp(c.vLat + dLatAi * 0.85, -8, 8);
      c.v = Math.max(0, c.v + dLonAi * 0.82);

      // Light bumps (< 4.6 m/s) cause ZERO damage & mild wobble; real shunts cause realistic damage/spin!
      if (effApproach >= 4.6) {
        const dmgAdd = clamp((effApproach - 4.6) * 0.042, 0.03, 0.42);
        c.damage = clamp(c.damage + dmgAdd, 0, 1);
        c.slipYaw = clamp(c.slipYaw + (dLatAi >= 0 ? 0.14 : -0.14) * clamp(effApproach / 8, 0.4, 1.5), -0.65, 0.65);
        const nowSec = this.raceElapsedMs * 0.001;
        if (effApproach >= 9.6) {
          c.spinTimer = clamp(0.9 + (effApproach - 9.6) * 0.14, 0.9, 2.4);
          c.spinVelYaw = (dLatAi >= 0 ? 1 : -1) * clamp(2.8 + effApproach * 0.18, 2.5, 5.4);
          this._recordHeavyIncident(i, nowSec);
          this._recordHeavyIncident(-1, nowSec);
          if (effApproach >= RETIRE_APPROACH || c.damage > RETIRE_DAMAGE) {
            this._retire(c, i, clamp(0.55 + effApproach * 0.024, 0.8, 1.25), -nx, -nz, dLatAi);
          }
          if (c.retired) c.spinTimer = 0;
        } else if (dmgAdd >= 0.12) {
          this._recordHeavyIncident(i, nowSec);
        }
      } else {
        c.slipYaw = clamp(c.slipYaw + (dLatAi >= 0 ? 0.04 : -0.04), -0.16, 0.16);
      }

      // Post-contact caution memory: immediately back off & preserve the car for 14 s!
      c.incidentCaution = Math.max(c.incidentCaution, 0.25);

      this.contactCooldowns[i] = 0.14;
      this.lapContacts++;
      this.totalContacts++;
      this.onCarContact?.({
        worldPos: [hitX, hitY, hitZ],
        normal: [nx, 0, nz],
        approachSpeed: effApproach,
        impulse: impulseMag,
        index: i,
        retired: c.retired,
        rival: c.profile,
        lightRub: effApproach < 4.6,
      });
    }

    // AI <-> AI clean separation & realistic wheel-to-wheel bump exchange (skip pitting cars!)
    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i];
      if (a.pitPhase !== "track" || a.wreck === WRECK_REMOVED || a.wreckPosed) continue;
      for (let j = i + 1; j < this.cars.length; j++) {
        const b = this.cars[j];
        if (b.pitPhase !== "track" || b.wreck === WRECK_REMOVED || b.wreckPosed) continue;
        const ds = signedDeltaS(a.s, b.s, this.geom.totalLen);
        if (Math.abs(ds) > 4.5) continue;
        const dLat = b.lat - a.lat;
        if (Math.abs(dLat) > 1.98) continue;
        const penLat = 1.98 - Math.abs(dLat);
        const sgn = dLat >= 0 ? 1 : -1;
        const push = Math.min(penLat * 0.52, 0.02); // at most 8 m/s, so nobody jumps sideways
        a.lat -= sgn * push;
        b.lat += sgn * push;
        const avgVLat = 0.5 * (a.vLat + b.vLat);
        a.vLat = avgVLat - sgn * 0.45;
        b.vLat = avgVLat + sgn * 0.45;
        a.incidentCaution = Math.max(a.incidentCaution, 0.25);
        b.incidentCaution = Math.max(b.incidentCaution, 0.25);
        const relV = Math.abs(a.v - b.v);
        if (relV > 5.5) {
          const avgV = 0.5 * (a.v + b.v);
          a.v = avgV * 0.95;
          b.v = avgV * 0.95;
          a.damage = clamp(a.damage + 0.06, 0, 1);
          b.damage = clamp(b.damage + 0.06, 0, 1);
          if (relV > 8.5 || a.damage > 0.25 || b.damage > 0.25) {
            const nowSec = this.raceElapsedMs * 0.001;
            this._recordHeavyIncident(i, nowSec);
            this._recordHeavyIncident(j, nowSec);
          }
          const sev = clamp(0.55 + relV * 0.024, 0.8, 1.2);
          if (relV >= RETIRE_APPROACH || a.damage > RETIRE_DAMAGE) this._retire(a, i, sev, 0, 0, -sgn * relV * 0.2);
          if (relV >= RETIRE_APPROACH || b.damage > RETIRE_DAMAGE) this._retire(b, j, sev, 0, 0, sgn * relV * 0.2);
        }
      }
    }
  }

  /** Local + async Cloudflare Workers AI adaptive update at lap completion (zero stutter!). */
  _triggerAdaptiveUpdate(completedLap, playerLapMs) {
    if (completedLap <= this.lastAdaptLap) return;
    this.lastAdaptLap = completedLap;
    const standings = this.getStandings();
    const playerRow = standings.find((r) => r.isPlayer);
    const playerPos = playerRow?.pos ?? 1;
    // When player leads P1, measure lead ahead of P2 (negative leaderGapSec = player ahead of P2)
    // so adaptive P1 catch-up & Workers AI strategist actually engage!
    const p2Row = standings[1] ?? null;
    const p2GapSec = playerPos === 1 && p2Row
      ? Math.max(0, this._timeGapSec(this.playerTotalDist, p2Row.totalDist))
      : 0;
    const leaderGapSec = playerPos === 1
      ? -p2GapSec
      : Math.max(0, this._timeGapSec(standings[0]?.totalDist ?? this.playerTotalDist, this.playerTotalDist));
    const refMs = this.wet ? this.geom.refWetMs : this.geom.refDryMs;

    // Pure pace-matched local adaptation anchored to playerPaceEma vs adaptiveBaseSkill
    // (zero artificial gap rubber-banding, clamped <= 0.025/lap)
    let localSkillDelta = 0;
    if (this.settings.skillMode === "adaptive") {
      const targetOffset = clamp(this.playerPaceEma - this.adaptiveBaseSkill, -0.22, 0.16);
      localSkillDelta = clamp(targetOffset - this.adaptiveSkillOffset, -0.025, 0.025);
      this.adaptiveSkillOffset = clamp(this.adaptiveSkillOffset + localSkillDelta, -0.22, 0.16);
    }

    // Async Cloudflare Workers AI tactical strategist & Race Engineer radio callout!
    const lapContactsSnapshot = this.lapContacts;
    const payload = {
      lap: completedLap,
      totalLaps: this.totalLaps,
      skillMode: this.settings.skillMode,
      currentSkillBase: +(this.adaptiveBaseSkill + this.adaptiveSkillOffset).toFixed(3),
      playerPos,
      totalCars: this.cars.length + 1,
      playerLapMs,
      referenceLapMs: refMs,
      leaderGapSec: +leaderGapSec.toFixed(2),
      p2GapSec: +p2GapSec.toFixed(2),
      offTrackCount: Math.round(this.lapOffTracks),
      contactCount: lapContactsSnapshot,
      wet: this.wet,
      rivals: this.cars.map((c) => ({
        id: c.profile.id,
        code: c.profile.code,
        pos: c.racePos,
        gapToPlayerSec: +this._timeGapSec(c.totalDist, this.playerTotalDist).toFixed(2),
        skill: c.profile.skill,
        aggression: c.profile.aggression,
        style: c.profile.style,
        damage: +c.damage.toFixed(2),
      })),
    };
    this.lapOffTracks = 0;
    this.lapContacts = 0;

    fetchAIAdapt(payload).then((res) => {
      if (!this.active) return;
      if (!res) {
        // Deterministic local fallback for offline/practice: assign active tactics + crisp post-lap radio
        const lateRace = this.totalLaps > 1 && completedLap >= this.totalLaps - 1;
        for (let i = 0; i < this.cars.length; i++) {
          const car = this.cars[i];
          const gapToPlayer = this._timeGapSec(car.totalDist, this.playerTotalDist);
          if (car.damage > 0.35) {
            car.tactic = "conserve";
          } else if (gapToPlayer > 0 && gapToPlayer < 1.3) {
            car.tactic = (car.profile.style === "defensive" || lateRace) ? "defend" : "push";
          } else if (gapToPlayer < 0 && gapToPlayer > -1.4) {
            car.tactic = (car.profile.style === "late_braker" || car.profile.style === "charger") ? "push" : "draft";
          } else if (lateRace) {
            car.tactic = "push";
          } else {
            car.tactic = "hold";
          }
        }
        const lapsRem = Math.max(0, this.totalLaps - completedLap);
        // The final-lap call is made once by the spotter poll (final_lap); don't stack a second
        // "final lap" message on top of it when this fallback resolves before/after that poll.
        const finalLapCalled = lapsRem === 1 && (this._spotterFinalLapSent || this._spotterFinalLapPending);
        let fallbackRadio;
        if (finalLapCalled) {
          return;
        } else if (lapsRem === 1 && playerPos === 1) {
          fallbackRadio = this._line(LINE_FINAL_LEAD, FINAL_LAP_LEAD_LINES);
        } else if (lapsRem === 1 && playerPos <= 3) {
          fallbackRadio = this._line(LINE_FINAL_PODIUM, FINAL_LAP_PODIUM_LINES);
        } else if (lapContactsSnapshot > 0) {
          fallbackRadio = this._line(LINE_CONTACT, CONTACT_LINES);
        } else if (localSkillDelta > 0.010) {
          // Player clearly quicker than last lap: praise the lap, never reveal AI difficulty mechanics.
          fallbackRadio = this._line(LINE_GOOD_LAP, GOOD_LAP_LINES);
        } else if (localSkillDelta < -0.010) {
          fallbackRadio = this._line(LINE_SCRUFFY_LAP, SCRUFFY_LAP_LINES);
        } else if (playerPos === 1) {
          const gap = p2GapSec.toFixed(1);
          fallbackRadio = (this._line(LINE_LEADING, TWO_VARIANTS) === 0)
            ? `Gap to P2 is ${gap}. ${lapsRem} to go, look after the fronts.`
            : `You're leading by ${gap}. ${lapsRem} laps left, keep it tidy.`;
        } else {
          const gap = leaderGapSec.toFixed(1);
          fallbackRadio = (this._line(LINE_CHASING, TWO_VARIANTS) === 0)
            ? `P${playerPos}, ${gap} to the leader. Keep chipping away.`
            : `P${playerPos}. Gap to the lead is ${gap} — clean laps, it'll come.`;
        }
        this.onRadio?.(fallbackRadio, "local-offline-fallback");
        return;
      }
      if (this.settings.skillMode === "adaptive" && Number.isFinite(res.targetSkillDelta)) {
        this.adaptiveSkillOffset = clamp(this.adaptiveSkillOffset + res.targetSkillDelta * 0.5, -0.22, 0.16);
      }
      if (Array.isArray(res.rivalAdjustments)) {
        for (const adj of res.rivalAdjustments) {
          const car = this.cars.find((c) => c.profile.id === adj.id);
          if (!car) continue;
          car.tactic = adj.tactic || car.tactic;
          car.skillBonus = clamp(car.skillBonus + (Number(adj.skillDelta) || 0) * 0.5, -0.06, 0.06);
          car.aggressionBonus = clamp(car.aggressionBonus + (Number(adj.aggressionDelta) || 0), -0.15, 0.15);
          car.defensiveBonus = clamp(car.defensiveBonus + (Number(adj.defensiveDelta) || 0), -0.15, 0.18);
        }
      }
      if (res.radioMessage) {
        this.onRadio?.(res.radioMessage, res.source);
      }
    }).catch(() => {});
  }

  /**
   * Sync all AI car 3D transforms, wheel rotation, distance/frustum-LOD telemetry lights, and return audio/minimap snapshots.
   * Zero per-frame heap allocations; supports optional active-camera position/right/velocity/forward for accurate
   * chase/T-cam/TV-camera spatial audio panning, Doppler & frustum telemetry LOD!
   */
  syncVisuals(dtSec, playerPos, playerQuat, playerVel, timeSec, headlightIntensity = 0, camPos = null, camRight = null, camVel = null, camForward = null) {
    if (!this.active) return this._syncInactiveOut;

    // Cached zero-GC standings refresh also updates c.racePos & c.gapSec directly on every AI car
    this.getStandings();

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
    let nearestCount = 0;

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.wreck === WRECK_REMOVED) { // taken away: nothing to see, to hear or to find on the map
        if (c.mesh) c.mesh.visible = false;
        continue;
      }
      const dx = c.pos[0] - lx;
      const dy = useCam3D ? (c.pos[1] - ly) : 0;
      const dz = c.pos[2] - lz;
      const dist = useCam3D ? Math.hypot(dx, dy, dz) : Math.hypot(dx, dz);
      const behindCam = hasCamFwd && dist > 16 && ((dx * fX + dy * fY + dz * fZ) / dist) < -0.25;

      this._syncCarVisual(c, dtSec, timeSec, headlightIntensity, dist, behindCam);

      const dot = this._minimapPool[i];
      if (dot) {
        dot.pos = c.pos;
        dot.hexCss = c.hexCss;
        dot.code = c.profile.code;
        dots.push(dot);
      }

      const tagSprite = c.mesh?.userData?.tagSprite;
      if (tagSprite?.material) {
        tagSprite.material.opacity = dist < 4.5 ? 0.0 : dist < 9.0 ? ((dist - 4.5) / 4.5) * 0.85 : dist > 75 ? 0.0 : 0.85;
      }

      const silent = c.retired && c.rpm < 500; // its engine is off
      if (!silent && dist < 120 && nearestCount < this._nearestPool.length) {
        const inv = dist > 0.2 ? 1 / dist : 0;
        const pan = clamp((dx * rX + dy * rY + dz * rZ) * inv, -0.95, 0.95);
        const relClosing = ((lvx - c.vel[0]) * dx + (lvy - c.vel[1]) * dy + (lvz - c.vel[2]) * dz) * inv;
        const doppler = clamp(343 / (343 - clamp(relClosing, -95, 95)), 0.72, 1.32);
        const slot = this._nearestPool[nearestCount++];
        slot.id = c.profile.id;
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
    if (nearest.length > 6) {
      nearest.length = 6;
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

  _syncCarVisual(c, dtSec, timeSec = 0, headlightIntensity = 0, dist = 0, behindCam = false) {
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
      const extraYaw = c.slipYaw + Math.atan2(c.vLat, Math.max(8, c.v)) * 0.55;
      _eTilt.set(c.pitch, extraYaw, c.roll, "YXZ");
    }
    _qTilt.setFromEuler(_eTilt);
    mesh.quaternion.copy(_qBase).multiply(_qTilt);
    mesh.position.set(c.pos[0], c.pos[1] + 0.30, c.pos[2]);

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
      mesh.userData.setWheelPose?.(c.steerRad, c.spinRad, c.brakeGlow, wetness, c.v);
    }

    const visKey = (c.brake > 0.2 ? 1 : 0)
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
      tel.brake = c.brake;
      tel.steerAngle = nearFull ? c.steerRad : 0;
      tel.rimAngle = nearFull ? c.steerRad * 2.4 : 0;
      tel.steer = nearFull ? clamp(c.steerRad / 0.52, -1, 1) : 0;
      tel.wetness = wetness;
      tel.drsOpen = drsFlag ? 1 : 0;
      tel.drs = drsFlag;
      tel.backfire = c.overrunPop;
      tel.latG = (nearFull && c.pitPhase === "track") ? clamp(-(c.v * c.v * sample.kappa) / 9.81, -3.2, 3.2) : 0;
      tel.lonG = nearFull ? clamp(c.ax / 9.81, -3.2, 3.2) : 0;
      tel.cameraMode = "chase";
      tel.timeSec = tNow + c.rainLightPhase;
      mesh.userData.updateTelemetry?.(tel);
      mesh.userData.setHeadlights?.(headlightIntensity);
    }
    mesh.userData.tagSprite?.userData?.redraw?.(c.racePos, c.profile.code);
  }

  /**
   * Zero-GC iRacing-style proximity & race-event spotter poll.
   * Returns a pre-allocated `{ code, message, text, priority, timeSec }` event or `null`.
   */
  pollSpotterEvent(timeSec) {
    if (!this.active || this.phase !== "racing") return null;
    const t = Number.isFinite(timeSec) ? timeSec : this.raceElapsedMs * 0.001;
    const spot = this.spotterState;
    const sinceAny = t - this._spotterLastAnyTime;

    let code = "";
    let msg = "";
    let priority = 0;

    if (this._spotterFinalLapPending && !this._spotterFinalLapSent) {
      this._spotterFinalLapPending = false;
      this._spotterFinalLapSent = true;
      code = "final_lap";
      msg = this._line(LINE_FINAL_LAP, FINAL_LAP_LINES);
      priority = 3;
    } else if (
      spot.threeWide
      && this._spotterLeftHold >= 0.08
      && this._spotterRightHold >= 0.08
      && !this._spotterAnnouncedThreeWide
      && (t - this._spotterLastThreeWide) >= 3.5
      && sinceAny >= 0.6
    ) {
      this._spotterAnnouncedThreeWide = true;
      this._spotterHadLeft = true;
      this._spotterHadRight = true;
      this._spotterLastThreeWide = t;
      code = "three_wide";
      msg = this._line(LINE_THREE_WIDE, THREE_WIDE_LINES);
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
    } else if (
      this._spotterHadLeft
      && !spot.carLeft
      && this._spotterLeftClearHold >= 0.22
      && sinceAny >= 0.7
    ) {
      this._spotterHadLeft = false;
      code = "clear_left";
      msg = this._line(LINE_CLEAR_LEFT, CLEAR_LEFT_LINES);
      priority = 2;
    } else if (
      this._spotterHadRight
      && !spot.carRight
      && this._spotterRightClearHold >= 0.22
      && sinceAny >= 0.7
    ) {
      this._spotterHadRight = false;
      code = "clear_right";
      msg = this._line(LINE_CLEAR_RIGHT, CLEAR_RIGHT_LINES);
      priority = 2;
    } else if (
      spot.carLeft
      && !spot.carRight
      && !this._spotterHadLeft
      && this._spotterLeftHold >= 0.11
      && (t - this._spotterLastLeft) >= 2.6
      && sinceAny >= 1.1
    ) {
      this._spotterHadLeft = true;
      this._spotterLastLeft = t;
      code = "car_left";
      msg = this._line(LINE_CAR_LEFT, CAR_LEFT_LINES);
      priority = 2;
    } else if (
      spot.carRight
      && !spot.carLeft
      && !this._spotterHadRight
      && this._spotterRightHold >= 0.11
      && (t - this._spotterLastRight) >= 2.6
      && sinceAny >= 1.1
    ) {
      this._spotterHadRight = true;
      this._spotterLastRight = t;
      code = "car_right";
      msg = this._line(LINE_CAR_RIGHT, CAR_RIGHT_LINES);
      priority = 2;
    } else if (
      spot.slipstreamTow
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
      slot.pos = c.pos;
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
    pRow.finished = this.phase === "finished" && !this.playerOut;
    pRow.retired = this.playerOut;
    pRow.finishTimeMs = this.playerFinishTimeMs;
    pRow.damage = 0;
    pRow.pos = 1;
    pRow.gapSec = 0;
    pRow.gridSlot = this.playerGridSlot;
    pRow.inPit = false;
    pRow.outLap = this.playerOutLapTimer > 0 && this.playerPitStops > 0;
    pRow.pitStops = this.playerPitStops;
    pRow.compound = this.wet ? "W" : this.playerCompound;
    pRow.bestLapMs = this.playerBestLapMs;
    pRow.drs = this.phase === "racing" && (this.playerDrsOpen || this.playerDrsEligible || this.playerDraftBest > 0.28);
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
      row.retired = c.retired;
      row.finishTimeMs = c.finishTimeMs;
      row.damage = c.damage;
      row.pos = 1;
      row.gapSec = 0;
      row.gridSlot = c.gridSlot;
      row.inPit = c.pitPhase !== "track";
      row.outLap = c.tireTempC < (this.wet ? 70 : 78) && c.pitStops > 0;
      row.pitStops = c.pitStops;
      row.compound = c.compound;
      row.bestLapMs = Number.isFinite(c.bestLapMs) ? c.bestLapMs : null;
      row.drs = c.drs;
      row.sectorStates[0] = c.sectorStates[0];
      row.sectorStates[1] = c.sectorStates[1];
      row.sectorStates[2] = c.sectorStates[2];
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
      rows.sort((a, b) => {
        if (a.finished && b.finished) return (a.finishTimeMs ?? 0) - (b.finishTimeMs ?? 0);
        if (a.finished !== b.finished) return a.finished ? -1 : 1;
        if (a.retired !== b.retired) return a.retired ? 1 : -1;
        return b.totalDist - a.totalDist;
      });
    }

    const leader = rows[0];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      r.pos = i + 1;
      if (i === 0 || r.retired) {
        r.gapSec = 0;
      } else if (this.phase === "qualifying") {
        const lMs = leader.bestLapMs;
        r.gapSec = (Number.isFinite(r.bestLapMs) && r.bestLapMs > 0 && Number.isFinite(lMs) && lMs > 0)
          ? Math.max(0, (r.bestLapMs - lMs) / 1000)
          : 0;
      } else if (r.finished && leader.finished) {
        r.gapSec = Math.max(0, ((r.finishTimeMs ?? 0) - (leader.finishTimeMs ?? 0)) / 1000);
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
