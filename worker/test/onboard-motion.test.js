import { describe, expect, it } from "vitest";
import { heldRim, headLean, headLook, rimDeg, steadyRim, thumbAt, wheelForBend } from "../public/js/onboard-motion.js";
import { CockpitFeel } from "../public/js/cockpit-feel.js";

const DEG = 180 / Math.PI;
describe("head and hands of a real driver", () => {
  it("follow the measured lap within a degree", () => {
    for (const [wheel, lean, look] of [[13, 3.1, 2.8], [32, 6.0, 6.6], [62, 7.0, 8.5]]) {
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

  it("turn the drawn wheel of a recorded lap without the steps of the recording", () => {
    // The house driver's lap: a slow turn-in with a saw of 12 degrees every 0.1 s on top
    const state = [0, 0, 0], raw = (t) => (-40 * Math.min(1, t / 1.2) + ((t * 10) % 1) * 12 - 6) / DEG;
    let last = 0, swing = 0;
    for (let k = 1; k <= 144; k++) {
      const t = k / 48, now = steadyRim(state, raw(t), t), step = now - last;
      if (t > 1.8) { swing = Math.max(swing, Math.abs(now * DEG + 40)); }
      expect(Math.abs(step) * 48 * DEG).toBeLessThan(721); // never faster than hands
      last = now;
    }
    expect(swing).toBeLessThan(1.5); // the recording swings by 6 either way
    // Standing still it stays; after a seek it is on the recording at once
    expect(steadyRim(state, 0.5, 3)).toBe(last);
    expect(steadyRim(state, 0.5, 9)).toBe(0.5);
    expect(steadyRim(state, -0.3, 8)).toBe(-0.3);
  });

  it("let the thumbs wander a few millimetres and reach for a button every few seconds", () => {
    for (const side of [1, -1]) {
      const out = [0, 0], mm = [], reach = [];
      for (let t = 0; t < 120; t += 0.02) { thumbAt(t, side, out); mm.push(out[0] * 50 - 14 * out[1]); reach.push(out[1]); }
      const rms = Math.sqrt(mm.reduce((a, x) => a + x * x, 0) / mm.length), times = reach.filter((x, i) => i && x > 0.7 && reach[i - 1] <= 0.7).length;
      expect(rms).toBeGreaterThan(3.5); expect(rms).toBeLessThan(5.5);
      expect(120 / times).toBeGreaterThan(2); expect(120 / times).toBeLessThan(4);
      expect(Math.max(...mm.slice(1).map((x, i) => Math.abs(x - mm[i])))).toBeLessThan(0.8); // no jerk from picture to picture
    }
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
    expect(left.eyeYaw * DEG).toBeGreaterThan(5);
    expect(right.eyeRoll).toBeCloseTo(-left.eyeRoll, 3);
    expect(before.eyeYaw * DEG).toBeGreaterThan(3);
    expect(Math.abs(before.eyeRoll * DEG)).toBeLessThan(0.5);
    const calm = run({ steer: 0.2, latG: 2, apexCurv: 0.02, stableView: true });
    expect(Math.abs(calm.eyeRoll) + Math.abs(calm.eyeYaw)).toBeLessThan(1e-6);
  });
});
