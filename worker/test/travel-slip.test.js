import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TestDriver } from "../../tools/car_table.mjs";
import { FLAG } from "../public/js/sim.js";
import { travelSlip } from "../public/js/wheel-contact.js";
import { CarSignals, RoadSample, GamepadHaptics, receivers, triggerGrip } from "../public/js/haptics.js";
import { CockpitFeel } from "../public/js/cockpit-feel.js";
import { Quaternion } from "../public/vendor/three.module.js";
import { RotorTelemetry } from "../public/js/rotor-telemetry.js";
import { TelemetryHUD } from "../public/js/telemetry.js";
import { WheelFrames, brakingLock } from "../public/js/online-motion.js";
import { DistanceTrace } from "../public/js/trace.js";

const moving = (speed, yaw = 0) => ({
  tick: 1, speed: Math.abs(speed), gear: 1, linVel: [0,0,speed], angVel: [0,yaw,0],
  pos: [3,.4,1], quat: [0,0,0,1], lapProgress: .25,
  wheels: Array.from({ length: 4 }, (_, i) => ({
    pos: [3 + (i % 2 ? .8 : -.8), .33, i < 2 ? 2.5 : -.5],
    steer: 0, spin: 0, compression: .04, slipRatio: 0, slipAngle: 0,
  })),
});

