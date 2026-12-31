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

  for (const [side, operator, leg, startFrame] of [[1, 6, 0, 506], [-1, 3, 1, 524]]) {
    it(`keeps the walking step smooth as operator ${operator} takes the gun`, () => {
      const crew = new PitCrew(1, side, true), car = start(), b = crew.people[operator], foot = b.feet[leg];
      crew.room.open = true;
      let sample = 0, peak = 0, landing = Infinity, lastSwing = 0;
      for (let n = 0; n <= startFrame + 5; n++) {
        car.home = n < 60;
        car.hurry = !car.home;
        const x = foot.x, z = foot.z, t = foot.t;
        crew.update(1 / 120, car);
        const speed = Math.hypot(foot.x - x, foot.z - z) * 120;
        // A wider turn can bring the stance change forward. Find the
        // actual contact in the six frames on either side of the grasp.
        if (n >= startFrame - 6 && t < 1 && (foot.t === 1 || foot.t < t)) landing = speed;
        if (n >= startFrame && b.hands[1].key === "gun") {
          if (!sample) lastSwing = t;
          sample++;
          peak = Math.max(peak, speed);
        }
      }
      expect(sample).toBe(6);
      if (side < 0) expect(lastSwing).toBeGreaterThan(0.9);
      expect(peak).toBeLessThan(1.5);
      expect(landing).toBeLessThan(0.05);
    });
  }

  for (const [side, hz, hurry] of [[1, 60, true], [1, 24, false], [-1, 50, true], [-1, 25, false]]) {
    it(`keeps the knees and ankles apart through the turns at ${hz} Hz`, () => {
      const crew = new PitCrew(1, side, true), car = start(), dt = 1 / hz;
      crew.room.open = true;
      let knees = Infinity, ankles = Infinity;
      for (let i = 0; i < 25 * hz; i++) {
        car.home = i < hz * 0.5 || i >= 14 * hz;
        car.hurry = hurry && !car.home;
        crew.update(dt, car);
        for (let k = 0; k < 12; k += 3) {
          const f = crew.people[k].f;
          const separation = j => {
            const u = (BONE.LEG + j) * 12 + 9, v = u + 12 * BONE.SIDE;
            return Math.hypot(f[u] - f[v], f[u + 1] - f[v + 1], f[u + 2] - f[v + 2]);
          };
          knees = Math.min(knees, separation(3));
          ankles = Math.min(ankles, separation(4));
        }
      }
      expect(knees).toBeGreaterThan(0.12);
      expect(ankles).toBeGreaterThan(0.11);
    });
  }

  for (const [side, recall, again] of [[1, 6.2, 6.44], [-1, 6.62, 6.8]]) {
    it(`turns the moving knee with the hips on a recall at ${recall}s`, () => {
      const crew = new PitCrew(1, side, true), car = start(), prev = [];
      crew.room.open = true;
      let peak = 0, twist = 0, spacing = 1;
      for (let i = 0; i < 9 * 60; i++) {
        const t = i / 60;
        car.home = t < 0.5 || (t >= recall && t < again);
        crew.update(1 / 60, car);
        if (t < 6) continue;
        for (let k = 0; k < 4; k++) {
          const b = crew.people[k * 3];
          const boot = j => point(b.f, BONE.LEG + j * BONE.SIDE + 4, 0, 0);
          spacing = Math.min(spacing, distance(boot(0), boot(1)));
          for (const [leg, foot] of b.feet.entries()) {
            const id = k * 2 + leg, p = point(b.f, BONE.LEG + leg * BONE.SIDE + 3, 0, 0);
            if (prev[id]) peak = Math.max(peak, distance(prev[id], p) * 60);
            prev[id] = p;
            const a = foot.yaw - b.yaw;
            if (foot.t === 1) twist = Math.max(twist, Math.abs(Math.atan2(Math.sin(a), Math.cos(a))));
          }
        }
      }
      expect(peak).toBeLessThan(10.5);
      expect(twist).toBeLessThan(1.4);
      expect(spacing).toBeGreaterThan(0.1);
    });
  }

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
