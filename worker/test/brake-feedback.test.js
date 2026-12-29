import { describe, expect, it } from "vitest";
import { RotorTelemetry } from "../public/js/rotor-telemetry.js";
import { brakingSlipLevel } from "../public/js/wheel-contact.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { TurnBrakes } from "../public/js/corner-practice.js";
import { DistanceTrace } from "../public/js/trace.js";
import { brakedLater } from "../public/js/lap-advice.js";
import { STOCK } from "../public/js/car-setup.js";

function setup() {
  const trace = new RotorTelemetry();
  const state = { tick: 0, speed: 30, wheels: Array.from({ length: 4 }, () => ({ compression: .02 })) };
  const sim = { tireLoad: () => 300, partFlags: () => 0, e: {
    sim_wheel_contact: () => 1, sim_brake_pressure: () => .4,
    sim_brake_temp: () => 230, sim_wheel_omega: () => 0,
  } };
  function sample(mask, ratio = -1, brake = 26000) {
    state.tick++;
    state.wheels.forEach((w, i) => { w.slipRatio = mask & (1 << i) ? ratio : 0; });
    trace.observe(state, sim, { brake, throttle: 0 }, 1 / 400);
    return trace.fullLockMask;
  }
  return { state, trace, sim, sample };
}

describe("measured brake feedback", () => {
  it("keeps the dry/wet cue, pressure warning and stopped tread distinct", () => {
    for (const wet of [false, true]) {
      const level = s => brakingSlipLevel(s, wet);
      expect([null, 0, NaN, .8, -.08, -.25, -.5, -.989, -.99, -1].map(level))
        .toEqual([0, 0, 0, 0, 0, 1, 2, 2, 3, 3]);
      expect(level(-.12)).toBe(wet ? 1 : 0);
      expect(level(-.38)).toBe(wet ? 2 : 1);
    }
  });
  it("discards worn-off warnings, missing contact, stale slip and low loads", () => {
    const { sim, sample, trace, state } = setup();
    expect(sample(15)).toBe(15);
    expect(sample(0)).toBe(0);
    expect(trace.locked).toBe(true); // audio hold
    expect(sample(15, -1, 0)).toBe(0);
    for (const slip of [-.36, -.75, -.98]) expect(sample(15, slip)).toBe(0);
    sim.tireLoad = i => [250, 0, 251, undefined][i];
    expect(sample(15)).toBe(4);
    sim.partFlags = () => 1 << 12;
    expect(sample(15)).toBe(0);
    sim.partFlags = () => 0;
    sim.tireLoad = () => 1000;
    sim.e.sim_wheel_contact = i => i !== 3;
    sim.e.sim_wheel_omega = i => i === 0 ? 89 : 0;
    state.wheels[2].detached = true;
    expect(sample(15)).toBe(2);
    sim.e.sim_brake_pressure = () => 0;
    expect(sample(15)).toBe(0);
  });
  it.each([24, 30, 60, 72, 144, 240, 400])("delivers one 180 ms lock at %i Hz", hz => {
    const { trace, sample } = setup();
    let calls = 0, first = 0;
    for (let t = 1; t <= 800; t++) {
      sample(t <= 71 || (t >= 82 && t < 154) ? 2 : 0);
      if (Math.floor(t*hz/400) !== Math.floor((t-1)*hz/400) && trace.takeFrontLock()) {
        calls++;
        if (!first) first = t;
      }
    }
    expect(calls).toBe(1);
    expect(first).toBeGreaterThanOrEqual(153);
    expect(first).toBeLessThan(153 + Math.ceil(400/hz));
  });
  it("keeps a sustained event across frame delays and merges the second front", () => {
    const { trace, sample } = setup();
    for (let i = 0; i < 135; i++) sample(1);
    expect(trace.takeFrontLock()).toBe(true);
    for (let i = 0; i < 72; i++) sample(3);
    expect(trace.takeFrontLock()).toBe(false);
    for (let i = 0; i < 5; i++) sample(2);
    expect(trace.takeFrontLock()).toBe(false);
    sample(0);
    for (let i = 0; i < 80; i++) sample(2);
    expect(trace.takeFrontLock()).toBe(true);
  });
  it("does not splice wheels, gaps, restarts, a rear lock, or consecutive frames", () => {
    const { trace, state, sample } = setup();
    for (let i = 0; i < 110; i++) sample(i % 2 ? 1 : 2);
    for (let i = 0; i < 200; i++) sample(12);
    for (let i = 0; i < 71; i++) sample(3);
    expect(trace.takeFrontLock()).toBe(false);
    state.tick++;
    sample(3);
    expect(trace.takeFrontLock()).toBe(false);
    for (let i = 0; i < 71; i++) sample(3);
    expect(trace.takeFrontLock()).toBe(true);
    for (let i = 0; i < 500; i++) sample(3);
    expect(trace.takeFrontLock()).toBe(false);
    sample(0);
    for (let i = 0; i < 72; i++) sample(1);
    trace.service();
    expect(trace.takeFrontLock()).toBe(false);
    for (let i = 0; i < 72; i++) sample(3);
    for (let i = 0; i < 41; i++) sample(0);
    expect(trace.takeFrontLock()).toBe(false);
  });
  it("only speaks for the event and stays quiet under neutralisation or in the pit", () => {
    const call = extra => new RaceEngineerDirector({ enabled: true, voiceEnabled: false }).update(18,
      { frontLockEvent: true, speed: 29, frontTireTemp: 88, rearTireTemp: 89, ...extra })?.code;
    expect(call({})).toBe("player_lockup");
    for (const key of ["neutral", "scActive", "vscActive", "inPit"]) expect(call({ [key]: true })).not.toBe("player_lockup");
    expect(call({ frontLockEvent: false })).not.toBe("player_lockup");
  });
  it("records the first 10% command and counts simultaneous locks only once", () => {
    const b = new TurnBrakes();
    b.sample(1, 6553, 0);
    expect(b.first).toBeNull();
    b.sample(2, 6554, 0);
    b.sample(3, 25555, 3);
    b.sample(4, 15432, 10);
    expect([b.first,b.peak,b.locked,b.wheels]).toEqual([1,25555,2,[1,2,0,1]]);
    const next = new TurnBrakes();
    next.sample(1, 65535, 0);
    expect(next.first).toBe(0);
    expect(next.locked).toBe(0);
  });
});


