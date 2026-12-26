import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { validateReference, hashRecord } from "./library.mjs";
import { compare, experiment } from "./compare.mjs";
import { readLibrary, validateHistory, verifier } from "./verify.mjs";
import { report } from "./report.mjs";

// Small invented numbers for arithmetic tests only. These are never read by
// the measurement CLI, selected as a calibration or written to the library.
const pending = JSON.parse(readFileSync(new URL("../../physics/references/rf2-v1.json", import.meta.url)));
function fixture() {
  const input = { id: "turn-01", kind: "steer", entryKmh: 100, rampS: .1, durationS: 1.5,
    roadWheelDeg: 2, throttle01: 0 };
  const group = target => ({
    condition: { gear: 2, rateHz: 50, assists: "off", wing: "closed", compound: "medium",
      profile: "straight-level", trackC: 26, fuelL: 17, surface: "dry", setup: "default",
      steering: { basis: "garage-lock-and-range", lockDeg: 20, rangeDeg: 400 } },
    uncertainty: { yawMeanDegS: .1, leftMeanG: .05, leftPeak200msG: .05,
      compressionP2pMm: .5, steeringShaftMeanNm: .1, forceCommandPeak: .05 },
    trials: [1, 2, 3].map(trial => ({
      trial, entryKmh: 100, rampS: .1, pedal01: 0, steer01: -.1, maxGapMs: 20,
      values: { yawMeanDegS: target + (trial - 2) * .15, leftMeanG: 1, leftPeak200msG: 1.2,
        steeringShaftMeanNm: 6, forceCommandPeak: .5, compressionP2pMm: 25 },
    })),
  });
  return validateReference({ ...structuredClone(pending), edition: 2, status: "measured",
    cases: [{ input, development: group(20), holdout: group(21) }] });
}
function sample(r, yaw, mark) {
  return { revision: mark.repeat(40), kernel: mark.repeat(64), road: "e".repeat(64),
    protocol: hashRecord(r.cases.map(c => c.input)),
    cases: [{ id: "turn-01", gear: 2, entryKmh: 100, rpm: 6000, commands: "b".repeat(64),
      states: mark.repeat(64), value: { yawMeanDegS: yaw, leftMeanG: 1, leftPeak200msG: 1.2,
        roadWheelMeanDeg: 2, endKmh: 91, ffbMeanNm: 8, ffbPeakAbsNm: 9,
        verticalP2pG: .4, compressionRiseMm: 16, compressionP2pMm: 15 } }],
  };
}

test("both error signs, physical units and both gain baselines survive a rejected iteration", () => {
  const r = fixture(), h = [];
  function record(value, mark, disposition) {
    h.push(experiment(r, verifier, h, sample(r, value, mark), disposition));
    return h.at(-1);
  }
  record(16, "1", "baseline");
  record(18, "2", "accepted");
  const fail = record(25, "3", "rejected");
  assert.equal(fail.comparison.result, "reject");
  assert.equal(fail.comparison.pairs[0].development.error, 5);
  assert.equal(fail.comparison.pairs[0].holdout.vsAccepted, -1);
  const good = record(19, "4", "accepted");
  assert.equal(good.priorAccepted, h[1].sample.revision);
  assert.equal(good.previous, hashRecord(fail));
  assert.deepEqual(good.comparison.ranked, [["turn-01", "yawMeanDegS"]]);
  const first = good.comparison.pairs[0];
  assert.equal(first.unit, "deg/s");
  assert.deepEqual(first.development, { n: 3, low: 19.85, mid: 20, high: 20.15,
    noise: .25, error: -1, vsAccepted: 1, vsOriginal: 3 });
  assert.equal(first.holdout.error, -2);
  assert.match(report(good), /Zandvoort holdout/);
  assert.match(report(good), /different signal/);
  assert.equal(good.comparison.pairs.length, 3);
  assert.equal(good.comparison.excluded.length, 6);
  assert.deepEqual(validateHistory(r, structuredClone(h)), h);
  const forged = structuredClone(h);
  forged[1].comparison.pairs[0].development.noise = 1;
  assert.throws(() => validateHistory(r, forged));
  assert.throws(() => validateHistory(r, [h[0], h[1], h[3]]));
  assert.throws(() => experiment(r, "b".repeat(64), h, h[0].sample));
  assert.throws(() => experiment(r, verifier, h, sample(r, 12, "1")), /Same binary/);
  assert.throws(() => experiment(r, verifier, h, sample(r, 10, "5"), "accepted"));
});

