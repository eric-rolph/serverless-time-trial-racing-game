import { beforeAll, describe, expect, it } from "vitest";
import { loadModules } from "../../tools/crew_clip.mjs";
import { observe } from "../../tools/rail-clearance.mjs";
import { grip, rigFor } from "../../tools/rollover-grip.mjs";

describe("a tipped car beside the barrier", () => {
  let m;
  beforeAll(async () => { m = await loadModules(); }, 60_000);

  it.each([
    ["club", 435, 48], ["gp", 1465, 30], ["club", 1280, 60], ["rot-916937", 1885, 48],
  ])("%s case %i keeps four people on clear ground at %i Hz", (circuit, n, fps) => {
    const r = observe(rigFor(m, circuit, 313), n, fps);
    expect(r.complete).toBe(true);
    expect(r.blocked).toBe(0);
    expect(r.retreat).toBeGreaterThan(1);
    expect(r.faults).toEqual([]);
  }, 90_000);

  it.each([[435, 48], [2045, 30], [425, 60]])("case %i keeps a grip clear of the tyre at %i Hz", (n, fps) => {
    const r = grip(m, rigFor(m, "club", 313), { n, pose: "side", hurt: "dizzy", fps });
    expect(r.count).toBeGreaterThan(7.7 * fps * 8);
    expect(r.close / r.pressing).toBeGreaterThan(0.35);
    expect(r.deep / r.count).toBeLessThan(0.005);
    expect(r.peak).toBeLessThan(7);
    expect(r.fast / r.count).toBeLessThan(0.012);
    expect(r.faults).toEqual([]);
  }, 90_000);
});
