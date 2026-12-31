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

// Locate a curled fingertip relative to the thigh segment. A pair of
// separated joint centres can still put the end of the glove in the leg.
function fingerClearance(f) {
  const point = j => [0, 1, 2].map(c => f[12 * j + 9 + c]);
  const hip = point(14), direction = point(16).map((x, c) => x - hip[c]);
  const tip = point(11).map((x, c) => x - 0.025 * f[11 * 12 + 3 + c] - hip[c]);
  const along = tip.reduce((sum, x, c) => sum + x * direction[c], 0) / direction.reduce((sum, x) => sum + x * x, 0);
  return Math.hypot(...tip.map((x, c) => x - Math.max(0, Math.min(1, along)) * direction[c]));
}

for (const [side, hz, seed, actor, from, end, skin] of [
  [1, 30, 1, 0, 0, 7, 0.15], [1, 60, 1, 0, 0, 7, 0.15], [1, 120, 1, 0, 0, 7, 0.15],
  [-1, 30, 1, 0, 0, 7, 0.15], [-1, 60, 1, 0, 0, 7, 0.15], [-1, 120, 1, 0, 0, 7, 0.15],
  [1, 60, 1, 6, 4.4, 7, 0.14], [1, 60, 0.25, 6, 7.3, 9.5, 0.105],
]) {
  it(`routes the free hand around the planted leg for actor ${actor}, garage ${side}, ${hz} Hz, seed ${seed}`, () => {
    const crew = new PitCrew(seed, side, true), b = crew.people[actor];
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    crew.room.open = true;
    let poses = 0, clearance = Infinity, elbow = 0, wrist = 0, previous;
    for (let j = 0; j < end * hz; j++) {
      car.home = j < hz / 2; car.hurry = seed === 1 && !car.home;
      crew.update(1 / hz, car);
      if (b.hands[1].key !== "gun") continue;
      if (previous) {
        wrist = Math.max(wrist, hz * distance(b.f, previous, 9 * 12 + 9));
        elbow = Math.max(elbow, hz * distance(b.f, previous, 8 * 12 + 9));
      }
      previous = b.f.slice();
      if (j / hz <= from) continue;
      clearance = Math.min(clearance, fingerClearance(b.f));
      poses++;
    }
    expect(poses).toBeGreaterThan(hz);
    expect(clearance).toBeGreaterThan(skin);
    expect(wrist).toBeLessThan(4.5);
    expect(elbow).toBeLessThan(4);
  });
}

// The rear operator leaves without a warning. At 60 Hz the thigh could
// move through both gloves on frames 32–39, before the hands swung free.
for (const side of [1, -1]) for (const hz of [30, 60, 120]) {
  it(`lifts both palms off the seated thighs in garage ${side} at ${hz} Hz`, () => {
    const crew = new PitCrew(1, side, true), b = crew.people[side === 1 ? 9 : 6];
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    crew.room.open = true;
    let wrist = 0, elbow = 0, low = Infinity, high = 0, first = 0, fingers = Infinity;
    const before = b.f.slice();
    for (let j = 0; j <= Math.floor(hz * 0.8); j++) {
      car.home = j < hz / 2; car.hurry = !car.home;
      crew.update(1 / hz, car);
      const f = b.f;
      for (const h of [0, 1]) {
        const p = 12 * (9 + 13 * h), q = p + 60, g = h ? -1 : 1;
        if (j) {
          wrist = Math.max(wrist, hz * distance(f, before, p + 9));
          elbow = Math.max(elbow, hz * distance(f, before, p - 3));
          if (j === 1) first = Math.max(first, hz * distance(f, before, p + 9));
        }
        if (j / hz > 0.65) continue;
        let above = 0, tip = 0;
        for (let c = 0; c < 3; c++) {
          const palm = f[p + 9 + c] - g * 0.03 * f[p + c] - 0.078 * f[p + 3 + c];
          above += (palm - f[q + 9 + c]) * f[q + 6 + c];
          const end = f[p + 33 + c] - 0.025 * f[p + 27 + c];
          tip += (end - f[q + 9 + c]) * f[q + 6 + c];
        }
        low = Math.min(low, above);
        fingers = Math.min(fingers, tip);
        if (car.home) high = Math.max(high, above);
      }
      before.set(f);
    }
    expect(first).toBeLessThan(0.01);
    expect(high).toBeLessThan(0.13);
    expect(low).toBeGreaterThan(0.11);
    expect(fingers).toBeGreaterThan(0.11);
    expect(wrist).toBeLessThan(3.5);
    expect(elbow).toBeLessThan(3.1);
  });
}

it("clears the pad with the empty glove through the returning doorway turn", () => {
  const crew = new PitCrew(1, -1, true), b = crew.people[6];
  const car = { near: false, x: 0, z: -400, y: .3, yaw: 0, v: 0, lift: 0,
    corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
  crew.room.open = true;
  let gap = Infinity, speed = 0;
  const prev = b.f.slice();
  for (let j = 0; j <= 1269; j++) {
    car.home = j < 30 || j >= 14 * 60;
    crew.update(1 / 60, car);
    // At tick 1248 the inside shoe used to cross the opposite pad.
    // Widening the step alone still caught the glove on that thigh.
    if (j >= 1227) {
      gap = Math.min(gap, fingerClearance(b.f));
      speed = Math.max(speed, 60 * distance(b.f, prev, 9 * 12 + 9));
    }
    prev.set(b.f);
  }
  expect(gap).toBeGreaterThan(.18);
  expect(speed).toBeLessThan(4);
});
