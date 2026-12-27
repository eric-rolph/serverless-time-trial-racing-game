import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { validateReference, hashRecord } from "./library.mjs";
import { compare, experiment, scenarios, errors } from "./compare.mjs";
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
      trial: target === 20 ? trial : trial + 3, entryKmh: 100, rpm: 7725,
      observation: { endKmh: 90, meanKmh: 92, peakSpeedKmh: 97, minDeg: 2, maxDeg: 2, rmsErrorDeg: 0 }, rampS: .1, pedal01: 0, steer01: -.1, maxGapMs: 20,
      values: { yawMeanDegS: target + (trial - 2) * .15, leftMeanG: 1, leftPeak200msG: 1.2,
        steeringShaftMeanNm: 6, forceCommandPeak: .5, compressionP2pMm: 25 },
    })),
  });
  const tracks = structuredClone(pending.tracks);
  tracks.development.layout = "Portland Full Course";
  tracks.holdout.layout = "Zandvoort 2021";
  return validateReference({ ...structuredClone(pending), edition: 2, schema: 3, status: "measured", tracks,
    source: { ...pending.source, extractor: "rf2-study-v2" },
    cases: [{ input, development: group(20), holdout: group(21) }] });
}
function sample(r, yaw, mark) {
  const base = JSON.parse(readFileSync(new URL("../../physics/references/rf2-v1/0001.json", import.meta.url))).sample;
  for (const [i, row] of base.cases.entries()) {
    const c = scenarios(r)[i];
    if (c.kind === "steer") {
      row.observation = { endKmh: row.value.endKmh, meanKmh: row.value.endKmh, peakSpeedKmh: c.entryKmh,
        minDeg: row.value.roadWheelMeanDeg, maxDeg: row.value.roadWheelMeanDeg, rmsErrorDeg: Math.abs(row.value.roadWheelMeanDeg - c.roadWheelDeg) };
    }
    if (c.kind === "brake") row.observation = { endKmh: c.exitKmh, meanKmh: 91,
      brakeLeadS: .04, brakeAtEntry01: .4 * c.brake01, brakeIntegral200msS: .182 * c.brake01 };
  }
  return { revision: mark.repeat(40), kernel: mark.repeat(64), road: "e".repeat(64),
    protocol: hashRecord(scenarios(r)),
    cases: [...base.cases, { id: "turn-01", gear: 3, entryKmh: 100, rpm: 6000,
      observation: { endKmh: 91, meanKmh: 92, peakSpeedKmh: 97, minDeg: 2, maxDeg: 2, rmsErrorDeg: 0 }, commands: "b".repeat(64),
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
    noise: .25, error: -1, vsAccepted: 1, vsOriginal: 3, worstVsAccepted: 1, worstVsOriginal: 3 });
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
  const noisy = compare(r, s, s, sample(r, 19.5, "4"));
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
    (r, g) => { g.trials[0].steer01 = .1; },
    (r, g) => { g.trials[0].steer01 = -.099; },
    (r, g) => { g.condition.rateHz = 400; },
    (r, g) => { g.trials[0].observation.minDeg = 1.82; }, (r, g) => { g.trials[0].maxGapMs = 42; },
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
  bad.cases.at(-1).gear++;
  assert.throws(() => compare(r, s, s, bad));
  assert.throws(() => compare(r, s, s, { ...s, driver: "other" }));
});

function stopFixture() {
  const r = fixture();
  const c = r.cases[0];
  c.input = { id: "stop-01", kind: "brake", entryKmh: 180, exitKmh: 80, brake01: .4, rampS: .1 };
  for (const g of [c.development, c.holdout]) {
    g.condition.steering = null;
    g.uncertainty = { distanceM: 1, timeS: .02, decelMeanG: .02, decelPeak200msG: .04 };
    for (const t of g.trials) Object.assign(t, { entryKmh: 180, pedal01: .4, steer01: 0,
      brakeState: { stint: t.trial, application: 1, rotorC: [310, 310, 305, 305],
        rawThrottleMax01: 0, filteredThrottleMax01: .02, clutchMax01: 0 },
      observation: { endKmh: 80, meanKmh: 95,
        brakeLeadS: .04, brakeAtEntry01: .16, brakeIntegral200msS: .0728 },
      values: { distanceM: 70, timeS: 2, decelMeanG: 100 / (7.2 * 9.81), decelPeak200msG: 1.6 } });
  }
  return validateReference(r);
}

function stopSample(r, mark, distanceM) {
  const result = sample(r, 0, mark), stop = result.cases.at(-1);
  const trial = r.cases[0].development.trials[0];
  Object.assign(stop, { id: "stop-01", entryKmh: 180.12, observation: { ...trial.observation },
    value: { ...trial.values, distanceM, ffbMeanNm: 1, ffbPeakAbsNm: 2,
      verticalP2pG: .4, compressionRiseMm: 16, compressionP2pMm: 15 } });
  return result;
}

test("a brake group requires six independent approaches with comparable rotor temperatures", () => {
  const state = r => r.cases[0].holdout.trials[2].brakeState;
  for (const change of [
    b => { b.stint = 1; }, b => { b.application = 2; },
    b => { delete b.rotorC; }, b => { b.rotorC.pop(); }, b => { b.rotorC[1] = NaN; },
    b => { b.rotorC[3] = 0; }, b => { b.rotorC[2] += 10.01; }, b => { b.series = []; },
    b => { b.rawThrottleMax01 = .004; }, b => { b.filteredThrottleMax01 = .048; },
    b => { b.clutchMax01 = .05; }, b => { delete b.clutchMax01; },
  ]) {
    const r = stopFixture();
    change(state(r));
    assert.throws(() => validateReference(r));
  }
  const r = stopFixture();
  state(r).rotorC[3] += 10;
  validateReference(r);
  const run = experiment(r, verifier, [], stopSample(r, "2", 75), "baseline");
  assert.match(report(run), /305–315/);
  r.cases[0].development.trials[1].brakeState.rotorC[3] -= .01;
  assert.throws(() => validateReference(r), /rotor temperatures/);
});

