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
            // The ankle floor rises along the garage. Compare the pelvis
            // to the actual seated support in this actor's local frame.
            expect(crew.room.ways[3 * k].sit).toBe(1);
            expect(b.seatHeight).toBeGreaterThan(0.60);
            expect(Math.abs(b.f[10] - b.seatHeight)).toBeLessThan(0.004);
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

  for (const [side, operator] of [[1, 6], [-1, 3]]) {
    it(`keeps the walking step smooth as operator ${operator} takes the gun`, () => {
      const crew = new PitCrew(1, side, true), car = start(), b = crew.people[operator];
      crew.room.open = true;
      let sample = 0, peak = 0, landing = Infinity, lastSwing = 0, started = false;
      for (let n = 0; n < 6 * 120 && sample < 6; n++) {
        car.home = n < 60;
        car.hurry = !car.home;
        const was = b.feet.map(f => [f.x, f.z, f.t]);
        crew.update(1 / 120, car);
        if (b.hands[1].key !== "gun") continue;
        // The forward step from the stool swaps the leading leg. Track
        // the actual swing and both boots for the six ticks after pickup.
        if (!started) {
          started = true;
          lastSwing = b.feet.find(f => f.t < 1)?.t ?? 0;
          continue;
        }
        sample++;
        for (const [k, foot] of b.feet.entries()) {
          const [x, z, t] = was[k];
          const speed = Math.hypot(foot.x - x, foot.z - z) * 120;
          if (t < 1 && (foot.t === 1 || foot.t < t)) landing = speed;
          peak = Math.max(peak, speed);
        }
      }
      expect(sample).toBe(6);
      if (side < 0) expect(lastSwing).toBeGreaterThan(0.9);
      expect(peak).toBeLessThan(1.5);
      expect(landing).toBeLessThan(0.05);
    });
  }

  for (const [side, hz, hurry] of [[1, 60, true], [1, 24, false], [-1, 50, true], [-1, 25, false], [1, 50, false], [-1, 30, true], [-1, 48, true]]) {
    it(`keeps the knees and ankles apart through the turns at ${hz} Hz in garage ${side}`, () => {
      const crew = new PitCrew(1, side, true), car = start(), dt = 1 / hz;
      crew.room.open = true;
      let knees = Infinity, ankles = Infinity, walking = Infinity, reach = Infinity;
      for (let i = 0; i < 25 * hz; i++) {
        car.home = i < hz * 0.5 || i >= 14 * hz;
        car.hurry = hurry && !car.home;
        crew.update(dt, car);
        for (let k = 0; k < 12; k += 3) {
          const f = crew.people[k].f, way = crew.room.ways[k];
          if (Math.abs(way.v) > 1 && way.s > 1 && way.s < way.len - 1) walking = Math.min(walking, f[10]);
          const separation = j => {
            const u = (BONE.LEG + j) * 12 + 9, v = u + 12 * BONE.SIDE;
            return Math.hypot(f[u] - f[v], f[u + 1] - f[v + 1], f[u + 2] - f[v + 2]);
          };
          knees = Math.min(knees, separation(3));
          ankles = Math.min(ankles, separation(4));
          // A wide last plant must not fold the trailing knee against the hip.
          for (const j of [BONE.LEG, BONE.LEG + BONE.SIDE]) {
            reach = Math.min(reach, distance(point(f, j + 1, 0, 0), point(f, j + 4, 0, 0)));
          }
        }
      }
      expect(Number.isFinite(walking)).toBe(true);
      expect(walking).toBeGreaterThan(0.55);
      expect(knees).toBeGreaterThan(0.12);
      expect(ankles).toBeGreaterThan(0.11);
      expect(reach).toBeGreaterThan(0.23);
    });
  }

  for (const [side, recall, again, hz] of [[1, 6.2, 6.44, 60], [-1, 6.62, 6.8, 60], [1, 6.62, 6.8, 30], [1, 6.5, 6.65, 120]]) {
    it(`turns the moving knee with the hips on a recall at ${recall}s and ${hz} Hz`, () => {
      const crew = new PitCrew(1, side, true), car = start(), prev = [];
      crew.room.open = true;
      let peak = 0, twist = 0, spacing = 1;
      for (let i = 0; i < 9 * hz; i++) {
        const t = i / hz;
        car.home = t < 0.5 || (t >= recall && t < again);
        crew.update(1 / hz, car);
        if (t < 6) continue;
        for (let k = 0; k < 4; k++) {
          const b = crew.people[k * 3];
          const boot = j => point(b.f, BONE.LEG + j * BONE.SIDE + 4, 0, 0);
          spacing = Math.min(spacing, distance(boot(0), boot(1)));
          for (const [leg, foot] of b.feet.entries()) {
            const id = k * 2 + leg, p = point(b.f, BONE.LEG + leg * BONE.SIDE + 3, 0, 0);
            if (prev[id]) peak = Math.max(peak, distance(prev[id], p) * hz);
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

  it("keeps the supporting heel clear of the opposite pad as the call becomes a kneel", () => {
    const crew = new PitCrew(1, 1, true), car = start(), b = crew.people[0];
    crew.room.open = true;
    let gap = Infinity, held = 0;
    for (let j = 0; j <= 243; j++) {
      car.home = j < 30; car.hurry = !car.home;
      crew.update(1 / 60, car);
      if (j < 234) continue;
      const knee = point(b.f, BONE.LEG + 3, 0, 0);
      const opposite = point(b.f, BONE.LEG + BONE.SIDE + 4, 0, 0);
      gap = Math.min(gap, distance(knee, opposite));
      if (b.feet[1].t === 1 && b.hands[1].key === "gun") {
        held++;
        expect(b.feet[1].heel).toBeLessThan(0.1);
      }
    }
    // At frames 238–239 the shoe and then the shins crossed even
    // though the two knee centres remained well apart.
    expect(held).toBeGreaterThan(1);
    expect(gap).toBeGreaterThan(0.255);
  });

  for (const [side, hz] of [[1, 30], [1, 60], [1, 120], [-1, 30], [-1, 120]]) {
    it(`loads the last forward plant through the urgent kneel in garage ${side} at ${hz} Hz`, () => {
      const crew = new PitCrew(1, side, true), car = start(), b = crew.people[0];
      crew.room.open = true;
      let support, count = 0, low = Infinity, turn = 0;
      for (let j = 0; j <= 5.4 * hz; j++) {
        car.home = j < hz / 2; car.hurry = !car.home;
        crew.update(1 / hz, car);
        // On the 60 Hz approach the boot lands at frame 238, then used
        // to take another 349 mm step as the right knee touched down.
        const lead = b.feet[0];
        if (!support) {
          if (b.hands[1].key !== "gun" || lead.t < 1 || !lead.walking) continue;
          support = [lead.x, lead.y, lead.z];
        }
        count++;
        expect(lead.t).toBe(1);
        expect(distance([lead.x, lead.y, lead.z], support)).toBeLessThan(0.0001);
        const knee = point(b.f, BONE.LEG + BONE.SIDE + 3, 0, 0);
        low = Math.min(low, knee[1] - b.floor);
        const a = lead.yaw - b.yaw;
        turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(a), Math.cos(a))));
      }
      expect(count).toBeGreaterThan(hz / 2);
      expect(low).toBeLessThan(0.09);
      expect(turn).toBeLessThan(1.4);
      expect(crew.corners[0].taken).toBe(1);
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
