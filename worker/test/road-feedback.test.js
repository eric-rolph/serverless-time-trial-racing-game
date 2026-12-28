import { readFileSync } from "node:fs";
import { TestDriver, flatOval } from "../../tools/car_table.mjs";
import { describe, expect, it } from "vitest";
import { GamepadHaptics, RoadSample, roadContactMask, triggerGrip } from "../public/js/haptics.js";
import { rackWeight } from "../public/js/ffb.js";
import { TelemetryHUD } from "../public/js/telemetry.js";

function padRig() {
  const h = new GamepadHaptics();
  const actuator = { playEffect() {}, reset() {} };
  const pads = [{ id: "mock", connected: true, mapping: "standard", vibrationActuator: actuator }];
  const wheels = Array.from({ length: 4 }, () => ({ compression: .045, slipRatio: 0, slipAngle: 0 }));
  const state = { speed: 30, wheels };
  let nowMs = 0;
  function frame(dtSec, gear, extra = {}) {
    nowMs += dtSec * 1000;
    h.update({ pads, state, gear, dtSec, nowMs, ...extra });
    return { low: h.activeStrong, high: h.activeWeak, right: h.activeRightTrigger };
  }
  return { h, actuator, state, frame };
}

describe("feedback during wheel lift", () => {
  it.each([false, true])("tracks contact across a real bend with unchanged state, wet %s", async wet => {
    const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    const car = await TestDriver.create(kernel), ref = await TestDriver.create(kernel);
    const track = flatOval(120,45,6), road = new RoadSample(), { h } = padRig();
    car.sim.loadTrack(track, wet);
    ref.sim.loadTrack(track, wet);
    let raised = 0, missed = 0, badHash = 0, landing = 0, previous = 15;
    for (let k = 0; k < 3200; k++) {
      const brake = k >= 2775 ? .85 : 0;
      const s = car.step(0, brake ? 0 : .55, brake);
      ref.step(0, brake ? 0 : .55, brake);
      road.sample(s, car.sim, h, 0);
      if (car.sim.stateHash() !== ref.sim.stateHash()) badHash++;
      for (let i = 0; i < 4; ++i) {
        if (car.sim.tireLoad(i) === 0) {
          raised++;
          if (road.rate[i] !== 0 || road.ratio[i] !== 0) missed++;
        } else if (!(previous & (1 << i)) && Math.abs(road.rate[i]) > .6) landing++;
      }
      previous = road.mask;
    }
    expect(raised).toBeGreaterThan(0);
    expect(missed).toBe(0);
    expect(badHash).toBe(0);
    if (!wet) expect(landing).toBeGreaterThan(0);
  });

  for (const mode of ["unloaded", "detached"]) {
    it.each([0,1,2,3])("ignores " + mode + " corner %i without losing the landing", i => {
      const { h, actuator, state, frame } = padRig();
      actuator.effects = ["trigger-rumble"];
      const tireLoads = [1800,1800,2100,2100];
      const tireUtil = [0,0,0,0], wheelDamage = [0,0,0,0];
      frame(.02, 3, { tireLoads });
      const flags = mode === "detached" ? 1 << (10+i) : 0;
      if (!flags) tireLoads[i] = 0;
      const w = state.wheels[i];
      w.compression = 0;
      w.slipRatio = i < 2 ? -.98 : 1;
      tireUtil[i] = 1.2;
      wheelDamage[i] = .95;
      const lifted = frame(.02, 3, { tireLoads, tireUtil, wheelDamage, brake:.4, throttle:.5, partFlags: flags });
      expect([lifted.low, lifted.high, h.activeLeftTrigger, lifted.right]).toEqual([0,0,0,0]);
      w.compression = .045;
      w.slipRatio = 0;
      tireLoads[i] = 2000;
      const back = frame(.02, 3, { tireLoads });
      expect(back.low).toBeGreaterThan(.4);
      expect(i % 2 ? h.activeLeftTrigger : back.right).toBeGreaterThan(.2);
      expect(i % 2 ? back.right : h.activeLeftTrigger).toBe(0);
    });
  }

  it.each([30,60,120,165,240])("filters before a 400 Hz peak is held at %i Hz", hz => {
    const { state, frame, h, actuator } = padRig();
    state.tick = 90;
    actuator.effects = ["trigger-rumble"];
    const sample = new RoadSample();
    const loads = [1700,1750,2300,2200], sim = { tireLoad: i => loads[i], partFlags: () => 0 };
    const step = () => { state.tick++; sample.sample(state, sim, h, 0); };
    step();
    frame(1/hz, 3, { tireLoads: loads });
    const fl = state.wheels[1], rl = state.wheels[3];
    loads[1] = 0;
    fl.compression = .14;
    fl.slipRatio = -.99;
    step();
    expect(sample.rate[1]).toBe(0);
    expect(sample.ratio[1]).toBe(0);
    expect(sample.stop).toBe(0);
    for (let i = 1; i < 400/hz; ++i) step();
    expect(frame(1/hz, 3, { tireLoads: loads })).toEqual({low:0, high:0, right:0});
    // Two opposite real impulses can happen between rendered frames.
    loads[1] = 1750;
    fl.slipRatio = 0;
    fl.compression = .045;
    step();
    frame(1/hz, 3, { tireLoads: loads });
    h.stop();
    step();
    fl.compression += .004;
    rl.compression -= .004;
    step();
    fl.compression -= .004;
    rl.compression += .004;
    step();
    expect(frame(1/hz, 3, { tireLoads: loads }).low).toBeGreaterThan(.4);
    expect(h.activeLeftTrigger).toBeGreaterThan(.2);
    expect(h.activeRightTrigger).toBe(0);
    // Seek and reset cannot synthesize a new spring velocity.
    state.tick += 20; fl.compression += .04;
    step();
    expect([...sample.rate]).toEqual([0,0,0,0]);
    sample.reset();
    fl.compression -= .04;
    step();
    expect([...sample.rate]).toEqual([0,0,0,0]);
  });

  it("hides false lock and spin from adaptive triggers while keeping the other corner", () => {
    const { state } = padRig(), out = {};
    const w = state.wheels;
    w[0].slipRatio = -.9;
    w[1].slipRatio = -.26;
    w[2].slipRatio = .95;
    w[3].slipRatio = .25;
    const mask = roadContactMask(w, [1800,1600,0,2200], 1 << 10);
    expect(mask).toBe(10);
    triggerGrip(out,w,mask,[1.3,.49,1.2,.65],.8,34);
    expect(out.frontLock).toBeCloseTo(.5);
    expect(out.frontUtil).toBe(.49);
    expect(out.rearUtil).toBe(.65);
    expect(out.rearSpin).toBe(.25);
    triggerGrip(out,w,0,[1,1,1,1],.8,34);
    expect(out).toEqual({ frontLock:0, frontUtil:0, rearSpin:0, rearUtil:0 });
    expect(roadContactMask(w, [NaN,NaN,NaN,NaN])).toBe(15);
    w[3].contact = false;
    expect(roadContactMask(w, null)).toBe(7);
    w[0].detached = true;
    expect(roadContactMask(w, [1800,1600,2100,2200])).toBe(6);
  });

  it("preserves body impacts and gear changes with all tyres off the ground", () => {
    const { h, frame } = padRig();
    const airborne = { tireLoads:[0,0,0,0], tireUtil:[1,1,1,1], offTrack:true, absActive:true, brake:.6 };
    expect(frame(.02, 2, airborne)).toEqual({ low:0, high:0, right:0 });
    expect(frame(.02, 3, airborne).low).toBeCloseTo(.23);
    h.impact(.8);
    expect(frame(.02, 3, airborne).low).toBeGreaterThan(.35);
  });
});

