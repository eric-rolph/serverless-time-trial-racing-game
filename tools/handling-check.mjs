#!/usr/bin/env node
// node tools/handling-check.mjs [assets/practice/ar01.wasm] [new-report.json]
// On the shared PC run via pc_queue. No game server, wheel or device writes.
// Companion to FORMULA-26.md and formula-rsi.mjs. That ramp measures a peak.
// Here the requested steer stops changing. The late window measures a response
// under held steer, not a limit, a fixed-radius skidpad or a real-car target.
// See physics/src/vehicle.c (brake_rear_hold and brk_rear) for why the axle
// split on the ground need not equal the commanded hydraulic balance.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { straightOval } from "./straight-oval.mjs";
import { CAR } from "../worker/public/js/car-data.js";
import { STOCK, LIMITS } from "../worker/public/js/car-setup.js";
import { Sim, FLAG, STATUS, COMPOUND, TICK_RATE as HZ } from "../worker/public/js/sim.js";

const hash = data => createHash("sha256").update(data).digest("hex");
const clamp = x => Math.max(0, Math.min(1, x));
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const round = n => {
  assert(Number.isFinite(n), "Invalid measurement");
  return +n.toFixed(4);
};

// Signed lateral acceleration along the horizontal trajectory. A speed
// change without a change of direction contributes zero. Handles ±pi wrap.
export function lateralG(ax, az, bx, bz, hz = HZ) {
  const turn = Math.atan2(az * bx - ax * bz, ax * bx + az * bz);
  return turn * hz * (Math.hypot(ax, az) + Math.hypot(bx, bz)) / (2 * 9.81);
}

export function peakMean(values, width) {
  assert(Number.isInteger(width) && width > 0 && values.length >= width);
  let sum = 0, best = -Infinity;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= width) sum -= values[i - width];
    if (i >= width - 1) best = Math.max(best, sum / width);
  }
  return best;
}

// Integrate only opposing tyre Fx, axle by axle. Positive drive force cannot
// cancel another tyre's braking. This includes drivetrain drag and regeneration.
export function brakingShare(front, rear) {
  assert(Number.isFinite(front + rear) && front >= 0 && rear >= 0 && front + rear > 0);
  return 100 * front / (front + rear);
}

export function launch(sim, oval, wet, kmh, bias = 0) {
  sim.loadTrack(oval, wet);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setSetup({ ...STOCK, bias });
  let wait = 0;
  function step(steer, gas, brake, boost = false) {
    let shift = 0;
    if (--wait <= 0 && sim.gear() < 8 && sim.rpm() > CAR.shiftUpRpm) {
      shift = FLAG.SHIFT_UP;
      wait = Math.round(.15 * HZ);
    }
    const status = sim.step(Math.round(steer * 32767), Math.round(clamp(gas) * 65535),
      Math.round(clamp(brake) * 65535), shift | (boost ? FLAG.BOOST : 0));
    assert(!(status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.LIMITS | STATUS.OFF_TRACK)),
      "Invalid sample on handling fixture");
    const s = sim.state();
    assert(Number.isFinite(s.speed), "Invalid speed");
    return s;
  }
  // No pre-launch brake application. Within each surface the three bias
  // positions must produce identical pre-brake kinematics.
  let s = sim.state(), gas = 1;
  while (s.speed * 3.6 < kmh) {
    assert(s.tick < 45 * HZ, "Failed to reach " + kmh + " km/h");
    gas = Math.max(.2, clamp(gas + (Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio) > .1 ? -.02 : .006)));
    s = step(0, gas, 0);
  }
  return { s, step };
}

