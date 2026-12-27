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

function display(gl = adapter()) {
  let clock = 0;
  const nodes = {}, handlers = {};
  const ui = { hidden: false,
    addEventListener(k, fn) { handlers[k] = fn; },
    getElementById(k) { return nodes[k] ??= { addEventListener() {}, checked: k === "postFx", value: "60", options: [] }; },
  };
  vi.stubGlobal("document", ui);
  vi.stubGlobal("window", ui);
  vi.stubGlobal("performance", { now: () => clock });
  vi.stubGlobal("localStorage", { getItem() { return null; }, setItem() {} });
  const renderer = { getContext: () => gl, domElement: ui, info: { programs: [] } };
  const controls = graphicsControls(renderer, { enabled: true, scale: 1 });
  function frame(t, busy, phase, mode = "ai") {
    clock = t;
    controls.begin(t, true, mode);
    clock += busy;
    controls.end(phase);
  }
  return { controls, frame, gl, ui, handlers };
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
