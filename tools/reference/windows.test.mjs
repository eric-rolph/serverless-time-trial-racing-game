import test from "node:test";
import assert from "node:assert/strict";
import { observe } from "./windows.mjs";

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
