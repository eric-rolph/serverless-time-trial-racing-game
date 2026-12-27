import { afterEach, expect, it, vi } from "vitest";
import { OnlineRace, startInputClock } from "../public/js/online-race.js";

// Start from a completed display at 100 ms with a one-group transport buffer.
// This fixture supplies delivery order only. The paired race tests also
// exercise commitments, checkpoints and real world replays.
function gap() {
  vi.useFakeTimers();
  const seen = [], samples = [], steps = [];
  const zero = Date.now() - 100;
  const race = new OnlineRace({ seat: 0, now: () => Date.now(), send: () => true, change() {} });
  race.start(25, zero);
  race.phase = "live";
  race.world = {
    tick: 30,
    step(pair) { steps.push(pair.map(c => c.id)); this.tick++; },
    stamp() { return String(this.tick); },
  };
  race.lastPump = zero + 100;
  race.frameMs = 16;
  race.next = 5;
  const deliver = i => { race.frame(i).other = { id: i, flags: 0 }; };
  race.collect = i => {
    samples.push(i);
    Object.assign(race.frame(i), { own: { id: i, flags: 0 }, collectedAt: race.now() });
    deliver(i);
  };
  race.collect(3);
  race.collect(4);
  const advance = () => {
    const before = race.world.tick;
    while (race.step()) { /* consume this budget */ }
    seen.push(race.world.tick - before);
  };
  const stop = startInputClock(race, undefined, advance);
  return { race, zero, stop, seen, steps, samples, deliver, advance };
}
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it("keeps a short paint gap moving in real order with at most one group per wake", () => {
  const { race, seen, samples, steps, zero, stop, advance } = gap();
  vi.advanceTimersByTime(49);
  expect(seen).toEqual([]);
  vi.advanceTimersByTime(151);
  expect(seen.length).toBeGreaterThan(4);
  expect(Math.max(...seen)).toBeLessThanOrEqual(10);
  expect(samples).toEqual([3,4,5,6,7,8,9,10,11,12]);
  expect(race.lastPump).toBe(zero + 100);
  expect(race.frameMs).toBe(16);
  expect(race.budget).toBe(0);
  race.pump();
  advance();
  expect(race.world.tick).toBeLessThanOrEqual(110);
  expect(race.world.tick).toBeGreaterThanOrEqual(90);
  expect(steps).toEqual(steps.map((_, k) => Array(2).fill(3 + Math.floor(k / 10))));
  stop();
  vi.advanceTimersByTime(200);
  expect(samples.at(-1)).toBe(12);
});

it("waits for the first missing verified pair and preserves the display's reserve", () => {
  const { race, seen, deliver, stop } = gap();
  delete race.frame(3).other;
  vi.advanceTimersByTime(100);
  expect(seen).toEqual([]);
  expect(race.stalls).toBe(0);
  expect(race.world.tick).toBe(30);
  race.reserve = 115;
  race.trim = 5;
  deliver(3);
  vi.advanceTimersByTime(25);
  expect(race.world.tick).toBe(34);
  expect(race.trim).toBe(5);
  delete race.frame(4).own;
  vi.advanceTimersByTime(100);
  expect(race.world.tick).toBe(40);
  expect(race.stalls).toBe(0);
  stop();
});

it("stops advancing through a sustained blackout and still voids on the original elapsed limit", () => {
  const { race } = gap();
  vi.advanceTimersByTime(350);
  const frozen = race.world.tick;
  expect(frozen).toBeGreaterThan(30);
  expect(frozen).toBeLessThanOrEqual(130);
  vi.advanceTimersByTime(350);
  expect(race.world.tick).toBe(frozen);
  expect(race.phase).toBe("live");
  vi.advanceTimersByTime(25);
  expect(race.phase).toBe("void");
  expect(vi.getTimerCount()).toBe(0);
});
