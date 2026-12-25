import { describe, expect, it } from "vitest";
import { FrameBudget } from "../public/js/frame-budget.js";

const run = (busy, frames = 600, dt = 27) => { const b = new FrameBudget(60); for (let i = 0; i < frames; i++) b.sampleFrame(dt, busy); return b; };
describe("a slow computer without a graphics clock", () => {
  it("keeps the picture sharp when the processor is what is slow", () => {
    const b = run(24);
    expect(b.scale).toBeGreaterThan(0.8);
    expect(b.processorBound).toBe(true);
    for (let i = 0; i < 900; i++) b.sampleFrame(16.7, 14); // lighter effects helped: full size again, the effects stay light
    expect(b.scale).toBe(1);
    expect(b.processorBound).toBe(true);
    b.reset(60);
    expect(b.processorBound).toBe(false);
  });
  it("does not take the waiting of the graphics card for work", () => {
    const wait = new FrameBudget(60), work = new FrameBudget(60);
    for (let i = 0; i < 200; i++) { wait.sample(21, 20); work.sample(30, 12); }
    expect(wait.scale).toBeGreaterThan(0.8);
    expect(wait.processorBound).toBe(true);
    expect(work.scale).toBeLessThan(0.7);
    expect(work.processorBound).toBe(false);
  });
  it("still makes the picture smaller when the graphics card is", () => {
    const b = run(6);
    expect(b.scale).toBeLessThan(0.7);
    expect(b.processorBound).toBe(false);
  });
});
