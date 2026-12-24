#!/usr/bin/env node
// How often is anybody hurt? Thousands of crashes in the real kernel, judged by injury.js.
//
//   node tools/injury_batch.mjs [--tracks a.bin,b.bin] [--count 3000] [--each 60] [--json out.json] [--deaths] [--anywhere] [--no-checks]
//
// Racing accidents: the guide driver laps a circuit with all its barriers, makes a mistake somewhere (brakes too late,
// spins, turns in too far, loses the rear on the throttle) and then stands on the brake like anybody would.
// Mistakes happen where the car is near its limit: braking, turning in, coming out. Everywhere else, at full speed on a
// straight as well, they are a tenth as frequent. --anywhere spreads them evenly over the lap instead, which is harsher.
// Every spot of the lap is used once for each kind: many repeats at a few spots say little about what is rare.
// Set pieces: the car is thrown at one obstacle, nose, side or tail first, along a wall, on its roof, over a fence.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: {
  tracks: { type: "string" }, count: { type: "string", default: "3000" }, each: { type: "string", default: "60" },
  json: { type: "string" }, checks: { type: "boolean", default: true }, deaths: { type: "boolean", default: false }, anywhere: { type: "boolean", default: false },
}, allowNegative: true });
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const js = (name) => import(pathToFileURL(join(root, "worker/public/js", name)).href);
const { Sim, FLAG } = await js("sim.js");
const { parseTrack } = await js("track.js");
const { buildWorldColliders } = await js("world-colliders.js");
const { guideLap } = await js("guide-lap.js");
const { CrashRecorder, Harm, LEVELS, CARE, fuelFire, blowSpeed } = await js("injury.js");

const wasmFile = [join(root, "worker/assets/sim.wasm"), join(root, "assets/practice/ar01.wasm")].find(existsSync);
const wasm = new WebAssembly.Module(readFileSync(wasmFile));
const files = args.tracks ? args.tracks.split(",") : ["gp", "club", "week-902651", "rot-916936"].map((d) => join(root, "assets/tracks", d, "track.bin")).filter(existsSync);
const COUNT = +args.count, EACH = +args.each, HZ = 400;
let seed = 1;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const between = (a, b) => a + (b - a) * rnd();

// ---------------------------------------------------------------- the kernel's memory
const heap = (sim) => new Uint8Array(sim.e.memory.buffer);
let copy = null;
const keep = (sim) => { const h = heap(sim); if (!copy || copy.length !== h.length) copy = new Uint8Array(h.length); copy.set(h); };
const back = (sim) => { heap(sim).set(copy); };
/** Where Box3D keeps the velocity of the car: the copy that changes something. */
function velocityAt(sim) {
  const s = sim.state(), f = new Float32Array(sim.e.memory.buffer), L = s.linVel.map(Math.fround), W = s.angVel.map(Math.fround), saved = heap(sim).slice();
  for (let i = f.length - 6; i >= 0; i--) {
    if (f[i] !== L[0] || f[i + 1] !== L[1] || f[i + 2] !== L[2] || f[i + 3] !== W[0] || f[i + 5] !== W[2]) continue;
    f[i] = 17; sim.step(0, 0, 0, 0);
    const moved = Math.abs(sim.state().linVel[0] - 17) < 1.5;
    heap(sim).set(saved);
    if (moved) return i;
  }
  throw new Error("the car's velocity was not found in the kernel");
}

