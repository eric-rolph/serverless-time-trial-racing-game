// How fast a rival can go: the engine is the player's, only the driver differs. A rival's pace is one number, `grip`,
// that sets how fast he takes corners, how late he brakes and how early he is back on the throttle. It is solved per
// circuit so that he laps in the time his level asks for.

import { ACCEL, ACCEL_DRS, CAR as KERNEL, COMPOUNDS, DRS, HYBRID, accelAt, boostAccelAt, brakingAt, lateralAt, onCar } from "./car-data.js";
import roster from "../data/rivals.json" with { type: "json" };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Shares of what the car can do at the most, in the lap an author's time stands for
const CORNER = 0.9, BRAKE = 0.8, EXIT = 0.62;
// The rain torque map in vehicle.c acts before drag. Approximate the
// engaged gear from the upshift speed when planning a full-throttle exit.
let UPSHIFT;
onCar(() => { UPSHIFT = KERNEL.gears.map(ratio => KERNEL.shiftUpRpm * KERNEL.wheelRadius * Math.PI / (30 * ratio)); });
const WET_CARE = 0.9;     // nobody goes as near to the limit in the rain
const sideGrip = (v, wet) => (wet ? WET_CARE * lateralAt(v, true) : lateralAt(v, false));

/** The player's car as the rivals need it: everything comes from car-data.js, which is measured on the simulation. */
export const CAR = {};
onCar(() => {
  const top = ACCEL.length - 3, v = top * 5;
  Object.assign(CAR, {
    mass: KERNEL.massKg,
    gears: KERNEL.gears,
    vmax: KERNEL.topSpeed,
    drag: (ACCEL_DRS[top] - ACCEL[top]) / (1 - DRS.drag) / (v * v), // m/s^2 per (m/s)^2
    drsDrag: DRS.drag,
    towDrag: 0.25,         // share of the drag that is gone right behind another car
    boost: (0.93 * HYBRID.powerW) / KERNEL.massKg, // m/s^2 times speed
    boostSec: HYBRID.capacityJ / HYBRID.powerW,    // a full battery lasts this long
    boostFrom: HYBRID.minSpeed,
    // wear: against a medium tyre
    compounds: Object.freeze(Object.fromEntries(COMPOUNDS.map((c) => [c.name[0], Object.freeze({ grip: c.grip, wear: 1 / c.life })])
      .concat([["W", Object.freeze({ grip: 1, wear: 0.5 })]]))),
  });
});

/** Full-throttle acceleration includes drag. Continue drag above the end of
 * the table so a tow or deployment cannot accelerate a car indefinitely. */
export const engineAccel = (v, wet = false) => {
  const pull = v > CAR.vmax ? CAR.drag * (CAR.vmax ** 3 / v - v * v) : accelAt(v);
  if (!wet) return pull;
  let gear = 1;
  while (gear < UPSHIFT.length && v >= UPSHIFT[gear - 1]) ++gear;
  const rain = 0.47 * clamp((7 - gear) / 5, 0, 1);
  return pull - (pull + CAR.drag * v * v) * rain;
};
/** Same normal deployment limit as vehicle.c. No Overtake permission. */
export const boostShare = (v) => {
  if (v <= CAR.boostFrom) return 0;
  const kmh = v * 3.6;
  return clamp(Math.min(1800 - 5 * kmh, 6900 - 20 * kmh) * 1000 / HYBRID.powerW, 0, 1);
};
/** Low gears run into the torque limit first. Use the sampled extra pull
 * there. At high speed the DC power limit tapers to zero. */
export const boostAccel = (v) => v <= CAR.boostFrom ? 0
  : Math.min(Math.max(0, boostAccelAt(v) - accelAt(v)), CAR.boost * boostShare(v) / v);
/** The hardest braking at speed `v`. */
export const brakeAccel = (v, wet = false) => brakingAt(v, wet);

