import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { PitFigures, unfold } from "../public/js/pit-figures.js";
import { crewContacts } from "../public/js/pit-contact.js";

const kit = unfold(Uint8Array.from(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const contacts = crewContacts(kit);

// An ankle and the opposite knee can be well separated while the cuff
// still pokes through the pad. Inspect the actual triangles after drawing.
function legsCross(figures, crew, i) {
  const { index, position, skin, weight } = kit, { start, count } = kit.parts[3 * crew.kinds[i]];
  const base = crew.rows[i] * figures.boneTex.image.width * 4, d = figures.data;
  const points = new Map(), legs = [[], []], bounds = [new THREE.Box3(), new THREE.Box3()];
  function vertex(v) {
    if (points.has(v)) return points.get(v);
    const j = 4 * v, x = position[j] / 4096, y = position[j + 1] / 4096, z = position[j + 2] / 4096;
    const p = new THREE.Vector3();
    for (let k = j; k < j + 4; k++) if (weight[k]) {
      const m = base + 12 * skin[k], w = weight[k] / 255;
      p.x += w * (d[m] * x + d[m + 1] * y + d[m + 2] * z + d[m + 3]);
      p.y += w * (d[m + 4] * x + d[m + 5] * y + d[m + 6] * z + d[m + 7]);
      p.z += w * (d[m + 8] * x + d[m + 9] * y + d[m + 10] * z + d[m + 11]);
    }
    points.set(v, p);
    return p;
  }

  for (let n = start; n < start + count; n += 3) {
    const ids = [index[n], index[n + 1], index[n + 2]];
    const left = position[4 * ids[0]] < 0, s = left ? 0 : 1;
    if (ids.some(j => position[4 * j + 1] > 0.55 * 4096 || (position[4 * j] < 0) !== left)) continue;
    const tri = ids.map(vertex), box = new THREE.Box3().setFromPoints(tri);
    legs[s].push({ tri, box });
    bounds[s].union(box);
  }
  const ray = new THREE.Ray(), hit = new THREE.Vector3();
  function cuts(t, [a, b, c]) {
    for (let k = 0; k < 3; k++) {
      const p = t[k], q = t[(k + 1) % 3];
      ray.origin.copy(p);
      ray.direction.subVectors(q, p).normalize();
      if (ray.intersectTriangle(a, b, c, false, hit) && hit.distanceToSquared(p) < p.distanceToSquared(q)) return true;
    }
    return false;
  }
  if (bounds[0].intersectsBox(bounds[1])) for (const l of legs[0]) if (l.box.intersectsBox(bounds[1])) {
    for (const r of legs[1]) if (l.box.intersectsBox(r.box) && (cuts(l.tri, r.tri) || cuts(r.tri, l.tri))) return true;
  }
  return false;
}

for (const [side, hz, hurry, cases] of [
  [1, 120, true, [[9, 124], [0, 434], [6, 458]]],
  [-1, 30, true, [[6, 32], [6, 108]]],
  [1, 60, true, [[0, 238], [9, 1343]]],
  [1, 120, false, [[9, 2592]]],
  // Both foot orders on the last turn and the stride back through the door.
  [-1, 24, true, [[6, 91]]],
  [-1, 48, true, [[6, 172]]],
  [-1, 60, true, [[6, 215]]],
  [-1, 60, false, [[6, 1248]]],
  [1, 90, false, [[9, 531]]],
  [-1, 90, false, [[6, 1873]]],
  [-1, 120, false, [[6, 2501]]],
]) {
  it(`clears the other pad, shin and shoe in garage ${side}, ${hz} Hz, hurry ${hurry}`, () => {
    const figures = new PitFigures({ THREE }), crew = new PitCrew(1, side, true);
    const car = { near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    try {
      figures.ready = true;
      figures._kit = { contacts };
      expect(crew.dress(figures, { suit: [1, 1, 1], hat: [1, 1, 1], trim: [1, 1, 1] })).toBe(true);
      crew.room.open = true;
      for (let n = 0; n <= cases.at(-1)[1] + 4; n++) {
        car.home = n < hz / 2 || n >= 14 * hz;
        car.hurry = hurry && !car.home;
        crew.update(1 / hz, car);
        for (const [i, at] of cases) if (Math.abs(at - n) <= 4) {
          crew.draw(figures);
          expect(legsCross(figures, crew, i), `operator ${i}, frame ${n}`).toBe(false);
        }
      }
    } finally {
      crew.undress(figures);
      figures.dispose();
    }
  });
}
