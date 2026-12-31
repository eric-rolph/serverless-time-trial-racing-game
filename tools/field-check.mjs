#!/usr/bin/env node
// A race with a full grid: seven rivals and one car in the referee's kernel. tools/race_batch.mjs races rivals only;
// here the eighth car is as wide, as slow to stop and as hard as the player's. The guide drives it at `pace` times the
// cornering it shows learners. It does not look at other cars, so it is a rude neighbour, and most rivals that retire
// do so because of a braking zone they arrive at side by side.
//
//   node tools/field-check.mjs [--pace 1.15] [--level pro] [--slot 5] [--laps 2] [--seed 7] <track.bin>...
//
// Compare the numbers with those of a circuit that is live: one race says little.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { AIRaceManager, buildLocalFallbackGrid } from "../worker/public/js/ai-race.js";
import { useCar } from "../worker/public/js/car-data.js";
import { guideLap, guidePace } from "../worker/public/js/guide-lap.js";
import { seeded } from "../worker/public/js/rival-pace.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout } from "../worker/public/js/world-colliders.js";

const { values: args, positionals: files } = parseArgs({ allowPositionals: true, options: {
  pace: { type: "string", default: "1.15" }, level: { type: "string", default: "pro" }, slot: { type: "string", default: "5" },
  laps: { type: "string", default: "2" }, seed: { type: "string", default: "7" }, wasm: { type: "string", default: "worker/assets/sim.wasm" },
} });
const module = new WebAssembly.Module(readFileSync(args.wasm)), laps = +args.laps, seed = +args.seed;

for (const file of files) {
  const b = readFileSync(file), track = parseTrack(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), lap = track.S * 2.5;
  useCar(track.version >= 3 ? 2026 : 0);
  Math.random = seeded(seed * 104729 + 11);
  const { pitLane, worldColliders } = buildWorldLayout(track), race = new AIRaceManager(track, { pitLane });
  const settings = { gridSize: 8, laps, skillMode: args.level, placementMode: "choose", chosenSlot: +args.slot, seed };
  race.setWorldColliders(worldColliders);
  const { playerPose } = race.setupRace(buildLocalFallbackGrid({ ...settings, wet: false }), settings, { wet: false });
  const sim = await Sim.instantiate(module), { step, state, registerColliders } = sim;
  const out = new Map(), sides = new Map();
  let now = null, ticks = 0, off = 0, hits = 0, passes = 0, end = "stopped";
  sim.registerColliders = (list) => { registerColliders.call(sim, list); sim.setGridPose(...playerPose.pos, playerPose.yaw); race.goGreen(); };
  sim.state = () => (now = state.call(sim));
  sim.step = (...input) => {
    const status = step.call(sim, ...input), here = state.call(sim), outside = Boolean(status & STATUS.OFF_TRACK);
    ticks++; hits += sim.impacts().length; off += outside;
    race.setPlayerDrs?.(sim.drsOpen() > 0.5);
    race.stepPhysics(1 / TICK_RATE, sim, here, outside, 0);
    for (const c of race.cars) if (c.retired && !out.has(c)) out.set(c, `${Math.round(((c.totalDist % lap) + lap) % lap)} m in lap ${c.lap}`);
    if (ticks % 20 === 0 && ticks > 12 * TICK_RATE) {
      const field = [...race.cars.filter((c) => !c.finished && !c.retired && c.pitPhase === "track").map((c) => [c.profile.code, c.totalDist]), ["you", race.playerTotalDist]];
      field.forEach(([a, x], i) => field.slice(i + 1).forEach(([o, y]) => {
        const side = Math.sign(x - y) * (Math.abs(x - y) > 4), before = sides.get(a + o);
        if (side && before && side !== before) passes++;
        if (side) sides.set(a + o, side);
      }));
    }
    if (race.phase !== "racing" || race.playerLap > laps || ticks > TICK_RATE * laps * 140) { end = race.playerLap > laps || race.phase !== "racing" ? "finished" : "out of time"; throw new Error("the race is over"); }
    return (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS | STATUS.LAP_COMPLETE)) >>> 0;
  };
  const pace = guidePace(false);
  try { await guideLap(sim, track, { background: true, colliders: worldColliders, lateral: pace.lateral * args.pace, braking: pace.braking * Math.min(args.pace, 1.35) }); } catch { /* the end of the race, or of the guide's way */ }
  console.log(`${file.split(/[\\/]/).slice(-2).join("/")} ${args.level} from ${args.slot}: ${end} after ${(ticks / TICK_RATE).toFixed(0)} s; ${passes} passes, ${race.rivalContacts} touches, ` +
    `${race.rivalBarrierHits} wall contacts, ${race.retiredCount} retired${out.size ? ` (${[...out.values()].join(", ")})` : ""}; the kernel car hit something ${hits} times and was off the road for ${(off / TICK_RATE).toFixed(1)} s`);
}
