import { afterEach, describe, expect, it, vi } from "vitest";
import { DrivePerformance } from "../public/js/drive-performance.js";
import { FrameBudget, GpuTimer, QueryCadence } from "../public/js/frame-budget.js";
import { graphicsControls } from "../public/js/graphics.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("sampling alternating mirrors and the six paint faces", () => {
  it.each([30, 60, 90, 120, 144, 165, 240])("covers all twelve phases at %i Hz without extra queries", hz => {
    const schedule = new QueryCadence(), phases = new Array(12).fill(0);
    let previous = -Infinity;
    for (let frame = 0, n = 0; n < 72 && frame < 1000; ++frame) {
      const now = frame * 1000 / hz;
      if (schedule.due(now)) {
        expect(now - previous).toBeGreaterThanOrEqual(48);
        phases[frame % 12]++;
        previous = now;
        n++;
      }
    }
    expect(phases).toEqual(new Array(12).fill(6));
    schedule.reset();
    expect(schedule.due(3)).toBe(true);
    expect(schedule.due(5000)).toBe(true);
    expect(schedule.due(5017)).toBe(false);
  });

  it("keeps the submitting CPU time when a query is delayed or disjoint", () => {
    const gl = adapter(), timer = new GpuTimer(gl);
    timer.begin();
    const a = timer.end();
    a.busyMs = 17;
    a.frame = 8;
    a.drive = {};
    gl.ready = false;
    timer.begin();
    timer.end().busyMs = 3;
    expect(timer.poll()).toBeNull();
    expect(timer.completed).toBeNull();
    gl.ready = true;
    expect(timer.poll()).toBe(12);
    expect(timer.completed).toMatchObject({ busyMs: 17, frame: 8 });
    timer.begin();
    expect(timer.end()).toMatchObject({ busyMs: 0, frame: -1, drive: null });
    gl.disjoint = true;
    expect(timer.poll()).toBeNull();
    expect(timer.completed).toBeNull();
    expect(gl.deleteQuery).toHaveBeenCalledTimes(2);
    timer.begin();
    timer.clear();
    expect(gl.endQuery).toHaveBeenCalledTimes(4);
    expect(timer.end()).toBeUndefined();
  });

  it("drops late results from overwritten slots and forgets old reflection counts", () => {
    const drive = new DrivePerformance();
    const old = drive.add(34, 4, null, 1, 7, 1);
    for (let n = 0; n < 16384; n++) drive.add(15, 3, null, 1);
    for (const bad of [old, -1, 1.5, 16385, NaN]) drive.resolveGpu(bad, 27);
    expect(drive.report()).not.toHaveProperty("paintProbe");
    expect(drive.report().gpuSamples).toBe(0);
    const n = drive.add(27, 4, null, 1, 9, 2);
    drive.add(18, 2, null, 1, 9, 1);
    drive.resolveGpu(n, 22);
    const result = drive.report();
    expect(result.gpuSamples).toBe(1);
    expect(result.paintProbe).toMatchObject({
      noFace: { frames: 16382, gpuSamples: 0 },
      face: { frames: 1, gpuSamples: 0, frameMs: { max: 18 } },
      faceAndFilter: { frames: 1, gpuSamples: 1, frameMs: { max: 27 }, gpuMs: { max: 22 } },
    });
    drive.reset();
    expect(drive.report()).not.toHaveProperty("paintProbe");
  });
});

function adapter() {
  return {
    drawingBufferWidth: 1920, drawingBufferHeight: 1080, ready: true, disjoint: false, cost: 12,
    QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4,
    getExtension: k => k.startsWith("EXT_disjoint") ? { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 } : null,
    getParameter() { return this.disjoint; },
    getQueryParameter(q, which) { return which === 3 ? this.ready : q.time; },
    createQuery: () => ({}), deleteQuery: vi.fn(), endQuery: vi.fn(),
    beginQuery(k, q) { q.time = this.cost * 1e6; },
  };
}

