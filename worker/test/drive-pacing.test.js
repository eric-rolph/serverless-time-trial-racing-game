import { expect, it } from "vitest";
import { DrivePerformance } from "../public/js/drive-performance.js";
import { assessDrive } from "../../tools/drive-report.mjs";

const meta = { width: 1920, height: 1080, mode: "ai", targetFps: 60 };
const synthetic = (n, time, downsample = -1) => {
  const perf = new DrivePerformance();
  for (let i = 0; i < n; i++) perf.add(time(i), 3, i % 2 ? null : 7, i === downsample ? .8 : 1);
  return JSON.parse(JSON.stringify(perf.report(meta)));
};

it("rejects a smooth p99 when exactly the slowest 1% are 30 ms", () => {
  const r = synthetic(4000, i => i % 100 ? 16 : 30);
  expect(r.frameMs.p99).toBe(16);
  const result = assessDrive(r, true);
  expect(result.status).toBe("miss");
  expect(result.misses).toEqual(["1% low at least 50 fps"]);
  expect(result.pacing.low1Fps).toBeCloseTo(1000 / 30, 6);
  expect(result.pacing.meanFps).toBeCloseTo(1000 / 16.14, 6);
  expect(result.pacing.p99Ms).toBe(16);
  expect(result.pacing.worstMs).toBe(30);
});

it("rounds each tail count up and inverts its mean frame time", () => {
  const r = synthetic(4001, i => i < 2 ? 40 : i < 3 ? 25 : i < 41 ? 20 : 15);
  const { pacing } = assessDrive(r);
  expect(pacing.slowest1Frames).toBe(41);
  expect(pacing.slowest01Frames).toBe(5);
  expect(pacing.low1Fps).toBeCloseTo(41000 / (80 + 25 + 38 * 20), 6);
  expect(pacing.low01Fps).toBeCloseTo(5000 / (80 + 25 + 40), 6);
  expect(pacing.p95Ms).toBe(15);
  expect(pacing.p99Ms).toBe(20);
});

it("checks the full-precision 60/50 limits without rounding a miss into a pass", () => {
  const boundary = synthetic(3600, () => 1000 / 60);
  expect(assessDrive(boundary, true).status).toBe("pass");
  const slow = synthetic(3600, () => 1000 / 59.9999);
  expect(slow.fps).toBe(60);
  expect(assessDrive(slow).misses).toContain("at least 60 fps average");
  for (const time of [20, 20.0001]) {
    const r = synthetic(4000, i => i < 40 ? time : 16);
    expect(assessDrive(r, true).status).toBe(time === 20 ? "pass" : "miss");
  }
  const tooShort = synthetic(3600, () => 59999.9 / 3600);
  expect(tooShort.seconds).toBe(60);
  expect(tooShort.enoughData).toBe(false);
  expect(assessDrive(tooShort).status).toBe("incomplete");
});

it("retains raw chronological measurements and reports initial stalls without excluding them", () => {
  const r = synthetic(4000, i => i === 0 ? 304 : i === 3900 ? 53 : 16);
  expect(r.version).toBe(2);
  expect(r.series.frameMs.slice(0, 3)).toEqual([304, 16, 16]);
  expect(r.series.gpuMs.slice(0, 3)).toEqual([7, null, 7]);
  expect(r.series.busyMs.slice(0, 3)).toEqual([3, 3, 3]);
  expect(r.series.frameMs[3900]).toBe(53);
  const result = assessDrive(r);
  expect(result.pacing.startup).toMatchObject({ over50: 1, worstMs: 304 });
  expect(result.pacing.worstMs).toBe(304);
  expect(result.pacing.low1Fps).toBeCloseTo(40000 / (304 + 53 + 38 * 16), 6);
  expect(result.misses).toContain("no frames over 50 ms");
});

it("marks a wrapped trace incomplete, keeping its order and independent samples", () => {
  const r = synthetic(16386, i => i < 2 ? 90 : i === 2 ? 17 : i === 16385 ? 19 : 16, 2);
  expect(r.series.firstFrame).toBe(3);
  expect(r.series.frameMs[0]).toBe(17);
  expect(r.series.frameMs.at(-1)).toBe(19);
  expect(r.series.scale[0]).toBeCloseTo(.8);
  const result = assessDrive(r);
  expect(result.status).toBe("incomplete");
  expect(result.pacing.startup).toBeNull();
  expect(result.fullScale).toBe(false);
});

it("requires a continuous run, bounds focus churn and never records a wall clock", () => {
  const perf = new DrivePerformance();
  const start = 123456789;
  for (let i = 0; i < 2000; ++i) perf.add(16, 3, null, 1, 0, 0, start + i * 16);
  perf.interrupt("private text");
  for (let i = 2000; i < 4000; ++i) perf.add(16, 3, null, 1, 0, 0, start + i * 16 + 400);
  const old = perf.report(meta);
  expect(old.series.breaks).toEqual([{ afterFrame: 2000, reason: "inactive", skippedMs: 400 }]);
  expect(assessDrive(old, true)).toMatchObject({ status: "incomplete", missing: ["continuous foreground run"] });
  expect(JSON.stringify(old)).not.toMatch(/123456789|private text/);
  for (let i = 0; i < 700; i++) {
    perf.interrupt("hidden");
    perf.add(16, 2, 1, 1);
  }
  const repeated = perf.report(meta);
  expect(repeated.series.breaks).toHaveLength(64);
  expect(repeated.series.breakCount).toBe(701);
  expect(old.series.breaks).toHaveLength(1);
  expect(assessDrive(repeated).status).toBe("incomplete");
});

it("never promotes a legacy aggregate or a proxy to verified hardware", () => {
  const r = synthetic(4000, () => 16);
  for (const environment of ["windows-vm", "linux-vm", "development", "target-candidate"]) {
    const measured = assessDrive(r, true, environment);
    expect(measured.status).toBe("pass");
    expect(measured.environment).toBe(environment);
    expect(measured.targetVerified).toBe(false);
  }
  const legacy = { ...r, version: 1 };
  delete legacy.series;
  expect(assessDrive(legacy, true)).toMatchObject({ status: "incomplete", pacing: null, targetVerified: false });
  const vm = { ...r, profile: { environment: "windows-vm" } };
  expect(assessDrive(vm, true)).toMatchObject({ proxy: true, environment: "windows-vm", targetVerified: false });
  expect(() => assessDrive(vm, true, "target-candidate")).toThrow();
  expect(() => assessDrive(r, true, "private computer name")).toThrow();
  vm.profile.diagnostic = true;
  expect(assessDrive(vm, true)).toMatchObject({ status: "incomplete", missing: ["uninstrumented run"] });
  expect(assessDrive({ ...r, profile: { valid: false } }).status).toBe("incomplete");
});

it("checks raw counts, timing, scale and asynchronous GPU holes against the summary", () => {
  const r = synthetic(4000, i => i ? 16 : 19);
  for (const change of [
    x => { delete x.series; }, x => x.series.frameMs.pop(), x => { x.series.frameMs[5] = null; },
    x => { x.series.frameMs[5] = -2; }, x => { x.series.frameMs[0] = 17; },
    x => { x.series.scale[2] = .9; }, x => { x.series.gpuMs[1] = 4; },
    x => { x.series.busyMs[1] = NaN; }, x => { x.fps = 65; },
    x => { x.truncated = true; }, x => { x.series.firstFrame = 5; },
  ]) {
    const copy = structuredClone(r);
    change(copy);
    expect(() => assessDrive(copy, true)).toThrow();
  }
});