describe("Steering balance at the four contact patches", () => {
  function observe(angles, loads, flags = 0, use = [.81,.80,0,0], ratio = 0, wet = false) {
    const { state, h } = padRig(), road = new RoadSample(), hud = { slipBalance: 0 };
    const sim = { tireLoad: i => loads[i], tireUtilization: i => use[i], partFlags: () => flags };
    state.wheels.forEach((w, i) => { w.slipAngle = angles[i]; w.slipRatio = i < 2 ? ratio : 0; });
    for (state.tick = 1; state.tick <= 100; state.tick++) road.sample(state, sim, h, 0);
    TelemetryHUD._sampleGrip(hud, state, 0, 0, wet, { tireLoads: loads, partFlags: flags });
    return { road, hud, h, state, sim };
  }

  it("keeps a dry rear-axle unload out of the washout but retains the front texture", () => {
    // rot-916936 dry, tick 22365. The rear wheels still report angles at zero load.
    const { road, hud } = observe([-.188,-.154,-.062,-.051], [3489,3493,0,0], 0, [.879,.905,0,0]);
    expect(hud.slipBalance).toBe(0);
    expect(road.frontUndersteer).toBe(0);
    expect(road.frontUtil).toBeCloseTo(.892);
  });

  it("keeps the one loaded front tyre's angle in a wet turn", () => {
    // rot-916938 wet, tick 11013, FR in the air. The sole loaded front reports .305 rad.
    const { road, hud } = observe([-.409,-.305,-.043,-.046], [0,2849,1579,3346], 0, [0,.655,.902,.794], .0043, true);
    expect(hud.slipBalance).toBe(-1);
    expect(road.frontUndersteer).toBeCloseTo(1, 4);
    expect(road.frontUtil).toBeCloseTo(.3275);
  });

  it("matches the dashboard for missing angles, legacy droop and small positive loads", () => {
    const loads = [NaN,NaN,NaN,NaN];
    const { road, hud, h, state, sim } = observe([.21,.21,NaN,.01], loads);
    function sample() {
      road.reset();
      road.sample(state, sim, h, 0);
      TelemetryHUD._sampleGrip(hud, state, 0, 0, false, { tireLoads: loads });
      return [hud.slipBalance, road.frontUndersteer];
    }
    expect(sample()).toEqual([-1,.12]);
    state.wheels[3].compression = .004;
    expect(sample()).toEqual([0,0]);
    loads[3] = 8;
    expect(sample()).toEqual([-1,.12]);
    loads[3] = 0;
    expect(sample()).toEqual([0,0]);
  });

  it.each([0,1,2,3])("compares only supported angles on lift or detachment of wheel %i", i => {
    const front = i < 2, angles = front ? [.270,.270,.049,.049] : [.18,.18,.21,.21];
    angles[i] = -1.4;
    for (const detached of [false, true]) {
      const loads = [2200,2200,2500,2500];
      if (!detached) loads[i] = 0;
      const { road, hud } = observe(angles, loads, detached ? 1 << (10+i) : 0);
      expect(road.mask).toBe(15 ^ (1 << i));
      if (front) {
        expect(hud.slipBalance).toBe(-1);
        expect(road.frontUndersteer).toBeCloseTo(1, 4);
      } else {
        expect(hud.slipBalance).toBeGreaterThan(0);
        expect(road.frontUndersteer).toBe(0);
      }
    }
  });

  it("preserves the four-wheel response, longitudinal gate and settling on release", () => {
    const loads = [1850,1860,2280,2250];
    const { road, state, sim, h } = observe([.16,.14,.03,.05], loads);
    expect(road.frontUndersteer).toBeCloseTo((.15-.04-.035)*6.5, 5);
    expect(observe([0,0,0,0], loads, 0, [1.2,1.2,1,1], -.85).road.frontUndersteer).toBe(0);
    const before = road.frontUndersteer;
    loads[2] = loads[3] = 0;
    road.sample(state, sim, h, 0);
    expect(road.frontUndersteer).toBeCloseTo(before * .88, 6);
    road.reset();
    expect(road.frontUndersteer).toBe(0);
  });

  it.each([0, 8])("requires a usable rear reading for the gamepad's own washout at %i N", rearLoad => {
    const { state, frame } = padRig();
    state.wheels[0].slipAngle = state.wheels[1].slipAngle = .29;
    const free = frame(.02, 3, { tireLoads: [1800,1800,rearLoad,rearLoad] });
    expect(free.high).toBeCloseTo(.38);
    expect(frame(.02, 3, { tireLoads: [1800,1800,2240,2240] }).high).toBeLessThan(.25);
  });
});

