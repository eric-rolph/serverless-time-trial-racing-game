// Compare only like manoeuvres, in physical units. Torque at the rim, torque
// at the shaft and a normalised force command are different observations.
import assert from "node:assert/strict";
import { BRAKE_WINDOW, CHANNELS, UNPAIRED, validateObservation, keys, median, hashRecord,
  number, digest, choice } from "./library.mjs";
import { DEFAULT_SCENARIOS } from "./apex-probe.mjs";

// Always repeat the stock suite, even if only one reference case is ready.
export const scenarios = reference => [...DEFAULT_SCENARIOS, ...reference.cases.map(c => c.input)];

const unavailable = new Set([...UNPAIRED, "compressionRiseMm", "compressionP2pMm", "verticalP2pG"]);
const extra = ["ffbMeanNm", "ffbPeakAbsNm", "verticalP2pG", "compressionRiseMm", "compressionP2pMm"];
const metrics = {
  steer: ["yawMeanDegS", "leftMeanG", "leftPeak200msG", "roadWheelMeanDeg", "endKmh", ...extra],
  brake: ["distanceM", "timeS", "decelMeanG", "decelPeak200msG", ...extra],
  bump: ["compressionResidual500msMm", "verticalRms500msG", "positiveLoadImpulseNs", ...extra],
};
const round = x => Math.round(x * 1e6) / 1e6 || 0;
const select = (names, obj) => Object.fromEntries(names.map(k => {
  assert(Number.isFinite(obj[k]), "Missing measurement " + k);
  return [k, round(obj[k])];
}));

// Preserve small, reproducible summaries and trajectory fingerprints, never
// raw samples. The input protocol lives in the versioned verifier and library.
export function summarise(probe, reference, revision) {
  assert.equal(probe.hz, 400);
  assert.equal(probe.repeats, 3);
  assert(probe.setup.surface === "stock-v2" && !probe.setup.wet && !probe.setup.wear &&
    probe.setup.compound === "medium" && !probe.setup.boost && !probe.setup.drs &&
    ["wing", "bias", "gearing"].every(k => probe.setup[k] === 0), "Apex setup drift");
  const input = scenarios(reference);
  const result = {
    revision, kernel: probe.kernelSha256, road: probe.trackSha256,
    protocol: hashRecord(input), cases: probe.scenarios.map((s, i) => {
      assert.deepEqual(s.input, input[i]);
      const { entry, applied, proof } = s;
      if (s.kind === "steer") {
        assert(Math.abs(applied.throttle01 - s.input.throttle01) <= 1 / 65535);
        assert(Math.abs(applied.durationS - s.input.durationS) < .00251);
      }
      if (s.kind === "brake") assert(Math.abs(applied.brake01 - s.input.brake01) <= 1 / 65535);
      const value = select(metrics[s.kind], s.metrics);
      const row = { id: s.id, gear: entry.gear, rpm: round(entry.rpm), entryKmh: round(s.metrics.entryKmh),
        commands: proof.commandSha256, states: proof.statesSha256, value };
      if (s.kind === "bump") {
        assert.equal(s.flatControl.proof.commandSha256, row.commands);
        row.control = { states: s.flatControl.proof.statesSha256, value: select(metrics.bump, s.flatControl.metrics) };
      } else {
        assert.equal(proof.trackSha256, probe.trackSha256);
        if (reference.edition > 1) row.observation = s.observation;
      }
      return row;
    }),
  };
  return validateSample(result, reference);
}

export function validateSample(sample, reference) {
  keys(sample, ["revision", "kernel", "road", "protocol", "cases"]);
  digest(sample.revision, 40); digest(sample.kernel); digest(sample.road);
  const inputs = scenarios(reference);
  assert.equal(sample.protocol, hashRecord(inputs), "Different test inputs");
  assert(Array.isArray(sample.cases) && sample.cases.length === inputs.length);
  for (const [i, s] of sample.cases.entries()) {
    const { kind, id, entryKmh, roadWheelDeg } = inputs[i];
    const bump = kind === "bump";
    keys(s, ["id", "gear", "rpm", "entryKmh", "commands", "states", "value", ...(bump ? ["control"] : reference.edition === 1 ? [] : ["observation"])]);
    assert.equal(id, s.id);
    assert(Number.isInteger(s.gear)); number(s.gear, 1, 8, "gear");
    if (inputs[i].approach === "third-115") {
      assert.equal(s.gear, 3, "Apex preparation gear mismatch");
      number(s.entryKmh, 115.076, 115.084, "approach speed");
    }
    number(s.rpm, 0, 30000, "rpm");
    number(s.entryKmh, entryKmh - .25, entryKmh + .25, "entry speed");
    digest(s.commands); digest(s.states);
    if (bump) {
      keys(s.control, ["states", "value"]); digest(s.control.states);
    }
    for (const vals of bump ? [s.value, s.control.value] : [s.value]) {
      keys(vals, metrics[kind]);
      for (const [k, v] of Object.entries(vals)) {
        const [, , lo, hi] = CHANNELS[k] ?? ["", "", -1e5, 1e5];
        number(v, lo, hi, k);
      }
    }
    if (reference.edition !== 1 && !bump) {
      validateObservation(s.observation, inputs[i], s.value.timeS);
      if (kind === "steer") {
        const a = s.value.roadWheelMeanDeg;
        assert(a >= s.observation.minDeg - 1e-6 && a <= s.observation.maxDeg + 1e-6);
        assert.equal(s.observation.endKmh, s.value.endKmh);
      }
    }
    if (kind === "steer") assert(Math.abs(s.value.roadWheelMeanDeg - roadWheelDeg) <= .075,
      "Apex failed to achieve the requested angle");
  }
  return sample;
}

