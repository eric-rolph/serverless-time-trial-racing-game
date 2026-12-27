import { expect, it, vi } from "vitest";
import { visibleReviewFocus } from "../public/js/online-field.js";
import { OnlineTape, replayReview } from "../public/js/online-review.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { RaceReplayRecorder } from "../public/js/replay.js";
import { STATUS, TICK_RATE } from "../public/js/sim.js";
import { club, create, park } from "./online-club.js";

async function field(seat, revision) {
  const sims = [...(await create()).sims, ...(await create()).sims];
  const world = new OnlineWorld(sims, club, revision);
  for (const [i, when, fault] of [[seat, 13, STATUS.LIMITS], [2, 27, STATUS.LAP_INVALID]]) {
    const sim = sims[i], step = sim.step.bind(sim);
    sim.step = (...args) => step(...args) | (world.tick === when ? fault : 0);
  }
  return world;
}

function record(world, seat, ticks) {
  const race = { world, seat, event: "test-w3", phase: "void" };
  const tape = new OnlineTape(race);
  for (let i = 0; i < ticks; ++i) {
    if (!(i % 10)) tape.record([park, park]);
    world.step([park, park]);
  }
  return tape.finish(race);
}

it.each([1, 2, 3, 4].flatMap(v => [[0, v], [1, v]]))("keeps human %i and AI through the incident in v%i, including a rewind", async (offender, revision) => {
  const world = await field(offender, revision);
  const log = record(world, offender, 65);
  expect(log.incidents.map(e => e.tick)).toEqual([13, 27]);
  for (const seat of [0, 1]) {
    const view = await replayReview({ ...log, seat }, await field(offender, revision));
    for (const t of [12, 13, 14, 21, 65, 13]) {
      // Both requests stay on the tape after one human is out.
      expect(view.inputsAt(t)[offender]).toEqual(park);
      const { requested } = view.drivingAt(t);
      expect(requested[offender]).toEqual(t > 13 ? null : park);
      expect(requested[1 - offender]).toEqual(park);
    }
    expect(view.aiAt(27, 2)).toEqual(expect.objectContaining({ steer: expect.any(Number) }));
    expect(view.aiAt(28, 2)).toBeNull();
    expect(view.aiAt(0, 3)).toEqual({ steer: 0, throttle: 0, brake: 0 });
    for (const seat of [1, 4]) expect(view.aiAt(20, seat)).toBeNull();
    const rows = RaceReplayRecorder.createSamplePool(4);
    const flat = new Float32Array(4 * RaceReplayRecorder.STRIDE);
    for (const [at, index] of [[13, offender], [27, 2]]) {
      const slot = index < 2 ? index ^ seat : index;
      for (const t of [at - 1, at, at + 1, at + 8, at, at - 1]) {
        const sec = t / TICK_RATE;
        expect(view.sampleAt(sec, rows)).toBe(4);
        expect(view.sampleAt(sec, flat)).toBe(4);
        expect(!!(rows[index].flags & 64)).toBe(t > at);
        expect(flat[(index + 1) * RaceReplayRecorder.STRIDE - 1]).toBe(rows[index].flags);
        if (t === at) expect(rows[index].pos).toEqual(world.states[index].pos);
        const local = seat ? [rows[1], rows[0], rows[2], rows[3]] : rows;
        const camera = visibleReviewFocus(slot - 1, local, 4);
        expect(camera === slot - 1).toBe(t <= at);
        expect(local[camera + 1].flags & 64).toBe(0);
      }
    }
  }
});

it("distinguishes a second damaging hit from a continuing scrape without changing recorded events", async () => {
  const w = await create(), onHit = vi.fn(), first = vi.fn();
  w.states = [-1, 1].map(sign => ({
    pos: [.9 * sign, 0, 0], linVel: [-6 * sign, 0, 0], speed: 6,
    quat: [0, 0, 0, 1], angVel: [0, 0, 0],
  }));
  w.sims = w.sims.map(() => ({ applyCarContact: vi.fn() }));
  for (const tick of [10, 11, 65, 66]) {
    w.tick = tick;
    w.interactPair(0, 1, 0, onHit, first);
  }
  expect(first).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledWith(10, 0, 1, 12);
  expect(onHit).toHaveBeenCalledTimes(1);
  expect(onHit).toHaveBeenCalledWith(66, 0, 1, 12);
  expect(w.incidents).toEqual([{ tick: 10, kind: "Contact", seats: [0, 1] }]);
});

it("derives secondary impact markers locally, with a bounded frame budget", async () => {
  const log = record(await create(), 0, 700);
  const w = await create(), step = w.step.bind(w);
  w.step = (pair, impact) => {
    step(pair);
    if (w.tick > 100 && w.tick < 150) impact(w.tick, 0, 1, 10);
  };
  const replay = await replayReview(log, w);
  expect(replay.incidents).toEqual([]);
  expect(replay.highlights).toHaveLength(32);
  expect(replay.highlights[0]).toEqual({ tick: 101, kind: "Impact", seats: [0, 1], closingKmh: 36 });
  const changed = { ...log, incidents: replay.highlights };
  await expect(replayReview(changed, await create())).rejects.toThrow();
});
