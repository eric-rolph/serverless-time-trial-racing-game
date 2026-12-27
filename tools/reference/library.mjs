// Portable measurements only. No identifiers, arbitrary labels or time series.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const sha = bytes => createHash("sha256").update(bytes).digest("hex");
export const hashRecord = record => sha(JSON.stringify(canonical(record)));
function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === "object") {
    return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])]));
  }
  return x;
}
export function keys(x, required, optional = []) {
  assert(x && typeof x === "object" && !Array.isArray(x), "Expected a record");
  for (const key of required) assert(Object.hasOwn(x, key), "Missing " + key);
  for (const key of Object.keys(x)) assert(required.includes(key) || optional.includes(key), "Unexpected field");
}
export function number(x, lo, hi, label) {
  assert(Number.isFinite(x) && x >= lo && x <= hi, "Invalid " + label);
  return x;
}
function integer(x, lo, hi) {
  assert(Number.isSafeInteger(x), "Integer required");
  return number(x, lo, hi, "integer");
}
export function choice(x, list) {
  assert(list.includes(x), "Value outside approved set");
  return x;
}
export function digest(x, length = 64) {
  assert(typeof x === "string" && x.length === length && /^[0-9a-f]+$/.test(x), "Invalid digest");
  return x;
}
export function median(a) {
  assert(a.length);
  const s = a.slice().sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2;
}

// Bounds keep malformed measurements out. Resolution floors protect the
// ranking from tiny differences, even when the reference repeats agree.
export const CHANNELS = Object.freeze({
  yawMeanDegS: ["steering", "deg/s", -180, 180, .25],
  leftMeanG: ["cornering", "g", -10, 10, .025],
  leftPeak200msG: ["cornering", "g", -10, 10, .05],
  distanceM: ["braking", "m", 1, 1000, 1],
  timeS: ["braking", "s", .1, 30, .04],
  decelMeanG: ["braking", "g", 0, 10, .04],
  decelPeak200msG: ["braking", "g", 0, 12, .1],
  compressionRiseMm: ["suspension", "mm", -20, 300, 1.5],
  compressionP2pMm: ["suspension", "mm", 0, 350, 2],
  verticalP2pG: ["ride", "g", 0, 50, .10],
  steeringShaftMeanNm: ["steering shaft", "Nm", -500, 500, .5],
  steeringShaftPeakAbsNm: ["steering shaft", "Nm", 0, 500, 1],
  forceCommandPeak: ["device command", "fraction", 0, 2, .05],
});
export const UNPAIRED = new Set(["steeringShaftMeanNm", "steeringShaftPeakAbsNm", "forceCommandPeak"]);
const SI = ["yawMeanDegS", "leftMeanG", "leftPeak200msG"];
const BI = ["distanceM", "timeS", "decelMeanG", "decelPeak200msG"];
const COMMON = ["compressionRiseMm", "compressionP2pMm", "verticalP2pG", ...UNPAIRED];
const routes = ["development", "holdout"];
const supported = {
  sim: "rFactor 2", vehicle: "FISI 2012", version: "2.25",
  plugin: "3.7.15.1", extractor: "rf2-study-v2",
};
const tracks = {
  development: { circuit: "Portland 2019", version: "1.10" },
  holdout: { circuit: "Zandvoort 2020", version: "2.62" },
};

// An optional preparation, always included in the protocol digest. A target
// just above the threshold gives a resolved crossing early in this pedal ramp.
export function checkApproach(input) {
  if (!Object.hasOwn(input, "approach")) return;
  assert(input.approach === "third-115" && input.kind === "brake" && input.entryKmh === 115 &&
    input.exitKmh === 65 && input.brake01 === .25 && input.rampS === .12, "Invalid brake approach");
}

function verifyInput(x) {
  const turn = x?.kind === "steer";
  keys(x, ["id", "kind", "entryKmh", "rampS", ...(turn
    ? ["roadWheelDeg", "throttle01", "durationS"] : ["brake01", "exitKmh"])], turn ? [] : ["approach"]);
  checkApproach(x);
  choice(x.kind, ["steer", "brake"]);
  assert(typeof x.id === "string" && /^(turn|stop)-[0-9]{2}$/.test(x.id));
  assert.equal(x.id.startsWith("turn"), turn);
  number(x.entryKmh, 50, 220, "entry speed");
  number(x.rampS, 0, 1, "input rise time");
  if (turn) {
    number(x.roadWheelDeg, -6, 6, "road wheel angle");
    assert(Math.abs(x.roadWheelDeg) >= .15);
    number(x.throttle01, 0, 1, "throttle");
    number(x.durationS, Math.max(.75, x.rampS + .5), 3, "turn duration");
  } else {
    number(x.brake01, .1, 1, "braking");
    number(x.exitKmh, 30, x.entryKmh - 25, "exit speed");
  }
}

