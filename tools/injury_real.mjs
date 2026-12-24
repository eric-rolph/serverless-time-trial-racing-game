#!/usr/bin/env node
// Does injury.js do to a driver what real crashes did? Pure arithmetic, no kernel; about a minute.
//
//   node tools/injury_real.mjs [--count 150000] [--people 2000] [--seed 1] [--json out.json] [--no-checks]
//
// 1. Real crashes with a measured speed or g: how likely is what really happened?
// 2. The mix of crashes that end a race in reality, drawn --count times: deaths, serious injuries, broken bones and
//    missed races per 1,000, beside the real figures of 2016 to 2026 with their 95 % range.
// 3. 230 km/h into different things at different angles.
// Sources, estimates and what is not known: docs/INJURY_DATA.md. tools/injury_batch.mjs counts what players do.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: { count: { type: "string", default: "150000" }, people: { type: "string", default: "2000" }, seed: { type: "string", default: "20261223" }, json: { type: "string" }, checks: { type: "boolean", default: true } }, allowNegative: true });
const js = (name) => import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../worker/public/js", name)).href);
const { CARE, FULL_GEAR, Harm, LEVELS, REGION, makeBlow } = await js("injury.js");
const [TYRES, RAIL, WALL, TREE, , , , POST, , CAR] = Array(10).keys(), GROUND = 0xffff, KMH = 1 / 3.6;
const harm = new Harm(), rad = Math.PI / 180;

/** One accident: blows one after the other, seconds in the flames, the medics there after `help` seconds. */
function accident(track, who, blows, { gear = FULL_GEAR, flames = 0, help = 75 } = {}) {
  harm.reset(track, who, gear);
  let tick = 1000 + who * 37; for (const b of blows) harm.hit(makeBlow({ ...b, tick: tick += 260 }));
  for (let t = 0; t < flames; t += 1) harm.heat(1, 0.75, 0.3);
  if (harm.worstGrade >= 3.7) { for (let t = 0; t < help; t += 5) harm.time(5, CARE.NONE); for (let t = 0; t < 1500 && !harm.gone; t += 5) harm.time(5, CARE.MEDIC); }
  return harm;
}
/** A wall at an angle to the way of the car, the nose pointing along the way: only the speed into it counts. */
const into = (kmh, angle, kind, o = {}) => { const v = kmh * KMH * Math.sin(angle * rad); return { front: v * Math.sin(angle * rad), side: v * Math.cos(angle * rad), kind, z: angle > 75 ? 2.2 : 1.9, x: angle > 75 ? 0 : 0.6, left: true, ...o }; };

