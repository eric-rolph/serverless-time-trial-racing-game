import { describe, expect, it } from "vitest";
import { OnlineWorld } from "../public/js/online-world.js";
import { THREE_LAP_REVISION } from "../public/js/online-format.js";
import { STATUS, TICK_RATE } from "../public/js/sim.js";
import { alternate, club, create, go, park } from "./online-club.js";

async function field(track = club) {
  const front = await create(track), back = await create(track);
  return new OnlineWorld([...front.sims, ...back.sims], track);
}

describe("two human drivers and two local AI", () => {
  it("grids two rows on the same dry track, with the two humans abreast ahead of the AI", async () => {
    for (const track of [club, alternate]) {
      const world = await field(track);
      const [a, b, c, d] = world.states;
      const along = (a, b) => track.tangent[track.spawnIndex].reduce(
        (v, n, i) => v + n * (a.pos[i] - b.pos[i]), 0);
      expect(Math.abs(along(a, b))).toBeLessThan(.15);
      expect(Math.abs(along(c, d))).toBeLessThan(.01);
      expect(along(a, c)).toBeGreaterThan(9);
      expect(world.stamp().length).toBeLessThanOrEqual(200);
      expect(world.stamp()).not.toEqual((await create(track)).stamp());
      expect(() => new OnlineWorld([...world.sims.slice(0, 3), world.sims[0]], track)).toThrow(/distinct/);
    }
  });

  it("reproduces a valid AI Club win on separate WASM grids while both humans stay parked", async () => {
    const a = await field(), b = await field(), start = a.stamp();
    const pair = [park, park];
    // Neither peer can substitute a command for an AI car.
    const extras = [park, park, park, go];
    while (!a.result && a.tick < 180 * TICK_RATE) {
      a.step(pair);
      b.step(extras);
      if (a.tick === 2 * TICK_RATE) {
        expect(a.states[2].speed).toBeGreaterThan(4);
        expect(a.states[3].speed).toBeGreaterThan(4);
        expect(a.inputs[2].throttle).toBeGreaterThan(0);
        expect(a.inputs[0]).toEqual(park);
      }
      if (!(a.tick % TICK_RATE)) expect(a.stamp()).toEqual(b.stamp());
    }
    expect(a.result.reason).toBe("Finish");
    expect([2, 3]).toContain(a.result.winner);
    expect(a.sims[a.result.winner].lapTimeTicks()).toBe(a.tick);
    expect(a.incidents.filter(e => e.kind === "Contact" && e.seats[0] < 2)).toEqual([]);
    expect(b.result).toEqual(a.result);
    expect(a.stamp()).toEqual(b.stamp());
    expect(JSON.stringify([a.stamp(), a.result.winner, a.result.reason]).length).toBeLessThanOrEqual(240);
    expect(new OnlineWorld(a.sims, club).stamp()).toBe(start);
  }, 45000);

  it("keeps a worst-case four-car finish inside the existing wire budget", async () => {
    const world = await field();
    world.tick = 72000;
    for (const sim of world.sims) sim.stateHash = () => 0xffffffffffffffffn;
    world.status.fill(STATUS.ERROR | STATUS.RUNNING);
    world.damageAfter.fill(world.tick + 56);
    for (const driver of world.bots) Object.assign(driver, {
      lane: -640, cooldown: 15, steer: -32767, throttle: 65535, brake: 65535, flags: 4,
    });
    world.result = { winner: -1, reason: "Simulation error", tick: world.tick };
    expect(JSON.stringify([world.stamp(), -1, world.result.reason]).length).toBeLessThanOrEqual(240);
  });

  it("includes every lap clock in the three-lap stamp without increasing packet limits", async () => {
    const world = new OnlineWorld((await field()).sims, club, THREE_LAP_REVISION);
    expect(world.stamp().length).toBeLessThanOrEqual(200);
    world.tick = 216000;
    for (const sim of world.sims) sim.stateHash = () => 0xffffffffffffffffn;
    world.status.fill(STATUS.ERROR | STATUS.RUNNING);
    world.damageAfter.fill(world.tick + 56);
    world.completedLaps.fill(3);
    world.lastLapTick.fill(world.tick);
    for (const driver of world.bots) Object.assign(driver, {
      lane: -640, cooldown: 15, steer: -32767, throttle: 65535, brake: 65535, flags: 24,
    });
    world.result = { winner: -1, reason: "Simulation error", tick: world.tick };
    const stamp = world.stamp();
    expect(JSON.stringify([stamp, -1, world.result.reason]).length).toBeLessThanOrEqual(240);
    for (const array of [world.lastLapTick, world.completedLaps]) for (let i = 0; i < 4; ++i) {
      array[i]--;
      expect(world.stamp()).not.toBe(stamp);
      array[i]++;
    }
  });

  it("detects bot decision divergence and removes an invalid AI without ending the race", async () => {
    const world = await field(), start = world.stamp();
    world.bots[1].cooldown++;
    expect(world.stamp()).not.toEqual(start);
    const sim = world.sims[2], step = sim.step.bind(sim);
    sim.step = (...args) => step(...args) | STATUS.LIMITS;
    expect(world.step([go, go])).toBeNull();
    expect(world.out).toEqual([false, false, true, false]);
    expect(world.incidents).toEqual([{ tick: 1, kind: "Track limits", seats: [2] }]);
    expect(world.step([go, go])).toBeNull();
    expect(world.states.map(s => s.tick)).toEqual([2, 2, 1, 2]);
    expect(world.incidents).toHaveLength(1);
  });

  it("keeps damage and incident cooldowns independent during simultaneous contacts", async () => {
    const world = await field();
    // Cars 2 and 3 strike the two front cars in the same tick. Neither
    // pair should consume the other pair's damage interval.
    for (const i of [0, 1]) {
      const a = world.states[i], b = world.states[i + 2];
      b.pos[0] = a.pos[0] - 4.3;
      b.pos[1] = a.pos[1];
      b.pos[2] = a.pos[2];
      b.linVel[0] = 8;
    }
    world.tick = 7;
    world.interact();
    world.tick = 8;
    world.interact();
    expect(world.incidents).toEqual([
      { tick: 7, kind: "Contact", seats: [0, 2] },
      { tick: 7, kind: "Contact", seats: [1, 3] },
    ]);
    expect([...world.damageAfter].filter(Boolean)).toEqual([63, 63]);
    expect(world.sims.map(s => s.impacts().length > 0)).toEqual([true, true, true, true]);
  });
});
