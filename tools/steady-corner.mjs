#!/usr/bin/env node
// Through the shared PC queue: node tools/steady-corner.mjs new-report.json
// The steering ramp in car_table measures a transient. Here the driver holds
// one angle and tries to maintain 250 km/h. Keep the failed runs in the report.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CAR } from "../worker/public/js/car-data.js";
import { Sim, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { driverWheelIndices } from "../worker/public/js/telemetry.js";
import { straightOval } from "./straight-oval.mjs";
import { lateralG, launch } from "./handling-check.mjs";

const G = 9.81, TARGET = 250;
const clip = x => Math.min(1, Math.max(0, x));
const mean = a => a.reduce((sum, x) => sum + x, 0) / a.length;
const span = a => Math.max(...a) - Math.min(...a);

// Check the trajectory independently of the velocity-derived lateral g.
// Translate the three circle points to the first sample for numerical stability.
export function checkTurn(speed, path, blocks, yaw, targetKmh = TARGET) {
  assert(Number.isFinite(targetKmh) && targetKmh > 0 &&
    [speed, blocks, yaw].every(a => a.length && a.every(Number.isFinite)) &&
    path.length >= 3 && path.every(p => p.length === 2 && p.every(Number.isFinite)), "Invalid turn samples");
  const [x, z] = path[0], [u, v] = path[Math.floor(path.length / 2)], [p, q] = path.at(-1);
  const a = u - x, b = v - z, c = p - x, d = q - z;
  const det = 2 * (a * d - b * c);
  const g = mean(blocks), mps = mean(speed), rate = mean(yaw), spreadG = span(blocks);
  assert([g, mps, rate, spreadG, det].every(Number.isFinite) && mps > 0, "Invalid turn samples");
  const reasons = [];
  if (speed.some(s => Math.abs(s * 3.6 - targetKmh) > 2)) reasons.push("speed");
  if (g <= 0 || spreadG > .08) reasons.push("lateral");
  if (Math.abs(rate - g * G / mps) > .025) reasons.push("yaw");
  let radiusM = null, errorM = null, geometryG = null;
  if (Math.abs(det) > 1e-7) {
    const ab = a*a + b*b, cd = c*c + d*d;
    const dx = (ab*d - cd*b) / det, dz = (a*cd - c*ab) / det;
    radiusM = Math.hypot(dx, dz);
    geometryG = mps * mps / (G * radiusM);
    errorM = Math.max(...path.map(([px, pz]) => Math.abs(Math.hypot(px - x - dx, pz - z - dz) - radiusM)));
  }
  if (!radiusM || !(errorM <= .3) || Math.abs(geometryG - g) > .05) reasons.push("radius");
  return { reasons, g, spreadG, geometryG, radiusM, errorM, meanKmh: mps * 3.6,
    minKmh: Math.min(...speed) * 3.6, maxKmh: Math.max(...speed) * 3.6, yawRadSec: rate };
}

export function measureTurn(sim, track, wet, angle, boost, targetKmh = TARGET) {
  for (const api of ["sim_ffb_torque", "sim_tire_load", "sim_boost", "sim_energy"]) {
    assert(typeof sim.e[api] === "function", "Missing export " + api);
  }
  assert(Number.isFinite(targetKmh) && targetKmh >= 40 && targetKmh <= 300, "Invalid turn speed");
  assert(Number.isFinite(angle) && angle && Math.abs(angle) <= CAR.steeringLockDeg, "Invalid turn angle");
  let { s, step } = launch(sim, track, wet, targetKmh);
  const sign = Math.sign(angle), speed = [], path = [], blocks = [], yaw = [];
  let prior = s.speed, gas = .3, sum = 0, full = 0, delivered = 0;
  let effort = 0, signedRack = 0, minLoadN = Infinity, frontSlip = 0, rearSlip = 0, gasSum = 0;
  const loads = Array.from({ length: 4 }, () => ({ minN: Infinity, sumN: 0, zero: 0, light: 0, run: 0, longest: 0 }));
  // Two seconds to settle. Turn in over 0.5 s. Request boost only from
  // turn-in so every run on a surface has exactly the same approach.
  for (let i = -2 * HZ; i < 5 * HZ; ++i) {
    const [x, , z] = s.linVel;
    gas = clip(gas + (targetKmh / 3.6 - s.speed) * .002 - (s.speed - prior) * 1.2);
    prior = s.speed;
    if (i === 3 * HZ) path.push([s.pos[0], s.pos[2]]);
    s = step(angle / CAR.steeringLockDeg * clip((i + 1) / (.5 * HZ)), gas, 0, boost && i >= 0);
    if (i < 3 * HZ) continue;
    sum += sign * lateralG(x, z, s.linVel[0], s.linVel[2]);
    if ((i + 1) % (HZ / 4) === 0) {
      blocks.push(sum / (HZ / 4));
      sum = 0;
    }
    speed.push(Math.hypot(s.linVel[0], s.linVel[2]));
    path.push([s.pos[0], s.pos[2]]);
    yaw.push(sign * s.angVel[1]);
    if (Math.round(gas * 65535) === 65535) ++full;
    const motor = sim.boost(), rack = sim.ffbTorque();
    assert(Number.isFinite(motor) && Number.isFinite(rack), "Missing boost or rack torque");
    delivered += motor;
    effort += Math.abs(rack);
    signedRack += sign * rack;
    gasSum += gas;
    const order = driverWheelIndices(s);
    for (let j = 0; j < 4; j++) {
      const w = order[j], load = sim.tireLoad(w), data = loads[j];
      assert(Number.isFinite(load) && load >= 0, "Missing wheel load");
      data.minN = Math.min(load, data.minN);
      data.sumN += load;
      if (load === 0) data.zero++;
      if (load <= 250) data.light++;
      data.run = load === 0 ? data.run + 1 : 0;
      data.longest = Math.max(data.longest, data.run);
      minLoadN = Math.min(minLoadN, load);
      const slip = s.wheels[w].slipAngle;
      assert(Number.isFinite(slip), "Missing slip angle");
      if (w < 2) frontSlip += Math.abs(slip);
      else rearSlip += Math.abs(slip);
    }
  }
  const toDegrees = 180 / (Math.PI * speed.length * 2);
  const wheels = Object.fromEntries(["FL", "FR", "RL", "RR"].map((id, i) => {
    const d = loads[i], ms = 1000 / HZ;
    return [id, { minN: d.minN, meanN: d.sumN / speed.length,
      zeroMs: d.zero * ms, longestZeroMs: d.longest * ms, underOrAt250Ms: d.light * ms }];
  }));
  assert(Number.isFinite(sim.energy()), "Missing energy");
  return { wet, angle, boost, targetKmh, signedRackNm: signedRack / speed.length, ...checkTurn(speed, path, blocks, yaw, targetKmh), blocks,
    wheels, minLoadN, meanRackNm: effort / speed.length, meanThrottle: gasSum / speed.length,
    frontSlipDeg: frontSlip * toDegrees, rearSlipDeg: rearSlip * toDegrees,
    fullThrottleShare: full / speed.length, meanBoost: delivered / speed.length,
    endCharge: sim.energy(), hash: sim.stateHash().toString(16) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.argv[2], "Choose a fresh report path");
  const kernel = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
  const sim = await Sim.instantiate(new WebAssembly.Module(kernel)), track = straightOval(), rows = [];
  const angles = [2, 2.1, 2.2, 2.3, 2.35, 2.375, 2.39, 2.4, 2.5, 2.75, 2.8, 2.85, 2.9, 2.95, 3, 3.25, 3.5, 4];
  for (const wet of [false, true]) for (const boost of [false, true]) {
    const accepted = [];
    for (const angle of angles) {
      const pair = [1, -1].map(sign => measureTurn(sim, track, wet, sign * angle, boost));
      rows.push(...pair);
      if (pair.every(r => !r.reasons.length)) accepted.push({ angle, g: mean(pair.map(r => r.g)) });
    }
    const best = accepted.sort((a, b) => b.g - a.g)[0];
    console.log(wet ? "wet" : "dry", boost ? "boost" : "no boost", accepted.length, "pairs passed", best);
  }
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const report = { hz: HZ, targetKmh: TARGET, kernel: hash(kernel), surface: hash(track),
    harness: hash(readFileSync(new URL(import.meta.url))), rows };
  writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
}