// ---- Tyres --------------------------------------------------------------------------------------------------
/** Laps from which one set of tyres does not last the race, and a stop pays. */
export const STOP_LAPS = 8;
const WEAR_PER_LOAD = 0.014; // in the simulation a medium rear tyre lasts some 25 laps, 40 with a smooth driver and 15 with a rough one
/** What `metres` on a bend of curvature `absK` do to a medium tyre: 1 wears it out. */
export const tyreLoad = (metres, absK) => WEAR_PER_LOAD * 0.001 * metres * (0.7 + 24 * absK);
// On a circuit whose tyres have a life (tyre-life.js) the player's tyre is the kernel's of package 7, and the
// rivals, the engineer and the pit window have to wear as it does: the figures above belong to the older tyre and
// to raceWearRate, and gave a rival's medium 34 % of its tread a lap in a race of ten laps on `gp` where the
// player's lost about 16 %. LIFE_WEAR scales tyreLoad to the kernel's medium (C3) at the guide's steady pace on
// `gp`, driving the car of 2026 at its own pace (tools/tyre-sweep.mjs race gp: 4.0 laps to 75 % of the tread at
// factor 6; 3.9 on rot-916939. With the speeds of the older car it was 4.8, and the figure 0.59; a rival's wear is a straight line in the factor, the kernel's is not quite, so the figure is set for the
// races the game runs, 5 to 20 laps). Softer and harder are the kernel's own steps there, 0.875 and 1.19 times
// the medium's laps. worker/test/tyre-life-rivals.test.js holds both against the kernel, within 15 %.
const LIFE_WEAR = 0.72;
/** Compounds as rivals, engineer and pit window count them on a circuit whose tyres have a life. */
export const LIFE_TYRES = Object.freeze({
  S: Object.freeze({ grip: CAR.compounds.S.grip, wear: LIFE_WEAR / 0.875 }),
  M: Object.freeze({ grip: CAR.compounds.M.grip, wear: LIFE_WEAR }),
  H: Object.freeze({ grip: CAR.compounds.H.grip, wear: LIFE_WEAR / 1.19 }),
  W: CAR.compounds.W,
});
/** There the player's tyre comes apart soon after its tread is worn through (physics/src/tyre2_life.c), at 1.03
 *  on a rival's scale: a rival comes in before his reaches this. */
export const LIFE_WORN_THROUGH = 1;
/** What a lap does to a medium tyre of the older model: 1 wears it out. */
export function lapLoadOf(geom) {
  let lap = 0;
  for (let i = 0; i < geom.S; i++) lap += tyreLoad(geom.segLen[i], Math.abs(geom.kappa[i]));
  return lap;
}
/** The compounds of a race: `life` on a circuit whose tyres have a life. `laps`: how long the circuit says its medium
 *  lasts at real life (surface-map.js, mediumLaps). LIFE_WEAR fits `gp` and circuits as quick as it; a slow one would
 *  wear the rivals up to four times as fast as the player (docs/DRIVING-NEXT.md, question 60). */
export function tyresOf(life, laps = 0, geom = null) {
  if (!life) return CAR.compounds;
  if (!(laps > 0) || !geom) return LIFE_TYRES;
  const medium = 0.75 / (laps * lapLoadOf(geom)), scaled = (c) => ({ grip: LIFE_TYRES[c].grip, wear: LIFE_TYRES[c].wear * medium / LIFE_WEAR });
  return { S: scaled("S"), M: scaled("M"), H: scaled("H"), W: CAR.compounds.W };
}
/** Grip left at this wear. Two worn rear and two better front tyres: a little milder than one worn tyre in the simulation. */
export const tyreCondition = (wear) => 1 - 0.06 * wear - (wear > 0.75 ? 1.2 * (wear - 0.75) ** 2 : 0);
/** How much faster than real life tyres wear in a race of this length: one stop in a long one, a slow finish in a middle one. */
export function raceWearRate(geom, laps) {
  if (!(laps >= 5)) return 1;
  return clamp(1 / (lapLoadOf(geom) * laps * (laps >= STOP_LAPS ? 0.65 : 1.3)), 1, 20);
}