test("a track-specific win cannot hide a held-out regression or contradictory sign", () => {
  const r = fixture(), s = sample(r, 21, "1");
  const a = compare(r, s, s, sample(r, 20, "2"));
  assert.equal(a.pairs[0].development.vsAccepted, 1);
  assert.equal(a.pairs[0].holdout.vsAccepted, -1);
  assert.equal(a.result, "reject");
  assert.deepEqual(compare(r, s, s, sample(r, 20.5, "3")).ranked, []);
  r.cases[0].holdout.trials[2].values.yawMeanDegS = 25;
  const noisy = compare(r, s, s, sample(r, 19, "4"));
  assert.equal(noisy.pairs[0].holdout.noise, 4);
  assert.deepEqual(noisy.ranked, []);
  assert.equal(noisy.result, "no confirmed gain");
});

test("drop mismatched controls, labels, raw data, bad gaps and incomplete repeats", () => {
  for (const breakIt of [
    r => { r.source.player = "other"; }, r => { r.source.plugin = "unknown"; },
    r => { r.cases[0].input.path = "other"; }, r => { r.cases[0].input.roadWheelDeg = "2"; },
    (r, g) => { g.trials.pop(); }, (r, g) => { g.trials[0].series = [0, 1]; },
    (r, g) => { g.condition.assists = "on"; }, (r, g) => { g.condition.rateHz = 0; },
    (r, g) => { g.trials[0].steer01 = .1; }, (r, g) => { g.trials[0].maxGapMs = 42; },
    (r, g) => { g.trials[1].trial = 1; }, (r, g) => { g.trials[0].values.leftMeanG = NaN; },
    (r, g) => { g.trials[0].values.yawMeanDegS = -10; },
    (r, g) => { g.condition.steering = null; }, (r, g) => { delete g.trials[0].values.leftMeanG; },
    (r, g) => { g.condition.fuelL += 10; }, r => { r.cases[0].holdout = null; },
  ]) {
    const r = fixture();
    breakIt(r, r.cases[0].holdout);
    assert.throws(() => validateReference(r));
  }
  const r = fixture(), s = sample(r, 18, "5");
  const bad = structuredClone(s);
  bad.cases[0].gear++;
  assert.throws(() => compare(r, s, s, bad));
  assert.throws(() => compare(r, s, s, { ...s, driver: "other" }));
});

test("reject a stopping distance inconsistent with elapsed time or speed crossings", () => {
  const r = fixture();
  const c = r.cases[0];
  c.input = { id: "stop-01", kind: "brake", entryKmh: 180, exitKmh: 80, brake01: .4, rampS: .1 };
  for (const g of [c.development, c.holdout]) {
    g.condition.steering = null;
    g.uncertainty = { distanceM: 1, timeS: .02, decelMeanG: .02, decelPeak200msG: .04 };
    for (const t of g.trials) Object.assign(t, { entryKmh: 180, pedal01: .4, steer01: 0,
      values: { distanceM: 70, timeS: 2, decelMeanG: 100 / (7.2 * 9.81), decelPeak200msG: 1.6 } });
  }
  validateReference(r);
  const v = c.holdout.trials[2].values;
  v.distanceM = 120;
  assert.throws(() => validateReference(r));
  v.distanceM = 70; v.decelMeanG = 1;
  assert.throws(() => validateReference(r));
});

test("version one contains a real Apex baseline only. An explicit comparison fails while pending", () => {
  validateReference(pending);
  assert.equal(pending.status, "pending");
  const { reference, history } = readLibrary();
  if (reference.status === "pending") {
    assert.equal(history[0].sample.cases.length, 7);
    assert.equal(history[0].comparison.result, "pending");
    assert.equal(history[0].comparison.pairs.length, 0);
    assert.throws(() => experiment(pending, verifier, history, history[0].sample, "accepted"));
    const proc = spawnSync(process.execPath, [fileURLToPath(new URL("./verify.mjs", import.meta.url)),
      "--require-reference"], { encoding: "utf8" });
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /Calibration pending/);
  }
});