// ================================================================ 1. real crashes
// what: 0 unhurt, 1 bruised, 2 hurt, 3 serious, 4 critical, 5 dead. v in m/s is the change of speed; where nobody has published it, it is estimated (est)
const OLD = { ...FULL_GEAR, halo: 0 }, NINETIES = { ...FULL_GEAR, halo: 0, neck: 0, cell: 0.6, headrest: 0.7 };
const CASES = [
  ["F2 2019 Spa, struck at the cockpit, 218 km/h", 5, [{ ...into(216, 40, TYRES), peak: 33.7 }, { side: 29.3, kind: CAR, z: 0, left: true, peak: 81.8 }]],
  ["F2 2019 Spa, the car that struck, 218 km/h", 4, [{ front: 31, kind: CAR, z: 2.3, peak: 65.1 }], {}],
  ["F1 2014 Suzuka, under a crane, 126 km/h", 5, [{ front: 35, kind: WALL, z: 0.4, high: true, peak: 58.8 }], { gear: OLD }],
  ["F1 2020 Bahrain, rail, 192 km/h at 29 deg, fire", 2, [{ front: 30, side: 20, kind: RAIL, z: 2.2, left: true, peak: 67 }], { flames: 27 }],
  ["F1 2016 Melbourne, wall, gravel, roll", 3, [{ side: 15, front: 6, kind: WALL, z: 1.6, peak: 45 }, { roof: 5, side: 9, kind: GROUND, spin: 10.5, peak: 46 }, { up: 4.5, rear: 5, kind: GROUND, spin: 6, peak: 20 }], { gear: OLD }],
  ["F1 2007 Montreal, wall, 230 km/h at 30 deg", 2, [{ ...into(230, 30, WALL), peak: 75 }], { gear: OLD }],
  ["F1 2015 Sochi, blocks, 150 km/h", 0, [{ front: 41.7, kind: TYRES, z: 2.3, peak: 46 }], { gear: OLD }],
  ["F1 1999 Silverstone, tyres, 107 km/h", 3, [{ front: 29.7, kind: TYRES, z: 2.3 }], { gear: NINETIES }],
  ["F1 2021 Silverstone, tyres, 51 g (est)", 1, [{ side: 26, front: 18, kind: TYRES, z: 1, peak: 51 }]],
  ["F1 2022 Miami, bare concrete, 51 g (est)", 1, [{ front: 13, side: 5, kind: WALL, z: 2, peak: 51 }]],
  ["F1 2024 Las Vegas, two walls, 50 g (est)", 0, [{ side: 9, kind: WALL, z: 1.6 }, { front: 16, side: 9, kind: TYRES, z: 2, peak: 50 }]],
  ["F1 2025 Sao Paulo, two walls, 57 g (est)", 1, [{ front: 14, kind: WALL, z: 2.2, peak: 57 }, { front: 10, side: 8, kind: TYRES, z: 2 }]],
  ["F1 2026 Suzuka, tyres sideways, 50 g (est)", 1, [{ side: 24, kind: TYRES, z: 1, peak: 50 }]],
  ["F1 2021 Imola, side by side, 30 g (est)", 1, [{ side: 9, kind: CAR, z: 1.6 }, { side: 11, front: 5, kind: WALL, z: 1.7, peak: 30 }]],
  ["F1 2015 Barcelona, wall, about 30 g (est), rare", 2, [{ side: 12, front: 4, kind: WALL, z: 1.4, peak: 30 }], { gear: OLD }],
  ["F1 2018 Spa, wheel on the halo, 58 kN", 0, [{ side: 4, front: 3, kind: CAR, z: 0.4, high: true }]],
  ["F1 2018 Abu Dhabi, half a roll", 0, [{ side: 5, kind: CAR, z: 1.8 }, { roof: 4, kind: GROUND, spin: 5 }]],
  ["F1 2022 Silverstone, on the roll hoop (est)", 0, [{ rear: 5, kind: CAR, z: -2 }, { roof: 6, kind: GROUND, spin: 6 }, { side: 13, kind: TYRES, z: 1 }]],
  ["F1 2026 Miami, turned over slowly", 0, [{ side: 3, kind: CAR, z: 1.8 }, { roof: 3, side: 4, kind: TYRES, spin: 4 }]],
  ["IndyCar 2025 Indianapolis, wall, 94 g (est)", 1, [{ rear: 14, side: 18, kind: WALL, z: -1.9, peak: 94 }]],
  ["IndyCar 2017 Indianapolis, soft wall, 118 g (est)", 3, [{ front: 30, side: 24, kind: WALL, z: 2, peak: 118 }], { gear: OLD }],
  ["F3 2016 Spielberg, into a standing car, 192 km/h", 3, [{ front: 26.7, kind: CAR, z: 2.3 }, { up: 8, kind: GROUND, spin: 6 }], { gear: OLD }],
  ["F3 2016 Spielberg, the standing car", 2, [{ rear: 26.7, kind: CAR, z: -2.3 }], { gear: OLD }],
  ["F4 2017 Donington, into a standing car, 193 km/h", 4, [{ front: 26.8, kind: CAR, z: 2.3 }], { gear: { ...OLD, cell: 0.75 } }],
  ["F4 2017 Donington, the standing car", 1, [{ rear: 26.8, kind: CAR, z: -2.3 }], { gear: { ...OLD, cell: 0.75 } }],
  ["F2 2021 Jeddah, into a stalled car (est)", 2, [{ front: 24, kind: CAR, z: 2.3 }]],
  ["F2 2021 Jeddah, the stalled car (est)", 1, [{ rear: 24, kind: CAR, z: -2.3 }]],
  ["F2 2020 Sochi, blocks, 195 km/h (est), first car", 0, [into(195, 45, TYRES)]],
  ["F2 2020 Sochi, blocks, 195 km/h (est), second car", 0, [into(195, 45, TYRES)]],
  ["IndyCar 2023 Mid-Ohio, seven rolls (est)", 2, [{ side: 7, roof: 4, kind: GROUND, spin: 11 }, { roof: 4, kind: GROUND, spin: 11 }, { roof: 5, kind: GROUND, spin: 10 }, { up: 4, kind: GROUND, spin: 10 }, { roof: 4, kind: GROUND, spin: 9 }, { up: 3, kind: GROUND, spin: 8 }, { roof: 3, kind: GROUND, spin: 6 }]],
  ["F3 2019 Monza, off a kerb onto the barrier (est)", 2, [{ up: 6, kind: GROUND, spin: 8 }, { roof: 7, side: 6, kind: TYRES, spin: 6 }]],
  ["F2 2020 Barcelona, landing after a kerb (est)", 2, [{ up: 7, kind: GROUND }]],
  ["Formula E 2021 Berlin, start, 26 g, rare", 2, [{ front: 9, kind: CAR, z: 2.2, peak: 26 }]],
  ["IndyCar 2026 Barber, backwards, 105 km/h", 0, [{ rear: 26, side: 8, kind: TYRES, z: -2.2 }]],
];
const P = +args.people, pct = (x, d = 1) => (100 * x).toFixed(d).padStart(6), short = LEVELS.map((l) => l.slice(0, 7).padStart(8)).join("");
const spread = (blows, o, track) => { const n = LEVELS.map(() => 0), names = new Map(); for (let i = 0; i < P; i++) { const h = accident(track, i, blows, o); n[h.rank]++; for (const j of h.injuries) if (j.ais >= 2) names.set(j.id, (names.get(j.id) ?? 0) + 1); } return { n: n.map((x) => x / P), names: [...names].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, x]) => `${k} ${Math.round((100 * x) / P)}`).join(", ") }; };
console.log(`Real crashes, ${P} drivers each, % per outcome; * is what happened\n${"".padEnd(52)}${short}   most frequent, AIS 2 or more (%)`);
const seen = LEVELS.map(() => 0), told = LEVELS.map(() => 0), weights = [];
for (const [name, what, blows, o = {}] of CASES) {
  const { n, names } = spread(blows, o, name); seen[what]++; n.forEach((x, i) => { told[i] += x; });
  // unhurt or bruised is a matter of who writes the report, and so is serious or critical
  const same = what < 2 ? n[0] + n[1] : what === 2 ? n[2] + 0.5 * n[3] : what < 5 ? n[3] + n[4] + 0.5 * n[2] : n[5]; weights.push([name, same]);
  console.log(name.padEnd(52) + n.map((x, i) => pct(x) + (i === what ? "* " : "  ")).join("") + "   " + names);
}
console.log("sum over all cases, model".padEnd(52) + told.map((x) => x.toFixed(1).padStart(6) + "  ").join("") + "\n" + "sum over all cases, reality".padEnd(52) + seen.map((x) => String(x).padStart(6) + "  ").join(""));

