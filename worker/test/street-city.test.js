import { existsSync, readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { buildWorldLayout, COLLIDER_KIND, MAX_WORLD_COLLIDERS, parseTrackBytes } from "../public/js/world-colliders.js";
import { buildCity, SHOP_SIGNS } from "../public/js/street-city.js";
import { heightsOf } from "../public/js/city-layout.js";

// The town round a street circuit: it stands on the ground, keeps off the road and out of everything else.
// Circuits in the repo are turned into street circuits here. EXTRA_TRACKS names a folder of others, one folder
// per circuit; those with the street character are tested as they are.

const DIR = new URL("../../assets/tracks/", import.meta.url);
const BIOMES = ["alpine", "eifel", "moab"];
const read = (file) => new Uint8Array(readFileSync(file));
const load = (bytes, ext) => {
  const track = parseTrackBytes(bytes);
  if (ext) track.ext = { v: 1, ...track.ext, ...ext };
  return track;
};

const circuits = [];
for (const name of readdirSync(DIR).sort()) {
  const file = new URL(`${name}/track.bin`, DIR);
  if (!existsSync(file) || !parseTrackBytes(read(file)).props?.length) continue; // the oldest format has no barriers
  const biome = BIOMES[circuits.length % 3];
  circuits.push([`${name} as a ${biome} town`, () => load(read(file), { character: "street", biome })]);
}
const extra = process.env.EXTRA_TRACKS;
if (extra) {
  for (const name of readdirSync(extra).sort()) {
    const file = `${extra}/${name}/track.bin`;
    if (existsSync(file) && parseTrackBytes(read(file)).ext?.character === "street") circuits.push([name, () => load(read(file))]);
  }
}

const MAX_VIEW = 250_000; // triangles of the town in one view
const MAX_CALLS = 26;
const FRONT = [15.8, 43, 55, 84, 96]; // m from the road to the house fronts of each band
const REACH = 60; // a car can get this far from the road
const worlds = new Map();
const world = (name, make) => {
  if (!worlds.has(name)) { const track = make(); worlds.set(name, { track, layout: buildWorldLayout(track) }); }
  return worlds.get(name);
};

// ---------------------------------------------------------------- rectangles seen from above
const boxOf = (c) => ({
  x: c.pos[0], z: c.pos[2], ax: Math.cos(c.yaw), az: -Math.sin(c.yaw), hx: c.half[0], hz: c.half[2],
  rad: Math.hypot(c.half[0], c.half[2]), y0: c.pos[1] - c.half[1], y1: c.pos[1] + c.half[1],
});
const houseBox = (b) => ({ x: b.x, z: b.z, ax: b.rx, az: b.rz, hx: b.hx, hz: b.hz, rad: Math.hypot(b.hx, b.hz) });
const gapBetween = (a, b) => {
  const dx = b.x - a.x, dz = b.z - a.z;
  let gap = -Infinity;
  for (const [ux, uz] of [[a.ax, a.az], [-a.az, a.ax], [b.ax, b.az], [-b.az, b.ax]]) {
    const reach = (q) => Math.abs(q.ax * ux + q.az * uz) * q.hx + Math.abs(q.ax * uz - q.az * ux) * q.hz;
    gap = Math.max(gap, Math.abs(dx * ux + dz * uz) - reach(a) - reach(b));
  }
  return gap;
};
const pointGap = (q, x, z) => {
  const dx = x - q.x, dz = z - q.z;
  return Math.hypot(Math.max(0, Math.abs(dx * q.ax + dz * q.az) - q.hx), Math.max(0, Math.abs(dz * q.ax - dx * q.az) - q.hz));
};
/** Metres between a rectangle and the edge of the road. */
const roadGap = (track, q) => {
  let best = Infinity;
  for (let s = 0; s < track.center.length; s++) {
    const p = track.center[s], hw = track.width[s] * 0.5;
    if (Math.hypot(p[0] - q.x, p[2] - q.z) - q.rad - hw < best) best = Math.min(best, pointGap(q, p[0], p[2]) - hw);
  }
  return best;
};
/** Metres from a point to one straight piece of a street. */
const wayGap = ([ax, az], [bx, bz], x, z) => {
  const ux = bx - ax, uz = bz - az, l = Math.hypot(ux, uz) || 1, u = ((x - ax) * ux + (z - az) * uz) / l;
  return Math.hypot(x - ax - ux * Math.max(0, Math.min(1, u / l)), z - az - uz * Math.max(0, Math.min(1, u / l)));
};
const cornersOf = (q) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [q.x + q.ax * q.hx * u - q.az * q.hz * v, q.z + q.az * q.hx * u + q.ax * q.hz * v]);

