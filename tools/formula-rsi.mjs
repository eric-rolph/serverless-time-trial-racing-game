#!/usr/bin/env node
// Fixed-step, independent trials. No clocks, random numbers, external services or writes to the car.
// node tools/formula-rsi.mjs <kernel> <report.json> [parent.json]
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { TestDriver, cornerAt, stopFrom } from "./car_table.mjs";
import { FLAG, TICK_RATE } from "../worker/public/js/sim.js";

const [kernel, output, parent] = process.argv.slice(2);
const bytes = readFileSync(kernel), module = new WebAssembly.Module(bytes);
const digest = data => createHash("sha256").update(data).digest("hex");
const verifier = digest(Buffer.concat(["formula-rsi.mjs", "car_table.mjs", "../worker/public/js/sim.js"]
  .map(file => readFileSync(new URL(file, import.meta.url)))));
const inRange = (x, a, b) => x >= a && x <= b;

async function trial() {
  const d = await TestDriver.create(module);
  let peak = 0, deploy = 0, gears = 0, full = 0, empty = false, invalid = false;
  let launch = 0, sprint = 0, v = 0;
  for (let i = 0; i < 40 * TICK_RATE; ++i) {
    // Keep both straight-mode and electric deployment requested. The kernel gates them.
    v = d.step(0, 1, 0, FLAG.BOOST | FLAG.DRS).speed * 3.6;
    if (v >= 100 && !launch) launch = d.ticks / TICK_RATE;
    if (v >= 200 && !sprint) sprint = d.ticks / TICK_RATE;
    const sim = d.sim, energy = sim.energy();
    if (empty && sim.boost() > 0) invalid = true;
    empty ||= energy === 0;
    if (!inRange(energy, 0, 1) || !Number.isFinite(v) || sim.damage() > 0) invalid = true;
    gears = Math.max(gears, sim.gear());
    full = Math.max(full, sim.drsOpen());
    deploy = Math.max(deploy, sim.boost());
    peak = Math.max(peak, v);
  }
  const corner = await cornerAt(module, 250 / 3.6), g = corner.lateral / 9.81;
  const stopping = (await stopFrom(module, 200 / 3.6))?.metres;
  const metrics = { launch, sprint, peak, sustained: v, gears, g, cornerKmh: corner.speed * 3.6, stopping, deploy, full };
  if (!Object.values(metrics).every(Number.isFinite)) throw Error("Incomplete or nonfinite result");
  return {
    tasks: {
      launch: inRange(launch, 2.2, 3.2), sprint: inRange(sprint, 4.5, 5.55),
      peak: inRange(peak, 330, 357), gears: gears === 8,
      corner: inRange(g, 4, 5) && inRange(metrics.cornerKmh, 235, 260),
      braking: inRange(stopping, 50, 85), wing: full === 1, battery: empty && deploy > .95,
      integrity: !invalid
    },
    metrics, hash: d.sim.stateHash().toString(16), hack_flags: invalid ? ["invalid run"] : []
  };
}

const trials = [];
for (let i = 0; i < 3; i++) trials.push(await trial());
if (trials.some(t => JSON.stringify(t) !== JSON.stringify(trials[0]))) throw Error("Repeatability failure");
const report = { verifier, kernel: digest(bytes), k: trials.length, trials };
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(report.kernel, trials[0]);
if (parent) {
  const old = JSON.parse(readFileSync(parent));
  if (old.verifier !== verifier || old.trials.length !== trials.length) throw Error("Incompatible baseline");
  const keys = Object.keys(trials[0].tasks);
  const changes = keys.filter(k => old.trials.every(t => t.tasks[k]) !== trials[0].tasks[k]);
  const lost = changes.filter(k => !trials[0].tasks[k]);
  const improved = changes.length > 0 && !lost.length && trials[0].tasks.integrity;
  console.log({ improved, changes, lost });
  if (!improved) process.exitCode = 1;
}