function corner(sim, oval, wet, kmh, deg) {
  let { s, step } = launch(sim, oval, wet, kmh);
  const direction = Math.sign(deg), entry = [], hold = [], speeds = [], yaw = [], rack = [];
  // Same speed-following pedal law as tools/car_table.mjs cornerAt. Give
  // the controller one second to settle before a 0.25 s steering ramp.
  let before = s.speed, gas = .3;
  for (let i = -HZ; i < 4 * HZ; i++) {
    const [x, , z] = s.linVel;
    gas = clamp(gas + (kmh / 3.6 - s.speed) * .002 - (s.speed - before) * 1.2);
    before = s.speed;
    s = step(deg / CAR.steeringLockDeg * clamp((i + 1) / (.25 * HZ)), gas, 0);
    const g = direction * lateralG(x, z, s.linVel[0], s.linVel[2]);
    if (i >= 0 && i < HZ) entry.push(g);
    if (i >= 2 * HZ) {
      hold.push(g);
      speeds.push(s.speed * 3.6);
      yaw.push(direction * s.angVel[1] * 180 / Math.PI);
      rack.push(direction * sim.ffbTorque());
    }
  }
  return {
    targetKmh: kmh, steerDeg: deg, entryPeak200msG: round(peakMean(entry, HZ / 5)),
    heldMeanG: round(mean(hold)), heldMeanYawDegPerS: round(mean(yaw)), heldMeanRackNm: round(mean(rack)),
    heldSpeedKmh: [Math.min(...speeds), mean(speeds), Math.max(...speeds)].map(round),
    hash: sim.stateHash().toString(16),
  };
}

function brakeTest(sim, oval, wet, pedal, bias, brakeWet = wet, coast = 0) {
  let { s, step } = launch(sim, oval, wet, 100, bias);
  for (let i = 0; i < coast; i++) s = step(0, 0, 0);
  const startHash = sim.stateHash();
  if (brakeWet !== wet) sim.e.sim_set_wetness(Number(brakeWet));
  const onset = [s.tick, ...s.pos, ...s.linVel, ...s.wheels.map(w => w.slipRatio), sim.gear()];
  let front = 0, rear = 0, distance = 0, firstFrontLockMs = null, firstRearLockMs = null;
  while (s.speed * 3.6 > 10) {
    const [x, , z] = s.pos;
    assert(s.tick - onset[0] < 10 * HZ, "Failed to slow down");
    s = step(0, 0, pedal);
    distance += Math.hypot(s.pos[0] - x, s.pos[2] - z);
    const ms = (s.tick - onset[0]) * 1000 / HZ;
    for (let i = 0; i < 4; ++i) {
      const fx = sim.tireFx(i);
      assert(Number.isFinite(fx), "This kernel must expose finite longitudinal tyre forces");
      const impulse = Math.max(0, -fx) / HZ;
      if (i < 2) front += impulse;
      else rear += impulse;
      if (s.wheels[i].slipRatio <= -.99 && s.speed * 3.6 >= 10) {
        if (i < 2) firstFrontLockMs ??= ms;
        else firstRearLockMs ??= ms;
      }
    }
  }
  return { onset, startHash, row: {
    pedal, biasSteps: bias, startKmh: round(Math.hypot(...onset.slice(4, 7)) * 3.6),
    distanceTo10KmhM: round(distance), frontBrakingImpulsePct: round(brakingShare(front, rear)),
    firstFrontLockMs, firstRearLockMs, hash: sim.stateHash().toString(16),
  } };
}

// Soften the pedal as steering builds. Same timed transition on each side,
// all bias detents and both surfaces. This measures yaw response at a
// known speed, not an optimum or a wheel-driver recommendation.
export function trailCommand(t, pedal) {
  const build = clamp((t - .25) / .75);
  return { brake: pedal * (1 - build), steer: build * (2 / CAR.steeringLockDeg) };
}