describe("road feedback", () => {
  it("keeps the fast-corner rack below the default output knee and preserves load changes", () => {
    let prior = 0;
    for (let nm = 1; nm <= 31; ++nm) {
      const demand = rackWeight(nm) * .8 / 18;
      expect(demand).toBeGreaterThan(prior);
      expect(demand).toBeLessThan(.85);
      expect(rackWeight(-nm)).toBe(-rackWeight(nm));
      prior = demand;
    }
    expect(rackWeight(8.8)).toBeGreaterThan(9.5);
  });

  it.each([30, 50, 60, 90, 120, 165, 240])("keeps a fresh shift intact at %i Hz and then decays in real time", hz => {
    const { h, frame } = padRig();
    frame(1/hz, 2);
    h.accumulateSubtick(0,0,0,1,0);
    expect(frame(1/hz, 3).low).toBeCloseTo(.23);
    expect(frame(.045, 3).low).toBeCloseTo(.23/Math.E);
    h.setIntensity(0);
    expect(frame(1/hz, 4).low).toBe(0);
  });

  it("keeps a launch cue on a loaded driven tyre and respects trigger routing", () => {
    const { h, actuator, state, frame } = padRig();
    const loaded = [1600,1600,2500,2500];
    const drive = { throttle: .6, tireLoads: loaded };
    state.speed = 6.3;
    state.wheels[2].slipRatio = .48;
    const spin = frame(.02, 1, drive);
    expect(spin.high).toBeGreaterThan(.59);
    expect(spin.high).toBeLessThan(.72);
    expect(spin.right).toBe(0);
    const wheelUp = frame(.02, 1, { ...drive, tireLoads: [1600,1600,0,2500] });
    expect(wheelUp.high).toBe(0);
    const half = frame(.02, 1, { ...drive, intensity: .5 });
    expect(half.high).toBeCloseTo(spin.high/2);
    actuator.effects = ["trigger-rumble"];
    const trigger = frame(.02, 1, drive);
    expect(trigger.high).toBeLessThan(spin.high / 2);
    expect(trigger.right).toBeGreaterThan(.4);
    h.stop();
    expect(h.activeWeak + h.activeStrong + h.activeRightTrigger).toBe(0);
  });
});
