import { describe, expect, it, vi } from "vitest";
import { GridPractice, practiceDriver } from "../public/js/grid-practice.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { startInputClock } from "../public/js/online-race.js";
import { OnlineTape, replayReview } from "../public/js/online-review.js";
import { gridLabel } from "../public/js/online-field.js";
import { onlineGridSlot } from "../public/js/online-grid-layout.js";
import { THREE_LAP_REVISION } from "../public/js/online-format.js";
import { ABS, RETIRE, TC } from "../public/js/online-pedals.js";
import { club, create, park } from "./online-club.js";

async function fresh(r) {
  const sims = [...(await create()).sims];
  if (r.cars === 4) sims.push(...(await create()).sims);
  return new OnlineWorld(sims, club, r.revision);
}

async function practice(cars = 2, laps = 1, sample = () => park) {
  let time = 0;
  const phases = [];
  const r = new GridPractice({ event: "club-test", cars, laps, now: () => time, sample,
    change(race) {
      phases.push(race.phase);
      if (race.phase === "lights") race.tape = new OnlineTape(race);
    } });
  r.ready(await fresh(r));
  function draw(dt, onInput) {
    time += dt;
    r.pump();
    while (r.step(onInput)) { /* consume exactly the budget of this paint */ }
  }
  return { r, phases, draw, advance(ms) { time += ms; } };
}

