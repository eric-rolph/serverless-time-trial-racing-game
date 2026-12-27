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
  it("stops cutting pixels when a refresh multiple survives the whole ladder", () => {
    const b = new FrameBudget();
    const tick = (dt, cpu) => { b.observeCadence(dt, cpu); b.sampleFrame(dt, cpu); };
    let low = 1;
    for (let i = 0; i < 400; i++) {
      tick(i % 3 ? 33.33 : 33, 5);
      low = Math.min(low, b.scale);
      if (i > 100) expect(b.scale).toBe(1);
    }
    expect(low).toBe(.6); // try the complete range before assuming a cap
    expect(b.processorBound).toBe(false);
    tick(850, 800);
    tick(63, 41);
    for (let i = 0; i < 20; i++) tick(33.33, 6);
    expect(b.scale).toBe(1);
    for (let i = 0; i < 300; i++) tick(27, 6);
    expect(b.scale).toBe(.6); // subsequent GPU pressure still matters
  });
  it("keeps the cheaper resolution if the fallback improves at half refresh", () => {
    const b = new FrameBudget();
    for (let i = 0; i < 180; i++) {
      const dt = b.scale <= .68 ? 16.67 : 33.33;
      b.observeCadence(dt, 5);
      b.sampleFrame(dt, 5);
    }
    expect(b.scale).toBe(.68);
    expect(b.processorBound).toBe(false);
  });
  it("keeps a partial GPU gain from three refreshes to two without probing again", () => {
    const b = new FrameBudget();
    let returns = 0;
    for (let i = 0; i < 700; i++) {
      const before = b.scale, dt = before <= .68 ? 33.33 : 50;
      b.observeCadence(dt, 5);
      b.sampleFrame(dt, 5);
      if (b.scale > before) returns++;
    }
    expect(returns).toBe(0);
    expect(b.scale).toBe(.6);
  });
});
