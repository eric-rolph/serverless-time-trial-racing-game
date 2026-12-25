import { describe, expect, it } from "vitest";
import { heldRim, headLean, headLook, rimDeg, wheelForBend } from "../public/js/onboard-motion.js";
import { CockpitFeel } from "../public/js/cockpit-feel.js";

const DEG = 180 / Math.PI;
describe("head and hands of a real driver", () => {
  it("follow the measured lap within a degree", () => {
    for (const [wheel, lean, look] of [[13, 3.1, 3.6], [32, 5.4, 7.3], [62, 7.0, 10.7]]) {
      expect(Math.abs(headLean(wheel) * DEG - lean)).toBeLessThan(0.6);
      expect(Math.abs(headLook(wheel) * DEG - look)).toBeLessThan(0.6);
      expect(headLean(-wheel)).toBeCloseTo(-headLean(wheel), 9);
    }
  });

  it("keep both hands on the wheel in a hairpin, and a real wheel one to one", () => {
    expect(wheelForBend(1 / 22)).toBeGreaterThan(60);
    expect(wheelForBend(1 / 22)).toBeLessThan(85);
    expect(rimDeg(0.5, "wheel", 390)).toBe(195);
    let before = -1e9;
    for (let x = -1; x <= 1.0001; x += 0.01) {
      const deg = heldRim(x);
      expect(deg).toBeGreaterThan(before); // always turns on, never jumps
      if (before > -1e9) expect(deg - before).toBeLessThan(2.3);
      expect(Math.abs(deg)).toBeLessThan(95); // with a kick of the rack still under 98, where the drawn hands change their grip
      before = deg;
    }
    for (const d of ["keyboard", "pad", "touch"]) expect(rimDeg(-0.2, d, 390)).toBe(heldRim(-0.2));
  });

  const run = (over, seconds = 1.2) => {
    const feel = new CockpitFeel(), wheels = Array.from({ length: 4 }, () => ({ compression: 0.04, slip_angle: 0, slip_ratio: 0 }));
    let out;
    for (let i = 0; i < seconds * 60; i++) out = feel.step({ dtSec: 1 / 60, quat: { x: 0, y: 0, z: 0, w: 1 }, wheels, speed: 45, steer: 0, latG: 0, lonG: 0, gear: 4, rackNm: 0, headMotion: 1, stableView: false, apexCurv: 0, ...over });
    return out;
  };
  it("tilt the head into the corner and look there before the hands turn", () => {
    const left = run({ steer: 0.2, latG: 2, apexCurv: 0.02 }), before = run({ apexCurv: 0.02 }), right = run({ steer: -0.2, latG: -2, apexCurv: -0.02 });
    expect(left.eyeRoll * DEG).toBeGreaterThan(4); // + = head to the left
    expect(left.eyeYaw * DEG).toBeGreaterThan(6);
    expect(right.eyeRoll).toBeCloseTo(-left.eyeRoll, 3);
    expect(before.eyeYaw * DEG).toBeGreaterThan(3);
    expect(Math.abs(before.eyeRoll * DEG)).toBeLessThan(0.5);
    const calm = run({ steer: 0.2, latG: 2, apexCurv: 0.02, stableView: true });
    expect(Math.abs(calm.eyeRoll) + Math.abs(calm.eyeYaw)).toBeLessThan(1e-6);
  });
});
