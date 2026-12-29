import { describe, expect, it } from "vitest";
import { lockTiming, stopWindow, wheelWindow } from "../../tools/brake-envelope.mjs";

const speeds = (...values) => values.map(kmh => ({ kmh }));
const wheel = (ms, changes) => ({ ms, kmh: 90, load: 500, rotation: 0, slip: -1, ...changes });

describe("115 to 65 km/h braking interval", () => {
  it("integrates both partial ticks and the full tick between them", () => {
    const stop = stopWindow(speeds(125, 105, 85, 60), 2);
    expect(stop.from).toBe(.5);
    expect(stop.to).toBeCloseTo(2.8);
    expect(stop.timeS).toBeCloseTo(1.15);
    expect(stop.distanceM).toBeCloseTo((.5 * 110 + 95 + .8 * 75) / 7.2, 10);
  });

  it("clips both ends in one tick and counts a plateau from first downward arrival", () => {
    expect(stopWindow(speeds(125, 25), 1).distanceM).toBeCloseTo(12.5, 10);
    const stop = stopWindow(speeds(120, 115, 115, 65, 50), 1);
    expect(stop.from).toBe(1);
    expect(stop.to).toBe(3);
    expect(stop.distanceM).toBeCloseTo((115 + 90) / 3.6, 10);
  });

  it("rejects a missing entry or exit, corrupt speeds and invalid cadence", () => {
    for (const capture of [[114, 64], [110, 117, 60], [116, 66], [120, null], [120, NaN, 60], [120, -1]])
      expect(() => stopWindow(speeds(...capture))).toThrow();
    for (const hz of [0, Infinity, "400"]) expect(() => stopWindow(speeds(115, 65), hz)).toThrow();
  });
});

describe("50 Hz loaded wheel observations", () => {
  it("requires consecutive near-lock samples and confirms exact zero separately", () => {
    const rows = [wheel(20, { load: 251, rotation: .1, slip: -.9 }), wheel(40), wheel(60, { rotation: .01 }),
      wheel(80), wheel(100)];
    expect(lockTiming(rows)).toEqual({ firstMs: 20, zeroMs: 80 });
    expect(lockTiming(rows.slice(0, 3))).toEqual({ firstMs: 20, zeroMs: null });
  });

  it("never bridges an unloaded, rolling, slipping too little or missing observation", () => {
    for (const changes of [{ load: 250 }, { rotation: .101 }, { slip: -.89 }]) {
      expect(lockTiming([wheel(20), wheel(40, changes), wheel(60)])).toEqual({ firstMs: null, zeroMs: null });
    }
    expect(lockTiming([wheel(20), wheel(60)])).toEqual({ firstMs: null, zeroMs: null });
    for (const changes of [{ load: -1 }, { ms: 20 }, { rotation: -1 }, { slip: NaN }])
      expect(() => lockTiming([wheel(20), wheel(40, changes)])).toThrow();
  });

  it("clips both fractional boundaries before finding locks, extrema and onset speed", () => {
    const rows = [wheel(20), wheel(40, { kmh: 110, rotation: .03 }), wheel(60, { rotation: .02 }),
      wheel(80, { rotation: .7, slip: -.3 }), wheel(100, { load: 1 })];
    expect(wheelWindow(rows, 8.1, 39.9)).toEqual({
      firstMs: 40, zeroMs: null, minLoadN: 500, minRolling: .02, minSlip: -1, kmhAtLock: 110,
    });
    expect(wheelWindow(rows, 8, 32).firstMs).toBe(20);
  });

  it("rejects missing edge samples and internal gaps even with enough rows for a pair", () => {
    const rows = [20, 40, 60, 80].map(ms => wheel(ms));
    for (const missing of [0, 2, 3])
      expect(() => wheelWindow(rows.filter((_, i) => i !== missing), 8, 32)).toThrow();
    expect(() => wheelWindow([...rows, wheel(100, { kmh: 0 })], 8, 40)).toThrow();
  });
});
