import { afterEach, describe, expect, it, vi } from "vitest";
import { FanatecFFB, rackWeight } from "../public/js/ffb.js";
import { signal } from "../public/js/haptics.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
  // Advance in a new microtask so completed fake WebHID writes can settle.
  return { ffb, device, reports, last, signed, advance: async ms => { now += ms; } };
}

const zero = [0x11, 8, 0, 0x80, 0, 0, 1];
const moving = { speedMps: 50, steer: 0, rawSteer: 0 };

describe("driving force at the mock endpoint", () => {
  it("discards one pending tick after a wall-clock stall, even from neutral", async () => {
    const { ffb, advance, last, reports } = rig();
    ffb.neutral();
    await advance(1);
    ffb.update(16, .0025, moving);
    expect(ffb.seconds).toBe(.0025);
    // Only the monotonic clock advances. A stalled page missed its timers.
    await advance(100);
    ffb.flush();
    expect([ffb.command, ffb.seconds, ffb.smoothed]).toEqual([0, 0, 0]);
    expect(last()).toEqual(zero);
    expect(reports).toHaveLength(1);
    ffb.update(8, .0025, moving);
    expect(ffb.command).toBeLessThan(0);
    ffb.release();
  });

  it("requests neutral before waiting for a stalled write, then forgets the old queue", async () => {
    const { ffb, device, advance, last, reports } = rig();
    let finish;
    device.sendReport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    ffb.update(14, .01, moving);
    await advance(30);
    ffb.update(-12, .01, moving);
    expect(reports).toHaveLength(1);
    await advance(70);
    ffb.flush();
    expect(last()).toEqual(zero);
    expect(ffb.seconds).toBe(0);
    finish();
    await advance(10);
    ffb.flush();
    expect(reports).toHaveLength(2);
  });

  it("clears every tactile hint and live meter on release while keeping session statistics", async () => {
    const { ffb, advance, last } = rig();
    ffb.gain = 1.5;
    ffb.update(40, .01, {
      ...moving, rawSteer: 1.18, kerbDelta: 1, frontLock: 1, yawRate: 1.6,
      shiftDir: 1, frontUtil: .95, frontUndersteer: .5, bumpstop: 1, wheelDamage: .5, flatSpotSev: 1,
    });
    expect(ffb.lastClipFrac).toBeGreaterThan(0);
    expect(ffb.lastLoadFrac).toBeGreaterThan(0);
    ffb.release();
    expect([ffb.command, ffb.lastClipFrac, ffb.lastLoadFrac]).toEqual([0, 0, 0]);
    expect(ffb.saturatedSec).toBe(.01);
    await advance(12);
    ffb.update(0, .01);
    expect(last()).toEqual(zero);
    expect(ffb.command).toBe(0);
  });

  it.each([0, 1.5, -1, NaN, Infinity])("unloads immediately with explicit speed %s", async speedMps => {
    const { ffb, advance, last } = rig();
    ffb.update(10, .01, moving);
    await advance(1);
    ffb.update(20, .0025, { speedMps, rawSteer: 1.3, kerbDelta: 1, shiftDir: 1 });
    expect(last()).toEqual(zero);
    expect([ffb.seconds, ffb.command]).toEqual([0, 0]);
  });

  it.each([-1, 1])("bounds the first driving tick and each restart in direction %i", async sign => {
    const { ffb, advance } = rig();
    for (const slew of [380, 180, 85]) {
      ffb.impactSlewNmPerSec = slew;
      ffb.update(sign * 120, .0025, moving);
      const allowed = Math.round(slew * .0025 * ffb.gain / ffb.maxNm * 32767);
      expect(ffb.command).toBe(-sign * allowed / 32767);
      ffb.release();
      await advance(10);
    }
  });

  it.each([5, 8])("advances a steady demand during the 50 ms keepalive with %i ms report spacing", async interval => {
    const { ffb, advance, reports } = rig();
    ffb._reportMs = interval;
    const target = rackWeight(24) * ffb.gain / ffb.maxNm;
    let last = 0, previous = 0, start = null, reverse = null, rises = 0;
    for (let tick = 1; tick <= 160; ++tick) {
      const now = tick * 2.5, before = reports.length;
      await advance(2.5);
      ffb.update(tick <= 80 ? 24 : -24, .0025, moving);
      if (reports.length === before) continue;
      if (last) expect(now - last).toBeGreaterThanOrEqual(interval);
      const magnitude = Math.abs(ffb.command);
      // Account for one count of rounding between the two wire samples.
      const step = ffb.impactSlewNmPerSec * (now - last) / 1000 * ffb.gain / ffb.maxNm;
      expect(magnitude - previous).toBeLessThanOrEqual(step + 1 / 32767);
      expect(magnitude).toBeLessThanOrEqual(target + 1 / 32767);
      if (tick <= 80 && magnitude > previous) rises++;
      if (-ffb.command >= .995 * target) start ??= now;
      if (ffb.command >= .995 * target) reverse ??= now - 200;
      previous = magnitude;
      last = now;
    }
    expect(rises).toBeGreaterThanOrEqual(6);
    expect(start).not.toBeNull();
    expect(start).toBeLessThanOrEqual(55);
    expect(reverse).not.toBeNull();
    expect(reverse).toBeLessThanOrEqual(95);
    ffb.release();
  });

  // Exercise the two ordinary report intervals without starting a timer or
  // enumerating devices. A frame can cover several 400 Hz physics samples.
  it.each([30, 50, 60, 90, 100, 120, 144, 165, 240])(
    "unloads on the first available reversal report at %i fps", async fps => {
      const { ffb, advance, reports } = rig();
      for (const interval of [5, 8]) {
        ffb._reportMs = interval;
        let tick = 0, late = 0, firstOpposite = null;
        for (let frame = 1; frame <= 2 * fps; frame++) {
          await advance(1000 / fps);
          const before = reports.length;
          while (tick < Math.floor(frame * 400 / fps)) {
            ffb.sample(++tick <= 400 ? 24 : -24, .0025, moving);
          }
          ffb.flush();
          if (frame === fps) expect(ffb.command).toBeCloseTo(-rackWeight(24) * .8 / 18, 3);
          if (frame <= fps) continue;
          if (reports.length !== before) expect(ffb.command).toBeGreaterThanOrEqual(0);
          if (ffb.command < 0) late += 1000 / fps;
          if (ffb.command > 0) firstOpposite ??= (frame - fps) * 1000 / fps;
        }
        expect(late).toBeLessThanOrEqual(interval);
        expect(firstOpposite).not.toBeNull();
        expect(firstOpposite).toBeLessThan(75);
        expect(ffb.command).toBeCloseTo(rackWeight(24) * .8 / 18, 3);
        ffb.release();
        await advance(12);
      }
    }
  );

  it("preserves the steady grip cue and a signed kerb pulse without a lingering pull", async () => {
    const { ffb, advance } = rig();
    const hold = async (torque, hints) => {
      for (let i = 0; i < 30; ++i) {
        await advance(10);
        for (let k = 0; k < 4; ++k) ffb.sample(torque, .0025, hints);
        ffb.flush();
      }
      return ffb.command;
    };
    const corner = await hold(8, moving);
    expect(corner).toBeCloseTo(-rackWeight(8) * .8 / 18, 3);
    expect(await hold(8, { ...moving, frontUndersteer: 1 })).toBeCloseTo(.78 * corner, 3);
    await hold(0, moving);
    for (const sign of [-1, 1]) {
      await advance(10);
      ffb.update(0, .0025, { ...moving, kerbDelta: sign });
      expect(sign * ffb.command).toBeLessThan(-.03);
      expect(await hold(0, moving)).toBe(0);
    }
    ffb.release();
  });
});

