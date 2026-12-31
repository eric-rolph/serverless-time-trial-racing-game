import { expect, it } from "vitest";
import { PitCrew } from "../public/js/pit-crew.js";

for (const side of [1, -1]) for (const hurry of [false, true]) {
  it(`stands in front of the stool and plants both boots before sitting, garage ${side}, hurry ${hurry}`, () => {
    const crew = new PitCrew(1, side, true);
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    crew.room.open = true;
    const stations = [0, 3, 6, 9].map(i => ({
      b: crew.people[i], w: crew.room.ways[i], visited: false, descent: 0, lifts: 0, shoe: Infinity, low: Infinity,
    }));
    for (let j = 0; j < 26 * 60; j++) {
      car.home = j < 30 || j >= 14 * 60; car.hurry = hurry && !car.home;
      crew.update(1 / 60, car);
      for (const state of stations) {
        const { b, w } = state, [x, z] = w.n[0];
        if (w.there) state.visited = true;
        // The cushion is 175 mm in radius. The foot has to clear it
        // throughout the rise and turn, even at the back of the heel.
        for (const f of b.feet) state.shoe = Math.min(state.shoe, Math.hypot(f.x - side * x, f.z - z));
        if (w.s || w.sit <= 0.24) continue;
        state.low = Math.min(state.low, b.at[1] + crew.room.floor(b.at[0]));
        if (!state.visited || !car.home) continue;
        if (w.sit < 1) state.descent++;
        if (b.feet.some(f => f.t < 1)) state.lifts++;
      }
    }
    for (const s of stations) {
      expect(s.visited).toBe(true);
      expect(s.shoe).toBeGreaterThan(0.35);
      expect(s.low).toBeGreaterThan(0.68);
      expect(s.descent).toBeGreaterThan(30);
      expect(s.lifts).toBe(0);
      expect(s.w.sit).toBe(1);
      expect(s.b.at[1] + crew.room.floor(s.b.at[0])).toBeLessThan(0.74);
    }
  });
}
