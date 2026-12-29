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

// Approximate 20 ms front-tyre snapshots from the dry straight and trail
// braking fixtures. Inputs are normalized slip, warning, bite and lock.
// Compare short-window power so a single crack cannot hide in a long RMS.
it.each([32000, 44100, 48000, 96000])("keeps the approach below the lock at %i Hz", rate => {
  const rolling = [[.42], [.49], [.55], [.7,.008,.05], [.9,.03,.24], [.82,.007,.01], [.6], [.5]];
  const attack = [[.72], [.82], [1.02,.09,1], [1.1,.26,1], [1.28,.63,.32], [1.82,1]];
  const lock = [[2.54,.95,0,.05], [3.4,.71,.1,.3], [4,.35,.34,.66], [4,0,0,1]];
  for (const key of ["fl", "fr"]) {
    const power = frames => {
      const tyre = new TiresRoadSynth(rate)[key];
      return frames.map(([slip, pre = 0, bite = 0, locked = 0]) => {
        let sum = 0;
        const n = rate / 50;
        for (let i = 0; i < n; i++) sum += tyre.step(38, slip, 1, locked, pre, 85, 0, 0, 1, bite, 1) ** 2;
        return sum / n;
      });
    };
    const scrub = Math.max(...power(rolling));
    const sequence = power(attack.concat(lock));
    const bite = Math.max(...sequence.slice(0, attack.length));
    const sustained = Math.max(...sequence.slice(-2));
    expect(scrub).toBeGreaterThan(.001);
    expect(bite).toBeGreaterThan(1.5 * scrub);
    expect(bite).toBeLessThan(sustained);
  }
});
