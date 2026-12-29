// One sentence that helps: the turn that cost most, and why.
// Works on two distance traces (speed, brake, throttle and tick per station).
import { TICK_RATE } from "./sim.js";
import { STOCK } from "./car-setup.js";
import { speedPlan, guidePace } from "./guide-lap.js";
import { stationMetres } from "./corner-practice.js";
import { accelAt, brakingAt } from "./car-data.js";

export const RULES = Object.freeze(["brakedEarly", "lateAndWide", "slowApex", "coasted", "lateThrottle", "straight", "offTrack", "inconsistent", "lockedBrakes", "wrongGear", "clean"]);
/** Below this a turn is not worth a word. */
export const QUIET_SEC = 0.08;

const LIMIT = { earlyM: 10, lateM: 6, apexKmh: 6, throttleSec: 0.3, wideM: 0.8, spreadSec: 0.25, coastSec: 0.5 };

/** Bins of the trace that belong to each turn, split half-way between two apexes. */
export function turnWindows(guide, bins) {
  const n = guide.distance.length - 1;
  const at = (station) => Math.max(0, Math.min(bins, Math.round(bins * station / n)));
  let from = 0;
  return guide.turns.map((turn, i) => {
    const next = guide.turns[i + 1];
    const to = next ? at((turn.peakIdx + next.peakIdx) / 2) : bins;
    const entry = Math.max(from, at(turn.start));
    const winFrom = (i === 0 && entry > bins * 0.18) ? Math.max(0, entry - Math.round(bins * 0.14)) : from;
    const w = { index: i, number: i + 1, right: turn.direction > 0, from: winFrom, entry, apex: Math.max(winFrom, Math.min(to, at(turn.peakIdx))), exit: Math.max(winFrom, Math.min(to, at(turn.end))), to };
    from = to;
    return w;
  });
}

const seconds = (g, a, b) => (g.tick[b] - g.tick[a]) / TICK_RATE;

function brakeOnset(brake, from, to) {
  if (!brake) return -1;
  let i = from;
  while (i <= to && brake[i] >= 0.14) i++; // still on the brake from the turn before
  if (i > to) return -1;
  for (; i <= to; i++) if (brake[i] >= 0.2 || (brake[i] >= 0.12 && brake[i + 1] >= 0.12)) return i;
  return -1;
}
// Only suggest an earlier brake point when the driver's own clean lap
// braked earlier in this same zone. Compare first passages at the same
// track stations. A missed station, lift or second application abstains.
export function brakedLater(live, best, tick, setup, wet) {
  const ref = best?.graph, car = best?.setup ?? STOCK;
  if (!ref || best.limits || !!best.wet !== !!wet || car.wing !== setup.wing ||
      car.bias !== setup.bias || car.gearing !== setup.gearing) return false;
  const i = live.cursor;
  if (i < 4 || i > ref.cursor || !(tick >= live.tick[i] && tick - live.tick[i] <= .1*TICK_RATE) ||
      !(live.speed[i] > ref.speed[i] + 2.5) || !(live.brake[i] >= .12)) return false;
  let at = i;
  while (at > 0 && live.brake[at-1] >= .12) at--;
  if (at < 3 || tick - live.tick[at] > 2*TICK_RATE || !(live.speed[at] >= ref.speed[at])) return false;
  // Two trace intervals and 120 ms on the reference, with no brake
  // on the live approach. Both cars must be slowing in the same zone.
  let early = at;
  while (early > 1 && ref.brake[early-1] >= .12 && live.brake[early-1] < .05) early--;
  // A second squeeze is not the first braking point. Reject a release
  // in the reference or either car already braking on the approach.
  for (let j = at; j <= i; j++) if (!(ref.brake[j] >= .12)) return false;
  for (let j = early - 1; j >= 1 && live.tick[early] - live.tick[j] <= TICK_RATE; j--) {
    if (ref.brake[j] >= .12 || live.brake[j] >= .05) return false;
  }
  return at - early >= 2 && ref.tick[at] - ref.tick[early] >= .12*TICK_RATE &&
    ref.brake[at] >= .12 && ref.speed[early] > ref.speed[at] &&
    live.speed[at] > live.speed[i] && ref.speed[at] > ref.speed[i];
}

