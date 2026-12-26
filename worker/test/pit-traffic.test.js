import assert from "node:assert/strict";
import { test } from "vitest";
import { clearPitSide, pitTrafficCap } from "../public/js/pit-traffic.js";

const limit = 80 / 3.6;
const observe = () => ({ evadeDs: Infinity, speedCap: Infinity });

// Synthetic approaches from observed GP and Club incidents. The final
// distances are signed, positive before each line and negative after it.
for (const [name, v, metres, otherV, otherMetres, entry] of [
  ["GP entry", 72.37, -1.96, 29.71, -3.74, true],
  ["Club exit", 62.21, 5.98, 22.21, 3.20, false],
  ["Club close exit", 22.99, 5.44, 22.21, 1.10, false],
  ["Club rejoin", 42.32, -4.63, 38.92, -9.01, false],
]) {
  test(name + " reserves the pit side before the paths meet", () => {
    for (const lead of [1.5, 0.75, 0]) {
      const cap = pitTrafficCap(v, metres + lead * v, otherV, otherMetres + lead * otherV, entry, limit);
      assert.ok(Number.isFinite(cap));
      for (const side of [-1, 1]) {
        const obs = observe();
        assert.equal(clearPitSide(obs, side, 1.6, 4 * side, 5 * side, cap), 1.6 * side);
        assert.equal(clearPitSide(obs, side, 1.6, 0, -3 * side, cap), -3 * side);
        assert.equal(obs.speedCap, Infinity);
      }
    }
  });
}

test("a clear gap, a distant turn-in or a parked car needs no change", () => {
  for (const [distance, otherV, otherDistance] of [
    [75, 22, 2], [25, 22, 50], [170, 40, 110], [-15, 22, -5], [3, 22, -21], [3, 0, 3],
  ]) assert.equal(pitTrafficCap(60, distance, otherV, otherDistance, false, limit), Infinity);
});

test("with a car alongside, hold the lane and slow down without cancelling a stronger speed cap", () => {
  const cap = pitTrafficCap(65, 32, 22, 11, false, limit);
  assert.ok(cap > limit && cap < 40);
  for (const side of [-1, 1]) {
    const obs = { ...observe(), sideBlockedR: side > 0, sideBlockedL: side < 0 };
    assert.equal(clearPitSide(obs, side, 1.6, 4 * side, 5 * side, cap), 4 * side);
    assert.equal(obs.speedCap, cap);
    obs.speedCap = 12;
    clearPitSide(obs, side, 1.6, 4 * side, 5 * side, cap);
    assert.equal(obs.speedCap, 12);
  }
});

test("a hazard on the road or another car squeezing us retains priority", () => {
  assert.equal(clearPitSide({ ...observe(), evadeDs: 20 }, 1, 1.6, 3, 4, 30), 4);
  const obs = { ...observe(), hasSqueeze: true, squeezeLat: 4 };
  assert.equal(clearPitSide(obs, 1, 1.6, 3, 4, 30), 4);
  assert.equal(obs.speedCap, 30);
});
