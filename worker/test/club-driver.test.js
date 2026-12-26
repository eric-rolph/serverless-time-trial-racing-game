import { describe, expect, it } from "vitest";
import { ClubDriver } from "../public/js/club-driver.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { FLAG } from "../public/js/sim.js";
import { club, create, pilot, park } from "./online-club.js";

// Isolate the 40 Hz pedal/gear decision at a given point on a real road.
// The integration test below then runs actual cars and contact physics.
function state(i, speed, lane = 0) {
  const [x, y, z] = club.center[i], [tx, , tz] = club.tangent[i];
  const yaw = Math.atan2(tx, tz);
  return {
    pos: [x + tz * lane, y, z - tx * lane],
    quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
    speed, tick: 4000, lapProgress: i / club.S, linVel: [tx * speed, 0, tz * speed],
    wheels: Array.from({ length: 4 }, () => ({ slipRatio: 0 })),
  };
}

function start({ rpm = 6000, gear = 4, energy = 1, index = club.spawnIndex, pace = 65, load = 2500 } = {}) {
  const driver = new ClubDriver(club, 2);
  driver.plan.fill(pace);
  Object.assign(driver, { lane: 0, throttle: 57000, brake: 0 });
  const car = state(index, 38);
  const sim = { rpm: () => rpm, gear: () => gear, energy: () => energy, tireLoad: i => i ? 2500 : load };
  const world = { states: [null, null, car, null], sims: [null, null, sim, null], out: [true, true, false, true] };
  const step = () => driver.decide(world);
  return { car, driver, world, step };
}

describe("mixed race drivers", () => {
  it("combines deployment and a shift without retriggering the shift", () => {
    const { driver, step } = start({ rpm: 7550 });
    step();
    expect(driver.flags).toBe(FLAG.SHIFT_UP | FLAG.BOOST | FLAG.DRS);
    step();
    expect(driver.flags).toBe(FLAG.BOOST | FLAG.DRS);
    expect(driver.cooldown).toBe(14);
    const top = start({ rpm: 7550, gear: 8, energy: .01 });
    top.step();
    expect(top.driver.flags).toBe(FLAG.DRS);
    expect(top.driver.cooldown).toBe(0);
  });

  it("holds electric power under slip, braking and when closing through the timing line", () => {
    const slip = start();
    slip.car.wheels[3].slipRatio = .18;
    slip.step();
    expect(slip.driver.flags & FLAG.BOOST).toBe(0);
    expect(slip.driver.throttle).toBeLessThan(.4 * 65535);
    const braking = start({ pace: 24 });
    braking.step();
    expect(braking.driver.brake).toBeGreaterThan(0);
    expect(braking.driver.flags & (FLAG.BOOST | FLAG.DRS)).toBe(0);
    const wrap = start({ index: club.S - 3 });
    wrap.world.out[0] = false;
    wrap.world.states[0] = state(1, 12);
    wrap.step();
    expect(wrap.driver.brake).toBeGreaterThan(0);
    expect(wrap.driver.flags & (FLAG.BOOST | FLAG.DRS)).toBe(0);
  });

  it("avoids adding full pressure while unloaded and eases a locked front", () => {
    const good = start({ pace: 22 }), lifted = start({ pace: 22, load: 0 });
    good.step();
    lifted.step();
    expect(lifted.driver.brake).toBeLessThan(good.driver.brake * .3);
    const before = good.driver.brake;
    good.car.wheels[0].slipRatio = -.24;
    good.step();
    expect(good.driver.brake).toBeLessThan(before / 2);
  });

  it("passes a late braker and a parked driver without accepting extra human commands", async () => {
    const sims = [...(await create()).sims, ...(await create()).sims];
    const world = new OnlineWorld(sims, club);
    const driver = pilot(club, sims[0], 0);
    while (world.tick < 12 * 400 && !world.result) {
      const inputs = [world.tick >= 1200 ? park : driver(world.states[0]), park, park, park];
      for (let i = 0; i < 10 && !world.result; ++i) world.step(inputs);
    }
    expect(world.tick).toBe(12 * 400);
    expect(world.incidents.filter(e => e.seats.some(i => i >= 2))).toEqual([]);
    expect(world.states[2].lapProgress).toBeGreaterThan(world.states[0].lapProgress);
    expect(world.states[3].lapProgress).toBeGreaterThan(world.states[1].lapProgress);
    expect(() => new OnlineWorld(sims.slice(0, 2), club, 2)).toThrow(/revision/);
  });
});
