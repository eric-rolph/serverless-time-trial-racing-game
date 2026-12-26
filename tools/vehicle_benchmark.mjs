#!/usr/bin/env node
// Run with node tools/vehicle_benchmark.mjs. Uses the staged or bundled
// kernel and the original week-902651 circuit. No network, lap logs or hardware.
//
// AR-01, stock reset temperatures. Hold the service brake for 1 s to settle
// the suspension. Launch at full throttle, shifting up once per gear at the car's
// change point. On the first tick at or above 100 km/h, switch directly to full brake
// and stay in gear until <= 1 km/h. Repeat with fixed partial brake inputs.
// Zero steer, no handbrake or input assists.
// Distances are measured along the straight's horizontal axis, not integrated
// wheel speed. The slight uphill grade is part of this circuit-specific test.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { CAR } from "../worker/public/js/car-data.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const staged = new URL("../worker/assets/sim.wasm", import.meta.url);
const bytes = existsSync(staged) ? readFileSync(staged) : read("assets/practice/ar01.wasm");
const wasm = new WebAssembly.Module(bytes);
const imports = {};
for (const { module, name } of WebAssembly.Module.imports(wasm)) {
  (imports[module] ??= {})[name] = () => 0;
}
const track = parseTrack(Uint8Array.from(read("assets/tracks/week-902651/track.bin")).buffer);

// On this track +X runs along the grid, with Z=0 down the middle. Include
// one sample behind the line for the rear axle. Check the actual track data
// before using that frame, then require clearance for every wheel every tick.
assert.equal(track.spawnIndex, 0);
const straight = [track.S - 1, ...Array.from({ length: 61 }, (_, i) => i)];
for (const [n, i] of straight.entries()) {
  const [x, , z] = track.center[i];
  assert(Math.abs(x - (n - 1) * 2.5) < 0.01 && Math.abs(z) < 0.01 && track.width[i] >= 10,
    "Benchmark requires the original week-902651 grid straight");
}

// The two surfaces are separate sessions. Keep the throttle, shift points
// and brake application speed identical for both pressure sweeps.
const wet = process.argv.includes("--wet");
function run(braking = 1) {
  const sim = new Sim(new WebAssembly.Instance(wasm, imports).exports);
  assert.equal(sim.e.sim_abi_version(), 1);
  sim.loadTrack(track.bytes, wet);
  let expectedTick = 0;
  let minClearance = Infinity;
  function tick(throttle, brake, flags = 0) {
    const status = sim.step(0, throttle, brake, flags);
    const state = sim.state();
    assert.equal(status, STATUS.RUNNING, `Invalid track status ${status} at tick ${state.tick}`);
    assert.equal(state.tick, ++expectedTick, "Physics tick failed to advance");
    assert.equal(sim.damage(0), 0, "Damage during benchmark");
    assert(Number.isFinite(state.speed) && state.speed >= 0 && Number.isFinite(state.pos[1]));
    assert(Number.isFinite(sim.rpm()) && sim.gear() >= 1 && sim.gear() <= CAR.gears.length, "Invalid drivetrain");
    for (const { pos: [x, , z], slipRatio } of state.wheels) {
      assert(x >= -2.49 && x <= 149.99 && Math.abs(z) < 4.75, "Wheel left the grid straight");
      assert(Number.isFinite(slipRatio), "Invalid tire slip");
      minClearance = Math.min(minClearance, 5 - Math.abs(z));
    }
    return state;
  }

  // Sim.state() alternates two reusable buffers. Keep scalar snapshots only.
  const snapshot = state => ({ tick: state.tick, x: state.pos[0], y: state.pos[1], kmh: state.speed * 3.6 });
  let state;
  for (let i = 0; i < TICK_RATE; i++) state = tick(0, 65535);
  const start = snapshot(state);
  assert(start.kmh < 0.1 && sim.gear() === 1, "Failed to settle at rest in first gear");
  let lastShiftGear = 0;
  let peakRearSlip = 0;
  while (state.speed * 3.6 < 100) {
    assert(state.tick - start.tick < 12 * TICK_RATE, "Failed to reach 100 km/h");
    const gear = sim.gear();
    const shift = gear < CAR.gears.length && gear > lastShiftGear && sim.rpm() >= CAR.shiftUpRpm;
    if (shift) lastShiftGear = gear;
    state = tick(65535, 0, shift ? 2 : 0);
    if (state.speed * 3.6 >= 10) {
      peakRearSlip = Math.max(peakRearSlip, state.wheels[2].slipRatio, state.wheels[3].slipRatio);
    }
  }
  const brake = snapshot(state);
  const brakeGear = sim.gear();
  assert(brake.kmh < 100.1, "Unexpected speed jump across the braking threshold");
  let lockTicks = 0;
  while (state.speed * 3.6 > 1) {
    assert(state.tick - brake.tick < 8 * TICK_RATE, "Failed to stop");
    state = tick(0, Math.round(braking * 65535));
    if (state.speed * 3.6 >= 10 && state.wheels.some(w => w.slipRatio <= -0.99)) lockTicks++;
  }
  const end = snapshot(state);
  assert(start.x < brake.x && brake.x < end.x, "Invalid forward displacement");
  return { start, brake, end, brakeGear, peakRearSlip, lockTicks, minClearance, hash: sim.stateHash() };
}

const result = run();
assert.deepEqual(run(), result, "Fresh instance replay diverged");
const { start, brake, end, brakeGear, peakRearSlip, lockTicks, minClearance } = result;
const seconds = ticks => (ticks / TICK_RATE).toFixed(4);
console.log([
  `AR-01 / week-902651 / ${wet ? "wet" : "dry"} grid straight / ${TICK_RATE} Hz / fresh replay matched`,
  `WASM SHA-256 ${hash(bytes)}`,
  `Track SHA-256 ${hash(track.bytes)}`,
  "Stock reset, 1 s brake hold, zero steering, no input assists or handbrake.",
  `Full throttle, upshift at ${CAR.shiftUpRpm} rpm. Full service brake at 100 km/h to <=1 km/h, no downshifts.`,
  `Launch ${start.kmh.toFixed(2)} to ${brake.kmh.toFixed(2)} km/h in ${seconds(brake.tick - start.tick)} s over ${(brake.x - start.x).toFixed(2)} m, gear ${brakeGear}.`,
  `Braking to ${end.kmh.toFixed(2)} km/h in ${seconds(end.tick - brake.tick)} s over ${(end.x - brake.x).toFixed(2)} m.`,
  `At >=10 km/h, peak rear drive slip ${peakRearSlip.toFixed(3)}, any wheel at <= -0.99 slip under braking for ${seconds(lockTicks)} s.`,
  `Horizontal distances, min wheel-center clearance ${minClearance.toFixed(2)} m, chassis elevation change ${(end.y - start.y).toFixed(2)} m.`,
  `Final state 0x${result.hash.toString(16).padStart(16, "0")}`,
].join("\n"));

console.log("Brake input   Distance   Elapsed   Near lock (>=10 km/h)");
for (const percent of [50, 60, 70, 80, 85, 90, 100]) {
  const sample = percent === 100 ? result : run(percent / 100);
  if (percent !== 100) assert.deepEqual(run(percent / 100), sample, "Brake sweep replay diverged");
  assert.deepEqual(sample.brake, brake, "Different starting conditions in brake sweep");
  const distance = (sample.end.x - sample.brake.x).toFixed(2);
  console.log(`${String(percent).padStart(3)}%           ${distance} m   ${seconds(sample.end.tick - brake.tick)} s   ${seconds(sample.lockTicks)} s`);
}
