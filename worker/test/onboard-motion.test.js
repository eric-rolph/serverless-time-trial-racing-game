import { describe, expect, it } from "vitest";
import { heldRim, headLean, headLook, rimDeg, steadyRim, thumbRest, wheelForBend } from "../public/js/onboard-motion.js";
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

  it("let the thumbs lie still and settle a millimetre or two every few seconds, each at its own moment", () => {
    for (const side of [1, -1]) {
      let still = 0, n = 0, most = 0, step = 0, before = thumbRest(0, side);
      for (let t = 0.02; t < 120; t += 0.02, n++) {
        const now = thumbRest(t, side), d = Math.abs(now - before) * 50; // mm at the tip
        if (d < 1e-6) still++;
        step = Math.max(step, d); most = Math.max(most, Math.abs(now) * 50); before = now;
      }
      expect(still / n).toBeGreaterThan(0.9);
      expect(most).toBeGreaterThan(0.5);
      expect(most).toBeLessThan(1.6);
      expect(step).toBeLessThan(0.4); // no jump
    }
    expect(thumbRest(40, 1)).not.toBeCloseTo(thumbRest(40, -1), 4);
  });


  const run = (over, seconds = 1.2) => {
    const feel = new CockpitFeel(), wheels = Array.from({ length: 4 }, () => ({ compression: 0.04, slip_angle: 0, slip_ratio: 0 }));
    let out;
    for (let i = 0; i < seconds * 60; i++) out = feel.step({ dtSec: 1 / 60, quat: { x: 0, y: 0, z: 0, w: 1 }, wheels, speed: 45, steer: 0, latG: 0, lonG: 0, gear: 4, rackNm: 0, headMotion: 1, stableView: false, apexCurv: 0, ...over });
    return out;
  };
  it("tilt the head into the corner and look there before the hands turn", () => {
    const speed = 24, left = run({ speed, steer: 0.2, latG: 2, apexCurv: 0.02 }), before = run({ speed, apexCurv: 0.02 }), right = run({ speed, steer: -0.2, latG: -2, apexCurv: -0.02 });
    expect(left.eyeRoll * DEG).toBeGreaterThan(0.4); // + = head to the left
    expect(left.eyeRoll * DEG).toBeLessThan(1); // the horizon stays the horizon, also in the rawest seat
    expect(left.eyeYaw * DEG).toBeGreaterThan(1.2); // the exit of a slow bend comes into the picture
    expect(left.eyeYaw * DEG).toBeLessThan(2.6);
    expect(right.eyeRoll).toBeCloseTo(-left.eyeRoll, 3);
    expect(before.eyeYaw * DEG).toBeGreaterThan(1.2);
    expect(Math.abs(before.eyeRoll * DEG)).toBeLessThan(0.5);
  });
  it("keep the world calm when the car changes direction at speed", () => {
    const wheels = Array.from({ length: 4 }, () => ({ compression: 0.04, slip_angle: 0, slip_ratio: 0 })), spread = a => (Math.max(...a) - Math.min(...a));
    // speed (m/s), wheel (share of full), times a second: a lane change, fast esses, small corrections, a chicane
    for (const [speed, wheel, often, g, roll, yaw] of [[70, 0.058, 0.7, 3.2, 1.6, 0.01], [61, 0.11, 0.45, 3.4, 1.7, 0.01], [46, 0.15, 0.3, 3, 1.7, 0.01], [78, 0.022, 1.5, 1.5, 0.6, 0.01], [33, 0.267, 0.4, 2.2, 1.6, 5]]) {
      const feel = new CockpitFeel(), tilt = [], look = []; let most = 0;
      for (let i = 0; i < 720; i++) {
        const now = Math.sin(2 * Math.PI * often * i / 60), load = g * now;
        const o = feel.step({ dtSec: 1 / 60, quat: { x: 0, y: 0, z: 0, w: 1 }, wheels, speed, steer: wheel * now, latG: load, lonG: 0, gear: 6, rackNm: 0, headMotion: 1, stableView: false, apexCurv: load * 9.81 / speed / speed });
        if (i > 240) { most = Math.max(most, Math.abs(o.eyeRoll * DEG - tilt.at(-1)) * 60 || 0); tilt.push(o.eyeRoll * DEG); look.push(o.eyeYaw * DEG); }
      }
      expect(spread(tilt)).toBeLessThan(roll);
      expect(spread(look)).toBeLessThan(yaw); // in a left-right above 160 km/h wheel, mirrors and halo stand still in the picture
      expect(most).toBeLessThan(8); // deg/s
    }
    const calm = run({ steer: 0.2, latG: 2, apexCurv: 0.02, stableView: true });
    expect(Math.abs(calm.eyeRoll) + Math.abs(calm.eyeYaw)).toBeLessThan(1e-6);
  });
});

describe("the drawn wheel under a thumb", () => {
  it("does not shake with the tremor of a stick and turns no faster than hands", () => {
    const state = [0, 0, -1], seen = [];
    for (let k = 0; k < 240; k++) {
      const t = k / 60, stick = t < 1 ? 0 : 0.35;
      seen.push(steadyRim(state, stick + (t < 1 ? 0 : 0.05 * Math.sin(k * 2.1)), t));
    }
    const late = seen.slice(150);
    expect(Math.max(...late) - Math.min(...late)).toBeLessThan(0.012);
    expect(Math.max(...seen.map((a, i) => (i ? Math.abs(a - seen[i - 1]) : 0)))).toBeLessThan(12.5 / 60);
    expect(seen.at(-1)).toBeCloseTo(0.35, 1);
  });
});