test("brake setup, track layout and trial provenance cannot be inferred", () => {
  for (const change of [
    r => { r.tracks.holdout.layout = "Zandvoort 2021 National"; },
    r => { r.cases[0].input.approach = "third-115"; },
    r => { r.cases[0].input.approach = "custom"; },
    r => { delete r.cases[0].development.trials[0].brakeState; },
    r => { r.source.extractor = "rf2-study-v1"; },
  ]) {
    const r = stopFixture();
    change(r);
    assert.throws(() => validateReference(r));
  }
});

test("reject a stopping distance inconsistent with elapsed time or speed crossings", () => {
  const r = stopFixture(), c = r.cases[0];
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
    assert.throws(() => experiment(reference, verifier, history, history[0].sample, "accepted"));
    const proc = spawnSync(process.execPath, [fileURLToPath(new URL("./verify.mjs", import.meta.url)),
      "--require-reference"], { encoding: "utf8" });
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /Calibration pending/);
  }
});

test("a better median alone cannot justify crossing an uncertain target", () => {
  const g = { trials: [69, 70, 71].map(distanceM => ({ values: { distanceM } })),
    uncertainty: { distanceM: 1 } };
  const x = errors(g, "distanceM", 72, 72, 69.5);
  assert.equal(x.vsAccepted, 1.5);
  assert.equal(x.worstVsAccepted, -.5);
  const r = fixture();
  const p = sample(r, 20.5, "1"), q = sample(r, 19.875, "2");
  for (const trial of r.cases[0].holdout.trials) trial.values.yawMeanDegS--;
  const pair = compare(r,p,p,q).pairs[0];
  assert.equal(pair.development.vsAccepted, .375);
  assert.equal(pair.outcome, "unresolved");
});

test("lost speed match blocks a gain even when the same steering angle was held", () => {
  const r = fixture(), p = sample(r, 16, "1"), q = sample(r, 19, "2");
  assert.equal(compare(r,p,p,q).result, "review");
  q.cases.at(-1).observation.meanKmh = 85;
  const analysis = compare(r,p,p,q);
  assert.equal(analysis.result, "reject");
  assert.equal(analysis.pairs[0].matched, false);
  assert.equal(analysis.pairs[2].matched, true);
  assert.equal(analysis.ranked.length, 0);
  assert.equal(analysis.conditions[0].development.gear, 2);
  assert.equal(analysis.conditions[0].development.apex[2].gear, 3);
  q.cases.at(-1).observation.minDeg = 1.8;
  assert.throws(() => compare(r,p,p,q));
});

test("braking observations require a complete, bounded, crossing-aligned window", () => {
  for (const change of [
    o => { delete o.brakeLeadS; }, o => { o.brakeLeadS = -.01; }, o => { o.brakeLeadS = 29; },
    o => { delete o.brakeAtEntry01; }, o => { o.brakeAtEntry01 = NaN; }, o => { o.brakeAtEntry01 = 1.1; },
    o => { delete o.brakeIntegral200msS; }, o => { o.brakeIntegral200msS = 0; },
    o => { o.brakeIntegral200msS = .201; }, o => { o.raw = []; },
  ]) {
    const r = stopFixture(), p = stopSample(r, "1", 75), q = stopSample(r, "2", 70);
    change(q.cases.at(-1).observation);
    assert.throws(() => compare(r, p, p, q));
    change(r.cases[0].holdout.trials[2].observation);
    assert.throws(() => validateReference(r));
  }
  const r = stopFixture(), s = stopSample(r, "1", 75);
  s.cases.at(-1).value.timeS = .199;
  assert.throws(() => compare(r, s, s, s), /coverage/);
  r.cases[0].holdout.trials[0].values.timeS = .199;
  assert.throws(() => validateReference(r), /coverage/);
});

test("losing any brake match blocks a gain even if the distance error disappears", () => {
  const r = stopFixture(), p = stopSample(r, "1", 75);
  const history = [experiment(r, verifier, [], p, "baseline")];
  // 180 km/h is 50 m/s. Half the one-metre floor buys 10 ms, a .04
  // movement on the ramp and .004 fraction-seconds at the .4 target.
  const limits = { brakeLeadS: .01, brakeAtEntry01: .04, brakeIntegral200msS: .004 };
  for (const [key, limit] of Object.entries(limits)) {
    const q = stopSample(r, "2", 70);
    q.cases.at(-1).observation[key] += limit;
    const matched = experiment(r, verifier, history, q, "accepted");
    assert.equal(matched.comparison.result, "review");
    assert.match(report(matched), /Allowed difference/);
    q.cases.at(-1).observation[key] += .00001;
    const result = compare(r, p, p, q);
    assert.equal(result.result, "reject");
    assert(result.pairs.every(x => !x.matched && x.outcome === "regression"));
    assert.throws(() => experiment(r, verifier, history, q, "accepted"));
  }
});

test("a single outlying holdout input excludes the entire stop, including a large gap", () => {
  const r = stopFixture(), p = stopSample(r, "1", 75), q = stopSample(r, "2", 72);
  assert(compare(r, p, p, q).ranked.length);
  r.cases[0].holdout.trials[2].observation.brakeLeadS = .051;
  validateReference(r);
  const result = compare(r, p, p, q);
  assert.equal(result.result, "no confirmed gain");
  assert(result.pairs.every(x => !x.matched && x.outcome === "brake phase mismatch"));
  assert.deepEqual(result.ranked, []);
});
