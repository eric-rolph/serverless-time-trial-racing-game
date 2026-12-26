import { describe, expect, it } from "vitest";
import { CrowdLife } from "../public/js/crowd-life.js";

// Flat test track. Run the real panic, path, and integration code without
// a renderer. A car bearing down uses a separate priority movement.
function rig() {
  const cl = Object.create(CrowdLife.prototype);
  Object.assign(cl, {
    _v3: {}, _panicR: 22, _props: [], _actors: [], _obst: [],
    _pit: { bx: 0, bz: 0, tx: 1, tz: 0, fx: 0, fz: 1, by: 0 },
    _ground: () => 0, _verge: () => 100, _taken: () => false,
  });
  return cl;
}
function actor(seed, extra = {}) {
  return { active: true, seed, x: 7, y: 0, z: -4, yOff: 0, panicX: 0, panicZ: -4, path: new Float64Array(18),
    stand: -1, vig: -1, attachTo: -1, propR: -1, propL: -1, pair: -1, role: 0, inPit: true, ...extra };
}

function record(seed, fps, pit = true) {
  const cl = rig(), a = actor(seed, { inPit: pit, f_delay: 3 });
  cl._scare(a, 0, 0, -4, 4);
  const delay = a.panicT;
  cl._startFlee(a);
  const path = [], speed = [];
  let check = 0, frame = 0;
  while (a.moving && frame++ < fps * 18) {
    const x = a.x, z = a.z;
    cl._move(a, 1 / fps);
    speed.push(Math.hypot(a.x - x, a.z - z) * fps);
    path.push(Math.hypot(a.x - 7, a.z + 4));
    check = Math.max(check, a.fleeLook);
  }
  return { delay, speed, check, path, peak: Math.max(...speed), elapsed: speed.length / fps, done: a.x === a.tx && a.z === a.tz };
}

describe("people leaving the scene of a crash", () => {
  it("lets a quick starter be a slower runner and a late starter catch up", () => {
    const cohort = Array.from({ length: 48 }, (_, i) => record((i + 0.5) / 48, 60));
    const sorted = key => cohort.map(p => p[key]).sort((a, b) => a - b);
    const pace = sorted("peak"), wait = sorted("delay");
    expect(pace[43] - pace[4]).toBeGreaterThan(1.25);
    expect(wait[43] - wait[4]).toBeGreaterThan(0.42);
    expect(cohort.some(p => p.delay < wait[16] && p.peak < pace[16])).toBe(true);
    expect(cohort.some(p => p.delay > wait[32] && p.peak > pace[32])).toBe(true);
    expect(cohort.some(p => p.check > 0.6)).toBe(true);
    expect(cohort.some(p => p.check === 0)).toBe(true);
    for (const { speed, done, path } of cohort) {
      expect(done).toBe(true);
      expect(speed[0]).toBeLessThan(0.14);
      expect(speed.at(-1)).toBeLessThan(0.1);
      expect(path.every((d, i) => !i || d > path[i - 1])).toBe(true);
    }
    expect(record(0.876, 60)).toEqual(record(0.876, 60));
  });

  it("keeps the destination and travel time stable across frame rates", () => {
    for (const seed of [0.01, 0.248, 0.49, 0.585, 0.711, 0.991]) {
      const trips = [30, 48, 60, 120].map(fps => record(seed, fps, false));
      expect(trips.every(a => a.done && a.path.at(-1) === trips[0].path.at(-1))).toBe(true);
      expect(Math.max(...trips.map(a => a.elapsed)) - Math.min(...trips.map(a => a.elapsed))).toBeLessThan(0.04);
    }
  });

  it("shortens steps in a narrow aisle and still leaves room for the leader", () => {
    for (const reverse of [true, false]) {
      const cl = rig(), front = actor(0.112), tail = actor(0.762, { x: 6.1 });
      cl._actors = reverse ? [tail, front] : [front, tail];
      for (const a of cl._actors) {
        cl._startFlee(a);
        cl._moveTo(a, a === front ? 21 : 20, 0, -4, a === front ? 2.8 : 4.9);
      }
      let gap = Infinity;
      for (let i = 0; i < 480; i++) {
        for (const a of cl._actors) cl._move(a, 1 / 60);
        gap = Math.min(gap, front.x - tail.x);
      }
      expect(gap).toBeGreaterThanOrEqual(0.48);
      expect([front.x, tail.x]).toEqual([21, 20]);
    }
  });

  it("preserves a direct emergency dodge even if a bystander is close", () => {
    const cl = rig(), a = actor(0.44);
    cl._startFlee(a);
    cl._actors = [a, { ...a, x: 7.1 }];
    a.dodge = 2;
    cl._moveTo(a, 16, 0, -4, 6.4);
    cl._move(a, 0.1);
    expect(a.x).toBeCloseTo(7.64, 6);
  });
});