// ---------------------------------------------------------------- one crash
const rec = new CrashRecorder(), harm = new Harm();
let people = 0;
/** Steps until the car is still. drive(i, state) -> [steer, throttle, brake, flags]. */
function crash(sim, track, seconds, drive, thin) {
  rec.reset(); harm.reset(track, 0);
  let prev = sim.state(), still = 0, blows = 0, worst = 0, fire = 0, t0 = 1e6 + people++ * 7919; // another day each time
  let hit = "";
  const done = (b) => { if (!b) return; const r = harm.rank; harm.hit(b); if (args.deaths && harm.rank > r) hit += ` ${LEVELS[harm.rank]} from kind ${b.kind}${b.narrow ? " thin" : ""} at z ${b.z.toFixed(1)}: ${["front", "rear", "side", "up", "roof"].filter((k) => b[k] > 1).map((k) => `${k} ${b[k].toFixed(0)}`).join(" ")} m/s;`; blows++; worst = Math.max(worst, blowSpeed(b)); fire = Math.max(fire, fuelFire(b, track, people)); };
  for (let i = 0; i < seconds * HZ && still < HZ / 2; i++) {
    const [a, b, c, d] = drive(i, prev);
    sim.step(a, b, c, d);
    const curr = sim.state();
    done(rec.step(t0 + i, prev, curr, sim.impacts(), thin));
    prev = curr;
    still = curr.speed < 0.5 ? still + 1 : 0;
  }
  done(rec.flush());
  const early = harm.rank;
  for (let t = 0; t < 30; t += 0.5) harm.time(0.5, CARE.NONE); // until the medics are there
  for (let t = 0; t < 1200; t += 1) harm.time(1, CARE.MEDIC);
  return { hit, blows, worst, early, rank: harm.rank, ko: !harm.awake || harm.out > 0, fire, grades: [...harm.grade], days: harm.days, bones: harm.injuries.some((j) => j.ais >= 2 && !["brain", "skull", "organs", "pierce", "burns"].includes(j.id)), parts: harm.injuries.filter((j) => j.ais >= 2).map((j) => j.part) };
}
const row = (name) => ({ name, n: 0, levels: LEVELS.map(() => 0), out: 0, fire: 0, sum: 0, worst: 0 });
function add(r, c) { r.n++; r.levels[c.rank]++; if (c.early >= 2 && c.grades[0] >= 2) r.out++; if (c.fire >= 2) r.fire++; r.sum += c.worst; r.worst = Math.max(r.worst, c.worst); }
const pct = (a, n) => ((100 * a) / Math.max(1, n)).toFixed(a && a / n < 0.0095 ? 2 : a === n || !a ? 0 : 1).padStart(6);
const print = (r) => console.log(r.name.padEnd(34) + String(r.n).padStart(6) + r.levels.map((x) => pct(x, r.n)).join("") + pct(r.out, r.n) + pct(r.fire, r.n) + (r.sum / Math.max(1, r.n)).toFixed(1).padStart(8) + r.worst.toFixed(1).padStart(7));
const head = (what) => console.log(`\n${what.padEnd(34)}${"count".padStart(6)}${LEVELS.map((l) => l.slice(0, 6).padStart(6 + (l.length > 6 ? 0 : 0))).join("")}  head  fire   dv m/s   max   (levels, concussion or worse and fire in %)`);