describe("lap coaching", () => {
  it("requires a supported stopped wheel and preserves a measured zero", () => {
    const live = new DistanceTrace(), replay = new DistanceTrace();
    const sim = { tireLoad: i => [200, 250, 251, 1000][i], partFlags: () => 1 << 13 };
    const state = { lapProgress: .02, tick: 24, speed: 24, wheels: Array.from({ length: 4 }, () => ({ slipRatio: -1, load: 800 })) };
    live.record(state, .7, false, 0, { lockupMask: 0, contacts: 15 });
    expect(live.lockupMask[1]).toBe(0);
    replay.record(state, .7, false, 0, { sim });
    expect(replay.lockupMask[1]).toBe(4);
    const noLock = new DistanceTrace();
    state.wheels[2].slipRatio = -.9;
    noLock.record(state, .7, false, 0, { sim });
    expect(noLock.lockupMask[1]).toBe(0);
  });
  it("requires an earlier braking reference on the same setup and surface", () => {
    const live = { cursor: 6, brake: [0,0,0,0,.4,.5,.5], speed: [48,48,48,48,48,46,41],
      tick: [0,40,80,120,160,200,240] };
    const ref = { cursor: 6, brake: [0,0,.3,.5,.5,.5,.5], speed: [48,48,48,46,43,40,36],
      tick: [0,40,80,120,161,205,254] };
    const best = { setup: STOCK, wet: false, graph: ref };
    const test = (other = best, tick = 240) => brakedLater(live, other, tick, STOCK, false);
    expect(test()).toBe(true);
    live.brake[1] = .4;
    expect(test()).toBe(false);
    live.brake[1] = 0;
    ref.brake[5] = 0;
    expect(test()).toBe(false);
    ref.brake[5] = .5;
    for (const other of [null, { ...best, wet:true }, { ...best, limits:true }, { ...best, setup: { ...STOCK, bias:-1 } },
      { ...best, graph:live }]) expect(test(other)).toBe(false);
    expect(test(best,300)).toBe(false);
    ref.brake[2] = 0;
    expect(test()).toBe(false);
    ref.brake[2] = .3;
    ref.speed[6] = 40;
    expect(test()).toBe(false);
    ref.speed[6] = 36;
    live.brake[2] = .2;
    expect(test()).toBe(false);
  });
});
