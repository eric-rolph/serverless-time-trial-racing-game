import { describe, it, expect } from "vitest";
import { brakingLock, carMotion, liveMotion, ReviewMotion } from "../public/js/online-motion.js";
import { heldRim } from "../public/js/onboard-motion.js";
import { CAR } from "../public/js/car-data.js";

const rates = [0, .72, -.61, .29];
const wrap = v => Math.atan2(Math.sin(v), Math.cos(v));
const state = tick => ({
  tick, speed: 70,
  wheels: rates.map((rate, i) => ({
    pos: [i + tick / 100, .1 + i, 4], spin: wrap(tick * rate),
    steer: [.12, .15, -.005, .003][i], compression: .01 * (i + 1),
    slipRatio: i ? .12 : -1, slipAngle: i / 10,
  })),
});
const input = { steer: -13000, brake: 32768, throttle: 0 };
const sim = {
  rpm: () => 6100, gear: () => 5, drsOpen: () => 0,
  tireTemp: i => 73 + i, tireLoad: i => i * CAR.weightN / 4,
};

describe("independent online tyres", () => {
  it("plays the loaded corner that locks, including the rear, and clears it on release", () => {
    const s = state(5);
    expect(brakingLock(s, 1)).toBe(1);
    s.wheels[0].compression = 0;
    expect(brakingLock(s, 1)).toBe(0);
    s.wheels[3].slipRatio = -.73;
    expect(brakingLock(s, 1)).toBe(.73);
    expect(brakingLock(s, 0)).toBe(0);
    s.speed = 1;
    expect(brakingLock(s, 1)).toBe(0);
  });

  it("interpolates each wheel across a wrap and uses the driver's command for the rim", () => {
    const before = state(4), after = state(5), saved = structuredClone(after);
    const m = liveMotion(carMotion(), before, after, sim, input, .6);
    for (const [i, w] of m.wheels.entries()) {
      expect(wrap(w.spin - 4.6 * rates[i])).toBeCloseTo(0, 6);
      expect(w.pos[0]).toBeCloseTo(i + .046);
      expect(w.steer).toBeCloseTo(after.wheels[i].steer);
      expect(w.load).toBeCloseTo(i);
      expect(w.temp).toBe(73 + i);
    }
    expect(m.rimAngle).toBeCloseTo(heldRim(input.steer / 32767) * Math.PI / 180);
    expect(m.steerAngle).toBeCloseTo(.135);
    expect(m.brake).toBeCloseTo(.5);
    expect(after).toEqual(saved);
  });

  it("keeps complete revolutions through sparse samples, a lockup, reverse rotation and repeated seeks", () => {
    const cache = new ReviewMotion(1, 3, 42, 10);
    for (let t = 0; t <= 42; ++t) {
      const states = [state(t)];
      cache.step(states);
      if (t % 10 === 1) cache.recordControls(t, [input]);
      if (!(t % 21)) cache.capture(t / 21, { states, inputs: [input], sims: [sim] });
    }
    const pose = [{ speed: 70, rpm: 6100, gear: 5 }];
    for (const tick of [41.5, 0, 21, 14, 7, 21, 42]) {
      const from = tick < 21 ? 0 : 1;
      cache.sample({ from, to: from + 1, alpha: tick / 21 - from }, pose, 1, tick / 400);
      for (const [i, w] of cache.cars[0].wheels.entries()) {
        expect(wrap(w.spin - tick * rates[i])).toBeCloseTo(0, 5);
        expect(w.pos[0]).toBeCloseTo(i + tick / 100, 5);
        expect(w.compression).toBeCloseTo(.01 * (i + 1));
        expect(w.slipRatio).toBeCloseTo(i ? .12 : -1);
      }
    }
  });
});