function trailTest(sim, oval, wet, pedal, bias, direction) {
  let { s, step } = launch(sim, oval, wet, 100, bias);
  const entryKmh = round(s.speed * 3.6);
  let yaw = 0, maxYaw = 0, firstFrontLockMs = null, firstRearLockMs = null;
  for (let i = 0; i < HZ; ++i) {
    const q = trailCommand((i + 1) / HZ, pedal);
    s = step(direction * q.steer, 0, q.brake);
    const rate = direction * s.angVel[1] * 180 / Math.PI;
    assert(Number.isFinite(rate));
    yaw += rate / HZ;
    maxYaw = Math.max(maxYaw, rate);
    const ms = (i + 1) * 1000 / HZ;
    for (let j = 0; j < 4; ++j) if (s.wheels[j].slipRatio <= -.99) {
      if (j < 2) firstFrontLockMs ??= ms;
      else firstRearLockMs ??= ms;
    }
  }
  return { pedal, biasSteps: bias, steerDeg: 2 * direction, entryKmh, exitKmh: round(s.speed * 3.6),
    turnDeg: round(yaw), peakYawDegPerS: round(maxYaw), firstFrontLockMs, firstRearLockMs, hash: sim.stateHash().toString(16) };
}

// A wet launch also changes power delivery. Split the surface only at brake
// onset so the two stops have identical approach, wheel spin and temperatures.
// A second pair waits for the inlet pressure to decay after lifting.
async function pairedStops(module, oval) {
  const sim = await Sim.instantiate(module), pairs = [];
  for (const launchWet of [false, true]) for (const coast of [0, HZ / 5]) {
    for (const pedal of [.25, .3, .4, .45, .5, .55, 1]) {
      const dry = brakeTest(sim, oval, launchWet, pedal, 0, false, coast);
      const wet = brakeTest(sim, oval, launchWet, pedal, 0, true, coast);
      assert.deepEqual(dry.onset, wet.onset);
      assert.equal(dry.startHash, wet.startHash);
      pairs.push({ launchWet, coastMs: coast * 1000 / HZ, pedal,
        startHash: wet.startHash.toString(16), dry: dry.row, wet: wet.row });
    }
  }
  return pairs;
}

async function measure(module, oval, wet) {
  const sim = await Sim.instantiate(module), steering = [], braking = [];
  for (const [kmh, angle] of [[100, 4], [250, 2]]) {
    for (const sign of [1, -1]) steering.push(corner(sim, oval, wet, kmh, sign * angle));
  }
  let entry;
  for (const pedal of [.25, .3, .35, .4, .45, .5, .55, 1]) {
    for (const bias of [-LIMITS.bias, 0, LIMITS.bias]) {
      const { onset, row } = brakeTest(sim, oval, wet, pedal, bias);
      entry ??= onset;
      assert.deepEqual(onset, entry, "Brake tests did not start at the same speed and position");
      braking.push(row);
    }
  }
  const trail = [];
  for (const pedal of [.35, .55]) for (const bias of [-LIMITS.bias, 0, LIMITS.bias]) {
    for (const sign of [1, -1]) trail.push(trailTest(sim, oval, wet, pedal, bias, sign));
  }
  return { steering, braking, trail };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2] ?? new URL("../assets/practice/ar01.wasm", import.meta.url);
  const bytes = readFileSync(path), module = new WebAssembly.Module(bytes), oval = straightOval();
  const report = {
    kernel: hash(bytes), track: hash(oval), harness: hash(readFileSync(new URL(import.meta.url))), hz: HZ,
    notes: [
      "Synthetic wide oval, spawn 50 on the straight, medium tyres, stock wing and gearing, upshifts only. No boost, DRS, assists or steering feedback device.",
      "Positive requested steer is left. G, yaw and simulated rack torque are signed toward the requested turn.",
      "Entry peak over 200 ms in the first second. Held means over seconds 2 to 4. Speeds are min/mean/max. Compare only at matched speeds.",
      "Trail starts at 100 km/h. Hold pedal for 250 ms, then release over 750 ms while increasing steer to 2 degrees. Integrate signed yaw rate over the full second.",
      "Brake to 10 km/h from the first tick at or above 100. Front percentage is integrated retarding tyre force share, not hydraulic bias. Lock is first axle wheel at slip <= -0.99. Null means none.",
    ],
    dry: await measure(module, oval, false), wet: await measure(module, oval, true),
    pairedStops: await pairedStops(module, oval),
  };
  const json = JSON.stringify(report, null, 2) + "\n";
  if (process.argv[3]) writeFileSync(process.argv[3], json, { flag: "wx" });
  else process.stdout.write(json);
}
