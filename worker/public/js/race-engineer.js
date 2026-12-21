// Intelligent Zero-GC Formula Race Engineer, StrategyAdvisor & Spoken Cockpit Radio Director.
//
// Features:
//   - Unified 5-tier motorsport radio priority arbitration (100% backward compatible with 1..3 tiers):
//       * Tier 5 (SPOTTER):   `three_wide`, `car_left`, `car_right`, `clear_left`, `clear_right`
//       * Tier 4 (VSC_FLAG):  `vsc`, `safety_car`, `yellow_ahead`, `red_flag`, `blue_flag`, `green_flag`
//       * Tier 3 (PIT/CRIT):  `pit_speeding`, `damage_box`, `unsafe_hold`, `final_lap`, `jump_start`, pit-control
//       * Tier 2 (STRATEGY):  quick-radio queries, purple sectors, track records, DRS range, defend, lockups, pit grade
//       * Tier 1 (PACE):      tire warm-up, thermal coaching, clean air, slipstream
//   - Zero-GC 3-lap rolling pace & gap trend tracker (`StrategyAdvisor` / `recordLapGap`)
//   - Interactive Driver Quick-Radio (`query("gap" | "pit" | "tires" | "box", ctx)`)
//   - Unified external radio ingestion (`emitExternal(text, source, priority)`) for `aiRace.onRadio`
//   - Procedural RF pit-wall alert chimes routed through `audio.radioBus` (350–2900 Hz RF bandpass + soft-clip)
//   - Optional Web Speech API spoken cockpit radio (`speakCue`) with instant higher-tier preemption,
//     opening/closing radio PTT clicks & sidechain duck hooks, 100% Node/headless/mute safe.
//   - Zero per-frame heap allocations on hot update paths.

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

  // Priority 2: Strategy / Tactical Racecraft & Milestones (8–20 s)
  purple_sector: 8.0,
  track_record: 20.0,
  drs_range: 14.0,
  defend_behind: 14.0,
  rival_lockup: 12.0,
  player_lockup: 10.0,
  pit_complete: 10.0,
  overtake: 10.0,
  ext_strategy: 5.0,

  // Priority 1: Pace / Stint & Thermal Coaching (18–25 s)
  tires_ready: 25.0,
  tires_hot: 20.0,
  clean_air: 22.0,
  slipstream: 14.0,
  ext_pace: 7.0,
});