function display(gl = adapter(), picture = null) {
  let clock = 0;
  const nodes = {}, handlers = {};
  const ui = { hidden: false,
    addEventListener(k, fn) { handlers[k] = fn; },
    getElementById(k) { return nodes[k] ??= { addEventListener() {}, checked: k === "postFx", value: "60", options: [] }; },
  };
  vi.stubGlobal("document", ui);
  vi.stubGlobal("window", ui);
  vi.stubGlobal("performance", { now: () => clock });
  const store = new Map();
  vi.stubGlobal("localStorage", { getItem(key) { return store.get(key) ?? null; }, setItem(key, value) { store.set(key, value); } });
  const renderer = { getContext: () => gl, domElement: ui, info: { programs: [] } };
  const pipeline = { enabled: true, scale: 1 };
  const controls = graphicsControls(renderer, pipeline, picture);
  function frame(t, busy, phase, mode = "ai") {
    clock = t;
    controls.begin(t, true, mode);
    clock += busy;
    controls.end(phase);
  }
  return { controls, frame, gl, ui, handlers, pipeline };
}

it("pairs a delayed result with its originating drive, reflection pass and CPU cost", () => {
  const sample = vi.spyOn(FrameBudget.prototype, "sample");
  const { controls, frame, gl } = display();
  gl.ready = false;
  gl.cost = 23;
  frame(10, 14, 2);
  gl.cost = 6;
  frame(27, 5, 0);
  frame(60, 2, 1);
  expect(controls.driveReport().gpuSamples).toBe(0);
  gl.ready = true;
  frame(110, 7, 0);
  expect(sample).toHaveBeenCalledWith(23, 14);
  frame(160, 2, 0);
  expect(sample).toHaveBeenCalledWith(6, 2);
  expect(controls.driveReport().paintProbe).toMatchObject({
    noFace: { frames: 2, gpuSamples: 0 },
    face: { frames: 1, gpuMs: { max: 6 }, busyMs: { max: 2 } },
    faceAndFilter: { frames: 1, gpuMs: { max: 23 }, busyMs: { max: 14 } },
  });
});

it("never credits an old drive, menu or hidden tab to a new one", () => {
  const { controls, frame, gl, ui, handlers } = display();
  gl.ready = false;
  frame(10, 11, 2);
  frame(27, 4, 0);
  frame(44, 6, 1, "solo");
  gl.ready = true;
  frame(61, 3, 1, "solo");
  expect(controls.driveReport()).toMatchObject({ mode: "solo", frames: 1, gpuSamples: 0 });
  ui.hidden = true;
  handlers.visibilitychange();
  frame(400, 1, 2, null);
  ui.hidden = false;
  handlers.visibilitychange();
  frame(550, 3, 1, "solo");
  frame(601, 5, 0, "solo");
  expect(controls.driveReport()).toMatchObject({ frames: 2, gpuSamples: 1, paintProbe: {
    face: { frames: 2, gpuSamples: 1 }, faceAndFilter: { frames: 0, gpuSamples: 0 },
  } });
});

it.each([true, false])("relieves sustained missed refreshes only on automatic detail (automatic=%s)", automatic => {
  const picture = { automatic: () => automatic, people: vi.fn(), apply: vi.fn() };
  const { frame, gl, pipeline } = display(adapter(), picture);
  gl.cost = 5;
  let now = 1;
  for (let i = 0; i < 600; i++) frame(now += i % 4 ? 16.67 : 33.33, 17);
  expect(pipeline.processorBound).toBe(true);
  expect(pipeline.scale).toBe(1);
  expect(picture.people.mock.calls).toEqual(automatic ? [["low"]] : []);
  for (let i = 0; i < 80; i++) frame(now += 16.67, 6);
  expect(pipeline.processorBound).toBe(true);
  for (let i = 0; i < 140; i++) frame(now += 16.67, 6);
  expect(pipeline.processorBound).toBe(false);
  expect(picture.people.mock.calls).toEqual(automatic ? [["low"], ["high"]] : []);
  expect(picture.apply).not.toHaveBeenCalled();
});

