import { afterEach, expect, it, vi } from "vitest";
import { FanatecFFB } from "../public/js/ffb.js";

afterEach(() => vi.restoreAllMocks());

// Decode the actual reports at the mock constant-force endpoint, not the
// computed demand. A positive rim delta requires a negative wire command.
function wheel() {
  let now = 0, sent = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const ffb = new FanatecFFB({
    collections: [{ outputReports: [{ reportId: 9 }] }],
    async sendReport(id, bytes) {
      sent = (bytes[2] | (bytes[3] << 8)) - 0x8000;
    },
  });
  const frame = async (rawSteer, steer, ms = 10, ticks = 4, rackNm = 0) => {
    now += ms;
    for (let i = 0; i < ticks; i++) {
      ffb.sample(rackNm, .0025, { speedMps: 50, rawSteer, steer, rimTimeMs: now });
    }
    ffb.flush();
    await Promise.resolve();
    return sent;
  };
  return { frame, ffb };
}

it("does not kick a stationary rim when an old steering packet arrives", async () => {
  const { frame, ffb } = wheel();
  try {
    for (const s of [0, .1, .1, .2, -.3, .5, -.5, 0]) expect(await frame(0, s)).toBe(0);
    expect(await frame(.02, 0)).toBeLessThan(-500);
    expect(await frame(0, .02)).toBeGreaterThan(500);
  } finally { ffb.release(); }
});

it.each([-1, 1])("uses the rim at the %i stop and lets go on the return", async sign => {
  const { frame, ffb } = wheel();
  try {
    const hold = sign * 1.015;
    let atRest;
    for (let i = 0; i < 8; i++) atRest = await frame(hold, sign * .85);
    expect(atRest * sign).toBeLessThan(-500);
    expect(await frame(hold, sign)).toBe(atRest);
    expect(sign * await frame(sign * 1.03, sign)).toBeLessThan(sign * atRest * 2);
    expect(sign * await frame(hold, sign)).toBeGreaterThan(sign * atRest);
    expect(sign * await frame(.98 * sign, sign)).toBeGreaterThan(0);
  } finally { ffb.release(); }
});

it.each([-1, 1])("transmits small reversals across zero in the next slot (%i)", async sign => {
  const { frame, ffb } = wheel();
  try {
    expect(await frame(0, 0)).toBe(0);
    expect(sign * await frame(sign * .0004, 0)).toBeLessThan(0);
    expect(sign * await frame(0, 0)).toBeGreaterThan(0);
  } finally { ffb.release(); }
});

it("sends neutral on axis loss even if the slew target is near the old report", async () => {
  const { frame, ffb } = wheel();
  ffb.gain = 1.5;
  try {
    const sample = pos => frame(pos, 0, 10, 4, -1);
    await sample(0);
    let loaded;
    for (let i = 0; i < 6; i++) loaded = await sample(1.5);
    expect(loaded).toBeLessThan(-32000);
    expect(await sample(null)).toBe(0);
  } finally { ffb.release(); }
});

it("uses the latest rim direction when two frames share a report slot", async () => {
  const { frame, ffb } = wheel();
  try {
    expect(await frame(0, 0)).toBe(0);
    expect(await frame(.014, 0, 5, 2)).toBe(0);
    expect(await frame(.012, .01, 5, 2)).toBeGreaterThan(0);
    await frame(-.01, .01, 5, 2);
    expect(await frame(null, .05, 5, 2)).toBe(0);
  } finally { ffb.release(); }
});

it("rebases on unplug, invalid samples, source change, stale frames and release", async () => {
  const { frame, ffb } = wheel();
  try {
    expect(await frame(.3, .3)).toBe(0);
    for (const value of [null, NaN, Infinity, -.3, undefined, .4]) {
      expect(await frame(value, -.15)).toBe(0);
    }
    expect(await frame(0, 0, 150)).toBe(0);
    expect(await frame(.01, 0)).toBeLessThan(0);
    ffb.release();
    await Promise.resolve();
    expect(await frame(-.4, .4)).toBe(0);
  } finally { ffb.release(); }
});

it("damps the same physical movement equally across different verified tick budgets", async () => {
  const sweep = async (ticks, lag) => {
    const { frame, ffb } = wheel(), outputs = [];
    try {
      for (let i = 0; i < 50; i++) {
        const command = await frame(.01 * i, .01 * Math.max(0, i - lag), 12.5, ticks);
        if (i > 3) outputs.push(command);
      }
      expect(Math.max(...outputs)).toBeLessThan(-300);
      return outputs;
    } finally { ffb.release(); }
  };
  expect(await sweep(1, 9)).toEqual(await sweep(8, 0));
});
