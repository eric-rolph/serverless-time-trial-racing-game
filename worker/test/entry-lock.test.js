import { expect, it } from "vitest";
import { RotorTelemetry } from "../public/js/rotor-telemetry.js";
import { DistanceTrace, TRACE_BINS } from "../public/js/trace.js";
import { adviceFor, turnFacts } from "../public/js/lap-advice.js";

const guide = {
  distance: Float64Array.from({ length: TRACE_BINS + 1 }, (_, i) => 6 * i),
  turns: [{ start: 100, peakIdx: 105, end: 107, direction: 1 }],
};

// At 30 m/s each 6 m station takes 80 ticks. A qualifying 72-tick
// lock can start and finish between two consecutive chart samples.
function drive(mask, { load = 900, wet = false, service = -1, gap = -1 } = {}) {
  const rotor = new RotorTelemetry(), lap = new DistanceTrace();
  const sim = { tireLoad: () => load, e: { sim_wheel_omega: () => 0, sim_brake_pressure: () => .7 } };
  const s = { speed: 30, tick: 8000, wheels: Array.from({ length: 4 }, () => ({ compression: .02 })) };
  const pulses = [];
  for (let i = 1; i < 100; i++) {
    lap.record({ tick: i * 80, speed: 30, lapProgress: i / TRACE_BINS }, 0, false);
  }
  for (let t = 0; t < 640; t++) {
    s.tick = 8000 + t + (t >= gap && gap >= 0 ? 1 : 0);
    s.lapProgress = (100 + t / 80) / TRACE_BINS;
    s.wheels.forEach((w, i) => { w.slipRatio = mask(t) & (1 << i) ? -1 : 0; });
    if (t === service) rotor.service();
    rotor.observe(s, sim, { brake: 46000, throttle: 0 }, 1 / 400, wet ? 1 : 0);
    if (rotor.frontLockTick === s.tick) pulses.push(t);
    if (t % 7 === 0) rotor.takeFrontLock(); // a display read must not consume the debrief
    lap.record(s, .7, false, 0, { lockupMask: rotor.fullLockMask, frontLockTick: rotor.frontLockTick });
  }
  lap.record({ tick: 51200, lapProgress: 0, speed: 30 }, 0, true);
  return { lap, pulses };
}

function compare(lap, lost = 40, at = 103, offTrack = []) {
  const reference = { ...lap, tick: lap.tick.map((tick, i) => tick - (i >= at ? lost : 0)) };
  return adviceFor({ lap, reference, guide, offTrack }).rule;
}

it.each([1, 2, 3])("recalls a confirmed entry lock between chart samples, mask %i", mask => {
  const { lap, pulses } = drive(t => t >= 3 && t < 75 ? mask : 0, { wet: true });
  expect(turnFacts(lap, lap, guide)[0].lockBins).toBe(0);
  expect(compare(lap)).toBe("lockedBrakes");
  expect(pulses).toEqual([74]);
  expect(compare(lap, 31)).toBe("clean");
  expect(compare(lap, 32)).toBe("lockedBrakes");
  expect(compare(lap, 40, 103, [101 / TRACE_BINS])).toBe("offTrack");
  expect(compare(lap, 40, 106)).not.toBe("lockedBrakes"); // exit loss only
});

it("doesn't blame braking for losses before the lock or a lead lost only at exit", () => {
  const { lap } = drive(t => t >= 90 && t < 170 ? 1 : 0);
  expect(compare(lap, 40, 100)).not.toBe("lockedBrakes");
  const reference = { ...lap, tick: lap.tick.map((tick, i) => tick + (i >= 106 ? -40 : i >= 100 && i < 104 ? 40 : 0)) };
  expect(adviceFor({ lap, reference, guide }).rule).not.toBe("lockedBrakes");
});

it("merges two overlapping fronts and requires a fresh continuous run after release", () => {
  const { pulses } = drive(t => (t < 130 ? 1 : 0) | (t >= 30 && t < 170 || t >= 180 ? 2 : 0));
  expect(pulses).toEqual([71, 251]);
});

it("rejects brake hops, a restart, service, a light tyre and a lock after the apex", () => {
  for (const { lap } of [
    drive(t => t % 80 < 4 ? 3 : 0), drive(t => t % 2 ? 1 : 2),
    drive(() => 12), drive(() => 3, { load: 250 }),
    drive(t => t < 100 ? 1 : 0, { service: 45 }),
    drive(t => t < 100 ? 1 : 0, { gap: 45 }), drive(t => t >= 410 ? 3 : 0),
  ]) expect(compare(lap)).not.toBe("lockedBrakes");
});

it("keeps the sampled fallback for older graphs without 400 Hz event timing", () => {
  const { lap } = drive(t => t % 80 < 4 ? 1 : 0);
  const saved = structuredClone(lap);
  expect(compare(saved)).toBe("lockedBrakes");
  expect(compare(lap)).not.toBe("lockedBrakes");
});

it("ignores a delayed report, a retraced station and the wrapped finish", () => {
  const lap = new DistanceTrace();
  function record(tick, bin, frontLockTick, finished = false) {
    lap.record({ tick, lapProgress: bin / TRACE_BINS }, .7, finished, 0, { frontLockTick, lockupMask: 1 });
  }
  record(8100, 101, -1);
  record(8101, 101, 8100);
  record(8400, 100, 8400);
  record(51000, 0, 51000, true);
  record(51001, 100, 51001);
  expect(lap.frontLocks.some(Boolean)).toBe(false);
  expect(new DistanceTrace().frontLocks).toBeUndefined();
});

it("discards confirmation on rotor reset or service even when tick numbers repeat", () => {
  const rotor = new RotorTelemetry();
  const state = { tick: 0, speed: 30, wheels: Array.from({ length: 4 }, () => ({ compression: .02, load: 800, slipRatio: -1 })) };
  const sim = { e: { sim_wheel_omega: () => 0 } };
  for (const action of ["reset", "service"]) {
    state.tick = 0;
    for (let i = 0; i < 72; i++) {
      ++state.tick;
      rotor.observe(state, sim, { brake: 65535, throttle: 0 }, 1 / 400);
    }
    expect(rotor.frontLockTick).toBe(state.tick);
    rotor[action]();
    expect(rotor.frontLockTick).toBe(-1);
    expect(rotor.takeFrontLock()).toBe(false);
  }
});
