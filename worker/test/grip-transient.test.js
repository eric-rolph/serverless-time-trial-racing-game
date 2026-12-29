import { expect, it } from "vitest";
import { TiresRoadSynth } from "../public/js/tires-road.js";

// Rounded 20 ms snapshots of the 69.5 m/s wet-braking worklet trace.
// Slip, pedal, pre-lock, bite, lock. On recovery, bite peaks a second
// time even though the wheel is rolling again. Shorten the steady hold.
const ramp = [
  [.17,.23], [.27,.27], [.36,.30], [.52,.34,.08,.59], [.66,.37,.24,.92],
  [.88,.41,.65,.34], [1.08,.44,.87,.02], [1.40,.48,1], [1.66,.51,.99,0,.01],
  [2.08,.55,.92,0,.06], [2.95,.61,.68,.10,.27], [3.99,.75,.03,.02,.93],
  ...Array(10).fill([4,.85,0,0,1]),
  [3.95,.71,.38,.21,.70], [2.69,.60,.88,0,.17], [1.76,.52,.99,0,.02],
  [1.34,.47,.84,.05], [1.07,.44,.59,.41], [.78,.39,.16,.98], [.59,.36,.03,.64],
  [.40,.31,0,.02], [.29,.28], [.17,.23], [.05,.15],
];

function play(wheel, wet, rate, withBite) {
  const synth = new TiresRoadSynth(rate), n = rate / 50;
  const block = () => new Float32Array(n);
  const left = block(), right = block(), roadL = block(), roadR = block();
  const near = new Float32Array(ramp.length * n), far = new Float32Array(near.length);
  for (const [frame, [slip, brake, pre = 0, bite = 0, lock = 0]] of ramp.entries()) {
    synth.render(left, right, roadL, roadR, {
      speed: [69.5], wetness: [wet], brake: [brake],
      ["load" + wheel]: [wheel[0] === "F" ? 1.05 : 1.17], ["slip" + wheel]: [slip],
      ["preLock" + wheel]: [pre], ["bite" + wheel]: [withBite ? bite : 0],
      ["lock" + wheel]: [lock], ["flat" + wheel]: [0],
    });
    near.set(wheel[1] === "L" ? left : right, frame * n);
    far.set(wheel[1] === "L" ? right : left, frame * n);
  }
  return { near, far };
}

// Slide the window by one sample. A narrow spike can straddle two blocks.
function peakPower(x, start, end, width = end - start) {
  let sum = 0, peak = 0;
  for (let i = start; i < end; i++) {
    sum += x[i] ** 2;
    if (i >= start + width) sum -= x[i - width] ** 2;
    peak = Math.max(peak, sum);
  }
  return peak / width;
}

it.each([
  ["L", .88, 32000], ["R", 1, 32000], ["R", 0, 44100], ["L", 1, 48000], ["R", .88, 96000],
])("keeps the %s bite distinct on both axles at wetness %s, %i Hz", (side, wet, rate) => {
  const n = rate / 50, width = Math.round(rate / 200);
  const brightness = ["F", "R"].map(axle => {
    const { near, far } = play(axle + side, wet, rate, true);
    const control = play(axle + side, wet, rate, false);
    const cue = near.map((x, i) => x - control.near[i]);
    const held = peakPower(near, 14 * n, 22 * n);
    // The first frame must still warn. No extra strike on either edge,
    // and no change to the settled lock when the patch cue has passed.
    expect(peakPower(cue, 3 * n, 4 * n)).toBeGreaterThan(.01 * held);
    expect(peakPower(cue, 14 * n, 22 * n)).toBeLessThan(.00001 * held);
    for (const [a, b] of [[3 * n, 8 * n], [25 * n, 31 * n]]) {
      const peak = peakPower(cue, a, b, width);
      expect(peak).toBeGreaterThan(.05 * held);
      expect(peak).toBeLessThan(held);
      expect(peakPower(near, a, b)).toBeGreaterThan(10 * peakPower(far, a, b));
    }
    // First-difference power relative to signal power tracks the brighter
    // front patch independently of its volume.
    let edges = 0;
    for (let i = 3 * n; i < 8 * n; i++) edges += (cue[i] - cue[i - 1]) ** 2;
    return edges / (5 * n * peakPower(cue, 3 * n, 8 * n));
  });
  expect(brightness[0]).toBeGreaterThan(brightness[1]);
});
