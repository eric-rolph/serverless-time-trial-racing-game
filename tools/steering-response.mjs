// This runs without a physical wheel. Replay the actual 400 Hz steering-rack
// samples into a memory-only endpoint. Never open a device or a game session.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { runApexProbe } from "./reference/apex-probe.mjs";
import { FanatecFFB } from "../worker/public/js/ffb.js";

const cases = [], traces = new Map();
for (const entryKmh of [75, 105, 135]) {
  for (const deg of [1, 2, 3]) {
    for (const sign of [1, -1]) {
      const id = "s" + entryKmh + "d" + deg + (sign > 0 ? "L" : "R");
      cases.push({ id, kind: "steer", entryKmh, roadWheelDeg: sign * deg,
        rampS: .2, durationS: 1.2, throttle01: .18 });
      traces.set(id, []);
    }
  }
}
const result = await runApexProbe(cases, { repeats: 3, onSample: p => traces.get(p.id).push(p) });

// Simulate the clock in this standalone process. No wall-clock scheduling
// assumptions or browser haptic timings enter the physical measurements.
async function endpoint(samples, invert) {
  let ms = 0, demand, writes = 0;
  const original = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { configurable: true, value: () => ms });
  const wheel = new FanatecFFB({
    collections: [{ outputReports: [{ reportId: 9 }] }],
    async sendReport(id, data) {
      assert.equal(id, 9);
      demand = (data[2] | data[3] << 8) - 0x8000;
      writes++;
    },
    async close() {},
  });
  const tail = [];
  try {
    wheel.invert = invert;
    for (const p of samples) {
      ms += 2.5;
      const steer = p.roadWheelDeg / 30;
      wheel.update(p.ffbNm, .0025, { steer, rawSteer: steer, speedMps: p.speedKmh / 3.6 });
      // Acknowledge the fake async write before the next tick.
      await Promise.resolve();
      if (p.tick > 280) tail.push(demand);
    }
    assert.equal(tail.length, 200);
    assert.ok(writes > 1 && tail.every(Number.isFinite));
    const sign = Math.sign(tail[0]);
    assert.ok(sign && tail.every(x => sign * x > 0), "command lost or reversed under steering load");
    wheel.release();
    await Promise.resolve();
    assert.equal(demand, 0, "still commanding force on release");
    return sign;
  } finally {
    wheel.release();
    if (original) Object.defineProperty(performance, "now", original);
    else delete performance.now;
  }
}

const rows = [];
for (const { id, input, metrics: m } of result.scenarios) {
  const direction = Math.sign(input.roadWheelDeg);
  const samples = traces.get(id);
  assert.ok([m.roadWheelMeanDeg, m.yawMeanDegS, m.leftMeanG, m.ffbMeanNm].every(x => direction * x > 0), id);
  const normal = await endpoint(samples, false);
  const inverted = await endpoint(samples, true);
  assert.equal(normal, -direction, id + " should self-centre");
  assert.equal(inverted, direction, id + " should honour inversion");
  rows.push({ id, endKmh: m.endKmh, yawDegS: m.yawMeanDegS, leftG: m.leftMeanG,
    rackNm: m.ffbMeanNm, normal, inverted });
}
const worst = { yawDegS: 0, leftG: 0, rackNm: 0 };
for (let i = 0; i < rows.length; i += 2)
  for (const k of Object.keys(worst))
    worst[k] = Math.max(worst[k], Math.abs(rows[i][k] + rows[i + 1][k]));
console.log("Mirrored turns", rows.length, "worst absolute left/right differences", worst);
assert.ok(worst.yawDegS < .1 && worst.leftG < .01 && worst.rackNm < .1, "check steering symmetry");
if (process.argv[2])
  await writeFile(process.argv[2], JSON.stringify({ rows, worst, result }, null, 2) + "\n", { flag: "wx" });
