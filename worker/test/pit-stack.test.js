import { describe, expect, it } from "vitest";
import { warmTyre } from "../public/js/pit-garage.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { STACKS, THICK } from "../public/js/pit-room.js";

const idle = () => ({ near: false, x: 0, z: -300, y: .3, yaw: 0, v: 0, lift: 0,
  coming: false, serving: false, released: false, unseen: false, home: true, prog: 0,
  corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) });
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// For the wrapped body use the actual lathe profile, scaled as in
// PitStops._wrap. A gap on any axis proves the two wheels are separate.
// The two axles and the line of centres suffice on these recorded routes.
const profile = warmTyre(0).body[0].parameters.points;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function axle(q) {
  const a = q.flat * Math.PI / 2, c = Math.cos(a);
  return [Math.cos(q.yaw) * c, Math.sin(a), -Math.sin(q.yaw) * c];
}
function extent(axis, n, i) {
  const x = Math.abs(dot(axis, n)), r = Math.sqrt(Math.max(0, 1 - x * x));
  let radius = 0;
  for (const p of profile) radius = Math.max(radius, Math.abs(p.y) * THICK[i >> 1] / .292 * x + p.x * r);
  return radius;
}
function clearance(a, b, i, j) {
  const d = gap(a, b);
  if (d > .86) return d - .86;
  if (!d) return -1;
  const line = [(a.x - b.x) / d, (a.y - b.y) / d, (a.z - b.z) / d];
  const p = axle(a), q = axle(b);
  let best = -Infinity;
  for (const n of [p, q, line]) {
    best = Math.max(best, d * Math.abs(dot(n, line)) - extent(p, n, i) - extent(q, n, j));
  }
  return best;
}

function dispatch(side, hz) {
  const crew = new PitCrew(1, side, true), car = idle(), dt = 1 / hz;
  crew.room.open = true;
  const wheels = crew.corners.map(c => c.fresh);
  const record = { gap: Infinity, jump: 0, miss: 0, held: 0 };
  const last = wheels.map(() => ({}));
  const way = i => crew.room.ways[i * 3 + 2];
  const slots = () => wheels.map((w, i) => {
    const axle = i >> 1, x = side * STACKS[axle][0];
    expect(w.x).toBeCloseTo(x, 6);
    expect(w.z).toBeCloseTo(STACKS[axle][1], 6);
    expect(w.flat).toBe(1);
    return (w.y - crew.room.floor(x)) / THICK[axle];
  });
  for (let i = 0; i < hz; i++) crew.update(dt, car);
  const initial = slots();
  const far = side > 0 ? 1 : 0, near = 1 - far;
  for (const axle of [0, 2]) {
    expect(initial[axle + far]).toBeCloseTo(1.5, 6);
    expect(initial[axle + near]).toBeCloseTo(.5, 6);
  }
  const leave = () => {
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (last[i].x != null) record.jump = Math.max(record.jump, gap(last[i], w) * hz);
      Object.assign(last[i], w);
      for (let j = 0; j < i; j++) record.gap = Math.min(record.gap, clearance(w, wheels[j], i, j));
      const carrier = way(i);
      if (carrier.held === 1 && !carrier.there) {
        for (const h of crew.people[i * 3 + 2].hands) if (h.key === "carry" && h.t >= 1) {
          record.held++;
          record.miss = Math.max(record.miss, h.miss);
        }
      }
    }
  };
  function call(time, home, urgent = true) {
    Object.assign(car, { home, hurry: !home && urgent });
    for (let n = 0; n < Math.round(hz * time); n++) {
      crew.update(dt, car);
      leave();
    }
  }
  function check() {
    expect(record.gap).toBeGreaterThan(-1e-6);
    expect(record.held).toBeGreaterThan(100);
    expect(record.miss).toBeLessThan(.0041);
    expect(record.jump).toBeLessThan(7);
  }
  return { crew, wheels, call, slots, initial, check };
}

