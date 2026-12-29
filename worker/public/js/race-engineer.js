// The race engineer and the spotter on the radio.
//
//   - Controlled by the saved radio mode, including separate text and spotter choices.
//   - Five levels of importance: spotter, flags, pits and safety, race, pace.
//   - Says a thing once. Advice about the driving comes back after 90 s at the earliest, and only when it has got worse.
//     Every frequent topic has four wordings, and at most two calls in 45 s are not urgent.
//   - Event codes select local recordings. Exact dynamic answers can use browser speech.
//   - No objects are made in update(), which runs every frame.

import { STOP_LAPS } from "./rival-pace.js";
import { gapReport, hotTyreReport, pitReport, seconds as stopTime, thermalReport, tyreReport } from "./radio-report.js";

/** Lines that must be heard at once: id -> [text, side]. Side: -1 left, 1 right, 0 middle. The ids are file names. */
export const URGENT_LINES = Object.freeze({
  car_left_1: ["Car left.", -1],
  car_left_2: ["Car left, car left.", -1],
  car_left_3: ["Left side, car alongside.", -1],
  car_left_4: ["Car on your left.", -1],
  car_right_1: ["Car right.", 1],
  car_right_2: ["Car right, car right.", 1],
  car_right_3: ["Right side, car alongside.", 1],
  car_right_4: ["Car on your right.", 1],
  clear_left_1: ["Clear left.", -1],
  clear_left_2: ["You're clear left.", -1],
  clear_left_3: ["Clear on the left.", -1],
  clear_left_4: ["Left is clear.", -1],
  clear_right_1: ["Clear right.", 1],
  clear_right_2: ["You're clear right.", 1],
  clear_right_3: ["Clear on the right.", 1],
  clear_right_4: ["Right is clear.", 1],
  three_wide_1: ["Three wide, three wide!", 0],
  three_wide_2: ["Cars on both sides. Hold your line.", 0],
  yellow_1: ["Yellow, yellow. Slow car ahead.", 0],
  yellow_2: ["Yellow flag ahead. Slow down, no passing.", 0],
  safety_car: ["Safety car. Slow down and hold your place.", 0],
  green_flag: ["Green flag. Go, go, go.", 0],
  red_flag: ["Red flag. Slow down and come back to the pits.", 0],
  final_lap: ["Final lap. Bring it home.", 0],
});
const CLIP_OF = new Map(Object.entries(URGENT_LINES).map(([id, line]) => [line[0], id]));
/** Id of the sound clip that says exactly this, or "". */
export function clipIdFor(text) { return CLIP_OF.get(text) ?? ""; }

export const ENGINEER_PRIORITY = Object.freeze({
  // Backward-compatible 3-tier aliases
  COACHING: 1,
  TACTICAL: 2,
  CRITICAL: 3,
  // Unified 5-tier motorsport hierarchy: Spotter > VSC/Flag > Pit > Strategy > Pace
  PACE: 1,
  STRATEGY: 2,
  PIT: 3,
  VSC_FLAG: 4,
  FLAG: 4,
  SPOTTER: 5,
});

const CATEGORY_COOLDOWNS = Object.freeze({
  // Priority 5: Spotter (preempts all lower tiers immediately)
  three_wide: 3.5,
  car_left: 2.5,
  car_right: 2.5,
  clear_left: 2.0,
  clear_right: 2.0,

  // Priority 4: VSC / Race Control Flags
  vsc: 5.0,
  safety_car: 6.0,
  red_flag: 8.0,
  green_flag: 5.0,
  yellow_ahead: 12.0,
  blue_flag: 25.0,
  blue_flag_player: 25.0,

  // Priority 3: Pit / Critical Safety
  damage_box: 18.0,
  pit_speeding: 10.0,
  unsafe_hold: 4.0,
  final_lap: 25.0,
  jump_start: 8.0,
  ext_spotter: 2.0,
  ext_vsc_flag: 4.0,
  ext_pit: 4.5,

  // Priority 2: Strategy / Tactical Racecraft & Milestones
  purple_sector: 60.0,
  track_record: 20.0,
  drs_range: 75.0,
  pit_window: 120.0,
  ers_full: 90.0,
  defend_behind: 75.0,
  rival_lockup: 75.0,
  player_lockup: 90.0,
  pit_complete: 10.0,
  overtake: 12.0,
  radio_check: 2.0,
  ext_strategy: 6.0,

  // Priority 1: Pace / Stint & Thermal Coaching
  tires_ready: 90.0,
  tires_hot: 90.0,
  clean_air: 150.0,
  slipstream: 75.0,
  ext_pace: 8.0,
});

const FOCUSED = Object.freeze({ emotion: "focused" }), CALMING = Object.freeze({ emotion: "reassuring" });
const DEFAULT_COOLDOWN_SEC = 14.0;
const GLOBAL_COOLDOWN_SEC = 8;
const QUIET_SPAN_SEC = 45;      // at most two routine calls while driving
const HEAT_HOLD_SEC = 1.8;
const HOTTER_BY = 4;            // degrees by which tyres have to be hotter than at the last call before it is made again
const HIGH_PRIO_HOLD_SEC = 2.4;
const QUERY_DEBOUNCE_SEC = 0.30;
const VOICE_CACHE_MAX = 48;

function measuredPair(left, right, axle) {
  if (left === undefined && right === undefined) return Number.isFinite(axle) && axle > 0;
  return Number.isFinite(left) && left > 0 && Number.isFinite(right) && right > 0;
}