function slowest(speed, from, to) {
  let at = from;
  for (let i = from; i <= to; i++) if (speed[i] < speed[at]) at = i;
  return at;
}
function throttleOn(g, from, to) {
  if (!g.throttle) return -1;
  for (let i = from; i <= to; i++) if (g.throttle[i] >= 0.6) return i;
  return -1;
}
/** Seconds on neither pedal. Nothing slows and nothing drives the car then, so it is time given away. */
function coasting(g, from, to) {
  if (!g.throttle || !g.brake) return 0;
  let sum = 0;
  for (let i = Math.max(1, from); i <= to; i++) if (g.throttle[i] < 0.08 && g.brake[i] < 0.05) sum += seconds(g, i - 1, i);
  return sum;
}
/** How far outside the reference path the car ran between apex and exit, in metres. */
function ranWide(lap, ref, w) {
  if (!lap.x || !ref.x) return null;
  let far = null;
  for (let i = Math.max(1, w.apex); i <= Math.min(w.to, w.exit + 3); i++) {
    const fx = ref.x[i] - ref.x[i - 1], fz = ref.z[i] - ref.z[i - 1], len = Math.hypot(fx, fz);
    if (len < 0.01) continue;
    const left = ((lap.x[i] - ref.x[i]) * fz - (lap.z[i] - ref.z[i]) * fx) / len;
    const out = w.right ? left : -left;
    if (far === null || out > far) far = out;
  }
  return far;
}

// Match the geometric apex, not two different speed minima. A shift,
// reverse or missing sample within one station of the apex is ambiguous.
function heldGear(trace, i) {
  const gear = trace.gear?.[i];
  return gear >= 1 && gear <= 8 && trace.gear[i - 1] === gear && trace.gear[i + 1] === gear ? gear : 0;
}

// A change in setup, weather or assistance can explain the choice.
export function matchedGearReference(manualLap, setup, wet, reference) {
  const other = reference?.setup ?? STOCK;
  return !!(manualLap && reference?.graph && !reference.limits && !!reference.wet === !!wet &&
    other.wing === setup.wing && other.gearing === setup.gearing && other.bias === setup.bias);
}

/** Everything that can be said about each turn, compared with a reference trace. */
export function turnFacts(lap, reference, guide) {
  if (!lap?.tick || !reference?.tick || !guide?.turns?.length) return [];
  const bins = lap.tick.length - 1;
  return turnWindows(guide, bins).map((w) => {
    // Subtract before converting to seconds so an exact 32-tick loss
    // can't round down below the 80 ms quiet threshold.
    const lostTicks = (from, to) => lap.tick[to] - lap.tick[from] - (reference.tick[to] - reference.tick[from]);
    const lossSec = lostTicks(w.from, w.to) / TICK_RATE;
    const mine = slowest(lap.speed, w.entry, w.exit), theirs = slowest(reference.speed, w.entry, w.exit);
    const lead = Math.max(w.from, w.entry - Math.round(bins * 0.16));
    const a = brakeOnset(lap.brake, lead, w.apex), b = brakeOnset(reference.brake, lead, w.apex);
    const metres = (i) => stationMetres(guide, i / bins);
    const onA = throttleOn(lap, mine, w.to), onB = throttleOn(reference, theirs, w.to);
    let lockBins = 0, lockedAt = -1;
    for (let i = lead; i <= w.apex; i++) {
      if (lap.lockupMask?.[i] & 3) lockBins++;
      if (lockedAt < 0 && lap.frontLocks?.[i]) lockedAt = i;
    }
    // Check both the entire approach and the stretch from the lock's
    // station to the apex. Losses before braking or on exit alone don't
    // implicate a lock. Older graphs only have sampled wheel masks.
    const entryLock = lap.frontLocks
      ? lockedAt >= 0 && Math.min(lostTicks(w.from, w.apex), lostTicks(lockedAt, w.apex)) >= QUIET_SEC * TICK_RATE
      : lockBins >= 3;
    const apexGear = heldGear(lap, w.apex), refGear = heldGear(reference, w.apex);
    return {
      ...w, lossSec,
      straightSec: lostTicks(w.exit, w.to) / TICK_RATE,
      brakeM: a >= 0 && b >= 0 ? metres(a) - metres(b) : null,
      apexKmh: (lap.speed[mine] - reference.speed[theirs]) * 3.6,
      throttleSec: onA >= 0 && onB >= 0 && !reference.planned
        ? seconds(lap, mine, onA) - seconds(reference, theirs, onB) : null,
      wideM: ranWide(lap, reference, w),
      coastSec: reference.planned ? 0 : coasting(lap, lead, w.apex) - coasting(reference, lead, w.apex),
      lockBins, entryLock,
      gear: apexGear, refGear,
      apexGear: apexGear > 0 && refGear > 0 ? apexGear - refGear : 0,
    };
  });
}