describe("wheel slip relative to travel", () => {
  it("follows each contact through a spin, including the steering angle and a turned chassis", () => {
    const s = moving(1, 4);
    for (const w of s.wheels) w.slipRatio = -.8;
    expect(s.wheels.map(w => travelSlip(s, w))).toEqual([-.8,.8,-.8,.8]);
    s.angVel[1] = 0;
    s.linVel = [-10,0,1];
    s.wheels[0].steer = .4;
    expect(travelSlip(s, s.wheels[0])).toBe(.8);
    expect(travelSlip(s, s.wheels[1])).toBe(-.8);
    s.quat = [0,Math.SQRT1_2,0,Math.SQRT1_2];
    expect(travelSlip(s, s.wheels[1])).toBe(.8);
    expect(travelSlip(null, s.wheels[1])).toBe(-.8);
    expect(s.wheels[1].slipRatio).toBe(-.8);
  });

  it.each([[1,-12,1], [0,12,-1]])("uses travel, not gear %i, for braking and wheelspin", (gear,speed,ratio) => {
    const s = moving(speed);
    s.gear = gear;
    s.wheels[0].slipRatio = ratio;
    s.wheels[3].slipRatio = -.5 * ratio;
    const t = {}, track = new DistanceTrace();
    triggerGrip(t, s.wheels, 15, [], .9, s.speed, s);
    expect(t.frontLock).toBe(1);
    expect(t.rearSpin).toBe(.5);
    expect(brakingLock(s, .9)).toBe(1);
    track.record(s, .9, false);
    expect(track.lockupMask[1]).toBe(1);
  });

  it("retains raw slip and contact direction across replay seeks and saved clips", () => {
    const frames = new WheelFrames(1,2), copy = new WheelFrames(1,2);
    const sim = { drsOpen: () => 0, tireLoad: i => i === 1 ? 0 : 1800 };
    for (const i of [0,1]) {
      const s = moving(i ? 12 : -12);
      s.wheels[0].slipRatio = 1;
      s.wheels[1].slipRatio = -1;
      frames.captureCar(i, 0, s, sim);
    }
    copy.copyFrames(frames, 0, 2, 0);
    for (const f of [frames, copy]) for (const i of [1,0,1,0]) {
      const m = f.sampleCar(0, i, i, 0);
      m.speed = 12;
      expect(m.wheels[0].slipRatio).toBe(1);
      expect(m.backwards).toBe(!i);
      expect(brakingLock(m, .9)).toBe(i ? 0 : 1);
    }
  });

  it("drops wet lock cues on the detached or unloaded side of an interpolated replay", () => {
    const tape = new WheelFrames(1,2), s = moving(-12);
    const sim = { drsOpen: () => 0, wet: true, tireLoad: () => 1800 };
    for (const wheel of s.wheels) wheel.slipRatio = .4;
    expect(brakingLock(s, .9, sim)).toBe(.4);
    tape.captureCar(0, 0, s, sim);
    sim.tireLoad = i => i === 1 ? 1800 : 0;
    sim.partFlags = () => 1 << 11;
    expect(brakingLock(s, .9, sim)).toBe(0);
    tape.captureCar(1, 0, s, sim);
    for (const t of [.1, .9, .1]) {
      const m = tape.sampleCar(0, 0, 1, t);
      m.speed = 12;
      expect(brakingLock(m, .9)).toBeCloseTo(t < .5 ? .4 : 0);
    }
  });

  it("sends a single supported reverse lock to phone, pad, wheel and cockpit", () => {
    const saved = { ...receivers }, s = moving(-12);
    const signals = new CarSignals(), feel = new CockpitFeel(), pad = new GamepadHaptics();
    const phone = [], wheel = [], controller = [], now = 1e6;
    const pads = [{ id: "pad", mapping: "standard", connected: true, vibrationActuator: {
      effects: ["trigger-rumble"], playEffect() {}, reset() {},
    } }];
    const tireLoads = [0,1800,2100,2100], sim = { tireLoad: i => tireLoads[i] };
    try {
      receivers.phone = { buzz: ms => phone.push(ms) };
      receivers.pad = { signal: name => controller.push(name) };
      receivers.wheel = { signal: name => wheel.push(name) };
      const sample = () => {
        const nowMs = now + ++s.tick * 20;
        signals.step(s, sim, .9, nowMs);
        pad.update({ pads, state: s, tireLoads, gear: 1, brake: .9, dtSec: .02, nowMs });
        return feel.step({ wheelState: s, wheels: s.wheels, tireLoads, quat: new Quaternion(),
          speed: s.speed, brake: .9, dtSec: .02 }).lockBuzzEnv;
      };
      sample();
      s.wheels[0].slipRatio = 1;
      expect(sample()).toBe(0);
      expect([phone, wheel, controller, pad.activeLeftTrigger]).toEqual([[],[],[],0]);
      tireLoads[0] = 1800;
      expect(sample()).toBe(1);
      expect(pad.activeLeftTrigger).toBeGreaterThan(0);
      sample();
      expect([phone, wheel, controller]).toEqual([[22],["lock"],["lock"]]);
    } finally {
      Object.assign(receivers, saved);
    }
  });

  it.each([false,true])("matches a reverse front lock in the 400 Hz kernel, wet %s", async wet => {
    const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    const {sim} = await TestDriver.create(kernel, {wet}), control = await TestDriver.create(kernel, {wet});
    const pad = new GamepadHaptics(), road = new RoadSample(), rotors = new RotorTelemetry();
    const hud = { slipBalance: 0 };
    let locked = 0, spinning = 0;
    for (let k = 0; k < 1680; k++) {
      const brake = k <= 100 || k >= 1350 ? 65535 : 0;
      const cmd = { brake, throttle: brake ? 0 : 65535 };
      const shift = k === 10 ? FLAG.SHIFT_DOWN : 0;
      for (const src of [sim, control.sim]) src.step(0, cmd.throttle, brake, shift);
      const s = sim.state();
      road.sample(s, sim, pad, 0);
      rotors.observe(s, sim, cmd, 1/400, +wet);
      if (s.speed < 8 || road.mask !== 15 || sim.gear() !== 0) continue;
      const t = {};
      triggerGrip(t, s.wheels, road.mask, null, brake / 65535, s.speed, s);
      if (!brake && s.wheels[2].slipRatio < -.5) {
        spinning++;
        expect(t.rearSpin).toBeGreaterThan(.49);
        expect(road.ratio[2]).toBeGreaterThan(.49);
      }
      if (brake && s.wheels[0].slipRatio > .8 && Math.abs(rotors.omega[0]) < 1) {
        locked++;
        TelemetryHUD._sampleGrip(hud, s, 0, 1, wet, { tireLoads: road.loads });
        expect(hud.lockup).toBe(true);
        expect(rotors.warning[0]).toBe(2);
        expect(road.ratio[0]).toBeLessThan(-.79);
        expect(t.frontLock).toBe(1);
      }
    }
    expect(locked).toBeGreaterThan(30);
    expect(spinning).toBeGreaterThan(30);
    expect(sim.stateHash()).toBe(control.sim.stateHash());
  });
});