// ---------------------------------------------------------------- racing accidents
const MISTAKES = {
  "brakes too late": (T) => { const wait = between(0.25, 0.9); return (i, s) => (i < wait * HZ ? [T.steer, 65535, 0, 0] : [T.steer + Math.round(between(-1500, 1500)), 0, 65535, 0]); },
  "spins": (T) => { const dir = rnd() < 0.5 ? -1 : 1, d = between(0.35, 1.1); return (i) => (i < d * HZ ? [Math.round(dir * 32767 * between(0.6, 1)), 0, 0, FLAG.HANDBRAKE] : [0, 0, 65535, 0]); },
  "turns in too far": (T) => { const a = Math.round(between(-0.5, 0.5) * 32767), d = between(0.3, 0.8); return (i) => (i < d * HZ ? [Math.max(-32767, Math.min(32767, T.steer + a)), 20000, 0, 0] : [T.steer, 0, 65535, 0]); },
  "loses the rear on the throttle": (T) => { const a = Math.round(between(-0.35, 0.35) * 32767), d = between(0.5, 1.4); return (i) => (i < d * HZ ? [Math.max(-32767, Math.min(32767, T.steer + a)), 65535, 0, FLAG.BOOST] : [Math.round(-a * 0.7), 0, 65535, 0]); },
};
const rows = {}, kinds = Object.keys(MISTAKES);
for (const k of kinds) rows[k] = row(k);
const everything = row("all racing accidents");
let mistakes = 0, spots = 0, deadly = 0;
const tally = { "3 m/s or more": [0, 0, 0, 0, 0, 0], "8 m/s or more, as hard as what ends a race": [0, 0, 0, 0, 0, 0] }, where = {}, every = [];
const straight = { len: 0 }, LIMIT = 9; // m/s2
const loaded = files.map((file) => [file, readFileSync(file)]); // a wrong name fails now, not after some minutes
for (const [file, bytes] of loaded) {
  const track = parseTrack(Uint8Array.from(bytes).buffer), name = basename(dirname(file)), colliders = buildWorldColliders(track);
  // thin things: what is narrower than half the car, or the end of a rail
  const size = new Map(colliders.map((c) => [c.id, c]));
  const thin = (e) => { const c = size.get(e.colliderId); if (!c) return false; const s = Math.sin(c.yaw ?? 0), k = Math.cos(c.yaw ?? 0), n = e.worldNormal, lx = Math.abs(n[0] * k - n[2] * s), lz = Math.abs(n[0] * s + n[2] * k); return (lx > lz ? c.half[2] : c.half[0]) < 0.4; };
  const sim = await Sim.instantiate(wasm), step = sim.step, share = COUNT / files.length;
  let k = 0, next = 3 * HZ, busy = false, was = null, pull = 0; const T = { steer: 0 };
  const gap = (track.S * 2.5) / 45 / (share / kinds.length); // seconds between two spots, 2.5 m from sample to sample
  sim.step = (a, b, c, d) => {
    const st = step.call(sim, a, b, c, d);
    if (busy) return st;
    T.steer = a;
    if (++k % 8 === 0) { const v = sim.state().linVel, u = was; if (u) pull += (Math.hypot(v[0] - u[0], v[2] - u[2]) * HZ / 8 - pull) / 5; was = [v[0], 0, v[2]]; } // over a tenth of a second
    if (k >= next) {
      next = k + Math.max(1, Math.round(between(0.4, 1.6) * gap * HZ));
      if (!args.anywhere && pull < LIMIT && rnd() >= 0.1) return st; // nothing goes wrong here
      spots++; busy = true; keep(sim); const dead = everything.levels[5];
      const flip = sim._stateFlip;
      for (let i = 0; i < kinds.length; i++) {
        const what = kinds[mistakes++ % kinds.length], c0 = crash(sim, name, 9, MISTAKES[what](T), thin);
        back(sim);
        if (c0.worst < 3) continue; // no accident: it only slid
        add(rows[what], c0); add(everything, c0);
        for (const q of c0.worst < 8 ? [tally["3 m/s or more"]] : Object.values(tally)) { q[0]++; if (c0.rank === 5) q[1]++; else { if (c0.rank >= 3 || c0.days >= 60) q[2]++; if (c0.bones) q[3]++; if (c0.days >= 14) q[4]++; if (c0.rank >= 2) q[5]++; } }
        every.push([c0.worst, c0.rank === 5, c0.rank < 5 && (c0.rank >= 3 || c0.days >= 60), c0.rank < 5 && c0.bones, c0.rank < 5 && c0.days >= 14, c0.rank >= 2]);
        if (c0.rank < 5) for (const p of c0.parts) where[p] = (where[p] ?? 0) + 1;
        if (args.deaths && c0.rank >= 5) console.log(`  ${what}:${c0.hit}`);
      }
      if (everything.levels[5] > dead) deadly++;
      sim._stateFlip = flip; busy = false;
    }
    return st;
  };
  try { await guideLap(sim, track, { background: true, colliders }); } catch (e) { console.log(`${name}: ${e.message}`); }
  console.log(`${name}: ${mistakes} mistakes, ${everything.n} accidents so far, ${LEVELS.map((l, i) => `${everything.levels[i]} ${l}`).join(", ")}`);
  // the longest level straight, for the set pieces
  for (let i = 0; i < track.S; i++) {
    let d = 0, j = i; const t = track.tangent[i];
    while (d < 400) { const u = track.tangent[(j + 1) % track.S]; if (u[0] * t[0] + u[2] * t[2] < 0.9995 || Math.abs(u[1] - t[1]) > 0.02 || Math.abs(t[1]) > 0.02) break; j++; d += 2.5; }
    if (d > straight.len) Object.assign(straight, { len: d, i, track, name });
  }
}
head(`racing accidents (${files.length} circuits)`);
for (const k of kinds) print(rows[k]);
print(everything);
console.log(`${mistakes} mistakes, ${everything.n} of them ended against something at 3 m/s or more, at ${spots} spots of the laps; somebody died at ${deadly} of them`);

