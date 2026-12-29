#!/usr/bin/env node
// Queue: node tools/full-gears.mjs new-report.json [candidate.wasm] [--cross]
// Two independent standing starts. Only the brake drive lifts at 220 km/h.
// All times are simulated, at first sampled crossing (one tick resolution).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CAR, KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { Sim, FLAG, STATUS, COMPOUND, TICK_RATE as HZ, DT_MS } from "../worker/public/js/sim.js";
import { driverWheelIndices } from "../worker/public/js/telemetry.js";
import { straightOval } from "./straight-oval.mjs";

const length = 9000, road = straightOval(length), upRpm = 7250, liftKmh = 220, coastTicks = HZ / 10;
const corners = ["FL", "FR", "RL", "RR"];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const hash = sim => sim.stateHash().toString(16).padStart(16, "0");
const speed = s => Math.hypot(s.linVel[0], s.linVel[2]) * 3.6;
const round = n => +n.toFixed(4);
const range = (row, key, n) => {
  const pair = row[key] ??= [n, n];
  pair[0] = Math.min(pair[0], n);
  pair[1] = Math.max(pair[1], n);
};

// Compare equal windows in eighth. The optional crossover changes only the
// weather after 20 s. The trace digest must agree through the change point.
export async function drive(module, wet, stop, cross = false) {
  assert(!(cross && stop));
  const sim = await Sim.instantiate(module);
  assert.equal(sim.e.sim_state_size(), 200);
  assert(sim.e.memory.buffer.byteLength <= 64 * 1024 * 1024);
  sim.loadTrack(road, wet);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(false);
  sim.setSetup(STOCK);
  let s = sim.state(), gear = sim.gear(), rpm = sim.rpm(), kmh = speed(s), m = 0;
  const order = driverWheelIndices(s), startX = s.pos[0];
  const trace = createHash("sha256"), packet = new Float64Array(8 + 4 * 8);
  const reasons = new Set(), shifts = [], gears = {}, splits = {}, contact = order.map(() => ({ lostTicks: 0 }));
  const row = { wet, stop, cross, initial: { hash: hash(sim), kmh, rpm, gear }, shifts, gears, splits, contact,
    peakKmh: 0, maxDriftM: 0, maxYawRadS: 0, statusBits: 0, offTrack: false };
  assert(gear === 1 && kmh === 0 && Number.isFinite(rpm));
  let tick = 0, pending, lift, brake, window, plateau = false, anchor = 0, anchorKmh = 0;
  const point = () => ({ tick, ms: tick * DT_MS, m, kmh, gear, rpm });
  const state = () => ({ ...point(), hash: hash(sim), pressure: sim.brakePressure(),
    tyreC: order.map(i => sim.tireTemp(i)), brakeC: order.map(i => sim.brakeTemp(i)) });
  const fail = reason => { reasons.add(reason); row.firstIssue ??= point(); };
  while (tick < HZ * 100) {
    if (s.pos[2] >= length / 2 - 150) { fail("insufficient straight"); break; }
    if (stop && !lift && !pending && kmh >= liftKmh) lift = row.lift = state();
    if (lift && !brake && tick - lift.tick === coastTicks) {
      brake = row.brake = { entry: state(), wheels: order.map(() => ({})), splits: {}, samples: [] };
    }
    const elapsed = brake ? tick - brake.entry.tick + 1 : 0;
    let flags = 0;
    if (!pending && !lift && gear < 8 && (rpm >= upRpm || plateau)) flags = FLAG.SHIFT_UP;
    // Don't chase a locked rear wheel down the box. Gate downshifts by
    // measured crank AND road speed at the stock ratio.
    const rollingRpm = kmh / 3.6 / CAR.wheelRadius * CAR.gears[gear - 1] * 30 / Math.PI;
    if (!pending && brake && gear > 1 && rpm <= CAR.shiftDownRpm && rollingRpm <= CAR.shiftDownRpm)
      flags = FLAG.SHIFT_DOWN;
    if (flags) {
      pending = { request: point(), target: gear + (flags === FLAG.SHIFT_UP ? 1 : -1),
        trigger: brake ? "down" : plateau ? "plateau" : "rpm", minRpm: rpm, minKmh: kmh };
      shifts.push(pending);
    }
    const gas = lift ? 0 : 65535, pedal = brake ? 65535 : 0, before = kmh;
    const status = sim.step(0, gas, pedal, flags);
    tick++;
    s = sim.state();
    rpm = sim.rpm();
    kmh = speed(s);
    m += (kmh + before) / (7.2 * HZ);
    const next = sim.gear(), pressure = sim.brakePressure(), yaw = Math.abs(s.angVel[1]);
    packet.set([gas, pedal, flags, status, rpm, next, pressure, kmh]);
    let rearN = 0, rearSlip = -Infinity, offRoad = false;
    for (const [j, i] of order.entries()) {
      const load = sim.tireLoad(i), slip = s.wheels[i].slipRatio, fx = sim.tireFx(i);
      const ground = sim.wheelContact(i), omega = sim.wheelOmega(i), surface = sim.tireSurface(i);
      packet.set([load, slip, fx, ground, omega, surface, sim.tireTemp(i), sim.brakeTemp(i)], 8 + j * 8);
      if (ground) contact[j].firstTick ??= tick;
      else if (contact[j].firstTick) { contact[j].lostTicks++; fail("contact loss " + corners[j]); }
      if (load < 0 || (load === 0 && kmh >= 18)) fail("unloaded " + corners[j]);
      if (ground && surface !== 0) offRoad = true;
      if (j >= 2) { rearN += fx; rearSlip = Math.max(rearSlip, slip); }
      if (brake) {
        const w = brake.wheels[j];
        range(w, "loadN", load); range(w, "slip", slip); range(w, "fxN", fx);
        range(w, "brakeC", sim.brakeTemp(i)); range(w, "tyreC", sim.tireTemp(i));
        if (ground && load > 250 && kmh >= 18 && slip <= -.9 && Math.abs(omega) * CAR.wheelRadius <= kmh / 36) {
          w.firstLockMs ??= elapsed * DT_MS;
          w.lockTicks = (w.lockTicks ?? 0) + 1;
        }
      }
    }
    // Stream exact commands, telemetry (RPM is absent from the state hash)
    // and the full SimStateV1 bytes. Retain only a bounded summary.
    trace.update(packet).update(new Uint8Array(sim.e.memory.buffer, sim.e.sim_state_ptr(), 200));
    row.statusBits |= status;
    if (!packet.every(Number.isFinite) || ![...s.pos, ...s.linVel, ...s.angVel, ...s.quat].every(Number.isFinite) ||
        s.tick !== tick || !Number.isInteger(next) || next < 1 || next > 8) { fail("invalid sample"); break; }
    if (offRoad || status & (STATUS.OFF_TRACK | STATUS.LIMITS)) { row.offTrack = true; fail("off track"); break; }
    if (status & (STATUS.ERROR | STATUS.LAP_COMPLETE | STATUS.LAP_INVALID)) { fail("kernel status"); break; }
    row.maxDriftM = Math.max(row.maxDriftM, Math.abs(s.pos[0] - startX));
    row.maxYawRadS = Math.max(row.maxYawRadS, yaw);
    if (row.maxDriftM > 2 || yaw > .2 || s.linVel[2] < -.5) fail("unstable");
    if (pending) {
      pending.minRpm = Math.min(pending.minRpm, rpm);
      pending.minKmh = Math.min(pending.minKmh, kmh);
      const delay = tick - pending.request.tick;
      if (delay > HZ / 2) { fail("shift timeout"); break; }
      if (next !== gear) {
        if (next !== pending.target) { fail("wrong gear"); break; }
        gear = next;
        pending.engaged = point();
        pending.delayMs = delay * DT_MS;
        pending.dropRpm = pending.request.rpm - pending.minRpm;
        pending = null;
        plateau = false; anchor = tick; anchorKmh = kmh;
      }
    } else if (next !== gear) { fail("unexpected shift"); break; }
    const g = (kmh - before) * HZ / (3.6 * 9.80665);
    if (!lift) {
      const entry = gears[gear] ??= { start: point(), ticks: 0, spinTicks: 0 };
      entry.ticks++;
      if (kmh >= 18 && rearSlip >= .15) entry.spinTicks++;
      range(entry, "rpm", rpm); range(entry, "rearSlip", rearSlip);
      range(entry, "rearFxN", rearN); range(entry, "accelG", g);
      if (kmh > row.peakKmh) { row.peakKmh = kmh; row.peak = point(); }
      for (const v of [30, 50, 100, 150, 200, 250, 275, 290, 300])
        if (kmh >= v) splits[v] ??= { ...point(), rearSlip, rearN };
      if (gear === 8 && !stop) {
        const t = tick - entry.start.tick;
        if (!t) continue;
        window ??= { kmh: 0, rpm: 0, frontFxN: 0, rearFxN: 0, rearSlip: 0, absFyN: 0, rearC: 0 };
        window.kmh += kmh;
        window.rpm += rpm;
        window.frontFxN += sim.tireFx(0) + sim.tireFx(1);
        window.rearFxN += rearN;
        window.rearSlip += rearSlip;
        window.rearC += (sim.tireTemp(2) + sim.tireTemp(3)) / 2;
        for (const i of order) window.absFyN += Math.abs(sim.tireFy(i));
        if (!Number.isFinite(window.absFyN)) { fail("invalid lateral force"); break; }
        if (t % (5 * HZ) === 0) {
          for (const key of Object.keys(window)) window[key] /= 5 * HZ;
          (row.eighthMeans ??= []).push({ toS: t / HZ, ...window });
          window = null;
        }
        if (t === 20 * HZ) {
          row.checkpoint = { ...state(), trace: trace.copy().digest("hex") };
          if (cross) sim.e.sim_set_wetness(Number(!wet));
        }
        if (t === 50 * HZ) break;
      } else if (tick - anchor >= 2 * HZ && !pending) {
        plateau = Math.abs(kmh - anchorKmh) < .1;
        anchor = tick; anchorKmh = kmh;
        if (plateau && (gear === 8 || rpm < 5500)) { fail("plateau before target"); break; }
      }
    } else if (brake) {
      const ms = elapsed * DT_MS;
      range(brake, "decelG", -g); range(brake, "pressure", pressure);
      if (rpm <= 901) brake.idleMs ??= ms;
      if (pressure >= .95) brake.pressure95Ms ??= ms;
      if ([2.5, 50, 100, 250, 500].includes(ms))
        brake.samples.push({ ms, kmh, rpm, pressure, slip: order.map(i => s.wheels[i].slipRatio),
          loadN: order.map(i => sim.tireLoad(i)), omega: order.map(i => sim.wheelOmega(i)) });
      for (const v of [200, 150, 100, 50, 18, .5])
        if (before > v && kmh <= v) brake.splits[v] ??= { ms, m: m - brake.entry.m, kmh, rpm, gear };
      if (brake.splits[.5] && kmh > .5) fail("roll after stop");
      if (brake.splits[.5] && ms >= brake.splits[.5].ms + 500) break;
      if (elapsed >= HZ * 20) { fail("braking timeout"); break; }
    }
  }
  if (tick === HZ * 100) fail("time limit");
  if (contact.some(c => !c.firstTick)) fail("missing contact");
  if (stop && !brake?.splits[.5]) fail("incomplete brake");
  if (!stop) {
    row.unreached = CAR.gears.map((_, i) => i + 1).filter(n => !gears[n]);
    if (row.unreached.length) fail("incomplete gears");
  }
  return { ...row, end: state(), trace: trace.digest("hex"), reasons: [...reasons] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), cross = args.at(-1) === "--cross";
  if (cross) args.pop();
  const [out, candidate, ...extra] = args;
  assert(out && !extra.length && !existsSync(out), "Give a new output filename and optional candidate WASM");
  const report = { hz: HZ, layoutSha256: sha(road), length, setup: STOCK, compound: "medium", wear: false,
    harness: sha(readFileSync(new URL(import.meta.url))), crossAtEighthS: cross ? 20 : null,
    corners, throttle: 1, brake: 1, steer: 0, boost: false, drs: false, upRpm, downRpm: CAR.shiftDownRpm,
    redlineRpm: CAR.redlineRpm, liftKmh, coastTicks, repeats: 2, builds: [] };
  for (const file of [new URL("../assets/practice/ar01.wasm", import.meta.url), ...(candidate ? [candidate] : [])]) {
    const stat = statSync(file);
    assert(stat.isFile() && stat.size < 8 * 1024 * 1024, "Expected a small AR-01 kernel");
    const bytes = readFileSync(file), kernel = sha(bytes), module = new WebAssembly.Module(bytes);
    const role = report.builds.length ? "candidate" : "shipped";
    if (role === "shipped") assert.equal(kernel, KERNEL);
    const exports = new Set(WebAssembly.Module.exports(module).map(e => e.name));
    for (const key of ["rpm", "gear", "set_compound", "set_wear", "wheel_contact", "wheel_omega", "brake_pressure",
      "brake_temp", "tire_temp", "tire_load", "tire_fx", "tire_fy", "tire_surface"]) assert(exports.has("sim_" + key), key);
    const runs = [];
    for (const wet of [false, true]) for (const mode of cross ? ["sweep", "brake", "cross"] : ["sweep", "brake"]) {
      const run = () => drive(module, wet, mode === "brake", mode === "cross");
      const first = await run(), second = await run();
      const identical = JSON.stringify(first) === JSON.stringify(second);
      if (first.cross && (!first.checkpoint || first.checkpoint.trace !== runs.find(r => r.wet === wet)?.checkpoint?.trace))
        first.reasons.push("unmatched crossover");
      if (!identical || first.reasons.length) process.exitCode = 1;
      runs.push({ ...first, identical, repeatHash: second.end.hash, ...(!identical && { second }) });
      console.log(role, wet ? "wet" : "dry", mode, round(first.peakKmh),
        first.end.hash, identical ? "matched" : "diverged", first.reasons);
    }
    report.builds.push({ role, kernel, runs });
  }
  writeFileSync(out, JSON.stringify(report, (_, v) => typeof v === "number" ? round(v) : v) + "\n", { flag: "wx" });
}
