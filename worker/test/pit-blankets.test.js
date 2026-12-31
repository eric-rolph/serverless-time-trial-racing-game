import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { BONE, PitFigures, unfold } from "../public/js/pit-figures.js";
import { crewContacts } from "../public/js/pit-contact.js";
import { warmTyre } from "../public/js/pit-garage.js";
import { THICK } from "../public/js/pit-room.js";

const file = new URL("../public/models/pit.bin", import.meta.url);
const kit = unfold(Uint8Array.from(gunzipSync(readFileSync(file))).buffer);
const contacts = crewContacts(kit);

// Use the blanket that is drawn, including the hole in its centre.
// Each edge bounds the solid in the radial and axial directions.
const { points, segments } = warmTyre().body[0].parameters;
const angle = 2 * Math.PI / segments;
const profiles = THICK.map(thickness => points.map((p, i) => {
  const q = points[(i + 1) % points.length], scale = thickness / .292;
  const dx = q.x - p.x, dy = (q.y - p.y) * scale;
  const length = Math.hypot(dx, dy);
  return { r: -dy / length, y: dx / length, offset: (p.x * dy - p.y * dx * scale) / length };
}));

// Keep the skin weights at the neck and the boundary of the suit.
// Ignore the arms here. They reach out to take the wheel.
function samples(kind) {
  const { parts, index, weight, skin } = kit;
  const { start, count } = parts[3 * kind + 1];
  const heads = [], suits = [];
  for (const v of new Set(index.subarray(start, start + count))) {
    const j = 4 * v;
    let main = j;
    for (let i = j + 1; i < j + 4; i++) if (weight[i] > weight[main]) main = i;
    const b = skin[main], side = b >= BONE.ARM + BONE.SIDE ? b - BONE.SIDE : b;
    if (b === BONE.HEAD || b === BONE.NECK) heads.push(j);
    else if (side < BONE.NECK || side >= BONE.LEG) suits.push(j);
  }
  return { heads, suits };
}
const bodies = [samples(0), samples(1)];

function intrusion(fig, crew, i, k, vertices) {
  const wheel = crew.corners[k].cover;
  const c = Math.cos(wheel.yaw), s = Math.sin(wheel.yaw);
  const cf = Math.cos(wheel.flat * Math.PI / 2), sf = Math.sin(wheel.flat * Math.PI / 2);
  const axle = k >> 1, planes = profiles[axle];
  const { weight, skin, position } = kit, d = fig.data;
  const base = crew.rows[i] * fig.boneTex.image.width * 4;
  let worst = 0;
  for (const j of vertices) {
    const x = position[j] / 4096, y = position[j + 1] / 4096, z = position[j + 2] / 4096;
    let u = -wheel.x, v = -wheel.y, w = -wheel.z;
    for (let l = j; l < j + 4; l++) if (weight[l]) {
      const e = base + skin[l] * 12, a = weight[l] / 255;
      u += a * (d[e] * x + d[e+1] * y + d[e+2] * z + d[e+3]);
      v += a * (d[e+4] * x + d[e+5] * y + d[e+6] * z + d[e+7]);
      w += a * (d[e+8] * x + d[e+9] * y + d[e+10] * z + d[e+11]);
    }
    if (u * u + v * v + w * w > .18) continue;
    // Undo the turn and tilt in PitStops._wrap, then project onto
    // the flat facet between adjacent spokes of the lathe.
    const across = u * c - w * s, along = w * c + u * s;
    const axis = -across * cf - v * sf;
    if (Math.abs(axis) > THICK[axle] / 2) continue;
    const up = v * cf - across * sf, a = Math.atan2(up, along) / angle;
    const radius = Math.hypot(up, along) * Math.cos((a - Math.floor(a) - .5) * angle) / Math.cos(.5 * angle);
    let depth = Infinity;
    for (const p of planes) {
      depth = Math.min(depth, radius * p.r + axis * p.y + p.offset);
      if (depth <= worst) break;
    }
    worst = Math.max(worst, depth);
  }
  return worst;
}

