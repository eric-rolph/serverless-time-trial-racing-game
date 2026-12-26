import { describe, expect, it } from "vitest";
import { OnlineWorld } from "../public/js/online-world.js";
import { COLLIDER_KIND, STATUS, TICK_RATE } from "../public/js/sim.js";
import { alternate, club, create, go, park, pilot } from "./online-club.js";

describe("two-player WASM races", () => {
  it("places both cars abreast on the real dry grid with distinct wheel positions", async () => {
    for (const track of [club, alternate]) {
      const race = await create(track);
      const [a, b] = race.states;
      expect(a.tick).toBe(0);
      expect(b.tick).toBe(0);
      expect(a.quat).toEqual(b.quat);
      const gap = a.pos.map((v, i) => v - b.pos[i]);
      expect(Math.hypot(...gap)).toBeCloseTo(4.6, 3);
      expect(gap.reduce((s, d, i) => s + d * track.tangent[track.spawnIndex][i], 0)).toBeCloseTo(0, 3);
      expect(a.wheels[0].pos).not.toEqual(b.wheels[0].pos);
      expect(() => new OnlineWorld([race.sims[0], race.sims[0]], track)).toThrow(/distinct/);
      race.sims[1].loadTrack(track.bytes, true);
      expect(() => new OnlineWorld(race.sims, track)).toThrow(/dry/);
    }
  });

  it("reproduces both cars, all checkpoints and the same winner on separate Club instances", async () => {
    const left = await create(), right = await create();
    const drivers = [pilot(club, left.sims[0], 0), pilot(club, left.sims[1], 1100)];
    expect(left.stamp()).toBe(right.stamp());
    let controls;
    while (!left.result && left.tick < 180 * TICK_RATE) {
      // The transport holds each verified 40 Hz input over ten 400 Hz ticks.
      if (left.tick % 10 === 0) controls = [drivers[0](left.states[0]), drivers[1](right.states[1])];
      left.step(controls);
      right.step(controls);
      if (!(left.tick % TICK_RATE)) expect(right.stamp()).toBe(left.stamp());
    }
    expect(left.result).toMatchObject({ winner: 0, reason: "Finish", tick: left.tick });
    expect(left.states[1].checkpoints).toBe((1 << club.checkpoints.length) - 1);
    expect(left.sims[0].lapTimeTicks()).toBe(left.tick);
    expect(right.stamp()).toBe(left.stamp());
    expect(right.result).toEqual(left.result);
    left.step([go, go]);
    expect(left.stamp()).toBe(right.stamp());
  }, 30000);

  it("sends equal and opposite contact impulses to two moving cars", async () => {
    const race = await create(), repeat = await create();
    const grid = race.stamp();
    const controls = [{ ...go, steer: 5500 }, { ...go, steer: -5500 }];
    let hit;
    for (let i = 0; i < 1200 && !race.result; i++) {
      race.step(controls);
      repeat.step(controls);
      const hits = race.sims.map(sim => sim.impacts().find(h => h.colliderKind === COLLIDER_KIND.CAR));
      if (hits[0]) { hit = hits; break; }
    }
    expect(hit).toBeDefined();
    expect(hit[0].impulse).toBeGreaterThan(0);
    expect(hit[1].impulse).toBeCloseTo(hit[0].impulse, 3);
    expect(hit[0].worldNormal[0]).toBeCloseTo(-hit[1].worldNormal[0], 5);
    expect(hit[0].worldNormal[2]).toBeCloseTo(-hit[1].worldNormal[2], 5);
    for (let i = 0; i < 100; ++i) { race.step([park, park]); repeat.step([park, park]); }
    expect(repeat.stamp()).toBe(race.stamp());
    expect(new OnlineWorld(race.sims, club).stamp()).toBe(grid);
  });

  it("adjudicates both seats together, including a dead heat, invalid lap and double fault", async () => {
    for (const [a, b, winner, reason, firstClock = 1] of [
      [STATUS.LAP_COMPLETE, STATUS.LAP_COMPLETE, -1, "Dead heat"],
      [STATUS.LAP_COMPLETE, STATUS.LAP_COMPLETE, 1, "Invalid lap clock", 0],
      [STATUS.LAP_INVALID, 0, 1, "Missed checkpoint"],
      [0, STATUS.LIMITS, 0, "Track limits"],
      [STATUS.LIMITS, STATUS.LIMITS, -1, "Track limits"],
      [STATUS.LAP_COMPLETE, STATUS.ERROR, -1, "Simulation error"],
    ]) {
      const race = await create();
      race.sims.forEach((sim, i) => {
        const step = sim.step.bind(sim);
        sim.step = (...args) => step(...args) | (i ? b : a);
        sim.lapTimeTicks = () => i ? 1 : firstClock;
      });
      race.step([park, park]);
      expect(race.result).toEqual({ winner, reason, tick: 1 });
      expect(race.states.map(s => s.tick)).toEqual([1, 1]);
    }
  });

  it("voids a skipped tick and ends a stalled race at the three-minute limit", async () => {
    const race = await create();
    race.sims[0].step(0, 0, 0, 0);
    expect(race.step([park, park])).toEqual({ winner: -1, reason: "Simulation error", tick: 1 });
    const stalled = new OnlineWorld(race.sims, club);
    stalled.tick = 180 * TICK_RATE - 1;
    for (const sim of stalled.sims) sim.state = () => ({ tick: 180 * TICK_RATE });
    expect(stalled.step([park, park])).toEqual({ winner: -1, reason: "Time limit", tick: 180 * TICK_RATE });
  });
});