export const BRAKE_WINDOW = Object.freeze(["brakeLeadS", "brakeAtEntry01", "brakeIntegral200msS"]);

export function validateObservation(o, input, stopTimeS) {
  const turn = input.kind === "steer";
  const travel = ["frontRollMm", "rearRollMm", "pitchMm"];
  keys(o, ["endKmh", "meanKmh", ...(turn ? ["peakSpeedKmh", "minDeg", "maxDeg", "rmsErrorDeg"] : BRAKE_WINDOW)],
    travel);
  number(o.endKmh, 5, 400, "end speed");
  number(o.meanKmh, 5, 400, "mean speed");
  if (turn) {
    number(o.peakSpeedKmh, 5, 400, "speed at peak lateral acceleration");
    number(o.minDeg, input.roadWheelDeg - .075, input.roadWheelDeg + .075, "held steering");
    number(o.maxDeg, o.minDeg, input.roadWheelDeg + .075, "held steering");
    const maxError = Math.max(Math.abs(o.minDeg - input.roadWheelDeg), Math.abs(o.maxDeg - input.roadWheelDeg));
    number(o.rmsErrorDeg, 0, Math.min(.035, maxError + 1e-5), "held steering RMS error");
  } else {
    assert(Math.abs(o.endKmh - input.exitKmh) <= .75, "Exit crossing mismatch");
    number(stopTimeS, .2, 30, "brake window coverage");
    number(o.brakeLeadS, 0, 30 - stopTimeS + 1e-6, "brake lead");
    number(o.brakeAtEntry01, 0, 1, "brake at entry");
    number(o.brakeIntegral200msS, 0, .2, "200 ms pedal integral");
    assert(o.brakeIntegral200msS > 0, "No brake input after the crossing");
  }
  if (travel.some(name => name in o))
    for (const name of travel) number(o[name], -400, 400, "travel");
}

function checkBrakeState(b) {
  keys(b, ["stint", "application", "rotorC", "rawThrottleMax01", "filteredThrottleMax01", "clutchMax01"]);
  integer(b.stint, 1, 9999);
  assert.equal(b.application, 1, "Only the first test application after an independent approach");
  assert(Array.isArray(b.rotorC) && b.rotorC.length === 4, "Four entry rotor temperatures required");
  for (const t of b.rotorC) number(t, 1, 1200, "rotor temperature");
  number(b.rawThrottleMax01, 0, .003, "raw throttle during braking");
  number(b.filteredThrottleMax01, 0, .04, "filtered throttle during braking");
  number(b.clutchMax01, 0, .02, "clutch during braking");
}

function checkBrakeRepeats(trials) {
  // One reading per fresh stint. The development and holdout samples
  // together must fit the same per-corner window, including the extremes.
  const starts = trials.map(t => t.brakeState);
  assert.equal(new Set(starts.map(b => b.stint)).size, starts.length, "Reused approach");
  for (let i = 0; i < 4; i++) {
    const temp = starts.map(b => b.rotorC[i]);
    assert(Math.max(...temp) - Math.min(...temp) <= 10, "Different rotor temperatures across brake trials");
  }
}

