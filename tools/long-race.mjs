#!/usr/bin/env node
// Whole long races without a browser: the real car of the player on the real simulation, and the field of the game.
//
//   node tools/long-race.mjs [--tracks gp,rot-916936] [--length full] [--rules gp] [--seeds 3] [--cars 8]
//                            [--level 45] [--wet] [--field] [--json out.json]
//
// --length: laps, or sprint, quarter, half, full. --rules: free, gp, 1, 2, 3; left out: the usual rule of the length.
// --field: without the player's car, for many races in a short time; his place stands beside the road.
//
// The circuits are the stored ones with surface, car and tyre life switched on, as the live circuits have them. The
// player's car is driven by the club driver. He cannot drive into the pit lane: his tyres are changed on the line, which
// costs him no time, when the strategy page would call him in. The rivals drive their stops.
//
// Checked: everybody gets to the flag, nobody stands still, nobody breaks the pit rules, and how much memory it takes.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ClubDriver } from "../worker/public/js/club-driver.js";
import { guidePace, speedPlan } from "../worker/public/js/guide-lap.js";
import { AIRaceManager, buildLocalFallbackGrid } from "../worker/public/js/ai-race.js";
import { LapInputs } from "../worker/public/js/lap.js";
import { PRACTICE_TICKS } from "../worker/public/js/pace.js";
import { playerStopWindow } from "../worker/public/js/pit-strategy.js";
import { stopsDue, wanted } from "../worker/public/js/pit-rules.js";
import { estimateMs } from "../worker/public/js/race-length.js";
import { RaceReport } from "../worker/public/js/race-report.js";
import { Sim } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders, buildWorldLayout } from "../worker/public/js/world-colliders.js";
import { FEATURE_CAR2, FEATURE_CONTROLS, FEATURE_SURFACE, storedTwin } from "./v3-twin.mjs";
import { FEATURE_TYRE2, FEATURE_TYRELIFE } from "./tyre-stint.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DT = 1 / 400, WASM = join(root, "assets/practice/ar01.wasm");

