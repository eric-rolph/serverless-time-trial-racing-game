#!/usr/bin/env node
// Queue: node tools/brake-envelope.mjs new-report.json
// An exploratory pedal sweep. Keep the reference verifier and its fixed 25% case intact.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CAR, KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { Sim, FLAG, STATUS, COMPOUND, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { driverWheelIndices } from "../worker/public/js/telemetry.js";
import { flatOval } from "./car_table.mjs";
import { runApexProbe } from "./reference/apex-probe.mjs";
import { brakeWindow } from "./reference/windows.mjs";

const ENTRY = 115, EXIT = 65, RAMP = .12, BLOCK = HZ / 50;
const clamp = x => Math.max(0, Math.min(1, x));
const sha = data => createHash("sha256").update(data).digest("hex");
const hash = sim => sim.stateHash().toString(16).padStart(16, "0");
const speed = s => Math.hypot(s.linVel[0], s.linVel[2]) * 3.6;
const names = ["FL", "FR", "RL", "RR"];

// Interpolate both downward crossings and integrate linear speed between them.
export function stopWindow(samples, hz = HZ) {
  assert(Number.isSafeInteger(hz) && hz > 0 && Array.isArray(samples) && samples.length > 1);
  for (const { kmh } of samples) assert(Number.isFinite(kmh) && kmh >= 0, "Invalid speed sample");
  assert(samples[0].kmh >= ENTRY, "Missing approach to entry");
  let distanceM = 0, from, to;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].kmh, b = samples[i].kmh;
    if (from === undefined && a >= ENTRY && b <= ENTRY && b < a) from = i - 1 + (a - ENTRY) / (a - b);
    if (from === undefined) continue;
    if (a > EXIT && b <= EXIT) to = i - 1 + (a - EXIT) / (a - b);
    const u = Math.max(0, from - (i - 1)), v = to === undefined ? 1 : to - (i - 1);
    distanceM += (v - u) * (a + (b - a) * (u + v) / 2) / (hz * 3.6);
    if (to !== undefined) break;
  }
  assert(to > from && from >= 0 && Number.isFinite(distanceM) && distanceM > 0, "Incomplete braking window");
  return { from, to, distanceM, timeS: (to - from) / hz };
}

// Two adjacent 50 Hz observations with load, slow rotation AND longitudinal
// slip. Exact zero needs its own pair, too. Times run from pedal onset.
export function lockTiming(points) {
  let prior = null, lastMs = -1, first = null, zero = null;
  for (const { ms, load, rotation, slip } of points) {
    assert([ms, load, rotation, slip].every(Number.isFinite) &&
      ms >= 0 && ms > lastMs && load >= 0 && rotation >= 0, "Invalid wheel sample");
    lastMs = ms;
    if (load > 250 && rotation <= .1 && slip <= -.9) {
      if (prior && ms - prior.ms === 20) {
        first ??= prior.ms;
        if (prior.rotation === 0 && rotation === 0) zero ??= prior.ms;
      }
      prior = { ms, rotation };
    } else prior = null;
  }
  return { firstMs: first, zeroMs: zero };
}

// Clip the 50 Hz observations to both fractional 400 Hz crossings.
// A gap at either edge or between samples cannot stand in for a clean stop.
export function wheelWindow(rows, from, to) {
  assert(Number.isFinite(from) && from >= 0 && Number.isFinite(to) && to > from, "Invalid crossing bounds");
  const first = Math.max(1, Math.ceil(from / BLOCK)), last = Math.floor(to / BLOCK);
  const points = rows.filter(r => r.ms >= first * 20 && r.ms <= last * 20);
  assert(last - first >= 2 && points.length === last - first + 1 &&
    points.every((r, i) => r.ms === (first + i) * 20 && Number.isFinite(r.kmh) && r.kmh >= EXIT && r.kmh <= ENTRY),
    "Incomplete wheel window");
  const timing = lockTiming(points);
  return { ...timing, minLoadN: Math.min(...points.map(r => r.load)),
    minRolling: Math.min(...points.map(r => r.rotation)), minSlip: Math.min(...points.map(r => r.slip)),
    kmhAtLock: points.find(r => r.ms === timing.firstMs)?.kmh ?? null };
}