for (const [name, q] of Object.entries(tally)) console.log(`per 1,000 accidents at ${name} (${q[0]}): ${["dead", "out 60 days or grade 3", "a broken bone", "missed a race", "hurt"].map((w, i) => `${w} ${((1000 * q[i + 1]) / Math.max(1, q[0])).toFixed(2)}`).join(", ")}`);
// The same accidents, counted as often as real cars hit something at that speed (injury_real.mjs: half touches of 3 m/s, half barriers of 10.5 m/s in the middle)
{
  const EDGE = [3, 5, 8, 12, 17, 23, 30, 38, 50, 1e9], bin = (v) => EDGE.findIndex((e, i) => v < EDGE[i + 1]), want = EDGE.map(() => 0), have = EDGE.map(() => 0); let all = 0;
  const bell = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  for (let i = 0; i < 400000; i++) { const v = i % 2 ? 3 * Math.exp(0.55 * bell()) : 10.5 * Math.exp(0.52 * bell()); if (v >= 3) { want[bin(v)]++; all++; } }
  for (const q of every) have[bin(q[0])]++;
  const sum = [0, 0, 0, 0, 0]; let n = 0; for (const q of every) { const b = bin(q[0]), w = want[b] / all / have[b]; n += w; for (let i = 0; i < 5; i++) if (q[i + 1]) sum[i] += w; }
  console.log(`per 1,000 accidents, weighted to the speeds of real ones: ${["dead", "out 60 days or grade 3", "a broken bone", "missed a race", "hurt"].map((w, i) => `${w} ${((1000 * sum[i]) / n).toFixed(2)}`).join(", ")}`);
  console.log(`change of speed: ${EDGE.slice(0, -1).map((e, i) => `${e}+ m/s ${((100 * have[i]) / every.length).toFixed(1)} % (real ${((100 * want[i]) / all).toFixed(1)})`).join(", ")}`);
}
console.log(`parts of the body: ${Object.entries(where).sort((a, b) => b[1] - a[1]).map(([k, x]) => `${k} ${x}`).join(", ")}`);

// ---------------------------------------------------------------- set pieces
const { track, i: at } = straight, c0 = track.center[at], t0 = track.tangent[at], away = Math.atan2(t0[0], t0[2]);
const sim = await Sim.instantiate(wasm);
sim.loadTrack(track.bytes, false);
sim.setGridPose(c0[0], c0[1] + 0.9, c0[2], away);
for (let i = 0; i < 300; i++) sim.step(2500, 0, 65535, 0);
const V = velocityAt(sim);
// kind, material, half length along the way, half height, half width, give
const THINGS = {
  "tyres": [0, 0, 1.1, 0.55, 12, 0.35], "steel rail": [1, 1, 0.2, 0.62, 12, 0.42], "catch fence": [1, 1, 0.12, 1.9, 12, 0.42], "bare concrete": [2, 2, 0.28, 1.0, 12, 0],
  "tree": [3, 3, 0.28, 3, 0.28, 0], "boulder": [4, 4, 0.9, 0.7, 0.9, 0], "floodlight mast": [8, 1, 0.16, 5, 0.16, 0], "board": [5, 5, 0.1, 0.5, 1.5, 0],
};
/** Throw the car: speed along the straight, its nose `turn` away from it, `up` and `roll` for flights. */
function throwCar({ v, turn = 0, across = 0, up = 0, roll = 0, high = 0.5, thing = null, dist = 0, yaw = 0, seconds = 5 }) {
  const fx = Math.sin(away), fz = Math.cos(away);
  sim.registerColliders([]);
  sim.reset();
  const x = c0[0] + fz * across, z = c0[2] - fx * across;
  sim.setGridPose(x, c0[1] + 0.9 + (up || roll ? high : 0), z, away + turn);
  if (!up && !roll) for (let i = 0; i < 400; i++) sim.step(0, 0, 65535, 0); else sim.step(0, 0, 0, 0);
  const nx = Math.sin(away + turn), nz = Math.cos(away + turn);
  if (thing) { // its near face `dist` metres past the car's outline, turned by `yaw`
    const [kind, material, hx, hy, hz, give] = THINGS[thing], reach = Math.abs(Math.cos(turn)) * 2.2 + Math.abs(Math.sin(turn)) * 0.95 + dist + hx, p = sim.state().pos;
    sim.registerColliders([{ id: 1, kind, material, pos: [p[0] + fx * reach, c0[1] + hy, p[2] + fz * reach], half: [hx, hy, hz], yaw: away - Math.PI / 2 + yaw, mass: kind === 8 ? 300 : 0, break_speed: kind === 8 ? 9 : kind === 5 ? 1 : 0, deform_max: give }]);
  }
  const f = new Float32Array(sim.e.memory.buffer);
  f[V] = fx * v; f[V + 1] = up; f[V + 2] = fz * v; f[V + 3] = nx * roll; f[V + 4] = 0; f[V + 5] = nz * roll;
  return crash(sim, "set", seconds, () => [0, 0, 65535, 0], (e) => e.colliderKind === 3 || e.colliderKind === 8 || e.colliderKind === 7);
}
const table = {};
function piece(name, make) { const r = row(name); for (let k = 0; k < EACH; k++) add(r, throwCar(make())); table[name] = r; print(r); return r; }

