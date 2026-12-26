import { describe, it, expect } from "vitest";
import { brakingShare, lateralG, peakMean, trailCommand } from "../../tools/handling-check.mjs";

describe("offline handling measurement math", () => {
  it("isolates change in horizontal direction from pure deceleration and unwraps both directions", () => {
    expect(lateralG(0, 80, 0, 20)).toBe(0);
    const velocity = a => [10 * Math.sin(a), 10 * Math.cos(a)];
    const a = velocity(Math.PI - .01), b = velocity(-Math.PI + .01);
    const expected = 10 * .02 * 400 / 9.81;
    expect(lateralG(...a, ...b)).toBeCloseTo(expected, 10);
    expect(lateralG(...b, ...a)).toBeCloseTo(-expected, 10);
  });

  it("requires a complete peak window and includes the last sample", () => {
    expect(peakMean([1, 2, 9, 5], 2)).toBe(7);
    expect(peakMean([-8, -4, -9], 2)).toBe(-6);
    expect(() => peakMean([1, 2], 3)).toThrow();
  });

  it("releases pressure progressively during a mirrored turn", () => {
    expect(trailCommand(.25, .4)).toEqual({ brake: .4, steer: 0 });
    const end = trailCommand(1, .4);
    expect(end.brake).toBe(0);
    expect(end.steer).toBeGreaterThan(0);
    expect(trailCommand(.625, .4)).toEqual({ brake: .2, steer: end.steer / 2 });
  });

  it("weights axle share by impulse and rejects missing braking", () => {
    expect(brakingShare(6, 4)).toBe(60);
    expect(brakingShare(0, 10)).toBe(0);
    expect(() => brakingShare(0, 0)).toThrow();
    expect(() => brakingShare(10, -5)).toThrow();
  });
});