it("retains a visible stall but never bridges blur, hidden or menu periods", () => {
  const { controls, frame, handlers, ui } = display();
  frame(10, 2); frame(28, 3); frame(428, 4);
  handlers.blur();
  frame(460, 11);
  handlers.focus();
  frame(2100, 5); frame(2115, 6);
  // A focus round trip may happen entirely between callbacks.
  handlers.blur(); handlers.focus();
  frame(2930, 8); frame(2947, 7);
  ui.hidden = true;
  handlers.visibilitychange();
  frame(6000, 29);
  ui.hidden = false;
  handlers.visibilitychange();
  frame(7000, 13); frame(7016, 10);
  frame(7050, 5, 0, null);
  frame(8000, 7); frame(8012, 9);
  frame(8050, 4, 0, null);
  const r = controls.driveReport();
  expect(r.series.frameMs).toEqual([18, 400, 15, 17, 16, 12]);
  expect(r.series.busyMs).toEqual([2, 3, 5, 8, 13, 7]);
  expect(r.series.breakCount).toBe(4);
  expect(r.series.breaks).toEqual([
    { afterFrame: 2, reason: "unfocused", skippedMs: 1672 },
    { afterFrame: 3, reason: "unfocused", skippedMs: 815 },
    { afterFrame: 4, reason: "hidden", skippedMs: 4053 },
    { afterFrame: 5, reason: "inactive", skippedMs: 984 },
  ]);
  expect(r.over50).toBe(1);
  controls.resetDrive();
  frame(8500, 2); frame(8516, 4);
  expect(controls.driveReport().series).toMatchObject({ firstFrame: 1, breakCount: 0, breaks: [], frameMs: [16] });
});

it("can lower automatic detail without a GPU timer at the CPU resolution floor", () => {
  const picture = { automatic: () => true, people: vi.fn(), apply: vi.fn() };
  const { frame, pipeline, controls } = display({ ...adapter(), getExtension: () => null }, picture);
  let now = 1;
  for (let i = 0; i < 400; i++) frame(now += 33.33, 17);
  expect(pipeline.scale).toBe(.84);
  expect(pipeline.processorBound).toBe(true);
  expect(picture.apply).not.toHaveBeenCalled();
  controls.begin(now + 33, false);
  controls.end();
  controls.begin(now + 1000, false);
  controls.end();
  expect(picture.apply.mock.calls).toEqual([["medium"]]);
  expect(controls.level).toBe("medium");
});

it("never learns from hidden or stale GPU results", () => {
  const picture = { automatic: () => true, apply: vi.fn(), finer: vi.fn() };
  const { frame, gl, controls, ui, handlers } = display(adapter(), picture);
  gl.cost = 4;
  let now = 1;
  for (let i = 0; i < 400; i++) frame(now += 16.67, 6);
  ui.hidden = true;
  handlers.visibilitychange();
  for (let i = 0; i < 400; i++) frame(now += 16.67, 6);
  ui.hidden = false;
  handlers.visibilitychange();
  gl.ready = false;
  for (let i = 0; i < 400; i++) frame(now += 16.67, 6);
  controls.begin(now + 33, false);
  controls.end();
  controls.begin(now + 1000, false);
  controls.end();
  expect(controls.fine).toBe(1);
});

it.each(["medium", "low"])("clears learned and active supersampling on a manual %s choice", level => {
  const picture = { automatic: () => true, apply: vi.fn(), finer: vi.fn() };
  const { frame, gl, controls } = display(adapter(), picture);
  gl.cost = 4;
  let now = 1;
  for (let i = 0; i < 800; i++) frame(now += 16.67, 6);
  controls.begin(now + 33, false);
  controls.end();
  controls.begin(now + 1000, false);
  controls.end();
  expect(controls.fine).toBe(1.25);
  controls.choose(level);
  expect(controls.fine).toBe(1);
  expect(picture.finer.mock.calls).toEqual([[1.25], [1]]);
  expect(JSON.parse(localStorage.getItem("sttr-picture-learned"))[0].fine).toBeUndefined();
});
