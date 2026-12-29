#!/usr/bin/env node
// Stock AR-01. Drive continuously from the grid, with no repair or temperature injection.
// The overlap workloads are deliberate abuse. See docs/BRAKE-STINT.md for controls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CAR, KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { ClubDriver } from "../worker/public/js/club-driver.js";
import { EventRecordings } from "../worker/public/js/event-recordings.js";
import { guidePace, speedPlan } from "../worker/public/js/guide-lap.js";
import { RotorTelemetry } from "../worker/public/js/rotor-telemetry.js";
import { COMPOUND, FLAG, Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { driverWheelIndices } from "../worker/public/js/telemetry.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout, packWorldColliders } from "../worker/public/js/world-colliders.js";
import { corpus, verifyTrack } from "./stock-ar01.mjs";
import { straightOval } from "./straight-oval.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const corners = ["FL", "FR", "RL", "RR"];
const axis = x => Math.round(65535 * Math.max(0, Math.min(1, x)));

function circuitDriver(track, sim, wet, drag, hard) {
  const bot = new ClubDriver(track, 2), pace = guidePace(wet);
  bot.plan = speedPlan(track, pace.lateral, pace.braking, wet);
  const world = { sims: [null, null, sim], states: [null, null, null], out: [true, true, false] };
  let pulse = 0;
  return (s, q) => {
    const t = s.tick;
    if (t % (HZ / 40)) { q.flags = 0; return; }
    world.states[2] = s;
    bot.decide(world);
    q.steer = bot.steer;
    q.flags = bot.flags & (FLAG.SHIFT_UP | FLAG.SHIFT_DOWN);
    q.throttle = bot.throttle;
    // The stock bot caps pedal at .493. Give its ordinary braking zones
    // a second pass with the same controller allowed to request up to .801.
    q.brake = hard ? Math.min(65535, Math.round(1.625 * bot.brake)) : bot.brake;
    if (!drag) return;

    // Hold some brake against power on straights. Pick applications by time,
    // road and speed alone. Never read heat, fade or cue choice in the driver.
    const v = s.speed, k = Math.round(s.lapProgress * track.S);
    const target = bot.plan[(k + 3) % track.S];
    if (t - pulse > 35 * HZ && Math.abs(q.steer) < 1250 && v > 30 && target >= v + 6) pulse = t;
    const elapsed = pulse ? t - pulse : Infinity;
    const p = t > 6.25 * HZ ? drag * Math.max(0, Math.min(1, (v - 23) / 10, (target - v + 4) / 6)) : 0;
    const spin = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    const slip = Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio);
    q.throttle = elapsed < HZ ? 0 : axis(Math.min(q.throttle / 65535 + 1.45 * p, spin > .13 ? .5 : 1));
    q.brake = elapsed < .3 * HZ ? 0 : elapsed < .8 * HZ ? axis(.8)
      : slip < -.16 ? axis(.12) : Math.max(q.brake, axis(p));
  };
}

// Same automatic requests as TestDriver on the neutral straight. No pit service.
// The last half-second lift separates the final hard application from the drag.
function straightDriver(sim, drag) {
  let nextShift = 0;
  return (s, q) => {
    const t = s.tick / HZ;
    q.steer = q.flags = 0;
    if (s.tick >= nextShift) {
      if (sim.rpm() > CAR.shiftUpRpm && sim.gear() < 8) q.flags = FLAG.SHIFT_UP;
      else if (sim.rpm() < CAR.shiftDownRpm && sim.gear() > 1) q.flags = FLAG.SHIFT_DOWN;
      if (q.flags) nextShift = s.tick + (q.flags === FLAG.SHIFT_UP ? 60 : 70);
    }
    q.throttle = t < 120 ? 65535 : 0;
    q.brake = axis(t < 6 ? 0 : t < 120 ? drag : t < 120.5 ? 0 : .85);
  };
}