describe("The town of a circuit whose file has changed", () => {
  it("still has a church, a town hall or a car park, wherever its hash puts the old centre", () => {
    const bytes = read(new URL("rot-916939/track.bin", DIR)), none = [];
    for (let k = 0; k < 24; k++) {
      const other = bytes.slice(), track = load(bytes, { character: "street", biome: BIOMES[k % 3] });
      other[other.length - 1 - (k % 5)] ^= k + 1; // the town is laid by the hash of the file
      track.bytes = other;
      if (!buildWorldLayout(track).city.buildings.some((b) => ["church", "hall", "garage"].includes(b.kind))) none.push(k);
    }
    expect(none).toEqual([]);
  }, 120_000);
});

describe.each(circuits)("The town on %s", (name, make) => {
  it("is a town: rows of houses, shops, landmarks, streets", () => {
    const { city } = world(name, make).layout;
    expect(city.buildings.length).toBeGreaterThan(250);
    const kinds = new Set(city.buildings.map((b) => b.kind));
    for (const kind of ["house", "villa", "office", "flats", "hotel"]) expect(kinds, name).toContain(kind);
    expect(city.buildings.some((b) => b.kind === "church" || b.kind === "hall" || b.kind === "garage")).toBe(true);
    expect(city.buildings.filter((b) => b.band === 0 && b.shop).length).toBeGreaterThan(20);
    expect(city.streets.filter((s) => s.kind === "side").length).toBeGreaterThan(4);
    expect(city.streets.filter((s) => s.kind === "back").length).toBeGreaterThan(3);
    expect(city.zebras.length).toBe(city.streets.filter((s) => s.kind === "side").length);
    expect(city.lamps.length).toBeGreaterThan(20);
    // it gets lower towards its edge
    const mean = (list) => list.reduce((s, b) => s + b.floors, 0) / Math.max(1, list.length);
    const houses = city.buildings.filter((b) => b.kind === "house" || b.kind === "villa");
    expect(mean(houses.filter((b) => b.edge < 0.35))).toBeGreaterThan(mean(houses.filter((b) => b.edge > 0.65)) + 0.3);
  }, 120_000);

  it("leaves the road, the space before the barrier and the pit lane free", () => {
    const { track, layout } = world(name, make), problems = [];
    for (const b of layout.city.buildings) {
      const gap = roadGap(track, houseBox(b));
      if (gap < 14.2) problems.push(`${b.kind} ${b.id} stands ${gap.toFixed(1)} m from the road`);
    }
    const things = [...layout.city.colliders, ...layout.items.filter((i) => i.owner?.startsWith("city"))];
    for (const c of things) {
      const gap = roadGap(track, boxOf(c));
      if (gap < 9) problems.push(`${c.tag} stands ${gap.toFixed(1)} m from the road`);
    }
    for (const wp of layout.pitLane?.waypoints ?? []) {
      for (const b of layout.city.buildings) if (pointGap(houseBox(b), wp[0], wp[2]) < 3) problems.push(`${b.kind} ${b.id} blocks the pit lane`);
      for (const c of things) if (pointGap(boxOf(c), wp[0], wp[2]) < 1.5) problems.push(`${c.tag} blocks the pit lane`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("overlaps nothing solid, and no two houses stand in each other", () => {
    const { layout } = world(name, make), problems = [];
    const all = layout.worldColliders, boxes = all.map(boxOf);
    const mine = all.map((c, i) => i).filter((i) => all[i].owner?.startsWith?.("city"));
    for (const i of mine) {
      for (let k = 0; k < all.length; k++) {
        const a = boxes[i], b = boxes[k];
        if (k === i || (k < i && all[k].owner?.startsWith?.("city")) || Math.hypot(a.x - b.x, a.z - b.z) > a.rad + b.rad || a.y0 > b.y1 || b.y0 > a.y1) continue;
        if (gapBetween(a, b) < -0.02) problems.push(`${all[i].tag} overlaps ${all[k].tag ?? `kind ${all[k].kind}`}`);
      }
    }
    const houses = layout.city.buildings.map(houseBox);
    for (let i = 0; i < houses.length; i++) {
      for (let k = i + 1; k < houses.length; k++) { // rows share their walls
        if (Math.hypot(houses[i].x - houses[k].x, houses[i].z - houses[k].z) < houses[i].rad + houses[k].rad && gapBetween(houses[i], houses[k]) < -0.12) problems.push(`houses ${i} and ${k} overlap`);
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("keeps its streets open: no house and nothing on the pavement stands in one, and each of them leads somewhere", () => {
    const { layout } = world(name, make), { city } = layout, problems = [];
    const houses = city.buildings.map(houseBox);
    const things = city.colliders.filter((c) => !["building", "road_block", "crowd_fence", "traffic_light"].includes(c.tag)).map((c) => ({ ...boxOf(c), tag: c.tag }));
    for (const st of city.streets) {
      for (let k = 1; k < st.pts.length; k++) {
        const [ax, az] = st.pts[k - 1], [bx, bz] = st.pts[k], l = Math.hypot(bx - ax, bz - az) || 1;
        const q = { x: (ax + bx) / 2, z: (az + bz) / 2, ax: (bx - ax) / l, az: (bz - az) / l, hx: l / 2, hz: st.half, rad: Math.hypot(l / 2, st.half) };
        houses.forEach((h, i) => { if (Math.hypot(h.x - q.x, h.z - q.z) < h.rad + q.rad && gapBetween(h, q) < -0.02) problems.push(`${city.buildings[i].kind} ${i} stands in a ${st.kind} street`); });
        for (const c of things) if (Math.hypot(c.x - q.x, c.z - q.z) < c.rad + q.rad && gapBetween(c, q) < -0.02) problems.push(`a ${c.tag} stands in a ${st.kind} street`);
      }
    }
    for (const t of city.turns) houses.forEach((h, i) => { if (pointGap(h, t.x, t.z) < t.r) problems.push(`${city.buildings[i].kind} ${i} stands in a turning place`); });
    // A side street begins at the closed end beside the circuit. Every other end meets a street or a turning place.
    for (const st of city.streets) {
      for (const p of st.kind === "side" ? [st.pts[1]] : [st.pts[0], st.pts.at(-1)]) {
        const met = city.turns.some((t) => Math.hypot(p[0] - t.x, p[1] - t.z) < t.r + 0.5)
          || city.streets.some((o) => o !== st && o.pts.some((_, k) => k && wayGap(o.pts[k - 1], o.pts[k], p[0], p[1]) < o.half + 1.1));
        if (!met) problems.push(`a ${st.kind} street ends in nothing at ${p[0].toFixed(0)}, ${p[1].toFixed(0)}`);
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("stands on the ground: floors above it, cellar walls down to the lowest corner", () => {
    const { layout } = world(name, make), ground = layout.sampleGroundHeight, problems = [];
    const city = (p) => layout.city.colliders[p.collider];
    for (const b of layout.city.buildings) {
      const heights = cornersOf(houseBox(b)).map(([x, z]) => ground(x, z));
      if (b.low > Math.min(...heights) - 0.1) problems.push(`${b.kind} ${b.id} hangs over its lowest corner`);
      if (b.y < Math.max(heights[0], heights[1]) + 0.05) problems.push(`the door of ${b.kind} ${b.id} is under ground`);
      if (b.y - Math.min(...heights) > 3.7) problems.push(`${b.kind} ${b.id} stands on a cliff`);
      // a few steps lead up to the door, never a flight of stairs
      if (b.band < 2 && b.y - Math.min(heights[0], heights[1]) > 1.25) problems.push(`the front of ${b.kind} ${b.id} hangs in the air`);
      if (Math.max(...heights) - b.y > 2.5) problems.push(`${b.kind} ${b.id} is buried`);
      const h = heightsOf(b, layout.city.biome);
      if (!(h.wall > 2.5 && h.wall < 48)) problems.push(`${b.kind} ${b.id} is ${h.wall} m high`);
    }
    for (const p of layout.city.props) {
      // loose things rest on the highest point under them, posts and trunks reach down to the lowest
      const off = p.y - ground(p.x, p.z), rooted = city(p).kind !== COLLIDER_KIND.MOVABLE;
      if (off < (rooted ? -0.46 : -0.03) || off > (rooted ? 0.03 : 0.48)) problems.push(`${p.tag} is ${off.toFixed(2)} m off the ground`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("can be hit: every house a car can reach and everything on the pavement has a collider", () => {
    const { layout } = world(name, make), { city } = layout, all = layout.worldColliders;
    expect(all.length).toBeLessThanOrEqual(MAX_WORLD_COLLIDERS);
    expect(city.colliders.length).toBeLessThanOrEqual(1500);
    for (const c of city.colliders) {
      expect(all[c.id - 1], c.tag).toMatchObject({ tag: c.tag, kind: c.kind });
      for (const v of [...c.pos, ...c.half, c.yaw]) expect(Number.isFinite(v)).toBe(true);
    }
    const walls = city.colliders.filter((c) => c.tag === "building").map(boxOf);
    expect(city.colliders.filter((c) => c.tag === "building").every((c) => c.kind === COLLIDER_KIND.CONCRETE_WALL)).toBe(true);
    const open = [];
    for (const b of city.buildings) {
      if (FRONT[b.band] >= REACH) continue;
      // the whole front, not only the middle of the house
      for (const u of [-0.9, 0, 0.9]) {
        const x = b.x + b.rx * b.hx * u + b.rz * (b.hz - 0.3), z = b.z + b.rz * b.hx * u - b.rx * (b.hz - 0.3);
        if (!walls.some((w) => pointGap(w, x, z) === 0)) { open.push(`${b.kind} ${b.id} in band ${b.band}`); break; }
      }
    }
    expect(open).toEqual([]);
    const shops = city.buildings.filter((b) => b.shop).map(houseBox);
    for (const p of city.props) {
      // its roof would stick through the awning
      if (p.tag === "bus_shelter" && city.biome !== "moab") expect(shops.some((q) => pointGap(q, p.x + 2.2 * Math.sin(p.yaw), p.z + 2.2 * Math.cos(p.yaw)) === 0), "a shelter before a shop").toBe(false);
      const c = city.colliders[p.collider];
      expect(c.tag).toBe(p.tag);
      if (p.tag === "street_lamp" || p.tag === "traffic_light") expect(c.kind).toBe(COLLIDER_KIND.BREAKABLE_POST);
      else if (p.tag !== "town_tree") { expect(c.kind).toBe(COLLIDER_KIND.MOVABLE); expect(c.mass).toBeGreaterThan(10); }
    }
  }, 120_000);

  it("has no trees in its houses and streets, and hides the road from nobody", () => {
    const { track, layout } = world(name, make), { city } = layout, problems = [];
    const houses = city.buildings.map(houseBox);
    const trees = [...layout.conifers, ...layout.broads, ...layout.woodland, ...layout.woodlandBroad];
    for (const t of trees) {
      if (houses.some((q) => pointGap(q, t.p[0], t.p[2]) < 0.8)) problems.push("a tree in a house");
      for (const s of city.streets) {
        for (let k = 1; k < s.pts.length; k++) {
          const [ax, az] = s.pts[k - 1], [bx, bz] = s.pts[k], ux = bx - ax, uz = bz - az;
          const f = Math.max(0, Math.min(1, ((t.p[0] - ax) * ux + (t.p[2] - az) * uz) / (ux * ux + uz * uz || 1)));
          if (Math.hypot(t.p[0] - ax - ux * f, t.p[2] - az - uz * f) < s.half) { problems.push(`a tree in a ${s.kind} street`); break; }
        }
      }
    }
    for (const { rect } of layout.buildingFootprints) {
      if (!["stand", "bank", "camp", "rail"].includes(rect.kind)) continue;
      let best = Infinity, near = null;
      for (const p of track.center) { const d = Math.hypot(p[0] - rect.cx, p[2] - rect.cz); if (d < best) { best = d; near = p; } }
      for (let u = 0; u <= 1; u += 0.05) {
        const x = rect.cx + (near[0] - rect.cx) * u, z = rect.cz + (near[2] - rect.cz) * u;
        if (houses.some((q) => pointGap(q, x, z) === 0)) { problems.push(`a house before a ${rect.kind}`); break; }
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("is the same every time", () => {
    const { layout } = world(name, make), again = buildWorldLayout(make());
    expect(JSON.stringify(again.city)).toBe(JSON.stringify(layout.city));
    expect(again.worldColliders.length).toBe(layout.worldColliders.length);
  }, 120_000);
});

describe("The town in general", () => {
  const [name, make] = circuits[0];

  it("is there on street circuits only", () => {
    const track = make();
    track.ext.character = "flowing";
    expect(buildWorldLayout(track).city).toBeNull();
  }, 60_000);

  it("does not slow the lap check down much", () => {
    const track = make(), time = (character) => { track.ext.character = character; const t = performance.now(); buildWorldLayout(track); return performance.now() - t; };
    // The best run of each counts, and other work on the machine shows in both: go on until it is quiet enough
    let on = Infinity, off = Infinity;
    for (let k = 0; k < 60 && (k < 12 || on / off > 1.6); k++) { on = Math.min(on, time("street")); off = Math.min(off, time("flowing")); }
    expect(on / off).toBeLessThan(1.6);
    const { layout } = world(name, make);
    expect(layout.buildingFootprints.length).toBeLessThan(520); // every later test looks at each of them
  }, 120_000);
});

describe("Shops", () => {
  it("have in the window what the sign above it says", () => {
    const TABLES = 0, BREAD = 1, MEAT = 2, FLOWERS = 5, BOOKS = 6;
    for (const [names, trades] of Object.values(SHOP_SIGNS)) { expect(names).toHaveLength(24); expect(trades).toHaveLength(24); }
    const sells = (town, name) => SHOP_SIGNS[town][1][SHOP_SIGNS[town][0].indexOf(name)];
    expect(["BÄCKEREI", "METZGEREI", "BLUMEN", "BUCHLADEN", "GASTHOF", "WEINSTUBE"].map((n) => sells("alpine", n))).toEqual([BREAD, MEAT, FLOWERS, BOOKS, TABLES, TABLES]);
    expect(["BAKERY", "FLOWERS", "CANYON BOOKS", "DINER", "SALOON"].map((n) => sells("moab", n))).toEqual([BREAD, FLOWERS, BOOKS, TABLES, TABLES]);
  });
});

describe("Drawing the town", () => {
  beforeEach(() => {
    const ctx = new Proxy({ getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), measureText: () => ({ width: 20 }) }, { get: (o, k) => (k in o ? o[k] : () => ctx) });
    vi.stubGlobal("document", { createElement: () => ({ width: 1, height: 1, getContext: () => ctx }) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(circuits.slice(0, 3))("stays small, adds no lights and hands over everything that can be knocked about: %s", (name, make) => {
    const { track, layout } = world(name, make), handles = new Map(), glow = [];
    const city = buildCity(layout.city, {
      layout, track, glowMaterials: glow, seed: 1,
      registerGlow: (list, mat) => { list.push(mat); return mat; },
      addMovable: (id, tag) => { const h = { tag, told: false, setPose() {}, breakAt: () => null, restore() {} }; handles.set(id, h); return h; },
      windUniform: { value: 0 }, carPosUniform: { value: null },
    });
    const drawn = [];
    city.group.updateMatrixWorld(true);
    city.group.traverse((o) => {
      expect(o.isLight ?? false).toBe(false);
      if (!o.isMesh) return;
      const g = o.geometry, p = g.getAttribute("position"), n = g.index ? g.index.count : p.count;
      if (o.name !== "Town paving") for (let k = 0; k < p.array.length; k++) if (!Number.isFinite(p.array[k])) throw new Error(`${o.name} has a broken vertex`);
      if (!g.boundingSphere) g.computeBoundingSphere();
      const ball = (o.isInstancedMesh ? o.boundingSphere : g.boundingSphere).clone().applyMatrix4(o.matrixWorld);
      expect(Number.isFinite(ball.radius), o.name).toBe(true);
      drawn.push({ ball, triangles: (n / 3) * (o.isInstancedMesh ? o.count : 1), lod: o.parent?.isLOD ? o.parent : null });
    });
    // What the driver's camera takes in, all the way round the lap
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 3000), frustum = new THREE.Frustum(), M = new THREE.Matrix4();
    const count = track.center.length;
    for (let k = 0; k < 40; k++) {
      const i = Math.floor((k / 40) * count), c = track.center[i], a = track.center[(i + 14) % count];
      camera.position.set(c[0], c[1] + 1.1, c[2]);
      camera.lookAt(a[0], a[1] + 1.3, a[2]);
      camera.updateMatrixWorld(true);
      frustum.setFromProjectionMatrix(M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const seen = drawn.filter((d) => frustum.intersectsSphere(d.ball)
        && (!d.lod || camera.position.distanceTo(d.lod.position) < d.lod.levels.at(-1).distance));
      // what is left out as a whole is far away, wherever in its piece of town the camera stands
      for (const d of drawn) if (d.lod && !seen.includes(d)) expect(!frustum.intersectsSphere(d.ball) || camera.position.distanceTo(d.ball.center) - d.ball.radius > 180, "details that vanish near the camera").toBe(true);
      expect(seen.length, `draw calls at ${k}/40 of the lap`).toBeLessThanOrEqual(MAX_CALLS);
      expect(seen.reduce((sum, d) => sum + d.triangles, 0), `triangles at ${k}/40 of the lap`).toBeLessThan(MAX_VIEW);
    }
    const loose = layout.city.colliders.filter((c) => c.tag !== "building" && c.tag !== "town_tree");
    for (const c of loose) expect(handles.has(c.id), c.tag).toBe(true);
    for (let k = 0; k < 5; k++) city.update(1 / 60, k / 60);

    // A lamp that is knocked down goes dark, and shines as before once it stands again, however often
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
    let front = null;
    city.group.traverse((o) => { if (o.name === "Town fronts") front = o; });
    front.material.onBeforeCompile(shader);
    const light = shader.uniforms.uTownMap.value.image.data, before = light.slice();
    const lamps = layout.city.lamps.slice(0, 6).map((l) => handles.get(layout.city.colliders[layout.city.props[l.prop].collider].id));
    for (let k = 0; k < 3; k++) {
      for (const h of lamps) h.told = true;
      expect(Buffer.compare(light, before), "lamps out").not.toBe(0);
      for (const h of lamps) h.told = false;
      expect(Buffer.compare(light, before), "lamps on again").toBe(0);
    }
  }, 120_000);
});
