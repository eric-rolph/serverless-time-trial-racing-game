#!/usr/bin/env node
// Time warm corner retries separately from verification and initial replay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Sim } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders } from "../worker/public/js/world-colliders.js";
import { prepareCorner, primeCornerRetry } from "../worker/public/js/corner-practice.js";

const module = new WebAssembly.Module(readFileSync("assets/practice/ar01.wasm"));
const make = Sim.instantiate.bind(Sim);
Sim.instantiate = () => make(module);
const controller = new AbortController();
for (const name of ["gp", "club", "week-902651"]) {
  const bytes = readFileSync("assets/tracks/" + name + "/track.bin");
  const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const colliders = buildWorldColliders(track);
  const ticks = new DataView(new ArrayBuffer(8 * 1000));
  for (let i = 0; i < 1000; ++i) ticks.setUint16(i * 8 + 2, 30000, true);
  const exercise = { recording: { wet: name === "club", ticks }, start: 1000, gates: [] };
  const load = () => prepareCorner(track, exercise, controller.signal, () => {}, colliders);
  const run = sim => {
    assert.equal(sim.state().tick, exercise.start);
    const start = sim.stateHash();
    for (let k = 0; k < 300; ++k) sim.step(50, 6400, 19500, 0);
    return [start, sim.stateHash()];
  };
  const reference = run(await load());
  for (const staged of [false, true]) {
    const times = [];
    for (let k = 0; k < 32; ++k) {
      if (staged) await primeCornerRetry(exercise);
      const t = performance.now();
      const sim = await load();
      times.push(performance.now() - t);
      assert.deepEqual(run(sim), reference);
    }
    times.sort((a,b) => a-b);
    console.log(name, staged ? "results menu" : "direct", "32 deterministic retries, median / p95 / max ms",
      [times[15],times[30],times[31]].map(t => t.toFixed(3)).join(" / "));
  }
}
