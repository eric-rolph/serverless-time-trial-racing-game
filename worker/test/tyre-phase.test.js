import { expect, it } from "vitest";
import { TiresRoadSynth } from "../public/js/tires-road.js";

// During a loaded lock, both the ordinary shear and the lock path run.
// Measure each oscillator's actual winding over 100 ms, after its envelope
// settles. No frequency is estimated from the mixed, noise-rich output.
it.each([32000, 44100, 48000, 96000])("keeps one clock per tyre resonance at %i Hz", rate => {
  const synth = new TiresRoadSynth(rate);
  for (const corner of [synth.fl, synth.rr]) {
    const sample = () => corner.step(38, 3, 1, 1, 0, 85, 0, 0, 1);
    const count = rate / 10;
    for (let i = 0; i < count; i++) sample();
    let shear = 0, lock = 0, steps = 0;
    const body = corner.carcassBodyF;
    const advance = body.stepUnitBP.bind(body);
    body.stepUnitBP = input => { steps++; return advance(input); };
    for (let i = 0; i < count; i++) {
      const a = corner.patchPhA, b = corner.lockPhA;
      sample();
      shear += (1 + corner.patchPhA - a) % 1;
      lock += (1 + corner.lockPhA - b) % 1;
    }
    // The sliding patch is below its normal pitch after breakaway. A lock
    // has its own, faster shear tone. A shared clock sums the two pitches.
    expect(steps).toBe(count);
    expect(shear * 10).toBeGreaterThan(.65 * corner.baseSingHz);
    expect(shear * 10).toBeLessThan(corner.baseSingHz);
    const lockHz = corner === synth.fl ? 780 : 540;
    expect(lock * 10).toBeGreaterThan(.82 * lockHz);
    expect(lock * 10).toBeLessThan(1.12 * lockHz);
  }
});

// Subtract a matched pass with only the hop filter silenced. Keep the body
// pulse audible without letting it carry as much energy as all the shear and
// rasp combined. These are mix limits in a fixed fixture, not a vehicle model.
it.each([32000, 44100, 48000, 96000])("keeps the hop underneath a loaded lock at %i Hz", rate => {
  for (const key of ["fl", "rr"]) for (const wet of [0, 1]) {
    const full = new TiresRoadSynth(rate)[key], rest = new TiresRoadSynth(rate)[key];
    rest.carcassHopF.stepUnitBP = () => 0;
    let pulse = 0, texture = 0;
    for (let i = 0; i < rate * .28; i++) {
      const a = full.step(38, 3, 1, 1, 0, 85, wet, 0, 1);
      const b = rest.step(38, 3, 1, 1, 0, 85, wet, 0, 1);
      if (i <= rate * .08) continue;
      pulse += (a - b) ** 2;
      texture += b * b;
    }
    expect(pulse / texture).toBeGreaterThan(.1);
    expect(pulse / texture).toBeLessThan(.55);
  }
});
