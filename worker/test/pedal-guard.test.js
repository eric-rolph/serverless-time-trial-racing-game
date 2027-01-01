import { describe, expect, it } from "vitest";
import { LOOSE, PedalGuard, TIGHT } from "../public/js/pedal-guard.js";

const DT = 1 / 400, tel = { speed: 40, rearLon: 0.04, rearSlip: 0, rearGrip: 1 };
const settled = () => { const g = new PedalGuard(); for (let k = 0; k < 200; k++) g.limitGas(1, tel, false, DT, 0, 1); return g; };

describe("traction control", () => {
  it("does not take a gear change for wheelspin", () => {
    const g = settled();
    expect(g.gas).toBe(1);
    let least = 1;
    for (let k = 0; k < 28; k++) least = Math.min(least, g.limitGas(1, { ...tel, rearLon: 0 }, false, DT, 0, 1));
    for (let k = 0; k < 40; k++) least = Math.min(least, g.limitGas(1, tel, false, DT, 0, 1));
    expect(least).toBeGreaterThan(0.93);
  });
  it("still cuts at once when a wheel lets go", () => {
    const g = settled();
    let gas = 1;
    for (let k = 1; k <= 16; k++) gas = g.limitGas(1, { ...tel, rearLon: 0.04 + 0.012 * k }, false, DT, 0, 1);
    expect(gas).toBeLessThan(0.5);
  });
  it("gives the gas quickly from a standstill and not in a spin there", () => {
    const g = new PedalGuard(), still = { ...tel, speed: 0.5, rearLon: 0.01 };
    let n = 0;
    while (g.limitGas(1, still, false, DT, 0, 1) < 1 && n < 400) n++;
    expect(n * DT).toBeLessThan(0.09);
    for (let k = 0; k < 30; k++) g.limitGas(1, { ...still, rearLon: 0.25 }, false, DT, 0, 1);
    expect(g.gas).toBeLessThan(0.56);
    for (let k = 0; k < 30; k++) g.limitGas(1, { ...still, speed: 6, rearLon: 0.25 }, false, DT, 0, 1);
    expect(g.gas).toBeLessThan(0.1);
  });
  it("lets a wheel go for a moment on Normal, and holds it on Easy", () => {
    const after = (hold) => { const g = settled(); let gas = 1; for (let k = 1; k <= 10; k++) gas = g.limitGas(1, { ...tel, rearLon: 0.04 + 0.01 * k }, false, DT, 0, 1, hold); return gas; };
    expect(after(LOOSE)).toBeGreaterThan(after(TIGHT) + 0.2);
    const g = settled();
    for (let k = 0; k < 120; k++) g.limitGas(1, { ...tel, rearLon: 0.3 }, false, DT, 0, 1, LOOSE);
    expect(g.gas).toBeLessThan(0.05); // but never for long
  });
});
