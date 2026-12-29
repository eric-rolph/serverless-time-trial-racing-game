#!/usr/bin/env node
// Offline check of the displayed and spoken brake calls. Compare independent
// samples of the same commands. No service, wheel device or lap submission.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { straightOval } from "./straight-oval.mjs";
import { launch } from "./handling-check.mjs";
import { CAR } from "../worker/public/js/car-data.js";
import { TurnBrakes } from "../worker/public/js/corner-practice.js";
import { RotorTelemetry } from "../worker/public/js/rotor-telemetry.js";
import { Sim, TICK_RATE as HZ } from "../worker/public/js/sim.js";

const bytes = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
const sim = await Sim.instantiate(new WebAssembly.Module(bytes));
const oval = straightOval(3000);
assert.equal(HZ, 400);

function run(wet, kmh, bias, steer, pedal) {
  const { s: initial, step } = launch(sim, oval, wet, kmh, bias);
  const entry = initial.speed * 3.6; // sim.state() recycles the object.
  assert(entry >= kmh && entry < kmh + 1);
  const rotors = new RotorTelemetry(), debrief = new TurnBrakes();
  const frames = [24, 60, 165].map(hz => ({ hz, last: 0, streak: [0, 0], old: false, current: false }));
  let front = 0, rear = 0, sum = 0, n = 0, alerts = 0;
  let nearStop = 0, rejected = 0, maxRolling = 0;
  const run = [0, 0], longest = [0, 0], callTicks = [];
  const intervals = [[], [], [], []];
  for (let tick = 1; tick <= HZ; ++tick) {
    const ms = tick * 1000/HZ;
    const b = pedal/100 * Math.max(0, Math.min(1, ms/100, (700-ms)/100));
    const state = step(steer * Math.min(1, ms/250)/CAR.steeringLockDeg, 0, b);
    const brake = Math.round(b*65535);
    rotors.observe(state, sim, { brake, throttle: 0 }, 1/HZ, +wet, bias);
    debrief.sample(tick, brake, rotors.fullLockMask);
    const [x, y, z, w] = state.quat, v = state.linVel;
    const along = 2*v[0]*(x*z+y*w) + 2*v[1]*(y*z-x*w) + v[2]*(1-2*(x*x+y*y));
    const slip = state.wheels.map(wheel => wheel.slipRatio);
    let expectedMask = 0;
    for (let i = 0; i < 4; ++i) {
      const load = sim.tireLoad(i);
      const contact = load > 250 && !!sim.wheelContact(i);
      if (ms > 350 && ms <= 600) {
        const fx = Math.max(0, -sim.tireFx(i));
        if (i < 2) front += fx;
        else rear += fx;
        if (i < 2) sum += load;
        n += load;
      }
      if (contact && slip[i] <= -.99 && brake && along > 10/3.6) {
        nearStop++;
        const rolling = Math.abs(sim.e.sim_wheel_omega(i)) * .33 / along;
        if (rolling < .84 && sim.e.sim_brake_pressure() > .025) {
          expectedMask |= 1 << i;
          maxRolling = Math.max(maxRolling, rolling);
        } else rejected++;
      }
      // Compact per-wheel intervals [level, inclusive start, exclusive end].
      // Preserve actual wheel dwell rather than the held audio envelope.
      const warn = wet ? -.11 : -.16;
      const level = expectedMask & (1 << i) ? 3 : rotors.easeMask & (1 << i) ? 2 :
        contact && brake && slip[i] <= warn ? 1 : 0;
      if (level) {
        const prev = intervals[i].at(-1);
        if (prev?.[0] === level && prev[2] === tick-1) prev[2] = tick;
        else intervals[i].push([level, tick-1, tick]);
      }
      if (i < 2) {
        run[i] = (expectedMask & (1 << i)) && along > 16 ? run[i]+1 : 0;
        longest[i] = Math.max(longest[i], run[i]);
      }
    }
    assert.equal(rotors.fullLockMask, expectedMask);
    if (rotors.takeFrontLock()) { alerts++; callTicks.push(tick); }
    for (const f of frames) {
      if (Math.floor(tick*f.hz/HZ) === Math.floor((tick-1)*f.hz/HZ)) continue;
      // Pre-change renderer on regular intervals. No radio priority or
      // cooldown. Count eligible manoeuvres rather than played dialogue.
      for (let i = 0; i < 2; i++) {
        const yes = state.speed > 16 && brake/65535 > .25 && slip[i] < -.35;
        f.streak[i] = yes ? f.streak[i] + (tick-f.last)/HZ : 0;
        if (f.streak[i] >= .18) f.old = true;
      }
      if (callTicks.some(t => t > f.last && tick-t <= .1*HZ)) f.current = true;
      f.last = tick;
    }
  }
  assert.equal(alerts > 0, Math.max(...longest) >= 72);
  assert(frames.every(f => f.current === (alerts > 0)));
  assert(front+rear > 0 && n > 0);
  assert.deepEqual(intervals.map(a => a.reduce((s,[level,from,to]) =>
    s + (level === 3 ? to - from : 0), 0)), debrief.wheels);
  return {
    wet, kmh, bias, steer, pedal, entry, hash: sim.stateHash().toString(16),
    frontLoadPct: 100*sum/n, frontForcePct: 100*front/(front+rear),
    nearStop, rejected, maxRolling, locks: debrief.wheels, any: debrief.locked,
    longest, alerts, intervals, legacy: frames.map(f => f.old), reported: frames[0].current,
  };
}

const cases = [];
for (const wet of [false, true]) for (const kmh of [100, 160])
  for (const bias of [-4,0,4]) for (const steer of [-3,0,3]) for (const pedal of [25,45,55,70,100]) {
    const args = [wet, kmh, bias, steer, pedal];
    const result = run(...args);
    assert.deepEqual(run(...args), result);
    cases.push(result);
  }
const totals = {
  module: createHash("sha256").update(bytes).digest("hex"),
  cases: cases.length, any: cases.filter(c => c.any).length,
  maxRolling: Math.max(...cases.map(c => c.maxRolling)),
  alerts: cases.filter(c => c.reported).length,
  baseline: [24,60,165].map((hz,i) => ({
    hz, calls: cases.filter(c => c.legacy[i]).length,
    extra: cases.filter(c => c.legacy[i] && !c.reported).length,
    missed: cases.filter(c => !c.legacy[i] && c.reported).length,
  })),
  frameDependent: cases.filter(c => c.legacy.some(x => x !== c.legacy[0])).length,
};
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({ totals, cases }), { flag: "wx" });
console.log(JSON.stringify(totals));