describe("WebHID force output", async () => {
  it.each([30, 50, 60, 90, 100, 120, 144, 165, 240])(
    "rejects false steering bias from a periodic load at %i fps",
    async fps => {
      const { ffb, advance, reports } = rig();
      // 6 N·m steady effort, plus a zero-mean 6 N·m ripple. At or below
      // 100 fps the ripple repeats exactly once per rendered frame. Sampling
      // only the last torque in each frame would turn it into a constant pull.
      const hz = Math.min(100, fps);
      let tick = 0, sum = 0, squared = 0, lastWrite = -Infinity;
      for (let frame = 1; frame <= 4 * fps; frame++) {
        await advance(1000 / fps);
        const before = reports.length;
        while (tick < Math.floor(frame * 400 / fps)) {
          const nm = 6 + 6 * Math.cos(2 * Math.PI * hz * (++tick / 400));
          ffb.sample(nm, 1 / 400);
        }
        ffb.flush();
        if (reports.length !== before) {
          expect(reports.length).toBe(before + 1);
          expect(performance.now() - lastWrite).toBeGreaterThanOrEqual(8);
          lastWrite = performance.now();
        }
        if (frame <= fps) continue;
        const residual = -ffb.command * ffb.maxNm / ffb.gain - 6;
        sum += residual;
        squared += residual ** 2;
      }
      expect(Math.abs(sum / (3 * fps))).toBeLessThan(0.1);
      expect(Math.sqrt(squared / (3 * fps))).toBeLessThan(1.1);
      ffb.neutral();
    }
  );

  it("keeps short impulses across a skipped frame and follows a steering reversal", async () => {
    const { ffb, advance, reports } = rig();
    ffb.gain = 1;
    ffb.maxNm = 30;
    ffb.update(0, .01);
    const step = async nm => {
      await advance(2.5);
      ffb.sample(nm, .0025);
      ffb.flush();
    };
    await step(12);
    await step(0);
    await step(0);
    expect(reports).toHaveLength(1);
    await step(0);
    expect(ffb.command).toBeCloseTo(-.1, 3);
    for (let i = 0; i < 8; ++i) await step(-12);
    expect(ffb.command).toBeCloseTo(.4, 4);
    expect(ffb.saturated).toBe(false);
    ffb.neutral();
  });

  it("discards stale catch-up torque and cancels buffered samples on pause", async () => {
    const { ffb, advance, reports, last } = rig();
    ffb.update(9, .05);
    await advance(150);
    for (let i = 0; i < 60; ++i) ffb.sample(-18, .0025);
    ffb.flush();
    expect(last()).toEqual(zero);
    await advance(10);
    ffb.sample(9, .0025);
    ffb.release();
    await advance(10);
    ffb.flush();
    expect(reports).toHaveLength(2);
    expect(ffb.smoothed).toBe(0);
  });

  it("coalesces torque behind a slow write but never defers a release", async () => {
    const { ffb, device, advance, reports, last } = rig();
    let finish;
    device.sendReport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    ffb.update(6, .01);
    await advance(12);
    ffb.update(-15, .01);
    expect(reports).toHaveLength(1);
    ffb.release();
    expect(last()).toEqual(zero);
    finish();
    await advance(12);
    ffb.flush();
    expect(reports).toHaveLength(2);
    ffb.update(6, .01);
    expect(ffb.command).toBeLessThan(0);
  });

  it("measures clipping by simulated duration including unchanged commands", async () => {
    const { ffb, reports, advance } = rig();
    ffb.update(27, .04);
    await advance(20);
    ffb.update(27, .02);
    expect(reports).toHaveLength(1);
    await advance(20);
    ffb.update(9, .02);
    ffb.release();
    expect(ffb.peakNm).toBeCloseTo(27);
    expect(ffb.saturatedSec / ffb.activeSec).toBeCloseTo(.75);
    ffb.resetStats();
    expect([ffb.peakNm, ffb.saturatedSec, ffb.activeSec]).toEqual([0, 0, 0]);
  });

  it("releases without another frame and does not resurrect a stopped slot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { ffb, last, reports, advance } = rig();
    ffb.update(10, .02);
    vi.advanceTimersByTime(99);
    expect(ffb.command).toBeLessThan(0);
    vi.advanceTimersByTime(1);
    expect(last()).toEqual(zero);
    await advance(20);
    ffb.update(11, .02);
    await ffb.stop();
    const total = reports.length;
    vi.advanceTimersByTime(500);
    expect(reports).toHaveLength(total);
    expect(last()[0]).toBe(0x13);
  });

  it("reports the signed wire command and honors the gain and relative inversion", async () => {
    const { ffb, reports, signed, advance } = rig();
    ffb.update(9, 0.05);
    expect(reports[0][0]).toBe(9);
    expect(signed()).toBe(Math.round(-0.4 * 32767));
    expect(ffb.command).toBe(signed() / 32767);
    expect(ffb.saturated).toBe(false);
    await advance(10);
    ffb.invert = true;
    ffb.gain = 1.5;
    ffb.update(9, 0.05);
    expect(signed()).toBe(Math.round(0.75 * 32767));
    expect(ffb.command).toBe(signed() / 32767);
    await advance(10);
    ffb.update(12, 0.05);
    expect(ffb.saturated).toBe(true);
    expect(ffb.command).toBeLessThan(1);
  });

  it("preserves low forces and limits both directions without increasing output", async () => {
    const { ffb, advance, signed } = rig();
    ffb.gain = 1;
    for (const sign of [-1, 1]) {
      let prev = 0;
      for (const level of [0, 0.25, 0.85, 0.90, 1, 1.1, 2, 100]) {
        await advance(60);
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
  ])("releases immediately on %s and recovers on valid samples", async (_, torque, dt, patch) => {
    const { ffb, advance, last, signed } = rig();
    ffb.update(32, 0.05);
    expect(ffb.saturated).toBe(true);
    await advance(1);
    Object.assign(ffb, patch);
    ffb.update(torque, dt);
    expect(last()).toEqual(zero);
    expect([ffb.smoothed, ffb.command, ffb.saturated]).toEqual([0, 0, false]);
    await advance(8);
    ffb.maxNm = 18;
    ffb.gain = 0.8;
    ffb.update(-9, 0.05);
    expect(signed()).toBe(Math.round(0.4 * 32767));
  });

  it("keeps telemetry aligned with rate-limited sends and releases on focus loss", async () => {
    const { ffb, reports, advance, last } = rig();
    ffb.update(5, 0.05);
    const first = ffb.command;
    await advance(7);
    ffb.update(32, 0.05);
    expect([reports.length, ffb.command, ffb.saturated]).toEqual([1, first, false]);
    await advance(1);
    ffb.update(32, 0.05);
    expect(ffb.saturated).toBe(true);
    await advance(49);
    ffb.update(32, 0.05);
    expect(reports.length).toBe(2);
    await advance(1);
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
    await advance(50);
    ffb.update(32, 0.05);
    await done;
    expect(reports).toHaveLength(3);
    expect(Array.from(reports[1][1])).toEqual(zero);
    expect(last()[0]).toBe(0x13);
    expect([ffb.command, ffb.saturated]).toEqual([0, false]);
    expect(device.close).toHaveBeenCalledOnce();
  });

  it("keeps the light car's rack inside the range of the wheel and heavier with speed", () => {
    // Typical rack torque in a corner at 50, 100, 150 and 200 km/h, and the most ever seen
    const wheel = [8.8, 9.9, 12, 16, 25.5].map(rackWeight);
    for (let i = 1; i < wheel.length; ++i) expect(wheel[i]).toBeGreaterThan(wheel[i - 1] + 0.8);
    expect(wheel[0]).toBeGreaterThan(9.5);
    expect(wheel.at(-1)).toBeLessThan(19);
    // The limiter starts at 85% of full output, gain 0.8 and 18 Nm
    expect(wheel.at(-1) / 18 * 0.8).toBeLessThan(0.85);
    expect(rackWeight(-12)).toBe(-rackWeight(12));
    expect(rackWeight(0)).toBe(0);
  });

  it("plays short signals that swing around zero and end by themselves", async () => {
    const { ffb, advance, signed } = rig();
    const hints = { speedMps: 60, steer: 0, rawSteer: 0 };
    let sum = 0, most = 0, ticks = 0;
    const run = async (n) => {
      for (let i = 0; i < n; ++i) {
        ffb.sample(0, 1 / 400, hints);
        if (i % 4 === 3) { await advance(10); ffb.flush(); if (ffb.lastValue !== null) { sum += signed(); most = Math.max(most, Math.abs(signed())); ++ticks; } }
      }
    };
    await run(40);
    expect(most).toBe(0);
    signal("limit", 1e9);
    await run(160);
    expect(most).toBeGreaterThan(400);
    expect(Math.abs(sum / ticks)).toBeLessThan(most * 0.1);
    most = 0;
    await run(40);
    expect(most).toBe(0);
    // A pause takes a signal with it
    ffb.signal("limit");
    ffb.neutral();
    await run(80);
    expect(most).toBe(0);
  });

  it("keeps synthetic yaw and slip out of pure rack and distinguishes countersteer", () => {
    const { ffb } = rig();
    ffb.gyroGain = 1;
    const force = (steer, pure, more = {}) => {
      ffb.release();
      ffb.pureRack = pure;
      ffb.sample(6, .0025, { speedMps: 50, steer, rawSteer: steer, yawRate: .4, ...more });
      return [ffb._tactileImpulse, ffb._usImpulse];
    };
    expect(force(-.22, true, { frontUndersteer: .95, frontLock: 1, kerbDelta: 1, shiftDir: 1 })).toEqual([0,0]);
    expect(force(.22, false)[0]).toBeCloseTo(0, 8);
    expect(force(-.22, false)[0]).toBeGreaterThan(0);
  });

  it("integrates 400 Hz tactile gyro, steering-velocity damping, progressive soft-lock, minForce & slew cap", async () => {
    const { ffb, advance } = rig();
    ffb.gain = 0.8;
    ffb.maxNm = 20;
    ffb.minForce = 0.08;
    ffb.dampingGain = 1.0;
    ffb.gyroGain = 1.0;

    // 1. Positive yaw-rate gyro adds +effNm (negative Fanatec HID command per CSL DD polarity)
    ffb.sample(0, 0.0025, { kerbDelta: 0, frontUndersteer: 0, speedMps: 45, steer: 0, yawRate: 1.2, frontLock: 0, rawSteer: 0 });
    await advance(10);
    ffb.flush();
    expect(ffb.command).toBeLessThan(-0.05);

    // 2. Soft-lock bumpstop opposes left over-rotation past rawSteer > 1.0 (+effNm restoring -> negative HID command)
    ffb.release();
    for (let i = 0; i < 8; i++) {
      ffb.sample(0, 0.0025, { kerbDelta: 0, frontUndersteer: 0, speedMps: 30, steer: 1.0, yawRate: 0, frontLock: 0, rawSteer: 1.18 });
    }
    await advance(10);
    ffb.flush();
    expect(ffb.command).toBeLessThan(-0.1);

    // 3. Impact slew limiter prevents sudden 1-tick wrist-breaking torque jump
    ffb.release();
    ffb.minForce = 0;
    ffb.sample(0, 0.0025, { kerbDelta: 0.01, frontUndersteer: 0, speedMps: 40, steer: 0, yawRate: 0, frontLock: 0, rawSteer: 0 });
    await advance(10);
    ffb.flush();
    const before = ffb.command;
    ffb.sample(120, 0.0025, { kerbDelta: 0.5, frontUndersteer: 0, speedMps: 40, steer: 0, yawRate: 0, frontLock: 0, rawSteer: 0 });
    await advance(10);
    ffb.flush();
    expect(Math.abs(ffb.command - before)).toBeLessThan(0.5);
  });
});