describe("the two stacks in the garage doorway", () => {
  it("gets back into position when a car enters during the return", () => {
    // A returning carrier already in the aisle used to wait through
    // the full departure delay again, then get trapped behind the line.
    const dt = 1 / 24, crew = new PitCrew(1, -1, true), car = idle();
    crew.room.open = true;
    const tick = seconds => {
      for (let i = 0; i < Math.round(seconds / dt); i++) crew.update(dt, car);
    };
    tick(1);
    car.home = false;
    tick(13);
    car.home = true;
    tick(9.2);
    car.home = false;
    car.z = -150;
    for (let i = 0; car.z < -.1 && i < 240; i++) {
      car.coming = car.z > -75;
      car.v = Math.min(22, Math.sqrt(-18 * car.z) + .05);
      car.z += car.v * dt;
      car.near = Math.abs(car.z) < 16;
      car.hurry = car.v > 4;
      crew.update(dt, car);
      if (car.z >= -9) expect(crew.room.out).toBe(true);
    }
    expect(car.z).toBeGreaterThanOrEqual(-.1);
    expect(crew.corners.every(q => q.fresh.flat === 0 && q.warm === 0)).toBe(true);
  });

  for (const side of [-1, 1]) {
    it("takes the top wheels first and returns them last on side " + side, () => {
      const s = dispatch(side, 30);
      s.call(14, false, false);
      expect(s.crew.room.out).toBe(true);
      s.call(20, true);
      expect(s.slots()).toEqual(s.initial);
      s.check();
    });
    it("responds to a new call as the last carrier turns back on side " + side, () => {
      const s = dispatch(side, 60);
      s.call(8, false);
      expect(s.crew.room.out).toBe(true);
      s.call(8.5, true);
      s.call(12, false);
      expect(s.crew.room.out).toBe(true);
      expect(s.wheels.every(q => q.flat === 0)).toBe(true);
      s.check();
    });
    it("restacks an interrupted pickup on side " + side, () => {
      const s = dispatch(side, 24);
      s.call(3.4, false);
      s.call(16, true);
      expect(s.slots()).toEqual(s.initial);
      s.check();
    });
  }

  for (const time of [4.8, 4.9]) {
    it(`keeps the wider rear wheels apart on a 24 Hz return after ${time}s`, () => {
      const s = dispatch(-1, 24);
      s.call(time, false);
      s.call(20, true);
      expect(s.slots()).toEqual(s.initial);
      s.check();
    });
  }

  it("waits to put the far rear down when a call is cancelled mid-turn", () => {
    const s = dispatch(-1, 120);
    s.call(4.25, false);
    s.call(20, true);
    expect(s.slots()).toEqual(s.initial);
    s.check();
  });

  for (const [hz, start] of [[50, 266084], [72, 312868]]) {
    it(`follows the hands through short and long frames at ${hz} Hz`, () => {
      // Replay two calls, one during a return, one after putting the set away.
      // Keep the actual frame sequence. A fixed tick hides the one-frame lag.
      let seed = start;
      const next = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
      const out = hz === 50 ? 2 + next() * 7 : 13.5;
      const rest = hz === 50 ? 7 + next() * 5.5 : 14.5 + next() * 3;
      const crew = new PitCrew(1, 1, true), car = idle();
      crew.room.open = true;
      const last = crew.corners.map(() => ({}));
      let peak = 0;
      function run(seconds, home, approach = false) {
        Object.assign(car, { home, hurry: !home });
        for (let t = 0; t < seconds - 1e-5;) {
          const dt = Math.max(1 / 160, (1 + .37 * (next() * 2 - 1)) / hz);
          t += dt;
          if (approach) {
            car.coming = car.z > -75;
            car.v = car.z < -.1 ? Math.min(22, Math.sqrt(-18 * car.z) + .05) : 0;
            car.z += car.v * dt;
            car.near = Math.abs(car.z) < 16;
            car.hurry = car.v > 4;
          }
          crew.update(dt, car);
          for (let i = 0; i < last.length; i++) {
            const w = crew.corners[i].fresh;
            if (last[i].x != null) peak = Math.max(peak, gap(w, last[i]) / dt);
            Object.assign(last[i], w);
          }
          if (car.z >= -9) expect(crew.room.out).toBe(true);
          if (approach && !car.v) break;
        }
      }
      run(.5, true);
      run(out, false);
      run(rest, true);
      car.z = -150;
      run(10, false, true);
      expect(car.z).toBeGreaterThanOrEqual(-.1);
      expect(crew.room.loads.every(w => w.down === 1)).toBe(true);
      expect(peak).toBeLessThan(7);
    });
  }
});
