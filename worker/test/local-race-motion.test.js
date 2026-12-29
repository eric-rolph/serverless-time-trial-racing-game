import { expect, it } from "vitest";
import { gearLabel } from "../public/js/onboard-motion.js";
import { LocalRaceFrames } from "../public/js/local-race-motion.js";
import { TirePickup } from "../public/js/surface-geometry.js";
import { LocalRaceRecorder } from "../public/js/race-incidents.js";
import { RaceReplayRecorder } from "../public/js/replay.js";
import { CAR } from "../public/js/car-data.js";
import { create } from "./online-club.js";

const rates = [0, .39, -.53, .65];
const tau = 2 * Math.PI, wrap = x => Math.atan2(Math.sin(x), Math.cos(x));
const sim = {
  drsOpen: () => 0, energy: () => .45,
  tireLoad: i => CAR.weightN * (i + 2) / 16, tireTemp: i => 83 + i,
};
const driver = { speed: 54, pos: [3, .35, 1], rpm: 7200, gear: 1, steer: .5 };
const rivals = Array.from({ length: 8 }, (_, i) => ({
  v: 45, gear: 4, steerRad: .2 - i * .04, rpm: 6700, brake: i * .1, throttle: .1, yaw: 0,
}));

function record(tape, start, end) {
  for (let tick = start; tick <= end; ++tick) {
    const s = { tick, linVel: [-8, 1, 53], wheels: rates.map((rate, i) => ({
      pos: [tick / 100, i, 3], steer: [.19,.25,-.005,.003][i], spin: wrap(tick * rate),
      compression: (i + 1) * .02, slipRatio: i ? 0 : -1, slipAngle: .05 * i,
    })) };
    tape.stepWheels(s);
    const input = { throttle: 0, brake: tick % 32 === 0 ? 13107 : 39321 };
    for (const c of rivals) {
      c.spinRad = (.46 * tick) % tau;
      c.spinTurns = Math.floor(.46 * tick / tau);
    }
    if (!(tick % 16)) tape.recordFrame(tick / 400, driver, rivals, s, sim, input, 3.5);
  }
}

it("samples all four tyres, pedal pressure, physical rim, and AI wheel travel over a 40 ms frame gap", () => {
  const tape = new LocalRaceFrames(4), poses = RaceReplayRecorder.createSamplePool();
  record(tape, 0, 48);
  for (const tick of [40, 8, 24, 0, 24, 40]) {
    expect(tape.sampleAt(tick / 400, poses)).toBe(9);
    const car = tape.motion[0];
    expect(car.steerAngle).toBeCloseTo(.22);
    expect(car.rimAngle).toBe(3.5);
    expect(car.linVel).toEqual([-8, 1, 53]);
    expect(car.brake).toBeCloseTo(tick ? .4 : .2);
    expect(car.throttle).toBe(0);
    expect(car.lockup).toBe(1);
    for (const [i, w] of car.wheels.entries()) {
      expect(w.pos[0]).toBeCloseTo(tick / 100);
      expect(wrap(w.spin - tick * rates[i])).toBeCloseTo(0, 6);
      expect(w.compression).toBeCloseTo((i + 1) * .02);
      expect(w.temp).toBe(83 + i);
      const load = (i + 2) / 4; // tick zero uses the settled static load
      expect(w.load).toBeCloseTo(tick < 16 ? 1 + (load - 1) * tick / 16 : load);
    }
    for (const [i, c] of rivals.entries()) {
      const r = tape.motion[i + 1];
      expect(r.steerAngle).toBeCloseTo(c.steerRad);
      expect(wrap(r.spin - .46 * tick)).toBeCloseTo(0, 6);
      expect(r.brake).toBeCloseTo(c.brake);
    }
  }
});

