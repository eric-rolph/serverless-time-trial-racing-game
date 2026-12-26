// Synthetic cadence contract. No wall-clock benchmark, rendering or physical FPS claims.
// The same API samples as graphicsControls, with a separate noisy trace per trial.
import { FrameBudget } from "../worker/public/js/frame-budget.js";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const id = name => createHash("sha256").update(readFileSync(new URL(name, import.meta.url))).digest("hex");
const trials = [];
for (const seed of [1103, 2017, 4513]) {
  let state = seed;
  const jitter = value => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return value * (.97 + state / 4294967296 * .06);
  };
  function run(fps, frame, busy, gpu, options = {}) {
    const b = new FrameBudget(fps);
    let at = 0, first = null, lowest = 1, queryAt = 0;
    for (let i = 0; at < 6000; ++i) {
      const spike = options.spike && (i % 60 === 0);
      const fine = options.relief && at > 1600;
      const duration = jitter(spike ? 78 : fine ? 1000 / fps : frame);
      const cpu = jitter(spike ? 67 : fine ? 5 : busy);
      at += duration;
      b.observeCadence?.(duration, cpu);
      if (!gpu) b.sampleFrame(duration, cpu);
      else if (at >= queryAt) {
        b.sample(jitter(gpu), cpu);
        queryAt = at + 48;
      }
      if (b.processorBound && first == null) first = at;
      lowest = Math.min(lowest, b.scale);
    }
    return { first, lowest, bound: b.processorBound, scale: b.scale };
  }
  const cpu = run(60, 32, 26, 6);
  const intermittent = run(60, 16.67, 8, 7, { spike: true });
  const steady = run(60, 16.67, 14.2, 7);
  const blocked = run(60, 33.33, 5, 6);
  const gpu = run(60, 31, 4, 29);
  const fallback = run(60, 32, 26, null);
  const mixed = run(60, 32, 26, 7, { relief: true });
  const fixed = run(0, 33, 29, 6);
  const tasks = {
    cpu_timer: cpu.first !== null && cpu.first < 1000 && cpu.bound && cpu.lowest >= .84,
    transient_recovery: mixed.first !== null && mixed.first < 1000 && !mixed.bound,
    no_spike_bias: !intermittent.first && intermittent.lowest === 1,
    smooth_vsync: !steady.first && steady.lowest === 1,
    low_cpu_headroom: !blocked.first && blocked.lowest === 1,
    gpu_pressure: !gpu.bound && gpu.scale < .8,
    no_timer: fallback.bound && fallback.lowest >= .84,
    fixed: fixed.lowest === 1 && !fixed.bound,
  };
  trials.push({ seed, tasks, metrics: { activationMs: cpu.first ?? 6000, scaleMin: cpu.lowest }, hack_flags: [] });
}
console.log(JSON.stringify({ verifier: id("./frame-policy-check.mjs"), candidate: id("../worker/public/js/frame-budget.js"), k: trials.length, trials }, null, 2));