function validateGroup(group, input, trialNumbers) {
  keys(group, ["condition", "trials", "uncertainty"]);
  const c = group.condition;
  keys(c, ["surface", "setup", "compound", "assists", "gear", "wing", "rateHz",
    "trackC", "fuelL", "steering", "profile"]);
  choice(c.surface, ["dry"]); choice(c.setup, ["default"]);
  choice(c.compound, ["medium", "soft", "hard", "super-soft", "default-slick"]);
  choice(c.assists, ["off", "auto-clutch-only"]);
  choice(c.wing, ["closed"]); choice(c.profile, ["straight-level"]);
  integer(c.gear, 1, 8);
  assert.equal(c.rateHz, 50, "Use the telemetry clock, not the force callback");
  number(c.trackC, 0, 65, "surface temperature");
  number(c.fuelL, 0, 220, "fuel");
  const turn = input.kind === "steer";
  if (turn) {
    keys(c.steering, ["basis", "lockDeg", "rangeDeg"]);
    choice(c.steering.basis, ["garage-lock-and-range"]);
    number(c.steering.lockDeg, 4, 45, "verified steering lock");
    number(c.steering.rangeDeg, 90, 1440, "wheel range");
  } else assert.equal(c.steering, null);
  assert(Array.isArray(group.trials) && group.trials.length >= 3 && group.trials.length <= 12,
    "Need 3 to 12 independent repetitions, including on the holdout");
  const primary = turn ? SI : BI;
  keys(group.uncertainty, primary, COMMON);
  const names = Object.keys(group.uncertainty);
  for (const name of names) {
    const [, , lo, hi] = CHANNELS[name];
    number(group.uncertainty[name], 0, hi - lo, "absolute uncertainty");
  }

  for (const r of group.trials) {
    keys(r, ["trial", "entryKmh", "rampS", "pedal01", "steer01", "maxGapMs", "values", "observation", "rpm",
      ...(turn ? [] : ["brakeState"])]);
    if (!turn) checkBrakeState(r.brakeState);
    integer(r.trial, 1, 9999);
    assert(!trialNumbers.has(r.trial), "Trial numbers must be unique across both tracks and cases");
    trialNumbers.add(r.trial);
    number(r.rpm, 500, 25000, "entry rpm");
    validateObservation(r.observation, input, r.values.timeS);
    number(r.entryKmh, input.entryKmh - .5, input.entryKmh + .5, "measured speed");
    number(r.rampS, Math.max(0, input.rampS - .04), input.rampS + .04, "measured rise");
    number(r.maxGapMs, 1000 / c.rateHz - .1, 1550 / c.rateHz, "telemetry gap");
    number(r.pedal01, 0, 1, "pedal");
    assert(Math.abs(r.pedal01 - (turn ? input.throttle01 : input.brake01)) <= .02, "Pedal mismatch");
    // Filtered steering is positive right in the source, positive left in Apex.
    number(r.steer01, -1, 1, "steering");
    if (turn) {
      const actual = -r.steer01 * c.steering.lockDeg;
      assert(Math.abs(actual - input.roadWheelDeg) <= .075, "Steer mismatch");
      // A mean over complete plateau samples must be inside the extrema
      // of the full plateau, including the interpolated end points.
      number(actual, r.observation.minDeg - 1e-5, r.observation.maxDeg + 1e-5, "mean outside steering range");
    } else assert(Math.abs(r.steer01) <= .005, "Steering during braking");
    keys(r.values, names);
    for (const name of names) {
      const [, , lo, hi] = CHANNELS[name];
      number(r.values[name], lo, hi, name);
    }
    if (turn) {
      assert(r.values.yawMeanDegS * input.roadWheelDeg > 0 && r.values.leftMeanG * input.roadWheelDeg > 0,
        "Mismatched handedness");
    } else {
      const a = (input.entryKmh - input.exitKmh) / (3.6 * 9.81 * r.values.timeS);
      assert(Math.abs(a - r.values.decelMeanG) < .015, "Speed crossings do not match measured deceleration");
      const avg = r.values.distanceM / r.values.timeS * 3.6;
      assert(avg >= input.exitKmh && avg <= input.entryKmh, "Distance incompatible with speed interval");
    }
  }
}

export function validateReference(r) {
  keys(r, ["schema", "edition", "status", "source", "tracks", "cases"]);
  assert.equal(r.schema, r.edition === 1 ? 1 : 3);
  integer(r.edition, 1, 9999);
  keys(r.source, [...Object.keys(supported), "build"]);
  integer(r.source.build, 1, 1e9);
  assert.deepEqual(r.source, { ...supported, build: r.source.build,
    extractor: r.edition === 1 ? "rf2-session-v1" : supported.extractor });
  assert.deepEqual(r.tracks, r.edition === 1 ? tracks : {
    development: { ...tracks.development, layout: "Portland Full Course" },
    holdout: { ...tracks.holdout, layout: "Zandvoort 2021" },
  });
  choice(r.status, ["pending", "measured"]);
  assert(Array.isArray(r.cases) && r.cases.length <= 24, "Too many cases");
  assert.equal(r.status === "measured", r.cases.length > 0, "Empty or unlabelled reference");
  if (r.edition === 1) assert.equal(r.status, "pending");
  const ids = new Set(), trialNumbers = new Set();
  for (const c of r.cases) {
    keys(c, ["input", ...routes]); verifyInput(c.input);
    assert(!ids.has(c.input.id)); ids.add(c.input.id);
    for (const route of routes) validateGroup(c[route], c.input, trialNumbers);
    const a = c.development.condition, b = c.holdout.condition;
    if (c.input.kind === "brake") {
      checkBrakeRepeats([...c.development.trials, ...c.holdout.trials]);
      if (c.input.approach === "third-115") assert.equal(a.gear, 3, "Reference approach requires third gear");
    }
    for (const key of ["gear", "compound", "steering", "assists", "wing"]) assert.deepEqual(a[key], b[key]);
    assert(Math.abs(median(c.development.trials.map(r => r.rpm)) - median(c.holdout.trials.map(r => r.rpm))) <= 350,
      "Different engine speed between tracks");
    assert(Math.abs(a.fuelL - b.fuelL) <= 3 && Math.abs(a.trackC - b.trackC) <= 6,
      "Holdout conditions differ");
    assert.deepEqual(Object.keys(c.development.uncertainty).sort(), Object.keys(c.holdout.uncertainty).sort());
  }
  return r;
}
