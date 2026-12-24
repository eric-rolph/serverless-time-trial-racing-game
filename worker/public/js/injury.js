/**
 * injury.js — what a crash does to the people in it. Pure arithmetic: no three.js, no DOM, no clock, no Math.random.
 *
 *   const rec = new CrashRecorder();                       one per car, fed with every tick of the kernel
 *   const blow = rec.step(tick, prev, curr, impacts, narrowOf)     a finished blow, or null
 *   const you = new Harm().reset(trackSeed, 0);            one per person in a cockpit
 *   you.hit(blow)   you.heat(dt, flames, smoke)   you.time(dt, care)      grades only ever rise
 *   you.level  you.awake  you.sign                         "unhurt" "bruised" "hurt" "serious" "critical" "dead"
 *   conditionOf(you)      for DriverScene and RescueDirector          verdict(you)      the two lines of the result page
 *   strike({ v, mass, high, ... }, u)                      somebody on foot, hit by a car or by a flying part
 *
 * Severity is the AIS scale of accident medicine for each part of the body: 0 nothing, 1 bruises, 2 a concussion or a
 * broken bone, 3 serious, 4 severe, 5 critical, 6 not survivable. Inside the model it is a smooth number.
 *
 * A single tick says nothing: a rigid contact is hundreds of g for 2.5 ms. What counts is the change of velocity of one
 * blow (up to 0.15 s) and the way there was to stop in: give of what was hit + crush of the car + stretch of the belts.
 * Mean deceleration is v² / 2d, the peak about twice that, the time 2d / v.
 *
 * Every way to get hurt (WAYS) has its own load and its own curve of risk. g tells something about groups of drivers, not
 * about one of them: of two people in the same crash one walks away. So the curves are as wide as the ones measured, and
 * each driver has one number for each of them, from circuit, tick and person. More speed never helps the same driver.
 * The figures, where they come from and how sure they are: docs/INJURY_DATA.md. tools/injury_real.mjs compares.
 */

export const G = 9.81;
export const REGION = Object.freeze({ HEAD: 0, CHEST: 1, BELLY: 2, ARMS: 3, LEGS: 4, BURNS: 5 });
const { HEAD, CHEST, BELLY, ARMS, LEGS, BURNS } = REGION, REGIONS = 6;

