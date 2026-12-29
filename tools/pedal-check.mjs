#!/usr/bin/env node
// Run via the shared PC queue. node tools/pedal-check.mjs new-report.json
// Synthetic devices send real controls through Input and the production WASM.
// A 40 Hz test holds each command over ten ticks as the online race does.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { straightOval } from "./straight-oval.mjs";
import { launch, trailCommand } from "./handling-check.mjs";
import { Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { Input, quantize } from "../worker/public/js/input.js";

const output = process.argv[2];
assert.ok(output, "Choose a new output path");
const read = path => readFileSync(new URL(path, import.meta.url));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const round = n => {
  assert.ok(Number.isFinite(n));
  return +n.toFixed(5);
};
const oval = straightOval(), track = parseTrack(oval.buffer);
const bytes = read("../assets/practice/ar01.wasm");
const sim = await Sim.instantiate(new WebAssembly.Module(bytes));
const pads = [];
const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true });
set("navigator", { getGamepads: () => pads });
set("addEventListener", () => {});
set("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });

const analog = ["wheel", "pad", "touch"];
const devices = [...analog, "keyboard", "buttons"];
const sources = { wheel: "analog", pad: "gamepad", keyboard: "keyboard", touch: "touch", buttons: "touch" };
function fixture(device, level, wet) {
  pads.length = 0;
  const p = { id: device, index: 0, mapping: "standard", connected: true, timestamp: 1, axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  if (device === "pad" || device === "wheel") pads.push(p);
  const input = new Input();
  input.attachSim(sim);
  input.setLevel(level, { device: device === "buttons" ? "touch" : device });
  input.brakeHelp.load(track, wet);
  if (device === "wheel") {
    input.cal = { steer: { id: p.id, axis: 0, rest: 0, ext: -1 }, brake: { id: p.id, axis: 1, rest: 0, ext: 1 } };
  }
  function apply(pedal, turn) {
    if (device === "touch") input.setTouch({ steer: -turn, brake: pedal, autoGas: false });
    if (device === "buttons") input.touchKeys(turn > 0 ? "steerLeft" : turn < 0 ? "steerRight" : null, false, !!pedal, false);
    if (device === "keyboard") {
      input.keys.clear();
      if (pedal) input.keys.add("KeyS");
      if (turn) input.keys.add(turn > 0 ? "KeyA" : "KeyD");
    }
    p.axes[0] = -turn;
    p.axes[1] = pedal;
    p.buttons[6].pressed = pedal >= .5;
    p.buttons[6].value = pedal;
    ++p.timestamp;
  }
  return { input, apply };
}

// Pro isolates the pedal curve from ABS and braking help. Let the touch
// slider settle before comparing it with the preview after the same trim.
function calibration(device) {
  sim.loadTrack(oval, false);
  const state = sim.state();
  const { input, apply } = fixture(device, "pro", false);
  const rows = [];
  for (const [start, end] of [[0, 1], [.1, .9]]) {
    for (const travel of [.1, .25, .5, .75, .9, 1]) {
      let last = 1;
      for (const curve of [1, 1.1, 1.5, 2, 2.4]) {
        input.setSteerSettings({ brakeCurve: curve, brakeStart: start, brakeEnd: end });
        input.resetSmoothing();
        apply(start + (end - start) * travel, 0);
        const preview = input.sample(.025, null).brake;
        input.resetSmoothing();
        let q;
        for (let i = 0; i < 20; ++i) q = input.sample(.025, state);
        assert.equal(q.source, sources[device]);
        const demand = q.brake;
        rows.push({ start, end, travel, curve, preview: round(preview), demand: round(demand),
          error: round(Math.abs(preview - demand)), monotone: demand <= last + 1e-6 });
        last = demand;
      }
    }
  }
  return rows;
}

function drive(device, level, wet, rate, pedal, direction = 0) {
  const stride = HZ / rate, digital = !analog.includes(device);
  let { s } = launch(sim, oval, wet, 100);
  const start = s.tick, entry = sim.stateHash().toString(16);
  const { input, apply } = fixture(device, level, wet);
  const lock = [0, 0, 0, 0], loaded = [0, 0, 0, 0];
  let yaw = 0, distance = 0, peakBrake = 0, area = 0, steer = 0, first = null, q;
  while (direction ? s.tick - start < HZ : s.speed * 3.6 > 10) {
    const k = s.tick - start;
    assert.ok(k < 15 * HZ, "Failed to stop " + [device, level, wet, rate, pedal].join("/"));
    if (k % stride === 0) {
      const t = k / HZ;
      // Equal physical demands within each device. Keys have no fractional
      // travel. The digital test releases the brake into a sustained turn.
      const trail = trailCommand(t, pedal);
      apply(!direction ? pedal : digital ? Number(t < .4) : trail.brake,
        !direction ? 0 : direction * (digital ? Number(t >= .25) : device === "wheel" ? trail.steer : trail.steer * 5));
      const raw = input.sample(1 / rate, s);
      assert.equal(raw.source, sources[device]);
      assert.ok(Number.isFinite(raw.brake) && raw.brake >= 0 && raw.brake <= 1);
      q = quantize(raw);
    }
    peakBrake = Math.max(peakBrake, q.brake / 65535);
    area += q.brake / 65535;
    steer = Math.max(steer, Math.abs(q.steer / 32767));
    if (first === null && q.brake) first = k * 1000 / HZ;
    const [x, , z] = s.pos;
    const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    assert.equal(status & (STATUS.ERROR | STATUS.LIMITS | STATUS.OFF_TRACK | STATUS.LAP_INVALID), 0);
    s = sim.state();
    distance += Math.hypot(s.pos[0] - x, s.pos[2] - z);
    yaw += s.angVel[1] * 180 / Math.PI / HZ;
    for (let i = 0; i < 4; ++i) if (s.speed * 3.6 >= 10 && s.wheels[i].slipRatio <= -.99) {
      lock[i] += 1000 / HZ;
      if (sim.tireLoad(i) > 250) loaded[i] += 1000 / HZ;
    }
  }
  return { device, level, wet, rate, pedal, direction, entry, first, peakBrake: round(peakBrake),
    meanBrake: round(area / (s.tick - start)), peakSteer: round(steer), lockMs: lock, loadedLockMs: loaded,
    yaw: round(yaw), distance: round(distance), exitKmh: round(s.speed * 3.6), ticks: s.tick - start,
    hash: sim.stateHash().toString(16) };
}

const trials = [], runs = [], starts = [new Set(), new Set()];
for (const [seed, device] of devices.entries()) {
  const curves = analog.includes(device) ? calibration(device) : [];
  const rows = [];
  for (const wet of [false, true]) for (const rate of [400, 40]) {
    for (const pedal of analog.includes(device) ? [.55, 1] : [1]) {
      for (const direction of [0, -1, 1]) {
        const row = drive(device, "normal", wet, rate, pedal, direction);
        starts[+wet].add(row.entry);
        rows.push(row);
      }
    }
  }
  const stops = rows.filter(r => !r.direction), turns = rows.filter(r => r.direction);
  const worst = (arr, fn) => Math.max(0, ...arr.map(fn));
  const lockMs = worst(rows, r => Math.max(...r.loadedLockMs));
  const error = worst(curves, r => r.error);
  const asymmetry = round(worst(turns.filter(r => r.direction > 0), r => Math.abs(r.yaw + turns.find(o =>
    o.direction < 0 && o.rate === r.rate && o.wet === r.wet && o.pedal === r.pedal).yaw)));
  const tasks = {
    previewMatches: error < .00003,
    linear: curves.every(r => r.curve !== 1 || Math.abs(r.demand - r.travel) < .00003),
    monotone: curves.every(r => r.monotone),
    direct: stops.every(r => r.peakSteer === 0 && Math.abs(r.yaw) < .1),
    brakes: stops.every(r => r.first != null && r.first <= 25 && r.exitKmh <= 10),
    steers: turns.every(r => r.direction * r.yaw > .1),
    symmetry: asymmetry < .15,
    guard: lockMs <= 25,
  };
  const metrics = { error, lockMs, asymmetry,
    maxStop: worst(stops.filter(r => r.pedal === 1), r => r.distance),
    maxDry: worst(stops.filter(r => !r.wet && r.pedal === 1), r => r.distance) };
  trials.push({ seed: 401 + seed, tasks, metrics, hack_flags: [] });
  runs.push({ device, curves, rows });
  console.log(device, JSON.stringify(metrics), Object.keys(tasks).filter(k => !tasks[k]).join(","));
}
assert.deepEqual(starts.map(s => s.size), [1, 1], "different entry speed or state");
const result = { verifier: hash(read("./pedal-check.mjs")), kernel: hash(bytes), fixture: hash(oval),
  candidate: hash(read("../worker/public/js/input.js")), trials, runs, k: trials.length };
writeFileSync(output, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
