import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { PitFigures, unfold } from "../public/js/pit-figures.js";
import { crewContacts } from "../public/js/pit-contact.js";
import { PitCrew } from "../public/js/pit-crew.js";

const load = () => unfold(Uint8Array.from(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const look = { suit: [1, 1, 1], hat: [1, 1, 1], trim: [1, 1, 1] };

it("preserves all original influences for the other mechanics and tools", () => {
  const kit = load(), before = kit.weight.slice(), ids = kit.skin.slice();
  const { weight, skin } = kit;
  const alias = [15, 16, 28, 29, 17, 17, 30, 30];
  const contacts = crewContacts(kit);
  const balance = new Int16Array(31);
  let changed = 0;
  for (let i = 0; i < skin.length; i += 4) {
    for (let k = i; k < i + 4; k++) {
      const key = skin[k] < 34 ? skin[k] : alias[skin[k] - 34];
      if (weight[k] && !(key < balance.length)) throw Error("bone outside the texture");
      if (skin[k] !== ids[k]) changed++;
      balance[ids[k]] += before[k];
      balance[key] -= weight[k];
    }
    if (balance.some(Boolean)) throw Error("an influence changed outside the contact pass");
  }
  expect(changed).toBeGreaterThan(1000);
  for (const legs of contacts.bodies) for (const leg of legs) {
    for (const points of [...leg.sole, leg.pad]) expect(points.length).toBeGreaterThan(3);
  }
});

it("braces an operator at the garage lip without changing the pose, hands or next user of the row", () => {
  const kit = load(), figures = new PitFigures({ THREE }), crew = new PitCrew(1, 1, true);
  const car = { home: true, near: false, x: 0, z: -400, y: 0.3, v: 0, yaw: 0,
    corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
  const { parts, index, position, skin, weight } = kit;
  const points = parts.slice(0, 6).map(({ start, count }) =>
    [...new Set(index.subarray(start, start + count))].filter(i => position[i * 4 + 1] / 4096 < 0.62));
  const world = new Float64Array(position.length);
  const contacts = crewContacts(kit), d = figures.data;
  const row = 3, offset = figures.boneTex.image.width * row * 4;
  const b = crew.people[0], dx = 0.463, dy = -0.241;
  const changes = [15, 17, 28, 30].map(j => j * 12 + 7);
  let lowest = 1, float = -1, adjusted = 0;
  try {
    figures.ready = true;
    figures._kit = { contacts };
    crew.room.open = true;
    for (let i = 0; i <= row; i++) figures.take(0, look);
    for (let n = 0; n < 18 * 30; n++) {
      car.home = n < 15 || n >= 14 * 30;
      crew.update(1 / 30, car);
      if (n % 3) continue;
      const original = b.f.slice(), y0 = dy + (crew.room.ways[0].there ? 0 : crew.room.floor(b.at[0]));
      const kind = (n / 3) % 2;
      figures.rows[row].body = kind;
      figures.body(row, b.f, dx, y0, 0);
      const plain = d.slice(offset, offset + 512);
      figures.body(row, b.f, dx, y0, 0, b, crew.room, dy);
      for (let j = 0; j < 31 * 12; j++) if (d[offset + j] !== plain[j]) {
        if (!changes.includes(j)) throw Error("a non-contact joint changed");
        adjusted++;
      }
      if (!b.f.every((v, j) => v === original[j])) throw Error("the draw altered the pose");
      const detail = Math.floor(n / 6) % 3;
      const sole = [Infinity, Infinity];
      for (const v of points[kind * 3 + detail]) {
        const i = v * 4, x = position[i] / 4096, y = position[i + 1] / 4096, z = position[i + 2] / 4096;
        let X = 0, Y = 0;
        for (let k = i; k < i + 4; k++) {
          const j = offset + skin[k] * 12, w = weight[k] / 255;
          X += w * (d[j] * x + d[j + 1] * y + d[j + 2] * z + d[j + 3]);
          Y += w * (d[j + 4] * x + d[j + 5] * y + d[j + 6] * z + d[j + 7]);
        }
        const ground = X - dx >= 2 ? Math.max(0.036, crew.room.floor(X - dx)) : 0;
        const h = Y - dy - ground, side = x < 0 ? 1 : 0;
        world[i] = X - dx - 2; world[i + 1] = Y - dy;
        lowest = Math.min(lowest, h);
        if (y < 0.175) sole[side] = Math.min(sole[side], h);
      }
      const { start, count } = parts[kind * 3 + detail];
      for (let j = start; j < start + count; j += 3) for (let k = 0; k < 3; k++) {
        const a = index[j + k] * 4, v = index[j + (k + 1) % 3] * 4;
        if (Math.max(position[a + 1], position[v + 1]) >= 0.62 * 4096) continue;
        if ((world[a] < 0) === (world[v] < 0)) continue;
        const t = world[a] / (world[a] - world[v]);
        const h = world[a + 1] + t * (world[v + 1] - world[a + 1]) - 0.036;
        lowest = Math.min(lowest, h);
        const side = position[a] < 0 ? 1 : 0;
        if (Math.max(position[a + 1], position[v + 1]) < 0.175 * 4096) sole[side] = Math.min(sole[side], h);
      }
      for (let side = 0; side < 2; side++) if (b.feet[side].t === 1) float = Math.max(float, sole[side]);
      figures.body(row, b.f, dx, y0, 0);
      if (!plain.every((v, j) => v === d[offset + j])) throw Error("a reused draw row kept the pressure offsets");
    }
    expect(lowest).toBeGreaterThan(-0.00001);
    expect(float).toBeLessThan(0.00001);
    expect(adjusted).toBeGreaterThan(300);
  } finally { figures.dispose(); }
});