function reason(f, offTrack, bins, history, compareGears) {
  if (offTrack?.some((p) => p * bins >= f.from && p * bins <= f.to)) return "offTrack";
  if (f.entryLock) return "lockedBrakes";
  if (f.brakeM !== null && f.brakeM < -LIMIT.earlyM) return "brakedEarly";
  if (f.brakeM !== null && f.brakeM > LIMIT.lateM && f.wideM !== null && f.wideM > LIMIT.wideM) return "lateAndWide";
  if (f.throttleSec !== null && f.throttleSec > LIMIT.throttleSec && f.apexKmh > -2 * LIMIT.apexKmh) return "lateThrottle";
  if (compareGears && Math.abs(f.apexGear) === 1 && Math.abs(f.apexKmh) <= LIMIT.apexKmh &&
      f.straightSec > QUIET_SEC) return "wrongGear";
  if (f.apexKmh < -LIMIT.apexKmh) return "slowApex";
  if (f.coastSec > LIMIT.coastSec) return "coasted";
  if (f.straightSec > 0.6 * f.lossSec) return "straight";
  if (spread(history, f.index) > LIMIT.spreadSec) return "inconsistent";
  return f.apexKmh < 0 ? "slowApex" : "straight";
}

function spread(history, index) {
  const times = (history ?? []).map((lap) => lap?.[index]).filter(Number.isFinite);
  return times.length >= 3 ? Math.max(...times) - Math.min(...times) : 0;
}

const WORDS = {
  brakedEarly: (f) => [`You braked ${Math.round(-f.brakeM)} m early.`, "Brake a little later each lap."],
  lateAndWide: (f) => [`You braked ${Math.round(f.brakeM)} m late and ran wide.`, "Brake sooner and turn in calmly."],
  coasted: (f) => [`You rolled ${f.coastSec.toFixed(1)} s longer on neither pedal.`, "Stay on the throttle longer, then brake harder."],
  slowApex: (f, mph) => {
    const slower = Math.round(-f.apexKmh * (mph ? 0.621371 : 1));
    return [slower >= 1 ? `You were ${slower} ${mph ? "mph" : "km/h"} slower at the apex.` : "You could carry more speed through it.", "Come off the brake sooner."];
  },
  lateThrottle: (f) => [`You were ${f.throttleSec.toFixed(1)} s late on the throttle.`, "Accelerate as soon as the car points out of the turn."],
  straight: (f) => f.straightSec > 0.6 * f.lossSec
    ? ["The gap grew after the exit.", "Compare exit speed and throttle on the lap graph."]
    : ["The gap opened before the exit.", "Compare your entry and apex speeds on the lap graph."],
  offTrack: () => ["You left the track there.", "Slow down more before you turn in."],
  inconsistent: (f, mph, range) => [`Your times there vary by ${range.toFixed(1)} s.`, "Brake at the same place every lap."],
  lockedBrakes: () => ["You locked a front tyre on entry.", "Ease off the brake pedal as speed drops and downforce falls."],
  wrongGear: (f) => [`You used gear ${f.gear} at the apex. The reference used ${f.refGear}.`,
    `Try one gear ${f.apexGear > 0 ? "lower" : "higher"} in practice and compare exit speed.`],
};

