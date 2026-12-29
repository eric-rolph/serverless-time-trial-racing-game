// Exercise the actual game module. Keep the brake effort constant while varying
// crank speed via the selected gear. Do not rely on a HUD power estimate.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { FLAG } from "../worker/public/js/sim.js";
import { TestDriver } from "./car_table.mjs";

const module = await WebAssembly.compile(await readFile(process.argv[2] || "assets/practice/ar01.wasm"));
const hz = 400;
const results = [];
for (const gear of [5, 6, 7, 8]) {
  const { sim } = await TestDriver.create(module);
  let last = -90;
  for (let i = 0; i < hz * 25 && sim.state().speed < 50; i++) {
    const up = i - last > 60 && sim.gear() < gear && sim.rpm() > 3950;
    if (up) last = i;
    sim.step(0, 54000, 0, FLAG.BOOST | (up ? FLAG.SHIFT_UP : 0));
  }
  assert.equal(sim.gear(), gear);
  assert.ok(Math.abs(sim.state().speed - 50) < .1 && sim.energy() < .99);
  const start = sim.harvested(), charge = sim.energy(), temp = sim.brakeTemp(2), other = sim.brakeTemp(3);
  let upperJ = 0, maxNm = 0, peakW = 0, violations = 0;
  for (let i = 0; i < hz; i++) {
    const before = sim.harvested(), prev = sim.rpm();
    sim.step(0, 0, Math.round(.6 * 65535), 0);
    assert.equal(sim.gear(), gear);
    const power = (sim.harvested() - before) * hz;
    // Bound a 4-substep interval using the faster endpoint. Account for
    // single-precision accumulation of energy in the cumulative joule counter.
    const omega = Math.max(prev, sim.rpm()) * Math.PI / 30;
    const ceiling = Math.min(350000, 500 * omega);
    upperJ += ceiling / hz;
    peakW = Math.max(power, peakW);
    maxNm = Math.max(maxNm, power / omega);
    if (power > ceiling + 100) violations++;
  }
  const recoveredJ = sim.harvested() - start;
  const storedJ = (sim.energy() - charge) * 4e6;
  const heatC = sim.brakeTemp(2) - temp, leftC = sim.brakeTemp(3) - other;
  assert.ok(Math.abs(storedJ - .94 * recoveredJ) < 30);
  assert.ok(recoveredJ > 0 && Number.isFinite(heatC));
  results.push({ gear, recoveredJ, storedJ, upperJ, maxNm, peakW, violations, heatC, leftC, endMps: sim.state().speed });
}
console.table(results);
if (process.argv[3]) await writeFile(process.argv[3], JSON.stringify(results, null, 2) + "\n", { flag: "wx" });
assert.ok(results.every(r => r.violations === 0 && r.recoveredJ <= r.upperJ + 50),
  "Recovery exceeded motor torque or power");

const first = results[0], last = results.at(-1);
for (const row of results) {
  assert.ok(row.endMps > 31.5 && row.endMps < 32.5, "braking force changed");
  assert.ok(Math.abs(row.leftC - row.heatC) < .5, "asymmetric brake heating on straight");
  assert.ok(row.recoveredJ > 145e3 && row.recoveredJ < 215e3, "check useful recovery");
}
assert.ok(last.recoveredJ < .85 * first.recoveredJ);
assert.ok(["heatC", "leftC"].every(k => last[k] > results[1][k] + 5 && last[k] > 0),
  "uncaptured energy must reach both rear discs");

// High pedal at high shaft speed hits the power ceiling. Stay in seventh
// for the approach, then ask for deployment as brake pressure decays.
const driver = await TestDriver.create(module);
const { sim } = driver;
for (let i = 0; i < hz * 25 && sim.state().speed < 80; i++) {
  if (sim.gear() < 7) driver.step(0, .96, 0, FLAG.BOOST);
  else sim.step(0, 65535, 0, FLAG.BOOST | FLAG.DRS);
}
assert.equal(sim.gear(), 7);
assert.ok(Math.abs(sim.state().speed - 80) < .1);
let limited = 0;
for (let i = 0; i < 160; i++) {
  const before = sim.harvested();
  sim.step(0, 0, 65535, 0);
  const power = (sim.harvested() - before) * hz;
  assert.ok(power >= 0 && power <= 350100, "recovery power above rating");
  if (power >= 349500) limited++;
}
assert.ok(limited >= 10, "power limit never exercised");
let overlap = 0, deploying = 0;
for (let i = 0; i < 100; i++) {
  const before = sim.harvested();
  sim.step(0, 65535, 0, FLAG.BOOST);
  if (sim.boost() > 0) {
    deploying++;
    if (sim.harvested() > before) overlap++;
  }
}
console.log({ limited, deploying, overlap });
assert.ok(deploying > 20);
assert.equal(overlap, 0, "deployment while recovering");
