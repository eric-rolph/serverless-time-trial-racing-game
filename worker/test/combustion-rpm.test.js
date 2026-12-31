import { describe, expect, it } from "vitest";
import { Combustion } from "../public/js/combustion.js";

const rate = 48000;

// Each quantum spans less than one 720° cycle, including at 13,000 RPM.
function run(engine, rpm, load, extras, aux = new Float32Array(128)) {
  const pipe = new Float32Array(128), inlet = new Float32Array(128);
  let degrees = 0;
  for (let i = 0; i < 32; i++) {
    const start = engine.crankDeg;
    engine.render(pipe, inlet, [rpm], [load], extras, aux);
    degrees += (engine.crankDeg - start + 720) % 720;
  }
  return degrees / 360 * 3 * rate / (32 * pipe.length);
}

describe("backup V6 worklet on the race tachometer", () => {
  it.each([12000, 13000])("cuts under load only near %i RPM and keeps the crank turning", redline => {
    const engine = new Combustion(rate);
    const extras = { redline: [redline], speed: [60] };
    const seed = engine.cutSeed;
    run(engine, redline - 80, 1, extras);
    run(engine, redline, 0.25, extras);
    expect(engine.cutSeed).toBe(seed);
    const firingHz = run(engine, redline, 1, extras);
    expect(engine.cutSeed).not.toBe(seed);
    expect(Math.abs(firingHz / (redline / 20) - 1)).toBeLessThan(0.01);
  });

  it("restores combustion on returning to idle after a closed-throttle coast", () => {
    const engine = new Combustion(rate);
    const extras = { redline: [12000], engineBrake: [1] };
    run(engine, 9600, 0, extras);
    expect(engine.overrunCutting).toBe(true);
    expect(engine.deactBlend).toBeGreaterThan(0.5);
    run(engine, 3600, 0, extras);
    expect(engine.overrunCutting).toBe(false);
    expect(engine.deactBlend).toBeLessThan(0.16);
  });

  it("raises the recovery tone on a downshift even while road speed falls", () => {
    const engine = new Combustion(rate);
    const extras = { redline: [12000], recover: [1], deploy: [0] };
    // With measured recovery held fixed, speed alone cannot retune the motor.
    const fast = new Float32Array(128), slow = new Float32Array(128);
    run(engine, 9600, 0, { ...extras, speed: [65], gear: [6] }, fast);
    run(new Combustion(rate), 9600, 0, { ...extras, speed: [40], gear: [6] }, slow);
    expect(fast).toEqual(slow);
    expect(engine.mgukHz).toBeCloseTo(1248);
    run(engine, 11200, 0, { ...extras, speed: [58], gear: [5] });
    expect(engine.mgukHz).toBeCloseTo(1456);
  });
});
