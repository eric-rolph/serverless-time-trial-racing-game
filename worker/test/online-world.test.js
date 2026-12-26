import { describe, expect, it } from "vitest";
import { OnlineWorld } from "../public/js/online-world.js";
import { THREE_LAP_REVISION } from "../public/js/online-format.js";
import { COLLIDER_KIND, FLAG, STATUS, TICK_RATE } from "../public/js/sim.js";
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

  it("rejects a shortened clock after driving backwards across the real start line", async () => {
    const race = new OnlineWorld((await create()).sims, club, THREE_LAP_REVISION);
    const sim = race.sims[0], drive = pilot(club, sim, 0);
    function group(q) {
      for (let i = 0; i < 10 && !race.result; ++i) race.step([q, park]);
    }
    const reverse = { ...go, throttle: 38000 };
    group({ ...reverse, flags: FLAG.SHIFT_DOWN });
    while (!race.result && race.tick < 2000 && race.states[0].lapProgress < .75) group(reverse);
    expect(race.states[0].lapProgress).toBeGreaterThan(.75);
    while (!race.result && race.tick < 3000 && race.states[0].speed >= .35) group(park);
    const firstGear = { ...park, flags: FLAG.SHIFT_UP };
    while (!race.result && race.tick < 4000 && sim.gear() === 0) group(firstGear);
    expect(sim.gear()).toBe(1);
    // Cross the line forward again, then drive every gate. The kernel has
    // restarted its clock, but neither crossing earned a completed lap.
    while (!race.result && race.tick < 45000) group(drive(race.states[0]));
    expect(race.result).toMatchObject({ reason: "Invalid lap clock", winner: 1 });
    expect(sim.lapTimeTicks()).toBeLessThan(race.tick);
    expect(sim.lapTimeTicks()).toBeGreaterThan(0);
    expect([...race.completedLaps]).toEqual([0, 0]);
  }, 30000);

  it("requires a valid clock and all gates on every lap, including the second", async () => {
    const sims = (await create()).sims;
    const step = sims.map(sim => sim.step.bind(sim));
    for (const [fault, reason] of [[0, "Dead heat"], [STATUS.LIMITS, "Track limits"], [STATUS.LAP_INVALID, "Missed checkpoint"], ["reverse", "Invalid lap clock"]]) {
      const race = new OnlineWorld(sims, club, THREE_LAP_REVISION);
      // A backwards crossing clears the kernel clock but earns no lap.
      // On the next valid forward crossing the elapsed time is short.
      sims.forEach((sim, i) => {
        sim.step = (...args) => {
          const flags = step[i](...args);
          if (race.tick % 10) return flags;
          return flags | STATUS.LAP_COMPLETE | (i === 0 && race.tick === 20 && Number.isInteger(fault) ? fault : 0);
        };
        sim.lapTimeTicks = () => !i && race.tick === 20 && fault === "reverse" ? 6 : 10;
      });
      for (let k = 0; k < 19; ++k) race.step([park, park]);
      expect(race.result).toBeNull();
      expect([...race.completedLaps]).toEqual([1, 1]);
      expect([...race.lastLapTick]).toEqual([10, 10]);
      for (let k = 0; k < 11; ++k) race.step([park, park]);
      expect(race.result).toEqual({ reason, winner: fault ? 1 : -1, tick: fault ? 20 : 30 });
      expect([...race.completedLaps]).toEqual(fault ? [1, 2] : [3, 3]);
    }
  });
});