it("keeps the archived pedal and wheel phase after the main ring wraps and overwrites the incident", () => {
  const tape = new LocalRaceRecorder(320), pool = RaceReplayRecorder.createSamplePool();
  record(tape, 0, 6400);
  tape.contact(16, 1, "R2", 10);
  record(tape, 6401, 16800);
  const clip = tape.results([], [])[0].clip.recording;
  expect(tape.getStartTime()).toBeGreaterThan(20);
  expect(clip.getStartTime()).toBe(8);
  for (const tick of [6408, 5128, 6336, 3528, 7800, 6408]) {
    clip.sampleAt(tick / 400, pool);
    const w = clip.motion[0].wheels[1];
    expect(w.pos[0]).toBeCloseTo(tick / 100, 4);
    expect(wrap(w.spin - tick * rates[1])).toBeCloseTo(0, 6);
    expect(clip.motion[0].brake).toBeCloseTo(tick % 32 ? .4 : .2);
    expect(wrap(clip.motion[8].spin - .46 * tick)).toBeCloseTo(0, 6);
  }
  tape.reset();
  expect(clip.sampleAt(16, pool)).toBe(0);
  expect(clip.motion).toBeNull();
  expect(tape.motion).toBeNull();
  tape.recordFrame(1, driver);
  expect(tape.sampleAt(1, pool)).toBe(1);
  expect(tape.motion).toBeNull();
});

it("uses the live gear display on either driver's reverse and forward frames after a seek", () => {
  const tape = new RaceReplayRecorder(), pool = RaceReplayRecorder.createSamplePool();
  for (const i of [0, 1]) tape.recordFrame(i / 10, { gear: 1 - i }, [{ gear: i }]);
  for (const t of [0, .1, 0, .1]) {
    const n = tape.sampleAt(t, pool);
    expect(pool.slice(0, n).map(p => gearLabel(p.gear))).toEqual(t ? ["R", "1"] : ["1", "R"]);
  }
  expect(gearLabel(8)).toBe("8");
  expect(gearLabel(undefined)).toBe("1");
});

it("avoids allocating local telemetry for lap, online, or body-only frames, and bounds the cost of a full grid", () => {
  const tape = new LocalRaceRecorder();
  tape.reset();
  expect(tape._detail).toBeNull();
  expect(new RaceReplayRecorder()).not.toHaveProperty("_detail");
  record(tape, 0, 48);
  const { frames, wheels } = tape._detail;
  expect(frames.byteLength + wheels.frames.byteLength).toBeLessThan(1.1 * 1024 ** 2);
  expect(tape._slots.every(x => x.recording._detail === null)).toBe(true);
});

it("reconstructs each captured practice kernel state without writing to the car", async () => {
  const sim = (await create()).sims[0];
  const tape = new LocalRaceRecorder(), pool = RaceReplayRecorder.createSamplePool();
  const q = { steer: 1100, throttle: 44000, brake: 0 };
  let captured = 0;
  for (let i = 1; i <= 320; i++) {
    if (i === 245) { q.throttle = 0; q.brake = 37000; }
    sim.step(q.steer, q.throttle, q.brake, 0);
    const state = sim.state(), hash = sim.stateHash();
    const snap = { pos: state.pos, quat: state.quat, steer: q.steer / 32767,
      rpm: sim.rpm(), gear: sim.gear(), speed: state.speed };
    tape.stepWheels(state);
    if (tape.recordFrame(i / 400, snap, [], state, sim, q, .21)) {
      captured++;
      tape.sampleAt(i / 400, pool);
      const car = tape.motion[0];
      expect(car.throttle).toBeCloseTo(q.throttle / 65535, 6);
      expect(car.brake).toBeCloseTo(q.brake / 65535, 6);
      expect(car.linVel).toEqual(state.linVel);
      for (const [index, corner] of car.wheels.entries()) {
        const w = state.wheels[index];
        expect(corner.pos).toEqual(w.pos);
        expect(corner.steer).toBeCloseTo(w.steer, 6);
        expect(corner.slipRatio).toBeCloseTo(w.slipRatio, 6);
        expect(wrap(corner.spin - w.spin)).toBeCloseTo(0, 6);
      }
    }
    expect(sim.stateHash()).toBe(hash);
  }
  expect(captured).toBe(23);
});