// Tap actual motion requests before cache, cooldown and voice admission.
// No mocked decoded clips or audio output. Max heat is invariant to wheel order.
function motionProbe(rotors, hz) {
  const events = new EventRecordings({ channels: {}, audible: true, mix: { master: 1 },
    scene: "drive", trackside: { unlocked: true }, _lastCam: "cockpit", brakeHeat: rotors.heat });
  const requests = [];
  events.hit = name => {
    if (name === "brakegrit" || name === "bitesqueal") requests.push({
      tick: rotors.tick, name, pressure: rotors.pressure, maxC: Math.max(...rotors.celsius),
    });
  };
  return { hz, requests, sample(s, gear, throttle) {
    const frame = Math.floor(s.tick * hz / HZ);
    if (frame > Math.floor((s.tick - 1) * hz / HZ))
      events.motion(frame / hz, s.speed, gear, throttle / 65535, rotors.pressure, false, false);
  } };
}

export async function stint(module, { layout = "gp", wet = false, drag = 0, wear = 1, hard = false } = {}) {
  const flat = layout === "straight", sim = await Sim.instantiate(module);
  assert.equal(HZ, 400);
  assert.equal(sim.e.sim_state_size(), 200);
  assert(!hard || (!flat && !drag));
  for (const name of ["wheel_omega", "wheel_contact", "tire_wear", "tire_flat", "tire_load",
    "tire_fx", "tire_grip", "tire_temp", "tire_core", "brake_temp", "brake_pressure"])
    assert.equal(typeof sim.e["sim_" + name], "function", name);
  const bytes = flat ? straightOval() : readFileSync(new URL("../assets/tracks/" + layout + "/track.bin", import.meta.url));
  if (!flat) verifyTrack(bytes, corpus.layouts[layout]);
  const track = flat ? null : parseTrack(Uint8Array.from(bytes).buffer);
  sim.loadTrack(bytes, wet);
  sim.setSetup(STOCK);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(wear);
  if (track) {
    const cs = buildWorldLayout(track).worldColliders;
    assert.equal(sha(packWorldColliders(cs)), corpus.layouts[layout].colliderSha256);
    assert.equal(sim.registerColliders(cs), cs.length);
  }

  const drive = flat ? straightDriver(sim, drag) : circuitDriver(track, sim, wet, drag, hard);
  const rotors = new RotorTelemetry(), probes = [24, 50, 120].map(hz => motionProbe(rotors, hz));
  const trace = createHash("sha256"), packet = new Float64Array(8 + 4 * 10), q = {};
  let s = sim.state(), peakKmh = 0, overlapTicks = 0;
  const order = driverWheelIndices(s), laps = [], windows = [], beforeLift = [];
  const wheels = corners.map(corner => ({ corner, peakC: 0, fadeTicks: 0, lockTicks: 0,
    minGrip: 1, peakTread: 0, peakCore: 0, wear: 0, flat: 0 }));
  const maxTicks = (flat ? 126 : 360) * HZ;
  for (let tick = 1; tick <= maxTicks; tick++) {
    drive(s, q);
    const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    s = sim.state();
    assert(s.tick === tick && !(status & (STATUS.OFF_TRACK | STATUS.LIMITS | STATUS.LAP_INVALID | STATUS.ERROR))
      && !sim.partFlags() && sim.damage(0) === 0, layout + " invalid tick " + tick);
    rotors.observe(s, sim, q, 1 / HZ, +wet, STOCK.bias);
    assert(rotors.measured && rotors.tick === tick && rotors.pressure === sim.brakePressure());
    const gear = sim.gear();
    packet.set([tick, q.steer, q.throttle, q.brake, q.flags, gear, s.speed, rotors.pressure]);
    peakKmh = Math.max(peakKmh, s.speed * 3.6);
    if (q.throttle > axis(.9) && q.brake > axis(.15)) overlapTicks++;
    for (let j = 0; j < 4; j++) {
      const i = order[j], w = wheels[j], c = rotors.celsius[i], grip = sim.tireGrip(i);
      const tread = sim.tireTemp(i), core = sim.tireCore(i), load = sim.tireLoad(i), fx = sim.tireFx(i);
      assert(c === sim.brakeTemp(i) && grip > 0 && load != null && load >= 0 && fx != null && core > 0 && tread > 0);
      w.peakC = Math.max(w.peakC, c);
      if (c > 650) w.fadeTicks++;
      if (rotors.fullLockMask & (1 << i)) w.lockTicks++;
      w.minGrip = Math.min(w.minGrip, grip);
      w.peakCore = Math.max(w.peakCore, core);
      w.peakTread = Math.max(w.peakTread, tread);
      w.wear = sim.tireWear(i);
      w.flat = sim.tireFlat(i);
      if (flat && tick === 120 * HZ) beforeLift.push({ corner: w.corner, rotor: c, grip, tread, core,
        wear: w.wear, flat: w.flat, load, fx, omega: rotors.omega[i], slip: s.wheels[i].slipRatio });
      packet.set([c, tread, core, grip, load, fx, rotors.omega[i], w.wear, w.flat, s.wheels[i].slipRatio], 8 + j * 10);
    }
    assert(packet.every(Number.isFinite), "Bad sample at " + tick);
    trace.update(packet).update(new Uint8Array(sim.e.memory.buffer, sim.e.sim_state_ptr(), 200));
    for (const p of probes) p.sample(s, gear, q.throttle);
    if (flat) {
      assert(s.pos[2] < 4250 && Math.abs(s.pos[0]) < 4 && !(status & STATUS.LAP_COMPLETE));
      // Two equal windows at the same pedal. Measure actual front reaction,
      // not inferred pad torque. Check for a lock, slip or a shift separately.
      const second = Math.floor((tick - 1) / HZ);
      if (second === 30 || second === 100) {
        if ((tick - 1) % HZ === 0) windows.push({ second, gear, kmh: 0, line: 0, discC: 0,
          frontFxN: 0, grip: 0, minLoad: Infinity, maxSlip: 0 });
        const w = windows.at(-1);
        assert.equal(gear, w.gear);
        w.kmh += s.speed * 3.6 / HZ;
        w.line += rotors.pressure / HZ;
        for (let i = 0; i < 2; i++) {
          w.discC += sim.brakeTemp(i) / (2 * HZ);
          w.frontFxN += sim.tireFx(i) / HZ;
          w.grip += sim.tireGrip(i) / (2 * HZ);
          w.minLoad = Math.min(w.minLoad, sim.tireLoad(i));
          w.maxSlip = Math.max(w.maxSlip, Math.abs(s.wheels[i].slipRatio));
        }
      }
    } else if (status & STATUS.LAP_COMPLETE) {
      laps.push(tick);
      if (laps.length === 2) break;
    }
  }
  if (!flat) assert.equal(laps.length, 2, "Incomplete stint");
  return { layout, wet, drag, wear, hard, trackSha256: sha(bytes), ticks: s.tick, laps, peakKmh, overlapTicks,
    wheels, beforeLift, windows, events: probes.map(({ hz, requests }) => ({ hz, requests })),
    endHash: sim.stateHash().toString(16), trace: trace.digest("hex") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2];
  assert(out && !existsSync(out), "Give a new report filename");
  const bytes = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
  assert.equal(sha(bytes), KERNEL);
  assert.equal(KERNEL, corpus.kernelSha256);
  const module = new WebAssembly.Module(bytes), runs = [];
  for (const job of [{}, { wet: true }, { hard: true }, { wet: true, hard: true },
    { drag: .28 }, { drag: .40 }, { drag: .42 }, { layout: "club", drag: .42 },
    { layout: "straight", drag: .40 }, { layout: "straight", drag: .40, wear: 0 }, { layout: "straight", drag: .50 }]) {
    const r = await stint(module, job);
    assert.deepEqual(await stint(module, job), r);
    console.log(r.layout, r.wet ? "wet" : "dry", r.drag, r.wear, r.ticks, Math.max(...r.wheels.map(w => w.peakC)),
      r.events.map(p => p.requests.map(e => e.name === "bitesqueal" ? "H" : "-").join("")));
    runs.push(r);
  }
  writeFileSync(out, JSON.stringify({ kernel: KERNEL, harness: sha(readFileSync(new URL(import.meta.url))),
    hz: HZ, repeats: 2, stock: STOCK, compound: "medium", runs }, null, 2) + "\n", { flag: "wx" });
}