const DEFAULT_COOLDOWN_SEC = 12.0;
const GLOBAL_COOLDOWN_SEC = 4.5;
const HIGH_PRIO_HOLD_SEC = 2.2;
const QUERY_DEBOUNCE_SEC = 0.30;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeCompoundLabel(raw, wet = false) {
  if (typeof raw === "string" && raw.trim()) {
    const k = raw.trim().toLowerCase();
    if (k === "soft" || k === "softs" || k === "s" || k === "c5" || k === "c4") return "Softs";
    if (k === "medium" || k === "mediums" || k === "m" || k === "c3") return "Mediums";
    if (k === "hard" || k === "hards" || k === "h" || k === "c2" || k === "c1") return "Hards";
    if (k === "inter" || k === "inters" || k === "intermediate" || k === "intermediates" || k === "i") return "Intermediates";
    if (k === "wet" || k === "wets" || k === "full wet" || k === "full wets" || k === "w") return "Full Wets";
    return raw.trim();
  }
  return wet ? "Intermediates" : "Softs";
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

/**
 * Zero-GC 3-Lap Rolling Pace & Gap Trend Tracker + Interactive Quick-Radio Strategy Advisor.
 * Uses pre-allocated typed arrays and scratch objects so lap logging & pit projection incur zero GC.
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

  /**
   * Zero-alloc 3-lap rolling pace & gap trend update.
   * Negative `aheadDeltaPerLap` means gap ahead is shrinking (player is closing on car ahead).
   * Negative `behindDeltaPerLap` means gap behind is shrinking (car behind is gaining on player).
   */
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

  /** Format concise rolling gap trend string (e.g. "Closing 0.4s/lap on P2", "P4 gaining 0.3s/lap behind"). */
  formatGapTrend(aheadLabel = "car ahead", behindLabel = "car behind") {
    const tr = this._trend;
    if (tr.samplesAhead >= 2 && Math.abs(tr.aheadDeltaPerLap) >= 0.05) {
      const rate = Math.abs(tr.aheadDeltaPerLap).toFixed(1);
      return tr.aheadDeltaPerLap < 0
        ? `Closing ${rate}s/lap on ${aheadLabel}`
        : `${aheadLabel} pulling ${rate}s/lap`;
    }
    if (tr.samplesBehind >= 2 && Math.abs(tr.behindDeltaPerLap) >= 0.05) {
      const rate = Math.abs(tr.behindDeltaPerLap).toFixed(1);
      return tr.behindDeltaPerLap < 0
        ? `${behindLabel} gaining ${rate}s/lap behind`
        : `Pulling ${rate}s/lap on ${behindLabel}`;
    }
    return "";
  }

  /** Zero-alloc projected pit-rejoin calculator from explicit fields or live race standings. */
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
      : (cached?.aheadCode || (pos > 1 ? `P${pos - 1}` : "car ahead"));
    const behindCode = (typeof ctx?.behindCode === "string" && ctx.behindCode)
      ? ctx.behindCode
      : (cached?.behindCode || (pos > 0 ? `P${pos + 1}` : "car behind"));
    const drsActive = Boolean(ctx?.drsActive ?? cached?.drsActive);
    const drsEligible = Boolean(ctx?.drsEligible ?? cached?.drsEligible) || (Number.isFinite(gapAhead) && gapAhead > 0.02 && gapAhead < 1.0);

    // P1 / Leading race
    if (pos === 1 || (!Number.isFinite(gapAhead) && Number.isFinite(gapBehind))) {
      if (Number.isFinite(gapBehind)) {
        let trendBit = "";
        if (tr.samplesBehind >= 2 && tr.behindDeltaPerLap <= -0.05) {
          trendBit = ` — ${behindCode} gaining ${Math.abs(tr.behindDeltaPerLap).toFixed(1)}s/lap behind`;
        } else if (tr.samplesBehind >= 2 && tr.behindDeltaPerLap >= 0.05) {
          trendBit = ` — pulling ${tr.behindDeltaPerLap.toFixed(1)}s/lap`;
        }
        return `P1 — ${behindCode} ${gapBehind.toFixed(1)}s behind${trendBit}.`;
      }
      return "P1 in clean air — manage the pace.";
    }

    if (Number.isFinite(gapAhead)) {
      let aheadPart = `Gap to ${aheadCode} ${gapAhead.toFixed(1)}s`;
      if (tr.samplesAhead >= 2 && tr.aheadDeltaPerLap <= -0.05) {
        aheadPart += ` — Closing ${Math.abs(tr.aheadDeltaPerLap).toFixed(1)}s/lap on ${aheadCode}`;
      } else if (tr.samplesAhead >= 2 && tr.aheadDeltaPerLap >= 0.05) {
        aheadPart += ` — ${aheadCode} pulling ${tr.aheadDeltaPerLap.toFixed(1)}s/lap`;
      }
      const drsPart = drsActive
        ? " — DRS open!"
        : drsEligible
          ? " — DRS active range!"
          : (gapAhead < 1.8 ? " — push for DRS" : "");
      let behindPart = "";
      if (Number.isFinite(gapBehind) && (gapBehind <= 2.5 || (tr.samplesBehind >= 2 && tr.behindDeltaPerLap <= -0.08))) {
        behindPart = `. ${behindCode} ${gapBehind.toFixed(1)}s behind`;
        if (tr.samplesBehind >= 2 && tr.behindDeltaPerLap <= -0.05) {
          behindPart += `, gaining ${Math.abs(tr.behindDeltaPerLap).toFixed(1)}s/lap`;
        }
      }
      return `${aheadPart}${drsPart}${behindPart}.`;
    }

    if (Number.isFinite(ctx?.deltaSec)) {
      const sign = ctx.deltaSec >= 0 ? "+" : "";
      return `Delta ${sign}${ctx.deltaSec.toFixed(2)}s to session best — clear track ahead.`;
    }
    return "Clear track — push to your target lap delta.";
  }

  formatPitQuery(ctx = null, cached = null) {
    const r = this.projectPitRejoin(ctx, cached);
    const lossTxt = r.pitLossSec.toFixed(1);
    let trafficPart;
    if (r.aheadCode && Number.isFinite(r.aheadGapSec)) {
      trafficPart = `rejoin P${r.rejoinPos}, ${r.aheadGapSec.toFixed(1)}s behind ${r.aheadCode}`;
    } else if (r.behindCode && Number.isFinite(r.behindGapSec)) {
      trafficPart = `rejoin P${r.rejoinPos}, ${r.behindGapSec.toFixed(1)}s ahead of ${r.behindCode}`;
    } else {
      trafficPart = `rejoin P${r.rejoinPos} in clean air`;
    }
    let verdict;
    if (r.undercut) {
      verdict = "Undercut is on!";
    } else if (Number.isFinite(r.aheadGapSec) && r.aheadGapSec <= 0.7) {
      verdict = "Tight traffic on exit — watch cold tires.";
    } else {
      verdict = "Clear track on exit.";
    }
    return `Pit loss ${lossTxt}s — ${trafficPart}. ${verdict}`;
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
    const comp = normalizeCompoundLabel(ctx?.compound || ctx?.tireCompound || cached?.compound || (wet ? "Intermediates" : "Mediums"), wet);

    let lifePct = 85;
    if (Number.isFinite(ctx?.tireWear)) {
      lifePct = Math.round((1 - clamp(ctx.tireWear, 0, 1)) * 100);
    } else if (Number.isFinite(ctx?.tireLife)) {
      lifePct = Math.round(ctx.tireLife <= 1 ? clamp(ctx.tireLife, 0, 1) * 100 : clamp(ctx.tireLife, 0, 100));
    } else if (Number.isFinite(cached?.tireWear)) {
      lifePct = Math.round((1 - clamp(cached.tireWear, 0, 1)) * 100);
    }

    const hotThresh = wet ? 90 : 108;
    const tempStatus = (fTemp > hotThresh || rTemp > hotThresh)
      ? "overheating"
      : (fTemp < 68 && rTemp < 68)
        ? "cold"
        : "in window";
    const wearNote = lifePct <= 24
      ? `cliff imminent (${lifePct}% life)`
      : lifePct <= 48
        ? `${lifePct}% life, pit window open`
        : `${lifePct}% life, ${tempStatus}`;

    let flatSpot = Number.isFinite(ctx?.flatSpot) ? ctx.flatSpot : (cached?.flatSpot ?? 0);
    if (ctx?.flatSpots && ctx.flatSpots.length) {
      for (let i = 0; i < ctx.flatSpots.length; i++) {
        if (Number.isFinite(ctx.flatSpots[i]) && ctx.flatSpots[i] > flatSpot) flatSpot = ctx.flatSpots[i];
      }
    }
    const flatNote = flatSpot > 0.15 ? " Flat-spot vibration on braking." : "";

    const fwDmg = Number.isFinite(ctx?.frontWingDamage) ? clamp(ctx.frontWingDamage, 0, 1) : (cached?.frontWingDamage ?? 0);
    const rwDmg = Number.isFinite(ctx?.rearWingDamage) ? clamp(ctx.rearWingDamage, 0, 1) : (cached?.rearWingDamage ?? 0);
    const bodyDmg = Number.isFinite(ctx?.damage) ? clamp(ctx.damage, 0, 1) : (cached?.damage ?? 0);
    let dmgNote = " Aero clean.";
    if (fwDmg >= 0.08) {
      const pct = Math.round(fwDmg * 100);
      dmgNote = pct >= 35
        ? ` Front wing ${pct}% damaged — box for a nose change!`
        : ` Front wing ${pct}% damaged — worth swapping on next stop.`;
    } else if (rwDmg >= 0.12) {
      dmgNote = ` Rear wing ${Math.round(rwDmg * 100)}% damaged — downforce loss in fast corners.`;
    } else if (bodyDmg >= 0.15) {
      dmgNote = ` Chassis ${Math.round(bodyDmg * 100)}% damaged — check balance.`;
    }

    return `${comp} F ${Math.round(fTemp)}°C / R ${Math.round(rTemp)}°C — ${wearNote}.${flatNote}${dmgNote}`;
  }

  formatBoxQuery(boxConfirmed, ctx = null, cached = null) {
    if (!boxConfirmed) {
      return "Stay out — track position priority.";
    }
    const wet = Boolean(ctx?.wet ?? cached?.wet);
    const comp = normalizeCompoundLabel(ctx?.nextCompound || ctx?.compound || cached?.compound, wet);
    const fwDmg = Number.isFinite(ctx?.frontWingDamage) ? clamp(ctx.frontWingDamage, 0, 1) : (cached?.frontWingDamage ?? 0);
    return fwDmg >= 0.15
      ? `Box this lap — crew ready on ${comp}, front wing standing by.`
      : `Box this lap — crew ready on ${comp}.`;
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
    voiceEnabled = false,
    globalCooldownSec = GLOBAL_COOLDOWN_SEC,
  } = {}) {
    this.onRadio = onRadio;
    this.onRadioClick = onRadioClick;
    this.onRadioDuck = onRadioDuck;
    this.onBoxToggle = onBoxToggle;
    this.audio = audio || null;
    this.voiceEnabled = Boolean(voiceEnabled);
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
      pan: 0,
      timeSec: 0,
      boxConfirmed: false,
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
    this._spokeInEmit = false;
    this._cachedVoice = null;
    this._voiceResolved = false;

    this.reset();
  }

  get speaking() {
    return this._speaking;
  }

  get boxConfirmed() {
    return this._boxConfirmed;
  }

  setAudio(audio) {
    this.audio = audio || null;
  }

  setBoxConfirmed(confirmed) {
    this._boxConfirmed = Boolean(confirmed);
    return this._boxConfirmed;
  }

  /** Zero-alloc 3-lap rolling pace & gap trend tracker forwarding to StrategyAdvisor. */
  recordLapGap(lapNum, aheadGapSec, behindGapSec) {
    return this.strategy.recordLapGap(lapNum, aheadGapSec, behindGapSec);
  }

  /** Read latest pre-allocated 3-lap rolling gap trend snapshot (zero alloc). */
  getGapTrend() {
    return this.strategy.getGapTrend();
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

    // Sustained-condition debounce accumulators & stint latches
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

  /**
   * Route procedural RF pit-wall alert chimes (VSC chime, DRS beep, pit-confirm double-chirp)
   * strictly through `audio.radioBus` (350–2900 Hz RF bandpass + soft-clip saturation) when linked.
   */
  _playRfChime(kind) {
    if (!kind || this.muted || this.still || !this.audio) return;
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

  /** Safely cancel any in-flight browser speechSynthesis cue and release sidechain ducking. */
  cancelSpeech() {
    if (this._speakWatchdog !== null) {
      clearTimeout(this._speakWatchdog);
      this._speakWatchdog = null;
    }
    this._speechToken++;
    const wasSpeaking = this._speaking;
    this._speaking = false;
    this._speakingPriority = 0;
    const synth = getSpeechSynth();
    if (synth) {
      try { synth.cancel(); } catch { /* ignore headless/browser quirks */ }
    }
    if (wasSpeaking) {
      this._fireRadioDuck(false);
    }
  }

  /**
   * Core zero-GC unified 5-tier radio event arbiter:
   *   Spotter (5) > VSC/Flag (4) > Pit/Critical (3) > Strategy/Tactical (2) > Pace/Coaching (1)
   * Higher-priority tiers instantly preempt lower tiers, global anti-spam floor, and active TTS.
   * Returns pre-allocated event object if emitted, or `null` if suppressed by cooldown/arbitration.
   */
  emit(category, message, priority = ENGINEER_PRIORITY.COACHING, timeSec = 0, opts = null) {
    if (!category || !message) return null;
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    const prio = clamp(Math.round(Number.isFinite(priority) ? priority : 1), 1, 5);
    const bypassCooldown = Boolean(opts?.bypassCooldown);

    // Per-category cooldown gate (8–25 s on Tier 1/2; tight safety cadence on Tier 3–5)
    if (!bypassCooldown) {
      const catCd = CATEGORY_COOLDOWNS[category] ?? DEFAULT_COOLDOWN_SEC;
      const prevCatT = this._catLastTime[category];
      if (prevCatT !== undefined && (t - prevCatT) < catCd) {
        return null;
      }
    }

    // Strict priority arbitration against global anti-spam floor & active higher-tier hold:
    //   - Tier-5 SPOTTER hold ALWAYS protects active side-by-side safety alerts even on bypassCooldown queries.
    //   - Tier 1/2 wait for globalCooldownSec (4.5 s) unless bypassCooldown (driver query).
    //   - Lower tier NEVER stomps on an active higher-tier callout (Spotter > VSC/Flag > Pit > Strategy > Pace)
    //     during its hold window; equal-or-higher tier >= 3 preempts immediately!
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

    // Procedural RF pit-wall alert chimes routed cleanly through audio.radioBus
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
    ev.pan = pan;
    ev.timeSec = t;
    ev.boxConfirmed = this._boxConfirmed;

    this._spokeInEmit = false;
    this.onRadio?.(message, source, ev);

    if (!this._spokeInEmit && this.voiceEnabled && !this.muted && !this.still) {
      this.speakCue(message, prio, ev);
    }

    return ev;
  }

  /**
   * Unified external radio arbitration (`aiRace.onRadio`, race control, VSC/Flag, pit-control, LLM advisor).
   * Enforces strict priority ordering: Spotter (5) > VSC/Flag (4) > Pit (3) > Strategy (2) > Pace (1).
   */
  emitExternal(text, source = "engineer", priority = null, timeSec = null, opts = null) {
    if (!text) return null;
    const msg = String(text).trim();
    if (!msg) return null;
    const t = this._resolveTimeSec(timeSec);
    // Deduplicate identical external messages within 6.0 s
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

    const ev = this.emit(category, msg, prio, t, click);
    if (ev) {
      this._lastExternalText = msg;
      this._lastExternalTime = t;
    }
    return ev;
  }

  /**
   * Interactive Driver Quick-Radio Queries (`"gap" | "pit" | "tires" | "box"`).
   * Fires a crisp RF-filtered squelch + RF pit-wall chime through `audio.radioBus` and emits
   * an immediate race-engineer tactical callout (bypassing routine 4.5 s anti-spam cooldown).
   */
  query(topic, ctx = null, timeSec = null) {
    if (!topic) return null;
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

    if (norm === "gap") {
      msg = this.strategy.formatGapQuery(ctx, this._cachedTel);
      const gAhead = Number.isFinite(ctx?.gapAheadSec) ? ctx.gapAheadSec : this._cachedTel.gapAheadSec;
      const drsNow = Boolean(ctx?.drsActive ?? ctx?.drsEligible ?? this._cachedTel.drsEligible)
        || (Number.isFinite(gAhead) && gAhead > 0.02 && gAhead < 1.0);
      chime = drsNow ? "drs" : "query";
    } else if (norm === "pit") {
      msg = this.strategy.formatPitQuery(ctx, this._cachedTel);
      prio = ENGINEER_PRIORITY.PIT;
      chime = "query";
    } else if (norm === "tires") {
      msg = this.strategy.formatTiresQuery(ctx, this._cachedTel);
      chime = "query";
    } else {
      // "box": toggle confirmed "Box this lap — crew ready on [Compound]" vs "Stay out — track position priority"
      const nextBox = (ctx && typeof ctx.box === "boolean") ? ctx.box : !this._boxConfirmed;
      this._boxConfirmed = nextBox;
      msg = this.strategy.formatBoxQuery(this._boxConfirmed, ctx, this._cachedTel);
      prio = ENGINEER_PRIORITY.PIT;
      chime = this._boxConfirmed ? "pit_confirm" : "stay_out";
      code = this._boxConfirmed ? "pit_confirm" : "stay_out";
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

    // Opening/closing PTT squelch & -3.5 dB sidechain ducking lifecycle are owned strictly by
    // onRadio/speakCue after emit() clears Spotter-hold arbitration (prevents stuck ducking).
    return this.emit(`query_${norm}`, msg, prio, t, click);
  }

  /** Route an AIRaceManager.pollSpotterEvent() result through unified Spotter/Flag preemption & TTS. */
  submitSpotterEvent(spotEv, timeSec = null) {
    if (!spotEv || !spotEv.code) return null;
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
    return this.emit(code, msg, prio, t, click);
  }

  /** Tier 2 milestone: announce a Purple session-best sector. */
  notifySector(sectorIdx, state, timeSec = 0) {
    if (state !== 3) return null;
    const n = (sectorIdx | 0) + 1;
    if (n < 1 || n > 3) return null;
    return this.emit("purple_sector", `Purple Sector ${n}!`, ENGINEER_PRIORITY.TACTICAL, timeSec);
  }

  /** Tier 2 milestone: announce a new track record lap. */
  notifyTrackRecord(timeSec = 0) {
    return this.emit("track_record", "New track record — mega lap!", ENGINEER_PRIORITY.TACTICAL, timeSec);
  }

  /** Tier 3 safety alert: pit-lane entry speeding infringement. */
  notifyPitSpeeding(speedKmh = 90, timeSec = 0) {
    const kmh = Math.round(Number.isFinite(speedKmh) ? speedKmh : 90);
    return this.emit(
      "pit_speeding",
      `Speeding in the pit lane at ${kmh} km/h — watch the limiter line!`,
      ENGINEER_PRIORITY.CRITICAL,
      timeSec,
    );
  }

  /** Tier 2 pit feedback: announce completed stop time & stop-mark precision grade. */
  notifyPitComplete(pitSnap, timeSec = 0) {
    this._tiresWarmAnnounced = false;
    this._sawColdTires = true;
    this._damageBoxLatched = false;
    this._boxConfirmed = false;
    const dur = Number.isFinite(pitSnap?.serviceDuration) ? pitSnap.serviceDuration.toFixed(2) : "2.50";
    const grade = pitSnap?.stopPrecisionGrade || "good";
    let msg;
    if (grade === "pinpoint") {
      msg = `${dur}s pinpoint stop — push on the out-lap!`;
    } else if (grade === "long") {
      msg = `${dur}s stop — slightly long on the marks, push now!`;
    } else {
      msg = `${dur}s clean stop — bring the fresh slicks up to temperature.`;
    }
    return this.emit("pit_complete", msg, ENGINEER_PRIORITY.TACTICAL, timeSec);
  }

  /**
   * Zero-GC per-frame live telemetry evaluator for proactive damage calls, tactical racecraft,
   * lockup coaching, and stint/thermal updates. Emits at most one callout per call.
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

    // Track sustained lockups & tire thermals cleanly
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

    // Zero-GC snapshot into pre-allocated _cachedTel so quick-radio query() always has live telemetry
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

    // --- PRIORITY 3: Proactive Safety & Pit-Hold Calls ---
    if (tel.unsafeReleaseHold) {
      if (!this._unsafeHoldLatched) {
        this._unsafeHoldLatched = true;
        return this.emit("unsafe_hold", "Hold — fast-lane traffic!", ENGINEER_PRIORITY.CRITICAL, t);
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
          ? "Box this lap — heavy front wing damage!"
          : "Box this lap — heavy structural damage!";
        return this.emit("damage_box", dmgMsg, ENGINEER_PRIORITY.CRITICAL, t);
      }
    } else if (totalDmg < 0.12 && partFlags === 0) {
      this._damageBoxLatched = false;
    }

    if (inPit || speed < 10) return null;

    // --- PRIORITY 2: Tactical Racecraft & Lockup Coaching ---
    if (inRace) {
      // Rival locked up ahead -> take the switchback!
      if (tel.rivalLockupAhead && tel.rivalLockupCode) {
        const rCode = tel.rivalLockupCode;
        if (rCode !== this._prevRivalLockCode) {
          this._prevRivalLockCode = rCode;
          const ev = this.emit(
            "rival_lockup",
            `${rCode} locked up ahead — take the switchback!`,
            ENGINEER_PRIORITY.TACTICAL,
            t,
          );
          if (ev) return ev;
        }
      } else {
        this._prevRivalLockCode = "";
      }

      // DRS range callout ("Gap to XXX 0.7s — DRS range!")
      const gapAhead = Number.isFinite(tel.gapAheadSec) ? tel.gapAheadSec : Infinity;
      if (tel.drsEligible && gapAhead > 0.05 && gapAhead < 1.0 && tel.aheadCode && (tel.raceElapsedSec ?? 20) > 10) {
        const ev = this.emit(
          "drs_range",
          `Gap to ${tel.aheadCode} ${gapAhead.toFixed(1)}s — DRS range!`,
          ENGINEER_PRIORITY.TACTICAL,
          t,
        );
        if (ev) return ev;
      }

      // Rival closing right behind ("XXX 0.5s behind — defend the inside")
      const gapBehind = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : Infinity;
      if (gapBehind > 0.05 && gapBehind <= 0.65 && tel.behindCode && (tel.raceElapsedSec ?? 20) > 12) {
        const ev = this.emit(
          "defend_behind",
          `${tel.behindCode} ${gapBehind.toFixed(1)}s behind — defend the inside`,
          ENGINEER_PRIORITY.TACTICAL,
          t,
        );
        if (ev) return ev;
      }
    }

    // Player front-wheel brake lockup coaching
    if (this._lockLeftHold >= 0.16 || this._lockRightHold >= 0.16) {
      const sideLabel = (this._lockLeftHold >= 0.16 && this._lockRightHold >= 0.16)
        ? "fronts"
        : (this._lockLeftHold >= 0.16 ? "front-left" : "front-right");
      const ev = this.emit(
        "player_lockup",
        `Lockup ${sideLabel} — ease initial brake pressure`,
        ENGINEER_PRIORITY.TACTICAL,
        t,
      );
      if (ev) return ev;
    }

    // --- PRIORITY 1: Stint & Thermal Coaching ---
    const warmTarget = tel.wet ? 68 : 78;
    if (this._sawColdTires && !this._tiresWarmAnnounced && allAvg >= warmTarget && (tel.raceElapsedSec ?? 20) > 10) {
      this._tiresWarmAnnounced = true;
      const ev = this.emit(
        "tires_ready",
        "Tires up to temperature — push now",
        ENGINEER_PRIORITY.COACHING,
        t,
      );
      if (ev) return ev;
    }

    if (this._frontHotHold >= 1.6) {
      const ev = this.emit(
        "tires_hot",
        "Fronts overheating — smooth turn-in",
        ENGINEER_PRIORITY.COACHING,
        t,
      );
      if (ev) return ev;
    } else if (this._rearHotHold >= 1.6) {
      const ev = this.emit(
        "tires_hot",
        "Rears overheating — gentle on throttle exits",
        ENGINEER_PRIORITY.COACHING,
        t,
      );
      if (ev) return ev;
    }

    // Clean air in P1
    const gapBehindP1 = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : 0;
    if (inRace && tel.playerPos === 1 && gapBehindP1 > 1.8 && (tel.raceElapsedSec ?? 0) > 22) {
      this._cleanAirHold += dt;
      if (this._cleanAirHold >= 3.0) {
        const ev = this.emit("clean_air", "Clean air in P1", ENGINEER_PRIORITY.COACHING, t);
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
      // Prefer crisp UK/US motorsport-engineer English voices when present
      if (lang.startsWith("en-gb") || /daniel|george|ryan|arthur|alex|david|guy/i.test(v.name || "")) {
        best = v;
        break;
      }
    }
    this._cachedVoice = best;
    return best;
  }

  /**
   * Optional spoken cockpit radio voice via `window.speechSynthesis`.
   * Strictly guarded for Node/headless/muted/still; higher-priority cues cancel active TTS immediately
   * and fire opening/closing radio PTT clicks + audio sidechain duck cleanly.
   */
  speakCue(text, priority = ENGINEER_PRIORITY.COACHING, opts = null) {
    this._spokeInEmit = true;
    if (!text || this.muted || this.still || !this.voiceEnabled) return false;
    const synth = getSpeechSynth();
    if (!synth) return false;

    const prio = clamp(Math.round(Number.isFinite(priority) ? priority : 1), 1, 5);
    if (this._speaking) {
      if (prio > this._speakingPriority || prio >= ENGINEER_PRIORITY.SPOTTER) {
        if (this._speakWatchdog !== null) {
          clearTimeout(this._speakWatchdog);
          this._speakWatchdog = null;
        }
        try { synth.cancel(); } catch { /* ignore */ }
      } else {
        return false;
      }
    }

    const token = ++this._speechToken;
    this._speaking = true;
    this._speakingPriority = prio;

    // Snapshot immutable click metadata before registering async onend/onerror/watchdog callbacks
    // so overlapping events or suppressed queries never mutate pan/code/source mid-utterance.
    const clickCode = (opts && typeof opts.code === "string" && opts.code) ? opts.code : "engineer";
    const clickSource = (opts && typeof opts.source === "string" && opts.source) ? opts.source : "engineer";
    const clickPan = (opts && Number.isFinite(opts.pan)) ? clamp(opts.pan, -0.9, 0.9) : 0;
    const clickSnap = { code: clickCode, source: clickSource, pan: clickPan };

    try {
      const textStr = String(text);
      const utter = new SpeechSynthesisUtterance(textStr);
      utter.rate = 1.18;
      utter.pitch = 0.96;
      utter.volume = 0.92;
      utter.lang = "en-US";
      const voice = this._pickVoice(synth);
      if (voice) utter.voice = voice;

      const finish = () => {
        if (this._speechToken !== token) return;
        if (this._speakWatchdog !== null) {
          clearTimeout(this._speakWatchdog);
          this._speakWatchdog = null;
        }
        this._speaking = false;
        this._speakingPriority = 0;
        this._fireRadioDuck(false);
        this._fireRadioClick(false, clickSnap);
      };

      utter.onstart = () => {
        if (this._speechToken !== token) return;
        this._fireRadioDuck(true);
      };
      utter.onend = finish;
      utter.onerror = finish;

      if (this._speakWatchdog !== null) {
        clearTimeout(this._speakWatchdog);
        this._speakWatchdog = null;
      }
      // Safety watchdog against Chrome's speechSynthesis onend stall deadlocking -3.5 dB ducking
      this._speakWatchdog = setTimeout(() => {
        this._speakWatchdog = null;
        try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
        finish();
      }, Math.max(4500, Math.min(9000, textStr.length * 110 + 1800)));

      this._fireRadioDuck(true);
      this._fireRadioClick(true, clickSnap);
      synth.speak(utter);
      return true;
    } catch {
      if (this._speechToken === token) {
        if (this._speakWatchdog !== null) {
          clearTimeout(this._speakWatchdog);
          this._speakWatchdog = null;
        }
        this._speaking = false;
        this._speakingPriority = 0;
        this._fireRadioDuck(false);
      }
      return false;
    }
  }
}
