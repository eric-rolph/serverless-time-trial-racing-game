#!/usr/bin/env node
// Run from repository root. Read local assets only. No wheel or network I/O.
// See docs/COMBINED-INPUTS.md for the protocol and limits of this comparison.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { flatOval } from "./car_table.mjs";
import { straightOval } from "./straight-oval.mjs";
import { launch, lateralG } from "./handling-check.mjs";
import { CAR } from "../worker/public/js/car-data.js";
import { Sim, TICK_RATE as HZ } from "../worker/public/js/sim.js";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const original = process.argv.includes("--bend");
const oval = original ? flatOval(3000, 500, 1600) : straightOval(3000);
const kernel = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
const sim = await Sim.instantiate(new WebAssembly.Module(kernel));
const names = ["FL", "FR", "RL", "RR"], index = [1, 0, 3, 2];
const mean = (samples, prop) => samples.reduce((t, s) => t + s[prop], 0) / samples.length;
const wheelMeans = (samples, fields) => Object.fromEntries(names.map((key, n) => {
  const wheel = samples.map(p => p.wheels[n]);
  return [key, Object.fromEntries(fields.map(k => [k, mean(wheel, k)]))];
}));
const range = (samples, prop) => {
  const a = samples.map(p => p[prop]);
  return [Math.min(...a), Math.max(...a)];
};
function block(samples) {
  return {
    kmh: range(samples, "kmh"), signedYawDegS: mean(samples, "yaw"), signedLeftG: mean(samples, "g"),
    signedRackNm: mean(samples, "rack"), signedFrontSteerDeg: mean(samples, "steer"),
    wheels: wheelMeans(samples, ["fz", "fx", "fy", "slip", "angle", "usage", "temp", "contact"]),
  };
}
function run(wet, kmh, deg, pedal, dir) {
  let { s, step } = launch(sim, oval, wet, kmh);
  const lateralM = s.pos[0], headingDeg = 2 * Math.asin(s.quat[1]) * 180 / Math.PI;
  const entry = sim.stateHash().toString(16), startKmh = s.speed * 3.6;
  const trace = [], digest = createHash("sha256");
  assert.equal(HZ, 400);
  for (let tick = 1; tick <= HZ; tick++) {
    const ms = tick * 1000 / HZ;
    const [x, , z] = s.linVel;
    const brake = pedal / 100 * Math.max(0, Math.min(1, ms / 100, (700 - ms) / 100));
    const request = dir * deg * Math.min(1, ms / 250) / CAR.steeringLockDeg;
    s = step(request, 0, brake);
    const wheels = index.map(i => {
      const w = s.wheels[i];
      const v = {
        fz: sim.tireLoad(i), fx: sim.tireFx(i), fy: sim.tireFy(i),
        slip: w.slipRatio, angle: w.slipAngle, usage: sim.tireUtilization(i),
        temp: sim.tireTemp(i), contact: sim.wheelContact(i),
      };
      assert(Object.values(v).every(Number.isFinite));
      assert(v.fz >= 0 && v.usage >= -1e-5 && v.usage <= 1.00001);
      return v;
    });
    const p = {
      ms, kmh: s.speed * 3.6, yaw: dir * s.angVel[1] * 180 / Math.PI,
      g: dir * lateralG(x, z, s.linVel[0], s.linVel[2]),
      rack: dir * sim.ffbTorque(), steer: dir * (s.wheels[0].steer + s.wheels[1].steer) * 90 / Math.PI,
    };
    assert(Object.values(p).every(Number.isFinite));
    digest.update(JSON.stringify([p, wheels]));
    trace.push({ ...p, wheels });
  }
  const lock = Object.fromEntries(names.map((name, n) => {
    const locked = trace.map(p => p.wheels[n].slip <= -.99 && p.wheels[n].fz > 250);
    const count = locked.filter(Boolean).length;
    // Measure from the start of pedal release. Exclude a short free interval
    // before the last lock, and require at least 50 ms left to confirm recovery.
    const last = locked.lastIndexOf(true);
    const end = last < 0 ? null : trace[last].ms;
    const recover = end === null || end > 950 ? null : Math.max(0, end + 1000 / HZ - 600);
    return [name, { ms: count * 1000 / HZ, lastMs: end, recoveredMs: recover }];
  }));
  const hold = block(trace.filter(p => p.ms > 350 && p.ms <= 600));
  const free = block(trace.filter(p => p.ms > 850));
  if (pedal === 0 && Object.values(lock).every(l => !l.ms)) {
    assert(hold.signedYawDegS > 0 && hold.signedLeftG > 0);
  }
  return {
    entry, startKmh, lateralM, headingDeg, hold, free, lock, endHash: sim.stateHash().toString(16), readings: digest.digest("hex"),
  };
}

