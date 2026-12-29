// Offline straight-line control. Use the shipping kernel and driver helpers,
// with a scripted pedal request and no positioning or driveline overrides.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { Input } from "../worker/public/js/input.js";
import { PedalGuard, cornerUse } from "../worker/public/js/pedal-guard.js";
import { Sim, STATUS, TICK_RATE as HZ, COMPOUND } from "../worker/public/js/sim.js";
import { TelemetryHUD } from "../worker/public/js/telemetry.js";
import { straightOval } from "./straight-oval.mjs";

const slots = [1, 0, 3, 2]; // FL FR RL RR, independent of the HUD ordering code.
const road = straightOval();
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const car = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
assert.equal(sha(car), KERNEL);
const module = new WebAssembly.Module(car);
const speed = s => Math.hypot(s.linVel[0], s.linVel[2]) * 3.6;
const corners = () => slots.map(() => ({
  firstLockS: null, lockedTicks: 0, firstStoppedS: null, stoppedTicks: 0,
  wear: 0, flat: 0, peakBrakeC: 0, peakTreadC: 0, peakCoreC: 0, maxSpringMm: 0,
}));

// Equivalent static loading of an undamaged road tyre. The ABI exposes
// total Fz, not penetration or damping velocity. Never treat this as travel.
function sample(sim, state) {
  return slots.map(i => {
    const loadN = sim.tireLoad(i), coreC = sim.tireCore(i);
    const scale = Math.min(1.08, Math.max(.94, 1 + .0012 * (coreC - 65)));
    return { loadN, coreC, treadC: sim.tireTemp(i), rotorC: sim.brakeTemp(i),
      suspensionMm: state.wheels[i].compression * 1000, staticEquivalentMm: loadN / (200 * scale) };
  });
}

// The ABI is the oracle, including signed rotation and real zeroes.
function checkExport(rows, reference) {
  assert.equal(rows.length, reference.length);
  for (let j = 0; j < rows.length; ++j) {
    const { tick, gear, fields } = reference[j], row = rows[j];
    assert.equal(row.length, 77);
    assert.equal(row[0], (tick / HZ).toFixed(4));
    assert.equal(row[4], gear);
    assert.deepEqual([...row.slice(51, 55), ...row.slice(62, 66), ...row.slice(69)], fields,
      "Wheel channels disagree with the kernel at tick " + tick);
  }
}

// Linear speed interpolation inside one 2.5 ms interval, trapezoidal distance.
function crossing(kmh, elapsedTicks, before, after, metres) {
  const f = (before - kmh) / (before - after);
  return { seconds: (elapsedTicks - 1 + f) / HZ, metres: metres + (before + kmh) * f / (7.2 * HZ) };
}

