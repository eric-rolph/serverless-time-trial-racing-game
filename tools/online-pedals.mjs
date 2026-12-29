#!/usr/bin/env node
// node tools/online-pedals.mjs new-report.json [--compare]
// Queue on the shared PC. Simulated control backlog, no sockets or wall
// clock. Only dry stock is available online. Rain and bias are stress cases.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { straightOval } from "./straight-oval.mjs";
import { launch } from "./handling-check.mjs";
import { Input, quantize, quantizeOnline } from "../worker/public/js/input.js";
import { ABS, TC, OnlinePedals } from "../worker/public/js/online-pedals.js";
import { Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";

const output = process.argv[2], compare = process.argv.includes("--compare");
assert.ok(output && !output.startsWith("-"), "Choose a new output path");
const bytes = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
const sim = await Sim.instantiate(new WebAssembly.Module(bytes));
const oval = straightOval(), track = parseTrack(oval.buffer);
const pad = { id: "pad", index: 0, mapping: "standard", connected: true, timestamp: 1,
  axes: [0, 0, 0, 0], buttons: Array.from({length: 17}, () => ({pressed: false, value: 0})) };
const stub = (name, value) => Object.defineProperty(globalThis, name, {value, configurable: true});
stub("navigator", {getGamepads: () => [pad]});
stub("addEventListener", () => {});
stub("localStorage", {getItem: () => null, setItem() {}, removeItem() {}});
const round = n => +n.toFixed(5);

function stop({wet, kmh, bias, pedal, backlog}, shared) {
  let {s} = launch(sim, oval, wet, kmh, bias);
  const start = s.tick, entry = sim.stateHash().toString(16);
  const input = new Input(), feedback = new OnlinePedals();
  input.attachSim(sim);
  input.setLevel("normal", {device: "pad"});
  input.brakeHelp.load(track, wet);
  input.setOnlineDriving(true);
  const pending = [], applied = {};
  let distance = 0, peak = 0, deepMs = 0, lockMs = 0, q;
  while (s.speed * 3.6 > 10) {
    const k = s.tick - start;
    assert.ok(k < 15 * HZ, "Did not stop");
    if (!(k % 10)) {
      pad.buttons[6] = {pressed: pedal >= .5, value: pedal};
      ++pad.timestamp;
      input.beginFrame();
      // Pre-fill the verified input queue before consuming group zero.
      // Measure from the first applied brake, excluding travel while a
      // press is in transit. Subsequent groups receive delayed feedback.
      do {
        const raw = shared ? input.sampleOnline(.025, s, Infinity, true) : input.sample(.025, s);
        assert.equal(raw.source, "gamepad");
        const packet = shared ? quantizeOnline(raw) : quantize(raw);
        assert.equal(packet.flags & (TC | ABS), shared ? TC | ABS : 0);
        pending.push(packet);
      } while (pending.length <= backlog);
      q = pending.shift();
      input.endFrame();
    }
    feedback.apply(sim, s, q, applied);
    assert.ok(applied.brake <= q.brake && applied.brake >= 0 && !(applied.flags & ~31));
    const [x, , z] = s.pos;
    const status = sim.step(q.steer, applied.throttle, applied.brake, applied.flags);
    assert.equal(status & (STATUS.ERROR | STATUS.LIMITS | STATUS.OFF_TRACK | STATUS.LAP_INVALID), 0);
    s = sim.state();
    distance += Math.hypot(s.pos[0] - x, s.pos[2] - z);
    let slip = 0;
    for (let i = 0; i < 4; ++i) if (sim.tireLoad(i) > 250) slip = Math.max(slip, -s.wheels[i].slipRatio);
    peak = Math.max(peak, slip);
    if (slip >= .5) deepMs += 1000 / HZ;
    if (slip >= .99) lockMs += 1000 / HZ;
  }
  return {entry, distance: round(distance), deepMs, lockMs, peak: round(peak), hash: sim.stateHash().toString(16)};
}

const runs = [];
for (const wet of [false, true]) for (const kmh of [100, 180]) for (const bias of [-2, 0, 2]) {
  for (const pedal of [.55, 1]) {
    let entry, best = Infinity, worst = 0;
    for (const backlog of [0, 1, 2, 4, 6, 9]) {
      const test = {wet, kmh, bias, pedal, backlog};
      const current = stop(test, true);
      const previous = compare ? stop(test, false) : undefined;
      entry ??= current.entry;
      assert.equal(current.entry, entry);
      if (previous) assert.equal(previous.entry, entry);
      assert.equal(current.deepMs, 0);
      best = Math.min(best, current.distance);
      worst = Math.max(worst, current.distance);
      runs.push({wet, kmh, bias, pedal, delayMs: backlog * 25, current, previous});
    }
    assert.ok(worst - best < 2, "Distance depends on backlog " + [wet, kmh, bias, pedal, worst - best]);
  }
}
writeFileSync(output, JSON.stringify({runs}, null, 2) + "\n", {flag: "wx"});
console.log("Verified", runs.length, "stops. Maximum loaded braking slip", Math.max(...runs.map(x => x.current.peak)));
