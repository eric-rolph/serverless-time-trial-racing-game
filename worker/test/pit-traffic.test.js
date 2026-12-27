import assert from "node:assert/strict";
import { test } from "vitest";
import { clearPitSide, pitTrafficCap, PitExitTraffic } from "../public/js/pit-traffic.js";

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

const road = {
  S: 100, center: Array.from({ length: 100 }, (_, i) => [0, 0, i * 10]),
  tangent: Array(100).fill([0, 0, 1]), width: Array(100).fill(10),
};
const signal = new PitExitTraffic(road, { cumS: road.center.map(p => p[2]), totalLen: 1000 }, {
  limitOutAlong: 56, mouthOutAlong: 60, speedLimitMps: 20, exitTrackIdx: 3,
  exitPts: [[0,0,60], [0,0,65], [0,0,96]],
});
const through = { lapProgress: .96, pos: [0,0,960], linVel: [0,0,20] }; // 70 m = 3.5 seconds
const approaching = { s: 960, v: 20, pitPhase: "track" };

test("the merge signal looks through the lap seam and distinguishes speed from distance", () => {
  assert.equal(signal.seconds, 4);
  assert.equal(signal.closing(949, 20), false);
  assert.equal(signal.closing(950, 20), true);
  assert.equal(signal.closing(950, 19), false);
  assert.equal(signal.closing(10, 6), true);
  assert.equal(signal.closing(31, 50), false);
  assert.equal(signal.closing(29, 0), false);
  assert.equal(signal.closing(29, -10), false);
  assert.equal(signal.closing(500, 100), false);
});

test("solo practice, the pit lane, a retirement and a wreck cannot trigger their own warning", () => {
  assert.equal(signal.live(through, false, []), false);
  assert.equal(signal.live(through, true, [approaching]), true);
  for (const change of [{ pitPhase: "entering" }, { pitPhase: "pitting" }, { pitPhase: "exiting" },
    { retired: true }, { wreck: 1 }, { offRoad: true }, { s: 31 }]) {
    assert.equal(signal.live(through, true, [{ ...approaching, ...change }]), false);
  }
  assert.equal(signal.live(through, false, [{ ...approaching, pitPhase: "exiting" }]), true);
});

test("network traffic must be active, on the track and actually moving toward the merge", () => {
  const world = { states: [through], out: [false] };
  assert.equal(signal.live(null, true, [], world), true);
  world.out[0] = true;
  assert.equal(signal.live(null, true, [], world), false);
  for (const change of [{ pos: [8,0,960] }, { linVel: [80,0,0] }, { linVel: [0,0,-40] },
    { lapProgress: .03, pos: [0,0,30.1] }]) {
    assert.equal(signal.state({ ...through, ...change }), false);
  }
});

test("archived traffic uses the replay station and direction and skips pit and removed cars", () => {
  const p = { pos: through.pos, qx: 0, qy: 0, qz: 0, qw: 1, speed: 20, gear: 3, flags: 0 };
  assert.equal(signal.replay(p, 96), true);
  for (const change of [{ gear: 0 }, { qy: 1, qw: 0 }, { flags: 1 }, { flags: 64 }]) {
    assert.equal(signal.replay({ ...p, ...change }, 96), false);
  }
});
