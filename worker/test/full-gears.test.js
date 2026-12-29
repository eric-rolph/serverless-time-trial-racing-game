import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { drive } from "../../tools/full-gears.mjs";
import { Sim, STATUS, DT_MS } from "../public/js/sim.js";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));

describe.each([false, true])("stock AR-01 straight, wet=%s", wet => {
  it("engages each gear, measures real dips and compares equal windows from the same state", async () => {
    const run = await drive(kernel, wet, false), cross = await drive(kernel, wet, false, true);
    expect(run.reasons).toEqual([]);
    expect(cross.reasons).toEqual([]);
    expect(run.unreached).toEqual([]);
    expect(run.shifts.map(s => s.engaged.gear)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    for (const shift of run.shifts) {
      expect(shift.engaged.gear).toBe(shift.request.gear + 1);
      expect(shift.request.rpm).toBeGreaterThanOrEqual(shift.trigger === "rpm" ? 7250 : 5500);
      expect(shift.engaged.rpm).toBeLessThan(shift.request.rpm);
      expect(shift.delayMs).toBe(29 * DT_MS); // request tick plus 28 cut ticks
      expect(shift.minKmh).toBeLessThan(shift.request.kmh);
    }
    expect(run.splits[100].ms).toBeLessThan(run.splits[200].ms);
    expect(run.splits[200].m).toBeLessThan(run.splits[290].m);
    expect(run.eighthMeans.map(w => w.toS)).toEqual([5,10,15,20,25,30,35,40,45,50]);
    expect(cross.checkpoint).toEqual(run.checkpoint);
    expect(cross.eighthMeans.slice(0, 4)).toEqual(run.eighthMeans.slice(0, 4));
    expect(cross.trace).not.toBe(run.trace);
    expect(run.end.hash).not.toBe(cross.end.hash);
  });

  it("steps the hydraulic line from closed throttle, separates front lock from idle and repeats", async () => {
    const run = await drive(kernel, wet, true);
    expect(run.reasons).toEqual([]);
    const { brake, lift, end } = run;
    expect(brake.entry.ms - lift.ms).toBe(100);
    expect(brake.entry.kmh).toBeLessThan(lift.kmh);
    expect(brake.entry.pressure).toBe(0);
    expect(brake.samples[0].pressure).toBeGreaterThan(0);
    expect(brake.samples[0].pressure).toBeLessThan(.95);
    expect(brake.pressure95Ms).toBeLessThan(100);
    for (const wheel of brake.wheels) expect(wheel.loadN[0]).toBeGreaterThan(250);
    for (const front of brake.wheels.slice(0, 2)) {
      expect(front.firstLockMs).toBeLessThan(brake.idleMs);
      expect(front.lockTicks).toBeGreaterThan(0);
    }
    for (const rear of brake.wheels.slice(2)) expect(rear.firstLockMs).toBeUndefined();
    expect(brake.splits[.5].m).toBeGreaterThan(brake.splits[100].m);
    expect(end.kmh).toBeLessThan(.5);
    expect(end.rpm).toBeCloseTo(900);
    expect(await drive(kernel, wet, true)).toEqual(run);
  });
});

it("preserves the failed tick instead of counting an off-track drive", async () => {
  const step = Sim.prototype.step;
  const mock = vi.spyOn(Sim.prototype, "step").mockImplementationOnce(function (...args) {
    return step.apply(this, args) | STATUS.OFF_TRACK;
  });
  try {
    const run = await drive(kernel, false, false);
    expect(mock).toHaveBeenCalledWith(0, 65535, 0, 0);
    expect(run.offTrack).toBe(true);
    expect(run.reasons).toContain("off track");
    expect(run.firstIssue.tick).toBe(1);
    expect(run.splits).toEqual({});
    expect(run.unreached).toContain(8);
  } finally {
    mock.mockRestore();
  }
});
