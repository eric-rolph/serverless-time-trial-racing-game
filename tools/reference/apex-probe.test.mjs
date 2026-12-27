// Run via the shared queue: node --test tools/reference/apex-probe.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { KERNEL } from "../../worker/public/js/car-data.js";
import { DEFAULT_SCENARIOS, runApexProbe } from "./apex-probe.mjs";

const path = new URL("../../assets/practice/ar01.wasm", import.meta.url);
const moduleCache = new Map();
const near = (x, y, tolerance) => assert(Math.abs(x - y) <= tolerance, x + " vs " + y);

test("115 to 65 km/h approach reaches third gear and measures the actual pedal at entry", async () => {
  const input = { id: "stop-01", kind: "brake", entryKmh: 115, exitKmh: 65,
    brake01: .25, rampS: .12, approach: "third-115" };
  const { scenarios: [stop] } = await runApexProbe([input], { moduleCache });
  assert.deepEqual(stop.input, input);
  assert.equal(stop.entry.gear, 3);
  near(stop.metrics.entryKmh, 115.08, .004);
  assert(stop.entry.speedRangeKmh.every(v => Math.abs(v - 115) <= .25));
  assert(stop.observation.brakeLeadS > 0 && stop.observation.brakeLeadS < input.rampS);
  near(stop.observation.brakeAtEntry01, stop.observation.brakeLeadS * .25 / .12, 1 / 65535);
  for (const invalid of [{ entryKmh: 116 }, { approach: "unknown" }, { rampS: .09 }])
    await assert.rejects(runApexProbe([{ ...input, ...invalid }]), /approach/);
});

test("seven stock cases reproduce across three fresh instances with signed, measured outputs", async () => {
  const counts = new Map();
  const report = await runApexProbe(DEFAULT_SCENARIOS, {
    moduleCache,
    onSample(p) {
      const prev = counts.get(p.id) ?? -80;
      assert.equal(p.tick, prev + 1);
      counts.set(p.id, p.tick);
      assert.equal(p.timeS, p.tick / 400);
      assert.equal(p.compressionMm.length, 4);
      assert.equal(p.loadN.length, 4);
      near(p.roadWheelDeg, .5 * (p.flSteerDeg + p.frSteerDeg), 1e-12);
      p.compressionMm.fill(NaN); // consumers cannot change a result or subsequent repeat
    },
  });
  assert.equal(report.kernelSha256, KERNEL);
  assert.equal(report.repeats, 3);
  assert.equal(report.hz, 400);
  assert.equal(report.scenarios.length, 7);
  assert.equal(moduleCache.size, 1);
  const pairs = new Map();
  for (const { id, kind, input, entry, applied, metrics: m, proof, units, flatControl } of report.scenarios) {
    assert(!("samples" in m));
    assert.equal(counts.get(id), proof.ticks - entry.tick);
    assert.equal(m.durationS, counts.get(id) / 400);
    assert.equal(units.ffbMeanNm, "Nm");
    for (const [key, value] of Object.entries(m)) assert(units[key] && Number.isFinite(value), key);
    for (const v of entry.speedRangeKmh) near(v, input.entryKmh, .25);
    assert.match(proof.statesSha256, /^[a-f0-9]{64}$/);
    assert.match(proof.commandSha256, /^[a-f0-9]{64}$/);
    assert.equal(entry.surfaceC.length, 4);
    assert(m.ffbPeakAbsNm >= Math.abs(m.ffbMeanNm));
    const key = kind + "-" + input.entryKmh;
    if (pairs.has(key)) assert.deepEqual(entry, pairs.get(key));
    else pairs.set(key, entry);
    if (kind === "steer") {
      near(applied.roadWheelDeg, input.roadWheelDeg, 30 / 65534);
      near(applied.nominalRimDeg, applied.roadWheelDeg * 11.4, 1e-12);
      near(m.roadWheelMeanDeg, input.roadWheelDeg, .1);
      assert(m.yawMeanDegS * input.roadWheelDeg > 0);
      assert(m.leftMeanG * input.roadWheelDeg > 0);
      assert(m.roadWheelMinDeg <= m.roadWheelMeanDeg && m.roadWheelMeanDeg <= m.roadWheelMaxDeg);
    } else if (kind === "brake") {
      near(applied.brake01, input.brake01, 1 / 65535);
      assert(m.distanceM > 0 && m.timeS > 0 && m.timeS <= m.durationS);
      assert(m.entryKmh >= input.entryKmh && m.endKmh <= input.exitKmh);
      near(m.decelMeanG * m.timeS * 3.6 * 9.81, input.entryKmh - input.exitKmh, 1e-8);
      assert(m.decelPeak200msG > 0);
    } else {
      assert.equal(entry.stateHash, flatControl.entry.stateHash);
      assert.equal(proof.commandSha256, flatControl.proof.commandSha256);
      assert.equal(flatControl.proof.trackSha256, report.trackSha256);
      assert.notEqual(proof.trackSha256, report.trackSha256);
      assert.notEqual(proof.statesSha256, flatControl.proof.statesSha256);
      assert(m.compressionRiseMm > flatControl.metrics.compressionRiseMm);
      assert(m.verticalPeakAbsG > flatControl.metrics.verticalPeakAbsG);
      assert(m.positiveLoadImpulseNs > flatControl.metrics.positiveLoadImpulseNs);
      assert(m.compressionResidual500msMm >= 0 && m.verticalRms500msG >= 0);
    }
  }
});

