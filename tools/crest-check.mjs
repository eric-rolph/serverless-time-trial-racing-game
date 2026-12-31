#!/usr/bin/env node
// Do crests and hollows hold a car that is really quick? tools/track_gate.mjs drives a guide lap and one a little
// harder. This drives the same controller harder and harder until it cannot stay on the road any more, and looks at the
// quickest lap that hit nothing and kept to the road: its time against the rivals' author lap, and over every
// crest and hollow of the road the least load on the four tyres together, as a share of the car's weight. A single
// wheel may hang in the air all the same: this car lifts a front wheel in slow corners, on level ground too. How long
// is reported apart; compare it with a circuit that is live, for example assets/tracks/rot-916938/track.bin.
//
//   node tools/crest-check.mjs [--wasm worker/assets/sim.wasm] <track.bin>...
//
// Exit 1: a car that keeps to the road leaves the ground (less than 5 % of its weight on the tyres).
import { readFileSync } from "node:fs";
import { AIRaceManager } from "../worker/public/js/ai-race.js";
import { CAR, useCar } from "../worker/public/js/car-data.js";
import { guideLap, guidePace } from "../worker/public/js/guide-lap.js";
import { authorMs } from "../worker/public/js/rival-pace.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout } from "../worker/public/js/world-colliders.js";

const args = process.argv.slice(2), at = args.indexOf("--wasm");
const wasm = at < 0 ? "worker/assets/sim.wasm" : args.splice(at, 2)[1];
const module = new WebAssembly.Module(readFileSync(wasm));
const CORNER = [1.15, 1.3, 1.45, 1.6, 1.75, 1.9], BRAKE = 1.35; // times the pace the guide shows learners
let flew = 0;

async function lap(track, colliders, corner) {
  const sim = await Sim.instantiate(module), { step, state } = sim, pace = guidePace(false);
  const load = new Float32Array(track.S).fill(9), speed = new Float32Array(track.S);
  let now = null, ticks = 0, off = 0, hits = 0, finished = true, hanging = 0, hang = 0, longest = 0, at = 0;
  sim.state = () => (now = state.call(sim));
  sim.step = (...input) => {
    const status = step.call(sim, ...input);
    ticks++;
    hits += sim.impacts().length;
    if (status & STATUS.OFF_TRACK) off++;
    if (ticks > TICK_RATE) {
      const i = Math.floor(now.lapProgress * track.S) % track.S;
      const loads = [0, 1, 2, 3].map((k) => sim.tireLoad(k) / CAR.weightN), sum = loads.reduce((a, x) => a + x);
      hang = Math.min(...loads) < 0.005 ? hang + 1 : 0;
      if (hang) hanging++;
      if (hang > longest) { longest = hang; at = i; }
      if (sum < load[i]) { load[i] = sum; speed[i] = now.speed; }
    }
    return (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0;
  };
  try {
    await guideLap(sim, track, { background: true, colliders, lateral: pace.lateral * corner, braking: pace.braking * Math.min(corner, BRAKE) });
  } catch { finished = false; }
  return { corner, seconds: ticks / TICK_RATE, clean: finished && !off && !hits, load, speed, hanging: hanging / TICK_RATE, longest: longest / TICK_RATE, at };
}

/** Places where the road's own bending in height is felt at this speed: [sample, share of the weight it adds or takes]. */
function surprises(track, speed) {
  const { S, center } = track, y = (i) => center[(i + S) % S][1], found = [];
  const felt = Array.from({ length: S }, (_, i) => (y(i + 6) - 2 * y(i) + y(i - 6)) / 225 * speed[i] ** 2 / 9.81);
  for (let i = 0; i < S; i++) {
    const near = felt.map((v, k) => (Math.min((k - i + S) % S, (i - k + S) % S) <= 20 ? Math.abs(v) : 0));
    if (Math.abs(felt[i]) > 0.2 && Math.abs(felt[i]) === Math.max(...near)) found.push([i, felt[i]]);
  }
  return found;
}

for (const file of args) {
  const b = readFileSync(file), track = parseTrack(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  useCar(track.version >= 3 ? 2026 : 0);
  const author = authorMs(track, new AIRaceManager(track, {}).geom, false) / 1000, colliders = buildWorldLayout(track).worldColliders;
  let best = null;
  for (const corner of CORNER) {
    const l = await lap(track, colliders, corner);
    if (l.clean && (!best || l.seconds < best.seconds)) best = l;
  }
  if (!best) { console.log(`${file}: no clean lap at any of these paces`); continue; }
  const places = surprises(track, best.speed), crests = places.filter((p) => p[1] < 0);
  const least = Math.min(...best.load), where = best.load.indexOf(least);
  if (least < 0.05) flew++;
  console.log(`${file.split(/[\\/]/).slice(-2).join("/")}: quickest clean lap ${best.seconds.toFixed(1)} s at ${best.corner} times the guide's cornering, author lap ${author.toFixed(1)} s; least load ` +
    `${least.toFixed(2)} at ${Math.round(where * 2.5)} m and ${(best.speed[where] * 3.6).toFixed(0)} km/h; ${crests.length} crests, ${places.length - crests.length} hollows; ` +
    `a single wheel without load for ${best.hanging.toFixed(1)} s of the lap, at most ${best.longest.toFixed(2)} s in one go (${Math.round(best.at * 2.5)} m, ${(best.speed[best.at] * 3.6).toFixed(0)} km/h); crests: ` +
    crests.map(([i]) => { const j = [...Array(17).keys()].map((k) => (i + k - 8 + track.S) % track.S).reduce((a, k) => (best.load[k] < best.load[a] ? k : a)); return `${Math.round(j * 2.5)} m ${best.load[j].toFixed(2)} at ${(best.speed[j] * 3.6).toFixed(0)}`; }).join(", "));
}
process.exit(flew ? 1 : 0);
