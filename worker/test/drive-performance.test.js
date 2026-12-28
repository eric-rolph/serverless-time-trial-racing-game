import { expect, it, vi } from "vitest";
import { DrivePerformance } from "../public/js/drive-performance.js";
import { assessDrive, controlSummary } from "../../tools/drive-report.mjs";

it("calculates nearest ranks and aggregate fps, retaining foreground freezes", () => {
  const perf = new DrivePerformance();
  for (let i = 0; i < 100; ++i) perf.add(i === 0 ? 350 : i, 100 - i, i % 5 ? null : 2 + i, i % 4 ? 1 : .84);
  const log = perf.report();
  expect(log.frameMs).toEqual({ p50: 50, p95: 95, p99: 99, max: 350 });
  expect(log.busyMs).toEqual({ p50: 50, p95: 95, p99: 99, max: 100 });
  expect(log.gpuSamples).toBe(20);
  expect(log.gpuMs).toEqual({ p50: 47, p95: 92, p99: 97, max: 97 });
  expect(log.scale).toEqual({ min: .84, p50: 1, max: 1, belowNative: 25 });
  expect(log).toMatchObject({ over33: 67, over50: 50, frames: 100, seconds: 5.3, fps: 18.868, enoughData: false });
});

it("does not invent data on unsupported drivers, invalid samples or a new race", () => {
  const perf = new DrivePerformance();
  const empty = perf.report();
  expect(empty).toMatchObject({ frames: 0, seconds: 0, fps: 0, frameMs: null, busyMs: null, gpuMs: null, scale: null });
  for (const invalid of [null, NaN, Infinity, -5, 0, "16"]) perf.add(invalid, 1, 4, 1);
  expect(perf.report()).toEqual(empty);
  perf.add(1000 / 30, 0, 0, 0);
  perf.add(50, NaN, -3, 1.5);
  perf.add(30, -4, Infinity, null);
  expect(perf.report()).toMatchObject({ frames: 3, busySamples: 1, gpuSamples: 0, gpuMs: null,
    scaleSamples: 0, scale: null, over50: 0, over33: 1 });
  perf.reset();
  expect(perf.report()).toEqual(empty);
  perf.add(8, 2, null, .6);
  expect(perf.report()).toMatchObject({ frames: 1, frameMs: { max: 8 }, scale: { min: .6, belowNative: 1 } });
});

it("counts only sustained measurements, independent of performance level", () => {
  const perf = new DrivePerformance();
  for (let i = 0; i < 3599; ++i) perf.add(1000 / 60, 6, null, 1);
  expect(perf.report().enoughData).toBe(false);
  perf.add(1000 / 60, 6, null, 1);
  expect(perf.report()).toMatchObject({ seconds: 60, frames: 3600, fps: 60, enoughData: true });
  perf.reset();
  for (let i = 0; i < 60; ++i) perf.add(1000, 950, null, .6);
  expect(perf.report().enoughData).toBe(false);
  for (let i = 0; i < 240; ++i) perf.add(100, 95, null, .6);
  expect(perf.report().enoughData).toBe(true);
});

it("evicts exactly the oldest frames and all their measurements without disturbing a live report", () => {
  const perf = new DrivePerformance();
  perf.add(100, 80, 44, .6);
  for (let i = 0; i < 16383; ++i) perf.add(10, 2, null, 1);
  const old = perf.report();
  expect(old.truncated).toBe(false);
  perf.add(10, 1, null, 1);
  expect(perf.report()).toMatchObject({ frames: 16384, totalFrames: 16385, truncated: true, seconds: 163.84,
    fps: 100, busyMs: { max: 2 }, frameMs: { max: 10 }, gpuSamples: 0, over50: 0, scale: { belowNative: 0 } });
  expect(old.frameMs.max).toBe(100);
});

it("locates long frames after wrap and caps the exported detail", () => {
  const perf = new DrivePerformance();
  perf.add(500, 80, null, 1, 1);
  for (let i = 0; i < 16370; i++) perf.add(10, 2, null, 1, 4);
  for (let i = 0; i < 14; i++) perf.add(200-i, 88, 1, 1, 6);
  const report = perf.report();
  expect(report.hitches).toHaveLength(12);
  expect(report.over50).toBe(14);
  expect(report.hitches[0]).toEqual({ frame: 16372, atSec: 163.7, frameMs: 200,
    busyMs: 88, programsBefore: 4, programsAfter: 6 });
  expect(report.hitches.at(-1).frameMs).toBe(189);
});