// ================================================================ 2. the real mix
let seed = +args.seed;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const between = (a, b) => a + (b - a) * rnd(), bell = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const about = (middle, s, most) => Math.min(most, middle * Math.exp(s * bell())); // log-normal: half of them below the middle
const aim = (v) => { const u = rnd(), left = rnd() < 0.5; // where a car meets what it hits
  if (u < 0.34) return { front: v, z: 2.3, left };
  if (u < 0.66) { const a = between(0.4, 1.2); return { front: v * Math.cos(a), side: v * Math.sin(a), z: between(1.4, 2.2), x: left ? 0.7 : -0.7, left }; }
  if (u < 0.86) { const a = between(0, 0.9); return { rear: v * Math.cos(a), side: v * Math.sin(a), z: -2.1, left }; }
  return { side: v, z: between(-1.9, 1.9), left }; };
const barrier = () => { const u = rnd(); return u < 0.45 ? TYRES : u < 0.72 ? RAIL : WALL; };
/** What ends a race: share, and one such accident. The shares are estimates tied to counted figures, see the document. */
const MIX = [
  ["a wing or a wheel broken in a touch", 0.485, () => [{ ...aim(about(3, 0.55, 15)), kind: CAR }]],
  ["into a barrier", 0.42, () => { const v = about(10.5, 0.52, 45), kind = barrier(), b = [{ ...aim(v), kind }]; if (rnd() < 0.3) b.push({ ...aim(v * between(0.2, 0.7)), kind: barrier() }); return b; }],
  ["rolls over", 0.04, () => { const n = 1 + Math.floor(3 * rnd() ** 2 * 2), b = [{ ...aim(about(6, 0.5, 25)), kind: rnd() < 0.5 ? CAR : barrier() }]; for (let i = 0; i < n; i++) b.push({ [i % 2 ? "up" : "roof"]: between(1.5, 5.5), side: between(0, 5), kind: GROUND, spin: between(4, 11) }); return b; }],
  ["launched, lands flat", 0.012, () => [{ up: about(4.6, 0.32, 11), kind: GROUND, spin: between(0, 5) }]],
  ["into a slow or standing car", 0.02, () => [{ front: about(9, 0.5, 31), side: between(0, 3), kind: CAR, z: 2.3 }]],
  ["hit from behind by a fast car", 0.02, () => [{ rear: about(9, 0.5, 31), side: between(0, 3), kind: CAR, z: -2.3 }]],
  ["struck in the side by a following car", 0.0003, () => [{ ...aim(about(15, 0.4, 38)), kind: barrier() }, { side: between(26, 33), kind: CAR, z: between(-0.9, 1.1), left: rnd() < 0.5 }]],
  ["flies into the catch fence", 0.0007, () => [{ front: between(8, 34), side: between(5, 22), kind: rnd() < 0.35 ? POST : RAIL, z: between(0.5, 2.2), spin: between(4, 14), left: rnd() < 0.5 }, { up: between(2, 8), side: between(0, 6), kind: GROUND, spin: between(4, 12) }]],
  ["into a barrier and burns", 0.002, () => [{ ...aim(about(20, 0.4, 45)), kind: barrier(), burns: between(3, 25) }]],
];
const N = +args.count, count = { dead: 0, serious: 0, bones: 0, missed: 0, hurt: 0, bruised: 0, brain: 0, out: 0 }, parts = new Map(), by = MIX.map(([name]) => ({ name, n: 0, dead: 0, serious: 0, hurt: 0 })), sum = MIX.reduce((a, m) => a + m[1], 0);
const levels = LEVELS.map(() => 0), ends = { alone: 0, helped: 0, board: 0, "at once": 0, cut: 0 }, dv = [];
for (let i = 0; i < N; i++) {
  let u = rnd() * sum, m = 0; while (m < MIX.length - 1 && (u -= MIX[m][1]) > 0) m++;
  const b = MIX[m][2](), h = accident("mix" + args.seed, i, b, { flames: b[0].burns ?? 0, help: between(20, 120) }), r = h.rank, d = h.days; by[m].n++; levels[r]++;
  if (i < 60000) dv.push(Math.max(...b.map((q) => Math.hypot((q.front ?? 0) - (q.rear ?? 0), q.side ?? 0, (q.up ?? 0) - (q.roof ?? 0)))));
  if (r === 5) { count.dead++; by[m].dead++; continue; }
  if (r >= 3 || d >= 60) { count.serious++; by[m].serious++; }
  if (h.injuries.some((j) => j.ais >= 2 && !["brain", "skull", "organs", "pierce", "burns"].includes(j.id))) count.bones++;
  if (d >= 14) count.missed++; // the next race is one to three weeks away
  if (r >= 2) { count.hurt++; by[m].hurt++; for (const j of h.injuries) if (j.ais >= 2) parts.set(j.part, (parts.get(j.part) ?? 0) + 1); }
  if (r === 1) count.bruised++;
  if (h.deg[0] >= 2) { count.brain++; if (h.fainted) count.out++; }
}
const REAL = [["killed", "dead", 0.2, 0.02, 0.73], ["out for 60 days or more, or grade 3 and more", "serious", 3.6, 1.4, 8.1], ["a broken bone (lower limit)", "bones", 8.2, 4.7, 13.3], ["missed a race", "missed", 10.2, 6.2, 15.8], ["hurt: concussion, broken bone or worse", "hurt", 0, 0, 121]];
console.log(`\nThe real mix, ${N} race-ending crashes, per 1,000${"".padEnd(14)}model   real     95 % range`);
const rate = (k) => (1000 * count[k]) / N, bad = [];
for (const [text, key, real, a, b] of REAL) { const x = rate(key), ok = x >= a && x <= b; if (!ok) bad.push(text); console.log(`  ${text.padEnd(52)}${x.toFixed(2).padStart(8)} ${real ? real.toFixed(1).padStart(6) : "      "}   ${a} to ${b}${ok ? "" : "   MISSED"}`); }
console.log(`  bruised or strained only ${rate("bruised").toFixed(0)}, concussion ${rate("brain").toFixed(1)} (${((100 * count.out) / count.brain).toFixed(0)} % of them lost consciousness)`);
dv.sort((a, b) => a - b); console.log(`  change of speed: half below ${(dv[dv.length >> 1] * 3.6).toFixed(0)} km/h, 1 in 20 above ${(dv[Math.floor(dv.length * 0.95)] * 3.6).toFixed(0)}, 1 in 1,000 above ${(dv[Math.floor(dv.length * 0.999)] * 3.6).toFixed(0)}`);
console.log(`  parts of the body among those hurt: ${[...parts].sort((a, b) => b[1] - a[1]).map(([k, x]) => `${k} ${((100 * x) / [...parts.values()].reduce((a, c) => a + c, 0)).toFixed(0)} %`).join(", ")}`);
for (const q of by) console.log(`  ${q.name.padEnd(40)} ${((1000 * q.n) / N).toFixed(1).padStart(6)} of 1,000; of 1,000 of them ${((1000 * q.hurt) / q.n).toFixed(0).padStart(4)} hurt, ${((1000 * q.serious) / q.n).toFixed(1).padStart(6)} serious, ${((1000 * q.dead) / q.n).toFixed(2).padStart(7)} dead`);