// Speed at which a bend of curvature k takes a given share of the grip: grip / v^2 falls with speed, so it can be looked up
const CURVE_STEP = 0.5;
const FLAT_OUT = 100; // m/s: on a straight the engine sets the limit, not the driver
const curveTable = (wet) => Float64Array.from({ length: FLAT_OUT / CURVE_STEP + 1 }, (_, i) => sideGrip(i * CURVE_STEP, wet) / Math.max(1, (i * CURVE_STEP) ** 2));
const CURVE = [curveTable(false), curveTable(true)];
export function cornerSpeed(k, share, wet = false) {
  const t = CURVE[wet ? 1 : 0], want = Math.abs(k) / share;
  let lo = 0, hi = t.length - 1;
  if (want <= t[hi]) return FLAT_OUT;
  if (want >= t[0]) return 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] > want) lo = m; else hi = m; }
  return Math.max(1, (lo + (t[lo] - want) / (t[lo] - t[hi])) * CURVE_STEP);
}

// ---- The cast -----------------------------------------------------------------------------------------------
// Missed rounds are scored as soon as the season opens. Resolve the same
// roster as the referee before any page can save a classification.
export const CAST = roster.drivers;

/** The rivals of a race: always the same people, whatever the settings are. `out` holds ids of drivers who cannot start. */
export function pickCast(count, playerTeamId = "valenza", out = []) {
  const gone = new Set(out ?? []), spare = CAST.filter((d) => d.reserve && !gone.has(d.id)), field = [];
  for (const d of CAST) {
    if (d.reserve || d.teamId === playerTeamId) continue;
    if (!gone.has(d.id)) { field.push(d); continue; }
    const at = spare.findIndex((r) => r.teamId === d.teamId);
    const sub = spare.splice(at < 0 ? 0 : at, 1)[0];
    if (sub) field.push({ ...sub, teamId: d.teamId, number: d.number });
  }
  field.sort((a, b) => a.pace - b.pace);
  const n = Math.min(count, field.length);
  return Array.from({ length: n }, (_, i) => field[n > 1 ? Math.round((i * (field.length - 1)) / (n - 1)) : 0]);
}

// ---- Levels -------------------------------------------------------------------------------------------------
// A lap time as a multiple of the author's time of the circuit, for the driver in the middle of the field.
const LEVEL_POINTS = [[0, 1.32], [15, 1.18], [45, 1.10], [72, 1.03], [95, 0.97], [100, 0.955]];
export const LEVELS = Object.freeze([
  Object.freeze({ id: "rookie", name: "Rookie", at: 15 }),
  Object.freeze({ id: "club", name: "Club", at: 45 }),
  Object.freeze({ id: "pro", name: "Pro", at: 72 }),
  Object.freeze({ id: "alien", name: "Alien", at: 95 }),
]);
export const ADAPT_MIN = 0.68, ADAPT_MAX = 1.04, ADAPT_STEP = 0.03;

export function levelFactor(level) {
  const x = clamp(Number(level) || 0, 0, 100);
  for (let i = 1; i < LEVEL_POINTS.length; i++) {
    const [b, fb] = LEVEL_POINTS[i], [a, fa] = LEVEL_POINTS[i - 1];
    if (x <= b) return fa + (fb - fa) * ((x - a) / (b - a));
  }
  return LEVEL_POINTS[LEVEL_POINTS.length - 1][1];
}
/** The level whose field laps in `factor` times the author's time. */
export function levelForFactor(factor) {
  let lo = 0, hi = 100;
  for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (levelFactor(m) > factor) lo = m; else hi = m; }
  return Math.round(lo);
}
/** A saved setting of any age -> 0..100, or null for the adaptive field. */
export function levelFromSettings(s) {
  if (Number.isFinite(s?.level) && s.skillMode !== "adaptive") return clamp(s.level, 0, 100);
  return LEVELS.find((l) => l.id === s?.skillMode)?.at ?? null;
}
export function nearestLevel(level) {
  return LEVELS.reduce((a, b) => (Math.abs(b.at - level) < Math.abs(a.at - level) ? b : a));
}

