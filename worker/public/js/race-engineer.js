// Conversational Zero-GC Formula 1 Race Engineer, StrategyAdvisor & SOTA Emotional Voice Director.
//
// Features:
//   - Disabled by default (`enabled: false`) so BOTH spoken voice AND visual pit-wall radio stay
//     completely silent until the player explicitly turns the Race Engineer on.
//   - Unified 5-tier motorsport radio priority arbitration:
//       * Tier 5 (SPOTTER):   `three_wide`, `car_left`, `car_right`, `clear_left`, `clear_right`
//       * Tier 4 (VSC_FLAG):  `vsc`, `safety_car`, `yellow_ahead`, `red_flag`, `blue_flag`, `green_flag`
//       * Tier 3 (PIT/CRIT):  `pit_speeding`, `damage_box`, `unsafe_hold`, `final_lap`, `jump_start`, pit-control
//       * Tier 2 (STRATEGY):  quick-radio queries, purple sectors, track records, DRS range, defend, lockups, pit grade
//       * Tier 1 (PACE):      tire warm-up, thermal coaching, clean air, slipstream
//   - Natural, conversational pit-wall coaching (real F1 GP Lambiase / Bono cadence with rotating
//     human phrasing and actionable driving feedback — zero robotic telemetry spam).
//   - SOTA emotional neural voice synthesis via `/api/engineer/speak` (ElevenLabs -> Gemini 2.5 TTS ->
//     OpenAI `gpt-4o-mini-tts` -> Cloudflare Workers AI Deepgram Aura-2 `draco`), decoded into Web Audio
//     with in-memory AudioBuffer LRU caching, AbortController preemption, F1 intercom bus routing,
//     PTT squelch clicks, and -3.5 dB sidechain ducking (graceful speechSynthesis offline fallback).
//   - Zero per-frame heap allocations on hot `update()` paths.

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
  yellow_ahead: 8.0,
  blue_flag: 10.0,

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
  purple_sector: 10.0,
  track_record: 20.0,
  drs_range: 16.0,
  defend_behind: 15.0,
  rival_lockup: 14.0,
  player_lockup: 14.0,
  pit_complete: 10.0,
  overtake: 12.0,
  radio_check: 2.0,
  ext_strategy: 6.0,

  // Priority 1: Pace / Stint & Thermal Coaching
  tires_ready: 28.0,
  tires_hot: 24.0,
  clean_air: 28.0,
  slipstream: 16.0,
  ext_pace: 8.0,
});

