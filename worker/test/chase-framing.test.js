import { describe, expect, it } from "vitest";
import { chaseFrame, stepChase } from "../public/js/chase-framing.js";

describe("chase camera", () => {
  it("holds a fixed lens through shifting or braking at the same road speed", () => {
    const frame = stepChase(chaseFrame(), 0, 70, 1.4, .4, true);
    const lens = frame.fov;
    for (const g of [1.9, 0, 1.9, -4, 1, -2]) {
      stepChase(frame, .1, 70, g, .4);
      expect(frame.fov).toBe(lens);
      expect(Math.abs(frame.distance - 6.38)).toBeLessThanOrEqual(.0641);
      expect(Math.abs(frame.pitch)).toBeLessThanOrEqual(.00441);
    }
  });
  it("limits even a full-speed stop and clears motion immediately on Calm or zero", () => {
    for (const strength of [.4, 1]) {
      const frame = stepChase(chaseFrame(), 0, 107, 1.5, strength, true);
      expect(frame.fov).toBeCloseTo(56 + strength * 4.5);
      stepChase(frame, 1 / 60, 50, -5, strength);
      expect(frame.fov).toBeGreaterThan(56 + strength * 4.35);
      stepChase(frame, 0, 84, -3, 0);
      expect(frame).toEqual(chaseFrame());
    }
  });
  it("tracks the same step response at 30, 60 and 144 Hz", () => {
    const run = hz => {
      const f = chaseFrame();
      for (const [v, g] of [[82, 1.8], [72, -3]]) {
        for (let i = 0; i < hz / 2; i++) stepChase(f, 1 / hz, v, g, .4);
      }
      return f;
    };
    for (const hz of [30, 144]) {
      const f = run(hz), standard = run(60);
      for (const key of Object.keys(f)) expect(f[key]).toBeCloseTo(standard[key], 9);
    }
  });
});