// ---- Chance that can be repeated -----------------------------------------------------------------------------
export function seeded(seed) {
  let a = (Math.imul(seed >>> 0, 2654435761) ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Bell-shaped, about -1..1 with most values near 0 (standard deviation 0.41). */
export const spread = (rand) => (rand() + rand() + rand() + rand()) / 2 - 1;

// ---- The line and the speeds on it ---------------------------------------------------------------------------
const LINE_MARGIN = 1.45;
const _cache = new WeakMap(); // geom -> { dry, wet }

/**
 * The line a driver takes: the straightest way through, on the road. Offsets are positive to the driver's left.
 * `scale` below 1 stays nearer the middle of the road, above 1 uses even more of it.
 */
export function racingLine(track, geom, wet = false, scale = 1) {
  let c = _cache.get(geom);
  if (!c) _cache.set(geom, (c = {}));
  const key = (wet ? "wet" : "dry") + scale;
  if (c[key]) return c[key];
  const S = geom.S, off = new Float64Array(S);
  if (scale !== 1) {
    const full = racingLine(track, geom, wet).off;
    for (let i = 0; i < S; i++) {
      const lim = Math.max(0, track.width[i] / 2 - 1.2);
      off[i] = clamp(full[i] * scale, -lim, lim);
    }
  } else if (wet) {
    // The polished groove is slippery in the rain: less of the line, and a little further out in the corners
    const dry = racingLine(track, geom).off;
    for (let i = 0; i < S; i++) {
      const lim = Math.max(0.5, track.width[i] / 2 - LINE_MARGIN);
      const out = geom.kappa[i] > 0.004 ? 1 : geom.kappa[i] < -0.004 ? -1 : 0;
      const k = clamp((Math.abs(geom.kappa[i]) - 0.004) / 0.018, 0, 1);
      off[i] = clamp(0.45 * dry[i] + out * k * Math.min(1.6, lim * 0.3), -lim, lim);
    }
    smooth(off, 5);
  } else {
    const { sideX, sideZ } = geom, cx = new Float64Array(S), cz = new Float64Array(S), lim = new Float64Array(S);
    for (let i = 0; i < S; i++) {
      cx[i] = track.center[i][0]; cz[i] = track.center[i][2];
      lim[i] = Math.max(0, track.width[i] / 2 - LINE_MARGIN);
      off[i] = clamp(0.8 * geom.lineOff[i], -lim[i], lim[i]);
    }
    const n = 240;
    for (let k = 0; k < n; k++) {
      const st = k < n * 0.35 ? 10 : k < n * 0.7 ? 5 : 2;
      for (let i = 0; i < S; i++) {
        const a = i >= st ? i - st : i - st + S, b = i + st < S ? i + st : i + st - S;
        const mx = (cx[a] + sideX[a] * off[a] + cx[b] + sideX[b] * off[b]) / 2 - cx[i];
        const mz = (cz[a] + sideZ[a] * off[a] + cz[b] + sideZ[b] * off[b]) / 2 - cz[i];
        const want = mx * sideX[i] + mz * sideZ[i];
        const o = off[i] + 0.7 * (want - off[i]);
        off[i] = o < -lim[i] ? -lim[i] : o > lim[i] ? lim[i] : o;
      }
    }
    smooth(off, 2);
  }
  // Metres sideways per metre forward: what a driver must do now to be on the line further on
  const slope = new Float64Array(S), len = new Float64Array(S);
  for (let i = 0; i < S; i++) {
    const a = (i - 2 + S) % S, b = (i + 2) % S;
    slope[i] = (off[b] - off[a]) / (geom.segLen[a] + geom.segLen[(a + 1) % S] + geom.segLen[i] + geom.segLen[(i + 1) % S]);
  }
  // The way along the line, which is shorter than the middle of the road on the inside of a bend
  for (let i = 0; i < S; i++) {
    const n = (i + 1) % S, a = track.center[i], b = track.center[n];
    len[i] = Math.hypot(
      b[0] + geom.sideX[n] * off[n] - a[0] - geom.sideX[i] * off[i],
      b[1] - a[1],
      b[2] + geom.sideZ[n] * off[n] - a[2] - geom.sideZ[i] * off[i],
    ) || geom.segLen[i];
  }
  return (c[key] = { off, slope, len, kappa: lineCurvature(track, geom, off) });
}

function smooth(a, half) {
  const n = a.length, src = Float64Array.from(a);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -half; k <= half; k++) s += src[(i + k + n) % n];
    a[i] = s / (2 * half + 1);
  }
}