const FULL = () => between(72, 80);
head("full speed, nose first (260-288 km/h)");
for (const n of Object.keys(THINGS)) piece(`nose into ${n}`, () => ({ v: FULL(), turn: between(-0.12, 0.12), across: between(-0.4, 0.4), thing: n, dist: 0.6 }));
head("side first at the cockpit");
for (const n of ["tyres", "steel rail", "bare concrete", "tree"]) for (const v of [15, 30, 50, 75]) piece(`side into ${n}, ${Math.round(v * 3.6)} km/h`, () => ({ v: v * between(0.95, 1.05), turn: (rnd() < 0.5 ? 1 : -1) * between(1.45, 1.69), across: 0, thing: n, dist: 0.3 }));
head("nose first, rising speed");
for (const n of ["tyres", "steel rail", "bare concrete"]) for (const v of [15, 30, 45, 60]) piece(`nose into ${n}, ${Math.round(v * 3.6)} km/h`, () => ({ v: v * between(0.95, 1.05), turn: between(-0.12, 0.12), thing: n, dist: 0.6 }));
head("tail first");
for (const v of [30, 50]) piece(`tail into steel rail, ${Math.round(v * 3.6)} km/h`, () => ({ v: v * between(0.95, 1.05), turn: Math.PI + between(-0.15, 0.15), thing: "steel rail", dist: 0.6 }));
head("along a wall, 5 to 20 degrees");
for (const n of ["steel rail", "bare concrete"]) piece(`scrapes ${n}`, () => ({ v: between(40, 80), turn: 0, thing: n, dist: 9, yaw: (rnd() < 0.5 ? 1 : -1) * (Math.PI / 2 - between(0.09, 0.35)) }));
head("in the air");
piece("rolls over", () => ({ v: between(20, 60), roll: (rnd() < 0.5 ? 1 : -1) * between(2.5, 9), up: between(1, 4), high: 0.4 }));
piece("over the fence and down", () => ({ v: between(35, 65), roll: between(-3, 3), up: between(6, 11), high: 0.4, seconds: 7 }));
piece("lands flat after a jump", () => ({ v: between(35, 65), up: between(3, 6), high: 0.1 }));

if (args.json) writeFileSync(args.json, JSON.stringify({ racing: { ...rows, all: everything }, pieces: table }, null, 1));
if (args.checks) {
  const share = (r, ...l) => l.reduce((s, k) => s + r.levels[LEVELS.indexOf(k)], 0) / Math.max(1, r.n), bad = [];
  const need = (ok, text) => { console.log(`${ok ? "ok  " : "MISS"} ${text}`); if (!ok) bad.push(text); };
  console.log("");
  need(share(everything, "unhurt", "bruised") > 0.9, `racing accidents: unhurt or bruised ${(100 * share(everything, "unhurt", "bruised")).toFixed(1)} % (more than 90)`);
  need(share(everything, "dead") < 0.001, `racing accidents: dead ${(100 * share(everything, "dead")).toFixed(3)} % (less than 0.1)`);
  need(share(table["nose into tyres"], "dead") < 0.06 && table["nose into tyres"].out / EACH > 0.5, `full speed into tyres: dead ${(100 * share(table["nose into tyres"], "dead")).toFixed(1)} %, concussion or worse ${((100 * table["nose into tyres"].out) / EACH).toFixed(0)} %`);
  need(share(table["nose into bare concrete"], "dead") > 0.5, `full speed into bare concrete: dead ${(100 * share(table["nose into bare concrete"], "dead")).toFixed(1)} % (most)`);
  need(share(table["side into tree, 270 km/h"], "dead") > 0.5, `side of the cockpit into a tree at full speed: dead ${(100 * share(table["side into tree, 270 km/h"], "dead")).toFixed(1)} % (most)`);
  process.exitCode = bad.length ? 1 : 0;
}
