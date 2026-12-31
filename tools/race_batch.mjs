#!/usr/bin/env node
// Races without a browser: how hard, how close and how lively is a field of rivals?
//
//   node tools/race_batch.mjs [--tracks a.bin,b.bin] [--laps 3] [--seeds 2] [--wet] [--json out.json]
//
//   node tools/race_batch.mjs --quick [--wet] [--json out.json]
// Quick check: two laps each at two levels, with wall contacts and actual
// tyre dynamics on four circuits. Fails on invalid states or stranded cars.
// --life: the tyres wear as on a circuit with the tyre-life bit; the stops and tyres of every race are listed.
//
// The player is a stand-in: one more car with the rivals' racecraft that always laps in a given share of the guide
// lap (1.15, 1.0 and 0.92 of it). The levels are the four marks of the slider and the adaptive field.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: {
  quick: { type: "boolean" }, tracks: { type: "string" }, laps: { type: "string", default: "3" }, seeds: { type: "string", default: "2" },
  cars: { type: "string", default: "6" }, wet: { type: "boolean", default: false }, car: { type: "string", default: "2026" }, json: { type: "string" }, life: { type: "boolean", default: false }, levels: { type: "string" },
} });
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const js = (name) => import(pathToFileURL(join(root, "worker/public/js", name)).href);
const { AIRaceManager, buildLocalFallbackGrid } = await js("ai-race.js");
const { buildWorldLayout } = await js("world-colliders.js");
const { parseTrack } = await js("track.js");
const { useCar } = await js("car-data.js");
useCar(+args.car); // 0: the car of the older circuits
const { authorMs, standingLossMs, adaptPace, seeded } = await js("rival-pace.js");

const DT = 1 / 400, laps = args.quick ? 2 : +args.laps, seeds = args.quick ? 1 : +args.seeds, cars = args.quick ? 7 : +args.cars;
const GUIDE = 1.075; // the guide lap against the author's
const tracks = args.tracks ? args.tracks.split(",") : args.quick ? ["gp", "club", "week-902651", "dev4"].map(d => join(root, "assets/tracks", d, "track.bin")) : readdirSync(join(root, "assets/tracks"))
  .map((d) => join(root, "assets/tracks", d, "track.bin")).filter((f) => existsSync(f)).slice(0, 6);
const median = (a) => a.slice().sort((x, y) => x - y)[(a.length - 1) >> 1];
const random = Math.random;