/** Time per turn in seconds, to keep for the "inconsistent" rule. */
export const turnTimes = (lap, guide) => turnWindows(guide, lap.tick.length - 1).map((w) => seconds(lap, w.from, w.to));

/**
 * @param {object} o lap, reference: traces; guide; offTrack: fractions of the lap where the car left the road;
 *   history: turnTimes() of earlier laps; unit: "km/h" or "mph"
 * @returns {{turn:number|null, index:number, rule:string, lossSec:number, text:string, tip:string,
 *   worst:{turn:number,index:number,rule:string,lossSec:number,text:string,tip:string}[]}|null} the three worst turns, each with its reason
 */
export function adviceFor({ lap, reference, guide, offTrack = null, history = null, unit = "km/h", than = "", compareGears = true } = {}) {
  const facts = turnFacts(lap, reference, guide);
  if (!facts.length) return null;
  const worst = facts.filter((f) => f.lossSec >= QUIET_SEC).sort((a, b) => b.lossSec - a.lossSec);
  if (!worst.length) {
    const best = facts.reduce((a, b) => (b.lossSec < a.lossSec ? b : a));
    return { turn: null, index: -1, rule: "clean", lossSec: 0, worst: [], tip: "",
      text: best.lossSec <= -QUIET_SEC ? `Clean lap. Your best turn was T${best.number}, ${(-best.lossSec).toFixed(2)} s faster${than ? ` than ${than}` : ""}.` : "Clean lap. No turn cost you time." };
  }
  const three = worst.slice(0, 3).map((f) => {
    const rule = reason(f, offTrack, lap.tick.length - 1, history, compareGears && !reference.planned), [why, tip] = WORDS[rule](f, unit === "mph", spread(history, f.index));
    return { turn: f.number, index: f.index, rule, lossSec: f.lossSec, tip, text: `T${f.number}${guide.turns[f.index]?.name ? ` (${guide.turns[f.index].name})` : ""} cost you ${f.lossSec.toFixed(2)} s. ${why}` };
  });
  return { ...three[0], worst: three };
}

/**
 * A reference for the very first lap on a circuit nobody has driven: the pace plan of the guide,
 * from a standing start, as a trace. Costs a few passes over the centre line, no simulation.
 */
export function plannedReference(track, guide, wet = false, bins = 640) {
  const { lateral, braking } = guidePace(wet);
  const limit = speedPlan(track, lateral, braking, wet), n = track.S, d = guide.distance;
  const v = new Float64Array(n + 1), t = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const ds = d[i + 1] - d[i], push = Math.max(0.4, accelAt(v[i]) * (wet ? 0.85 : 0.96));
    v[i + 1] = Math.min(limit[(i + 1) % n], Math.sqrt(v[i] * v[i] + 2 * push * ds));
    t[i + 1] = t[i] + 2 * ds / Math.max(1, v[i] + v[i + 1]);
  }
  const g = { planned: true, speed: new Float32Array(bins + 1), brake: new Float32Array(bins + 1), throttle: new Float32Array(bins + 1), tick: new Uint32Array(bins + 1) };
  for (let b = 0; b <= bins; b++) {
    const i = Math.min(n, Math.round(n * b / bins)), j = Math.max(0, i - 1), ds = Math.max(0.1, d[i] - d[j]);
    const a = i ? (v[i] * v[i] - v[j] * v[j]) / (2 * ds) : 1;
    g.speed[b] = v[i];
    g.tick[b] = Math.round(t[i] * TICK_RATE);
    const maxBrk = Math.max(braking, brakingAt(v[i], wet));
    g.brake[b] = a < -1.2 ? Math.min(1, -a / maxBrk) : 0;
    g.throttle[b] = a > -0.3 ? 1 : 0;
  }
  return g;
}
