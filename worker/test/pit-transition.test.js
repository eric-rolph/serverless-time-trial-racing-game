import { describe, expect, it } from "vitest";
import { PitCrew } from "../public/js/pit-crew.js";
import { BODY, BONE } from "../public/js/pit-figures.js";

const point = (f, j, x, y, z = 0) => [0, 1, 2].map((k) => {
  const n = j * 12 + k;
  return f[n + 9] + x * f[n] + y * f[n + 3] + z * f[n + 6];
});
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const handle = (q) => point(q.gun, 0, -0.022, -0.115, -0.205);
const palm = (b) => point(b.f, BONE.ARM + BONE.SIDE + 4, 0.030, -0.078);
const start = () => ({ x: 0, z: -400, y: 0.3, v: 0, yaw: 0, home: true, near: false,
  corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) });

describe("wheel gun handoff", () => {
  for (const [side, hz, hurry] of [[1, 24, false], [-1, 60, true]]) {
    it(`keeps contact through the lift, set-down and turn at ${hz} Hz`, () => {
      const crew = new PitCrew(1, side, true), car = start(), dt = 1 / hz, prior = [];
      crew.room.open = true;
      let moving = 0, miss = 0, height = 0, knee = 1, y = 1;
      for (let i = 0; i < 26 * hz; i++) {
        car.home = i < 0.5 * hz || i >= 14 * hz;
        car.hurry = hurry && !car.home;
        crew.update(dt, car);
        for (const [k, q] of crew.corners.entries()) {
          const b = crew.people[3 * k], p = handle(q);
          if (prior[k] && distance(prior[k], p) * hz > 0.05) {
            moving++;
            miss = Math.max(miss, distance(palm(b), p));
          }
          prior[k] = p;
          for (let leg = 0; leg < 2; leg++) {
            const f = b.f, a = (BONE.LEG + BONE.SIDE * leg + 4) * 12;
            knee = Math.min(knee, f[a - 2] - b.floor);
            const angle = (leg ? -1 : 1) * BODY.LEG_OUT;
            const up = Math.sin(angle) * f[a + 1] + Math.cos(angle) * f[a + 4], forward = f[a + 7];
            const sole = f[a + 10] - b.floor + Math.min(-0.09 * up - 0.07 * forward, -0.09 * up + 0.11 * forward, -0.072 * up + 0.172 * forward);
            y = Math.min(y, sole);
            if (b.feet[leg].t === 1) height = Math.max(height, sole);
          }
          if (i === 13 * hz) expect(q.gun[10]).toBeGreaterThan(0.25);
          if (i === 26 * hz - 1) {
            expect(q.gun[10]).toBeLessThan(0.07);
            expect(b.f[10]).toBeLessThan(0.62);
          }
        }
      }
      expect(moving).toBeGreaterThan(2 * hz);
      expect(miss).toBeLessThan(0.005);
      expect(knee).toBeGreaterThan(0.07499);
      expect(y).toBeGreaterThan(-0.00001);
      expect(height).toBeLessThan(0.00001);
    });
  }

  it("finishes the last walking step before bracing against the gun", () => {
    const crew = new PitCrew(1, 1, true), car = start(), b = crew.people[6], foot = b.feet[0];
    crew.room.open = true;
    let sample = 0, peak = 0, last = 0;
    for (let n = 0; n <= 511; n++) {
      car.home = n < 60;
      car.hurry = !car.home;
      const x = foot.x, z = foot.z;
      crew.update(1 / 120, car);
      if (n >= 506 && b.hands[1].key === "gun") {
        sample++;
        last = Math.hypot(foot.x - x, foot.z - z) * 120;
        peak = Math.max(peak, last);
      }
    }
    expect(sample).toBe(6);
    expect(peak).toBeLessThan(1.5);
    expect(last).toBeLessThan(0.05);
  });

  it("can reverse a pickup, freeze, then take the handle again", () => {
    const crew = new PitCrew(1, 1, true), car = start(), q = crew.corners[0], body = crew.people[0];
    crew.room.open = true;
    let reverse = -1, low = 1, miss = 0;
    for (let i = 0; i < 60 * 12; i++) {
      car.home = i < 30 || (reverse >= 0 && i - reverse < 13);
      crew.update(1 / 60, car);
      if (q.carry > 0.5 && reverse < 0 && !car.home) {
        reverse = i;
        const pose = body.f.slice(), gun = q.gun.slice();
        crew.update(0, car);
        expect(body.f).toEqual(pose);
        expect(q.gun).toEqual(gun);
      }
      if (reverse >= 0) {
        low = Math.min(low, q.carry);
        miss = Math.max(miss, distance(palm(body), handle(q)));
      }
    }
    expect(reverse).toBeGreaterThan(0);
    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThan(0.3);
    expect(miss).toBeLessThan(0.005);
    expect(q.carry).toBe(1);
  });

  it("does not move an unattended gun with a late car or fire it on the ground", () => {
    const crew = new PitCrew(1, 1, true), car = start();
    crew.room.open = true;
    crew.update(1 / 60, car);
    const rest = crew.corners.map(handle);
    car.home = false;
    car.serving = true;
    car.near = true;
    car.z = 0.16;
    car.yaw = 0.02;
    car.corner.fill(0.23);
    car.wheels.forEach((w, k) => { w[0] = k % 2 ? -0.84 : 0.84; w[1] = 0.335; w[2] = car.z + (k < 2 ? 1.3 : -1.3); });
    for (let i = 0; i < 30; i++) crew.update(1 / 60, car);
    crew.corners.forEach((q, k) => {
      expect(distance(rest[k], handle(q))).toBeLessThan(0.00001);
      expect(q.fire).toBe(0);
    });
  });
});