/** One race. Returns the place of the stand-in and what happened. */
function race(track, walls, pitLane, { mode, share, seed, wet }) {
  Math.random = seeded(seed * 104729 + 11);
  const M = new AIRaceManager(track, args.life ? { pitLane } : {}), geom = M.geom, author = authorMs(track, geom, wet);
  const mine = author * GUIDE * share, slot = 1 + Math.round(cars / 2);
  M.setWet(wet);
  M.setWorldColliders(walls);
  const settings = { gridSize: Math.min(8, cars + 1), laps, skillMode: mode, placementMode: "choose", chosenSlot: Math.min(8, cars + 1), seed };
  M.setupRace(buildLocalFallbackGrid({ ...settings, wet }), settings, { wet, playerBestMs: mode === "adaptive" ? (mine + standingLossMs(track, geom, wet)) : 0, tyreLife: args.life });
  // One of the field becomes the player. His pace is his own and does not follow the level.
  const you = M.cars.slice().sort((a, b) => a.gridSlot - b.gridSlot)[slot - 1];
  you.profile.paceMs = mine;
  you.planDry = you.planWet = null;
  const mix = M._mixPace.bind(M);
  M._mixPace = (c) => { const { pace } = M; if (c === you) M.pace = M.basePace; mix(c); M.pace = pace; };
  M._usePlan(you);
  M.goGreen();
  if (args.life) M._playerWears = true; // in the game the player's own worn tyre switches this on
  // The real player's place of the game stands aside, off the road
  const i0 = geom.S >> 1, c0 = track.center[i0], st = { pos: [c0[0] + geom.sideX[i0] * 300, c0[1], c0[2] + geom.sideZ[i0] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  M.playerHintIdx = i0;

  const order = new Map(), seen = M.cars.map(() => 1), times = new Map(M.cars.map((c) => [c, []]));
  const still = new Map();
  const first = new Map(M.cars.map((c) => [c, c.compound])), worst = new Map(M.cars.map((c) => [c, 0]));
  let passes = 0, offTrackSeconds = 0, clock = 0, maxDrift = 0;
  for (let k = 0; k < 400 * 60 * 40 && !M.cars.every((c) => c.finished || c.retired); k++) {
    M.stepPhysics(DT, null, st, false, 0);
    clock += DT;
    if (args.life && k % 400 === 0) for (const c of M.cars) { // a car that stands still on the track for 20 s
      const n = c.v < 0.5 && !c.finished && !c.retired && c.pitPhase === "track" ? (still.get(c) ?? 0) + 1 : 0; still.set(c, n);
      if (n === 20) console.log(`    ${c.profile.code} stands at ${Math.round(c.s)} m, ${c.lat.toFixed(1)} m beside the middle, lap ${c.lap}, ${clock.toFixed(0)} s; phase ${M.phase}, safety car ${!!M.sc?.on}, virtual ${!!M.vsc?.active}; near: ` + M.cars.filter(o => o !== c && Math.abs(o.s - c.s) < 40).map(o => `${o.profile.code} ${(o.s - c.s).toFixed(1)} m ${o.lat.toFixed(1)} ${o.v.toFixed(1)} m/s${o.retired ? " out" : ""}`).join(", "));
    }
    for (let i = 0; i < M.cars.length; i++) {
      const c = M.cars[i];
      if (!Number.isFinite(c.v + c.vLat + c.s + c.lat + c.yawRate + c.energy) || c.energy < 0 || c.energy > 1) {
        throw new Error(`Invalid state for ${c.profile.code}, tick ${k}, seed ${seed}, ${mode}`);
      }
      if (!c.retired && !c.finished && c.pitPhase === "track" && c.offRoad) {
        offTrackSeconds += DT;
        maxDrift = Math.max(maxDrift, Math.abs(c.lat) - 0.5 * track.width[M.idxAt(c.s)]);
      }
      if (c.tireWear > worst.get(c)) worst.set(c, c.tireWear);
      if (c.lap === seen[i] && !(c.finished && times.get(c).length < c.lap)) continue;
      seen[i] = c.lap;
      times.get(c).push(c.lastLapMs);
      if (c === you && mode === "adaptive") {
        M.pace = adaptPace(M.pace, c.lastLapMs - (times.get(c).length === 1 ? standingLossMs(track, geom, wet) : 0), M._authorFlyingMs());
        for (const o of M.cars) M._mixPace(o);
      }
    }
    if (k % 20) continue;
    for (let a = 0; a < M.cars.length; a++) for (let b = a + 1; b < M.cars.length; b++) {
      const A = M.cars[a], B = M.cars[b], key = a * 10 + b;
      if (A.retired || B.retired || A.finished || B.finished) continue;
      const d = A.totalDist - B.totalDist, now = d > 4 ? 1 : d < -4 ? -1 : 0, was = order.get(key);
      if (now && was && now !== was) passes++;
      if (now) order.set(key, now);
    }
  }
  if (args.life) console.log(`  ${mode} ${share} seed ${seed}, factor ${M.tyreWearRate.toFixed(2)}: ` + M.cars.map(c => `${c === you ? "(you) " : ""}${first.get(c)}>${c.compound} ${c.pitStops} stop${c.pitStops === 1 ? "" : "s"} worst ${(worst.get(c) * 100).toFixed(0)} %${c.retired ? " OUT" : ""}`).join(" | "));
  Math.random = random;
  if (!M.cars.every(c => c.finished || c.retired)) throw new Error(`Unfinished race for seed ${seed}, ${mode}: ` + M.cars.filter(c => !c.finished && !c.retired).map(c => `${c.profile.code} lap ${c.lap} at ${Math.round(c.s)} m, ${c.v.toFixed(1)} m/s, ${c.pitPhase}, damage ${c.damage?.toFixed(2)}, tyre ${(c.tireWear * 100).toFixed(0)} %`).join("; ") + `, after ${clock.toFixed(0)} s`);
  const rows = M.cars.slice().sort((a, b) => (a.finished && b.finished ? a.finishTimeMs - b.finishTimeMs : a.finished ? -1 : b.finished ? 1 : b.totalDist - a.totalDist));
  const rivals = M.cars.filter((c) => c !== you).map((c) => Math.min(...times.get(c).slice(1))).filter(Number.isFinite);
  return { place: rows.indexOf(you) + 1, cars: M.cars.length, passes: passes / laps, touches: M.rivalContacts, barriers: M.rivalBarrierHits, offTrackSeconds, maxDrift, mistakes: M.cars.reduce((s, c) => s + c.mistakes, 0), retired: M.retiredCount,
    best: Math.min(...times.get(you).slice(1)) / 1000, rival: median(rivals) / 1000, author: author / 1000, clock };
}

const all = [], levels = args.levels ? args.levels.split(",") : args.quick ? ["pro", "alien"] : ["rookie", "club", "pro", "alien", "adaptive"];
for (const file of tracks) {
  const bytes = readFileSync(file), track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const name = basename(dirname(file)), out = [], { worldColliders: walls, pitLane } = buildWorldLayout(track);
  for (const mode of levels) {
    const cells = [];
    for (const share of args.quick ? [1] : [1.15, 1.0, 0.92]) {
      const runs = Array.from({ length: seeds }, (_, i) => race(track, walls, pitLane, { mode, share, seed: i + 1, wet: args.wet }));
      for (const r of runs) all.push({ name, mode, share, ...r });
      cells.push(`${share}: P${runs.map((r) => r.place).join("/")}`);
    }
    const mid = median(all.filter((r) => r.name === name && r.mode === mode).map((r) => r.rival));
    out.push(`${mode} ${mid.toFixed(1)} s [${cells.join(" ")}]`);
  }
  const of = (mode) => median(all.filter((r) => r.name === name && r.mode === mode).map((r) => r.rival));
  if (args.quick) { console.log(name, out.join(" | ")); continue; }
  console.log(`${name}: ${out.join(" | ")} | easiest to hardest ${((of("rookie") / of("alien") - 1) * 100).toFixed(1)} %`);
}
const adaptive = all.filter((r) => r.mode === "adaptive");
if (!args.quick) console.log(`adaptive: median place ${median(adaptive.map((r) => r.place))} of ${cars}; ` + [1.15, 1.0, 0.92].map((s) => `at ${s} P${median(adaptive.filter((r) => r.share === s).map((r) => r.place))}`).join(", "));
console.log(`all races: ${(all.reduce((s, r) => s + r.passes, 0) / all.length).toFixed(2)} passes a lap, ${(all.reduce((s, r) => s + r.touches, 0) / all.length).toFixed(2)} touches, ${(all.reduce((s, r) => s + r.mistakes, 0) / all.length).toFixed(1)} mistakes, ${all.reduce((s, r) => s + r.retired, 0)} retired in ${all.length} races`);
console.log(`Across ${all.length} races: ${all.reduce((s, r) => s + r.barriers, 0)} barrier hits, ${all.reduce((s, r) => s + r.offTrackSeconds, 0).toFixed(2)} car seconds off track, furthest excursion ${Math.max(...all.map(r => r.maxDrift)).toFixed(1)} m`);
if (args.json) writeFileSync(args.json, JSON.stringify(all));
