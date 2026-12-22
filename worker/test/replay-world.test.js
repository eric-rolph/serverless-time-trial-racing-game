import { describe, it, expect } from "vitest";
import { WorldLog, ReplayTape } from "../public/js/replay.js";

const pose = (id, awake, x) => ({ id, awake, pos: [x, 0.5, 0], quat: [0, 0, 0, 1] });
const blow = (id, flags, speed) => ({ colliderKind: 10, material: 2, flags, colliderId: id, approachSpeed: speed, impulse: 5, worldPos: [1, 2, 3], localPos: [0, 0, 2], worldNormal: [0, 0, 1] });
const lap = () => {
  const log = new WorldLog(), sim = { hit: [], far: [], out: [], parts: 0, impacts() { return this.hit; }, secondaryImpacts() { return this.far; }, movedObjects() { return this.out; }, partFlags() { return this.parts; } };
  const at = (tick, sample = tick % 4 === 0) => { log.capture(sim, tick, sample); sim.hit = []; sim.far = []; };
  sim.hit = [blow(7, 1, 12)]; at(10);
  sim.hit = [blow(7, 0, 12)]; at(11); // the same blow, still going on
  for (let k = 0; k <= 5; k++) { sim.out = [pose(7, k < 5, k)]; at(12 + 4 * k); }
  at(36); at(40); // it lies still: nothing more to keep
  sim.parts = 3; at(44);
  sim.far = [blow(9, 0x11, 4)]; at(45);
  return log;
};

describe("what a lap did to the world, in its replay", () => {
  it("keeps every blow once and an object only while it moves", () => {
    const log = lap();
    expect(log.hits.n).toBe(3);
    expect(log.moves.n).toBe(6);
    expect([0, 1, 2, 3].map((i) => log.hitTick(i))).toEqual([10, 44, 45, Infinity]);
    const ev = log.hit(0, WorldLog.blankHit());
    expect(ev).toMatchObject(blow(7, 1, 12));
    expect(log.hit(1, ev)).toMatchObject({ colliderKind: -1, flags: 3 });
  });

  it("puts objects where they were at any moment, forwards and backwards", () => {
    const log = new WorldLog(lap().saved);
    expect(log.moved(11)).toHaveLength(0);
    expect(log.moved(14)[0]).toMatchObject({ id: 7, awake: true, pos: [0.5, 0.5, 0] });
    expect(log.moved(32)[0]).toMatchObject({ awake: true, pos: [5, 0.5, 0] });
    expect(log.moved(90)[0]).toMatchObject({ awake: false, pos: [5, 0.5, 0] });
    expect(log.moved(20)[0]).toMatchObject({ awake: true, pos: [2, 0.5, 0] });
    expect(log.moved(0)).toHaveLength(0);
  });

  it("goes with the tape from the worker, and an old simulation without events still replays", () => {
    const ticks = new DataView(new ArrayBuffer(17 * 8)), saved = lap().saved;
    expect(new ReplayTape(17, ticks, null, saved).world.hits.n).toBe(3);
    const bare = new ReplayTape(17, ticks);
    expect(bare.world.moved(5)).toHaveLength(0);
    expect(() => bare.world.capture({}, 4, true)).not.toThrow();
  });
});
