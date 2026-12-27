import { afterEach, describe, expect, it, vi } from "vitest";
import { FanatecFFB, rackWeight } from "../public/js/ffb.js";
import { wheelLockDeg } from "../public/js/input.js";
import { RackTrace, TelemetryHUD } from "../public/js/telemetry.js";

afterEach(() => vi.restoreAllMocks());

function hold(trace, ticks, nm, steer, impact = false, speed = 38) {
  for (let i = 0; i < ticks; i++) trace.record(nm, speed, steer, impact);
}

function corners(nm) {
  const trace = new RackTrace(6000);
  hold(trace, 1200, nm, 5200);
  hold(trace, 180, 0, 0);
  hold(trace, 1200, -nm, -5200);
  return trace;
}

// Real shaping, limiting and command packing, with a software clock and endpoint.
async function command(nm, gain, scale) {
  let ms = 0, signed;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => ms);
  const wheel = new FanatecFFB({
    collections: [{ outputReports: [{ reportId: 9 }] }],
    async sendReport(_, b) { signed = ((b[2] | b[3] << 8) - 32768) / 32767; },
    async close() {},
  });
  wheel.gain = gain;
  wheel.maxNm = scale;
  try {
    for (let i = 0; i < 100; i++) {
      ms += 2.5;
      wheel.update(nm, .0025, { speedMps: 50, steer: .15, rawSteer: .15 });
      await Promise.resolve();
    }
    return { magnitude: Math.abs(signed), clipped: wheel.saturated };
  } finally {
    await wheel.stop();
    clock.mockRestore();
  }
}