/** What protects a driver. 1 is whole, 0 is missing; a hard blow leaves something in between. */
export const FULL_GEAR = Object.freeze({
  cell: 1,         // survival cell with hoop: keeps its shape
  belts: 1,        // six-point belts: the body slows down with the car, and they give a little
  neck: 1,         // head and neck restraint
  halo: 1,
  helmet: 1,
  headrest: 1,     // foam round the head
  fuelCell: 1,
  overalls: 1,     // fireproof overalls, gloves, balaclava
  extinguisher: 1, // on board
});
export const GEAR = Object.freeze(Object.keys(FULL_GEAR));

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const soft = (v) => (v > 30 ? v : Math.log1p(Math.exp(v))); // max(0, v) without a corner
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ================================================================ chance
/** A whole number from anything that names a circuit. */
export function seedOf(v) {
  if (typeof v === "number") return v >>> 0;
  let h = 2166136261; const s = String(v);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** 0..1 from circuit, tick and person: a lap and its replay end alike. */
export function chance(track, tick, person, salt = 0) {
  let h = Math.imul(track ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(tick + 0x3c6ef372, 0xc2b2ae35) ^ Math.imul(person + 0x1b873593, 0x27d4eb2f) ^ Math.imul(salt + 1, 0x165667b1);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// ================================================================ the way to stop in
/** How far each kind of thing gives way when a car runs into it [m], by COLLIDER_KIND. */
const GIVE = [2.6, 0.75, 0.08, 0, 0, 2.2, 2.2, 1.1, 0.55, 0.9, 0.6];
const GROUND_GIVE = 0.25;
/** How much of it stays a hard edge that can push into the car. */
const STIFF = [0.2, 0.6, 1, 1, 1, 0.05, 0.05, 0.6, 1, 0.9, 0.5];
export const giveOf = (kind) => GIVE[kind] ?? GROUND_GIVE;
/** Crush of the car itself [m]. */
export const CRUSH = Object.freeze({ nose: 0.95, tail: 0.5, side: 0.22, corner: 0.9, roof: 0.06, floor: 0.12 });
/** What the body itself gains over the car [m]: stretch of the belts, foam, seat. */
const RIDE = Object.freeze({ front: 0.12, rear: 0.07, side: 0.06, up: 0.06, roof: 0.07 });
const LOOSE = 0.05; // nothing holds the body: it meets the car after the car has stopped
const MASS = 800;   // kg, car and driver
/** What the car takes before it reaches the driver: energy of nose and front of the cell [J], force of the cockpit side [N]. */
const NOSE_TAKES = 325e3, SIDE_HOLDS = { narrow: 300e3, car: 650e3, wide: 1300e3 };

/** Distance really used at speed v: a slow car does not press a tyre stack flat. */
export const wayOf = (full, v) => full * (1 - Math.exp(-v / 22));
/** Mean and peak deceleration [g] and time [s] of a blow. */
export function pulse(v, way) {
  const mean = v > 0 ? (v * v) / (2 * G * way) : 0;
  return { mean, peak: 2 * mean, time: v > 0 ? (2 * way) / v : 0 };
}
/**
 * Deceleration and its time in one number: the mean g that would do the same harm in 60 ms. A shorter pulse is borne
 * better, a longer one of the same g is no worse (the head criterion HIC counts no more than 36 ms either).
 */
export function load(v, way) {
  if (!(v > 0)) return 0;
  const t = (2 * way) / v;
  return ((v * v) / (2 * G * way)) * (t < 0.06 ? Math.pow(t / 0.06, 0.4) : 1);
}

// ================================================================ from load to injury
/**
 * Ways to get hurt. `by`: how much a blow from the front, the rear, the side, the floor and the roof loads this part.
 * `half`: the load at which half of all drivers reach AIS 1, 2, 3 ..., `sharp`: how narrow the spread around it is
 * (chance = 1 / (1 + (half / load) ^ sharp)). `days`: until he races again. % is "left" or "right".
 */
const way = (id, part, region, by, half, sharp, names, days, o = {}) => Object.freeze({ id, part, region, by, half, sharp, names, days, pair: true, ...o });
export const WAYS = Object.freeze([
  way("brain", "head", HEAD, [1, 0.9, 1.15, 0.6, 1.25], [36, 94, 140, 158, 176, 196], [3, 2.9, 6, 7, 8, 9],
    ["", "a headache", "concussion", "a serious head injury", "a severe head injury", "a severe head injury"], [0, 1, 18, 150, 400, 700], { pair: false }),
  way("neck", "neck", HEAD, [0.8, 1, 1, 0.5, 0.9], [27], [2.6], ["", "a sore neck"], [0, 2], { pair: false }),
  way("skull", "head", HEAD, [1, 0, 0.35, 0, 0.3], [3.5, 3.7, 3.9, 4.3, 5.3, 7.6], [9, 9, 9, 9, 9, 9],
    ["", "a headache", "concussion", "a serious head injury", "a severe head injury", "a severe head injury"], [0, 1, 18, 150, 400, 700], { pair: false }),
  way("ribs", "chest", CHEST, [1, 0.7, 1.3, 0.4, 0.5], [32, 106, 134, 170], [3, 4.2, 5.5, 7],
    ["", "bruised ribs", "broken ribs", "a collapsed lung", "chest injuries"], [0, 2, 18, 38, 120], { pair: false }),
  way("organs", "belly", BELLY, [1, 0.75, 1.05, 0.6, 0.4], [108, 118, 127, 134, 142, 150], [8, 8, 8, 8, 8, 8],
    ["", "bruises from the belts", "a bruised stomach", "internal injuries", "internal injuries", "internal injuries"], [0, 3, 20, 90, 180, 365], { pair: false }),
  way("spine", "back", BELLY, [0.48, 0.72, 0.3, 2, 0.6], [17, 44, 72, 112], [3.4, 4.4, 5, 6],
    ["", "a sore back", "a cracked vertebra", "broken vertebrae", "a back injury"], [0, 3, 78, 130, 700], { pair: false }),
  way("cervical", "neck", BELLY, [0.7, 0.8, 0.9, 0.5, 1.5], [70, 130, 150, 175], [4, 4.5, 6, 8],
    ["", "a stiff neck", "a cracked neck vertebra", "a broken neck vertebra", "a severe neck injury"], [0, 3, 90, 180, 700], { pair: false }),
  way("pelvis", "pelvis", BELLY, [0.65, 0.4, 1.15, 0.7, 0.2], [44, 108, 135, 175], [3, 5, 6, 8],
    ["", "a bruised % hip", "a cracked pelvis", "a broken pelvis", "a broken pelvis"], [0, 2, 60, 98, 180]),
  way("hand", "hand", ARMS, [1, 0.3, 0.8, 0.3, 0.7], [40, 150, 420], [2.2, 2.5, 4],
    ["", "a sprained % wrist", "a broken % wrist", "a badly broken % hand"], [0, 2, 40, 60]),
  way("arm", "arm", ARMS, [0.45, 0.4, 1, 0.3, 1.2], [42, 120, 200], [3, 3.8, 5],
    ["", "a bruised % shoulder", "a broken % collarbone", "a broken % arm"], [0, 2, 30, 90]),
  way("foot", "foot", LEGS, [1, 0.25, 0.5, 0.35, 0.2], [38, 106, 195], [2.8, 3.6, 5],
    ["", "a sprained % ankle", "a broken % foot", "a badly broken % ankle"], [0, 2, 26, 75]),
  way("leg", "leg", LEGS, [0.9, 0.35, 0.85, 0.35, 0.3], [30, 122, 146, 240], [2.6, 4.5, 5, 7],
    ["", "a bruised % knee", "a cracked % shin", "a broken % leg", "two broken legs"], [0, 2, 45, 85, 540]),
  // something comes in at the side of the cockpit [m]
  way("crush", "chest", CHEST, [0, 0, 0, 0, 0], [0.05, 0.11, 0.17, 0.25, 0.33, 0.42], [4, 5, 5, 5, 5, 5],
    ["", "bruises down the % side", "broken ribs on the % side", "an injured % lung", "crushed ribs on the % side", "crushed ribs on the % side"], [0, 3, 20, 60, 180, 365]),
  // a suspension arm, a rail or a post finds its way in: speed [m/s] against something hard. Rare, and it bleeds
  way("pierce", "leg", LEGS, [0, 0, 0, 0, 0], [130, 145, 155, 178, 215, 260], [3.6, 3.8, 4, 4.4, 5, 5],
    ["", "a graze on the % leg", "a cut in the % thigh", "a deep wound in the % thigh", "a deep wound in the % thigh", "a deep wound in the % thigh"], [0, 2, 20, 60, 120, 200]),
]);
const K = WAYS.length, [BRAIN, NECK, SKULL, RIBS, ORGANS, SPINE, CERVICAL, PELVIS, HAND, ARM, FOOT, LEG, INTO, PIERCE] = WAYS.map((_, k) => k);
/** The loads at which a driver whose number is u reaches each grade. The smaller u, the easier he is hurt. */
function limitsOf(k, u, to, at) {
  const { half, sharp } = WAYS[k], p = clamp(u, 1e-9, 1 - 1e-9), odds = p / (1 - p);
  for (let i = half.length - 1; i >= 0; i--) { const h = half[i] * Math.pow(odds, 1 / sharp[i]); to[at + i] = i < half.length - 1 ? Math.min(h, 0.94 * to[at + i + 1]) : h; }
}
function gradeIn(k, x, L, at) {
  const n = WAYS[k].half.length;
  if (x < L[at]) return Math.max(0, x / L[at]);
  for (let i = 1; i < n; i++) if (x < L[at + i]) return i + (x - L[at + i - 1]) / (L[at + i] - L[at + i - 1]);
  return n + (n === 6 ? 0 : 0.99 * (1 - Math.exp(-3 * (x / L[at + n - 1] - 1))));
}
const _limits = new Float64Array(6);
/** Smooth AIS of a load on one of WAYS for a driver whose number is u. */
export function gradeOf(k, x, u = 0.5) { limitsOf(k, u, _limits, 0); return gradeIn(k, x, _limits, 0); }
/** Share of drivers who reach this grade under this load. */
export function riskOf(id, ais, x) {
  const w = WAYS.find((q) => q.id === id); let p = 0;
  for (let i = w.half.length; i >= ais; i--) p = Math.max(p, x > 0 ? 1 / (1 + Math.pow(w.half[i - 1] / x, w.sharp[i - 1])) : 0);
  return p;
}

/** Everything a blow can say. Speeds are the part of the change of velocity in that direction [m/s]. */
export const makeBlow = (o = {}) => ({
  tick: 0, front: 0, rear: 0, side: 0, up: 0, roof: 0, // front: the nose hit something · up: the floor was pushed up
  left: false,      // from the left
  kind: 2,          // COLLIDER_KIND of what took most of it, 0xFFFF the ground
  narrow: false,    // a trunk, a post, the end of a rail
  z: 0,             // where on the car, metres ahead of its middle
  x: 0,             // and to its left
  spin: 0,          // how fast the car turned or rolled during it [rad/s]
  peak: 0,          // g measured on the car, when somebody has measured it: decides the way there was to stop in
  high: false,      // at the height of the driver's head
  mass: 0,          // of something loose
  ...o,
});
const speedOf = (b) => Math.hypot(b.front - b.rear, b.side, b.up - b.roof);
export { speedOf as blowSpeed };
const NARROW = 1 << 3 | 1 << 4 | 1 << 7 | 1 << 8; // trunk, boulder edge, post, mast

const cube = (a, b) => Math.cbrt(a * a * a + b * b * b);
const _dir = new Float64Array(5), _by = new Float64Array(5), _g = new Float64Array(5);
/** How far something has come in at the side of the cockpit [m]. The cell holds up to a point. */
function intoCockpit(b, cell, narrow, firm) {
  const beside = 1 - smooth(0.75, 1.2, Math.abs(b.z - 0.1)); if (!(beside > 0) || !(b.side > 0)) return 0;
  const holds = (narrow ? SIDE_HOLDS.narrow : b.kind === 9 ? SIDE_HOLDS.car : SIDE_HOLDS.wide) * (0.3 + 0.7 * cell);
  return beside * firm * Math.min(1, soft(((0.5 * MASS * b.side * b.side) / holds - 0.1) * 30) / 30);
}
/** How far the front of the car has come back to the feet [m]. */
function intoFeet(b, cell, narrow, firm, give) {
  const crush = CRUSH.nose, takes = NOSE_TAKES * (narrow || b.kind === 9 ? 0.3 : 1) * (0.35 + 0.65 * cell);
  const x = soft((((0.5 * MASS * b.front * b.front * crush) / (crush + give) - takes) / 470e3) * 25) / 25;
  return 0.35 * (1 - Math.exp(-x / 0.35)) * (0.5 + 0.5 * firm);
}
/**
 * Load on each of WAYS from one blow. `gear` may be damaged. Taking something away never lowers a load: tested for
 * every piece. `how` (optional) receives where most of it came from: 0 front, 1 rear, 2 side, 3 floor, 4 roof.
 */
export function loadsOf(b, gear = FULL_GEAR, out = new Float64Array(K), how = null) {
  const give = giveOf(b.kind), at = Math.abs(b.z), narrow = b.narrow || (b.kind < 11 && (NARROW >> b.kind & 1) === 1), firm = STIFF[b.kind] ?? 0.4;
  const cell = gear.cell, held = gear.belts, foam = 0.35 + 0.65 * gear.headrest;
  const stop = (full, ride, v) => LOOSE + (Math.max(LOOSE, wayOf(full, v) + ride) - LOOSE) * (0.12 + 0.88 * held); // without belts the car's own crush helps little
  const D = _dir, g = _g, V = _by;
  V[0] = b.front; V[1] = b.rear; V[2] = b.side; V[3] = b.up; V[4] = b.roof;
  D[0] = stop(give + CRUSH.nose * (0.35 + 0.65 * cell), RIDE.front, b.front);
  D[1] = stop(give + CRUSH.tail, RIDE.rear * foam, b.rear);
  // beside the cockpit there is next to nothing; at the corners the car also turns away
  D[2] = stop(give + CRUSH.side + (CRUSH.corner - CRUSH.side) * smooth(0.6, 1.5, at), RIDE.side * foam, b.side);
  D[3] = stop((b.kind > 10 ? 0.1 : 0) + CRUSH.floor, RIDE.up, b.up);
  D[4] = stop(0.05 + CRUSH.roof, RIDE.roof, b.roof);
  if (b.peak > 0) {
    let m = 0; for (let i = 0; i < 5; i++) if (V[i] > 0) m += (V[i] ** 2 / (2 * G * D[i])) ** 2;
    const k = (2 * Math.sqrt(m)) / b.peak; for (let i = 0; i < 5; i++) D[i] = Math.max(LOOSE, D[i] * k);
  }
  for (let i = 0; i < 5; i++) g[i] = load(V[i], D[i]);

  const side = intoCockpit(b, cell, narrow, firm), feet = intoFeet(b, cell, narrow, firm, give);
  const frame = 1 + 0.9 * (1 - cell), hanging = 1 + 3.5 * (1 - gear.neck), bare = 1 + 0.7 * (1 - gear.helmet), hard = 1 + 0.8 * (1 - gear.headrest);
  const hoop = 1 + 4 * (1 - 0.5 * gear.cell - 0.5 * gear.halo), spin = Math.min(15, b.spin || 0);
  for (let k = 0; k < K; k++) {
    const c = WAYS[k].by; let sum = 0, top = 0, most = 0;
    for (let i = 0; i < 5; i++) {
      let x = c[i] * g[i];
      if (k === BRAIN || k === CERVICAL) x *= i === 0 ? hanging : i === 2 ? hard * (1 + 0.35 * (hanging - 1)) : i === 1 ? hard : i === 4 ? hoop : 1;
      x *= x * x; sum += x; if (x > top) { top = x; most = i; }
    }
    out[k] = Math.cbrt(sum); if (how) how[k] = most;
  }
  // the head goes on when the body is held, and it meets what comes in at the side
  out[BRAIN] = bare * cube(out[BRAIN] * (1 + 1.6 * side), 1.6 * spin);
  if (b.high) { // straight at the head: a rail over the nose, a wheel, another car on top. Has nothing to do with g on the car
    const v = Math.max(b.front, b.side, b.rear, b.roof), open = 1 - gear.halo;
    out[BRAIN] = cube(out[BRAIN], bare * (open * load(v, 0.07) + 0.25 * gear.halo * load(v, 0.35)));
  }
  // pull on the neck [kN]: 50 g on the car pull with 4.98 kN, with a head and neck restraint with 0.93
  const pull = V[0] > 0 || V[2] > 0 ? (Math.hypot(V[0] ** 2 / D[0], 0.35 * V[2] ** 2 / D[2]) / G) * 0.0996 : 0;
  out[SKULL] = pull * (0.187 + 0.813 * (1 - gear.neck));
  for (const k of [RIBS, ORGANS, PELVIS, LEG]) out[k] *= frame;
  out[HAND] *= 1 + 0.02 * spin; out[ARM] = cube(out[ARM], 1.7 * spin); // arms are thrown about, or out of the car
  const nose = b.kind === 9 || narrow ? 1.7 : 1; // a gearbox, a wheel, a trunk: not the whole nose takes it
  out[FOOT] = frame * cube(nose * (1 + 9 * feet) * out[FOOT], 0); out[LEG] *= (0.4 + 0.6 * nose) * (1 + 12 * feet);
  out[INTO] = side;
  out[PIERCE] = frame * firm * Math.hypot(b.front, b.side) * (narrow || b.kind === 1 ? 1.15 : 1);
  return out;
}

// ================================================================ one blow out of many ticks
const RING = 64, WINDOW = 60; // 0.15 s at 400 ticks a second
const TYRE_G = 8; // tyres, wings and gravity cannot do more: what is above comes from a contact
/**
 * Adds up what the car's velocity lost or gained during a contact, in the car's own axes, and keeps the worst 0.15 s.
 * A blow is finished when it has not grown for 60 ms.
 */
export class CrashRecorder {
  constructor() {
    this.ring = new Float64Array(RING * 3); this.at = new Int32Array(RING);
    this.sum = new Float64Array(3); this.kinds = new Float64Array(12);
    this.blow = makeBlow();
    this.reset();
  }
  reset() {
    this.open = false; this.n = 0; this.head = 0; this.best = 0; this.bestTick = 0; this.last = -1e9;
    this.sum.fill(0); this.kinds.fill(0); this.w = this.x = this.z = this.hi = this.thin = this.mass = this.spin = 0;
    this.bx = this.by = this.bz = 0;
    return this;
  }
  /**
   * prev, curr: { linVel, quat } of the kernel before and after the tick. impacts: sim.impacts(). narrowOf(ev): is it thin there?
   * massOf(ev): weight of something loose. Returns a blow (always the same object) once, when it is over.
   */
  step(tick, prev, curr, impacts, narrowOf = null, massOf = null, dt = 1 / 400) {
    const n = impacts ? impacts.length : 0;
    let touched = false;
    for (let i = 0; i < n; i++) {
      const e = impacts[i], k = e.colliderKind;
      if (e.flags & 0x10) continue; // loose things among themselves
      const w = Math.max(e.impulse || 0, 1);
      this.kinds[k < 11 ? k : 11] += w;
      this.w += w; this.x += w * e.localPos[0]; this.z += w * e.localPos[2];
      if (e.localPos[1] > 0.42 && Math.abs(e.localPos[0]) < 0.5 && e.localPos[2] > -0.5 && e.localPos[2] < 0.95) this.hi += w;
      if (narrowOf && narrowOf(e)) this.thin += w;
      if (massOf && k === 10) this.mass = Math.max(this.mass, massOf(e) || 0);
      touched = true;
    }
    if (!this.open) { if (!touched) return null; this.open = true; this.best = 0; this.bestTick = tick; this.first = tick; }
    const turn = curr.angVel; if (turn) this.spin = Math.max(this.spin, Math.sqrt(turn[0] * turn[0] + turn[1] * turn[1] + turn[2] * turn[2]));
    const a = prev.linVel, b = curr.linVel, dx = b[0] - a[0], dy = b[1] - a[1] + G * dt, dz = b[2] - a[2], S = this.sum;
    let cx = 0, cy = 0, cz = 0;
    if (dx * dx + dy * dy + dz * dz > (TYRE_G * G * dt) ** 2) { // into the car's axes
      const q = curr.quat, x = -q[0], y = -q[1], z = -q[2], w = q[3];
      const tx = 2 * (y * dz - z * dy), ty = 2 * (z * dx - x * dz), tz = 2 * (x * dy - y * dx);
      cx = dx + w * tx + y * tz - z * ty; cy = dy + w * ty + z * tx - x * tz; cz = dz + w * tz + x * ty - y * tx;
    }
    const j = this.head * 3;
    if (this.n === WINDOW) { const o = ((this.head - WINDOW + RING) % RING) * 3; S[0] -= this.ring[o]; S[1] -= this.ring[o + 1]; S[2] -= this.ring[o + 2]; }
    else this.n++;
    this.ring[j] = cx; this.ring[j + 1] = cy; this.ring[j + 2] = cz; this.head = (this.head + 1) % RING;
    S[0] += cx; S[1] += cy; S[2] += cz;
    const v = Math.sqrt(S[0] * S[0] + S[1] * S[1] + S[2] * S[2]);
    if (v > this.best + 1e-6) { this.best = v; this.bestTick = tick; this.bx = S[0]; this.by = S[1]; this.bz = S[2]; }
    if (tick - this.bestTick < 24) return null;
    const out = this.best > 0.4 ? this._finish() : null;
    this.reset();
    return out;
  }
  /** What is still open, for the end of a session. */
  flush() { const out = this.open && this.best > 0.4 ? this._finish() : null; this.reset(); return out; }
  _finish() {
    const b = this.blow, w = this.w || 1;
    let k = 0; for (let i = 1; i < 12; i++) if (this.kinds[i] > this.kinds[k]) k = i;
    b.tick = this.first;
    b.front = Math.max(0, -this.bz); b.rear = Math.max(0, this.bz);
    b.side = Math.abs(this.bx); b.left = this.bx < 0; // pushed to the right: hit from the left
    b.up = Math.max(0, this.by); b.roof = Math.max(0, -this.by);
    b.kind = k < 11 ? k : 0xffff; b.z = this.z / w; b.x = this.x / w; b.spin = this.spin; b.high = this.hi > 0.5 * w; b.narrow = this.thin > 0.5 * w; b.mass = this.mass;
    return b;
  }
}

// ================================================================ one person in a cockpit
export const LEVELS = Object.freeze(["unhurt", "bruised", "hurt", "serious", "critical", "dead"]);
/** Who is with them. */
export const CARE = Object.freeze({ NONE: 0, HELPER: 1, MEDIC: 2 });
const LAST_MEANS = 0.12; // below this the heart has stopped
const L0 = new Float64Array(K), L1 = new Float64Array(K), H0 = new Uint8Array(K);
/** What did it, by name: the fifth value of `how` and the ways that have only one cause. */
export const HOW = Object.freeze(["front", "rear", "side", "floor", "roll", "struck", "spin", "intrusion", "fire", "smoke"]);

export class Harm {
  constructor() {
    this.grade = new Float64Array(REGIONS); // smooth AIS of each part
    this.deg = new Float64Array(K);         // and of each of WAYS
    this.sumLoad = new Float64Array(K);
    this.on = new Uint8Array(K);            // 1 left, 2 right
    this.by = new Uint8Array(K);            // index into HOW
    this.limits = new Float64Array(K * 6);  // what this driver can take
    this.injuries = [];                     // worst first: { id, part, side, ais, how, name, days }, renewed by a blow
    this.gear = { ...FULL_GEAR };
    this.saved = new Float64Array(GEAR.length); // how much worse it would have been without each thing
    this.worst = makeBlow();
    this.reset();
  }
  reset(track = 0, person = 0, gear = FULL_GEAR) {
    this.track = seedOf(track); this.person = person;
    Object.assign(this.gear, FULL_GEAR, gear); this.whole = gear;
    this.grade.fill(0); this.deg.fill(0); this.sumLoad.fill(0); this.saved.fill(0); this.on.fill(0); this.by.fill(0); this.injuries = [];
    this.life = 1;          // what is left to live on, falls with bleeding and with a head injury
    this.out = 0;           // seconds until they come round; Infinity: not here
    this.fainted = false; this.later = false; // was unconscious; the head only shows it hours later
    this.smoke = this.burn = this.flames = 0; // doses, 1 is not survivable
    this.gone = false; this.cause = ""; this.blows = 0; this.speed = 0; this.tick = 0; this.trapped = false; this.arm = this.leg = 0;
    this.cpr = this.treated = 0; this.barrier = 0; this.crewHelped = false; this._burned = 0;
    Object.assign(this.worst, makeBlow());
    return this;
  }

  /** One finished blow. Adds to what was there before; nothing is ever healed by a second one. */
  hit(b) {
    const v = speedOf(b); if (!(v > 0.4)) return this;
    if (!this.blows) { this.tick = b.tick; for (let k = 0; k < K; k++) limitsOf(k, chance(this.track, this.tick, this.person, 100 + k), this.limits, k * 6); } // one number for each way to get hurt, the same for every blow of this accident
    this.blows++;
    loadsOf(b, this.gear, L0, H0);
    const before = this.worstGrade, near = b.side > 2 ? (b.left ? 1 : 2) : Math.abs(b.x) > 0.25 ? (b.x > 0 ? 1 : 2) : 0;
    for (let k = 0; k < K; k++) {
      const s = this.sumLoad[k], all = this.sumLoad[k] = Math.cbrt(s * s * s + L0[k] ** 3), g = gradeIn(k, all, this.limits, k * 6);
      if (g <= this.deg[k]) continue;
      if (Math.floor(g) > Math.floor(this.deg[k])) { // this blow did it: where and how
        this.by[k] = k === INTO || k === PIERCE ? 7 : k === BRAIN && b.high ? 5 : (k === BRAIN || k === ARM) && b.spin > 5 && v < 8 ? (b.roof > 1 ? 4 : 6) : H0[k];
        if (WAYS[k].pair && !this.on[k]) this.on[k] = k === INTO ? (b.left ? 1 : 2) : near && chance(this.track, this.tick, this.person, 200 + k) < 0.8 ? near : chance(this.track, this.tick, this.person, 220 + k) < 0.5 ? 1 : 2;
      }
      this.deg[k] = g;
      const r = k === INTO ? (b.z > 0.75 ? LEGS : b.z < -0.25 ? BELLY : CHEST) : WAYS[k].region;
      this.grade[r] = Math.max(this.grade[r], g);
    }
    if (v >= speedOf(this.worst)) Object.assign(this.worst, b);
    this.speed = Math.max(this.speed, v);
    if (v > 6) this._whatHelped(b);
    if (this.grade[ARMS] >= 2 && !this.arm) this.arm = this.deg[HAND] >= this.deg[ARM] ? this.on[HAND] : this.on[ARM];
    if (this.grade[LEGS] >= 1.5 && !this.leg) this.leg = this.on[[FOOT, LEG, PIERCE].reduce((a, k) => (this.deg[k] > this.deg[a] ? k : a), FOOT)] || near || 1;
    // the cockpit has closed round the legs, or something has come in at the side
    if (this.deg[LEG] >= 3.2 || this.deg[INTO] >= 2.6 || this.deg[PIERCE] >= 3) this.trapped = true;
    // consciousness
    const h = Math.max(this.deg[BRAIN], this.deg[SKULL]), wake = chance(this.track, this.tick, this.person, 33);
    if (h >= 3.5) this.out = Infinity; else if (h >= 2.6) this.out = Math.max(this.out, (h - 2.45) * (45 + 90 * wake));
    if (this.worstGrade >= 6 && before < 6) { this.life = 0; this.cause = "blow"; this.out = Infinity; }
    if (this.out > 0) this.fainted = true;
    this.later = h >= 2 && h < 2.3 && !this.fainted;
    // what has done its work is weaker the next time
    const g = this.gear, spent = (k, x) => { g[k] = Math.max(0, g[k] * (1 - clamp(x, 0, 0.95))); };
    spent("cell", 0.85 * smooth(38, 85, v + (b.narrow ? 0.5 : 0) * b.side));
    spent("belts", 0.35 * smooth(55, 95, b.front));
    spent("neck", 0.4 * smooth(50, 95, b.front));
    spent("headrest", 0.9 * smooth(12, 34, b.side + 0.6 * b.rear));
    spent("helmet", 0.7 * smooth(95, 190, L0[BRAIN]));
    if (b.high || b.roof > 3) spent("halo", 0.8 * smooth(14, 48, Math.max(b.front * (b.high ? 1 : 0), b.side * (b.high ? 1 : 0), b.roof * 1.6)));
    this._list();
    return this;
  }
  /** The injuries by name, worst first. Only after a blow, never per frame. */
  _list() {
    const all = this.injuries = [];
    for (let k = 0; k < K; k++) {
      const ais = Math.min(WAYS[k].names.length - 1, Math.floor(this.deg[k] + 1e-9)); if (ais < 1) continue;
      const w = WAYS[k], how = HOW[this.by[k]];
      if (k === SKULL && this.deg[BRAIN] >= this.deg[k]) continue;
      all.push({ id: w.id, part: k === INTO ? (this.worst.z > 0.75 ? "leg" : this.worst.z < -0.25 ? "pelvis" : "chest") : w.part, side: this.on[k], ais, how, name: nameOf(k, ais, this.on[k]), days: Math.round(w.days[ais] * (ais < 2 ? 1 : 0.75 + 0.5 * chance(this.track, this.tick, this.person, 60 + k))), g: this.deg[k] });
    }
    const burned = Math.floor(this.grade[BURNS] + 1e-9);
    if (burned > 0) { const smoke = this.smoke > this.burn; all.push({ id: "burns", part: smoke ? "chest" : burned < 3 ? "hand" : "skin", side: 0, ais: Math.min(5, burned), how: smoke ? "smoke" : "fire", name: smoke ? "smoke in the lungs" : BURNED[Math.min(4, burned)], days: [0, 2, 35, 90, 200, 400][Math.min(5, burned)], g: this.grade[BURNS] }); }
    all.sort((a, b) => b.g - a.g);
  }
  /** Days until he races again, 0 when he starts in the next one. */
  get days() { let d = 0; for (const i of this.injuries) d = Math.max(d, i.days); return d < 4 ? 0 : d; }
  /** Same blow, same person, one thing missing: the difference is what that thing was worth. */
  _whatHelped(b) {
    const worth = (blow) => { loadsOf(blow, this.gear, L1); let worst = 0; for (let k = 0; k < K; k++) worst = Math.max(worst, gradeIn(k, L1[k], this.limits, k * 6)); return worst - this.worstGrade; };
    for (let k = 0; k < GEAR.length; k++) {
      const n = GEAR[k]; if (n === "fuelCell" || n === "overalls" || n === "extinguisher") continue;
      const was = this.gear[n]; this.gear[n] = 0; this.saved[k] = Math.max(this.saved[k], worth(b)); this.gear[n] = was;
    }
    if (b.kind === 0 || b.kind === 1) this.barrier = Math.max(this.barrier, worth({ ...b, kind: 2 }));
  }

  /**
   * Fire and smoke at the driver, both 0..1 as the scene shows them: 1 is standing in the flames, a dense cloud.
   * Thirty seconds in overalls end with burned hands, twenty more are not survivable.
   */
  heat(dt, flames, smoke = 0) {
    if (this.gone || !(dt > 0) || !(flames > 0 || smoke > 0)) return this;
    const g = this.gear, f = clamp(flames, 0, 1) * (1 - 0.45 * g.extinguisher * (this.flames < 25 ? 1 : 0));
    if (flames > 0.02) this.flames += dt;
    this.burn += (dt * f) / (6 + 44 * g.overalls);
    this.smoke += (dt * clamp(smoke, 0, 1)) / (45 + 50 * g.helmet);
    this.grade[BURNS] = Math.max(this.grade[BURNS], burnGrade(this.burn), Math.min(5, this.smoke * 5));
    if (this.smoke > 0.62) { this.out = Math.max(this.out, 30); this.fainted = true; }
    const burned = Math.floor(this.grade[BURNS]); if (burned !== this._burned) { this._burned = burned; this._list(); }
    if (this.burn >= 1 || this.smoke >= 1) this._die(this.burn >= 1 ? "fire" : "smoke");
    return this;
  }
  /** Time passes: somebody comes round, or gets worse. */
  time(dt, care = CARE.NONE) {
    if (this.gone || !(dt > 0)) return this;
    if (care === CARE.MEDIC) { this.treated += dt; if (this.worstGrade >= 4) this.crewHelped = true; }
    if (this.out > 0 && this.out !== Infinity && this.life > 0.4) this.out = Math.max(0, this.out - dt);
    if (this.life <= LAST_MEANS) { // no heartbeat: they try, and sometimes it comes back
      if (care) this.cpr += dt * (care === CARE.MEDIC ? 1 : 0.5);
      const back = this.cause !== "blow" && care === CARE.MEDIC && chance(this.track, this.tick, this.person, 40) < 0.35;
      if (this.cpr > 32 && back) { this.life = 0.3; this.cpr = 0; }
      else if (this.cpr > 55) this._die(this.cause || "late");
      else if (!care) { this.life -= dt / 900; if (this.life < -0.5) this._die(this.cause || "late"); }
      return this;
    }
    let loss = 0;
    for (let r = 0; r < REGIONS; r++) { const g = this.grade[r]; if (r !== ARMS && g > 3.7) loss += Math.exp((g - 5) * (g < 5 ? 4 : 2.3)) / 150; }
    if (loss > 0) {
      this.life -= dt * loss * (care === CARE.MEDIC ? 0.085 * Math.exp(-this.treated / 80) : care ? 0.6 : 1) * (0.7 + 0.6 * chance(this.track, this.tick, this.person, 41));
      if (this.life < 0.4) { this.out = Infinity; this.fainted = true; }
    }
    return this;
  }
  _die(cause) { this.gone = true; this.life = 0; this.out = Infinity; this.cause = cause; }

  get worstGrade() { let g = 0; for (let r = 0; r < REGIONS; r++) if (this.grade[r] > g) g = this.grade[r]; return g; }
  ais(r) { return Math.min(6, Math.floor(this.grade[r] + 1e-9)); }
  /** 0..5, index into LEVELS. "dead" only when nobody can do anything any more. */
  get rank() {
    if (this.gone) return 5;
    const a = Math.floor(this.worstGrade + 1e-9);
    return this.life <= LAST_MEANS || a >= 4 ? 4 : a === 3 ? 3 : a;
  }
  get level() { return LEVELS[this.rank]; }
  get awake() { return !this.gone && this.out <= 0 && this.life > LAST_MEANS; }
  /** What somebody beside them would notice. */
  get sign() {
    if (this.gone) return "dead";
    if (this.life <= LAST_MEANS) return "no pulse";
    if (this.out > 0) return "unconscious";
    if (this.life < 0.6) return "weak";
    return this.grade[HEAD] >= 1.6 ? "dazed" : "awake";
  }
  get canWalk() { return this.awake && this.grade[LEGS] < 2 && this.grade[BELLY] < 2 && this.worstGrade < 3 && this.life > 0.7; }
}
const burnGrade = (d) => (d < 0.3 ? d / 0.3 : d < 0.52 ? 1 + (d - 0.3) / 0.22 : d < 0.72 ? 2 + (d - 0.52) / 0.2 : d < 0.86 ? 3 + (d - 0.72) / 0.14 : Math.min(5.9, 4 + (d - 0.86) / 0.074));

/** Will the fuel system split? 0 no, 1 smoke, 2 fire, 3 flash fire. Only a very hard blow at tank or engine does it. */
export function fuelFire(b, track = 0, person = 0, gear = FULL_GEAR) {
  const near = smooth(1.0, -0.2, b.z) * (b.front > b.side + b.rear ? 0.25 : 1); // the tank is behind the seat, the engine behind that
  const x = near * (b.side * (b.narrow || (b.kind < 11 && NARROW >> b.kind & 1) ? 1.5 : 1) + b.rear + 0.5 * b.front) + 0.25 * b.roof;
  const p = 0.55 * smooth(24, 85, x) * (gear.fuelCell > 0.5 ? 0.4 : 1.6), u = chance(seedOf(track), b.tick, person, 50);
  return u < p * 0.12 ? 3 : u < p ? 2 : u < p * 2.2 ? 1 : 0;
}
/** Time an unhurt driver needs to get out alone [s]. */
export const escapeTime = (u, upsideDown = false) => (7 + 5 * u) * (upsideDown ? 2.2 : 1);

// ================================================================ words and hand-over
/** Share of drivers who live, with a doctor there within a minute or two and with nobody for half an hour, by grade. */
const LIVES = [1, 1, 1, 1, 0.95, 0.4, 0], ALONE = [1, 1, 1, 1, 0.3, 0, 0];
/** The driver as DriverScene, RescueDirector and the medics want to know him. */
export function conditionOf(h, out = {}) {
  const g = h.grade, r = h.rank, top = h.injuries[0], a = Math.min(6, Math.floor(h.worstGrade + 1e-9));
  out.level = h.level; out.sign = h.sign; out.awake = h.awake; out.walk = h.canWalk;
  out.arm = h.arm; out.leg = g[LEGS] >= 1.5 ? h.leg : 0; out.trapped = h.trapped && r > 0;
  out.collar = g[HEAD] >= 2 || g[BELLY] >= 2 || r >= 3; // they do not turn the head before somebody has looked at it
  out.carry = !out.walk || r >= 3;                       // on a stretcher
  out.burned = g[BURNS] >= 2;
  out.name = r === 5 ? "dead" : !out.awake ? "unconscious" : !out.walk ? "hurt" : g[HEAD] >= 1.6 ? "dizzy" : g[LEGS] >= 1.3 ? "limp" : g[CHEST] >= 1 || g[BELLY] >= 1 ? "winded" : "ok";
  out.injuries = h.injuries; out.part = top ? top.part : ""; out.side = top ? top.side : 0; out.how = top ? top.how : "";
  out.fainted = h.fainted; out.wakesIn = h.out; out.later = false;
  const spine = h.deg[SPINE] >= 2 || h.deg[CERVICAL] >= 2 || h.deg[PELVIS] >= 2, bleeds = h.deg[PIERCE] >= 3 || h.deg[ORGANS] >= 3 || h.deg[PELVIS] >= 4 || h.deg[INTO] >= 4;
  out.bleeds = bleeds;
  out.exit = r === 0 ? "alone" : out.trapped ? "cut" : !out.awake || bleeds || h.life < 0.6 ? "at once" : spine || r >= 3 ? "board" : !out.walk || a >= 2 && !(top.part === "head" || top.part === "hand") ? "helped" : "alone";
  out.later = h.later && out.exit === "alone"; // who is lifted out has worse to think about
  out.first = r === 0 ? "" : h.gone || h.life <= LAST_MEANS ? "pulse" : !out.awake ? "airway" : bleeds ? "bleeding" : spine ? "collar" : out.burned ? "cooling" : g[ARMS] >= 2 || g[LEGS] >= 2 ? "splint" : g[HEAD] >= 1.6 ? "questions" : "talk";
  out.urgent = h.gone ? 0 : !out.awake || bleeds || a >= 4 || h.life < 0.6 ? 3 : r >= 3 || out.trapped ? 2 : r === 2 ? 1 : 0;
  out.lives = h.gone ? 0 : LIVES[a]; out.alone = h.gone ? 0 : ALONE[a];
  out.days = h.days;
  return out;
}

const BURNED = ["", "light burns", "burned hands", "serious burns", "severe burns"];
export const nameOf = (k, ais, side = 0) => WAYS[k].names[clamp(ais, 0, WAYS[k].names.length - 1)].replace(/% ?/, side === 1 ? "left " : side === 2 ? "right " : "");
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** Days in words, the way a doctor says it. */
export const timeOut = (d) => (d < 4 ? "" : d < 10 ? "about a week" : d < 25 ? "two or three weeks" : d < 45 ? "about a month" : d < 75 ? "about two months" : d < 110 ? "about three months" : d < 160 ? "four or five months" : d < 260 ? "at least half a year" : "more than a year");

/** The worst one or two injuries in words, "" when there is nothing to say. */
export function injuriesOf(h, most = 2) {
  const [a, ...rest] = h.injuries; if (!a) return "";
  const b = most > 1 ? rest.find((i) => i.part !== a.part && i.ais >= Math.max(1, a.ais - 1) && i.ais >= Math.min(2, a.ais)) : null;
  return b ? `${a.name} and ${b.name}` : a.name;
}

const AGAINST = ["the tyre wall", "the barrier", "the concrete wall", "the tree", "the rock", "a board", "a post", "a post", "the mast", "the other car", "the wreckage"];
const THANKS = {
  cell: "The survival cell kept its shape", belts: "The belts held you in place", neck: "The neck restraint held your head back",
  halo: "The halo kept it away from your head", helmet: "The helmet took the blow to your head", headrest: "The foam round your head softened the blow",
};
/** How the worst injury came about, in one line. */
export function reasonOf(h) {
  const i = h.injuries[0], what = AGAINST[h.worst.kind] ?? "the ground"; if (!i) return "";
  if (i.how === "fire") return "The fire reached your hands before you were out";
  if (i.how === "smoke") return "You breathed the smoke before you were out";
  if (i.how === "intrusion") return i.id === "pierce" ? "A broken part came through into the cockpit" : h.worst.kind === 9 ? "The other car hit the side of your cockpit" : `The side of your cockpit hit ${what}`;
  if (i.how === "struck") return `${capital(what)} struck your helmet`;
  if (i.how === "roll" || i.how === "spin") return i.part === "arm" || i.part === "hand" ? "Your arms were thrown about as the car rolled" : i.part === "back" || i.part === "neck" ? "The car came down on its roll hoop" : "Your head was thrown about as the car rolled";
  if (i.how === "floor") return i.part === "back" ? "The car came down flat and your back took the landing" : "The car came down hard";
  if (i.how === "rear") return i.part === "back" ? `You hit ${what} backwards and the seat pushed up your spine` : i.part === "head" || i.part === "neck" ? `You hit ${what} backwards and your head was thrown back` : `You hit ${what} backwards`;
  if (i.how === "side") return i.part === "head" || i.part === "neck" ? `You hit ${what} sideways and your head was thrown across` : `You hit ${what} sideways, where the car is thinnest`;
  switch (i.part) {
    case "hand": return `Your hands were on the wheel when you hit ${what}`;
    case "foot": case "leg": return `You hit ${what} nose first, and your feet are right behind it`;
    case "back": return `You hit ${what} nose first and your back bent round the belts`;
    case "chest": case "arm": return `You hit ${what} nose first and the belts stopped you`;
    case "head": case "neck": return `You hit ${what} nose first and your head was thrown forward`;
    default: return `Nothing in front of ${what} slowed you down`;
  }
}
/** One line about the driver, one about why. Empty after a crash that nobody would mention. */
export function verdict(h, { race = false, shown = true } = {}) {
  const r = h.rank, b = h.worst, what = AGAINST[b.kind] ?? "the ground", hot = h.flames > 3 || h.smoke > 0.1;
  if (!shown) return h.speed > 14 ? ["You walked away from this crash"] : [];
  if (r === 5 || (r === 4 && h.cause === "blow")) {
    const why = h.cause === "fire" ? "The fire reached you before help could" : h.cause === "smoke" ? "The smoke reached you before help could"
      : h.cause === "late" ? "Help could not reach you in time"
      : b.high && h.gear.halo < 0.3 ? "The blow went straight to your head"
      : b.side > b.front && Math.abs(b.z - 0.1) < 0.9 ? (b.kind === 9 ? "The other car hit the side of your cockpit" : `You hit ${what} with the side of the cockpit`)
      : `Nothing in front of ${what} slowed you down`;
    return ["You did not survive this crash", why];
  }
  if (r === 0 && h.speed < 14 && !hot) return [];
  const list = injuriesOf(h, r >= 3 ? 1 : 2), away = timeOut(h.days);
  let line;
  if (r === 0) line = "You walked away unhurt";
  else if (r === 1) line = `You walked away with ${list}`;
  else if (r === 2) line = `${capital(list)}. Out for ${away || (race ? "this race" : "today")}`;
  else if (r === 3) line = `${capital(list)}. You are in hospital, out for ${away || "some weeks"}`;
  else line = `${capital(list)}. You are in hospital in a critical condition`;
  let why = "", best = 0.8;
  if (r >= 2) why = h.later && h.injuries[0].part === "head" ? "You felt fine at first, the headache came an hour later" : reasonOf(h);
  else if (hot && h.burn < 1) why = h.gear.extinguisher && h.flames < 25 ? "The extinguisher on board held the fire back" : "The fireproof overalls gave you time to get out";
  else {
    if (h.barrier > best) { best = h.barrier; why = b.kind === 0 ? "The tyre wall gave way and slowed you down" : "The barrier gave way and slowed you down"; }
    if (b.high && h.saved[GEAR.indexOf("halo")] > 0.5) { best = 99; why = `The halo took the hit from ${what}`; }
    for (let k = 0; k < GEAR.length; k++) if (h.saved[k] > best && THANKS[GEAR[k]]) { best = h.saved[k]; why = THANKS[GEAR[k]]; }
  }
  if (h.crewHelped && r >= 4) why = "The medics reached you in time";
  return why ? [line, why] : [line];
}
/** The same about somebody else, for engineer and announcer. No numbers, no guesses, never a joke. */
export function newsOf(h, who = "The driver") {
  const r = h.rank;
  return r === 0 ? `${who} is out of the car and fine.` : r === 1 ? `${who} is out of the car. A few bruises.`
    : r === 2 ? `${who} is hurt but awake. The medics are there.` : `${who} is hurt. The medics are with ${who === "The driver" ? "them" : "him"}. No more for now.`;
}

// ================================================================ people on foot
const DEATH = [[0, -9], [20, -4.6], [37, -2.1972], [51, -1.0986], [68, 0], [80, 1.0986], [93, 2.1972], [150, 7]];
const SEVERE = [[0, -9], [14, -4.2], [26, -2.1972], [37, -1.0986], [50, 0], [63, 1.0986], [74, 2.1972], [120, 7]];
function curve(P, v) {
  if (v <= 0) return 0;
  let i = 1; while (i < P.length - 1 && v > P[i][0]) i++;
  const [a, x] = P[i - 1], [b, y] = P[i];
  return 1 / (1 + Math.exp(-(x + ((y - x) * (v - a)) / (b - a))));
}
/** Share of people on foot who die, or are severely hurt (AIS 4 and more), when a car hits them at v km/h. */
export const deathRisk = (v) => curve(DEATH, v);
export const severeRisk = (v) => Math.max(curve(SEVERE, v), curve(DEATH, v));

/** What a struck person is like afterwards. */
export const STATE = Object.freeze({ NONE: 0, SHAKEN: 1, WALKING: 2, SITTING: 3, WEAK: 4, STILL: 5, DEAD: 6 });
export const STATE_NAME = Object.freeze(["untouched", "shaken", "walking hurt", "sitting hurt", "lying, moving weakly", "lying still", "dead"]);
/**
 * Somebody on foot is hit.
 *   v     speed of the thing towards them [m/s]      mass  [kg], a car by default
 *   high  height of the hit, 0 feet .. 1 crown       hard  1 steel or a wheel, 0.15 foam
 *   graze 0 full, 1 only brushed                     cover 0 none .. 1 a barrier that held
 *   child children are never hit, hurt or killed: whoever asks gets NONE. A fixed rule, not a chance.
 * u is a number from chance(). The same u and a faster thing never give a better end.
 */
export function strike({ v, mass = 800, high = 0.45, hard = 1, graze = 0, cover = 0, child = false }, u, out = {}) {
  out.state = STATE.NONE; out.ais = 0; out.region = BELLY; out.down = false; out.push = 0;
  if (child) return out;
  const head = high > 0.86, legs = high < 0.42, part = head ? 7 : legs ? 14 : 38; // the share of the body that has to be moved at once
  const kmh = Math.max(0, v) * 3.6 * (mass / (mass + part)) * clamp(hard, 0, 1) * (1 - 0.75 * clamp(graze, 0, 1)) * (1 - clamp(cover, 0, 1));
  out.region = head ? HEAD : legs ? LEGS : high > 0.62 ? CHEST : BELLY;
  out.push = (Math.max(0, v) * (1 - clamp(cover, 0, 1)) * (1 - 0.7 * clamp(graze, 0, 1)) * mass) / (mass + 78);
  if (kmh < 2.5) return out;
  // a light thing at the legs breaks a leg, it does not kill
  const deadly = legs && mass < 200 ? 0.45 : 1, x = kmh * deadly;
  const p6 = deathRisk(x), p4 = Math.max(p6, severeRisk(x)), p3 = Math.max(p4, severeRisk(x * 1.4)), p2 = Math.max(p3, severeRisk(kmh * 2.1)), p1 = Math.max(p2, 1 - Math.exp(-((kmh / 9) ** 2)));
  out.ais = u < p6 ? 6 : u < p4 ? (u < p6 + (p4 - p6) * 0.5 ? 5 : 4) : u < p3 ? 3 : u < p2 ? 2 : u < p1 ? 1 : 0;
  out.state = [STATE.SHAKEN, STATE.WALKING, STATE.SITTING, STATE.WEAK, STATE.STILL, STATE.STILL, STATE.DEAD][out.ais];
  out.down = out.ais >= 2 || out.push > 2.2;
  return out;
}
/** Bystanders keep somebody alive; without anybody a critical injury ends within minutes. */
export const holdsOut = (ais, u) => (ais >= 6 ? 0 : ais === 5 ? 70 + 260 * u : ais === 4 ? 900 + 1500 * u : Infinity);

// ================================================================ the setting
export const SETTING = "sttr-injuries";
/** "Serious injuries: shown / not shown", shown unless somebody has chosen otherwise. */
export function injuriesShown(storage = globalThis.localStorage) {
  try { return storage?.getItem(SETTING) !== "hidden"; } catch { return true; }
}
const NOBODY = Object.freeze([]);
/** Not shown: a driver is shaken at worst. What the crash means for the race stays with the real numbers. */
export function mildCondition(h, out = {}) {
  conditionOf(h, out);
  if (h.rank < 2 && h.awake) return out;
  return Object.assign(out, { level: "bruised", sign: "dazed", name: "dizzy", awake: true, walk: true, arm: 0, leg: 0, trapped: false, collar: false, carry: false, burned: false,
    injuries: NOBODY, part: "", side: 0, how: "", fainted: false, wakesIn: 0, later: false, bleeds: false, exit: "alone", first: "talk", urgent: 0, lives: 1, alone: 1, days: 0 });
}