// Mirror the garage and the call. Include both a slow and a fast frame rate.
for (const [side, hurry, hz, recall = 13, again = Infinity, wait = 8] of [
  [-1, false, 60], [1, true, 60], [1, true, 64], [-1, true, 24], [1, false, 120],
  // Low rates catch the last step around the stack and a rear crossing.
  [-1, true, 21], [1, true, 21], [-1, true, 22], [-1, true, 30], [1, true, 30],
  // The initial wait can change the order through the two shared turns.
  [1, true, 20, 13, Infinity, .5], [-1, true, 22, 13, Infinity, .5],
  [-1, true, 25, 13, Infinity, 6.56],
  // Withdraw the call, then send the crew back out with a wheel in the aisle.
  [1, false, 22, 3.5, 6], [1, false, 60, 3.5, 6], [-1, false, 60, 3.5, 6],
  [-1, false, 30, 3.7, 6], [1, false, 60, 3.5, 6.2],
  [1, true, 30, 1.8, 2.2], [1, true, 60, 14, 22.15],
]) {
  const repeat = Number.isFinite(again);
  const suffix = repeat ? ` on recall at ${recall}s and restart at ${again}s` : wait < 8 ? ` after a ${wait}s wait` : "";
  it(`keeps lifted blankets clear of helmets and nearby crew in garage ${side}, hurry ${hurry} at ${hz} Hz${suffix}`, () => {
    const crew = new PitCrew(1, side, true), fig = new PitFigures({ THREE });
    const car = { x: 0, z: -220, y: .3, yaw: 0, v: 0, lift: 0, prog: 0,
      corner: [0, 0, 0, 0], wheels: Array.from({ length: 4 }, () => [0, 0, 0]) };
    fig.ready = true;
    fig._kit = { contacts };
    try {
      crew.room.open = true;
      crew.room.base = -.08360373469304362; // GP garage floor
      crew.settle();
      crew.mode = "wait";
      crew.fresh = true;
      expect(crew.dress(fig, { suit: [1, 1, 1], hat: [1, 1, 1], trim: [1, 1, 1] })).toBe(true);
      const carried = [0, 0, 0, 0];
      let depth = 0, where = "";
      const start = repeat ? 0 : -Math.round(wait * hz), end = repeat ? (again + 12) * hz : 33 * hz;
      for (let tick = start; tick <= end; tick++) {
        car.home = tick < (repeat ? hz / 2 : 0) || (tick >= recall * hz && tick < again * hz);
        car.hurry = hurry && !car.home;
        crew.update(1 / hz, car);
        // The visor passes the edge of the tyre in a fraction of the lift.
        // Sample every tick there, before switching to the long route.
        const lifting = hz === 64 && tick < 3 * hz;
        if (tick < 0 || (!lifting && tick % Math.floor(hz / 20))) continue;
        crew.draw(fig);
        for (let k = 0; k < 4; k++) {
          const owner = k * 3 + 2, route = crew.room.ways[owner];
          if (route.there && route.down === 1) continue;
          const wheel = crew.corners[k].cover;
          for (let i = 0; i < 12; i++) {
            const at = crew.people[i].at;
            if (Math.hypot(at[0] - wheel.x, at[2] - wheel.z) > 1.45) continue;
            const body = bodies[crew.kinds[i]];
            const face = intrusion(fig, crew, i, k, body.heads);
            if (lifting && i === owner && face > 0)
              expect(face, `visor against wheel ${k} at frame ${tick}`).toBeLessThan(.001);
            // The carrier braces the wheel against their own body.
            // Check the other workers' legs and torso as well as all helmets.
            const suit = i === owner ? 0 : intrusion(fig, crew, i, k, body.suits);
            if (Math.max(face, suit) > depth) {
              depth = Math.max(face, suit);
              where = `wheel ${k}, worker ${i}, ${face > suit ? "helmet" : "suit"}, frame ${tick}`;
            }
            if (route.held === 1 && i === owner) carried[k]++;
          }
        }
      }
      if (repeat) expect(crew.room.out).toBe(true);
      expect(Math.min(...carried)).toBeGreaterThan(20);
      expect(depth, where).toBeLessThan(.003);
    } finally {
      fig.dispose();
    }
  });
}
