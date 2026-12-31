import { expect, it } from "vitest";
import { PitCrew } from "../public/js/pit-crew.js";

const distance = (f, b, i) => Math.hypot(f[i] - b[i], f[i + 1] - b[i + 1], f[i + 2] - b[i + 2]);

// Measure the articulated glove, not its target. The solver can still be
// turning the torso as the running swing blends into the first reach.
for (const side of [1, -1]) for (const hz of [30, 60, 120]) {
  it(`keeps each glove outside the ribs while braking on the near front corner, garage ${side} at ${hz} Hz`, () => {
    const crew = new PitCrew(1, side, true), actor = side === 1 ? 0 : 3, b = crew.people[actor];
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    crew.room.open = true;
    let low = Infinity, elbow = 0, wrist = 0, poses = 0, reached = false;
    const previous = b.f.slice();
    for (let j = 0; j < 6 * hz; j++) {
      car.home = j < 0.5 * hz; car.hurry = !car.home;
      crew.update(1 / hz, car);
      const f = b.f, picking = b.hands[1].key === "gun";
      if (j >= 1.5 * hz && !reached) {
        for (const h of [0, 1]) {
          const i = 12 * (9 + 13 * h), g = h ? -1 : 1;
          wrist = Math.max(wrist, hz * distance(f, previous, i + 9));
          elbow = Math.max(elbow, hz * distance(f, previous, i - 3));
          if (picking) continue;
          let signed = 0;
          for (let c = 0; c < 3; c++) {
            const palm = f[i + 9 + c] - g * 0.03 * f[i + c] - 0.078 * f[i + 3 + c];
            signed += g * (palm - f[33 + c]) * f[24 + c];
          }
          low = Math.min(low, signed); poses++;
        }
      }
      previous.set(f);
      if (picking && b.hands[1].t === 1 && b.hands[1].miss < 0.004) reached = true;
    }
    // The former right hand reached 45 mm from the midline at 3.60 s.
    expect(poses).toBeGreaterThan(2 * hz);
    expect(low).toBeGreaterThan(0.255);
    expect(wrist).toBeLessThan(9);
    expect(elbow).toBeLessThan(9.5);
    expect(reached).toBe(true);
  });
}

// The trigger and the hand on the knee pass the lower ribs at different
// times. Check each until it passes out in front of the chest.
for (const [side, hz, hurry] of [[1, 30, true], [-1, 60, false], [-1, 120, true]]) {
  it(`clears the torso on pickup in garage ${side} at ${hz} Hz`, () => {
    const crew = new PitCrew(1, side, true);
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    crew.room.open = true;
    const seen = [0, 0], clearance = [Infinity, Infinity], held = new Set();
    for (let j = 0; j < 9 * hz; j++) {
      car.home = j < 0.5 * hz; car.hurry = hurry && !car.home;
      crew.update(1 / hz, car);
      for (const i of [0, 3, 6, 9]) {
        const b = crew.people[i], f = b.f, trigger = b.hands[1];
        if (trigger.key !== "gun") continue;
        if (trigger.t === 1) {
          if (trigger.miss < 0.004) held.add(i);
          continue;
        }
        for (const h of [0, 1]) {
          const p = 12 * (9 + 13 * h), g = h ? -1 : 1;
          let across = 0, high = 0, front = 0;
          for (let c = 0; c < 3; c++) {
            const d = f[p + 9 + c] - g * 0.03 * f[p + c] - 0.078 * f[p + 3 + c] - f[33 + c];
            across += g * d * f[24 + c]; high += d * f[27 + c]; front += d * f[30 + c];
          }
          if (front < -0.13 || front > 0.165 || high < -0.26 || high > 0.31) continue;
          seen[h]++;
          clearance[h] = Math.min(clearance[h], across);
        }
      }
    }
    expect(held.size).toBe(4);
    for (const h of [0, 1]) {
      expect(seen[h]).toBeGreaterThan(1);
      expect(clearance[h]).toBeGreaterThan(0.255);
    }
  });
}