const trials = [], flagged = [];
const maxima = { yawDegS: 0, lateralG: 0, lockMs: 0, mirroredForceN: 0 };
const entries = new Set();
for (const wet of [false, true]) for (const kmh of [100, 160]) {
  const initial = new Set();
  for (const deg of [1.5, 3, 5]) for (const pedal of [0, 10, 25, 50, 55, 75]) {
    const id = [wet ? "wet" : "dry", kmh, deg, pedal].join("-");
    const sides = [1, -1].map(dir => {
      const first = run(wet, kmh, deg, pedal, dir);
      assert.deepEqual(run(wet, kmh, deg, pedal, dir), first, "Mismatch during " + id + " direction " + dir);
      initial.add(first.entry);
      entries.add(first.entry);
      return first;
    });
    const [left, right] = sides, reasons = [];
    for (const section of ["hold", "free"]) {
      const a = left[section], b = right[section];
      const yaw = Math.abs(a.signedYawDegS - b.signedYawDegS), lat = Math.abs(a.signedLeftG - b.signedLeftG);
      maxima.yawDegS = Math.max(maxima.yawDegS, yaw);
      maxima.lateralG = Math.max(maxima.lateralG, lat);
      // Load and longitudinal force keep their signs. A mirrored turn
      // reverses lateral force and swaps each left/right pair.
      for (let i = 0; i < 4; i++) {
        const l = a.wheels[names[i]], r = b.wheels[names[i ^ 1]];
        maxima.mirroredForceN = Math.max(maxima.mirroredForceN,
          Math.abs(l.fz - r.fz), Math.abs(l.fx - r.fx), Math.abs(l.fy + r.fy));
      }
      if (yaw > .25) reasons.push(section + " yaw");
      if (lat > .025) reasons.push(section + " g");
      if (section === "free" && [a, b].some(v => v.signedYawDegS <= 0 || v.signedLeftG <= 0)) reasons.push("sign after release");
    }
    for (let i = 0; i < 4; i++) {
      const diff = Math.abs(left.lock[names[i]].ms - right.lock[names[i ^ 1]].ms);
      maxima.lockMs = Math.max(maxima.lockMs, diff);
      if (diff >= 50) reasons.push("lock " + names[i]);
    }
    if (reasons.length) flagged.push({ id, reasons });
    trials.push({ id, wet, kmh, deg, pedal, left, right });
  }
  assert.equal(initial.size, 1, "Entry varied within a surface and speed");
}
const result = {
  kernel: sha(kernel), track: sha(oval), pairs: trials.length, repeats: 2,
  launch: original ? "bend" : "centred", entryStates: entries.size, maxima, flagged,
};
console.log(JSON.stringify(result));
if (process.argv[2] && process.argv[2] !== "--bend") writeFileSync(process.argv[2], JSON.stringify({ ...result, trials }, null, 2) + "\n", { flag: "wx" });
if (!original) {
  for (const row of trials) {
    assert(Math.abs(row.left.lateralM) < .01 && Math.abs(row.left.headingDeg) < .01, row.id + " off centre at entry");
  }
  assert.equal(entries.size, 4);
  assert.deepEqual(flagged, [], "Inspect asymmetric or reversed responses");
}
