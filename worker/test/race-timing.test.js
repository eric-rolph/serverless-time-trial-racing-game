import { describe, expect, it } from "vitest";
import { RaceTiming, timingProgress } from "../public/js/race-timing.js";
import { flankWarning, rearWarning, signedSplit, splitClass } from "../public/js/race-display.js";

describe("flying laps", () => {
  it("waits for a forward pass before colouring the sector strip", () => {
    expect(timingProgress(0.998, 0, false)).toBe(0);
    expect(timingProgress(0.011, 0, true)).toBe(0);
    expect(timingProgress(0.011, 0, false)).toBe(0.011);
    expect(timingProgress(0.998, 7, false)).toBe(0.998);
  });

  it("keeps personal and sector references within a single grid", () => {
    const run = new RaceTiming();
    run.lap(75000); run.split(0, 9000);
    run.mini(0, 80); run.peak = 300;
    run.startLap();
    run.split(0, 8000, 8650);
    expect(run.lastSplit).toEqual({ index: 0, ticks: 8000, difference: -1000 });
    run.split(1, 11400);
    expect(run.lastSplit).toEqual({ index: 1, ticks: 11400, difference: null });
    run.lap(70000); run.lap(78000);
    expect(run).toMatchObject({ last: 78000, best: 70000, sectors: [8000, 11400],
      peak: 300, minis: [80], prior: [9000], purple: [8650] });
    expect(new RaceTiming()).toMatchObject({ last: null, best: null, peak: 0,
      sectors: [], minis: [], prior: [], purple: [] });
    run.startLap();
    expect(run.prior).toEqual([8000, 11400]);
    expect(run.lastSplit.index).toBe(1);
    expect(new RaceTiming().lastSplit).toBeNull();
    expect(run.purple).toEqual([]);
  });

  it("keeps the first session fastest even without a previous split", () => {
    const clock = new RaceTiming();
    clock.split(0, 8801, 0);
    clock.split(1, 10025);
    expect(clock.purple[0]).toBe(0);
    expect(clock.purple[1]).toBeUndefined();
    expect(clock.prior[0]).toBeUndefined();
    expect(clock.mini(1, 200)).toBe("done");
    expect(clock.mini(1, 210)).toBe("slower");
    expect(clock.mini(1, 155)).toBe("faster");
  });

  it("measures the last sector from lap-relative ticks even on a four-sector layout", () => {
    const run = new RaceTiming();
    run.crossing(32011, [8012, 16033, 23762], 4, 2.5);
    expect(run.last).toBe(80028);
    expect(run.sectors[3]).toBe(8249);
    run.crossing(32926, [7214, 15450, 23988], 4, 2.5);
    expect(run.last).toBe(82315);
    expect(run.best).toBe(80028);
    expect(run.sectors[3]).toBe(8249);
    run.crossing(32700, [7200, 18000], 4, 2.5);
    expect(run.sectors[2]).toBeUndefined();
    run.crossing(33000, [8517, 19200, 33001], 4, 2.5);
    expect(run.sectors[3]).toBe(8249);
  });
});

describe("flank lights", () => {
  it("leaves a car in line to the rear alert, even if its centre drifts", () => {
    for (const x of [0, .10, -.10, .4, -.4])
      for (const z of [-5.2, 0, 5.2]) expect(flankWarning(x, z)).toBe(0);
  });
  it("changes sign for the other mirror and fades as the gap grows", () => {
    for (const s of [-1, 1]) {
      expect(flankWarning(s * 1.8, 0)).toBe(s);
      expect(flankWarning(s * 3.3, -4)).toBeCloseTo(s * .5);
      expect(flankWarning(s * 4.8, 2)).toBe(0);
      expect(flankWarning(s * 1.91, -5.4)).toBe(0);
    }
  });
});

describe("single-tick timing", () => {
  it("keeps both signs, and reports an exact tie as neutral", () => {
    expect([-5,-4,-3,-2,-1,0,1,2,3,4,5].map(n => signedSplit(n / 400))).toEqual(
      ["−0.01","−0.01","−0.008","−0.005","−0.003","0.00","+0.003","+0.005","+0.008","+0.01","+0.01"]);
    expect([null, 0, .0025, -.0025].map(splitClass)).toEqual(["done","done","slower","faster"]);
    const t = new RaceTiming();
    t.mini(0, 100);
    expect(t.mini(0, 100)).toBe("done");
  });
});

describe("traffic moving along the edges of the warning lights", () => {
  const states = (get, from, to) => {
    let previous = 0;
    const changes = [];
    const n = Math.round((to - from) * 100);
    for (let i = 0; i <= n; ++i) {
      previous = get(from + i / 100 + (i%2 ? -.05 : .05), previous);
      const level = Math.abs(previous) > .55 ? 2 : previous ? 1 : 0;
      if (level !== changes.at(-1)) changes.push(level);
    }
    return changes;
  };
  it("has one onset and release on a slow pass with five centimetres of jitter", () => {
    for (const s of [1,-1]) {
      expect(states((z, prev) => flankWarning(s*2, z, prev), -7, 7)).toEqual([0,2,0]);
      expect(states((x, prev) => flankWarning(s*x, 0, prev), 0, 5)).toEqual([0,2,1,0]);
      expect(states((x, prev) => flankWarning(s*(5-x), 0, prev), 0, 5)).toEqual([0,1,2,0]);
    }
    expect(states((z, prev) => rearWarning(0, z, prev), -11, 0)).toEqual([0,1,2,0]);
  });
  it("warns immediately and releases at centre or after a change of side", () => {
    for (const s of [1,-1]) {
      expect(s*flankWarning(s*2, 0, 0)).toBeGreaterThan(.55);
      expect(flankWarning(-s*.34, 0, s)).toBe(0);
      expect(flankWarning(s*.1, -3.9, s)).toBe(0);
      expect(flankWarning(s*2, 5.7, s)).toBe(0);
      expect(rearWarning(s*5, -3, 1)).toBe(0);
    }
  });
});