test("custom matched inputs, integer command quantisation and alternate byte sources", async () => {
  const cases = [
    { id: "turn", kind: "steer", entryKmh: 125.5, roadWheelDeg: -1.13, rampS: .135, durationS: 1.35, throttle01: .08 },
    { id: "stop", kind: "brake", entryKmh: 163.75, exitKmh: 72, brake01: .52, rampS: .165 },
  ];
  const options = { repeats: 1, moduleCache, expectedSha256: KERNEL };
  let previous, crossing;
  const a = await runApexProbe(cases, {
    ...options, kernelPath: path,
    onSample(p) {
      if (p.id === "stop" && p.tick >= 0) {
        const target = cases[1].entryKmh;
        if (crossing === undefined && previous?.speedKmh > target && p.speedKmh <= target) {
          const f = (previous.speedKmh - target) / (previous.speedKmh - p.speedKmh);
          crossing = previous.timeS + f * (p.timeS - previous.timeS);
        }
        previous = p;
      }
      if (p.tick <= 0) return;
      if (p.id === "turn") {
        near(p.commandRoadWheelDeg, -1.13 * Math.min(1, p.timeS / .135), 30 / 65534);
        near(p.throttle01, .08, 1 / 65535);
      } else {
        near(p.brake01, .52 * Math.min(1, p.timeS / .165), 1 / 65535);
        assert.equal(p.throttle01, 0);
      }
    },
  });
  const b = await runApexProbe(cases, { ...options, wasmBytes: readFileSync(path) });
  assert.deepEqual(a, b);
  assert.equal(moduleCache.size, 1);
  near(a.scenarios[0].metrics.roadWheelMeanDeg, -1.13, .1);
  const o = a.scenarios[1].observation;
  near(o.brakeLeadS, crossing, 1e-6);
  // This 165 ms ramp ends on a tick. Account for quantisation and rounding.
  near(o.brakeAtEntry01, .52 * Math.min(1, crossing / .165), 1 / 65535 + 1e-6);
  const missing = Math.max(0, .165 - crossing) ** 2 / (2 * .165);
  near(o.brakeIntegral200msS, .52 * (.2 - missing), .2 / 65535 + 1e-6);
});

test("rejects unverified conversions, incomplete windows and invalid controls", async () => {
  const turn = DEFAULT_SCENARIOS[0], brake = DEFAULT_SCENARIOS[4];
  for (const c of [
    { ...turn, steeringWheelDeg: 20 }, { ...turn, steeringRatio: 11.4 },
    { ...turn, roadWheelDeg: NaN }, { ...turn, rampS: -1 }, { ...turn, durationS: .25 },
    { ...brake, exitKmh: 180 }, { ...brake, brake01: 1.1 }, { ...brake, entryKmh: 1000 },
  ]) await assert.rejects(runApexProbe([c]));
  await assert.rejects(runApexProbe([turn, turn]), /Duplicate/);
  await assert.rejects(runApexProbe([turn], { repeats: 0 }), /repeats/);
  await assert.rejects(runApexProbe([turn], { expectedSha256: "invalid" }));
});
