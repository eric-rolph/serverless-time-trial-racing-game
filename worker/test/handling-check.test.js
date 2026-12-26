import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { brakingShare, lateralG, peakMean, trailCommand } from "../../tools/handling-check.mjs";
import { checkTurn, measureTurn } from "../../tools/steady-corner.mjs";
import { flatOval } from "../../tools/car_table.mjs";
import { Sim } from "../public/js/sim.js";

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

  it("checks a fitted circle independently and rejects a speed dip or uneven lateral force", () => {
    const v = 250 / 3.6, r = 125, g = v * v / (r * 9.81);
    const path = Array.from({ length: 21 }, (_, i) => [r * Math.sin(.05 * i), 5000 + r * Math.cos(.05 * i)]);
    const result = checkTurn([v, v], path, [g, g], [v / r]);
    expect(result.reasons).toEqual([]);
    expect(result.radiusM).toBeCloseTo(r, 8);
    expect(result.geometryG).toBeCloseTo(g, 8);
    expect(checkTurn([v - 1, v + 1], path, [g, g], [v / r]).reasons).toEqual(["speed"]);
    expect(checkTurn([v], path, [g - .05, g + .05], [v / r]).reasons).toEqual(["lateral"]);
    expect(checkTurn([v], path, [g], [0]).reasons).toEqual(["yaw"]);
    expect(checkTurn([v], [[0,0], [1,0], [2,0]], [g], [v / r]).reasons).toEqual(["radius"]);
  });

  it("distinguishes loss of speed from grip at a fixed steer on the stock car", async () => {
    const bytes = readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url));
    const sim = await Sim.instantiate(new WebAssembly.Module(bytes)), oval = flatOval();
    const base = measureTurn(sim, oval, false, 2.5, false);
    const aided = measureTurn(sim, oval, false, 2.5, true);
    expect(base.reasons).toEqual(["speed"]);
    expect(base.fullThrottleShare).toBe(1);
    expect(base.endCharge).toBe(1);
    expect(aided.reasons).toEqual([]);
    expect(aided.blocks).toHaveLength(8);
    expect(aided.endCharge).toBeLessThan(base.endCharge);
    expect(aided.minKmh).toBeGreaterThan(249);
    expect(aided.g).toBeCloseTo(aided.geometryG, 2);
  });
});
