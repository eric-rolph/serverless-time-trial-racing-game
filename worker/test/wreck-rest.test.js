import { describe, expect, it } from "vitest";
import { MIN, SIDE, WreckRest } from "../public/js/wreck-rest.js";

/** Rolls along +z by a list of [seconds, metres a second]; calls each(t, rest). */
function drive(legs, { slope = 0, driven = false, each = null, dt = 1 / 60 } = {}) {
  const r = new WreckRest(); let z = 0, t = 0;
  for (const [sec, v] of legs) for (let k = 0; k < sec / dt; k++) { z += v * dt; t += dt; r.update(dt, 0, z, 0, v, 0, slope, driven); each?.(t, r, z); }
  return r;
}

describe("is the car at rest?", () => {
  it("a car that has stopped is approached after two seconds, not before", () => {
    let first = 0;
    drive([[4, 3], [6, 0]], { each: (t, r) => { if (r.stands && !first) first = t; } });
    expect(first).toBeGreaterThan(5.9); expect(first).toBeLessThan(8);
  });
  it("help is called for a car that has stopped: it counts as standing", () => {
    let first = 0; drive([[5, 0]], { each: (t, r) => { if (r.stands && !first) first = t; } });
    expect(first).toBeLessThan(0.1);
  });
  it.each([0.3, 1, 3, 8])("knows a car that rolls at %f m/s", (v) => {
    const r = drive([[3, 0], [2, v]]);
    expect(r.rolls).toBe(true); expect(r.moving).toBe(true);
    expect(r.away(0, r.z + MIN - 3)).toBe(false);
    expect(r.away(0, r.z - MIN - 4)).toBe(true);
    if (v >= 3) expect(r.away(0, r.z + 12)).toBe(false); // in its way, however far off that seems
    expect(r.away(SIDE + 1.5, r.z)).toBe(true);
  });
  it("a push that is over in a moment is none of this", () => {
    let moved = false; drive([[3, 0], [0.3, 0.4], [3, 0]], { each: (t, r) => { moved ||= r.moving; } });
    expect(moved).toBe(false);
  });
  it("every new start costs more patience, and is forgotten in the end", () => {
    const waits = []; let was = true, at = 0, starts = 0;
    const r = drive([[3, 0], [2, 1], [8, 0], [2, 1], [10, 0], [2, 1], [12, 0], [60, 0]], { driven: true, each: (t, r) => {
      if (t > 3 && r.v === 0 && r.stands && !was) waits.push(t - at); if (r.v > 0) at = t; was = r.stands; starts = Math.max(starts, r.starts);
    } });
    expect(waits.length).toBe(3); expect(waits[0]).toBeGreaterThan(2); expect(waits[1]).toBeGreaterThan(waits[0] + 1); expect(waits[2]).toBeGreaterThan(waits[1] + 1);
    expect(starts).toBe(3); expect(r.starts).toBe(0);
  });
  it("on a slope only wedges or hands make it safe, and a slow one with nobody in it can be caught", () => {
    const r = drive([[5, 0]], { slope: 0.05 });
    expect(r.stands).toBe(true); expect(r.loose).toBe(true);
    r.update(1 / 60, 0, 0, 0, 0, 0, 0.05, false, true); expect(r.loose).toBe(false);
    expect(drive([[2, 0], [2, 0.8]], { slope: 0.05 }).slow).toBe(true);
    expect(drive([[2, 0], [2, 0.8]], { slope: 0.05, driven: true }).slow).toBe(false);
    expect(drive([[2, 0], [2, 3]], { slope: 0.05 }).slow).toBe(false);
  });
});