export async function eighthStop(wet, mode) {
  assert(["full", "guard", "wearOff"].includes(mode));
  const sim = await Sim.instantiate(module);
  sim.loadTrack(road, wet);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(mode === "wearOff" ? 0 : 1);
  sim.setSetup(STOCK);
  // Bypass browser/device setup, retaining the actual automatic shift pulses.
  const gearbox = Object.assign(Object.create(Input.prototype), {
    sim: () => sim, gearAuto: true, autoCooldown: 0, autoPulseT: 0, autoPulseBits: 0,
  });
  const guard = new PedalGuard(), tel = {}, hud = new TelemetryHUD(), expected = [];
  const wheels = corners(), gears = [sim.gear()], times = {}, samples = {};
  const hash = createHash("sha256"), frame = new Float64Array(8 + 4 * 9);
  let s = sim.state(), startX = s.pos[0], kmh = speed(s);
  let brakeAt, entry, exit, stop, peakKmh = 0, driftM = 0, metres = 0, startKmh;
  let minLoadN = Infinity, guardTicks = 0, peakPressure = 0, holdPeakKmh = 0, tick = 0;

  for (; tick < 80 * HZ;) {
    const before = kmh;
    if (!brakeAt && before >= 292 && sim.gear() === 8) {
      times.lift = tick / HZ;
      samples.atLift = sample(sim, s);
      brakeAt = tick + .1 * HZ;
    }
    const demand = tick >= brakeAt ? 1 : 0;
    if (tick === brakeAt) startKmh = before;
    guard.read(sim, s, tel);
    const cmd = mode === "guard" ? guard.limitBrake(demand, tel, wet, 1 / HZ, cornerUse(tel, wet)) : demand;
    const q = { steer: 0, throttle: brakeAt ? 0 : 65535, brake: Math.round(cmd * 65535),
      flags: gearbox.autoShiftBits(1 / HZ, cmd, tel.rearLon, tel.speed) };
    if (demand && q.brake < 65535) ++guardTicks;
    const status = sim.step(0, q.throttle, q.brake, q.flags);
    ++tick;
    s = sim.state();
    kmh = speed(s);
    const gear = sim.gear(), pressure = sim.brakePressure(), elapsed = tick - brakeAt;
    if (gear !== gears.at(-1)) gears.push(gear);
    peakKmh = Math.max(peakKmh, kmh);
    peakPressure = Math.max(peakPressure, pressure);
    driftM = Math.max(driftM, Math.abs(s.pos[0] - startX));
    if (!times.to100 && kmh >= 100) {
      times.to100 = tick / HZ;
      samples.at100 = sample(sim, s);
    }
    if (!times.to200 && kmh >= 200) times.to200 = tick / HZ;
    assert.equal(status & (STATUS.ERROR | STATUS.OFF_TRACK | STATUS.LIMITS | STATUS.LAP_INVALID | STATUS.LAP_COMPLETE), 0);
    assert(gear >= 1 && driftM <= 2 && sim.partFlags() === 0 && sim.damage(0) === 0);
    frame.set([q.throttle, q.brake, q.flags, status, kmh, gear, sim.rpm(), pressure]);
    for (const [k, i] of slots.entries()) {
      const w = wheels[k], load = sim.tireLoad(i), slip = s.wheels[i].slipRatio;
      const omega = sim.wheelOmega(i), wear = sim.tireWear(i), flat = sim.tireFlat(i);
      const brake = sim.brakeTemp(i), core = sim.tireCore(i), tread = sim.tireTemp(i);
      const spring = s.wheels[i].compression * 1000;
      frame.set([load, slip, omega, wear, flat, brake, core, tread, spring], 8 + 9 * k);
      assert(sim.tireSurface(i) === 0 && sim.wheelDamage(i) === 0);
      assert(wear >= w.wear && wear <= 1 && flat >= w.flat && flat <= 1);
      w.wear = wear;
      w.flat = flat;
      w.peakBrakeC = Math.max(w.peakBrakeC, brake);
      w.peakCoreC = Math.max(w.peakCoreC, core);
      w.peakTreadC = Math.max(w.peakTreadC, tread);
      w.maxSpringMm = Math.max(w.maxSpringMm, spring);
      if (kmh <= 18) continue;
      minLoadN = Math.min(minLoadN, load);
      assert(load > 250);
      if (demand && slip <= -.99) {
        w.firstLockS ??= elapsed / HZ;
        ++w.lockedTicks;
      }
      if (demand && omega === 0) {
        w.firstStoppedS ??= elapsed / HZ;
        ++w.stoppedTicks;
      }
    }
    assert(frame.every(Number.isFinite));
    hash.update(frame);
    hud.record(s, tick, q, sim, null, false);
    if (tick % 20 === 0) {
      expected.push({ tick, gear, fields: [
        ...slots.map(i => (s.wheels[i].compression * 1000).toFixed(2)),
        ...slots.map(i => sim.e.sim_tire_wear(i).toFixed(4)),
        ...slots.map(i => sim.e.sim_wheel_omega(i).toFixed(3)),
        ...slots.map(i => sim.e.sim_tire_flat(i).toFixed(4)),
      ] });
    }
    if (!demand) continue;
    if (!stop) {
      if (!entry && before >= 289 && kmh <= 289) entry = crossing(289, elapsed, before, kmh, metres);
      if (!exit && before >= 92 && kmh <= 92) exit = crossing(92, elapsed, before, kmh, metres);
      metres += (before + kmh) / (7.2 * HZ);
      if (kmh <= .5) {
        stop = tick;
        samples.atStop = sample(sim, s);
        times.brakeToStop = elapsed / HZ;
      }
    } else {
      holdPeakKmh = Math.max(holdPeakKmh, kmh);
      if (tick - stop === HZ / 2) break;
    }
  }
  assert(entry && exit && stop && times.brakeToStop <= 20 && tick - stop === HZ / 2 && holdPeakKmh <= .5);
  assert.deepEqual(gears, [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1]);
  checkExport(hud.lapRows, expected);
  sim.pitRepair(); // Inspect fresh service separately, after the timed run.
  for (const i of slots) assert(sim.tireFlat(i) === 0 && sim.tireWear(i) === 0);
  return { wet, mode, tick, rows: expected.length, gears, times, peakKmh, startKmh, metres, holdPeakKmh,
    window289to92: { seconds: exit.seconds - entry.seconds, metres: exit.metres - entry.metres },
    minLoadN, driftM, guardTicks, peakPressure, wheels, samples, trace: hash.digest("hex") };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const trials = [];
  for (const wet of [false, true]) {
    for (const mode of ["full", "guard", "wearOff"]) {
      const trial = await eighthStop(wet, mode);
      assert.deepEqual(await eighthStop(wet, mode), trial);
      trials.push(trial);
    }
  }
  const report = { kernel: KERNEL, road: sha(road), setup: STOCK, compound: "medium", hz: HZ, repeats: 2,
    order: ["fl", "fr", "rl", "rr"], trials };
  const json = JSON.stringify(report, null, 2) + "\n";
  if (process.argv[2]) writeFileSync(process.argv[2], json, { flag: "wx" });
  else process.stdout.write(json);
}