it("downloads only performance measurements and allowlisted display context", async () => {
  const perf = new DrivePerformance(), meta = { mode: "mixed", width: 1920, height: 1080, targetFps: 60 };
  perf.add(17, 5, 8, 1);
  const anchor = { click: vi.fn() }, create = vi.fn(() => "blob:local"), revoke = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal("document", { createElement: () => anchor });
  vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });
  try {
    perf.download({ ...meta, player: "name", track: "name", network: "invite", version: "ignored" });
    expect(anchor).toMatchObject({ href: "blob:local", download: "apex-drive.json" });
    expect(anchor.click).toHaveBeenCalledOnce();
    const saved = JSON.parse(await create.mock.calls[0][0].text());
    expect(saved).toEqual(perf.report(meta));
    expect(saved).toMatchObject(meta);
    expect(saved).not.toHaveProperty("network");
    expect(perf.report({ mode: "name", width: "host", height: {}, targetFps: NaN })).toEqual(perf.report());
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:local");
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("separates target pacing from native resolution, incomplete data and invalid files", () => {
  const perf = new DrivePerformance(), meta = { mode: "solo", width: 1920, height: 1080, targetFps: 60 };
  expect(() => assessDrive(perf.report())).toThrow();
  for (let i = 0; i < 3600; ++i) perf.add(1000 / 60, 4, null, .84);
  expect(assessDrive(perf.report())).toMatchObject({ status: "incomplete" });
  expect(assessDrive(perf.report(meta))).toMatchObject({ status: "pass", fullScale: false });
  for (const mode of ["practice2", "practice4"])
    expect(assessDrive(perf.report({ ...meta, mode })).status).toBe("pass");
  expect(assessDrive(perf.report(meta), true)).toMatchObject({ status: "miss" });
  expect(() => assessDrive({ ...perf.report(meta), seconds: 600 })).toThrow();
  perf.add(80, 72, null, 1);
  expect(assessDrive(perf.report(meta))).toMatchObject({ status: "miss", misses: ["at least 60 fps average", "no frames over 50 ms"] });
});

it("reports each applied input once, including catch-up groups in the same submitted frame", () => {
  const perf = new DrivePerformance();
  perf.add(17, 5, 8, 1);
  const meta = { mode: "mixed", player: "private", network: "invite" };
  perf.control(5000, 5005, 5121);
  perf.control(5025, 5025.5, 5122);
  expect(perf.report(meta)).not.toHaveProperty("controls");
  perf.submit(5158);
  perf.submit(5164);
  const report = perf.report(meta);
  expect(report.controls).toEqual({
    groups: 2, totalGroups: 2, truncated: false,
    sampleLateMs: { p50: .5, p95: 5, p99: 5, max: 5 },
    sampleToPhysicsMs: { p50: 96.5, p95: 116, p99: 116, max: 116 },
    dueToPhysicsMs: { p50: 97, p95: 121, p99: 121, max: 121 },
    sampleToSubmitMs: { p50: 132.5, p95: 153, p99: 153, max: 153 },
    over150: 1,
  });
  expect(JSON.stringify(report)).not.toMatch(/private|invite|5005|5158/);
  expect(controlSummary(undefined)).toBeUndefined();
  expect(() => controlSummary({ ...report.controls, totalGroups: 0 })).toThrow();
  const safe = controlSummary({ ...report.controls, player: "private",
    sampleLateMs: { ...report.controls.sampleLateMs, player: "private" } });
  expect(safe.dueToPhysicsMs.p95).toBe(121);
  expect(safe.sampleToPhysicsMs.p95).toBe(116);
  expect(JSON.stringify(safe)).not.toContain("private");
  for (const mode of ["practice2", "practice4"])
    expect(perf.report({ mode })).toMatchObject({ mode, controls: { groups: 2 } });
  for (const mode of ["ai", "solo", "unknown", null]) expect(perf.report({ mode })).not.toHaveProperty("controls");
  perf.control(5200, 5201, 5290);
  perf.reset();
  perf.submit(5298);
  expect(perf.report(meta)).not.toHaveProperty("controls");
});

it("rejects invalid group clocks and keeps the most recent 8,192 complete measurements", () => {
  const perf = new DrivePerformance(), meta = { mode: "online" };
  for (const row of [[null, 2, 3], [1, NaN, 3], [1, 2, Infinity], [2, 1, 3], [1, 3, 2], [1, 2, 7]])
    perf.control(...row);
  perf.submit(5);
  perf.control(1, 2, 3);
  perf.submit(NaN);
  expect(perf.report(meta)).not.toHaveProperty("controls");
  perf.control(0, 12, 150);
  perf.submit(165);
  for (let i = 1; i <= 8192; ++i) {
    perf.control(25 * i, 25 * i + 1, 25 * i + 98);
    perf.submit(25 * i + 102);
  }
  expect(perf.report(meta).controls).toMatchObject({
    groups: 8192, totalGroups: 8193, truncated: true, over150: 0,
    sampleLateMs: { max: 1 }, dueToPhysicsMs: { max: 98 }, sampleToPhysicsMs: { max: 97 },
    sampleToSubmitMs: { p95: 101, max: 101 },
  });
});
