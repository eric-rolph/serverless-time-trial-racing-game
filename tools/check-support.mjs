// Validate both halves independently. The second group covers unseen routes.
// Only continuous visible poses count toward the 450 ms transition check.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [path, half] = process.argv.slice(2);
assert(["0", "1"].includes(half));
const { runs } = JSON.parse(readFileSync(path, "utf8"));
assert.equal(runs.length, 16);
const first = Number(half) * 16;
const totals = { entries: 0, frames: 0, air: 0, deep: 0, jumps: 0 };
const speeds = [];
for (const [i, r] of runs.sort((a, b) => a.n - b.n).entries()) {
  assert.equal(r.n, first + i);
  assert.equal(r.course, i % 2 ? "gp" : "club");
  assert.equal(r.hung, false);
  assert.ok(r.samples > 0 && r.clear != null);
  assert.equal(r.door.speeds.length, r.door.frames);
  for (const k of Object.keys(totals)) {
    assert.ok(Number.isSafeInteger(r.door[k]) && r.door[k] >= 0);
    totals[k] += r.door[k];
  }
  for (const v of r.door.speeds) {
    assert.ok(Number.isFinite(v) && v >= 0);
    speeds.push(v);
  }
  if (r.door.jumps || r.door.deep)
    console.log(r.course, r.n, "jumps", r.door.jumps, "below ground", r.door.deep);
}
const p99 = speeds.sort((a,b) => a - b)[Math.floor(.99 * speeds.length)];
console.log(JSON.stringify({ first, ...totals, p99 }));
assert.ok(totals.entries >= 120 && totals.frames >= 2500, "Insufficient visible door transitions");
assert.ok(p99 <= 2, "Boot speed above 2 m/s at the 99th percentile");
assert.ok(totals.jumps <= (first ? 3 : 0), "New single-frame displacement above 10 cm");
assert.ok(totals.deep <= (first ? 1 : 0), "New sole penetration beyond 2 cm");
assert.ok(totals.air <= (first ? 4 : 5), "Both soles off the ground beyond 2 cm");