describe("Auto steering force", () => {
  it.each([.30, .80])("keeps the prior 18 N·m after a second on the straight at gain %s", async gain => {
    const trace = new RackTrace(400);
    hold(trace, 400, .01, 0, false, 25);
    const estimate = trace.computeAutoFfbMaxNm(18, gain);
    const atFive = await command(12, gain, 5);
    const after = await command(12, gain, Math.max(5, estimate ?? 18));
    expect(atFive.magnitude).toBeCloseTo(gain === .30 ? .72 : 1, 4);
    expect(after.magnitude).toBeCloseTo(rackWeight(12) * gain / 18, 4);
    expect(after.clipped).toBe(false);
    expect(estimate).toBeNull();
  });

  it("needs sustained loaded turns on both sides, and clears the evidence for a new run", () => {
    const trace = new RackTrace(12000);
    hold(trace, 2000, 25, 0);
    hold(trace, 2000, 25, 5200, false, 15);
    hold(trace, 2000, 25, 5200);
    expect(trace.computeAutoFfbMaxNm()).toBeNull();
    for (let i = 0; i < 20; i++) {
      hold(trace, 60, -25, -5200);
      hold(trace, 40, 0, 0);
    }
    expect(trace.computeAutoFfbMaxNm()).toBeNull();
    hold(trace, 800, -25, -5200);
    expect(trace.computeAutoFfbMaxNm()).toBeGreaterThan(18);
    trace.clear();
    expect(trace.computeAutoFfbMaxNm()).toBeNull();
    expect(corners(.01).computeAutoFfbMaxNm()).toBeNull();
    expect(corners(NaN).computeAutoFfbMaxNm()).toBeNull();
  });

  it("requires four full seconds of evidence, including one in each direction", () => {
    const trace = new RackTrace(4000);
    hold(trace, 1200, 24, 5200);
    hold(trace, 399, -24, -5200);
    expect(trace.computeAutoFfbMaxNm()).toBeNull();
    hold(trace, 1, -24, -5200);
    expect(trace.computeAutoFfbMaxNm()).toBe(18.5);
    expect(trace.computeAutoFfbMaxNm(NaN, .3)).toBeNull();
    expect(trace.computeAutoFfbMaxNm(18, Infinity)).toBeNull();
    trace.clear();
    hold(trace, 500, 90, 5200, true);
    hold(trace, 200, 90, 5200); // recovery
    hold(trace, 1000, 24, 5200);
    hold(trace, 400, -24, -5200);
    expect(trace.computeAutoFfbMaxNm()).toBeNull();
  });

  it("preserves the estimate after a hit, its recovery and a brief unflagged kick", () => {
    const trace = corners(11.56);
    const before = trace.computeAutoFfbMaxNm(10, .3);
    expect(before).toBeGreaterThan(10);
    hold(trace, 200, 95, 5800, true);
    hold(trace, 200, 45, 5800);
    hold(trace, 200, 11.56, 5800);
    hold(trace, 32, 70, 5800);
    hold(trace, 200, 11.56, 5800);
    expect(trace.computeAutoFfbMaxNm(10, .3)).toBe(before);
    expect(trace.peak).toBe(95);
    expect(trace.csv()).toContain(",95.000000\n");
  });

  it("uses the 98th percentile of sustained loads instead of the largest block", () => {
    const trace = new RackTrace(6200);
    hold(trace, 3000, 12, 5200);
    hold(trace, 3000, -12, -5200);
    hold(trace, 100, -50, -5200);
    expect(trace.computeAutoFfbMaxNm(5, .3)).toBe(13.5);
  });

  it.each([.3, .8, 1.5])("allows headroom for shaped torque at gain %s without increasing force", async gain => {
    const trace = corners(30.9);
    const scale = trace.computeAutoFfbMaxNm(18, gain);
    const expected = Math.ceil(2 * rackWeight(30.9) * Math.max(1, gain) / .92) / 2;
    expect(scale).toBe(expected);
    expect(trace.computeAutoFfbMaxNm(scale, gain)).toBe(scale);
    expect(trace.computeAutoFfbMaxNm(36, gain)).toBe(36);
    expect(corners(7.9).computeAutoFfbMaxNm(18, gain)).toBe(18);
    const heldOut = await command(25.5, gain, scale);
    const previous = await command(25.5, gain, 24); // former cap on the 30.9 N·m fixture
    expect(previous.clipped).toBe(gain === 1.5);
    expect(heldOut.clipped).toBe(false);
    expect(heldOut.magnitude).toBeLessThanOrEqual((await command(25.5, gain, 18)).magnitude);
    if (gain === 1.5) expect(heldOut.magnitude).toBeLessThan(previous.magnitude);
    else expect(heldOut.magnitude).toBeGreaterThan(previous.magnitude);
  });
});

it("keeps both CSV angles tied to the active mapping at capture, with unshaped simulated torque", () => {
  const trace = new RackTrace(3), hud = new TelemetryHUD();
  const state = {
    speed: 25, linVel: [0, 0, 25], quat: [0, 0, 0, 1], lapProgress: .1,
    wheels: Array.from({ length: 4 }, (_, i) => ({ pos: [i % 2, 0, 0], slipRatio: 0, compression: .04, slipAngle: 0 })),
  };
  const sim = { rpm: () => 5000, gear: () => 3, tireTemp: () => 60, ffbTorque: () => -24 };
  const locks = [wheelLockDeg({ range: 540 }), wheelLockDeg({ range: 900, classicLock: true }), undefined];
  for (const [i, lock] of locks.entries()) {
    const q = { steer: i === 1 ? -32767 : 32767, throttle: 0, brake: 0 };
    trace.record(-24, 25, q.steer, false, lock);
    hud.record(state, (i + 1) * 20, q, sim, null, false, undefined, undefined, lock);
  }
  const rows = trace.csv().trim().split("\n").slice(1).map(row => row.split(","));
  expect(rows.map(row => +row[3])).toEqual([270, -390, 342]);
  expect(hud.lapRows.map(row => +row[19])).toEqual([270, -390, 342]);
  expect(rows.every(row => +row[4] === -24)).toBe(true);
  expect(hud.lapRows.every(row => +row[10] === -24 && row[20] === "")).toBe(true);
});
