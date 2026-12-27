import assert from "node:assert/strict";
import { test } from "vitest";
import { AIRaceManager } from "../public/js/ai-race.js";

// A frozen field at the end of an AI tick. Exercise the real sampling, gap and
// DRS code with controlled reference tables, without a renderer or a physics run.
function field(lengths = Array(16).fill(16)) {
  const S = lengths.length, cumS = [], cumDryTime = [], cumWetTime = [];
  let totalLen = 0;
  for (const metres of lengths) {
    cumS.push(totalLen);
    cumDryTime.push(totalLen / 64);
    cumWetTime.push(totalLen / 32);
    totalLen += metres;
  }
  const fill = x => Array(S).fill(x);
  return Object.assign(Object.create(AIRaceManager.prototype), {
    active: true, phase: "racing", playerTotalDist: 0, playerPrevSpeed: 52,
    playerDirtyAirBest: 0, playerDraftBest: 0, wet: false, vsc: { active: false },
    _playerAeroCtx: {}, _projBuf: { lat: 0 }, _sampleBuf: {},
    drsZones: [{ id: 3, startS: totalLen - 10, endS: 12 }],
    track: { center: fill([0, 0, 0]), up: fill([0, 1, 0]), tangent: fill([0, 0, 1]), width: fill(12) },
    geom: { S, totalLen, avgStep: totalLen / S, cumS, segLen: lengths, kappa: fill(0.016),
      sideX: fill(1), sideY: fill(0), sideZ: fill(0), lineOff: fill(0),
      cumDryTime, cumWetTime, refDrySec: totalLen / 64, refWetSec: totalLen / 32 },
    cars: [{ pitPhase: "track", spinTimer: 0, lat: 0, v: 58, s: 8 }],
  });
}

function compare(m, speed) {
  const expected = m.getPlayerAeroContext(null, speed).dirtyAirAmt;
  const actual = m.getPlayerDirtyAir(speed);
  assert.equal(actual, expected);
  return actual;
}

test("a lapped car across the line uses the player's lap and the current reference speeds", () => {
  const m = field();
  for (const base of [-4, 252, 256 * 37 - 4]) {
    m.playerTotalDist = base;
    for (const laps of [-2, 0, 3]) {
      Object.assign(m.cars[0], { s: 28, totalDist: base + 32 + 256 * laps });
      m.wet = false;
      assert.equal(compare(m, 52), (1.2 - 0.5) / 0.95);
      m.wet = true;
      assert.equal(compare(m, 52), (1.2 - 1) / 0.95);
      m.playerDirtyAirBest = 0.93;
      assert.equal(compare(m, 52), 0.93);
      m.playerDirtyAirBest = 0;
    }
  }
});

test("the earlier wake survives a straight or a slow player, with the original strict cutoffs", () => {
  const m = field(), c = m.cars[0];
  for (const [key, value] of [["pitPhase", "exiting"], ["spinTimer", 0.1], ["lat", -3.6],
    ["lat", 3.6], ["v", 22], ["s", 0.5], ["s", 255]]) {
    const was = c[key]; c[key] = value;
    assert.equal(compare(m, 52), 0);
    c[key] = was;
  }
  assert.equal(compare(m, NaN), 1);
  assert.equal(compare(m, 30), 0);
  m.geom.kappa[0] = 0;
  m.playerTotalDist = 4; // exactly 0.004 after interpolation
  assert.equal(compare(m, 52), 0);
  m.playerTotalDist += 0.01;
  assert.equal(compare(m, 52), 0.30);
  m.playerTotalDist = 0;
  for (const [best, expected] of [[0.04, 0], [0.040001, 0.040001], [1.2, 1]]) {
    m.playerDirtyAirBest = best;
    assert.equal(compare(m, 30), expected);
    assert.equal(compare(m, 52), expected);
  }
  m.cars.length = 0;
  assert.equal(compare(m, 52), 1);
  m.phase = "grid_lights";
  assert.equal(compare(m, 52), 0);
  m.phase = "racing"; m.active = false;
  assert.equal(compare(m, 52), 0);
});

test("signed station boundaries include 120 metres and a positive half lap on a short track", () => {
  const m = field(), c = m.cars[0];
  // Keep a rival at the far limit inside the time gate.
  m.geom.cumDryTime = m.geom.cumS.map(s => s / 128);
  m.geom.refDrySec = m.geom.totalLen / 128;
  c.s = 120;
  assert.equal(compare(m, 52), (1.2 - 120 / 128) / 0.95);
  c.s += 0.001;
  assert.equal(compare(m, 52), 0);
  const short = field([8, 8, 8, 8, 8, 8, 8, 8]);
  short.cars[0].s = 32;
  assert.equal(compare(short, 52), (1.2 - 0.5) / 0.95);
  short.cars[0].s += 0.001;
  assert.equal(compare(short, 52), 0);
});

test("two to eight cars on short, uneven and highly non-uniform circuits match the full context exactly", () => {
  let seed = 27;
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32;
  for (const lengths of [[4, 8, 3, 13, 8, 9], [12.25, 32.5, 81.1, 25, 140.3, 23.9],
    [...Array(32).fill(0.3), 187, 201, 327, 502]]) {
    const m = field(lengths), L = m.geom.totalLen;
    m.geom.kappa = lengths.map((_, i) => [0.003, -0.021, 0.006, 0.018, 0][i % 5]);
    let post = 0;
    for (let n = 0; n < 512; n++) {
      m.playerTotalDist = (n % 31 - 1 + random()) * L;
      m._projBuf.lat = 5 * random() - 2.5;
      m.wet = (n & 1) !== 0;
      m.playerDirtyAirBest = n % 3 ? 0 : random();
      m.cars = Array.from({ length: n % 7 + 1 }, (_, i) => ({
        s: (m.playerTotalDist + L + 0.25 + random() * Math.min(125, L)) % L,
        totalDist: m.playerTotalDist + (i - 3) * L, lat: 9 * random() - 4.5,
        pitPhase: random() > 0.15 ? "track" : "entering", v: 10 + 72 * random(), spinTimer: random() > 0.9 ? 1 : 0,
      }));
      if (compare(m, 16 + 68 * random()) > m.playerDirtyAirBest) post++;
    }
    assert.ok(post > 0);
  }
});

test("lazy reference lookup skips ineligible cars and never overwrites a held full-context result", () => {
  const m = field();
  m.cars = Array.from({ length: 7 }, (_, i) => ({ ...m.cars[0], s: i + 4 }));
  let calls = 0;
  m._distToRefTimeSec = function (s) { calls++; return AIRaceManager.prototype._distToRefTimeSec.call(this, s); };
  const context = m.getPlayerAeroContext(0, 52, 0);
  assert.equal(context.drsZoneId, 3);
  assert.equal(context.drsEligible, true);
  assert.equal(context.inSlipstream, true);
  assert.equal(context.aheadGapSec, 4 / 64);
  assert.equal(context.dirtyAirAmt, 0);
  const held = { ...context };
  calls = 0;
  assert.equal(m.getPlayerDirtyAir(52), 1);
  assert.ok(calls > 0 && calls <= 8);
  assert.deepEqual(context, held);
  calls = 0;
  m.getPlayerDirtyAir(30);
  m.geom.kappa.fill(0);
  m.getPlayerDirtyAir(52);
  m.geom.kappa.fill(-0.021);
  m._projBuf.lat = 4;
  m.getPlayerDirtyAir(52);
  assert.equal(calls, 0);
});
