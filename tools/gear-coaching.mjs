#!/usr/bin/env node
// Observe the engaged gear at every station. Perturb only the driver's
// shift buttons. Keep the adaptive guide on pedals, steering and energy.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { corpus, readCommands, verifyTrack } from "./stock-ar01.mjs";
import { STOCK } from "../worker/public/js/car-setup.js";
import { guideLap } from "../worker/public/js/guide-lap.js";
import { LapInputs, buildLapLog } from "../worker/public/js/lap.js";
import { adviceFor, matchedGearReference, turnWindows } from "../worker/public/js/lap-advice.js";
import { PaceBook } from "../worker/public/js/pace.js";
import { RotorTelemetry } from "../worker/public/js/rotor-telemetry.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { DistanceTrace } from "../worker/public/js/trace.js";
import { parseTrack, circuitGuide } from "../worker/public/js/track.js";
import { buildWorldLayout, packWorldColliders } from "../worker/public/js/world-colliders.js";

const expected = {
  "club-dry": [2, 3, 5], "club-wet": [], "gp-dry": [4, 11],
  "rot-916937-dry": [8, 9, 13], "rot-916936-wet": [],
  "week-902651-dry": [8, 10, 12, 14], "week-902651-wet": [10],
};
const asset = name => readFileSync(new URL("../assets/" + name, import.meta.url));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const kernel = asset("practice/ar01.wasm");
assert.equal(sha(kernel), corpus.kernelSha256);
const module = await WebAssembly.compile(kernel);
let laps = 0, ticks = 0, tips = 0;

for (const [key, turns] of Object.entries(expected)) {
  const ref = corpus.laps[key], layout = corpus.layouts[ref.layout], wet = ref.wet;
  const bytes = asset("tracks/" + ref.layout + "/track.bin");
  verifyTrack(bytes, layout);
  const track = parseTrack(Uint8Array.from(bytes).buffer), guide = circuitGuide(track);
  const colliders = buildWorldLayout(track).worldColliders;
  assert.equal(sha(packWorldColliders(colliders)), layout.colliderSha256);
  const pace = new PaceBook("local", track.bytes, true, wet);
  const windows = turnWindows(guide, new DistanceTrace().tick.length - 1);
  const coached = [];
  let baseline;
  for (const target of [null, ...windows.filter(w => w.to - w.exit >= 18)]) {
    const gears = baseline?.graph.gear, apex = target?.apex, gear = gears?.[apex];
    if (target && !(gear >= 1 && gear <= 7 && gears[apex - 1] === gear && gears[apex + 1] === gear)) continue;
    const sim = await Sim.instantiate(module), lap = new DistanceTrace(), rotor = new RotorTelemetry();
    const commands = new LapInputs(TICK_RATE * 300), step = sim.step.bind(sim);
    sim.step = (steer, throttle, brake, flags) => {
      // Request one early upshift, then prevent a compensating downshift.
      // Engine protection can refuse it. The measured gear is authoritative.
      if (target && lap.cursor >= apex - 6 && lap.cursor < Math.min(target.to, target.exit + 14)) {
        const current = sim.gear();
        if (current === gear + 1) flags &= ~6;
        if (current <= gear) flags = (flags & ~6) | 2;
      }
      const q = { steer, throttle, brake, flags };
      commands.push(q);
      const status = step(steer, throttle, brake, flags), s = sim.state();
      assert(!(status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.OFF_TRACK | STATUS.LIMITS)));
      assert.equal(sim.impacts().length, 0);
      rotor.observe(s, sim, q, 1 / TICK_RATE, wet ? 1 : 0, 0);
      lap.record(s, brake / 65535, !!(status & STATUS.LAP_COMPLETE), throttle / 65535, {
        gear: sim.gear(), lockupMask: rotor.fullLockMask, frontLockTick: rotor.frontLockTick, wet, steer: steer / 32767,
      });
      return status;
    };
    await guideLap(sim, track, { setup: STOCK, wet, colliders, background: true });
    const log = buildLapLog(track.bytes, commands, sim.stateHash(), sim.lapTimeTicks(), STOCK);
    if (!target) readCommands(Buffer.from(log), ref, layout.layoutHash);
    const played = await pace.replay(log, BigInt("0x" + layout.layoutHash), { module, tape: false, background: true });
    assert.equal(played.finalHash, sim.stateHash());
    assert.deepEqual(lap.gear, played.graph.gear);
    assert.equal(lap.gear.filter(g => g > 0).length, lap.tick.length - 1);
    baseline ??= played;
    const compare = manual => adviceFor({ lap, reference: baseline.graph, guide,
      compareGears: matchedGearReference(manual, STOCK, wet, baseline) });
    assert(!compare(false).worst.some(t => t.rule === "wrongGear"));
    const manual = compare(true);
    if (!target) assert.equal(manual.rule, "clean");
    for (const tip of manual.worst.filter(t => t.rule === "wrongGear")) {
      assert.equal(tip.turn, target.number);
      assert.equal(lap.gear[apex], gear + 1);
      coached.push(tip.turn);
      tips++;
    }
    laps++;
    ticks += commands.length;
  }
  assert.deepEqual(coached, turns, key);
  console.log(key, "gear comparisons", coached);
}
assert.equal(laps, 35);
console.log({ laps, ticks, tips });