export async function longRace({ circuit = "gp", length = "full", rules = null, seed = 1, cars = 8, level = 45, wet = false, field = false, failures = true, neutralAt = null, out = null }) {
  // A circuit that is stored in version 3 races as it is
  const stored = new Uint8Array(readFileSync(join(root, "assets/tracks", circuit, "track.bin")));
  const bytes = stored[4] === 3 ? stored : storedTwin(circuit, FEATURE_SURFACE | FEATURE_CONTROLS | FEATURE_CAR2 | FEATURE_TYRE2 | FEATURE_TYRELIFE);
  const track = { ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes };
  const sim = await Sim.instantiate(new WebAssembly.Module(readFileSync(WASM)));
  const { pitLane } = buildWorldLayout(track);
  sim.loadTrack(bytes, buildWorldColliders(track), wet);
  const said = [], log = new RaceReport(), inputs = new LapInputs(PRACTICE_TICKS);
  const M = new AIRaceManager(track, { pitLane, onSteward: () => {}, onRadio: (text, who) => { if (who === "race-control") said.push(`${Math.round(M.raceElapsedMs / 1000)} s: ${text}`); } });
  const settings = { laps: length, pitRules: rules, gridSize: cars, skillMode: "club", level, placementMode: "choose", chosenSlot: cars, seed, failures };
  const setup = M.setupRace(buildLocalFallbackGrid({ ...settings, wet }), settings, { wet, tyreLife: true });
  log.reset();
  sim.setCompound(wet ? 1 : 0);
  sim.setWear(M.tyreWearRate);
  const { pos, yaw } = setup.playerPose;
  if (!field) sim.setGridPose(pos[0], pos[1], pos[2], yaw);
  const beside = M.geom.S >> 1, c0 = track.center[beside];
  const away = { pos: [c0[0] + M.geom.sideX[beside] * 300, c0[1], c0[2] + M.geom.sideZ[beside] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  if (field) M.playerHintIdx = beside;
  const bot = new ClubDriver(track, 2), pace = guidePace(wet), q = { steer: 0, throttle: 0, brake: 0, flags: 0 };
  bot.plan = speedPlan(track, pace.lateral, pace.braking, wet);
  const world = { sims: [null, null, sim], states: [null, null, null], out: [true, true, false] };
  let state = sim.state();
  for (let k = 0; k < 40; k++) M.stepPhysics(DT, null, field ? away : state, false, 5);
  M.goGreen();
  if (field && M.tyreWearRate > 1) M._playerWears = true;
  const heap = () => { globalThis.gc?.(); return Math.round(process.memoryUsage().heapUsed / 1e5) / 10; };
  const buffers = () => Math.round(process.memoryUsage().arrayBuffers / 1e5) / 10;
  const memory = [[heap(), buffers()]], stood = new Map(), stuck = [], costs = [], began = performance.now();
  let half = false, slice = performance.now(), lastLap = 1, resets = 0, idle = 0, k = 0;
  const live = () => M.phase === "racing" && (!field || M.cars.some((c) => !c.finished && !c.retired));
  for (; live() && k < 400 * 3.2 * 3600; k++) {
    if (!field) {
      q.flags = 0;
      if (k % 10 === 0) { world.states[2] = state; bot.decide(world); q.steer = bot.steer; q.throttle = bot.throttle; q.brake = bot.brake; q.flags = bot.flags & 6; }
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      state = sim.state(k & 1 ? 1 : 0);
      inputs.push(q);
    }
    if (neutralAt && Math.abs(M.raceElapsedMs / 1000 - neutralAt) < DT) M.callSafetyCar();
    M.stepPhysics(DT, field ? null : sim, field ? away : state, false, 0);
    if (!field && M.playerLap !== lastLap) {
      log.lap(M, sim, state, lastLap, M.playerBestLapMs || 1);
      lastLap = M.playerLap;
      const wear = Math.max(...[0, 1, 2, 3].map((w) => sim.tireWear(w))), due = stopsDue(M.rule, M.playerKinds, M.playerPitStops);
      const next = wet ? "W" : wanted(M.rule, M.playerKinds)[0] ?? "H", plan = playerStopWindow(M, wear, M.playerCompound, next);
      if ((plan?.end && lastLap >= plan.end) || wear > 0.8 || (due && lastLap >= M.lapsExpected() - due - 1)) {
        sim.setCompound(wet ? 1 : { S: 0, M: 1, H: 2 }[next]);
        sim.pitRepair();
        M.recordPlayerPitStop(next);
      }
    }
    if (k % 400 === 0) for (const c of M.cars) {
      const n = c.v < 0.5 && !c.finished && !c.retired ? (stood.get(c) ?? 0) + 1 : 0;
      stood.set(c, n);
      if (n === 30) stuck.push(`${c.code} ${c.pitPhase} lap ${c.lap} at ${Math.round(c.s)} m`);
    }
    if (k % 24000 === 23999) { const now = performance.now(); costs.push((now - slice) / 24000 * 1000); slice = now; }
    if (!half && M.cars.some((c) => c.lap > M.totalLaps / 2)) { half = true; memory.push([heap(), buffers()]); slice = performance.now(); }
  }
  const wall = (performance.now() - began) / 1000;
  const unfinished = M.cars.filter((c) => !c.finished && !c.retired).length;
  if (M.phase === "racing") M.phase = "cooldown";
  if (M.phase === "cooldown") M._endRace();
  memory.push([heap(), buffers()]);
  const rows = M.getStandings(), report = log.finish(M, rows, circuit, false, null);
  const lap = M.cars.reduce((a, c) => a + c.paceMs, 0) / M.cars.length;
  const result = { circuit, length, seed, wet, level, rule: M.rule, laps: M.totalLaps, scheduled: M.scheduledLaps, lapM: Math.round(M.geom.totalLen), rate: +M.tyreWearRate.toFixed(2),
    wonInMin: +(Math.min(...rows.filter((r) => r.finishTimeMs > 0).map((r) => r.finishTimeMs)) / 60000).toFixed(1),
    estimateMin: +(estimateMs(length, M.scheduledLaps, lap, 2).ms / 60000).toFixed(1), lapSec: +(lap / 1000).toFixed(1),
    rows: rows.map((r) => ({ place: r.pos, who: r.isPlayer ? "YOU" : r.code, sets: r.sets.map((s, i) => s.kind + ((r.sets[i + 1]?.lap ?? M.totalLaps + 1) - s.lap)).join(" "), stops: r.pitStops,
      gap: r.retired ? "out" : r.gapLabel || +r.gapSec.toFixed(1), best: +(r.bestLapMs / 1000).toFixed(1), ruling: r.ruling, penalty: r.penaltySec })),
    stuck, unfinished, said, resets, memory, microsPerStep: [costs[0], costs[costs.length >> 1], costs.at(-1)].map((x) => +(x ?? 0).toFixed(1)), wall: Math.round(wall), ticks: k, reportBytes: JSON.stringify(report).length,
    events: M.story.events.length, chart: M.story.chart.length };
  out?.(result);
  return result;
}

export function show(r) {
  console.log(`\n${r.circuit} ${r.length} seed ${r.seed}${r.wet ? " wet" : ""}: ${r.laps}${r.laps < r.scheduled ? ` of ${r.scheduled}` : ""} laps of ${r.lapM} m, tyre factor ${r.rate}, won in ${r.wonInMin} min (estimate ${r.estimateMin}), rule ${r.rule.kind}${r.rule.stops || ""}`);
  for (const p of r.rows) console.log(`  P${p.place} ${p.who.padEnd(4)} ${String(p.stops).padStart(2)} stops  ${p.sets.padEnd(30)} ${p.gap}${p.penalty ? `  +${p.penalty} s` : ""}${p.ruling ? `  ${p.ruling}` : ""}`);
  console.log(`  stuck: ${r.stuck.join("; ") || "none"}, unfinished ${r.unfinished}; heap/buffers MB at start, half, end: ${r.memory.map((m) => m.join("/")).join(", ")}; µs a step early, middle, late: ${r.microsPerStep.join(", ")}; ${r.ticks} steps in ${r.wall} s; report ${r.reportBytes} bytes, ${r.events} events`);
  if (r.said.length) console.log(`  race control: ${r.said.join(" | ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: a } = parseArgs({ options: { tracks: { type: "string", default: "gp" }, length: { type: "string", default: "full" }, rules: { type: "string" }, seeds: { type: "string", default: "1" }, from: { type: "string", default: "1" },
    cars: { type: "string", default: "8" }, level: { type: "string", default: "45" }, wet: { type: "boolean", default: false }, field: { type: "boolean", default: false }, neutral: { type: "string" }, json: { type: "string" } } });
  const all = [];
  for (const circuit of a.tracks.split(",")) for (let s = +a.from; s < +a.from + +a.seeds; s++) {
    all.push(await longRace({ circuit, length: Number(a.length) || a.length, rules: a.rules ?? null, seed: s, cars: +a.cars, level: +a.level, wet: a.wet, field: a.field, neutralAt: +a.neutral || null, out: show }));
    if (a.json) writeFileSync(a.json, JSON.stringify(all));
  }
  const bad = all.flatMap((r) => [...r.stuck, ...r.rows.filter((p) => p.ruling && p.who !== "YOU").map((p) => `${p.who}: ${p.ruling}`)]);
  console.log(`\n${all.length} races, ${bad.length ? `PROBLEMS: ${bad.join("; ")}` : "nobody stuck, no rival in breach"}`);
  process.exitCode = bad.length ? 1 : 0;
}