function lineCurvature(track, geom, off) {
  const S = geom.S, x = new Float64Array(S), z = new Float64Array(S), k = new Float64Array(S);
  for (let i = 0; i < S; i++) {
    x[i] = track.center[i][0] + geom.sideX[i] * off[i];
    z[i] = track.center[i][2] + geom.sideZ[i] * off[i];
  }
  const R = 3;
  for (let i = 0; i < S; i++) {
    const a = (i - R + S) % S, b = (i + R) % S;
    const ux = x[i] - x[a], uz = z[i] - z[a], vx = x[b] - x[i], vz = z[b] - z[i];
    const lu = Math.hypot(ux, uz) || 1, lv = Math.hypot(vx, vz) || 1;
    k[i] = (2 * Math.asin(clamp((uz * vx - ux * vz) / (lu * lv), -1, 1))) / (lu + lv);
  }
  smooth(k, 2);
  return k;
}

/** How a style spends the same lap time: corner speed, braking, throttle, and its own way of using the line. */
export const STYLE = Object.freeze({
  clean: Object.freeze({ corner: 1.02, brake: 0.98, exit: 1.0, line: 1.0, shift: 0 }),
  late_braker: Object.freeze({ corner: 0.985, brake: 1.12, exit: 0.96, line: 1.0, shift: 5 }),
  defensive: Object.freeze({ corner: 1.0, brake: 1.0, exit: 1.0, line: 0.78, shift: 0 }),
  opportunistic: Object.freeze({ corner: 0.99, brake: 0.98, exit: 1.08, line: 0.92, shift: -6 }),
  charger: Object.freeze({ corner: 1.0, brake: 1.07, exit: 1.05, line: 1.06, shift: 2 }),
});
const EVEN = Object.freeze({ corner: 1, brake: 1, exit: 1, line: 1, shift: 0 });
export const styleOf = (name) => STYLE[name] ?? EVEN;

/** The share of the car's grip a driver of this `grip` uses in corners. */
export const cornerShare = (grip, style = EVEN) => CORNER * grip * grip * style.corner;

// How feet work, middle of 107 stops of seven fast simulator drivers (30 December 2026): the brake builds up in a
// quarter of a second and is let go over 1.4 s, a fifth of it left when half the steering is in; the throttle takes
// 1.9 s from the first touch to the floor. Here: s from nothing to all for both, what is left of the brake and of the
// throttle at the slowest point, and how early braking gives way to turning (1 = share for share, less = nearer to
// the tyre's own limit). With the measured values themselves the field would lose 4 % of its pace.
export const FEET = Object.freeze({ release: 0.7, held: 0.10, squeeze: 0.9, touch: 0.35, share: 0.6 });

/**
 * Fill `out` with the speed a driver of this `grip` dares at every sample, before the engine has its say. `feet`: how
 * quickly he lets the brake go and opens the throttle; without it both work like switches (the author's reference lap).
 */
