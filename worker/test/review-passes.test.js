import { describe, expect, it } from "vitest";
import { RaceDistance } from "../public/js/race-distance.js";
import { ReviewPasses, MAX_CROSSINGS } from "../public/js/review-passes.js";
import { STATUS, TICK_RATE } from "../public/js/sim.js";

const straight = {
  S: 5,
  center: [0, 5, 15, 19, -5].map(z => [0, 0, z]),
  tangent: Array.from({ length: 5 }, () => [0, 0, 1]),
};

describe("distance on the road", () => {
  it("keeps measuring before and after the nearest station changes", () => {
    const route = new RaceDistance(straight);
    for (let i = 0; i <= 120; ++i) {
      const z = 5 + i / 10;
      const lapProgress = z < 10 ? (1 + (z - 5) / 10) / 5 : .4;
      expect(route.at({ pos: [1.3, .6, z], lapProgress })).toBeCloseTo(z, 6);
    }
  });

  it("places the two lanes of a banked bend at the same timing point", () => {
    const norm = Math.sqrt(.5);
    const route = new RaceDistance({ S: 4, center: [[10,0,0],[0,0,10],[-10,0,0],[0,0,-10]],
      tangent: [[0,0,1],[-1,0,0],[0,0,-1],[1,0,0]] });
    for (const r of [8, 12]) {
      const p = [norm * r, .1 * (r - 10), norm * r];
      for (const lapProgress of [0, .25]) expect(route.at({ pos: p, lapProgress })).toBeCloseTo(10 * norm);
    }
  });

  it("unwraps the last station and backing up over the timing line", () => {
    const r = new RaceDistance(straight);
    const p = { pos: [0, 0, -1], lapProgress: .96, checkpoints: 7 };
    expect(r.at(p)).toBeCloseTo(r.length - 1);
    expect(r.at({ ...p, checkpoints: 0 })).toBeCloseTo(-1);
    expect(r.at({ ...p, lapProgress: 0, checkpoints: 0 })).toBeCloseTo(-1);
  });
});

function race(n = 2) {
  const world = { track: straight, tick: 4 * TICK_RATE, out: Array(n).fill(false), status: Array(n).fill(0),
    contactAfter: new Uint32Array(n * (n - 1) / 2),
    states: Array.from({ length: n }, (_, i) => ({ pos: [i * 2, 0, 10], lapProgress: .4, linVel: [0,0,22] })) };
  const tracker = new ReviewPasses(world), saved = [];
  function step(z, count = 1) {
    world.states[0].pos[2] = z;
    for (let k = 0; k < count; ++k) {
      if (tracker.step(world)) saved.push(world.tick);
      world.tick++;
    }
  }
  return { world, tracker, saved, step };
}

it("marks the crossing only once a full length is held for half a second", () => {
  const { step, tracker, saved } = race();
  step(5);
  step(8, 10);
  step(10);
  step(10.02, 10);
  step(15, 200);
  expect(saved).toEqual([1612]);
  expect(tracker.events).toEqual([]);
  step(15);
  expect(tracker.events).toEqual([{ tick: 1612, seats: [0, 1], kind: "Pass", overlapTicks: 21 }]);
  step(9);
  step(5, 201);
  expect(tracker.events[1].seats).toEqual([1, 0]);
  expect(tracker.events[1].overlapTicks).toBe(1);
});

it("only counts ticks alongside when the lead shrinks during confirmation", () => {
  const { step, tracker } = race();
  step(5);
  step(8, 8);
  step(11, 10);
  step(15, 75);
  step(14, 5);
  step(15, 201);
  expect(tracker.events).toEqual([{ tick: 1609, seats: [0, 1], kind: "Pass", overlapTicks: 23 }]);
});

it("discards the previous challenge when the original leader pulls clear", () => {
  const { step, tracker } = race();
  step(5);
  step(7, 42);
  step(5);
  step(11, 10);
  step(15, 201);
  expect(tracker.events[0].overlapTicks).toBe(10);
});

it.each(["start", "stopped", "reverse", "excluded", "finish", "touch", "third car", "wide", "lost lead"])(
  "skips a position change with %s", cause => {
    const { step, tracker, world } = race(4);
    if (cause === "start") world.tick = 10;
    step(5);
    step(11);
    if (cause === "stopped") world.states[1].linVel[2] = 0;
    if (cause === "reverse") world.states[1].linVel[2] = -12;
    if (cause === "excluded") world.out[1] = true;
    if (cause === "finish") world.status[0] = STATUS.LAP_COMPLETE;
    if (cause === "touch") world.contactAfter[0] = world.tick + 200;
    if (cause === "third car") world.contactAfter[3] = world.tick + 200;
    if (cause === "wide") world.status[1] = STATUS.OFF_TRACK;
    step(15, 200);
    step(cause === "lost lead" ? 7 : 15, 10);
    expect(tracker.events.filter(e => e.seats.includes(1))).toEqual([]);
  });

it("bounds exact captures when two drivers exchange the lead repeatedly", () => {
  const { step, tracker, saved } = race();
  step(5);
  for (let i = 0; i < 100; ++i) { step(11); step(9); }
  step(15, 201);
  expect(saved).toHaveLength(MAX_CROSSINGS);
  expect(tracker.events).toEqual([]);
});

it("distinguishes a pass near a lap crossing from catching lapped traffic", () => {
  for (const lapped of [true, false]) {
    const { world, step, tracker } = race();
    world.laps = 3;
    world.completedLaps = [1, lapped ? 0 : 1];
    step(5);
    step(8, 10);
    world.status[0] = STATUS.LAP_COMPLETE;
    step(11);
    world.status[0] = STATUS.RUNNING;
    step(15, 201);
    expect(tracker.events).toHaveLength(lapped ? 0 : 1);
  }
});