function response(group, name) {
  const readings = group.trials.map(t => t.values[name]);
  const mid = median(readings), low = Math.min(...readings), high = Math.max(...readings);
  const noise = Math.max(group.uncertainty[name], mid - low, high - mid, CHANNELS[name][4]);
  return { n: readings.length, low: round(low), high: round(high), mid: round(mid), noise: round(noise) };
}

export function errors(group, name, start, prior, value) {
  const ref = response(group, name);
  const delta = v => round(v - ref.mid);
  const error = delta(value);
  // Positive improvement always means closer to the central measurement.
  const gain = v => round(Math.abs(delta(v)) - Math.abs(error));
  // Difference of absolute distances is monotone between the two tested
  // values and constant outside them. Its worst value is at an endpoint.
  const worst = v => round(Math.min(...[ref.mid-ref.noise, ref.mid+ref.noise]
    .map(t => Math.abs(v - t) - Math.abs(value - t))));
  return { ...ref, error, vsOriginal: gain(start), vsAccepted: gain(prior),
    worstVsOriginal: worst(start), worstVsAccepted: worst(prior) };
}

// A comparability screen, not a model of pedal-to-torque response. Spend
// at most one telemetry interval and half either scoring floor. Express the
// same time budget as a shift on the commanded ramp and area at full demand.
function brakeLimits(input, hz) {
  const dt = Math.min(1 / hz, CHANNELS.timeS[4] / 2, CHANNELS.distanceM[4] / (2 * input.entryKmh / 3.6));
  // Sub-frame steps have no resolved slope. Use the held-pedal limit.
  return { brakeLeadS: dt, brakeAtEntry01: input.rampS >= 1 / hz ? dt * input.brake01 / input.rampS : .02,
    brakeIntegral200msS: dt * input.brake01 };
}

function condition(group, rows, input) {
  const trials = group.trials;
  const range = values => [round(Math.min(...values)), round(Math.max(...values))];
  const observed = ["endKmh", "meanKmh", ...(input.kind === "steer" ?
    ["peakSpeedKmh", "minDeg", "maxDeg", "rmsErrorDeg"] : BRAKE_WINDOW),
    "frontRollMm", "rearRollMm", "pitchMm"];
  const reference = Object.fromEntries(observed.map(k => {
    const v = trials.map(t => t.observation[k]);
    return [k, v.every(Number.isFinite) ? range(v) : null];
  }));
  return {
    gear: group.condition.gear, rpm: range(trials.map(t => t.rpm)), reference,
    ...(input.kind === "brake" ? {
      brakeLimits: brakeLimits(input, group.condition.rateHz),
      rotorC: [0, 1, 2, 3].map(i => range(trials.map(t => t.brakeState.rotorC[i]))),
      filteredThrottleMax01: range(trials.map(t => t.brakeState.filteredThrottleMax01)),
    } : {}),
    apex: rows.map(row => ({ gear: row.gear, rpm: row.rpm, ...row.observation })),
  };
}

// Match the coast as well as the entry. Left acceleration scales roughly
// with speed squared. Comparing very different late speeds would reward drag.
function comparable(c, name, index) {
  if (c.brakeLimits) {
    // Every repetition on both tracks must match. Allow 1 unit of summary
    // rounding (two values rounded to six places) at the acceptance boundary.
    return BRAKE_WINDOW.every(k => c.reference[k].every(x =>
      Math.abs(c.apex[index][k] - x) <= c.brakeLimits[k] + 1e-6));
  }
  const keys = name === "leftPeak200msG" ? ["peakSpeedKmh"] : ["endKmh", "meanKmh"];
  return keys.every(k => c.reference[k].every(x => Math.abs(c.apex[index][k] - x) <= 1));
}

// A conservative priority order for *investigation*. One metre of stopping
// distance and a quarter degree per second of yaw are different quantities.
// Group by primary driver consequence first. Noise multiples break ties.
const priority = ["distanceM", "yawMeanDegS", "leftMeanG", "timeS",
  "decelMeanG", "leftPeak200msG", "decelPeak200msG"];