it.each([false, true])("restores each tyre after a seek, same-compound stop, rewind and ring overwrite (wet=%s)", rain => {
  const tape = new LocalRaceFrames(4), clip = new LocalRaceFrames(4);
  const pool = RaceReplayRecorder.createSamplePool(), visual = new TirePickup();
  const pickup = { tread: [0, 0, 0, 0], dirt: [0, 0, 0, 0] };
  const car = { ...driver, pickup, compound: rain ? "W" : "S" }, session = { ...sim, wet: rain };
  function capture(n, withPickup = true) {
    const tick = n * 16;
    const s = { tick, linVel: [0, 0, 35], wheels: rates.map(() => ({
      pos: [1, 2, 3], steer: 0, spin: 0, compression: .02, slipRatio: 0, slipAngle: 0,
    })) };
    expect(tape.recordFrame(n / 25, withPickup ? car : driver, [], s, session, { throttle: 0, brake: 0 }, 0)).toBe(true);
  }
  for (let n = 0; n <= 3; ++n) {
    pickup.tread[1] = n * .1;
    pickup.dirt[0] = n * .18;
    pickup.dirt[2] = .21;
    pickup.tread[3] = .19;
    capture(n);
  }
  pickup.tread.fill(0);
  pickup.dirt.fill(0);
  capture(4);  // new tyres, same compound
  capture(5);
  clip.copyWindow(tape, 2 / 25, 5 / 25);
  session.wet = !rain;
  for (let n = 6; n <= 10; ++n) capture(n, false);
  tape.sampleAt(.4, pool);
  expect(tape.motion[0].wet).toBe(!rain);
  expect(tape.motion[0].pickup).toBeNull();

  for (const dt of [0, 1/60, .05]) {
    visual.reset();
    for (const n of [4, 2, 3, 3.99, 5, 3, 2.5]) {
      clip.sampleAt(n / 25, pool);
      const { pickup: snapshot, wet, compound } = clip.motion[0];
      expect(wet).toBe(rain);
      expect(compound).toBe(rain ? "wet" : "soft");
      expect(snapshot).toBeTruthy();
      visual.begin(driver, dt, Number(wet), false, snapshot);
      for (let i = 0; i < 4; ++i) visual.contact(i, true, .25, i % 2 ? 0 : 2);
      const expected = n < 4 ? Math.floor(n) : 0;
      const check = (got, values) => values.forEach((v, i) => expect(Math.abs(got[i] - v)).toBeLessThan(.002));
      check(visual.tread, [0, .1 * expected, 0, expected ? .19 : 0]);
      check(visual.dirt, [.18 * expected, 0, expected ? .21 : 0, 0]);
    }
  }
  // Returning to the live car resumes accumulation.
  const before = visual.dirt[0];
  visual.begin(driver, .04);
  visual.contact(0, true, 0, 2);
  expect(visual.dirt[0]).toBeGreaterThan(before);
  visual.reset();
  expect(visual.dirt[0]).toBe(0);
});

it("holds the last recorded compound, kerb and tread together through a delayed pit sample", () => {
  const tape = new LocalRaceFrames(4), clip = new LocalRaceFrames(4);
  const pool = RaceReplayRecorder.createSamplePool();
  const s = { tick: 1, linVel: [0,0,35], wheels: rates.map(() => ({
    pos: [1, 2, 3], steer: 0, spin: 0, compression: .02, slipRatio: 0, slipAngle: 0,
  })) };
  const record = (ms, old, capture = true) => {
    const car = { ...driver, compound: old ? "H" : "S",
      pickup: { tread: [0, old ? .7 : 0, 0, 0], dirt: [0, 0, 0, 0] } };
    const view = capture ? { ...sim, tireSurface: i => old ? [1,0,2,null][i] : 0 } : sim;
    return tape.recordFrame(ms / 1000, car, [], s, view, { throttle: 0, brake: 0 }, 0);
  };
  expect(record(0,true)).toBe(true);
  expect(record(35,true)).toBe(true);
  expect(record(55,false)).toBe(false);
  expect(record(135,false)).toBe(true);
  expect(record(140,false)).toBe(false);
  expect(record(170,false,false)).toBe(true);
  clip.copyWindow(tape,0,.17);
  for (const ms of [135, 134, 85, 35, 170, 132, 145]) {
    const old = ms < 135;
    clip.sampleAt(ms / 1000, pool);
    const motion = clip.motion[0];
    expect(motion.compound).toBe(old ? "hard" : "soft");
    expect(pool[0].compoundIdx).toBe(old ? 2 : 0);
    expect(motion.pickup.tread[1]).toBeCloseTo(old ? .7 : 0, 2);
    expect(motion.wheels.map(w => w.surface)).toEqual(old ? [1,0,2,null]
      : ms === 170 ? [null,null,null,null] : [0,0,0,0]);
  }
});
