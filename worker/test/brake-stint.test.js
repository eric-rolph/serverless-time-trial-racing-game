import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { stint } from "../../tools/brake-stint.mjs";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));

it.each([.40, .42])("checks brake requests at the application, not the hottest part of a GP stint (%s drag)", async drag => {
  const r = await stint(kernel, { drag });
  expect(r.laps).toHaveLength(2);
  for (const front of r.wheels.slice(0, 2)) {
    expect(front.fadeTicks).toBeGreaterThan(400);
    expect(front.peakCore).toBeGreaterThan(100);
    expect(front.wear).toBeGreaterThan(0);
  }
  for (const { requests } of r.events) {
    expect(requests).toHaveLength(6);
    const hot = requests.filter(e => e.name === "bitesqueal");
    expect(hot).toHaveLength(drag === .42 ? 1 : 0);
    for (const e of requests) {
      expect(e.pressure).toBeGreaterThan(.62);
      expect(e.name).toBe(e.maxC > 635.4 ? "bitesqueal" : "brakegrit");
    }
  }
}, 30000);

it("measures lower front reaction after sustained heating without lock, a shift or tyre wear", async () => {
  const r = await stint(kernel, { layout: "straight", drag: .40, wear: 0 });
  const [warm, hot] = r.windows;
  for (const w of r.windows) {
    expect(w.minLoad).toBeGreaterThan(2000);
    expect(w.maxSlip).toBeLessThan(.06);
    expect(w.frontFxN).toBeLessThan(-4000);
  }
  expect(hot.gear).toBe(warm.gear);
  expect(hot.line).toBeCloseTo(warm.line, 5);
  expect(Math.abs(hot.kmh - warm.kmh)).toBeLessThan(6);
  expect(warm.discC).toBeLessThan(650);
  expect(hot.discC).toBeGreaterThan(680);
  expect(hot.frontFxN / warm.frontFxN).toBeLessThan(.99);
  expect(r.wheels.every(w => w.wear === 0 && w.flat === 0)).toBe(true);
}, 30000);

it("separates a locked tyre from a hot disc and counts the hot rears", async () => {
  const r = await stint(kernel, { layout: "straight", drag: .50 });
  for (const front of r.beforeLift.slice(0, 2)) {
    expect(front.slip).toBeLessThan(-.9);
    expect(front.flat).toBeGreaterThan(.9);
    expect(front.wear).toBeGreaterThan(.7);
    expect(front.rotor).toBeLessThan(100);
    expect(front.tread).toBeGreaterThan(100);
  }
  for (const rear of r.beforeLift.slice(2)) {
    expect(rear.rotor).toBeGreaterThan(650);
    expect(rear.flat).toBe(0);
  }
  for (const p of r.events) expect(p.requests.map(e => e.name)).toEqual(["bitesqueal"]);
}, 30000);