export function speedsFor(geom, line, grip, style = EVEN, wet = false, out = new Float64Array(geom.S), feet = null) {
  const S = geom.S, seg = line.len, k = line.kappa, side = cornerShare(grip, style);
  const brk = BRAKE * grip ** 1.5 * style.brake, ex = EXIT * grip * grip * style.exit;
  for (let i = 0; i < S; i++) out[i] = cornerSpeed(k[i], side, wet);
  // Backwards from every corner: the brake comes up from what he still holds at the slowest point
  for (let i = 2 * S - 1, foot = 1; i >= 0; i--) {
    const j = i % S, n = (j + 1) % S, v0 = out[n], use = Math.min(1, (v0 * v0 * Math.abs(k[j])) / (side * sideGrip(v0, wet)));
    const v = Math.sqrt(v0 * v0 + 2 * seg[j] * brk * foot * brakingAt(v0, wet) * (feet ? Math.max(feet.held, (1 - use) ** feet.share) : Math.max(0.3, Math.sqrt(1 - use * use))));
    const brakes = v < out[j];
    if (brakes) out[j] = v;
    if (feet) foot = brakes ? Math.min(1, foot + seg[j] / Math.max(5, v) / feet.release) : feet.held;
  }
  for (let i = 0, foot = 1; i < 2 * S; i++) {
    const j = i % S, n = (j + 1) % S, v0 = out[j], g = sideGrip(v0, wet), use = Math.min(1, (v0 * v0 * Math.abs(k[n])) / (side * g));
    const v = Math.sqrt(v0 * v0 + 2 * seg[j] * (0.5 + ex * foot * g * (feet ? Math.sqrt(1 - use) : Math.sqrt(1 - use * use))));
    const opens = v < out[n];
    if (opens) out[n] = v;
    if (feet) foot = opens ? Math.min(1, foot + seg[j] / Math.max(5, v) / feet.squeeze) : feet.touch;
  }
  return out;
}

/**
 * Drive a lap on these speeds with the car's engine, from standstill or flying: its time in ms. `out` gets the speeds.
 * `deploy` is the share of the electric motor's power he uses on every straight, `use` gets the seconds of full power
 * and of braking that decide how much that can be.
 */
export function lapMsOn(line, speeds, wet = false, scale = 1, out = null, standing = false, deploy = 0, use = null) {
  const S = speeds.length, len = line.len, first = standing ? S : 0;
  let v = standing ? 0.1 : Math.min(30, speeds[0] * scale), t = 0, full = 0, slow = 0;
  for (let i = first; i < 2 * S; i++) {
    const j = i % S, n = (j + 1) % S, want = speeds[n] * scale;
    const can = Math.sqrt(Math.max(0.01, v * v + 2 * (engineAccel(v, wet) + deploy * boostAccel(v)) * len[j]));
    const next = Math.max(v < 4 ? 0 : 4, Math.min(want, can));
    if (i >= S) {
      const dt = (2 * len[j]) / (v + next);
      t += dt;
      if (can < want && v > CAR.boostFrom) full += dt * boostShare(v);
      else if (next < v - 6 * dt) slow += dt;
      if (out) out[j] = v;
    }
    v = next;
  }
  if (use) { use.full = full; use.slow = slow; }
  return t * 1000;
}
/** The share of the motor's power he uses on every lap: half of what his brakes win back. The other half is for fights. */
const _use = { full: 0, slow: 0 };
function deployOn(line, speeds, wet) {
  lapMsOn(line, speeds, wet, 1, null, false, 0.3, _use);
  return clamp((0.5 * _use.slow) / Math.max(1, _use.full), 0.05, 0.3);
}

const _tmp = new WeakMap();
const scratch = (geom) => { let a = _tmp.get(geom); if (!a) _tmp.set(geom, (a = new Float64Array(geom.S))); return a; };

/** What a very good flying lap of this circuit takes when nobody has set an author's time yet. */
export function authorMs(track, geom, wet = false) {
  const line = racingLine(track, geom, wet);
  const v = speedsFor(geom, line, 1, EVEN, wet, scratch(geom));
  return Math.round(lapMsOn(line, v, wet, 1, null, false, deployOn(line, v, wet)));
}
/** How much longer a lap from standstill takes than a flying one. */
export function standingLossMs(track, geom, wet = false) {
  const line = racingLine(track, geom, wet), v = speedsFor(geom, line, 0.93, EVEN, wet, scratch(geom));
  return Math.round(lapMsOn(line, v, wet, 1, null, true) - lapMsOn(line, v, wet));
}

/**
 * Speeds with which this style laps in `targetMs`.
 * `sens` is the change of the lap time per change of all speeds (about -0.7): it turns "0.3 % slower" into a speed factor.
 */