// Each tyre needs its own uninterrupted 1.8 s above the limit. A brief
// excursion cooling back through the limit needn't start a "getting hot"
// recording. Keep a strong warning even if the tyre is starting to cool.
function hotCorner(wheel, temp, top, dt) {
  // Compare with roughly a quarter second of recent temperatures. A
  // single noisy frame can otherwise look like a rise during a cool-down.
  const rising = !wheel.hold || temp >= wheel.recent;
  wheel.recent = wheel.hold ? wheel.recent + (temp - wheel.recent) * dt / (.25 + dt) : temp;
  wheel.temp = temp;
  wheel.hold = dt > 0 && temp > top ? wheel.hold + dt : 0;
  return wheel.hold >= HEAT_HOLD_SEC && (rising || temp > top + HOTTER_BY) && temp > wheel.said + HOTTER_BY;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Only full laps after the stop are available to recover its measured cost.
function stopBudget(ctx, cached) {
  const total = ctx?.totalLaps ?? cached?.totalLaps;
  const remaining = ctx?.lapsRemaining ?? (total - ctx?.playerLap + 1);
  const laps = Number.isFinite(remaining) ? Math.max(0, Math.floor(remaining) - 1) : null;
  const loss = ctx?.pitLossSec;
  const required = laps > 0 && Number.isFinite(loss) && loss > 0 ? loss / laps : null;
  const sprint = total > 0 && total < STOP_LAPS;
  return { laps, required, sprint };
}

const BOX_LINES = new Map([
  ["Softs", "box_soft"], ["Mediums", "box_medium"], ["Hards", "box_hard"], ["Full Wets", "box_wet"],
]);

// WheelContact stores these readings in kernel order as float32. Compare
// at the same precision so a reading on the threshold stays quiet.
const FLAT_LIMIT = Math.fround(0.15);
const CORNERS = ["right front", "left front", "right rear", "left rear"];
function flatSpotNote(ctx, cached) {
  if (ctx?.flatSpots === null) return ""; // no current reading, e.g. watching a replay
  if (!ctx?.flatSpots?.length) {
    const flat = Number.isFinite(ctx?.flatSpot) ? ctx.flatSpot : cached?.flatSpot;
    return flat > FLAT_LIMIT ? " One has a flat spot, expect some shaking." : "";
  }
  let count = 0, front = 0, corner = 0;
  for (let i = 0; i < 4; i++) {
    const flat = ctx.flatSpots[i];
    if ((ctx.partFlags & (1 << (10 + i))) || !Number.isFinite(flat) || flat <= FLAT_LIMIT) continue;
    count++;
    if (i < 2) front++;
    corner = i;
  }
  if (!count) return "";
  if (count === 1) return ` The ${CORNERS[corner]} has a flat spot. Expect some shaking.`;
  const tyres = count === 2 && front !== 1 ? (front ? "Both front" : "Both rear") : count;
  return ` ${tyres} tyres have flat spots. Expect some shaking.`;
}

function normalizeCompoundLabel(raw, wet = false) {
  if (typeof raw === "string" && raw.trim()) {
    const k = raw.trim().toLowerCase();
    if (k === "soft" || k === "softs" || k === "s" || k === "c5" || k === "c4") return "Softs";
    if (k === "medium" || k === "mediums" || k === "m" || k === "c3") return "Mediums";
    if (k === "hard" || k === "hards" || k === "h" || k === "c2" || k === "c1") return "Hards";
    if (k === "inter" || k === "inters" || k === "intermediate" || k === "intermediates" || k === "i") return "Inters";
    if (k === "wet" || k === "wets" || k === "full wet" || k === "full wets" || k === "w") return "Full Wets";
    return raw.trim();
  }
  return wet ? "Inters" : "Softs";
}

function resolvePriorityValue(priority, source = "", text = "") {
  if (typeof priority === "number" && Number.isFinite(priority)) {
    return clamp(Math.round(priority), 1, 5);
  }
  if (typeof priority === "string" && priority.trim()) {
    const p = priority.trim().toLowerCase();
    if (p === "spotter") return ENGINEER_PRIORITY.SPOTTER;
    if (p === "vsc" || p === "flag" || p === "vsc_flag" || p === "safety_car" || p === "yellow" || p === "red") {
      return ENGINEER_PRIORITY.VSC_FLAG;
    }
    if (p === "pit" || p === "box" || p === "critical" || p === "pit-control" || p === "pit-crew") {
      return ENGINEER_PRIORITY.PIT;
    }
    if (p === "strategy" || p === "tactical") return ENGINEER_PRIORITY.STRATEGY;
    if (p === "pace" || p === "coaching") return ENGINEER_PRIORITY.PACE;
  }
  const src = typeof source === "string" ? source.toLowerCase() : "";
  const msg = typeof text === "string" ? text : "";
  if (src === "spotter") return ENGINEER_PRIORITY.SPOTTER;
  if (src === "vsc" || src === "flag" || src === "race-control"
      || /\b(vsc|safety car|red flag|yellow flag|blue flag|track clear)\b/i.test(msg)) {
    return ENGINEER_PRIORITY.VSC_FLAG;
  }
  if (src === "pit-control" || src === "pit-crew" || src === "pit"
      || /\b(boxing|box this lap|pit lane|undercut|overcut|pit window)\b/i.test(msg)) {
    return ENGINEER_PRIORITY.PIT;
  }
  if (src === "cloudflare-workers-ai" || src === "deterministic-fallback"
      || src === "local-offline-fallback" || src === "strategy" || src === "engineer") {
    return ENGINEER_PRIORITY.STRATEGY;
  }
  return ENGINEER_PRIORITY.PACE;
}

export function resolveCueEmotion(category, priority, source = "") {
  if (priority >= ENGINEER_PRIORITY.SPOTTER) {
    return category === "clear_left" || category === "clear_right" ? "reassuring" : "urgent";
  }
  if (priority === ENGINEER_PRIORITY.VSC_FLAG) {
    return category === "green_flag" ? "excited" : "urgent";
  }
  if (category === "unsafe_hold" || category === "damage_box" || category === "pit_speeding" || category === "jump_start") {
    return "urgent";
  }
  if (category === "track_record" || category === "purple_sector" || category === "overtake" || category === "final_lap") {
    return "excited";
  }
  if (category === "drs_range" || category === "defend_behind" || category === "rival_lockup"
      || category === "player_lockup" || category === "pit_confirm" || category === "query_pit" || category === "query_box") {
    return "focused";
  }
  if (category === "tires_ready" || category === "clean_air" || category === "stay_out" || category === "pit_complete" || category === "tires_hot") {
    return "reassuring";
  }
  if (source === "spotter") return "urgent";
  return "calm";
}

export function resolveCueRole(source = "", priority = 1) {
  const s = typeof source === "string" ? source.toLowerCase() : "";
  if (s === "spotter" || priority >= ENGINEER_PRIORITY.SPOTTER) return "spotter";
  if (s === "race-control" || s === "vsc" || s === "flag" || priority === ENGINEER_PRIORITY.VSC_FLAG) return "race-control";
  return "engineer";
}

// Copy the numbers and identities together. The standings pool is reused in place.
export function readRaceGaps(rows, out = {}) {
  const i = rows?.findIndex(row => row.isPlayer) ?? -1;
  const me = rows?.[i];
  const live = me && !me.retired && !me.finished && Number.isSafeInteger(me.pos) && me.pos > 0;
  const measured = live && Number.isFinite(me.gapSec) && me.gapSec >= 0;
  const a = measured && me.pos > 1 && rows[i - 1];
  const b = measured && rows[i + 1];
  const ahead = a && !a.retired && Number.isFinite(a.gapSec) && a.gapSec >= 0 && me.gapSec >= a.gapSec;
  const behind = b && !b.retired && Number.isFinite(b.gapSec) && b.gapSec >= me.gapSec;
  out.playerPos = live ? me.pos : 0;
  out.gapAheadSec = ahead ? me.gapSec - a.gapSec : NaN;
  out.gapBehindSec = behind ? b.gapSec - me.gapSec : NaN;
  out.aheadCode = ahead ? a.code || "" : "";
  out.behindCode = behind ? b.code || "" : "";
  out.aheadId = ahead ? a.id ?? null : null;
  out.behindId = behind ? b.id ?? null : null;
  return out;
}

/**
 * Zero-GC 3-Lap Rolling Pace & Gap Trend Tracker + Conversational Strategy Advisor.
 */
export class StrategyAdvisor {
  constructor() {
    this._laps = new Int32Array(3);
    this._ahead = new Float64Array(3);
    this._behind = new Float64Array(3);
    this._count = 0;
    this._head = 0;
    this._lastLap = -1;

    this._trend = {
      aheadDeltaPerLap: 0,
      behindDeltaPerLap: 0,
      dGapPerLap: 0,
      dGapAheadPerLap: 0,
      dGapBehindPerLap: 0,
      samplesAhead: 0,
      samplesBehind: 0,
      latestAheadSec: NaN,
      latestBehindSec: NaN,
      latestLap: -1,
    };

    this._rejoin = {
      pitLossSec: 18.5,
      rejoinPos: 1,
      aheadCode: "",
      aheadGapSec: NaN,
      behindCode: "",
      behindGapSec: NaN,
      undercut: false,
    };

    this.reset();
  }

  reset() {
    this._laps.fill(-1);
    this._ahead.fill(NaN);
    this._behind.fill(NaN);
    this._count = 0;
    this._head = 0;
    this._lastLap = -1;
    const tr = this._trend;
    tr.aheadDeltaPerLap = 0;
    tr.behindDeltaPerLap = 0;
    tr.dGapPerLap = 0;
    tr.dGapAheadPerLap = 0;
    tr.dGapBehindPerLap = 0;
    tr.samplesAhead = 0;
    tr.samplesBehind = 0;
    tr.latestAheadSec = NaN;
    tr.latestBehindSec = NaN;
    tr.latestLap = -1;
    tr.aheadId = tr.behindId = null;
  }

  recordLapGap(lapNum, aheadGapSec, behindGapSec, aheadId = null, behindId = null) {
    const lap = Number.isFinite(lapNum) ? (lapNum | 0) : (this._lastLap + 1);
    const aGap = (Number.isFinite(aheadGapSec) && aheadGapSec >= 0) ? aheadGapSec : NaN;
    const bGap = (Number.isFinite(behindGapSec) && behindGapSec >= 0) ? behindGapSec : NaN;
    // One rival can change while the other remains in place.
    const tr = this._trend;
    if (tr.aheadId !== aheadId) this._ahead.fill(NaN);
    if (tr.behindId !== behindId) this._behind.fill(NaN);
    tr.aheadId = aheadId;
    tr.behindId = behindId;

    let slot;
    if (this._count > 0 && lap === this._lastLap) {
      slot = (this._head + this._count - 1) % 3;
    } else if (this._count < 3) {
      slot = (this._head + this._count) % 3;
      this._count++;
    } else {
      slot = this._head;
      this._head = (this._head + 1) % 3;
    }
    this._laps[slot] = lap;
    this._ahead[slot] = aGap;
    this._behind[slot] = bGap;
    this._lastLap = lap;

    let firstALap = -1, firstAVal = NaN, lastALap = -1, lastAVal = NaN, nA = 0;
    let firstBLap = -1, firstBVal = NaN, lastBLap = -1, lastBVal = NaN, nB = 0;
    for (let k = 0; k < this._count; k++) {
      const idx = (this._head + k) % 3;
      const lp = this._laps[idx];
      const av = this._ahead[idx];
      const bv = this._behind[idx];
      if (Number.isFinite(av)) {
        if (nA === 0) { firstALap = lp; firstAVal = av; }
        lastALap = lp;
        lastAVal = av;
        nA++;
      }
      if (Number.isFinite(bv)) {
        if (nB === 0) { firstBLap = lp; firstBVal = bv; }
        lastBLap = lp;
        lastBVal = bv;
        nB++;
      }
    }

    const dAhead = nA >= 2 ? (lastAVal - firstAVal) / Math.max(1, lastALap - firstALap) : 0;
    const dBehind = nB >= 2 ? (lastBVal - firstBVal) / Math.max(1, lastBLap - firstBLap) : 0;

    tr.aheadDeltaPerLap = dAhead;
    tr.behindDeltaPerLap = dBehind;
    tr.dGapAheadPerLap = dAhead;
    tr.dGapBehindPerLap = dBehind;
    tr.dGapPerLap = nA >= 2 ? dAhead : (nB >= 2 ? dBehind : 0);
    tr.samplesAhead = nA;
    tr.samplesBehind = nB;
    tr.latestAheadSec = lastAVal;
    tr.latestBehindSec = lastBVal;
    tr.latestLap = lap;
    return tr;
  }

  getGapTrend() {
    return this._trend;
  }

  formatGapTrend(aheadLabel = "the car ahead", behindLabel = "the car behind") {
    const tr = this._trend;
    if (tr.samplesAhead >= 2 && Math.abs(tr.aheadDeltaPerLap) >= 0.05) {
      const rate = Math.abs(tr.aheadDeltaPerLap).toFixed(1);
      return tr.aheadDeltaPerLap < 0
        ? `you gain ${rate} seconds a lap on ${aheadLabel}`
        : `${aheadLabel} pulls away by ${rate} a lap`;
    }
    if (tr.samplesBehind >= 2 && Math.abs(tr.behindDeltaPerLap) >= 0.05) {
      const rate = Math.abs(tr.behindDeltaPerLap).toFixed(1);
      return tr.behindDeltaPerLap < 0
        ? `${behindLabel} is closing by ${rate} a lap`
        : `you gain ${rate} a lap on ${behindLabel}`;
    }
    return "";
  }

  projectPitRejoin(ctx = null, cached = null) {
    const out = this._rejoin;
    const pitLoss = Number.isFinite(ctx?.pitLossSec) && ctx.pitLossSec > 0 ? ctx.pitLossSec : 18.5;
    out.pitLossSec = pitLoss;
    out.rejoinPos = Number.isFinite(ctx?.rejoinPos) ? Math.max(1, ctx.rejoinPos | 0) : 0;
    out.aheadCode = typeof ctx?.rejoinAheadCode === "string" ? ctx.rejoinAheadCode : "";
    out.aheadGapSec = Number.isFinite(ctx?.rejoinAheadGapSec) ? Math.max(0, ctx.rejoinAheadGapSec) : NaN;
    out.behindCode = typeof ctx?.rejoinBehindCode === "string" ? ctx.rejoinBehindCode : "";
    out.behindGapSec = Number.isFinite(ctx?.rejoinBehindGapSec) ? Math.max(0, ctx.rejoinBehindGapSec) : NaN;

    const standings = Array.isArray(ctx?.standings) ? ctx.standings : null;
    if (standings && standings.length > 0 && (out.rejoinPos === 0 || !out.aheadCode)) {
      let playerGap = Number.isFinite(ctx?.gapToLeaderSec) ? ctx.gapToLeaderSec : NaN;
      if (!Number.isFinite(playerGap)) {
        for (let i = 0; i < standings.length; i++) {
          const row = standings[i];
          if (row && row.isPlayer) {
            playerGap = Number.isFinite(row.gapSec) ? row.gapSec : 0;
            break;
          }
        }
      }
      if (!Number.isFinite(playerGap)) playerGap = 0;
      const projGap = playerGap + pitLoss;
      let aheadCount = 0;
      let bestAheadDiff = Infinity;
      let bestAheadCode = "";
      let bestBehindDiff = Infinity;
      let bestBehindCode = "";
      for (let i = 0; i < standings.length; i++) {
        const row = standings[i];
        if (!row || row.isPlayer || row.retired || !Number.isFinite(row.gapSec)) continue;
        if (row.finished || row.inPit || row.pitPhase && row.pitPhase !== "track") {
          if (row.gapSec <= projGap) aheadCount++;
          continue;
        }
        if (row.gapSec <= projGap) {
          aheadCount++;
          const diff = projGap - row.gapSec;
          if (diff < bestAheadDiff) {
            bestAheadDiff = diff;
            bestAheadCode = row.code || `P${row.pos || aheadCount}`;
          }
        } else {
          const diff = row.gapSec - projGap;
          if (diff < bestBehindDiff) {
            bestBehindDiff = diff;
            bestBehindCode = row.code || `P${row.pos || (aheadCount + 2)}`;
          }
        }
      }
      if (out.rejoinPos === 0) out.rejoinPos = aheadCount + 1;
      if (!out.aheadCode && bestAheadCode) {
        out.aheadCode = bestAheadCode;
        out.aheadGapSec = bestAheadDiff;
      }
      if (!out.behindCode && bestBehindCode) {
        out.behindCode = bestBehindCode;
        out.behindGapSec = bestBehindDiff;
      }
    }
    if (out.rejoinPos === 0) {
      const basePos = Number.isFinite(ctx?.playerPos) ? ctx.playerPos : (cached?.playerPos || 1);
      out.rejoinPos = Math.max(1, basePos | 0);
    }
    // Nearby traffic can be a lap down. Proximity does not predict a pass.
    const budget = stopBudget(ctx, cached);
    out.undercut = ctx?.undercutAvailable === true && budget.required != null && !budget.sprint
      && ctx.freshTyreGainSec > budget.required && !ctx.neutral && ctx.canRepair !== false;
    return out;
  }

  formatGapQuery(ctx = null, cached = null) {
    const tr = this._trend;
    // A missing side on this snapshot cannot be filled from another car or lap.
    const timing = ctx?.inRace === false ? null : ctx ?? cached;
    const pos = Number.isSafeInteger(timing?.playerPos) && timing.playerPos > 0 ? timing.playerPos : 0;
    const gapAhead = timing?.gapAheadSec >= 0 ? timing.gapAheadSec : NaN;
    const gapBehind = timing?.gapBehindSec >= 0 ? timing.gapBehindSec : NaN;
    const aheadCode = timing?.aheadCode || (pos > 1 ? `P${pos - 1}` : "The car ahead");
    const behindCode = timing?.behindCode || (pos > 0 ? `P${pos + 1}` : "The car behind");
    const aheadTrend = tr.samplesAhead >= 2 && tr.aheadId != null && tr.aheadId === timing?.aheadId;
    const behindTrend = tr.samplesBehind >= 2 && tr.behindId != null && tr.behindId === timing?.behindId;

    if (pos === 1) {
      if (Number.isFinite(gapBehind)) {
        if (behindTrend && tr.behindDeltaPerLap <= -0.05) {
          return `You lead by ${gapBehind.toFixed(1)}, but ${behindCode} is ${Math.abs(tr.behindDeltaPerLap).toFixed(1)} a lap quicker.`;
        }
        if (behindTrend && tr.behindDeltaPerLap >= 0.05) {
          return `You lead ${behindCode} by ${gapBehind.toFixed(1)} and gain ${tr.behindDeltaPerLap.toFixed(1)} every lap.`;
        }
        return `You're first, ${gapBehind.toFixed(1)} ahead of ${behindCode}.`;
      }
      return "You're first. No live gap available.";
    }

    if (Number.isFinite(gapAhead)) {
      let line = !pos && !timing.aheadCode ? `Car ahead, ${gapAhead.toFixed(1)} seconds` : `${aheadCode} is ${gapAhead.toFixed(1)} ahead`;
      if (aheadTrend && tr.aheadDeltaPerLap <= -0.05) {
        line += `, you gain ${Math.abs(tr.aheadDeltaPerLap).toFixed(1)} a lap`;
      } else if (aheadTrend && tr.aheadDeltaPerLap >= 0.05) {
        line += `, and pulls away by ${tr.aheadDeltaPerLap.toFixed(1)} a lap`;
      }
      if (timing.drsActive) line += ". Straight mode active, go.";
      else if (timing.drsEligible) line += ". Straight mode is available.";
      else line += ".";

      // The driver asked for intervals. Include both readings in the text
      // even when the rear car is outside the automatic warning range.
      if (Number.isFinite(gapBehind)) {
        line += ` ${behindCode} is ${gapBehind.toFixed(1)} behind`;
        if (behindTrend && tr.behindDeltaPerLap <= -0.05) {
          line += ` and ${Math.abs(tr.behindDeltaPerLap).toFixed(1)} a lap quicker`;
        }
        line += ".";
      }
      return line;
    }

    if (Number.isFinite(gapBehind)) {
      if (!pos && !timing.behindCode) return `Car behind, ${gapBehind.toFixed(1)} seconds.`;
      return `${behindCode} is ${gapBehind.toFixed(1)} behind.`;
    }
    if (Number.isFinite(ctx?.deltaSec)) {
      const absD = Math.abs(ctx.deltaSec).toFixed(2);
      if (ctx.deltaSec < -0.02) return `You're ${absD} faster than your best lap right now.`;
      if (ctx.deltaSec > 0.02) return `You're ${absD} slower than your best lap right now.`;
      return "Right on your best lap.";
    }
    return "No live gap available.";
  }

  formatPitQuery(ctx = null, cached = null) {
    if (ctx?.inPit) return "You're in the pit lane. Watch the exit.";
    if (ctx?.totalLaps === 0) return "No race rejoin to predict.";
    if (!(ctx?.pitLossSec > 0)) return "We can't call the rejoin yet.";
    const r = this.projectPitRejoin(ctx, cached);
    const budget = stopBudget(ctx, cached);
    const cost = `A stop costs ${r.pitLossSec.toFixed(1)} seconds.`;
    const front = r.aheadCode && Number.isFinite(r.aheadGapSec) ? r.aheadGapSec : Infinity;
    const rear = r.behindCode && Number.isFinite(r.behindGapSec) ? r.behindGapSec : Infinity;
    const near = Math.min(front, rear);
    let place = ` Expected P${r.rejoinPos}.`;
    if (Number.isFinite(near)) {
      const where = front <= rear ? "behind " + r.aheadCode : "ahead of " + r.behindCode;
      place += ` You'd come out ${near.toFixed(1)} seconds ${where}.`;
      if (near <= 0.7) place += " Watch the traffic.";
    }
    if (budget.laps === 0) return cost + place + " Final lap. No time to recover a stop.";
    if (budget.sprint) return cost + place + " In a race this short, only stop for damage.";
    if (r.undercut && near > 0.7) return cost + place + " New tyres could win you the place.";
    return cost + place;
  }

  formatTiresQuery(ctx = null, cached = null) {
    const wet = Boolean(ctx?.wet ?? cached?.wet);
    const fTemp = Number.isFinite(ctx?.frontTireTemp)
      ? ctx.frontTireTemp
      : (Number.isFinite(ctx?.tireTempFL) && Number.isFinite(ctx?.tireTempFR)
        ? 0.5 * (ctx.tireTempFL + ctx.tireTempFR)
        : (cached?.frontTireTemp ?? 84));
    const rTemp = Number.isFinite(ctx?.rearTireTemp)
      ? ctx.rearTireTemp
      : (Number.isFinite(ctx?.tireTempRL) && Number.isFinite(ctx?.tireTempRR)
        ? 0.5 * (ctx.tireTempRL + ctx.tireTempRR)
        : (cached?.rearTireTemp ?? 84));
    const comp = normalizeCompoundLabel(ctx?.compound || ctx?.tireCompound || cached?.compound || (wet ? "Inters" : "Mediums"), wet);

    let lifePct = -1; // not known: then nothing is said about it
    if (Number.isFinite(ctx?.tireWear)) {
      lifePct = Math.round((1 - clamp(ctx.tireWear, 0, 1)) * 100);
    } else if (Number.isFinite(ctx?.tireLife)) {
      lifePct = Math.round(ctx.tireLife <= 1 ? clamp(ctx.tireLife, 0, 1) * 100 : clamp(ctx.tireLife, 0, 100));
    } else if (Number.isFinite(cached?.tireWear)) {
      lifePct = Math.round((1 - clamp(cached.tireWear, 0, 1)) * 100);
    }

    const hotThresh = wet ? 90 : 108;
    const tempRead = thermalReport(ctx, hotThresh)?.text ?? ((fTemp > hotThresh || rTemp > hotThresh)
      ? "too hot, go easier on them"
      : (fTemp < 68 && rTemp < 68)
        ? "still cold"
        : fTemp < 68 ? "fronts still cold" : rTemp < 68 ? "rears still cold" : "at a good temperature");
    const budget = stopBudget(ctx, cached);
    let wearRead = lifePct < 0 ? "" : ` ${lifePct}% left.`;
    if (lifePct >= 0 && lifePct <= 48) {
      if (budget.laps === 0 && ctx?.totalLaps > 0) wearRead += " Final lap. Look after them.";
      else if (lifePct <= 24) wearRead += " Go easy on them.";
      else if (!budget.sprint && budget.required != null && !ctx?.inPit && ctx?.canRepair !== false) {
        wearRead += ` A stop would cost us ${budget.required.toFixed(1)} seconds per lap to recover.`;
      }
    }

    const flatNote = flatSpotNote(ctx, cached);

    const fwDmg = Number.isFinite(ctx?.frontWingDamage) ? clamp(ctx.frontWingDamage, 0, 1) : (cached?.frontWingDamage ?? 0);
    const rwDmg = Number.isFinite(ctx?.rearWingDamage) ? clamp(ctx.rearWingDamage, 0, 1) : (cached?.rearWingDamage ?? 0);
    const bodyDmg = Number.isFinite(ctx?.damage) ? clamp(ctx.damage, 0, 1) : (cached?.damage ?? 0);
    let dmgNote = "";
    if (fwDmg >= 0.35) dmgNote = ctx?.canRepair === false || ctx?.inPit
      ? " The front wing is badly damaged." : " The front wing is badly damaged, come in for a new one.";
    else if (fwDmg >= 0.08) dmgNote = " The front wing has a small knock.";
    else if (rwDmg >= 0.12) dmgNote = " The rear wing is damaged, careful in fast corners.";
    else if (bodyDmg >= 0.15) dmgNote = " The car has some damage.";

    return `${comp}: ${Math.round(fTemp)} degrees front, ${Math.round(rTemp)} rear, ${tempRead}.${wearRead}${flatNote}${dmgNote}`;
  }

  formatBoxQuery(boxConfirmed, ctx = null, cached = null) {
    if (!boxConfirmed) {
      return "Understood, stay out.";
    }
    const wet = Boolean(ctx?.wet ?? cached?.wet);
    const comp = normalizeCompoundLabel(ctx?.nextCompound || ctx?.compound || cached?.compound, wet);
    let message = `Come in this lap. New ${comp.toLowerCase()} are ready.`;
    if (ctx?.repairSec > 0) {
      const job = ctx.wingSwapActive ? "Front wing change" : "Bodywork repair";
      message += ` ${job} required. That adds ${ctx.repairSec} seconds.`;
    }
    return message;
  }
}

function getSpeechSynth() {
  if (typeof window === "undefined") return null;
  const synth = window.speechSynthesis;
  if (!synth || typeof synth.speak !== "function" || typeof synth.cancel !== "function") return null;
  if (typeof SpeechSynthesisUtterance !== "function") return null;
  return synth;
}

export class RaceEngineerDirector {
  constructor({
    onRadio = null,
    onRadioClick = null,
    onRadioDuck = null,
    onBoxToggle = null,
    audio = null,
    voiceClips = null,
    enabled = false,
    voiceEnabled = false,
    ttsEndpoint = "/api/engineer/speak",
    fetchImpl = null,
    globalCooldownSec = GLOBAL_COOLDOWN_SEC,
  } = {}) {
    this.onRadio = onRadio;
    this.onRadioClick = onRadioClick;
    this.onRadioDuck = onRadioDuck;
    this.onBoxToggle = onBoxToggle;
    this.audio = audio || null;
    this.voiceClips = voiceClips || null;
    this.enabled = Boolean(enabled);
    this.voiceEnabled = Boolean(voiceEnabled);
    this.ttsEndpoint = typeof ttsEndpoint === "string" ? ttsEndpoint : "/api/engineer/speak";
    this._fetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    this.globalCooldownSec = Number.isFinite(globalCooldownSec) ? Math.max(0.5, globalCooldownSec) : GLOBAL_COOLDOWN_SEC;

    this.muted = false;
    this.still = false;
    this.strategy = new StrategyAdvisor();
    this._heat = Array.from({ length: 4 }, () => ({ hold: 0, temp: 0, recent: 0, said: 0 }));

    // Pre-allocated cooldown table & scratch output objects (zero GC on hot paths)
    this._catLastTime = Object.create(null);
    const keys = Object.keys(CATEGORY_COOLDOWNS);
    for (let i = 0; i < keys.length; i++) {
      this._catLastTime[keys[i]] = -999;
    }

    this._lastEvent = {
      category: "",
      code: "",
      topic: "",
      message: "",
      priority: 1,
      source: "engineer",
      emotion: "calm",
      role: "engineer",
      pan: 0,
      clipId: "",
      line: "",
      words: null,
      timeSec: 0,
      boxConfirmed: false,
      preview: false,
    };
    this._clickOpts = {
      code: "",
      source: "engineer",
      pan: 0,
    };
    this._cachedTel = {
      playerPos: 0,
      aheadCode: "",
      behindCode: "",
      gapAheadSec: NaN,
      gapBehindSec: NaN,
      drsEligible: false,
      drsActive: false,
      frontTireTemp: 82,
      rearTireTemp: 82,
      tireWear: NaN,
      compound: "",
      flatSpot: 0,
      frontWingDamage: 0,
      rearWingDamage: 0,
      damage: 0,
      wet: false,
      inRace: false,
      totalLaps: 0,
    };

    this._speechToken = 0;
    this._speaking = false;
    this._speakingPriority = 0;
    this._speakWatchdog = null;
    /** True between an opening squelch click/duck and its matching close (zero orphan close clicks). */
    this._radioOpen = false;
    this._spokeInEmit = false;
    this._cachedVoice = null;
    this._voiceResolved = false;
    this._activeAbort = null;
    this._voiceCache = new Map();
    this._ttsBackoffUntilMs = 0;
    this._lastTtsProvider = "";
    this._phraseSeq = 0;
    this._lockupCount = 0;

    this.reset();
  }

  get speaking() {
    return this._speaking;
  }

  get boxConfirmed() {
    return this._boxConfirmed;
  }

  get lastTtsProvider() {
    return this._lastTtsProvider;
  }

  setAudio(audio) {
    this.audio = audio || null;
  }

  setVoiceClips(clips) {
    this.voiceClips = clips || null;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this._damageHold = 0;
      for (const wheel of this._heat) wheel.hold = 0;
      this.cancelSpeech();
    }
    return this.enabled;
  }

  setBoxConfirmed(confirmed) {
    if (this._speaking && this._speakingOrder && this._boxConfirmed !== Boolean(confirmed)) this.cancelSpeech();
    this._boxConfirmed = Boolean(confirmed);
    return this._boxConfirmed;
  }

  recordLapGap(lapNum, aheadGapSec, behindGapSec, aheadId, behindId) {
    return this.strategy.recordLapGap(lapNum, aheadGapSec, behindGapSec, aheadId, behindId);
  }

  getGapTrend() {
    return this.strategy.getGapTrend();
  }

  _pickPhrase(variants) {
    const idx = (this._phraseSeq++) % variants.length;
    return variants[idx];
  }

  /** Which of four wordings is next for a topic: each topic goes round on its own. */
  _wording(topic) {
    const n = this._wordings[topic] ?? Math.floor(4 * Math.random()); // not the same words first in every race
    this._wordings[topic] = n + 1;
    return n & 3;
  }

  _hasRoutineSlot(category, t) {
    if (t - this._quietB >= QUIET_SPAN_SEC) return true;
    // Allow a heat warning when encouragement used one of the last two
    // slots. Keep the 8 s spacing and 90 s heat cooldown. Two tactical
    // calls still take precedence, and the warning itself occupies a slot.
    return category === "tires_hot" && (this._catLastTime.purple_sector >= this._quietB ||
      this._catLastTime.clean_air >= this._quietB);
  }

  /** May a call be made now? Asked before its text is put together. */
  _mayCall(category, priority, t) {
    return t - (this._catLastTime[category] ?? -999) >= (CATEGORY_COOLDOWNS[category] ?? DEFAULT_COOLDOWN_SEC)
      && t - this._lastEmitTime >= this.globalCooldownSec
      && (priority >= ENGINEER_PRIORITY.PIT || this._hasRoutineSlot(category, t));
  }

  reset() {
    const keys = Object.keys(this._catLastTime);
    for (let i = 0; i < keys.length; i++) {
      this._catLastTime[keys[i]] = -999;
    }
    this._lastEmitTime = -999;
    this._lastEmitPriority = 0;
    this._quietA = this._quietB = -999; // when the last call that was not urgent was made, and the one before it
    this._wordings ??= Object.create(null); // goes on from race to race
    this._lastQueryTime = -999;
    this._lastExternalText = "";
    this._lastExternalTime = -999;
    this._lastUpdateTime = -1;
    this._afterFlag = false;
    this._flagPlace = this._flagTime = 0;
    this._boxConfirmed = false;
    this._lockupCount = 0;
    this.strategy.reset();

    const ct = this._cachedTel;
    ct.playerPos = 0;
    ct.aheadCode = "";
    ct.behindCode = "";
    ct.gapAheadSec = NaN;
    ct.gapBehindSec = NaN;
    ct.drsEligible = false;
    ct.drsActive = false;
    ct.frontTireTemp = 82;
    ct.rearTireTemp = 82;
    ct.totalLaps = 0;
    ct.compound = "";
    ct.flatSpot = 0;
    ct.frontWingDamage = 0;
    ct.rearWingDamage = 0;
    ct.damage = 0;
    ct.wet = false;
    ct.inRace = false;

    this._resetTyres(false);
    this._cleanAirHold = 0;
    this._inTraffic = false;
    this._alongside = false;
    this._damageBoxLatched = false;
    this._damageHold = 0;
    this._unsafeHoldLatched = false;
    this._prevRivalLockCode = "";

    this.cancelSpeech();
  }

  _fireRadioClick(opening, opts) {
    if (this.onRadioClick) this.onRadioClick(opening, opts);
    else this.audio?.playRadioClick?.(opening, opts);
  }

  _fireRadioDuck(active) {
    if (this.onRadioDuck) this.onRadioDuck(active);
    else this.audio?.setRadioDuck?.(active);
  }

  _playRfChime(kind) {
    if (!this.enabled || !kind || this.muted || this.still || !this.audio) return;
    if (typeof this.audio.playRadioChime === "function") {
      this.audio.playRadioChime(kind);
      return;
    }
    const ctx = this.audio.ctx;
    const bus = this.audio.radioBus;
    if (!ctx || !bus || !this.audio.audible) return;
    if (typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") return;
    try {
      const t = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
      let dest = bus;
      let hp = null, lp = null;
      if (typeof ctx.createBiquadFilter === "function") {
        hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 350;
        lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 2900;
        hp.connect(lp).connect(bus);
        dest = hp;
      }
      const tones = kind === "vsc" || kind === "flag"
        ? [[1180, 0.00, 0.055], [880, 0.068, 0.055], [1180, 0.136, 0.070]]
        : kind === "drs"
          ? [[2120, 0.00, 0.032], [2580, 0.042, 0.042]]
          : kind === "stay_out"
            ? [[1480, 0.00, 0.038], [1120, 0.048, 0.048]]
            : [[1480, 0.00, 0.042], [1960, 0.054, 0.056]];
      let remaining = tones.length;
      for (let i = 0; i < tones.length; i++) {
        const [hz, off, dur] = tones[i];
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(hz, t + off);
        env.gain.setValueAtTime(0, t + off);
        env.gain.linearRampToValueAtTime(0.13, t + off + 0.003);
        env.gain.linearRampToValueAtTime(0, t + off + dur);
        osc.connect(env).connect(dest);
        osc.start(t + off);
        osc.stop(t + off + dur + 0.006);
        osc.onended = () => {
          osc.disconnect();
          env.disconnect();
          if (--remaining <= 0) {
            hp?.disconnect();
            lp?.disconnect();
          }
        };
      }
    } catch { /* guard minimal mock AudioContext */ }
  }

  _resolveTimeSec(timeSec) {
    if (Number.isFinite(timeSec)) return timeSec;
    if (this._lastUpdateTime >= 0) return this._lastUpdateTime;
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now() * 0.001;
    }
    return 0;
  }

  setVoiceEnabled(enabled) {
    this.voiceEnabled = Boolean(enabled);
    if (!this.voiceEnabled) this.cancelSpeech();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) { this._flagPlace = 0; this.cancelSpeech(); }
  }

  setStill(still) {
    if (still && !this.still) {
      this._flagPlace = 0;
      this._damageHold = 0;
      for (const wheel of this._heat) wheel.hold = 0;
      this.cancelSpeech();
    }
    this.still = Boolean(still);
  }

  /** Safely cancel any in-flight neural TTS fetch, Web Audio voice buffer, or speechSynthesis cue. */
  cancelSpeech() {
    if (this._speakWatchdog !== null) {
      clearTimeout(this._speakWatchdog);
      this._speakWatchdog = null;
    }
    if (this._activeAbort) {
      try { this._activeAbort.abort(); } catch { /* ignore */ }
      this._activeAbort = null;
    }
    this._speechToken++;
    const wasSpeaking = this._speaking;
    const wasOpen = this._radioOpen;
    this._speaking = false;
    this._speakingPriority = 0;
    this._radioOpen = false;
    this.audio?.stopRadioVoice?.();
    const synth = getSpeechSynth();
    if (synth) {
      try { synth.cancel(); } catch { /* ignore */ }
    }
    if (wasSpeaking || wasOpen) {
      this._fireRadioDuck(false);
    }
  }

  /** Friendly conversational radio check when player toggles the Race Engineer ON. */
  notifyEnabled(timeSec = null) {
    if (!this.enabled) return null;
    const t = this._resolveTimeSec(timeSec);
    return this.emit(
      "radio_check",
      "Radio check. How do you hear me?",
      ENGINEER_PRIORITY.STRATEGY,
      t,
      { bypassCooldown: true, source: "engineer", code: "radio_check", emotion: "reassuring", role: "engineer", preview: true },
    );
  }

  /**
   * Core zero-GC unified 5-tier radio event arbiter.
   * Completely silent (`null`) when `this.enabled === false`.
   */
  emit(category, message, priority = ENGINEER_PRIORITY.COACHING, timeSec = 0, opts = null) {
    if (!this.enabled || !category || !message) return null;
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    const prio = clamp(Math.round(Number.isFinite(priority) ? priority : 1), 1, 5);
    const bypassCooldown = Boolean(opts?.bypassCooldown);

    if (!bypassCooldown) {
      const catCd = CATEGORY_COOLDOWNS[category] ?? DEFAULT_COOLDOWN_SEC;
      const prevCatT = this._catLastTime[category];
      if (prevCatT !== undefined && (t - prevCatT) < catCd) {
        return null;
      }
    }

    const sinceLast = t - this._lastEmitTime;
    const managed = category === "unsafe_hold" || category === "race_control" || category === "final_lap" ||
      (opts?.source === "spotter" && prio >= ENGINEER_PRIORITY.FLAG);
    if (!managed &&
        this._lastEmitPriority >= ENGINEER_PRIORITY.SPOTTER && prio < ENGINEER_PRIORITY.SPOTTER && sinceLast < HIGH_PRIO_HOLD_SEC) {
      return null;
    }
    if (!bypassCooldown) {
      if (prio < 3 && (sinceLast < this.globalCooldownSec || !this._hasRoutineSlot(category, t))) {
        return null;
      }
      if (prio >= 3 && prio < this._lastEmitPriority && sinceLast < HIGH_PRIO_HOLD_SEC) {
        return null;
      }
    }

    this._catLastTime[category] = t;
    this._lastEmitTime = t;
    this._lastEmitPriority = prio;
    // The grid briefing still enforces spacing. Leave both in-race
    // slots free for traffic and car advice after the lights go out.
    if (prio < 3 && !bypassCooldown && category !== "grid_briefing") {
      this._quietB = this._quietA;
      this._quietA = t;
    }

    const pan = (opts && Number.isFinite(opts.pan))
      ? clamp(opts.pan, -0.9, 0.9)
      : (category === "car_left" || category === "clear_left" ? -0.82
        : category === "car_right" || category === "clear_right" ? 0.82 : 0);
    const isSpotCat = category === "three_wide" || category === "car_left" || category === "car_right"
      || category === "clear_left" || category === "clear_right" || category === "yellow_ahead"
      || category === "blue_flag";
    const source = (opts && typeof opts.source === "string" && opts.source)
      ? opts.source
      : (prio >= 3 && isSpotCat ? "spotter" : "engineer");
    const emotion = (opts && typeof opts.emotion === "string" && opts.emotion)
      ? opts.emotion
      : resolveCueEmotion(category, prio, source);
    const role = (opts && typeof opts.role === "string" && opts.role)
      ? opts.role
      : resolveCueRole(source, prio);

    const chimeKind = (opts && typeof opts.chime === "string")
      ? opts.chime
      : (prio === ENGINEER_PRIORITY.VSC_FLAG || category === "vsc" || category === "safety_car"
          || category === "yellow_ahead" || category === "red_flag" || category === "blue_flag")
        ? "vsc"
        : category === "drs_range"
          ? "drs"
          : (category === "damage_box" || category === "pit_confirm" || category === "query_box_on")
            ? "pit_confirm"
            : "";
    if (chimeKind && !this.voiceClips?.select) this._playRfChime(chimeKind);

    const ev = this._lastEvent;
    ev.category = category;
    ev.code = (opts && typeof opts.code === "string" && opts.code) ? opts.code : category;
    ev.topic = (opts && typeof opts.topic === "string") ? opts.topic : "";
    ev.message = message;
    ev.priority = prio;
    ev.source = source;
    ev.emotion = emotion;
    ev.role = role;
    ev.pan = pan;
    ev.clipId = clipIdFor(message);
    ev.line = opts?.line ?? "";
    ev.words = opts?.words ?? null;
    ev.timeSec = t;
    ev.boxConfirmed = this._boxConfirmed;
    // Explicit player-triggered preview (e.g. toggling the engineer ON from a menu) may speak while paused.
    ev.preview = Boolean(opts?.preview);

    this._spokeInEmit = false;
    const handled = this.onRadio?.(message, source, ev) === true;

    if (!handled && !this._spokeInEmit && this.voiceEnabled && !this.muted && (!this.still || ev.preview)) {
      this.speakCue(message, prio, ev);
    }

    return ev;
  }

  notifySteward(decision, timeSec = null) {
    // The launch and pit callbacks make their own radio calls. The penalty
    // still appears on screen and in the result and replay.
    if (decision?.who !== "player" || decision.reason === "jump_start" || decision.reason === "pit_speed") return null;
    return this.emitExternal(decision.text, "race-control", null, timeSec);
  }

  emitExternal(text, source = "engineer", priority = null, timeSec = null, opts = null) {
    if (!this.enabled || !text) return null;
    const msg = String(text).trim();
    if (!msg) return null;
    const t = this._resolveTimeSec(timeSec);
    if (msg === this._lastExternalText && (t - this._lastExternalTime) < 6.0) {
      return null;
    }
    const prio = resolvePriorityValue(priority, source, msg);
    const resolvedSrc = (typeof source === "string" && source) ? source : (prio === 5 ? "spotter" : prio === 4 ? "race-control" : prio === 3 ? "pit-control" : "engineer");
    const category = (opts && typeof opts.category === "string" && opts.category)
      ? opts.category
      : (prio >= 5 ? "ext_spotter"
        : prio === 4 ? "ext_vsc_flag"
          : prio === 3 ? "ext_pit"
            : prio === 2 ? "ext_strategy" : "ext_pace");

    const click = this._clickOpts;
    // A steward decision or a retirement can have flag priority. Only an
    // explicit event can say that there is a yellow ahead of this driver.
    click.code = (opts && typeof opts.code === "string" && opts.code)
      ? opts.code
      : (prio === 3 ? "pit-control" : resolvedSrc);
    click.source = resolvedSrc;
    click.pan = (opts && Number.isFinite(opts.pan)) ? clamp(opts.pan, -0.9, 0.9) : 0;
    click.topic = "";
    click.bypassCooldown = Boolean(opts?.bypassCooldown);
    click.chime = (opts && typeof opts.chime === "string")
      ? opts.chime
      : (prio === 4 ? "vsc" : prio === 3 ? "pit_confirm" : "");
    click.emotion = (opts && typeof opts.emotion === "string" && opts.emotion) ? opts.emotion : "";
    click.role = (opts && typeof opts.role === "string" && opts.role) ? opts.role : "";

    click.words = opts?.words ?? null;
    const ev = this.emit(category, msg, prio, t, click);
    click.words = null;
    if (ev) {
      this._lastExternalText = msg;
      this._lastExternalTime = t;
    }
    return ev;
  }

  query(topic, ctx = null, timeSec = null) {
    if (!this.enabled || !topic) return null;
    const raw = String(topic).trim().toLowerCase();
    const norm = raw === "tyres" || raw === "tire" || raw === "tyre" ? "tires"
      : raw === "gaps" ? "gap"
        : raw === "strategy" || raw === "rejoin" ? "pit"
          : raw;
    if (norm !== "gap" && norm !== "pit" && norm !== "tires" && norm !== "box") return null;

    const t = this._resolveTimeSec(timeSec);
    // An explicit order can be changed faster than ordinary radio queries.
    if (t - this._lastQueryTime < QUERY_DEBOUNCE_SEC && !(norm === "box" && typeof ctx?.box === "boolean")) return null;
    this._lastQueryTime = t;

    let msg = "";
    let prio = ENGINEER_PRIORITY.STRATEGY;
    let chime = "query";
    let code = `query_${norm}`;
    let line = "", words = null;
    let emotion = "calm";

    if (norm === "gap") {
      msg = this.strategy.formatGapQuery(ctx, this._cachedTel);
      words = gapReport(ctx, this.strategy.getGapTrend());
      const timing = ctx ?? this._cachedTel;
      const drsNow = timing.inRace !== false && Number.isFinite(timing.gapAheadSec) && timing.gapAheadSec >= 0 &&
        timing.playerPos !== 1 && (timing.drsActive || timing.drsEligible);
      chime = drsNow ? "drs" : "query";
      emotion = drsNow ? "focused" : "calm";
    } else if (norm === "pit") {
      msg = this.strategy.formatPitQuery(ctx, this._cachedTel);
      words = pitReport(ctx, stopBudget(ctx, this._cachedTel));
      prio = ENGINEER_PRIORITY.STRATEGY;
      chime = "query";
      emotion = "focused";
    } else if (norm === "tires") {
      msg = this.strategy.formatTiresQuery(ctx, this._cachedTel);
      words = tyreReport(ctx, this._cachedTel);
      chime = "query";
      emotion = "calm";
    } else if (ctx?.inPit || ctx?.canRepair === false) {
      if (this._speaking && this._speakingOrder) this.cancelSpeech();
      msg = ctx?.inPit ? "You're already in the pit lane." : "No pit service in this session.";
      code = "pit_unavailable";
    } else {
      const nextBox = (ctx && typeof ctx.box === "boolean") ? ctx.box : !this._boxConfirmed;
      this._boxConfirmed = nextBox;
      msg = this.strategy.formatBoxQuery(this._boxConfirmed, ctx, this._cachedTel);
      prio = ENGINEER_PRIORITY.PIT;
      chime = this._boxConfirmed ? "pit_confirm" : "stay_out";
      code = this._boxConfirmed ? "pit_confirm" : "stay_out";
      emotion = this._boxConfirmed ? "focused" : "reassuring";
      const wet = Boolean(ctx?.wet ?? this._cachedTel.wet);
      const compound = normalizeCompoundLabel(ctx?.nextCompound || ctx?.compound || this._cachedTel.compound, wet);
      // Only confirm a specific, explicitly planned tyre-only stop. A
      // repair, even with the same compound, needs its job and exact time.
      if (nextBox && ctx?.repairSec === 0 && !ctx.wingSwapActive &&
          typeof ctx.nextCompound === "string" && ctx.nextCompound.trim()) {
        line = BOX_LINES.get(compound) ?? "";
      }
      this.onBoxToggle?.(this._boxConfirmed, compound);
    }

    return this.emit(`query_${norm}`, msg, prio, t, {
      code, line, words, source: "engineer", pan: 0, topic: norm, bypassCooldown: true, chime, emotion, role: "engineer",
    });
  }

  /** Only the race manager can confirm a change of flag. Accident messages,
   * steward decisions and status captions sometimes share the same priority. */
  raceControl(code, race, message, timeSec) {
    if (!race?.active) return null;
    const valid = code === "red_flag" ? race.phase === "red" : race.phase === "racing" && (
      code === "green_flag" ? !race.vsc.active && !race.sc.on :
      code === "safety_car" ? race.sc.on && race.vsc.active :
      (code === "vsc" || code === "vsc_end") && !race.sc.on && race.vsc.active && !!race.vsc.ending === (code === "vsc_end")
    );
    if (!valid) return null;
    return this.emit("race_control", message, ENGINEER_PRIORITY.FLAG, timeSec,
      { source: "race-control", code, bypassCooldown: true, emotion: "urgent" });
  }

  // Do not let "clear" finish once another car has arrived. This gate runs
  // before the short arrival debounce in pollSpotterEvent.
  checkTraffic(spot) {
    // A leader can catch backmarkers despite a large gap to second.
    this._alongside = Boolean(spot.carLeft || spot.carRight || spot.clearPending);
    this._inTraffic = this._alongside || Boolean(spot.blueFlagAhead || spot.blueFlagFor || spot.slipstreamTow);
    if (!this._speaking) return;
    const code = this._speakingCode;
    if ((spot.carLeft && (code === "clear_left" || code === "clear_both")) ||
        (spot.carRight && (code === "clear_right" || code === "clear_both")) ||
        (code === "blue_flag" && !spot.blueFlagAhead) ||
        (code === "blue_flag_player" && !spot.blueFlagFor) ||
        (code === "clean_air" && this._inTraffic) ||
        (code === "slipstream" && !spot.slipstreamTow)) this.cancelSpeech();
  }

  submitSpotterEvent(spotEv, timeSec = null) {
    if (!this.enabled || !spotEv || !spotEv.code) return null;
    const t = Number.isFinite(timeSec) ? timeSec : (Number.isFinite(spotEv.timeSec) ? spotEv.timeSec : 0);
    const code = spotEv.code;
    let prio;
    if (code === "three_wide" || code === "car_left" || code === "car_right"
        || code === "clear_left" || code === "clear_right" || code === "clear_both"
        || code === "still_left" || code === "still_right") {
      prio = ENGINEER_PRIORITY.SPOTTER;
    } else if (code === "yellow_ahead" || code === "blue_flag" || code === "blue_flag_player" || code === "vsc"
        || code === "safety_car" || code === "red_flag") {
      prio = ENGINEER_PRIORITY.VSC_FLAG;
    } else if (code === "final_lap") {
      prio = ENGINEER_PRIORITY.PIT;
    } else {
      prio = ENGINEER_PRIORITY.STRATEGY;
    }
    const msg = spotEv.message || spotEv.text || "";
    const click = this._clickOpts;
    click.code = code;
    click.source = code === "final_lap" ? "engineer" : "spotter";
    click.pan = code.endsWith("_left") ? -0.82 : code.endsWith("_right") ? 0.82 : 0;
    click.topic = "";
    // The manager debounces real overlaps and waits for the current short
    // warning before flags. A second cooldown here used to drop the flag.
    click.bypassCooldown = prio >= ENGINEER_PRIORITY.FLAG || code === "final_lap";
    click.chime = prio === ENGINEER_PRIORITY.VSC_FLAG ? "vsc" : "";
    click.emotion = resolveCueEmotion(code, prio, click.source);
    click.role = resolveCueRole(click.source, prio);
    return this.emit(code, msg, prio, t, click);
  }

  // The race can continue for other drivers. Stop giving the finisher
  // race-pace instructions, but keep traffic and safety warnings available.
  takeFlag(place, timeSec) {
    if (this._afterFlag && place > 0) return;
    this._afterFlag = true;
    this._flagTime = timeSec;
    this._flagPlace = Number.isInteger(place) && place > 0 && !this.still && !this.muted && this.enabled ? place : 0;
    if (this._speaking && this._speakingPriority < ENGINEER_PRIORITY.PIT) this.cancelSpeech();
  }

  _finishCall(t, tel) {
    // Leave the first swell to the stand. A late transmission is worse
    // than none, particularly when a flag or safety call took its place.
    const age = t - this._flagTime;
    if (tel.finishUnsafe || tel.neutral || tel.scActive || tel.vscActive || tel.inPit || tel.unsafeReleaseHold) {
      this._flagPlace = 0;
      if (this._speaking && (this._speakingCode === "win" || this._speakingCode === "podium" || this._speakingCode === "finish"))
        this.cancelSpeech();
    }
    const place = this._flagPlace;
    if (!place || age < 3.2) return null;
    this._flagPlace = 0;
    if (age > 5 || this._speaking || this.still || this.muted || !tel.inRace) return null;
    const category = place === 1 ? "win" : place <= 3 ? "podium" : "finish";
    const msg = place === 1 ? "We've won it! You absolute star!" :
      place <= 3 ? "We're on the podium! Brilliant drive." : "That's the flag. Well done.";
    return this.emit(category, msg, ENGINEER_PRIORITY.PACE, t, {
      bypassCooldown: true, emotion: place <= 3 ? "excited" : "calm", role: "engineer",
    });
  }

  _mayEncourage(t) {
    // A sector compliment and clean-air reassurance share one slot.
    // Two in quick succession can silence car advice for most of a lap.
    if (t - (this._catLastTime.purple_sector ?? -999) < QUIET_SPAN_SEC ||
        t - (this._catLastTime.clean_air ?? -999) < QUIET_SPAN_SEC) return false;
    // Halfway to a heat warning, "keep going" can contradict the car
    // and block tyre advice for another eight seconds. Ignore brief spikes.
    for (let i = 0; i < 4; i++) if (this._heat[i].hold >= HEAT_HOLD_SEC / 2) return false;
    return true;
  }

  notifySector(sectorIdx, state, timeSec = 0) {
    if (!this.enabled || this._afterFlag || state !== 3 || !this._mayEncourage(timeSec)) return null;
    const n = (sectorIdx | 0) + 1;
    if (n < 1 || n > 3) return null;
    const msg = this._pickPhrase([
      `Fastest of all in sector ${n}. Keep going.`,
      `Sector ${n} was the best of anybody. Very good.`,
      `Nobody has been quicker in sector ${n}.`,
      `Best sector ${n} of the race. More of that.`,
    ]);
    return this.emit("purple_sector", msg, ENGINEER_PRIORITY.TACTICAL, timeSec, { line: "purple_" + n, emotion: "excited", role: "engineer" });
  }

  notifyTrackRecord(timeSec = 0) {
    if (!this.enabled) return null;
    const msg = this._pickPhrase([
      "That is a new track record. What a lap!",
      "Yes! New track record. Brilliant driving!",
    ]);
    return this.emit("track_record", msg, ENGINEER_PRIORITY.TACTICAL, timeSec, { emotion: "excited", role: "engineer" });
  }

  // The live detachment edge owns this call. Restored damage, replay frames
  // and repeated telemetry samples cannot create a fresh emergency.
  notifyWheelLoss(mask, t) {
    const lost = (mask >>> 10) & 15;
    if (!lost || this.still || this._alongside || this._unsafeHoldLatched ||
        this._speaking && this._speakingPriority >= ENGINEER_PRIORITY.CRITICAL) return null;
    const single = (lost & (lost - 1)) === 0;
    const corner = single ? Math.log2(lost) : 0;
    const side = ["front_r", "front_l", "rear_r", "rear_l"][corner];
    const msg = single ? "Lost the " + CORNERS[corner] + " wheel. Stop the car." : "Wheels detached. Stop the car.";
    return this.emit("wheel_lost", msg, ENGINEER_PRIORITY.CRITICAL, t, {
      emotion: "urgent", words: [single ? "v_immediate_lost_" + side :
        lost === 15 ? "v_immediate_wheel" : "v_tyre_engineer_wheel_gone"],
    });
  }

  notifyPitSpeeding(speedKmh = 90, timeSec = 0, limitKmh = 80) {
    if (!this.enabled) return null;
    const kmh = Math.round(Number.isFinite(speedKmh) ? speedKmh : 90);
    const lim = Math.round(Number.isFinite(limitKmh) && limitKmh > 0 ? limitKmh : 80);
    return this.emit(
      "pit_speeding",
      `Too fast into the pit lane, ${kmh}. The limit is ${lim}.`,
      ENGINEER_PRIORITY.CRITICAL,
      timeSec,
      { emotion: "urgent", role: "engineer" },
    );
  }

  _resetTyres(fitted) {
    for (const wheel of this._heat) wheel.hold = wheel.temp = wheel.recent = wheel.said = 0;
    this._cachedTel.tireWear = fitted ? 0 : NaN;
    this._sawColdTires = fitted;
    this._tiresWarmAnnounced = false;
  }

  notifyPitComplete(pitSnap, timeSec = 0, exitBusy = false) {
    if (pitSnap?.unsafeReleaseHold) return null;
    // The traffic lamp can clear 300 ms before the service finishes.
    const held = this._unsafeHoldLatched || pitSnap?.stoppedSeconds > pitSnap?.serviceElapsed + .001;
    if (this._speaking && (this._speakingOrder || this._speakingCode === "query_pit" || this._speakingCode === "unsafe_hold" ||
        this._speakingCode === "damage_box" || this._speakingCode === "pit_in")) this.cancelSpeech();
    this._unsafeHoldLatched = false;
    this._resetTyres(true);
    this._damageBoxLatched = false;
    this._damageHold = 0;
    this._boxConfirmed = false;
    if (!this.enabled) return null;
    const seconds = pitSnap?.stoppedSeconds ?? pitSnap?.serviceDuration;
    const dur = Number.isFinite(seconds) ? seconds.toFixed(1) : "2.5";
    const grade = pitSnap?.stopPrecisionGrade || "good";
    // Name the compound actually fitted (never "slicks" when we just bolted on wets/inters).
    const tyreLbl = normalizeCompoundLabel(
      pitSnap?.nextCompound || pitSnap?.compound || this._cachedTel.compound,
      this._cachedTel.wet,
    ).toLowerCase();
    let msg;
    let emotion = "reassuring";
    if (grade === "pinpoint") {
      msg = `${dur} seconds, right on the marks. Watch the pit exit.`;
      emotion = "excited";
    } else if (grade === "long") {
      msg = `${dur} seconds. You stopped a little off the marks. Go, go.`;
      emotion = "reassuring";
    } else {
      msg = `${dur} seconds, good stop. The new ${tyreLbl} are cold for the first corners.`;
      emotion = "reassuring";
    }
    let words = null, line = "";
    if (pitSnap?.state === "released" && pitSnap.servicedThisVisit && seconds > 0 && Number.isFinite(seconds)) {
      if (exitBusy) {
        msg = dur + " seconds. Traffic at the exit. Take care.";
        words = ["v_strategy_pit_exit_busy"];
      } else if (held) {
        msg = dur + " seconds. Released. Watch the pit exit.";
        line = "release";
      } else if (grade === "pinpoint") {
        line = "mark";
      } else if (grade === "long" && pitSnap.boxDeltaAlong < -1.6) {
        words = ["v_strategy_mark_long"];
      } else {
        words = stopTime("time_stop", seconds);
      }
    }
    return this.emit("pit_complete", msg, ENGINEER_PRIORITY.PIT, timeSec,
      { bypassCooldown: true, emotion, role: "engineer", words, line });
  }

  /**
   * Zero-GC per-frame live telemetry evaluator for conversational pit-wall coaching.
   * Always keeps `_cachedTel` fresh, and emits zero radio cues while `this.enabled === false`.
   */
  update(timeSec, tel) {
    if (!tel) return null;
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    const elapsed = t - this._lastUpdateTime;
    const dt = (this._lastUpdateTime >= 0 && t > this._lastUpdateTime)
      ? clamp(t - this._lastUpdateTime, 0, 0.25)
      : 0.016;
    this._lastUpdateTime = t;

    const speed = Number.isFinite(tel.speed) ? tel.speed : 0;
    const inPit = Boolean(tel.inPit);
    const inRace = Boolean(tel.inRace);

    const tFL = Number.isFinite(tel.tireTempFL) ? tel.tireTempFL : (Number.isFinite(tel.frontTireTemp) ? tel.frontTireTemp : 82);
    const tFR = Number.isFinite(tel.tireTempFR) ? tel.tireTempFR : tFL;
    const tRL = Number.isFinite(tel.tireTempRL) ? tel.tireTempRL : (Number.isFinite(tel.rearTireTemp) ? tel.rearTireTemp : 82);
    const tRR = Number.isFinite(tel.tireTempRR) ? tel.tireTempRR : tRL;
    const frontAvg = 0.5 * (tFL + tFR);
    const rearAvg = 0.5 * (tRL + tRR);

    const ct = this._cachedTel;
    ct.playerPos = tel.inRace !== false && Number.isSafeInteger(tel.playerPos) && tel.playerPos > 0 ? tel.playerPos : 0;
    ct.aheadCode = typeof tel.aheadCode === "string" ? tel.aheadCode : "";
    ct.behindCode = typeof tel.behindCode === "string" ? tel.behindCode : "";
    ct.gapAheadSec = tel.inRace !== false && Number.isFinite(tel.gapAheadSec) ? tel.gapAheadSec : NaN;
    ct.gapBehindSec = tel.inRace !== false && Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : NaN;
    ct.drsEligible = Boolean(tel.drsEligible);
    ct.drsActive = Boolean(tel.drsActive);
    ct.frontTireTemp = frontAvg;
    ct.rearTireTemp = rearAvg;
    if (Number.isFinite(tel.tireWear)) ct.tireWear = clamp(tel.tireWear, 0, 1);
    if (typeof tel.compound === "string" && tel.compound) ct.compound = tel.compound;
    else if (typeof tel.tireCompound === "string" && tel.tireCompound) ct.compound = tel.tireCompound;
    if (Number.isFinite(tel.flatSpot)) ct.flatSpot = clamp(tel.flatSpot, 0, 1);
    ct.frontWingDamage = Number.isFinite(tel.frontWingDamage) ? clamp(tel.frontWingDamage, 0, 1) : 0;
    ct.rearWingDamage = Number.isFinite(tel.rearWingDamage) ? clamp(tel.rearWingDamage, 0, 1) : 0;
    ct.damage = Number.isFinite(tel.damage) ? clamp(tel.damage, 0, 1) : 0;
    ct.wet = Boolean(tel.wet);
    ct.inRace = inRace;
    if (Number.isFinite(tel.totalLaps)) ct.totalLaps = tel.totalLaps;

    if (!this.enabled) return null;

    // --- PRIORITY 3: Safety & Pit-Hold Calls ---
    // Wing loss clears both the current zone offer and the next approach.
    const drsM = Number.isFinite(tel.nextDrsM) ? tel.nextDrsM : 0;
    const pitWindow = inRace && !inPit && tel.canRepair && (tel.vscActive || tel.scActive) &&
      tel.totalLaps >= STOP_LAPS && tel.lapsRemaining >= 2 && tel.tireWear > .45 && tel.tireWear <= 1 &&
      Number.isFinite(tel.pitWindowSec) && tel.pitWindowSec > 0;
    if (this._speaking && this._speakingOrder && (inPit || tel.canRepair === false)) this.cancelSpeech();
    if (this._speaking && ((this._speakingCode === "query_pit" && inPit) ||
        (this._speakingCode === "drs_range" &&
        (!inRace || inPit || tel.neutral || tel.drsActive || !(ct.gapAheadSec < 1) ||
          (!ct.drsEligible && drsM <= 0))) ||
        (this._speakingCode === "defend_behind" && (tel.neutral || inPit || !(ct.gapBehindSec <= .8))) ||
        (this._speakingCode === "pit_window" && !pitWindow)))
      this.cancelSpeech();
    const cleanAir = inRace && !inPit && speed >= 10 && !tel.neutral && !tel.scActive && !tel.vscActive &&
      !this._inTraffic && tel.playerPos === 1 && ct.gapBehindSec > 1.8 && (tel.raceElapsedSec ?? 0) > 22;
    if (!cleanAir) {
      this._cleanAirHold = 0;
      if (this._speaking && this._speakingCode === "clean_air") this.cancelSpeech();
    }
    if (tel.unsafeReleaseHold) {
      this._flagPlace = 0;
      this._damageHold = 0;
      if (!this._unsafeHoldLatched) {
        for (const wheel of this._heat) wheel.hold = 0;
        this._unsafeHoldLatched = true;
        return this.emit("unsafe_hold", "Hold, hold. Car coming.", ENGINEER_PRIORITY.CRITICAL, t, { bypassCooldown: true, emotion: "urgent" });
      }
      return null;
    }
    if (this._unsafeHoldLatched && this._speaking && this._speakingCode === "unsafe_hold") this.cancelSpeech();
    this._unsafeHoldLatched = false;

    if (this._afterFlag) return this._finishCall(t, tel);
    const frontDmg = ct.frontWingDamage;
    const totalDmg = ct.damage;
    const partFlags = Number.isFinite(tel.partFlags) ? tel.partFlags : 0;
    const rearDamage = ct.rearWingDamage >= 0.45 || (partFlags & 8) !== 0;
    const heavyDamage = !inPit && (rearDamage || frontDmg >= 0.45 || totalDmg >= 0.42 || (partFlags & 0x07) !== 0);
    // Asked for once the car is being driven again, not while it slides away from the wall or when no wheel is left to
    // drive on, and only where somebody could repair it
    const drivable = totalDmg < 0.7 && ((partFlags >>> 10) & 0xf) === 0;
    const frontKnown = measuredPair(tel.tireTempFL, tel.tireTempFR, tel.frontTireTemp);
    const rearKnown = measuredPair(tel.tireTempRL, tel.tireTempRR, tel.rearTireTemp);
    const hotThresh = tel.wet ? 90 : 108;
    const coaching = !inPit && !this.still && !tel.neutral && !tel.vscActive && !tel.scActive &&
      !this._alongside && !tel.finishUnsafe && drivable && !heavyDamage;
    // Do not join readings across a stall or count a repeated timestamp.
    const moving = coaching && speed > 22 && elapsed > 0 && elapsed <= .25;
    const fdt = moving && frontKnown ? elapsed : 0, rdt = moving && rearKnown ? elapsed : 0;
    const heat = this._heat;
    const hotMask = (hotCorner(heat[0], tFL, hotThresh, fdt) ? 1 : 0) |
      (hotCorner(heat[1], tFR, hotThresh, fdt) ? 2 : 0) |
      (hotCorner(heat[2], tRL, hotThresh, rdt) ? 4 : 0) |
      (hotCorner(heat[3], tRR, hotThresh, rdt) ? 8 : 0);
    const measured = frontKnown && rearKnown;
    const coldest = Math.min(tFL, tFR, tRL, tRR);
    if (measured && (frontAvg + rearAvg < 140 || coldest < 68)) this._sawColdTires = true;
    // Cooling after an overheat is not a fresh warm-up. Wait for a new set.
    if (hotMask) this._tiresWarmAnnounced = true;
    // Use the same rounded life and damage thresholds as the tyre query.
    // Some recordings encourage a push, so skip those on a compromised car.
    const worn = Math.round((1 - ct.tireWear) * 100) <= 48;
    const soundSet = !worn && (tel.tireWear === undefined || Number.isFinite(tel.tireWear)) &&
      frontDmg < .08 && ct.rearWingDamage < .12 && totalDmg < .15;
    const ready = measured && coaching && speed >= 10 && coldest >= (tel.wet ? 68 : 78) &&
      Math.max(tFL, tFR, tRL, tRR) < hotThresh && soundSet;
    if (this._speaking && ((this._speakingCode === "tires_ready" && !ready) ||
        (this._speakingCode === "tires_hot" && !coaching))) this.cancelSpeech();
    const needsStop = heavyDamage && drivable && !this.still && tel.canRepair !== false;
    if (!needsStop && this._speaking && this._speakingCode === "damage_box") this.cancelSpeech();
    this._damageHold = needsStop && speed > 10 ? this._damageHold + dt : 0;
    if (heavyDamage) {
      // Keep the overlap and its clear call audible. A flag, the crash
      // assessment or a previous repair request can still veto emit().
      // Recheck the car each frame instead of queueing an obsolete order.
      this._cleanAirHold = 0;
      if (this._speaking && this._speakingCode === "clean_air") this.cancelSpeech();
      if (!this._damageBoxLatched && this._damageHold > 2.5 && !this._alongside &&
          !(this._speaking && this._speakingPriority >= ENGINEER_PRIORITY.CRITICAL)) {
        const dmgMsg = (frontDmg >= 0.35 || (partFlags & 0x01) !== 0)
          ? "The front wing is badly damaged. Come in this lap for a new one."
          : rearDamage ? "Heavy rear wing damage. Box this lap for repairs."
          : "The car is badly damaged. Come in this lap and we'll repair it.";
        const ev = this.emit("damage_box", dmgMsg, ENGINEER_PRIORITY.CRITICAL, t);
        if (ev) this._damageBoxLatched = true;
        return ev;
      }
      return null; // Do not tell a badly damaged car to attack or defend.
    } else if (totalDmg < 0.12 && partFlags === 0) {
      this._damageBoxLatched = false;
    }

    if (inPit || speed < 10 || !drivable) return null;

    // --- PRIORITY 2: Tactical Racecraft & Helpful Braking Coaching ---
    if (inRace && !tel.neutral) { // nobody attacks or defends behind a safety car
      if (tel.rivalLockupAhead && tel.rivalLockupCode) {
        const rCode = tel.rivalLockupCode;
        if (rCode !== this._prevRivalLockCode) {
          this._prevRivalLockCode = rCode;
          if (this._mayCall("rival_lockup", 2, t)) {
            const v = this._wording("rival_lockup");
            return this.emit("rival_lockup", v === 0 ? `${rCode} locked a wheel in front of you and will run wide.`
              : v === 1 ? `${rCode} braked too late. Get a good exit now.`
                : v === 2 ? `Mistake by ${rCode}, slow out of there.` : `${rCode} is struggling on the brakes. Stay close.`, ENGINEER_PRIORITY.TACTICAL, t, FOCUSED);
          }
        }
      } else {
        this._prevRivalLockCode = "";
      }

      const gapAhead = Number.isFinite(tel.gapAheadSec) ? tel.gapAheadSec : Infinity;
      if (!tel.drsActive && (tel.drsEligible || (drsM > 40 && drsM < 350)) && gapAhead > 0.05 && gapAhead < 1.0 && tel.aheadCode && (tel.raceElapsedSec ?? 20) > 10
        && this._mayCall("drs_range", 2, t)) {
        const v = this._wording("drs_range"), g = gapAhead.toFixed(1), m = Math.round(drsM / 50) * 50, who = tel.aheadCode;
        return this.emit("drs_range", m >= 50
          ? (v === 0 ? `Straight mode in ${m} metres. ${who} is ${g} ahead.` : v === 1 ? `${who} is ${g} ahead. Straight mode in ${m} metres.`
            : v === 2 ? `Stay in ${who}'s tow. Straight mode in ${m} metres.` : `${m} metres to straight mode, stay close to ${who}.`)
          : (v === 0 ? `Open the wings and go after ${who}.` : v === 1 ? `${who} is ${g} ahead. Open the wings.` : v === 2 ? `Straight mode now, go after ${who}.` : `Use straight mode to catch ${who}.`),
        ENGINEER_PRIORITY.TACTICAL, t, tel.drsEligible && m < 50 ?
          { ...FOCUSED, words: ["v_engineer_wing_ok"] } : FOCUSED);
      }

      const gapBehind = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : Infinity;
      if (gapBehind > 0.05 && gapBehind <= 0.65 && tel.behindCode && (tel.raceElapsedSec ?? 20) > 12 && this._mayCall("defend_behind", 2, t)) {
        const v = this._wording("defend_behind"), g = gapBehind.toFixed(1), who = tel.behindCode;
        return this.emit("defend_behind", v === 0 ? `${who} is right behind you, ${g}. Cover the inside.`
          : v === 1 ? `Pressure from ${who}, ${g} behind.`
            : v === 2 ? `${who} is close, ${g}. No mistakes now.` : `${who} wants to come by, ${g} behind.`, ENGINEER_PRIORITY.TACTICAL, t, FOCUSED);
      }
    }

    if (tel.frontLockEvent && !inPit && !tel.neutral && !tel.vscActive && !tel.scActive) {
      if (this._mayCall("player_lockup", 2, t)) {
        if (tel.brakedLater) return this.emit("player_lockup",
          "Front lock. You braked earlier on your best lap.", ENGINEER_PRIORITY.TACTICAL, t,
          { ...FOCUSED, line: "front_lock_late" });
        const v = this._wording("player_lockup");
        return this.emit("player_lockup", v === 0 ? "Front lock. Try easing the pedal as you slow."
          : v === 1 ? "Front wheel locked. Ease the brake to get it rolling."
            : v === 2 ? "Front lock. Try a little less pressure." : "You locked a front wheel.", ENGINEER_PRIORITY.TACTICAL, t, FOCUSED);
      }
    }

    // --- PRIORITY 1: Stint & Thermal Coaching ---
    if (ready && this._sawColdTires && !this._tiresWarmAnnounced &&
        (tel.raceElapsedSec ?? 20) > 10 && this._mayCall("tires_ready", 1, t)) {
      const v = this._wording("tires_ready");
      const four = Number.isFinite(tel.tireTempFL) && Number.isFinite(tel.tireTempRL);
      const ev = this.emit("tires_ready", v === 0 ? "Tyres are warm." : v === 1 ? "Good, the tyres are up to temperature."
        : v === 2 ? "Tyre temperatures look good." : "Tyres are in the window.", ENGINEER_PRIORITY.COACHING, t,
        four ? { ...CALMING, words: ["v_tyre_engineer_working"] } : CALMING);
      if (ev) { this._tiresWarmAnnounced = true; return ev; }
    }

    // Spend one radio slot. Name a pair only when both tyres qualify.
    if (hotMask && this._mayCall("tires_hot", 1, t)) {
      let worst = -1;
      for (let i = 0; i < 4; ++i)
        if ((hotMask & (1 << i)) && (worst < 0 || heat[i].temp > heat[worst].temp)) worst = i;
      const report = hotMask === 15 ? 15 : hotMask & (worst < 2 ? 3 : 12);
      for (let i = 0; i < 4; ++i) if (report & (1 << i)) heat[i].said = heat[i].temp;
      if (report === 3) {
        const v = this._wording("front_hot");
        return this.emit("tires_hot", v === 0 ? "The front tyres are getting hot. Less steering in the middle of the corner."
          : v === 1 ? "Front tyres are too hot now. Turn in a little slower."
            : v === 2 ? "Fronts are hot. Give them a calm lap." : "You're cooking the front tyres. Ease off in the long corners.", ENGINEER_PRIORITY.COACHING, t, { ...CALMING, line: "front_hot" });
      }
      if (report === 12) {
        const v = this._wording("rear_hot");
        return this.emit("tires_hot", v === 0 ? "The rear tyres are getting hot. Go easy on the throttle out of slow corners."
          : v === 1 ? "Rear tyres are too hot now. Feed the power in gently."
            : v === 2 ? "Rears are hot. Give them a calm lap." : "You're cooking the rear tyres. Wait longer with the throttle.", ENGINEER_PRIORITY.COACHING, t, { ...CALMING, line: "rear_hot" });
      }
      const { text, id } = hotTyreReport(report);
      return this.emit("tires_hot", text[0].toUpperCase() + text.slice(1) + ".",
        ENGINEER_PRIORITY.COACHING, t, { ...CALMING, words: [id] });
    }

    const ersSoc = Number.isFinite(tel.ersSoc) ? tel.ersSoc : -1;
    if (inRace && !inPit && !tel.neutral && !heavyDamage && ersSoc >= 0.96 && speed > 55 && (tel.raceElapsedSec ?? 0) > 25 && this._mayCall("ers_full", 1, t)) {
      const ev = this.emit("ers_full", "Battery is full. Use boost down the next straight.", ENGINEER_PRIORITY.STRATEGY, t, FOCUSED);
      if (ev) return ev;
    }

    // Leave time for the 1.44 s recording and a decision before the fork.
    // Keep the open-ended safety car forecast within the 25 s VSC horizon.
    if (pitWindow && tel.pitWindowSec >= 4 && tel.pitWindowSec <= 25 && this._mayCall("pit_window", 2, t)) {
      const ev = this.emit("pit_window", "A stop could cost less under caution.", ENGINEER_PRIORITY.STRATEGY, t, FOCUSED);
      if (ev) return ev;
    }

    if (cleanAir) {
      this._cleanAirHold += dt;
      if (this._cleanAirHold >= 3.0 && this._mayCall("clean_air", 1, t) && this._mayEncourage(t)) {
        const v = this._wording("clean_air");
        const ev = this.emit("clean_air", v === 0 ? "You're on your own in front. Look after the tyres."
          : v === 1 ? "Clear road ahead. Just drive your laps." : v === 2 ? "Nobody near you. Keep this rhythm." : "First place and room behind. Stay calm.",
        ENGINEER_PRIORITY.COACHING, t, CALMING);
        if (ev) {
          this._cleanAirHold = 0;
          return ev;
        }
      }
    }

    return null;
  }

  _pickVoice(synth) {
    if (this._voiceResolved) return this._cachedVoice;
    if (typeof synth.getVoices !== "function") return null;
    const voices = synth.getVoices();
    if (!voices || voices.length === 0) return null;
    this._voiceResolved = true;
    let best = null;
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      const lang = (v.lang || "").toLowerCase();
      if (!lang.startsWith("en")) continue;
      if (!best) best = v;
      if (lang.startsWith("en-gb") || /daniel|george|ryan|arthur|alex|david|guy/i.test(v.name || "")) {
        best = v;
        break;
      }
    }
    this._cachedVoice = best;
    return best;
  }

  _cacheVoiceBuffer(key, buf) {
    if (this._voiceCache.has(key)) {
      this._voiceCache.delete(key);
    } else if (this._voiceCache.size >= VOICE_CACHE_MAX) {
      const oldest = this._voiceCache.keys().next().value;
      if (oldest !== undefined) this._voiceCache.delete(oldest);
    }
    this._voiceCache.set(key, buf);
  }

  _canUseNeuralTts() {
    if (!this._fetch || !this.ttsEndpoint) return false;
    if (Date.now() < this._ttsBackoffUntilMs) return false;
    if (this.audio && !this.audio.ctx && typeof this.audio.start === "function") {
      try { this.audio.start(); } catch { /* ignore headless/autoplay guard */ }
    }
    const ctx = this.audio?.ctx;
    if (ctx && ctx.state === "suspended" && typeof ctx.resume === "function") {
      try { ctx.resume(); } catch { /* ignore */ }
    }
    return Boolean(ctx && typeof ctx.decodeAudioData === "function" && typeof this.audio?.playRadioVoiceBuffer === "function");
  }

  _speakFallbackBrowser(textStr, token, clickSnap, finish) {
    const synth = getSpeechSynth();
    if (!synth) {
      finish(false);
      return false;
    }
    try {
      const utter = new SpeechSynthesisUtterance(textStr);
      utter.rate = 1.06;
      utter.pitch = 0.95;
      const mix = this.audio?.mix;
      utter.volume = Math.min(1, 0.92 * (mix?.master ?? 0.8) / 0.8 * (mix?.engineer ?? 0.85) / 0.85);
      utter.lang = "en-GB";
      const voice = this._pickVoice(synth);
      if (voice) utter.voice = voice;
      utter.onstart = () => {
        if (this._speechToken !== token) return;
        this._fireRadioDuck(true);
      };
      utter.onend = () => finish(true);
      utter.onerror = () => finish(true);
      this._lastTtsProvider = "browser-fallback";
      synth.speak(utter);
      return true;
    } catch {
      finish(false);
      return false;
    }
  }

  /**
   * Spoken cockpit radio cue via SOTA emotional neural voice (`/api/engineer/speak`:
   * ElevenLabs -> Gemini 2.5 TTS -> Cloudflare Workers AI Deepgram Aura-2 `draco`),
   * played through Web Audio `audio.playRadioVoiceBuffer()` with LRU caching, AbortController preemption,
   * PTT squelch clicks, and -3.5 dB sidechain ducking. Gracefully falls back to speechSynthesis offline.
   */
  speakCue(text, priority = ENGINEER_PRIORITY.COACHING, opts = null, onRecording = null) {
    this._spokeInEmit = true;
    const isPreview = Boolean(opts?.preview);
    if (!this.enabled || !text || this.muted || (this.still && !isPreview) || !this.voiceEnabled) return false;

    const prio = clamp(Math.round(Number.isFinite(priority) ? priority : 1), 1, 5);
    // The crew just took a different order. Never finish saying the old
    // compound, even when both confirmations have the same priority.
    const order = opts?.category === "query_box" && opts.code !== "pit_unavailable";
    const replacesOrder = order && this._speakingOrder && prio === this._speakingPriority;
    const replacesQuery = opts?.topic && this._speakingCode?.startsWith("query_") && prio >= this._speakingPriority;
    const mandatory = opts?.category === "unsafe_hold" || opts?.category === "race_control" ||
      (opts?.source === "spotter" && prio === ENGINEER_PRIORITY.FLAG && this._speakingPriority === prio);
    if (this._speaking && !replacesOrder && !replacesQuery && !mandatory && prio <= this._speakingPriority && prio < ENGINEER_PRIORITY.SPOTTER) {
      return false;
    }

    // No pending promise may start an old spotter call when it becomes ready.
    const clip = clipIdFor(String(text).trim());
    const take = this.voiceClips?.select?.(opts);
    if (take === false) {
      if (replacesOrder || replacesQuery) this.cancelSpeech();
      return false;
    }
    if (take?.tone) {
      if (this._speaking) this.cancelSpeech();
      this.voiceClips.play(take.tone, opts?.pan);
      return true;
    }
    if (!this.voiceClips?.select && clip && prio >= this._speakingPriority && this.voiceClips?.play && this.voiceClips.has?.(clip) !== false) {
      if (this._speaking) this.cancelSpeech();
      if (this.voiceClips.play(clip, URGENT_LINES[clip][1])) return true;
    }

    // Check voice availability BEFORE preempting: if neither neural TTS nor speechSynthesis can
    // speak, leave the current transmission alone instead of killing it and stranding the duck.
    const useNeural = !take && this._canUseNeuralTts();
    const synth = getSpeechSynth();
    if (!take && !useNeural && !synth) {
      // A replacement repair order can require live speech while offline.
      // The obsolete recorded confirmation must stop either way.
      if (replacesOrder || replacesQuery) this.cancelSpeech();
      return false;
    }

    // Invalidate old completion callbacks before cancel() can invoke them.
    const token = ++this._speechToken;
    if (this._speaking) {
      if (this._speakWatchdog !== null) {
        clearTimeout(this._speakWatchdog);
        this._speakWatchdog = null;
      }
      if (this._activeAbort) {
        try { this._activeAbort.abort(); } catch { /* ignore */ }
        this._activeAbort = null;
      }
      this.audio?.stopRadioVoice?.();
      if (synth) {
        try { synth.cancel(); } catch { /* ignore */ }
      }
      // The preempted transmission stays "open" (duck held); the new cue either re-opens it or,
      // if it never gets to speak, its finish() closes it exactly once.
    }

    this._speakingOrder = order;
    this._speakingCode = opts?.code;
    this._speaking = true;
    this._speakingPriority = prio;

    const textStr = String(text).trim();
    const clickCode = (opts && typeof opts.code === "string" && opts.code) ? opts.code : "engineer";
    const clickSource = (opts && typeof opts.source === "string" && opts.source) ? opts.source : "engineer";
    const clickPan = (opts && Number.isFinite(opts.pan)) ? clamp(opts.pan, -0.9, 0.9) : 0;
    const emotion = (opts && typeof opts.emotion === "string" && opts.emotion)
      ? opts.emotion
      : resolveCueEmotion(clickCode, prio, clickSource);
    const role = (opts && typeof opts.role === "string" && opts.role)
      ? opts.role
      : resolveCueRole(clickSource, prio);
    const clickSnap = { code: clickCode, source: clickSource, pan: clickPan };

    const finish = (fireClosingClick = true) => {
      if (this._speechToken !== token || !this._speaking) return;
      if (this._speakWatchdog !== null) {
        clearTimeout(this._speakWatchdog);
        this._speakWatchdog = null;
      }
      this._activeAbort = null;
      this._speaking = false;
      this._speakingPriority = 0;
      // Only close what was opened: a fetch that times out before any audio (12 s watchdog)
      // must not play an orphan closing click or un-duck someone else's transmission.
      if (!this._radioOpen) return;
      this._radioOpen = false;
      this._fireRadioDuck(false);
      if (fireClosingClick) this._fireRadioClick(false, clickSnap);
    };
    const openRadio = () => {
      this._fireRadioDuck(true);
      this._fireRadioClick(true, clickSnap);
      this._radioOpen = true;
    };

    const armWatchdog = (ms) => {
      if (this._speakWatchdog !== null) clearTimeout(this._speakWatchdog);
      this._speakWatchdog = setTimeout(() => {
        if (this._speechToken !== token) return;
        this._speakWatchdog = null;
        this.audio?.stopRadioVoice?.();
        try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
        finish(!take);
      }, ms);
    };

    if (take) {
      // A short recording needs no lead-in beep or closing squelch over
      // the first and last consonants. Hold ducking for the slice only.
      this._radioOpen = true;
      this._fireRadioDuck(true);
      armWatchdog(Math.ceil(take.duration * 1000) + 750);
      const started = this.audio?.playRadioVoiceBuffer?.(take.buffer, {
        recording: take.id,
        offset: take.offset, duration: take.duration, pan: clickPan * 0.67, preview: isPreview,
        urgent: prio >= ENGINEER_PRIORITY.FLAG || clickCode === "unsafe_hold",
        onEnded: () => finish(false), onError: () => finish(false),
      });
      if (!started) {
        finish(false);
        if (prio >= ENGINEER_PRIORITY.PIT) this.voiceClips.play(clickCode, clickPan);
      }
      // Only a successful synchronous start can replace the current subtitle.
      // Neither a pending fetch nor an older call may change the next message.
      if (started) onRecording?.(take.id, take.duration);
      return Boolean(started);
    }

    if (!useNeural) {
      armWatchdog(Math.max(5000, Math.min(11000, textStr.length * 105 + 2000)));
      openRadio();
      return this._speakFallbackBrowser(textStr, token, clickSnap, finish);
    }

    const cacheKey = `${role}|${emotion}|${textStr}`;
    const playDecoded = (audioBuffer) => {
      if (clip && this.voiceClips?.accept?.(clip) === false) { finish(false); return; } // too late to be true
      if (this._speechToken !== token || !this.enabled || !this.voiceEnabled || this.muted || (this.still && !isPreview)) {
        finish(false);
        return;
      }
      const durMs = Math.max(1500, Math.min(14000, Math.ceil((audioBuffer.duration || 3) * 1000) + 1200));
      armWatchdog(durMs);
      openRadio();
      const started = this.audio.playRadioVoiceBuffer(audioBuffer, {
        pan: clickPan,
        preview: isPreview,
        onEnded: () => finish(true),
        onError: () => finish(true),
      });
      if (!started) finish(false);
    };

    const cachedBuf = this._voiceCache.get(cacheKey);
    if (cachedBuf) {
      this._cacheVoiceBuffer(cacheKey, cachedBuf);
      playDecoded(cachedBuf);
      return true;
    }

    // Async neural TTS fetch with AbortController preemption and seamless fallback
    armWatchdog(12000);
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    this._activeAbort = ac;

    Promise.resolve()
      .then(() => this._fetch(this.ttsEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: textStr, emotion, role }),
        signal: ac ? ac.signal : undefined,
      }))
      .then(async (res) => {
        if (this._speechToken !== token) return;
        if (!res || !res.ok) {
          if (res && (res.status === 404 || res.status === 503)) {
            this._ttsBackoffUntilMs = Date.now() + 60_000;
          }
          throw new Error(`tts_${res ? res.status : "network"}`);
        }
        const providerHdr = res.headers?.get?.("x-tts-provider");
        if (providerHdr) this._lastTtsProvider = providerHdr;
        const arrBuf = await res.arrayBuffer();
        if (this._speechToken !== token) return;
        const ctx = this.audio?.ctx;
        if (!ctx || typeof ctx.decodeAudioData !== "function") throw new Error("no_audio_ctx");
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        if (this._speechToken !== token) return;
        this._cacheVoiceBuffer(cacheKey, decoded);
        playDecoded(decoded);
      })
      .catch((err) => {
        if (this._speechToken !== token) return;
        if (err && err.name === "AbortError") {
          finish(false);
          return;
        }
        // Seamless offline/unavailable fallback so toggling engineer ON always works even locally
        if (getSpeechSynth()) {
          armWatchdog(Math.max(5000, Math.min(11000, textStr.length * 105 + 2000)));
          openRadio();
          this._speakFallbackBrowser(textStr, token, clickSnap, finish);
        } else {
          finish(false);
        }
      });

    return true;
  }
}