export function compare(reference, original, accepted, candidate) {
  for (const sample of [original, accepted, candidate]) {
    validateSample(sample, reference);
    assert.equal(sample.road, original.road, "New course requires a new baseline");
  }
  const pairs = [], excluded = [], conditions = [];
  for (const [i, entry] of reference.cases.entries()) {
    const id = entry.input.id;
    const selected = Object.keys(entry.development.uncertainty);
    const compatible = priority.filter(name => selected.includes(name));
    assert(compatible.length);
    const rows = [original, accepted, candidate].map(x => x.cases[DEFAULT_SCENARIOS.length + i]);
    assert(rows.every(r => r.gear === rows[0].gear), "Apex gear changed. Rematch the scenario.");
    const dev = condition(entry.development, rows, entry.input);
    const hold = condition(entry.holdout, rows, entry.input);
    conditions.push({ id, development: dev, holdout: hold });
    for (const name of unavailable) {
      const recorded = selected.includes(name);
      excluded.push({ id, name, reason: !recorded ? "unmeasured" :
        UNPAIRED.has(name) ? "different signal" : "different sampling or surface",
        ...(recorded ? { development: response(entry.development, name), holdout: response(entry.holdout, name) } : {}) });
    }
    for (const name of compatible) {
      const [system, unit] = CHANNELS[name];
      const [start, prior, value] = rows.map(r => r.value[name]);
      const d = errors(entry.development, name, start, prior, value);
      const h = errors(entry.holdout, name, start, prior, value);
      const beyond = Math.abs(d.error) > d.noise && Math.abs(h.error) > h.noise;
      const matches = [0, 1, 2].map(j => comparable(dev, name, j) && comparable(hold, name, j));
      const matched = matches.every(Boolean);
      const reproducible = matched && beyond && Math.sign(d.error) === Math.sign(h.error);
      const regression = matches[1] && !matches[2] || matched &&
        [d, h].some(x => x.worstVsAccepted < -x.noise || x.worstVsOriginal < -x.noise);
      const improved = matched && [d, h].every(x => x.vsAccepted > x.noise && x.worstVsAccepted > 0);
      const mismatch = dev.brakeLimits ? "brake phase mismatch" : "speed mismatch";
      const outcome = regression ? "regression" : !matched ? mismatch : improved ? "improved" : "unresolved";
      pairs.push({ id, name, system, unit, start, prior, value, development: d, holdout: h,
        matched, reproducible, outcome });
    }
  }
  const significance = p => Math.min(...[p.development, p.holdout].map(x => Math.abs(x.error) / x.noise));
  const ranked = pairs.filter(p => p.reproducible)
    .sort((a, b) => priority.indexOf(a.name) - priority.indexOf(b.name) || significance(b) - significance(a))
    .map(p => [p.id, p.name]);
  const result = !pairs.length ? "pending" : pairs.some(x => x.outcome === "regression") ? "reject" :
    pairs.some(x => x.outcome === "improved") ? "review" : "no confirmed gain";
  return { result, ranked, pairs, excluded, ...(reference.edition === 1 ? {} : { conditions }) };
}

export function experiment(reference, verifier, history, sample, disposition = "check") {
  digest(verifier); validateSample(sample, reference);
  choice(disposition, ["baseline", "accepted", "rejected", "observed", "check"]);
  const origin = history[0], previous = history.at(-1);
  const prior = history.findLast(run => ["accepted", "baseline"].includes(run.disposition));
  if (disposition === "baseline") assert(!origin, "Baseline already locked");
  else assert(prior, "Missing original baseline");
  const library = hashRecord(reference);
  if (origin) {
    assert.equal(library, origin.library, "Reference changed. Start a new edition.");
    assert.equal(verifier, origin.verifier, "Verifier changed. Re-run the baseline under a new edition.");
    const same = history.find(r => r.sample.kernel === sample.kernel);
    if (same) assert.deepEqual({ ...sample, revision: same.sample.revision }, same.sample,
      "Same binary gave different measurements or trajectories");
  }
  const comparison = compare(reference, origin?.sample ?? sample, prior?.sample ?? sample, sample);
  if (disposition === "accepted") assert.equal(comparison.result, "review",
    "Acceptance needs improvement beyond noise on both tracks and no regression");
  if (disposition === "observed") assert.notEqual(comparison.result, "reject", "Log a rejection");
  return {
    schema: 1, edition: reference.edition, number: history.length + 1,
    library, verifier, previous: previous ? hashRecord(previous) : null,
    baseline: origin?.sample.revision ?? sample.revision,
    priorAccepted: prior?.sample.revision ?? sample.revision,
    disposition, sample, comparison,
  };
}
