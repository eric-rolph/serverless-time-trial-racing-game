import test from "node:test";
import assert from "node:assert/strict";
import { brakeWindow, observe } from "./windows.mjs";

function record(sign, rate) {
  const s = { kind: "steer", roadWheelDeg: 2*sign, rampS: .1 };
  const sample = (x, i) => {
    const t = i / rate;
    return { forwardMps: 19, speedKmh: 100 - 10*t, roadWheelDeg: 2*sign * Math.min(1, t/.1),
      compressionMm: [50+x, 55+4*x, 40-x, 45+x], leftG: sign * (t >= .3 && t < .5 ? 1 : .2), yawDegS: 10*sign };
  };
  const pre = Array.from({length:rate/5}, (_,i) => sample(0,i));
  const rows = Array.from({length:rate}, (_,i) => sample(i >= rate*.6 ? 2 : 0, i+1));
  return { s, pre, rows };
}

test("the same per-wheel travel offsets survive a change of sample rate", () => {
  for (const rate of [50,400]) for (const sign of [-1,1]) {
    const { s, pre, rows } = record(sign, rate);
    const v = observe(s, pre, rows, rate);
    assert.deepEqual([v.frontRollMm, v.rearRollMm, v.pitchMm], [6*sign, 4*sign, 5]);
    assert.equal(v.rmsErrorDeg, 0);
    assert.ok(Math.abs(v.peakSpeedKmh - 96) < .11);
    assert.ok(Math.abs(v.meanKmh - 92.5) < .11);
    assert.equal(v.endKmh, 90);
  }
});

test("a momentary opposite command or short measurement cannot masquerade as holding a turn", () => {
  const { s, pre, rows } = record(1, 400);
  rows[240].roadWheelDeg = 1.8;
  rows[241].roadWheelDeg = 2.2;
  const v = observe(s, pre, rows, 400);
  assert.equal(v.minDeg, 1.8);
  assert.equal(v.maxDeg, 2.2);
  assert.ok(v.rmsErrorDeg > .01);
  rows[100].yawDegS = -2;
  assert.throws(() => observe(s, pre, rows, 400));
  assert.throws(() => observe(s, pre, rows.slice(0,190), 400));
});

test("the pedal integral starts at the fractional speed crossing at either sample rate", () => {
  for (const hz of [50, 400]) {
    const entry = { brake01: 0 };
    const pedal = t => .4 * Math.min(1, t / .1);
    const rows = Array.from({ length: hz }, (_, i) => ({ brake01: pedal((i+1)/hz) }));
    for (const t of [0, .001, .031, .04, .1, .16]) {
      // Missing pedal area is a triangle from t to the end of the 100 ms ramp.
      const missing = Math.max(0, .1-t) * (.4-pedal(t)) / 2;
      assert.deepEqual(brakeWindow(entry, rows, t*hz, .5*hz, hz), {
        brakeLeadS: t, brakeAtEntry01: Number(pedal(t).toFixed(6)),
        brakeIntegral200msS: Number((.08-missing).toFixed(6)),
      });
    }
    assert.throws(() => brakeWindow(entry, rows, 1, hz/5, hz), /200 ms/);
    assert.throws(() => brakeWindow(entry, rows, 0, hz+1, hz));
    rows[0].brake01 = NaN;
    assert.throws(() => brakeWindow(entry, rows, .5, hz, hz), /pedal sample/);
  }
});

test("both partial cells count when the integral ends during a ramp", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ brake01: (i+1)/50 }));
  // At 50 Hz from 31 to 231 ms the mean pedal is .131.
  assert.deepEqual(brakeWindow({ brake01: 0 }, rows, 1.55, 20, 50),
    { brakeLeadS: .031, brakeAtEntry01: .031, brakeIntegral200msS: .0262 });
});

test("travel is available only after a full 400 ms of held brake", () => {
  for (const rate of [50, 400]) {
    const { pre, rows } = record(1, rate);
    const held = observe({ kind: "brake", rampS: .6 }, pre, rows, rate);
    assert.equal(held.pitchMm, 5);
    const transient = observe({ kind: "brake", rampS: .6 }, pre, rows.slice(1), rate);
    assert.deepEqual(Object.keys(transient).sort(), ["endKmh", "meanKmh"]);
  }
});