const DEFAULT_COOLDOWN_SEC = 14.0;
const GLOBAL_COOLDOWN_SEC = 5.5;
const HIGH_PRIO_HOLD_SEC = 2.4;
const QUERY_DEBOUNCE_SEC = 0.30;
const VOICE_CACHE_MAX = 48;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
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
      || /\b(vsc|virtual safety car|safety car|red flag|yellow flag|blue flag|track clear)\b/i.test(msg)) {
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
  }

  recordLapGap(lapNum, aheadGapSec, behindGapSec) {
    const lap = Number.isFinite(lapNum) ? (lapNum | 0) : (this._lastLap + 1);
    const aGap = (Number.isFinite(aheadGapSec) && aheadGapSec >= 0) ? aheadGapSec : NaN;
    const bGap = (Number.isFinite(behindGapSec) && behindGapSec >= 0) ? behindGapSec : NaN;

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

    const tr = this._trend;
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
        ? `you're taking ${rate} seconds a lap out of ${aheadLabel}`
        : `${aheadLabel} is edging away by ${rate} a lap`;
    }
    if (tr.samplesBehind >= 2 && Math.abs(tr.behindDeltaPerLap) >= 0.05) {
      const rate = Math.abs(tr.behindDeltaPerLap).toFixed(1);
      return tr.behindDeltaPerLap < 0
        ? `${behindLabel} is closing by ${rate} a lap`
        : `you're pulling ${rate} a lap on ${behindLabel}`;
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
        if (!row || row.isPlayer || !Number.isFinite(row.gapSec)) continue;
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
    const wear = Number.isFinite(ctx?.tireWear) ? ctx.tireWear : (cached?.tireWear ?? 0);
    out.undercut = typeof ctx?.undercutAvailable === "boolean"
      ? ctx.undercutAvailable
      : (Number.isFinite(out.aheadGapSec) ? (out.aheadGapSec > 0.7 && out.aheadGapSec <= 3.8) : wear >= 0.42);
    return out;
  }

  formatGapQuery(ctx = null, cached = null) {
    const tr = this._trend;
    const pos = Number.isFinite(ctx?.playerPos) ? (ctx.playerPos | 0) : (cached?.playerPos || 0);
    const gapAhead = Number.isFinite(ctx?.gapAheadSec)
      ? ctx.gapAheadSec
      : (Number.isFinite(cached?.gapAheadSec) ? cached.gapAheadSec : tr.latestAheadSec);
    const gapBehind = Number.isFinite(ctx?.gapBehindSec)
      ? ctx.gapBehindSec
      : (Number.isFinite(cached?.gapBehindSec) ? cached.gapBehindSec : tr.latestBehindSec);
    const aheadCode = (typeof ctx?.aheadCode === "string" && ctx.aheadCode)
      ? ctx.aheadCode
      : (cached?.aheadCode || (pos > 1 ? `P${pos - 1}` : "the car ahead"));
    const behindCode = (typeof ctx?.behindCode === "string" && ctx.behindCode)
      ? ctx.behindCode
      : (cached?.behindCode || (pos > 0 ? `P${pos + 1}` : "the car behind"));
    const drsActive = Boolean(ctx?.drsActive ?? cached?.drsActive);
    const drsEligible = Boolean(ctx?.drsEligible ?? cached?.drsEligible) || (Number.isFinite(gapAhead) && gapAhead > 0.02 && gapAhead < 1.0);

    if (pos === 1 || (!Number.isFinite(gapAhead) && Number.isFinite(gapBehind))) {
      if (Number.isFinite(gapBehind)) {
        if (tr.samplesBehind >= 2 && tr.behindDeltaPerLap <= -0.05) {
          return `You're leading by ${gapBehind.toFixed(1)} seconds, though ${behindCode} took ${Math.abs(tr.behindDeltaPerLap).toFixed(1)} out of you last lap — stay sharp on exits.`;
        }
        if (tr.samplesBehind >= 2 && tr.behindDeltaPerLap >= 0.05) {
          return `You're out front by ${gapBehind.toFixed(1)} over ${behindCode}, and pulling another ${tr.behindDeltaPerLap.toFixed(1)} a lap. Looking super comfortable.`;
        }
        return `You're P1, ${gapBehind.toFixed(1)} seconds clear of ${behindCode}. Nice rhythm, just manage your pace.`;
      }
      return "You're P1 in clean air — hit your marks and keep the tires happy.";
    }

    if (Number.isFinite(gapAhead)) {
      let line = `${aheadCode} is ${gapAhead.toFixed(1)} seconds up the road`;
      if (tr.samplesAhead >= 2 && tr.aheadDeltaPerLap <= -0.05) {
        line += `, and you're reeling them in at ${Math.abs(tr.aheadDeltaPerLap).toFixed(1)} a lap`;
      } else if (tr.samplesAhead >= 2 && tr.aheadDeltaPerLap >= 0.05) {
        line += `, they're edging away by ${tr.aheadDeltaPerLap.toFixed(1)} a lap`;
      }
      if (drsActive) line += " — DRS is open, go get them.";
      else if (drsEligible) line += " — you've got DRS next zone, nail the exit.";
      else if (gapAhead < 1.8) line += " — push a touch to get into DRS.";
      else line += ".";

      if (Number.isFinite(gapBehind) && (gapBehind <= 2.2 || (tr.samplesBehind >= 2 && tr.behindDeltaPerLap <= -0.08))) {
        line += ` Watch ${behindCode} ${gapBehind.toFixed(1)} back`;
        if (tr.samplesBehind >= 2 && tr.behindDeltaPerLap <= -0.05) {
          line += `, closing ${Math.abs(tr.behindDeltaPerLap).toFixed(1)} a lap`;
        }
        line += ".";
      }
      return line;
    }

    if (Number.isFinite(ctx?.deltaSec)) {
      const absD = Math.abs(ctx.deltaSec).toFixed(2);
      if (ctx.deltaSec < -0.02) {
        return `You're ${absD} seconds up on your best lap right now — clean track ahead, bring it home!`;
      }
      if (ctx.deltaSec > 0.02) {
        return `You're ${absD} off your best so far — clear road ahead, carry a bit more minimum speed into the apexes.`;
      }
      return "Right on your personal best pace — clear track ahead.";
    }
    return "Track's completely clear ahead of you — build your rhythm and lean on the braking zones.";
  }

  formatPitQuery(ctx = null, cached = null) {
    const r = this.projectPitRejoin(ctx, cached);
    const lossTxt = r.pitLossSec.toFixed(1);
    let rejoinTxt;
    if (r.aheadCode && Number.isFinite(r.aheadGapSec)) {
      rejoinTxt = `we'd pop out P${r.rejoinPos}, about ${r.aheadGapSec.toFixed(1)} behind ${r.aheadCode}`;
    } else if (r.behindCode && Number.isFinite(r.behindGapSec)) {
      rejoinTxt = `we'd come out P${r.rejoinPos}, ${r.behindGapSec.toFixed(1)} clear of ${r.behindCode}`;
    } else {
      rejoinTxt = `we'd rejoin P${r.rejoinPos} in clean air`;
    }
    if (r.undercut) {
      return `Pit loss is ${lossTxt} seconds — ${rejoinTxt}. The undercut is definitely on if you want it.`;
    }
    if (Number.isFinite(r.aheadGapSec) && r.aheadGapSec <= 0.7) {
      return `Pit loss is ${lossTxt} seconds — ${rejoinTxt}. Tight traffic on exit, so we'd have to watch cold rubber.`;
    }
    return `Pit loss is ${lossTxt} seconds — ${rejoinTxt}. Nice clean air on the out-lap.`;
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

    let lifePct = 85;
    if (Number.isFinite(ctx?.tireWear)) {
      lifePct = Math.round((1 - clamp(ctx.tireWear, 0, 1)) * 100);
    } else if (Number.isFinite(ctx?.tireLife)) {
      lifePct = Math.round(ctx.tireLife <= 1 ? clamp(ctx.tireLife, 0, 1) * 100 : clamp(ctx.tireLife, 0, 100));
    } else if (Number.isFinite(cached?.tireWear)) {
      lifePct = Math.round((1 - clamp(cached.tireWear, 0, 1)) * 100);
    }

    const hotThresh = wet ? 90 : 108;
    const tempRead = (fTemp > hotThresh || rTemp > hotThresh)
      ? "running a bit hot, so smooth out the steering"
      : (fTemp < 68 && rTemp < 68)
        ? "still a little cool — lean on the brakes to wake them up"
        : "sitting right in the sweet spot";
    const wearRead = lifePct <= 24
      ? `down to ${lifePct}% life, cliff is close`
      : lifePct <= 48
        ? `${lifePct}% left, pit window's open`
        : `${lifePct}% life left`;

    let flatSpot = Number.isFinite(ctx?.flatSpot) ? ctx.flatSpot : (cached?.flatSpot ?? 0);
    if (ctx?.flatSpots && ctx.flatSpots.length) {
      for (let i = 0; i < ctx.flatSpots.length; i++) {
        if (Number.isFinite(ctx.flatSpots[i]) && ctx.flatSpots[i] > flatSpot) flatSpot = ctx.flatSpots[i];
      }
    }
    const flatNote = flatSpot > 0.15 ? " Expect a bit of vibration from that flat-spot under braking." : "";

    const fwDmg = Number.isFinite(ctx?.frontWingDamage) ? clamp(ctx.frontWingDamage, 0, 1) : (cached?.frontWingDamage ?? 0);
    const rwDmg = Number.isFinite(ctx?.rearWingDamage) ? clamp(ctx.rearWingDamage, 0, 1) : (cached?.rearWingDamage ?? 0);
    const bodyDmg = Number.isFinite(ctx?.damage) ? clamp(ctx.damage, 0, 1) : (cached?.damage ?? 0);
    let dmgNote = " Aero looks completely clean.";
    if (fwDmg >= 0.08) {
      const pct = Math.round(fwDmg * 100);
      dmgNote = pct >= 35
        ? ` Front wing's about ${pct}% gone — we should box for a fresh nose.`
        : ` Slight ${pct}% knock on the front wing, manageable till your stop.`;
    } else if (rwDmg >= 0.12) {
      dmgNote = ` Rear wing's down about ${Math.round(rwDmg * 100)}% — watch the rear in high-speed sweeps.`;
    } else if (bodyDmg >= 0.15) {
      dmgNote = ` About ${Math.round(bodyDmg * 100)}% chassis damage, balance might feel a little loose.`;
    }

    return `${comp} are at ${Math.round(fTemp)} front, ${Math.round(rTemp)} rear — ${tempRead}, ${wearRead}.${flatNote}${dmgNote}`;
  }

  formatBoxQuery(boxConfirmed, ctx = null, cached = null) {
    if (!boxConfirmed) {
      return "Copy that, stay out — track position's worth more right now.";
    }
    const wet = Boolean(ctx?.wet ?? cached?.wet);
    const comp = normalizeCompoundLabel(ctx?.nextCompound || ctx?.compound || cached?.compound, wet);
    const fwDmg = Number.isFinite(ctx?.frontWingDamage) ? clamp(ctx.frontWingDamage, 0, 1) : (cached?.frontWingDamage ?? 0);
    return fwDmg >= 0.15
      ? `Copy, box this lap — crew's ready with fresh ${comp} and a spare nose waiting.`
      : `Copy, box this lap — boys are ready on fresh ${comp}. Hit your limiter right on the line.`;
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
    this.enabled = Boolean(enabled);
    this.voiceEnabled = Boolean(voiceEnabled);
    this.ttsEndpoint = typeof ttsEndpoint === "string" ? ttsEndpoint : "/api/engineer/speak";
    this._fetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    this.globalCooldownSec = Number.isFinite(globalCooldownSec) ? Math.max(0.5, globalCooldownSec) : GLOBAL_COOLDOWN_SEC;

    this.muted = false;
    this.still = false;
    this.strategy = new StrategyAdvisor();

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
      tireWear: 0,
      compound: "",
      flatSpot: 0,
      frontWingDamage: 0,
      rearWingDamage: 0,
      damage: 0,
      wet: false,
      inRace: false,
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

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) this.cancelSpeech();
    return this.enabled;
  }

  setBoxConfirmed(confirmed) {
    this._boxConfirmed = Boolean(confirmed);
    return this._boxConfirmed;
  }

  recordLapGap(lapNum, aheadGapSec, behindGapSec) {
    return this.strategy.recordLapGap(lapNum, aheadGapSec, behindGapSec);
  }

  getGapTrend() {
    return this.strategy.getGapTrend();
  }

  _pickPhrase(variants) {
    const idx = (this._phraseSeq++) % variants.length;
    return variants[idx];
  }

  reset() {
    const keys = Object.keys(this._catLastTime);
    for (let i = 0; i < keys.length; i++) {
      this._catLastTime[keys[i]] = -999;
    }
    this._lastEmitTime = -999;
    this._lastEmitPriority = 0;
    this._lastQueryTime = -999;
    this._lastExternalText = "";
    this._lastExternalTime = -999;
    this._lastUpdateTime = -1;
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
    ct.tireWear = 0;
    ct.compound = "";
    ct.flatSpot = 0;
    ct.frontWingDamage = 0;
    ct.rearWingDamage = 0;
    ct.damage = 0;
    ct.wet = false;
    ct.inRace = false;

    this._lockLeftHold = 0;
    this._lockRightHold = 0;
    this._frontHotHold = 0;
    this._rearHotHold = 0;
    this._cleanAirHold = 0;
    this._sawColdTires = false;
    this._tiresWarmAnnounced = false;
    this._damageBoxLatched = false;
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
    if (this.muted) this.cancelSpeech();
  }

  setStill(still) {
    this.still = Boolean(still);
    if (this.still) this.cancelSpeech();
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
      "Radio check — loud and clear. I'm here on the pit wall whenever you want an update.",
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
    if (this._lastEmitPriority >= ENGINEER_PRIORITY.SPOTTER && prio < ENGINEER_PRIORITY.SPOTTER && sinceLast < HIGH_PRIO_HOLD_SEC) {
      return null;
    }
    if (!bypassCooldown) {
      if (prio < 3 && sinceLast < this.globalCooldownSec) {
        return null;
      }
      if (prio >= 3 && prio < this._lastEmitPriority && sinceLast < HIGH_PRIO_HOLD_SEC) {
        return null;
      }
    }

    this._catLastTime[category] = t;
    this._lastEmitTime = t;
    this._lastEmitPriority = prio;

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
    if (chimeKind) this._playRfChime(chimeKind);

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
    ev.timeSec = t;
    ev.boxConfirmed = this._boxConfirmed;
    // Explicit player-triggered preview (e.g. toggling the engineer ON from a menu) may speak while paused.
    ev.preview = Boolean(opts?.preview);

    this._spokeInEmit = false;
    this.onRadio?.(message, source, ev);

    if (!this._spokeInEmit && this.voiceEnabled && !this.muted && (!this.still || ev.preview)) {
      this.speakCue(message, prio, ev);
    }

    return ev;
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
    click.code = (opts && typeof opts.code === "string" && opts.code)
      ? opts.code
      : (prio === 4 ? "yellow_ahead" : prio === 3 ? "pit-control" : resolvedSrc);
    click.source = resolvedSrc;
    click.pan = (opts && Number.isFinite(opts.pan)) ? clamp(opts.pan, -0.9, 0.9) : 0;
    click.topic = "";
    click.bypassCooldown = Boolean(opts?.bypassCooldown);
    click.chime = (opts && typeof opts.chime === "string")
      ? opts.chime
      : (prio === 4 ? "vsc" : prio === 3 ? "pit_confirm" : "");
    click.emotion = (opts && typeof opts.emotion === "string" && opts.emotion) ? opts.emotion : "";
    click.role = (opts && typeof opts.role === "string" && opts.role) ? opts.role : "";

    const ev = this.emit(category, msg, prio, t, click);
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
    if ((t - this._lastQueryTime) < QUERY_DEBOUNCE_SEC) return null;
    this._lastQueryTime = t;

    let msg = "";
    let prio = ENGINEER_PRIORITY.STRATEGY;
    let chime = "query";
    let code = `query_${norm}`;
    let emotion = "calm";

    if (norm === "gap") {
      msg = this.strategy.formatGapQuery(ctx, this._cachedTel);
      const gAhead = Number.isFinite(ctx?.gapAheadSec) ? ctx.gapAheadSec : this._cachedTel.gapAheadSec;
      const drsNow = Boolean(ctx?.drsActive ?? ctx?.drsEligible ?? this._cachedTel.drsEligible)
        || (Number.isFinite(gAhead) && gAhead > 0.02 && gAhead < 1.0);
      chime = drsNow ? "drs" : "query";
      emotion = drsNow ? "focused" : "calm";
    } else if (norm === "pit") {
      msg = this.strategy.formatPitQuery(ctx, this._cachedTel);
      prio = ENGINEER_PRIORITY.PIT;
      chime = "query";
      emotion = "focused";
    } else if (norm === "tires") {
      msg = this.strategy.formatTiresQuery(ctx, this._cachedTel);
      chime = "query";
      emotion = "calm";
    } else {
      const nextBox = (ctx && typeof ctx.box === "boolean") ? ctx.box : !this._boxConfirmed;
      this._boxConfirmed = nextBox;
      msg = this.strategy.formatBoxQuery(this._boxConfirmed, ctx, this._cachedTel);
      prio = ENGINEER_PRIORITY.PIT;
      chime = this._boxConfirmed ? "pit_confirm" : "stay_out";
      code = this._boxConfirmed ? "pit_confirm" : "stay_out";
      emotion = this._boxConfirmed ? "focused" : "reassuring";
      const wet = Boolean(ctx?.wet ?? this._cachedTel.wet);
      this.onBoxToggle?.(this._boxConfirmed, normalizeCompoundLabel(ctx?.nextCompound || ctx?.compound || this._cachedTel.compound, wet));
    }

    const click = this._clickOpts;
    click.code = code;
    click.source = "engineer";
    click.pan = 0;
    click.topic = norm;
    click.bypassCooldown = true;
    click.chime = chime;
    click.emotion = emotion;
    click.role = "engineer";

    return this.emit(`query_${norm}`, msg, prio, t, click);
  }

  submitSpotterEvent(spotEv, timeSec = null) {
    if (!this.enabled || !spotEv || !spotEv.code) return null;
    const t = Number.isFinite(timeSec) ? timeSec : (Number.isFinite(spotEv.timeSec) ? spotEv.timeSec : 0);
    const code = spotEv.code;
    let prio;
    if (code === "three_wide" || code === "car_left" || code === "car_right"
        || code === "clear_left" || code === "clear_right") {
      prio = ENGINEER_PRIORITY.SPOTTER;
    } else if (code === "yellow_ahead" || code === "blue_flag" || code === "vsc"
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
    click.pan = (code === "car_left" || code === "clear_left") ? -0.82
      : (code === "car_right" || code === "clear_right") ? 0.82 : 0;
    click.topic = "";
    click.bypassCooldown = false;
    click.chime = prio === ENGINEER_PRIORITY.VSC_FLAG ? "vsc" : "";
    click.emotion = resolveCueEmotion(code, prio, click.source);
    click.role = resolveCueRole(click.source, prio);
    return this.emit(code, msg, prio, t, click);
  }

  notifySector(sectorIdx, state, timeSec = 0) {
    if (!this.enabled || state !== 3) return null;
    const n = (sectorIdx | 0) + 1;
    if (n < 1 || n > 3) return null;
    const msg = this._pickPhrase([
      `Purple in sector ${n}, mate — lovely pace, keep it tidy!`,
      `Fastest sector ${n} of anyone out there, brilliant driving.`,
      `That's purple sector ${n} — car's really hooked up through there.`,
    ]);
    return this.emit("purple_sector", msg, ENGINEER_PRIORITY.TACTICAL, timeSec, { emotion: "excited", role: "engineer" });
  }

  notifyTrackRecord(timeSec = 0) {
    if (!this.enabled) return null;
    const msg = this._pickPhrase([
      "Get in there! New track record — what a lap!",
      "Yes! That's a brand-new track record — absolute flyer, mate!",
    ]);
    return this.emit("track_record", msg, ENGINEER_PRIORITY.TACTICAL, timeSec, { emotion: "excited", role: "engineer" });
  }

  notifyPitSpeeding(speedKmh = 90, timeSec = 0) {
    if (!this.enabled) return null;
    const kmh = Math.round(Number.isFinite(speedKmh) ? speedKmh : 90);
    return this.emit(
      "pit_speeding",
      `Whoa, easy on entry — we were over the limiter at ${kmh}. Watch that white line next stop.`,
      ENGINEER_PRIORITY.CRITICAL,
      timeSec,
      { emotion: "urgent", role: "engineer" },
    );
  }

  notifyPitComplete(pitSnap, timeSec = 0) {
    this._tiresWarmAnnounced = false;
    this._sawColdTires = true;
    this._damageBoxLatched = false;
    this._boxConfirmed = false;
    if (!this.enabled) return null;
    const dur = Number.isFinite(pitSnap?.serviceDuration) ? pitSnap.serviceDuration.toFixed(1) : "2.5";
    const grade = pitSnap?.stopPrecisionGrade || "good";
    // Name the compound actually fitted (never "slicks" when we just bolted on wets/inters).
    const tyreLbl = normalizeCompoundLabel(
      pitSnap?.nextCompound || pitSnap?.compound || this._cachedTel.compound,
      this._cachedTel.wet,
    ).toLowerCase();
    let msg;
    let emotion = "reassuring";
    if (grade === "pinpoint") {
      msg = `${dur} seconds, spot-on the marks — cracking stop by the crew! Push hard on the out-lap.`;
      emotion = "excited";
    } else if (grade === "long") {
      msg = `${dur} second stop — just a touch long on the marks, no worries, go get 'em on exit.`;
      emotion = "reassuring";
    } else {
      msg = `Clean ${dur} second stop, well done. Couple of corners to get some heat into those new ${tyreLbl}.`;
      emotion = "reassuring";
    }
    return this.emit("pit_complete", msg, ENGINEER_PRIORITY.TACTICAL, timeSec, { emotion, role: "engineer" });
  }

  /**
   * Zero-GC per-frame live telemetry evaluator for conversational pit-wall coaching.
   * Always keeps `_cachedTel` fresh, and emits zero radio cues while `this.enabled === false`.
   */
  update(timeSec, tel) {
    if (!tel) return null;
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    const dt = (this._lastUpdateTime >= 0 && t > this._lastUpdateTime)
      ? clamp(t - this._lastUpdateTime, 0, 0.25)
      : 0.016;
    this._lastUpdateTime = t;

    const speed = Number.isFinite(tel.speed) ? tel.speed : 0;
    const inPit = Boolean(tel.inPit);
    const inRace = Boolean(tel.inRace);

    const flLock = Boolean(tel.frontLeftLock);
    const frLock = Boolean(tel.frontRightLock);
    this._lockLeftHold = (flLock && speed > 16) ? this._lockLeftHold + dt : 0;
    this._lockRightHold = (frLock && speed > 16) ? this._lockRightHold + dt : 0;

    const tFL = Number.isFinite(tel.tireTempFL) ? tel.tireTempFL : (Number.isFinite(tel.frontTireTemp) ? tel.frontTireTemp : 82);
    const tFR = Number.isFinite(tel.tireTempFR) ? tel.tireTempFR : tFL;
    const tRL = Number.isFinite(tel.tireTempRL) ? tel.tireTempRL : (Number.isFinite(tel.rearTireTemp) ? tel.rearTireTemp : 82);
    const tRR = Number.isFinite(tel.tireTempRR) ? tel.tireTempRR : tRL;
    const frontAvg = 0.5 * (tFL + tFR);
    const rearAvg = 0.5 * (tRL + tRR);
    const allAvg = 0.5 * (frontAvg + rearAvg);

    const ct = this._cachedTel;
    ct.playerPos = Number.isFinite(tel.playerPos) ? (tel.playerPos | 0) : ct.playerPos;
    ct.aheadCode = typeof tel.aheadCode === "string" ? tel.aheadCode : "";
    ct.behindCode = typeof tel.behindCode === "string" ? tel.behindCode : "";
    ct.gapAheadSec = Number.isFinite(tel.gapAheadSec) ? tel.gapAheadSec : NaN;
    ct.gapBehindSec = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : NaN;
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

    if (allAvg < 70) this._sawColdTires = true;
    const hotThresh = tel.wet ? 90 : 108;
    this._frontHotHold = (!inPit && speed > 22 && frontAvg > hotThresh) ? this._frontHotHold + dt : 0;
    this._rearHotHold = (!inPit && speed > 22 && rearAvg > hotThresh) ? this._rearHotHold + dt : 0;

    if (!this.enabled) return null;

    // --- PRIORITY 3: Safety & Pit-Hold Calls ---
    if (tel.unsafeReleaseHold) {
      if (!this._unsafeHoldLatched) {
        this._unsafeHoldLatched = true;
        return this.emit("unsafe_hold", "Hold, hold — car coming down the fast lane!", ENGINEER_PRIORITY.CRITICAL, t, { emotion: "urgent" });
      }
      return null;
    }
    this._unsafeHoldLatched = false;

    const frontDmg = ct.frontWingDamage;
    const totalDmg = ct.damage;
    const partFlags = Number.isFinite(tel.partFlags) ? tel.partFlags : 0;
    const heavyDamage = !inPit && (frontDmg >= 0.45 || totalDmg >= 0.42 || (partFlags & 0x07) !== 0);
    if (heavyDamage) {
      if (!this._damageBoxLatched) {
        this._damageBoxLatched = true;
        const dmgMsg = (frontDmg >= 0.35 || (partFlags & 0x01) !== 0)
          ? "Okay, heavy front wing damage — let's box this lap and get a fresh nose on."
          : "That's heavy damage to the car — bring her in this lap so we can get you sorted.";
        return this.emit("damage_box", dmgMsg, ENGINEER_PRIORITY.CRITICAL, t, { emotion: "urgent" });
      }
    } else if (totalDmg < 0.12 && partFlags === 0) {
      this._damageBoxLatched = false;
    }

    if (inPit || speed < 10) return null;

    // --- PRIORITY 2: Tactical Racecraft & Helpful Braking Coaching ---
    if (inRace) {
      if (tel.rivalLockupAhead && tel.rivalLockupCode) {
        const rCode = tel.rivalLockupCode;
        if (rCode !== this._prevRivalLockCode) {
          this._prevRivalLockCode = rCode;
          const ev = this.emit(
            "rival_lockup",
            `${rCode} just locked up right in front of you — get the switchback on exit!`,
            ENGINEER_PRIORITY.TACTICAL,
            t,
            { emotion: "focused" },
          );
          if (ev) return ev;
        }
      } else {
        this._prevRivalLockCode = "";
      }

      const gapAhead = Number.isFinite(tel.gapAheadSec) ? tel.gapAheadSec : Infinity;
      if (tel.drsEligible && gapAhead > 0.05 && gapAhead < 1.0 && tel.aheadCode && (tel.raceElapsedSec ?? 20) > 10) {
        const ev = this.emit(
          "drs_range",
          `You're ${gapAhead.toFixed(1)} behind ${tel.aheadCode} — DRS is yours next zone, nail the exit.`,
          ENGINEER_PRIORITY.TACTICAL,
          t,
          { emotion: "focused" },
        );
        if (ev) return ev;
      }

      const gapBehind = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : Infinity;
      if (gapBehind > 0.05 && gapBehind <= 0.65 && tel.behindCode && (tel.raceElapsedSec ?? 20) > 12) {
        const ev = this.emit(
          "defend_behind",
          `Heads up, ${tel.behindCode} is right on your gearbox, ${gapBehind.toFixed(1)} back — cover the inside.`,
          ENGINEER_PRIORITY.TACTICAL,
          t,
          { emotion: "focused" },
        );
        if (ev) return ev;
      }
    }

    if (this._lockLeftHold >= 0.18 || this._lockRightHold >= 0.18) {
      const sideLabel = (this._lockLeftHold >= 0.18 && this._lockRightHold >= 0.18)
        ? "both fronts"
        : (this._lockLeftHold >= 0.18 ? "the front-left" : "the front-right");
      this._lockupCount++;
      const msg = this._lockupCount >= 2
        ? `Still pinching ${sideLabel} into the corner — try braking a touch earlier and trailing off smoothly as you turn.`
        : `Small lock on ${sideLabel} there — bleed off the pedal a touch earlier on turn-in.`;
      const ev = this.emit("player_lockup", msg, ENGINEER_PRIORITY.TACTICAL, t, { emotion: "focused" });
      if (ev) return ev;
    }

    // --- PRIORITY 1: Stint & Thermal Coaching ---
    const warmTarget = tel.wet ? 68 : 78;
    if (this._sawColdTires && !this._tiresWarmAnnounced && allAvg >= warmTarget && (tel.raceElapsedSec ?? 20) > 10) {
      this._tiresWarmAnnounced = true;
      const msg = this._pickPhrase([
        "Tires are right in the sweet spot now — you can really lean on the car.",
        "Good job bringing the rubber in, full grip's there whenever you want to push.",
      ]);
      const ev = this.emit("tires_ready", msg, ENGINEER_PRIORITY.COACHING, t, { emotion: "reassuring" });
      if (ev) return ev;
    }

    if (this._frontHotHold >= 1.8) {
      const ev = this.emit(
        "tires_hot",
        "Fronts are getting a bit warm — let the car roll mid-corner instead of scrubbing the steering.",
        ENGINEER_PRIORITY.COACHING,
        t,
        { emotion: "reassuring" },
      );
      if (ev) return ev;
    } else if (this._rearHotHold >= 1.8) {
      const ev = this.emit(
        "tires_hot",
        "Rears are starting to overheat a little — be patient on the throttle out of the slow corners.",
        ENGINEER_PRIORITY.COACHING,
        t,
        { emotion: "reassuring" },
      );
      if (ev) return ev;
    }

    const gapBehindP1 = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : 0;
    if (inRace && tel.playerPos === 1 && gapBehindP1 > 1.8 && (tel.raceElapsedSec ?? 0) > 22) {
      this._cleanAirHold += dt;
      if (this._cleanAirHold >= 3.0) {
        const ev = this.emit(
          "clean_air",
          "Nice bit of clean air out front — just hit your marks and look after the tires.",
          ENGINEER_PRIORITY.COACHING,
          t,
          { emotion: "reassuring" },
        );
        if (ev) {
          this._cleanAirHold = 0;
          return ev;
        }
      }
    } else {
      this._cleanAirHold = 0;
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
      utter.volume = 0.92;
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
   * ElevenLabs -> Gemini 2.5 TTS -> OpenAI `gpt-4o-mini-tts` -> Cloudflare Workers AI Deepgram Aura-2 `draco`),
   * played through Web Audio `audio.playRadioVoiceBuffer()` with LRU caching, AbortController preemption,
   * PTT squelch clicks, and -3.5 dB sidechain ducking. Gracefully falls back to speechSynthesis offline.
   */
  speakCue(text, priority = ENGINEER_PRIORITY.COACHING, opts = null) {
    this._spokeInEmit = true;
    const isPreview = Boolean(opts?.preview);
    if (!this.enabled || !text || this.muted || (this.still && !isPreview) || !this.voiceEnabled) return false;

    const prio = clamp(Math.round(Number.isFinite(priority) ? priority : 1), 1, 5);
    if (this._speaking && !(prio > this._speakingPriority || prio >= ENGINEER_PRIORITY.SPOTTER)) {
      return false;
    }

    // Check voice availability BEFORE preempting: if neither neural TTS nor speechSynthesis can
    // speak, leave the current transmission alone instead of killing it and stranding the duck.
    const useNeural = this._canUseNeuralTts();
    const synth = getSpeechSynth();
    if (!useNeural && !synth) return false;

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

    const token = ++this._speechToken;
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
      if (this._speechToken !== token) return;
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
        this._speakWatchdog = null;
        this.audio?.stopRadioVoice?.();
        try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
        finish(true);
      }, ms);
    };

    if (!useNeural) {
      armWatchdog(Math.max(5000, Math.min(11000, textStr.length * 105 + 2000)));
      openRadio();
      return this._speakFallbackBrowser(textStr, token, clickSnap, finish);
    }

    const cacheKey = `${role}|${emotion}|${textStr}`;
    const playDecoded = (audioBuffer) => {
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