export function solvePace(track, geom, targetMs, style = EVEN, wet = false) {
  const line = racingLine(track, geom, wet, style.line), want = targetMs / FOLLOW_LOSS, tmp = scratch(geom), feet = FEET;
  let lo = 0.4, hi = 1.4, deploy = deployOn(line, speedsFor(geom, line, 0.95, style, wet, tmp, feet), wet);
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2, v = speedsFor(geom, line, m, style, wet, tmp, feet);
    if (i === 5) deploy = deployOn(line, v, wet);
    if (lapMsOn(line, v, wet, 1, null, false, deploy) > want) lo = m; else hi = m;
  }
  const grip = (lo + hi) / 2, plan = speedsFor(geom, line, grip, style, wet, undefined, feet);
  const at = lapMsOn(line, plan, wet, 1, null, false, deploy);
  const sens = Math.min(-0.12, (lapMsOn(line, plan, wet, 1.01, null, false, deploy) / at - 1) / 0.01);
  // What is left of the brakes when he stops the car as he does on every lap: that is what a late lunge can use
  const spare = clamp(0.96 - BRAKE * grip ** 1.5 * style.brake, 0.03, 0.17);
  return { grip, plan, sens, line, deploy, spare, apex: nextApex(plan), lapMs: at * FOLLOW_LOSS };
}
/** For every sample the next place where the car is slowest: the point a driver brakes for. */
function nextApex(plan) {
  const S = plan.length, out = new Int32Array(S);
  for (let i = 2 * S - 1, at = 0; i >= 0; i--) {
    const j = i % S;
    if (plan[j] < 90 && plan[j] < plan[(j + 1) % S] && plan[j] <= plan[(j - 1 + S) % S]) at = j;
    out[j] = at;
  }
  return out;
}
/** A driver follows his speeds with a small delay and is never quite on the line. */
const FOLLOW_LOSS = 1.0015;

/** Factor on the speeds that changes the lap time by `share` (0.01 = 1 % slower). */
export const speedFactor = (share, sens) => clamp(1 + share / sens, 0.7, 1.25);

// ---- An adaptive field ---------------------------------------------------------------------------------------
/** Pace as a share of the author's: 1 laps in the author's time, 0.85 is a rookie. */
export const paceOf = (lapMs, author) => clamp(author / lapMs, ADAPT_MIN, ADAPT_MAX);
/** After a clean lap of the player: towards his pace, a small step at a time, whatever the gaps on the road are. */
export function adaptPace(pace, playerLapMs, author) {
  if (!(playerLapMs > 0) || !(author > 0)) return pace;
  return clamp(paceOf(playerLapMs, author), Math.max(ADAPT_MIN, pace * (1 - ADAPT_STEP)), Math.min(ADAPT_MAX, pace * (1 + ADAPT_STEP)));
}
/** A race that was too easy or too hard: the level to offer for the next one, or null. */
export function levelAfterRace(level, place, cars, gapSec, lapSec) {
  if (!Number.isFinite(level) || !(lapSec > 0) || cars < 4) return null;
  const g = gapSec / lapSec; // distance to the next car, in laps
  if (place === 1 && g > 0.06 && level < 100) return clamp(level + (g > 0.15 ? 15 : 8), 0, 100);
  if (place === cars && g > 0.06 && level > 0) return clamp(level - (g > 0.15 ? 15 : 8), 0, 100);
  return null;
}

/** Length of road ahead of each sample without a real corner, and the direction of the corner after it. */
export function straightsAhead(geom, line, minKappa = 0.0075) {
  const S = geom.S, left = new Float32Array(S), turn = new Int8Array(S), k = line.kappa;
  let d = 0, dir = 0;
  for (let i = 2 * S - 1; i >= 0; i--) {
    const j = i % S;
    if (Math.abs(k[j]) > minKappa) { d = 0; dir = Math.sign(k[j]); } else d += geom.segLen[j];
    left[j] = Math.min(d, geom.totalLen); turn[j] = dir;
  }
  return { left, turn };
}
