// Synthetic cadence contract. No wall-clock benchmark, rendering or physical FPS claims.
// The same API samples as graphicsControls, with a separate noisy trace per trial.
import { FrameBudget, LOWEST, QueryCadence } from "../worker/public/js/frame-budget.js";
import { AutoLevel, Judge } from "../worker/public/js/graphics-levels.js";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const id = (...names) => {
  const hash = createHash("sha256");
  for (const name of names) hash.update(readFileSync(new URL(name, import.meta.url)));
  return hash.digest("hex");
};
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
  // Use the same trace for the in-drive governor and the next drive's quality.
  // All time below comes from the fixture, including the sampling schedule.
  function drive(fps, pattern, busy, gpu, noisy = false) {
    const budget = new FrameBudget(fps), judge = new Judge(fps), cadence = new QueryCadence();
    const learned = new AutoLevel({ get() {}, set() {} });
    let first = null, changes = 0, minimum = 1, at = 0, count = 0;
    while (at < 12500) {
      const dt = pattern[count++ % pattern.length];
      const frame = noisy ? jitter(dt) : dt, cpu = noisy ? jitter(busy) : busy;
      at += frame;
      const timed = gpu && cadence.due(at) ? gpu : 0;
      const previous = budget.processorBound;
      judge.add(frame, timed, budget.scale, LOWEST, cpu);
      budget.observeCadence(frame, cpu);
      if (!gpu) budget.sampleFrame(frame, cpu);
      else if (timed) budget.sample(timed, cpu);
      if (previous !== budget.processorBound) changes++;
      if (budget.processorBound && first == null) first = at;
      minimum = Math.min(minimum, budget.scale);
    }
    learned.learnScale(budget.scale);
    const fine = learned.finer(judge), cause = judge.cause, next = learned.next(judge);
    return { fps: count * 1000 / at, first, changes, minimum, fine, cause, next };
  }
  const traces = {
    fifty: drive(60, [20], 15, 5),
    quarter: drive(60, [16.67, 16.67, 16.67, 33.33], 17, 5),
    noClock: drive(60, [33.33], 17, null),
    capped: drive(60, [33.33], 5, 5),
    native: drive(60, [16.67], 7, 5),
    // Holdouts vary the requested refresh, missed-frame phase and jitter.
    fifth90: drive(90, [11.11, 22.22, 11.11, 11.11, 11.11], 10.5, 4, true),
    half120: drive(120, [16.67], 8, null, true),
    tail: drive(60, [33.33, ...Array(11).fill(16.67)], 7, 4, true),
    fast: drive(120, [8.33], 4, 2, true),
  };
  const relieved = t => t.changes === 1 && t.first <= 3000 && t.minimum >= .84 &&
    t.fine === 1 && t.cause === "processor" && t.next === "medium";
  const steadyPicture = t => !t.changes && t.minimum === 1 && t.fine === 1 && t.next === "high";
  const tasks = {
    cpu_timer: cpu.first !== null && cpu.first < 1000 && cpu.bound && cpu.lowest >= .84,
    transient_recovery: mixed.first !== null && mixed.first < 1000 && !mixed.bound,
    no_spike_bias: !intermittent.first && intermittent.lowest === 1,
    smooth_vsync: !steady.first && steady.lowest === 1,
    low_cpu_headroom: !blocked.first && blocked.lowest === 1,
    gpu_pressure: !gpu.bound && gpu.scale < .8,
    no_timer: fallback.bound && fallback.lowest >= .84,
    fixed: fixed.lowest === 1 && !fixed.bound,
    fifty_fps: relieved(traces.fifty),
    missed_refresh: relieved(traces.quarter),
    no_clock_multiple: relieved(traces.noClock),
    presentation_cap: steadyPicture(traces.capped),
    healthy_promotion: traces.native.fine === 1.25 && !traces.native.changes,
    holdout_fifth: relieved(traces.fifth90),
    holdout_half: relieved(traces.half120),
    holdout_tail: steadyPicture(traces.tail),
    holdout_healthy: traces.fast.fine === 1.25 && !traces.fast.changes,
  };
  trials.push({ seed, tasks, metrics: { activationMs: cpu.first ?? 6000, scaleMin: cpu.lowest }, traces, hack_flags: [] });
}
console.log(JSON.stringify({ verifier: id("./frame-policy-check.mjs"),
  candidate: id("../worker/public/js/frame-budget.js", "../worker/public/js/graphics-levels.js"),
  k: trials.length, trials }, null, 2));
if (trials.some(t => Object.values(t.tasks).includes(false))) process.exitCode = 1;
