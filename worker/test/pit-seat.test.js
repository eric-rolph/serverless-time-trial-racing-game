import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { BONE, PitFigures, unfold } from "../public/js/pit-figures.js";
import { crewContacts } from "../public/js/pit-contact.js";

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
        // Project the midpoint of the two upper arms along the seat normal.
        // Compare both directions at the same ten millimetres of lift.
        if (w.s < 0.36 && !w.there) {
          const ahead = bone => (b.f[12 * bone + 9] - x * side) * Math.sin(w.yaw) + (b.f[12 * bone + 11] - z) * Math.cos(w.yaw);
          const shoulders = (ahead(BONE.ARM) + ahead(BONE.ARM + BONE.SIDE)) * 0.5;
          const hip = b.f[10] + crew.room.floor(b.at[0]);
          if (j === 24) { state.rest = shoulders; state.seated = hip; }
          if (!state.visited && j >= 30 && hip >= state.seated + 0.01) state.rise ??= shoulders;
          if (state.visited && car.home && hip <= state.seated + 0.01) state.sit ??= shoulders;
          state.last = shoulders;
        }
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
      expect(s.rise - s.rest).toBeGreaterThan(0.15);
      expect(s.sit - s.last).toBeGreaterThan(0.10);
      expect(s.descent).toBeGreaterThan(30);
      expect(s.lifts).toBe(0);
      expect(s.w.sit).toBe(1);
      expect(s.b.at[1] + crew.room.floor(s.b.at[0])).toBeLessThan(0.74);
    }
  });
}

// Clip each triangle of the drawn suit to the twelve sides of the
// cushion top in ambience.js. The lowest point need not be a vertex.
const planes = Array.from({ length: 12 }, (_, j) => {
  const a = (j + 0.5) * Math.PI / 6;
  return [Math.sin(a), Math.cos(a)];
});
const kit = unfold(Uint8Array.from(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const contacts = crewContacts(kit);
function seatGap(figures, crew, i, lod) {
  const { index, position, skin, weight } = kit;
  const { start, count } = kit.parts[3 * crew.kinds[i] + lod];
  const base = crew.rows[i] * figures.boneTex.image.width * 4, d = figures.data;
  const [sx, sz] = crew.room.ways[i].n[0];
  const points = new Map();
  function vertex(v) {
    if (points.has(v)) return points.get(v);
    const j = 4 * v, x = position[j] / 4096, y = position[j + 1] / 4096, z = position[j + 2] / 4096;
    const p = [-crew.side * sx, -0.4975, -sz];
    for (let k = j; k < j + 4; k++) if (weight[k]) for (let a = 0; a < 3; a++) {
      const m = base + 12 * skin[k] + a * 4;
      p[a] += weight[k] / 255 * (d[m] * x + d[m + 1] * y + d[m + 2] * z + d[m + 3]);
    }
    points.set(v, p);
    return p;
  }

  const { yaw } = crew.room.ways[i], f = crew.people[i].f;
  const ahead = Math.sin(yaw), along = Math.cos(yaw);
  const hip = (f[9] - crew.side * sx) * ahead + (f[11] - sz) * along;
  let lowest = Infinity, centre = Infinity, rear = Infinity;
  for (let j = start; j < start + count; j += 3) {
    const a = vertex(index[j]), b = vertex(index[j + 1]), c = vertex(index[j + 2]);
    if (Math.min(a[1], b[1], c[1]) > 0.08) continue;
    let poly = [a, b, c];
    for (const [x, z] of planes) {
      const side = p => x * p[0] + z * p[2] - 0.175 * Math.cos(Math.PI / 12);
      const out = [];
      let p = poly.at(-1), u = side(p);
      for (const q of poly) {
        const v = side(q);
        if ((u < 0) !== (v < 0)) out.push(p.map((n, k) => n + (q[k] - n) * u / (u - v)));
        if (v <= 0) out.push(q);
        p = q; u = v;
      }
      poly = out;
      if (!poly.length) break;
    }
    for (const p of poly) {
      lowest = Math.min(lowest, p[1]);
      // A thigh touching the front lip is insufficient. Look for support
      // in the central 105 mm and aft of the vertical through the hips.
      if (Math.hypot(p[0], p[2]) < 0.105) {
        centre = Math.min(centre, p[1]);
        if (p[0] * ahead + p[2] * along < hip - 0.025) rear = Math.min(rear, p[1]);
      }
    }
  }
  return { lowest, centre, rear };
}

for (const side of [1, -1]) for (const seed of [0, 1, 2, 3, 4]) for (const hz of seed === 1 ? [30, 60, 120] : [30]) {
  it(`supports every gun operator before and after a call, garage ${side}, seed ${seed}, ${hz} Hz`, () => {
    const figures = new PitFigures({ THREE }), crew = new PitCrew(seed, side, true);
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    try {
      figures.ready = true;
      figures._kit = { contacts };
      expect(crew.dress(figures, { suit: [1, 1, 1], hat: [1, 1, 1], trim: [1, 1, 1] })).toBe(true);
      crew.room.open = true;
      for (let j = 0; j <= 26 * hz; j++) {
        car.home = j < hz / 2 || j >= 14 * hz;
        car.hurry = !car.home;
        crew.update(1 / hz, car);
        // The first step at an immediate call can still bear weight on the seat.
        const rising = j >= hz / 2 && j <= hz / 2 + 2;
        if (j && !rising && j !== 26 * hz) continue;
        crew.draw(figures);
        for (const i of [0, 3, 6, 9]) for (const lod of [0, 1, 2]) {
          const { lowest, centre, rear } = seatGap(figures, crew, i, lod);
          expect(lowest).toBeGreaterThanOrEqual(0);
          if (rising) continue;
          expect(crew.room.ways[i].sit).toBe(1);
          // At the coarsest level 8 mm projects to less than 0.4 px.
          expect(lowest).toBeLessThan(lod === 2 ? 0.008 : 0.005);
          if (lod === 0) {
            expect(centre).toBeLessThan(0.006);
            expect(rear).toBeLessThan(0.01);
          }
        }
      }
    } finally { figures.dispose(); }
  });
}
