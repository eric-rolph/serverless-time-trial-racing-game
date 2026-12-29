import { expect, it } from "vitest";
import { TiresRoadSynth } from "../public/js/tires-road.js";

// Observe the same corner before panning with identical slip, speed and load.
// Only its neighbour changes. A paired lock should retain the attack and
// broadband texture while reducing the overlapping low rumble.
function lock(rate, wet, neighbour, load = 1, front = false) {
  const tyres = new TiresRoadSynth(rate), corner = front ? tyres.fl : tyres.rl;
  const step = corner.step.bind(corner);
  const tap = new Float32Array(.45 * rate);
  let i = 0;
  corner.step = (...args) => {
    const sample = step(...args);
    tap[i++] = sample;
    return sample;
  };
  const buf = () => new Float32Array(tap.length);
  const pair = front ? { slipFL: [4], lockFL: [1], slipFR: [4], lockFR: [neighbour] }
    : { slipRL: [4], lockRL: [1], slipRR: [4], lockRR: [neighbour], loadRR: [load] };
  tyres.render(buf(), buf(), buf(), buf(), { ...pair, wetness: [wet], speed: [39] });
  expect(i).toBe(tap.length);
  return tap;
}

it.each([32000, 44100, 48000, 96000])("preserves rear lock onset and texture at %i Hz", rate => {
  for (const wet of [0, 1]) {
    const single = lock(rate, wet, 0), pair = lock(rate, wet, 1);
    expect(pair.slice(0, .09 * rate)).toEqual(single.slice(0, .09 * rate));
    const power = samples => {
      const lo = 1 - Math.exp(-2 * Math.PI * 140 / rate);
      const hi = 1 - Math.exp(-2 * Math.PI * 1800 / rate);
      let body = 0, mid = 0, total = 0, low = 0, high = 0;
      for (const sample of samples.subarray(.28 * rate)) {
        body += lo * (sample - body);
        mid += hi * (sample - mid);
        total += sample * sample;
        low += body * body;
        high += (sample - mid) ** 2;
      }
      return { total, low, high };
    };
    const a = power(single), b = power(pair);
    expect(b.total / a.total).toBeGreaterThan(.30);
    expect(b.total / a.total).toBeLessThan(.75);
    expect(b.low / a.low).toBeLessThan(.5);
    expect(b.high / a.high).toBeGreaterThan(b.low / a.low);
  }
});

it("keeps the full cue on the fronts and beside an unloaded rear", () => {
  expect(lock(48000, 0, 1, 0)).toEqual(lock(48000, 0, 0));
  expect(lock(48000, 0, 1, 1, true)).toEqual(lock(48000, 0, 0, 1, true));
});

it.each(["roll", "stop", "lift"])("clears the lock resonator after %s without another hop", mode => {
  const tyre = new TiresRoadSynth(48000).rl;
  tyre.contact(0, 0);
  for (let i = 0; i < 20000; i++) tyre.step(31, 4, 1, 1, 0, 80, 0, 0, 1, 0, 0, true);
  expect(tyre.lockSec).toBeGreaterThan(.2);
  expect(tyre.hopEnv).toBeGreaterThan(0);
  for (let i = 0; i < 24000; i++) {
    tyre.step(mode === "stop" ? 0 : 31, 0, mode === "lift" ? 0 : 1, 0, 0, 80, 0, 0, 1);
  }
  expect(tyre.hopEnv).toBe(0);
  expect(tyre.lockSec).toBe(0);
  expect(tyre.carcassHopF.ic1eq).toBe(0);
  expect(tyre.carcassHopF.ic2eq).toBe(0);
});