describe("local grid practice", () => {
  it("collects between paints without running the peer recovery path", async () => {
    const { r, draw, advance } = await practice();
    draw(3207.5);
    const tick = r.world.tick, next = r.next, recover = vi.fn();
    vi.useFakeTimers();
    const stop = startInputClock(r, undefined, recover);
    try {
      advance(175);
      vi.advanceTimersByTime(25);
      expect(r.next - next).toBe(7);
      expect(r.world.tick).toBe(tick);
      expect(recover).not.toHaveBeenCalled();
    } finally { stop(); vi.useRealTimers(); }
  });

  it.each([200, 710])("drops stale throttle when interrupted after %i ms without a draw", async lag => {
    const gas = { ...park, throttle: 65535, brake: 0 };
    let input = gas;
    const { r, draw, advance } = await practice(2, 1, () => input);
    draw(3207.5);
    expect(r.world.tick).toBe(3);
    for (let i = 0; i < 8; ++i) { advance(25); r.collectDue(); }
    advance(lag - 200);
    r.pause();
    input = park;
    advance(2000);
    r.resume();
    draw(17.5);
    expect(r.phase).toBe("live");
    expect(r.world.tick).toBe(10);
    expect(r.tape.count).toBe(1);
    draw(25);
    expect(r.pair[0]).toEqual(park);
    expect(r.world.tick).toBe(20);
    r.retiring = true;
    draw(25);
    const review = await replayReview(r.tape.finish(r), await fresh(r));
    expect(review.inputsAt(1)[0].throttle).toBe(65535);
    expect(review.inputsAt(11)[0].throttle).toBe(0);
  });

  it.each([1, 3])("finishes a %i lap time limit on a slow final frame", async laps => {
    const { r, draw } = await practice(2, laps);
    const last = r.world.endTick;
    // Isolate the scheduling boundary. A live WASM world correctly
    // rejects a jump in the tick counter without driving the whole lap.
    r.world.tick = last - 30;
    r.world.step = function() {
      if (++this.tick === last) this.result = { winner: -1, reason: "Time limit", tick: last };
    };
    r.next = r.world.tick / 10;
    draw(3200 + r.world.tick * 2.5 + 400);
    expect(r.result).toEqual({ winner: -1, reason: "Time limit", tick: last });
    expect(r.next).toBe(last / 10);
    expect(r.queue).toHaveLength(0);
  });

  it("runs through sustained slow frames and replays only commands actually driven", async () => {
    const entered = vi.fn(), { r, draw, advance } = await practice(4);
    draw(3200);
    for (let i = 0; i < 8; ++i) draw(135, entered);
    expect(r.phase).toBe("live");
    expect(r.world.tick).toBe(432);
    expect(entered).toHaveBeenCalledTimes(44);
    // At 1080 ms we have driven two ticks into a ten-tick command.
    // A timer may sample next actions even when the screen cannot draw.
    for (let i = 0; i < 12; ++i) { advance(25); r.collectDue(); }
    draw(0, entered);
    expect(r.world.tick).toBe(532);
    expect(r.tape.count).toBe(54);
    expect(entered.mock.calls.at(-1)[0]).toBe(4575);
    expect(r.nextInputAt).toBe(4600);
    for (let i = 0; i < 5; ++i) draw(400, entered);
    expect(r.phase).toBe("live");
    expect(r.world.tick).toBe(1032);
    expect(r.queue.length).toBeLessThanOrEqual(1);
    expect(r.tape.count).toBe(104);
    draw(710);
    expect(r.phase).toBe("paused");
    r.resume();
    r.retiring = true;
    draw(25);
    expect(r.result).toEqual({ reason: "Retirement", winner: 1, tick: 1040 });
    const replica = await fresh(r);
    await replayReview(r.tape.finish(r), replica);
    expect(replica.stamp()).toBe(r.world.stamp());
  });


  it("holds the start, wheel and inputs on pause without restarting the tape", async () => {
    const sample = vi.fn(() => park), entered = vi.fn();
    const { r, draw, advance } = await practice(4, 3, sample);
    draw(2500);
    const tape = r.tape;
    r.pause();
    draw(9000);
    expect(r.phase).toBe("paused");
    expect(r.nextInputAt).toBe(Infinity);
    expect(sample).not.toHaveBeenCalled();
    r.resume();
    expect(r.remaining).toBe(700);
    expect(r.tape).toBe(tape);
    draw(700);
    expect(sample).toHaveBeenCalledTimes(1);
    advance(6);
    r.collectDue();
    r.pause();
    const stamp = r.world.stamp();
    draw(14000, entered);
    expect(r.world.stamp()).toBe(stamp);
    expect(entered).not.toHaveBeenCalled();
    r.resume();
    draw(19, entered);
    expect(r.world.tick).toBe(10);
    expect(sample).toHaveBeenCalledTimes(2);
    expect(entered).toHaveBeenCalledWith(26200, 26200, 26225);
    expect(r.tape).toBe(tape);
  });

  it("takes its lane from the painted grid and keeps online seat labels separate", () => {
    for (const n of [2, 4]) {
      const d = practiceDriver(club, n);
      expect(d.seat).toBe(1);
      expect(d.lane).toBe(Math.round(100 * onlineGridSlot(club, 1, n).lat));
    }
    expect([0, 1, 2, 3].map(i => gridLabel(i, true))).toEqual(["You", "AI 1", "AI 2", "AI 3"]);
    expect([0, 1, 2, 3].map(i => gridLabel(i))).toEqual(["Host", "Guest", "AI 1", "AI 2"]);
  });

  it("uses the real lights, shares one input cursor and never advances ahead of time", async () => {
    const sample = vi.fn(() => park), entered = vi.fn();
    const { r, draw, advance, phases } = await practice(2, 1, sample);
    draw(3199);
    expect(sample).not.toHaveBeenCalled();
    draw(1);
    expect(r.world.tick).toBe(0);
    advance(25);
    r.collectDue();
    draw(0, entered);
    expect(sample.mock.calls).toEqual([[.025, 3200, true], [.025, 3225, true]]);
    expect(entered.mock.calls).toEqual([[3200, 3200, 3225]]);
    draw(0);
    expect(r.world.tick).toBe(10);
    draw(75);
    expect(r.world.tick).toBe(40);
    expect(r.tape.count).toBe(4);
    expect(sample).toHaveBeenCalledTimes(5);
    draw(850);
    expect(phases).toEqual(["lights", "live", "paused"]);
    expect(r.world.tick).toBe(40);
    r.resume();
    draw(7.5);
    expect(r.world.tick).toBe(43);
    expect(r.tape.count).toBe(5);
    draw(2000);
    expect(r.phase).toBe("paused");
    r.resume();
    draw(17.5);
    expect(r.world.tick).toBe(50);
    expect(r.tape.count).toBe(5);
    draw(25);
    expect(r.world.tick).toBe(60);
    expect(r.tape.count).toBe(6);
  });

  it("keeps three laps and all assists on an independently replayable practice prefix", async () => {
    const { r, draw, phases } = await practice(4, 3, () => ({ ...park, flags: ABS | TC }));
    expect(r.revision).toBe(THREE_LAP_REVISION);
    draw(3200);
    for (let i = 0; i < 96; ++i) draw(20);
    expect(r.world.tick).toBe(768);
    expect(r.tape.mark()).toBe(true);
    r.retiring = true;
    draw(25);
    expect(r.result).toEqual({ reason: "Retirement", winner: 1, tick: 770 });
    expect(r.phase).toBe("done");
    r.fail("ignored");
    const log = r.tape.finish(r);
    expect(log.incidents).toContainEqual({ tick: 768, kind: "Marked", seats: [0] });
    const review = await replayReview(log, await fresh(r));
    expect(review.inputsAt(1)[0].flags).toBe(ABS | TC);
    expect(review.inputsAt(770)[0].flags).toBe(RETIRE);
    r.ready(await fresh(r));
    expect(r.world.tick).toBe(0);
    expect(r.latest).toBeNull();
    expect(r.retiring).toBe(false);
    expect(r.tape.count).toBe(0);
    expect(phases).toEqual(["lights", "live", "done", "lights"]);
  }, 20000);

  it("withdraws the sole eliminated human on a group boundary", async () => {
    const { r, draw } = await practice(4, 1);
    draw(3213);
    r.world.out[0] = true;
    draw(25);
    expect(r.result).toEqual({ tick: 10, reason: "Retirement", winner: 1 });
    expect(r.world.result).toBeNull();
  });

  it("replays the AI car's actual finishing tick on an independent Club grid", async () => {
    const { r, draw } = await practice();
    draw(3200);
    for (let i = 0; i < 7201 && r.phase === "live"; i++) draw(25);
    expect(r.result).toMatchObject({ winner: 1, reason: "Finish" });
    expect(r.world.tick).toBeLessThan(72000);
    const end = r.tape.finish(r);
    const replica = await fresh(r);
    await replayReview(end, replica);
    expect(replica.stamp()).toBe(r.world.stamp());
    expect(replica.result).toEqual(r.result);
  }, 30000);
});