async function series(module, road, pedals) {
  const sim = await Sim.instantiate(module);
  for (const fn of ["tire_load", "brake_temp", "brake_pressure", "wheel_omega", "tire_temp"])
    assert.equal(typeof sim.e["sim_" + fn], "function", fn);
  sim.loadTrack(road, false);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(false);
  sim.setSetup(STOCK);
  let s = sim.state(), cooldown = 0;
  function step(gas, brake, prepare) {
    let flags = 0;
    if (prepare && --cooldown <= 0 && sim.gear() < 3 &&
        (sim.rpm() > CAR.shiftUpRpm || (sim.gear() === 2 && speed(s) > 103))) {
      flags = FLAG.SHIFT_UP;
      cooldown = 60;
    }
    assert([gas, brake].every(x => Number.isFinite(x) && x >= 0 && x <= 1), "Invalid command");
    const pedal = Math.round(brake * 65535), tick = s.tick;
    const status = sim.step(0, Math.round(gas * 65535), pedal, flags);
    assert(!(status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.LAP_COMPLETE | STATUS.OFF_TRACK | STATUS.LIMITS)));
    s = sim.state();
    assert(s.tick === tick + 1 && s.tick < 120 * HZ && Number.isFinite(s.speed) &&
      Number.isFinite(speed(s)) && Math.abs(s.linVel[0]) < .1, "Invalid approach");
    return pedal / 65535;
  }

  // Reproduce the third-gear reference approach, then re-approach in the
  // same gear after each conditioning stop. Cross-check the first state below.
  function settle() {
    const target = ENTRY + .08;
    let gas = .4;
    while (speed(s) < target) {
      const slip = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
      gas = Math.max(.2, clamp(gas + (slip > .10 ? -.02 : .006)));
      step(gas, 0, true);
    }
    let last = speed(s), within = 0;
    gas = .3;
    for (let i = 1; i <= 30 * HZ; i++) {
      const now = speed(s);
      gas = clamp(gas + (.002 * (target - now) - 1.2 * (now - last)) / 3.6);
      last = now;
      step(gas, 0, true);
      within = Math.abs(speed(s) - ENTRY) <= .25 ? within + 1 : 0;
      if (i >= 2 * HZ && within >= HZ / 5 && Math.abs(speed(s) - target) <= .004) {
        assert.equal(sim.gear(), 3);
        return;
      }
    }
    assert.fail("Cannot settle in third gear");
  }

  return pedals.map(brake => {
    settle();
    const entry = hash(sim), entryKmh = speed(s), order = driverWheelIndices(s);
    const brakeC = order.map(i => sim.brakeTemp(i)), tyreC = order.map(i => sim.tireTemp(i));
    const rolling = order.map(i => Math.abs(sim.wheelOmega(i)) / entryKmh);
    assert(rolling.every(x => x > .5 && x < 1.5));
    assert([...brakeC, ...tyreC].every(Number.isFinite), "Invalid temperature");
    const entryPressure = sim.brakePressure();
    const samples = [{ kmh: entryKmh, brake01: 0, pressure: entryPressure }];
    const wheels = order.map(() => []);
    for (let tick = 1; tick <= 6 * HZ; tick++) {
      const brake01 = step(0, brake * Math.min(1, tick / (HZ * RAMP)), false);
      assert.equal(sim.gear(), 3);
      const kmh = speed(s);
      samples.push({ kmh, brake01, pressure: sim.brakePressure() });
      if (kmh >= EXIT && tick % BLOCK === 0) {
        order.forEach((i, j) => wheels[j].push({ ms: 20 * (tick / BLOCK), kmh,
          load: sim.tireLoad(i), slip: s.wheels[i].slipRatio,
          rotation: Math.abs(sim.wheelOmega(i)) / (rolling[j] * kmh) }));
      }
      if (kmh <= EXIT) break;
    }
    const { from, to, timeS, distanceM } = stopWindow(samples);
    assert(samples.every(p => Number.isFinite(p.pressure) && p.pressure >= 0 && p.pressure <= 1), "Invalid pressure");
    const pressure = samples.map(p => ({ brake01: p.pressure }));
    return { brake, entry, entryKmh, entryPressure, brakeC, tyreC, timeS, distanceM, decelG: (ENTRY - EXIT) / (3.6 * 9.80665 * timeS),
      command: brakeWindow(samples[0], samples.slice(1), from, to, HZ),
      line: brakeWindow(pressure[0], pressure.slice(1), from, to, HZ),
      corners: Object.fromEntries(wheels.map((rows, i) => [names[i], wheelWindow(rows, from, to)])), end: hash(sim) };
  });
}

export async function brakeSweep() {
  const bytes = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
  assert.equal(sha(bytes), KERNEL);
  const module = new WebAssembly.Module(bytes), road = flatOval(3000, 500, 1600);
  const probe = await runApexProbe([{ id: "stop-01", kind: "brake", approach: "third-115",
    entryKmh: ENTRY, exitKmh: EXIT, brake01: .25, rampS: RAMP }]);
  const control = probe.scenarios[0];
  assert.equal(sha(road), probe.trackSha256);
  const sets = [];
  for (const warmups of [0, 3]) {
    const conditioning = Array(warmups).fill(.45);
    const run = b => series(module, road, [...conditioning, b]);
    const results = [];
    for (const value of [20, 25, 30, 35, 40, 45, 50, 55, 60, 62, 65, 70, 75, 78, 80, 85, 90, 92, 95, 100]) {
      const rows = await run(value / 100);
      assert.deepEqual(await run(value / 100), rows);
      const row = rows.at(-1);
      assert.equal(row.entry, results[0]?.entry ?? row.entry);
      if (!warmups && value === 25) {
        assert.equal(row.entry, control.entry.stateHash);
        assert.equal(row.end, control.proof.finalHash);
        for (const key of Object.keys(row.command)) assert.equal(row.command[key], control.observation[key]);
        assert(Math.abs(row.distanceM - control.metrics.distanceM) < 1e-8);
        assert(Math.abs(row.timeS - control.metrics.timeS) < 1e-8);
      }
      results.push(row);
      if ([25, 45, 62, 78, 92, 100].includes(value)) console.log(warmups, value, row.brakeC[0].toFixed(1),
        row.distanceM.toFixed(2), Object.values(row.corners).map(v => v.firstMs ?? "-").join("/"));
    }
    sets.push({ conditioning, results });
  }
  return { kernel: KERNEL, track: sha(road), hz: HZ, repeats: 2, wheelHz: 50, rampS: RAMP,
    entryKmh: ENTRY, exitKmh: EXIT, gear: 3, setup: probe.setup, sets };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.argv.length === 3, "Supply a new report filename");
  const report = await brakeSweep();
  writeFileSync(process.argv[2], JSON.stringify(report) + "\n", { flag: "wx" });
}