// ================================================================ 3. 230 km/h
const V = 230, table = {};
console.log(`\n230 km/h, ${P} drivers each, %\n${"".padEnd(52)}${short}   most frequent, AIS 2 or more (%)`);
const line = (name, blows, o) => { const { n, names } = spread(blows, o, "230" + name); table[name] = n; console.log(name.padEnd(52) + n.map((x) => pct(x) + "  ").join("") + "   " + names); return n; };
for (const [kind, name] of [[TYRES, "tyre wall"], [RAIL, "steel rail"], [WALL, "bare concrete"]]) for (const a of [15, 30, 60, 90]) line(`${name}, ${a} degrees`, [into(V, a, kind)]);
line("tree or pillar, nose in the middle", [{ front: V * KMH, kind: TREE, z: 2.3 }]);
line("tree or pillar, corner of the car, spun round", [{ front: V * KMH * 0.45, side: V * KMH * 0.2, kind: TREE, z: 2, x: 0.7, left: true }]);
line("tree or pillar, side of the cockpit", [{ side: V * KMH, kind: TREE, z: 0, left: true }]);
line("into the back of a standing car", [{ front: (V * KMH) / 2, kind: CAR, z: 2.3 }]);
line("standing, struck from behind", [{ rear: (V * KMH) / 2, kind: CAR, z: -2.3 }]);
line("standing, struck in the side of the cockpit", [{ side: (V * KMH) / 2, kind: CAR, z: 0, left: true }]);
line("standing, struck in the side at the engine", [{ side: (V * KMH) / 2, kind: CAR, z: -1.7, left: true }]);
line("rolls over four times on grass", [{ roof: 4, side: 5, kind: GROUND, spin: 10 }, { up: 4, kind: GROUND, spin: 10 }, { roof: 4, kind: GROUND, spin: 9 }, { up: 3, kind: GROUND, spin: 7 }]);
line("rolls, then its side meets a tree at 90 km/h", [{ roof: 4, side: 5, kind: GROUND, spin: 10 }, { up: 4, kind: GROUND, spin: 10 }, { side: 25, kind: TREE, z: 0, left: true, spin: 6 }]);
line("flies one metre high and lands flat", [{ up: 4.4, kind: GROUND }]);
line("flies three metres high and lands flat", [{ up: 7.7, kind: GROUND }]);
line("a loose wheel at the halo", [{ front: 45, kind: 10, z: 0.4, high: true, peak: 20 }]);
line("the same without a halo", [{ front: 45, kind: 10, z: 0.4, high: true, peak: 20 }], { gear: OLD });

if (args.json) writeFileSync(args.json, JSON.stringify({ rates: Object.fromEntries(Object.keys(count).map((k) => [k, rate(k)])), levels: levels.map((x) => x / N), table, cases: weights, told, seen }, null, 1));
if (args.checks) {
  const need = (ok, text) => { console.log(`${ok ? "ok  " : "MISS"} ${text}`); if (!ok) bad.push(text); };
  console.log("");
  for (const [name, w] of weights) if (w < (name.endsWith("rare") ? 0.004 : 0.04)) need(false, `what happened has a chance of ${(100 * w).toFixed(1)} %: ${name}`);
  need(!bad.length, "every rate of the real mix lies in the range of the real one");
  process.exitCode = bad.length ? 1 : 0;
}
