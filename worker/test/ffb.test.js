import { afterEach, describe, expect, it, vi } from "vitest";
import { FanatecFFB } from "../public/js/ffb.js";

afterEach(() => vi.restoreAllMocks());

// No WebHID or navigator access. Decode the bytes handed to the fake endpoint.
function rig() {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const device = {
    collections: [{ outputReports: [{ reportId: 9 }] }],
    sendReport: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const ffb = new FanatecFFB(device);
  const reports = device.sendReport.mock.calls;
  const last = () => Array.from(reports.at(-1)[1]);
  const signed = () => (last()[2] | (last()[3] << 8)) - 0x8000;
  return { ffb, device, reports, last, signed, advance: ms => { now += ms; } };
}

const zero = [0x11, 8, 0, 0x80, 0, 0, 1];

describe("WebHID force output", () => {
  it("reports the signed wire command and honors the gain and relative inversion", () => {
    const { ffb, reports, signed, advance } = rig();
    ffb.update(9, 0.05);
    expect(reports[0][0]).toBe(9);
    expect(signed()).toBe(Math.round(-0.4 * 32767));
    expect(ffb.command).toBe(signed() / 32767);
    expect(ffb.saturated).toBe(false);
    advance(10);
    ffb.invert = true;
    ffb.gain = 1.5;
    ffb.update(9, 0.05);
    expect(signed()).toBe(Math.round(0.75 * 32767));
    expect(ffb.command).toBe(signed() / 32767);
    advance(10);
    ffb.update(12, 0.05);
    expect(ffb.saturated).toBe(true);
    expect(ffb.command).toBeLessThan(1);
  });

  it("preserves low forces and limits both directions without increasing output", () => {
    const { ffb, advance, signed } = rig();
    ffb.gain = 1;
    for (const sign of [-1, 1]) {
      let prev = 0;
      for (const level of [0, 0.25, 0.85, 0.90, 1, 1.1, 2, 100]) {
        advance(60);
        ffb.update(sign * level * ffb.maxNm, 0.05);
        const output = Math.abs(ffb.command);
        expect(output).toBeGreaterThanOrEqual(prev);
        expect(output).toBeLessThanOrEqual(Math.min(1, level + 1 / 32767));
        if (level > 0) expect(Math.sign(signed())).toBe(-sign);
        if (level <= 0.85) expect(output).toBeCloseTo(level, 4);
        if (level === 1) expect(output).toBeCloseTo(0.85 + 0.15 * Math.tanh(1), 4);
        expect(ffb.saturated).toBe(level >= 1);
        prev = output;
      }
    }
  });

  it.each([
    ["NaN torque", NaN, 0.05], ["infinite torque", -Infinity, 0.05],
    ["invalid time", 14, NaN], ["negative time", 14, -1],
    ["zero gain", 14, 0.05, { gain: 0 }], ["invalid gain", 14, 0.05, { gain: NaN }],
    ["out-of-range gain", 14, 0.05, { gain: 2 }], ["invalid scale", 14, 0.05, { maxNm: 0 }],
    ["overflow", 14, 0.05, { maxNm: Number.MIN_VALUE }],
    ["invalid filter state", 14, 0.05, { smoothed: NaN }],
  ])("releases immediately on %s and recovers on valid samples", (_, torque, dt, patch) => {
    const { ffb, advance, last, signed } = rig();
    ffb.update(32, 0.05);
    expect(ffb.saturated).toBe(true);
    advance(1);
    Object.assign(ffb, patch);
    ffb.update(torque, dt);
    expect(last()).toEqual(zero);
    expect([ffb.smoothed, ffb.command, ffb.saturated]).toEqual([0, 0, false]);
    advance(8);
    ffb.maxNm = 18;
    ffb.gain = 0.8;
    ffb.update(-9, 0.05);
    expect(signed()).toBe(Math.round(0.4 * 32767));
  });

  it("keeps telemetry aligned with rate-limited sends and releases on focus loss", () => {
    const { ffb, reports, advance, last } = rig();
    ffb.update(5, 0.05);
    const first = ffb.command;
    advance(7);
    ffb.update(32, 0.05);
    expect([reports.length, ffb.command, ffb.saturated]).toEqual([1, first, false]);
    advance(1);
    ffb.update(32, 0.05);
    expect(ffb.saturated).toBe(true);
    advance(49);
    ffb.update(32, 0.05);
    expect(reports.length).toBe(2);
    advance(1);
    ffb.update(32, 0.05);
    expect(reports.length).toBe(3);
    ffb.neutral();
    expect(last()).toEqual(zero);
    expect([ffb.command, ffb.saturated]).toEqual([0, false]);
  });

  it("attempts a neutral report if sending a force fails", async () => {
    const { ffb, device, last, reports } = rig();
    device.sendReport.mockRejectedValueOnce(new Error("disconnected"));
    ffb.update(15, 0.05);
    await vi.waitFor(() => expect(reports.length).toBe(2));
    expect(last()).toEqual(zero);
    expect(ffb.command).toBe(0);
  });

  it("blocks late frames while closing and closes even if disabling fails", async () => {
    const { ffb, device, last, advance, reports } = rig();
    ffb.update(32, 0.05);
    device.sendReport.mockResolvedValueOnce().mockRejectedValueOnce(new Error("disconnected"));
    const done = ffb.stop();
    advance(50);
    ffb.update(32, 0.05);
    await done;
    expect(reports).toHaveLength(3);
    expect(Array.from(reports[1][1])).toEqual(zero);
    expect(last()[0]).toBe(0x13);
    expect([ffb.command, ffb.saturated]).toEqual([0, false]);
    expect(device.close).toHaveBeenCalledOnce();
  });
});
