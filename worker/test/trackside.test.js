import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CARS, CAR_SHEET, carShell, onSheet } from "../public/js/trackside-cars.js";
import { EDGE_FACES, EDGE_ROWS, edgeGeometry, marksGeometry, PAINT_ROWS, paintedKerbs, rimRule, tramGeometry } from "../public/js/trackside-edge.js";
import { gravelMaterial, pebbleTile, stoneTile } from "../public/js/trackside-road.js";
import { boardPrints, boardZones, circuitSigns, clockHour, fenceCloth, openView, panelPost, signHardware } from "../public/js/trackside-signs.js";
import { buildVenues, designOf } from "../public/js/trackside-stands.js";
import { fenceMaterial, postGeometry, railMaterial, RAIL_SHEET, steelMaterial } from "../public/js/trackside-steel.js";
import { tracksideTexture } from "../public/js/trackside-tex.js";
import { flagMarshal, placeThings, planThings, wornGround } from "../public/js/trackside-things.js";
import { closeGaps, closeHoles } from "../public/js/street-city.js";
import { fnv1a64, parseTrack } from "../public/js/track.js";
import { buildWorldLayout, COLLIDER_KIND, roadSpeeds, rocksInTheWay, runOffRoom } from "../public/js/world-colliders.js";
import { inspectTrackside } from "../../tools/trackside_check.mjs";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const TRACKS = ["gp", "week-902651", "rot-916936"];
const worlds = new Map();
function world(name, town = false) {
  const key = town ? `${name} as a town` : name;
  if (!worlds.has(key)) {
    const b = readFileSync(path(`../../assets/tracks/${name}/track.bin`)), ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    const track = parseTrack(ab);
    if (town) track.ext = { ...track.ext, v: 1, character: "street", biome: "alpine" };
    worlds.set(key, { track, layout: buildWorldLayout(track, fnv1a64(new Uint8Array(ab))) });
  }
  return worlds.get(key);
}
const plain = () => new THREE.MeshStandardMaterial();
const mats = () => ({ maps: { map: null, normalMap: null }, soffit: plain(), sponsor: plain(), sponsorTex: null, wire: plain() });
const draw = { registerGlow: (_list, m) => m, printedFascia: vi.fn(), printPanel: () => null, wordmark() {} };
const venues = (layout, extra) => { const group = new THREE.Group(); return { group, out: buildVenues(group, layout, { mats: mats(), glowMaterials: [], venueName: "TEST", draw, extra }) }; };

describe("rope fences before the grass banks", () => {
  it("come down where a car drives through, let a marshal through with the ropes alone, and stand again after a reset", () => {
    let q = null, out = null;
    for (const name of ["rot-916937", "rot-916936"]) { out = venues(world(name).layout).out; if ((q = out.fences.find((f) => f.lines.length))) break; }
    expect(q).toBeTruthy();
    const top = (r) => { const p = r.attr.array; let y = -Infinity; for (let i = r.first + 1; i < r.first + r.count; i += 3) y = Math.max(y, p[i]); return y - q.y; };
    const before = [...q.at, ...q.lines].map((r) => Array.from(r.attr.array.slice(r.first, r.first + r.count)));
    expect(top(q.at[0])).toBeGreaterThan(0.9); expect(top(q.lines[0])).toBeGreaterThan(0.7);
    out.dropFence(q.mx, q.mz, 0.3, 0, 0, true); for (let i = 0; i < 40; i++) out.update(1 / 30);
    expect(top(q.lines[0])).toBeLessThan(0.45); expect(top(q.at[0])).toBeGreaterThan(0.9); // ropes down, posts up
    out.dropFence(q.x, q.z, 1, 20, 0); for (let i = 0; i < 40; i++) out.update(1 / 30);
    expect(top(q.at[0])).toBeLessThan(0.35);
    out.reset();
    [...q.at, ...q.lines].forEach((r, k) => { for (let i = 0; i < r.count; i++) expect(r.attr.array[r.first + i]).toBeCloseTo(before[k][i], 4); });
    expect(out.dropFence(1e5, 1e5, 2)).toBe(0);
  });
});

describe("textures of the things beside the road", () => {
  const source = readFileSync(path("../public/js/trackside-tex.js"), "utf8");
  const names = [...source.matchAll(/^ {2}(\w+): \[\[/gm)].map((m) => m[1]);

  it("has a file for every name and stays small", () => {
    expect(names.length).toBeGreaterThan(8);
    let bytes = 0;
    for (const n of names) bytes += statSync(path(`../public/textures/${n}.webp`)).size;
    expect(bytes).toBeLessThan(2.0e6);
  });

  it("gives one shared texture a name, usable before its file is there", () => {
    for (const n of names) {
      const t = tracksideTexture(n);
      expect(tracksideTexture(n)).toBe(t);
      expect(t.image.width).toBe(1);
      expect(t.wrapS).toBe(THREE.RepeatWrapping);
    }
  });
});

describe("stones of the road and the run-off", () => {
  const N = 256, mean = (d, c) => { let s = 0; for (let k = c; k < d.length; k += 4) s += d[k]; return s / (d.length / 4); };
  const spread = (d, c, m) => { let s = 0; for (let k = c; k < d.length; k += 4) s += (d[k] - m) ** 2; return Math.sqrt(s / (d.length / 4)); };
  it("vanishes from afar: the mean of every tile is the colour of the road and lies flat", () => {
    for (const d of [stoneTile(N), pebbleTile(N)]) {
      expect(d.length).toBe(N * N * 4);
      expect(Math.abs(mean(d, 0) - 128)).toBeLessThan(3);
      expect(Math.abs(mean(d, 1) - 128)).toBeLessThan(2);
      expect(Math.abs(mean(d, 2) - 128)).toBeLessThan(2);
      expect(spread(d, 0, 128)).toBeGreaterThan(18);
    }
  });
  it("has no direction: slopes are as strong along as across", () => {
    for (const d of [stoneTile(N), pebbleTile(N)]) { const a = spread(d, 1, mean(d, 1)), b = spread(d, 2, mean(d, 2)); expect(a / b).toBeGreaterThan(0.9); expect(a / b).toBeLessThan(1.11); }
  });
  it("is the same every time", () => { expect(Buffer.from(stoneTile(64)).equals(Buffer.from(stoneTile(64)))).toBe(true); });
  it("draws the ruts of a gravel bed by its whole number, or they come and go as the camera moves", () => {
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    gravelMaterial(true).onBeforeCompile(shader);
    expect(shader.fragmentShader.match(/vBed\.w/g)).toHaveLength(1);
    expect(shader.fragmentShader).toContain("float gBed = floor( vBed.w + 0.5 );");
  });
  it("keeps one program for the gravel of every country", () => { expect(gravelMaterial(true).customProgramCacheKey()).toBe(gravelMaterial(false).customProgramCacheKey()); });
});

describe("steel", () => {
  it("keeps twelve points a ring, which the far version of the rail counts on", () => {
    expect(RAIL_SHEET.length).toBe(12);
  });
  it("makes a post one metre tall that can be scaled into the ground", () => {
    const g = postGeometry(0.1, 0.08);
    g.computeBoundingBox();
    expect(g.boundingBox.max.y - g.boundingBox.min.y).toBeCloseTo(1, 5);
    expect(g.index.count / 3).toBeLessThanOrEqual(6);
  });
  it("gives every kind of steel its own program name", () => {
    const keys = [railMaterial(), steelMaterial(), fenceMaterial(2.24), railMaterial(() => {}), fenceMaterial(2.24, { bend() {} })].map((m) => m.customProgramCacheKey());
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("road edge", () => {
  const n = 40, distance = Float32Array.from({ length: n + 1 }, (_, i) => i * 2.5), half = () => 6;
  const R = (n * 2.5) / (2 * Math.PI), ring = (s, r) => { const a = (s / n) * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r]; };
  const on = (s, lat, lift) => { const [x, z] = ring(s, R + 20 + lat); return [x, lift, z]; };
  const at = (s, side, out) => { const [x, z] = ring(s, R + 20 + side * (6 + out)); return { x, z, roadY: -0.02, terrY: -0.05 }; };

  it("ends before the grip of the road does", () => {
    // 1.35 m beyond the edge the physics starts to take grip away; the picture has thinned to gravel long before
    expect(EDGE_ROWS[0]).toBeLessThan(-0.34);
    expect(EDGE_ROWS.at(-1)).toBeLessThanOrEqual(1.6);
    expect([...EDGE_ROWS]).toEqual([...EDGE_ROWS].sort((a, b) => a - b));
  });

  it("lies on road and ground, faces up and closes the loop", () => {
    const g = edgeGeometry({ n, distance, half, at, on, rim: () => false }), p = g.attributes.position, up = g.attributes.normal;
    expect(g.index.count / 3).toBe(n * EDGE_FACES);
    for (let i = 0; i < p.count; i++) {
      expect(p.getY(i)).toBeGreaterThan(-0.05);
      expect(p.getY(i)).toBeLessThan(0.02);
      expect(up.getY(i)).toBeGreaterThan(0.9);
    }
    const row = EDGE_ROWS.length * 2;
    for (let i = 0; i < row; i++) expect(p.getX(i)).toBeCloseTo(p.getX(n * row + i), 4);
    // a whole number of pictures round the circuit, so that no seam shows at the line
    const turns = g.attributes.uv.getX(n * row) - g.attributes.uv.getX(0);
    expect(turns).toBeCloseTo(Math.round(turns), 4);
  });

  it("keeps marks on the road and drains in the edging", () => {
    const rim = rimRule({ n, distance, city: true, kerbAt: () => false });
    const g = marksGeometry({ n, distance, half, on, rim, city: true, turns: [{ start: 20, peak: 0.03 }], seed: 3 }), p = g.attributes.position;
    expect(p.count).toBeGreaterThan(20);
    for (let i = 0; i < p.count; i++) expect(Math.abs(Math.hypot(p.getX(i), p.getZ(i)) - R - 20)).toBeLessThan(6.5);
  });

  it("leaves rubber where cars start, and none without a grid", () => {
    const faces = (grid) => marksGeometry({ n, distance, half, on, rim: () => false, grid, seed: 3 }).index.count;
    expect(faces([{ s: 10, lat: -2 }, { s: 14, lat: 2 }])).toBeGreaterThan(faces([]));
  });

  it("lays the tram line behind the wall and only where the street runs straight", () => {
    const bend = Float32Array.from({ length: n }, (_, s) => (s < 3 ? 0.05 : 0.005)), g = tramGeometry({ n, distance, kappa: bend, at }), p = g.attributes.position, up = g.attributes.normal;
    expect(g.index.count / 3).toBe((n - 3) * 8);
    for (let i = 0; i < p.count; i++) {
      expect(Math.hypot(p.getX(i), p.getZ(i)) - R - 20 - 6).toBeGreaterThan(1.8);
      expect(up.getY(i)).toBeGreaterThan(0.9);
    }
    expect(tramGeometry({ n, distance, kappa: new Float32Array(n).fill(0.05), at })).toBeNull();
  });

  it("puts concrete beside kerbs and along the start, asphalt elsewhere", () => {
    const long = 400, d = Float32Array.from({ length: long + 1 }, (_, i) => i * 2.5), rim = rimRule({ n: long, distance: d, city: false, kerbAt: (s) => s === 200 });
    expect(rim(0, 1)).toBe(true);
    expect(rim(201, -1)).toBe(true);
    expect(rim(120, 1)).toBe(false);
  });
});

describe("painted kerbs of the faster corners", () => {
  const n = 400, distance = Float64Array.from({ length: n + 1 }, (_, i) => i * 2.5);
  // One right-hander, radius 80 m, 100 m long
  const kappa = Float32Array.from({ length: n }, (_, i) => (i >= 150 && i < 190 ? 0.0125 * Math.sin((Math.PI * (i - 149)) / 41) : 0));
  const turn = { start: 150, end: 190, peak: 0.0125, peakIdx: 170, direction: 1 }, at = (o = {}) => paintedKerbs({ n, distance, kappa, turns: [turn], raised: () => false, ...o });
  const has = (runs, s, sign) => runs.some((r) => r.sign === sign && (s - r.start + n) % n < r.len);

  it("lie inside at the apex and outside at the turn-in and the exit", () => {
    const runs = at();
    expect(has(runs, 170, -1)).toBe(true); // a right-hander: inside is right, -1
    expect(has(runs, 170, 1)).toBe(false);
    expect(has(runs, 195, 1)).toBe(true);
    expect(has(runs, 146, 1)).toBe(true);
    expect(has(runs, 60, 1) || has(runs, 60, -1)).toBe(false);
  });

  it("mirror for a left-hander, and work over the finish line", () => {
    expect(has(at({ turns: [{ ...turn, direction: -1 }] }), 170, 1)).toBe(true);
    const k = Float32Array.from({ length: n }, (_, i) => kappa[(i + 175) % n]), runs = at({ kappa: k, turns: [{ ...turn, start: 375, end: 400, peakIdx: 395 }] });
    expect(has(runs, 395, -1)).toBe(true);
    expect(has(runs, 2, -1)).toBe(true);
    expect(runs.every((r) => r.start >= 0 && r.start < n && r.len < n / 2)).toBe(true);
  });

  it("leave the raised kerbs and the pit entry alone", () => {
    const runs = at({ raised: (s) => s >= 165 && s < 176, clear: (s) => s > 188 });
    for (let s = 161; s < 180; s++) expect(has(runs, s, -1) || has(runs, s, 1)).toBe(false);
    for (let s = 189; s < 230; s++) expect(has(runs, s, 1)).toBe(false);
  });

  it("stay flat and inside the strip with full grip", () => {
    expect(Math.max(...PAINT_ROWS.map((r) => r[1]))).toBeLessThan(0.04);
    expect(Math.max(...PAINT_ROWS.map((r) => r[0]))).toBeLessThan(1.35);
  });
});

describe("boards beside the road", () => {
  const stubs = () => vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({ createLinearGradient: () => ({ addColorStop() {} }) }, { get: (t, p) => (p in t ? t[p] : () => {}), set: () => true }) }) });
  const board = (label, x) => ({ label, meters: 100, sector: false, direction: 1, normal: new THREE.Vector3(0, 0, 1), xf: new THREE.Matrix4().makeScale(2.38, 1.23, 1).setPosition(x, 0, 0) });

  it("keeps eighteen numbers a face, in the order of the boards", () => {
    stubs();
    const mesh = circuitSigns([board("150", 0), board("100", 10), board("150", 20)]), p = mesh.geometry.attributes.position;
    vi.unstubAllGlobals();
    expect(p.array.length).toBe(3 * 18);
    for (let i = 0; i < p.count; i++) expect(Math.abs(p.getX(i) - Math.floor(i / 6) * 10)).toBeLessThan(1.3);
    // The faces look the way they are lit
    const a = new THREE.Vector3().fromBufferAttribute(p, 0), b = new THREE.Vector3().fromBufferAttribute(p, 1), c = new THREE.Vector3().fromBufferAttribute(p, 2);
    expect(b.sub(a).cross(c.sub(a)).z).toBeGreaterThan(0);
    expect(mesh.receiveShadow).toBe(true);
  });

  it("leaves air between frame and face, and has a finish on every corner", () => {
    for (const g of [signHardware(), panelPost()]) {
      g.computeBoundingBox();
      expect(g.attributes.color.itemSize).toBe(4);
      expect(g.index.count / 3).toBeLessThan(320);
      expect(g.boundingBox.min.y).toBeLessThan(-0.7);
      const n = g.attributes.normal;
      for (let i = 0; i < n.count; i++) expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 4);
    }
    const g = signHardware();
    g.computeBoundingBox();
    expect(g.boundingBox.max.z).toBeLessThanOrEqual(0.052);
  });
});

describe("stands and work places", () => {
  it("draws the marshal with the flag at full height, every face looking outwards", () => {
    const box = new THREE.Box3(), roles = new Set(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), mid = new THREE.Vector3(), at = new THREE.Vector3();
    let faces = 0, wrong = 0;
    flagMarshal((geo, hex, role) => {
      const g = geo.index ? geo.toNonIndexed() : geo, p = g.attributes.position;
      roles.add(role);
      g.computeBoundingBox();
      g.boundingBox.getCenter(mid);
      if (role < 2) box.union(g.boundingBox);
      for (let i = 0; i < p.count; i += 3) {
        a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1).sub(a); c.fromBufferAttribute(p, i + 2).sub(a);
        faces++;
        // A band that runs over the head has an inner side too: only its outer half can be judged like this
        if (!/Torus/.test(geo.type) && b.cross(c).normalize().dot(at.copy(a).sub(mid)) < -1e-4) wrong++;
      }
    });
    expect([...roles].sort()).toEqual([0, 1, 2]);
    expect(box.min.y).toBeGreaterThanOrEqual(0);
    expect(box.max.y).toBeGreaterThan(1.74);
    expect(box.max.y).toBeLessThan(1.84);
    expect(faces).toBeLessThan(1900);
    expect(wrong).toBe(0);
  });

  it("has five designs and picks the same one every time", () => {
    const found = new Set();
    for (const name of TRACKS) for (const sd of world(name).layout.standDefs) { const d = designOf(sd); expect(designOf(sd)).toBe(d); found.add(d); }
    for (let id = 0; id < 40; id++) found.add(designOf({ id, kind: "terrace", tiers: 9, L: 38, roof: true, base: [id, 0, 0] }));
    expect([...found].sort()).toEqual(expect.arrayContaining(["canvas", "frame", "hall", "scaffold"]));
    expect(designOf({ id: 1, kind: "terrace", tiers: 8, L: 28, roof: false, base: [0, 0, 0] })).toBe("timber");
  });

  for (const name of TRACKS) {
    it(`builds ${name} without a hole in the numbers and with every panel the physics knows`, () => {
      const { track, layout } = world(name), plan = planThings(track, layout), { group, out } = venues(layout, (vb, ground) => placeThings(vb, plan, ground));
      const known = layout.standDefs.flatMap((s) => s.panelIds ?? []);
      expect(out.panels.filter((p) => p.id).map((p) => p.id).sort()).toEqual([...known].sort());
      let faces = 0;
      group.traverse((m) => {
        if (!m.isMesh || m.isInstancedMesh) return;
        faces += m.geometry.index.count / 3;
        const a = m.geometry.attributes.position.array;
        let bad = 0;
        for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) bad++;
        expect(bad).toBe(0);
        // Every face looks to the side its shading says it does
        const g = m.geometry, n = g.attributes.normal.array, idx = g.index.array, at = (i) => new THREE.Vector3().fromArray(a, idx[i] * 3);
        let turned = 0;
        for (let i = 0; i < idx.length; i += 3) {
          const p = at(i), f = at(i + 1).sub(p).cross(at(i + 2).sub(p));
          if (f.lengthSq() > 1e-12 && f.normalize().dot(new THREE.Vector3().fromArray(n, idx[i] * 3)) < 0.2) turned++;
        }
        expect(turned, m.name).toBe(0);
      });
      expect(faces).toBeGreaterThan(1000);
      expect(faces).toBeLessThan(230000);
    });

    it(`keeps people and towers of ${name} behind the fence, clear of buildings and of each other`, () => {
      const { track, layout } = world(name), plan = planThings(track, layout);
      expect(planThings(track, layout).map((p) => [p.kind, p.at.x, p.at.z])).toEqual(plan.map((p) => [p.kind, p.at.x, p.at.z]));
      const spans = layout.perimeterLayout?.railSpans ?? [];
      for (const { kind, at } of plan) {
        let near = Infinity, gap = 0;
        for (const [a, b] of spans) { const x = (a[0] + b[0]) / 2, z = (a[2] + b[2]) / 2, d = Math.hypot(x - at.x, z - at.z); if (d < near) { near = d; gap = layout.distToTrackXZ(x, z); } }
        expect(layout.distToTrackXZ(at.x, at.z), kind).toBeGreaterThan(gap);
        expect(layout.clearOfBuildings(at.x, at.z, 0), kind).toBe(true);
      }
      for (let i = 0; i < plan.length; i++) for (let j = 0; j < i; j++) expect(Math.hypot(plan[i].at.x - plan[j].at.x, plan[i].at.z - plan[j].at.z)).toBeGreaterThan(1.2);
      const worn = wornGround(layout, plan);
      expect(worn.length).toBeGreaterThanOrEqual(layout.standDefs.length);
      for (const w of worn) expect(Number.isFinite(w.x + w.z + w.w + w.d + w.r[0] + w.r[1])).toBe(true);
    });
  }
});

describe("printed cloth on the debris fence", () => {
  const run = (side) => {
    const stations = Array.from({ length: 41 }, (_, i) => ({ pt: new THREE.Vector3(i * 1.5, 2, 0), dist: i * 1.5, extraH: i < 4 || i > 36 ? 1 : 2.24 })), dirs = stations.map(() => ({ x: 1, z: 0 }));
    const cloth = fenceCloth({ share: 1 });
    cloth.add(stations, dirs, side, 2.24);
    return cloth.build();
  };
  for (const side of [1, -1]) it(`faces the road and reads from there, road on side ${side}`, () => {
    const { geometry: g, userData } = run(side), p = g.attributes.position, uv = g.attributes.uv, n = g.attributes.normal;
    expect(userData.perimDeform.localH.length).toBe(p.count);
    for (let i = 0; i < p.count; i++) {
      expect(n.getZ(i) * side).toBeGreaterThan(0.99);
      expect(p.getZ(i) * side).toBeGreaterThan(0.03); // in front of the wire
      expect(p.getY(i) - 2).toBeCloseTo(userData.perimDeform.localH[i], 5);
      expect(p.getX(i)).toBeGreaterThanOrEqual(4 * 1.5); // never where the fence slopes down
    }
    // Along the reading direction seen from the road the picture runs forwards, and up is up
    expect((uv.getX(2) - uv.getX(0)) * (p.getX(2) - p.getX(0)) * side).toBeGreaterThan(0);
    expect(uv.getY(1)).toBeGreaterThan(uv.getY(0));
    // Every stretch begins and ends with a whole print of about the right length
    const starts = Array.from({ length: p.count / 2 }, (_, k) => k * 2).filter((i) => uv.getX(i) === 0);
    starts.forEach((i, k) => {
      const end = (starts[k + 1] ?? p.count) - 2, prints = Math.abs(uv.getX(end));
      expect(prints).toBeCloseTo(Math.round(prints), 4);
      expect((p.getX(end) - p.getX(i)) / prints).toBeGreaterThan(3.75 * 0.8);
      expect((p.getX(end) - p.getX(i)) / prints).toBeLessThan(3.75 * 1.25);
    });
    expect(starts.length).toBeGreaterThan(0);
  });

  it("gives a corner one sponsor with four boards in twelve sublet to its partner, stands boards before the rails and hangs a banner only where a guard rail hides those", () => {
    const stations = Array.from({ length: 81 }, (_, i) => ({ pt: new THREE.Vector3(i * 1.5, 2, 0), dist: i * 1.5, extraH: 2.24 })), dirs = stations.map(() => ({ x: 1, z: 0 }));
    // Two corners meet at x = 60; a guard rail stands before the last 30 m, and people behind the very end of it
    const zone = (x) => ({ id: x < 60 ? 4 : 5, inside: false, railed: x >= 90, near: false }), cloth = fenceCloth({ share: 1, free: (x) => x < 110, zone });
    cloth.add(stations, dirs, 1, 2.24);
    const { geometry: g, userData } = cloth.build(), p = g.attributes.position, uv = g.attributes.uv, rowOf = (i) => Math.floor((1 - uv.getY(i)) * boardPrints.rows);
    const low = [], high = [];
    for (let i = 0; i < p.count; i += 2) (userData.perimDeform.localH[i] < 1 ? low : high).push(i);
    // boards: from the ground to the top of the rails, in front of them, in an unbroken row up to the guard rail
    for (const i of low) { expect(p.getY(i) - 2).toBeLessThan(0.12); expect(p.getY(i + 1) - 2).toBeGreaterThan(1.05); expect(p.getZ(i)).toBeGreaterThan(0.11); expect(p.getX(i)).toBeLessThanOrEqual(90); }
    expect(Math.min(...low.map((i) => p.getX(i)))).toBe(0);
    expect(new Set(low.map((i) => p.getX(i))).size).toBe(60); // every station from 0 to 88.5 m
    // boards are 3.75 m: the first eight of every twelve along the fence are the sponsor's own, the rest its partner's
    const rows = (from, to) => [...new Set(low.filter((i) => p.getX(i) > from && p.getX(i) < to).map(rowOf))];
    const first = rows(0, 30), second = rows(60, 75);
    expect(first.length).toBe(1);
    expect(second.length).toBe(1);
    expect(first[0]).not.toBe(second[0]);
    expect(rows(30, 45)).toEqual([boardPrints.partner(first[0])]);
    expect(rows(45, 60)).toEqual(first);
    expect(rows(75, 90)).toEqual([boardPrints.partner(second[0])]);
    for (let row = 0; row < boardPrints.rows - 1; row++) { expect(boardPrints.partner(row)).not.toBe(row); expect(boardPrints.partner(boardPrints.partner(row))).toBe(row); }
    // the banner: above the guard rail, of the same sponsor as the boards of its corner, and not before the people
    expect(high.length).toBeGreaterThan(8);
    for (const i of high) { expect(p.getY(i) - 2).toBeGreaterThan(1.2); expect(p.getX(i)).toBeGreaterThanOrEqual(90); expect(p.getX(i)).toBeLessThan(110); expect(rowOf(i)).toBe(second[0]); }
    // the banner has no sill but an angle iron under its whole length, at its foot and reaching from the posts to just before it
    for (const i of high) expect((uv.getY(i) * boardPrints.rows) % 1).toBeGreaterThan(12 / 128);
    expect(cloth.shelves.length).toBeGreaterThan(0);
    const under = cloth.shelves.flatMap((s) => s.line.map((l) => l.pt.x));
    expect([Math.min(...under), Math.max(...under)]).toEqual([Math.min(...high.map((i) => p.getX(i))), Math.max(...high.map((i) => p.getX(i)))]);
    for (const s of cloth.shelves) { expect(s.foot).toBeCloseTo(Math.min(...high.map((i) => p.getY(i))) - 2, 5); expect(s.before).toBeGreaterThan(0.03); }
  });

  for (const side of [1, -1]) it(`darkens the ground at the foot of standing boards only, road on side ${side}`, () => {
    const stations = Array.from({ length: 41 }, (_, i) => ({ pt: new THREE.Vector3(i * 1.5, 2, 0), dist: i * 1.5, extraH: 2.24 })), dirs = stations.map(() => ({ x: 1, z: 0 }));
    const cloth = fenceCloth({ share: 1, zone: (x) => ({ id: 1, inside: false, railed: x >= 30, near: false }) });
    cloth.add(stations, dirs, side, 2.24);
    const g = cloth.shade().geometry, p = g.attributes.position, dark = g.attributes.color, idx = g.index.array;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 2) {
      expect(p.getX(i)).toBeLessThanOrEqual(30); // no shadow on the ground below a banner
      expect(p.getY(i)).toBeCloseTo(2.03, 5);
      // darkest at the board, gone 0.6 m before it, on the side of the road
      expect(p.getZ(i) * side).toBeCloseTo(0.13, 5);
      expect((p.getZ(i + 1) - p.getZ(i)) * side).toBeCloseTo(0.6, 5);
      expect(dark.getW(i)).toBeGreaterThan(0.3);
      expect(dark.getW(i)).toBeLessThan(0.5);
      expect(dark.getW(i + 1)).toBe(0);
    }
    expect(p.count).toBeGreaterThan(30);
    // it is drawn from above only
    for (let i = 0; i < idx.length; i += 3) expect(b.fromBufferAttribute(p, idx[i + 1]).sub(a.fromBufferAttribute(p, idx[i])).cross(c.fromBufferAttribute(p, idx[i + 2]).sub(a)).y).toBeGreaterThan(0);
    expect(fenceCloth({ share: 0 }).shade()).toBeNull();
  });

  it("begins and ends a row at a post, lists those ends for their plates, and lets the two sides of a corner to different sponsors", () => {
    // a post every 4.5 m, two stations between; boards are wanted from 5 m to 40 m only
    const stations = Array.from({ length: 41 }, (_, i) => ({ pt: new THREE.Vector3(i * 1.5, 2, 0), dist: i * 1.5, extraH: 2.24, post: i % 3 === 0 })), dirs = stations.map(() => ({ x: 1, z: 0 }));
    const rowsOf = (right) => {
      const cloth = fenceCloth({ share: 1, zone: (x) => ({ id: 2, inside: x < 5 || x > 40, railed: false, near: false, right }) });
      cloth.add(stations, dirs, 1, 2.24);
      const { geometry: g } = cloth.build(), p = g.attributes.position, xs = Array.from({ length: p.count }, (_, i) => p.getX(i));
      return { cloth, from: Math.min(...xs), to: Math.max(...xs), row: Math.floor((1 - g.attributes.uv.getY(0)) * boardPrints.rows) };
    };
    const left = rowsOf(false), right = rowsOf(true);
    expect([left.from, left.to]).toEqual([9, 36]); // the first post after 5 m, the last before 40 m
    expect(left.cloth.ends.map((e) => e.pt.x)).toEqual([9, 36]);
    for (const e of left.cloth.ends) { expect(e.before).toBeGreaterThan(0.1); expect(e.foot).toBeLessThan(0); expect(e.foot + e.high).toBeCloseTo(1.10, 2); }
    expect(right.row).not.toBe(left.row);
  });

  it("knows the corner of every place beside the road, its inner side and what stands there", () => {
    for (const name of ["rot-916937", "week-902651"]) {
      const { track, layout } = world(name), zone = boardZones(track, layout), { turns } = layout.guide, C = track.center, T = track.tangent;
      const beside = (i, lat) => { const l = Math.hypot(T[i][0], T[i][2]); return [C[i][0] + (T[i][2] / l) * lat, C[i][2] - (T[i][0] / l) * lat]; };
      turns.forEach((t, k) => {
        if (t.peak < 0.008) return;
        // the same side rule as the countdown boards: direction * cross > 0 is the outside
        const out = zone(...beside(t.peakIdx, t.direction * 14)), inner = zone(...beside(t.peakIdx, -t.direction * 14));
        expect([out.id, out.inside, inner.id, inner.inside], `${name} turn ${k + 1}`).toEqual([k, false, k, true]);
      });
      for (const s of layout.signPlacements) expect(zone(s.p[0], s.p[2]).near).toBe(true);
      for (const { p } of layout.guardrailLayout?.sections ?? []) expect(zone(p[0], p[2]).railed).toBe(true);
    }
  });

  it("never hangs between people and the road", () => {
    for (const name of TRACKS) {
      const { layout } = world(name), free = openView(layout);
      for (const d of layout.standDefs) expect(free(d.base[0], d.base[2])).toBe(false);
      const spans = layout.perimeterLayout?.railSpans ?? [], open = spans.filter(([a, b]) => free((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)).length;
      if (spans.length) expect(open).toBeGreaterThan(spans.length * 0.2);
    }
  });
});

describe("the clock on the main stand", () => {
  it("shows the real time unless that would contradict the light", () => {
    expect(clockHour(13.25, 0.8, 0)).toBe(13.25);
    expect(clockHour(22.5, 0.8, 0)).toBe(14.5); // midday light late in the evening
    expect(clockHour(22.5, 0.1, 1)).toBe(22.5);
    expect(clockHour(11.75, 0.1, 1)).toBe(21.75);
    expect(clockHour(12.5, 0.15, 0)).toBe(18.5);
    expect(clockHour(7.5, 0.15, 0)).toBe(7.5);
  });

  it("hangs out of reach at both ends of the main stand and nowhere else", () => {
    const { layout } = world("gp"), { group } = venues(layout), clock = group.getObjectByName("Circuit clock"), main = layout.standDefs.find((d) => d.isMain), m = new THREE.Matrix4(), p = new THREE.Vector3();
    expect(clock.count).toBe(2);
    for (let i = 0; i < 2; i++) {
      clock.getMatrixAt(i, m);
      p.setFromMatrixPosition(m);
      expect(p.y - layout.sampleGroundHeight(p.x, p.z)).toBeGreaterThan(5);
      expect(Math.hypot(p.x - main.base[0], p.z - main.base[2])).toBeLessThan(main.L * 0.5 + 6);
    }
  });
});

describe("shells of the parked cars", () => {
  it("are whole, closed at the middle and as long as a car", () => {
    for (const [kind, C] of Object.entries(CARS)) for (const step of [0, 1]) {
      const parts = carShell(kind, step), names = parts.map((p) => p.name), z = parts.flatMap((p) => p.corners.map((c) => c[2])), y = parts.flatMap((p) => p.corners.map((c) => c[1]));
      expect(names).toEqual(expect.arrayContaining(["body", "glass", "hood", "bumperF", "bumperR"]));
      if (!step) expect(names.includes("mirrorL")).toBe(names.includes("mirrorR"));
      expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(C.L * 0.9);
      expect(Math.max(...z) - Math.min(...z)).toBeLessThan(C.L * 1.06);
      expect(Math.max(...y)).toBeLessThan(C.H + 0.12);
      expect(Math.min(...y)).toBeGreaterThan(0);
      const faces = parts.reduce((n, p) => n + p.faces.length, 0);
      expect(faces).toBeLessThan(step ? 360 : 1100);
      // left and right are the same car
      const at = new Set(parts.flatMap((p) => p.corners.map((c) => c.slice(0, 3).map((v) => Math.round(v * 1000)).join())));
      for (const p of parts) for (const c of p.corners) expect(at.has([-c[0], c[1], c[2]].map((v) => Math.round(v * 1000)).join())).toBe(true);
    }
  });

  it("find their picture inside the sheet, each car in a field of its own", () => {
    const fields = Object.keys(CARS).map((kind) => {
      const uv = [0, 1].flatMap((step) => carShell(kind, step).flatMap((p) => p.corners.map((c) => [c[6], c[7]])));
      const box = [Math.min(...uv.map((q) => q[0])), Math.min(...uv.map((q) => q[1])), Math.max(...uv.map((q) => q[0])), Math.max(...uv.map((q) => q[1]))];
      expect(box[0]).toBeGreaterThan(0); expect(box[1]).toBeGreaterThan(0);
      expect(box[2]).toBeLessThan(CAR_SHEET[0]); expect(box[3]).toBeLessThan(CAR_SHEET[1]);
      return box;
    });
    fields.forEach((a, i) => fields.slice(i + 1).forEach((b) => expect(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]).toBe(true)));
    // forward is to the left in the picture from the side, up is up
    expect(onSheet("van", 0, 0.9, 1, 2)[0]).toBeLessThan(onSheet("van", 0, 0.9, 1, -2)[0]);
    expect(onSheet("van", 0, 0.9, 1.8, 0)[1]).toBeLessThan(onSheet("van", 0, 0.9, 0.4, 0)[1]);
  });
});

describe("the gaps between the houses of a town", () => {
  const house = (x, seed) => ({ kind: "villa", x, y: 0, z: 0, rx: 1, rz: 0, hx: 5, hz: 4, band: 0, seed });
  const row = (gap, extra = {}) => {
    const houses = [house(0, 11), house(10 + gap, 12)], faces = [], done = [], hedge = [];
    const M = new Proxy({}, { get: (_t, k) => (k === "box" || k === "side" ? (...a) => faces.push([k, ...a]) : () => M), set: () => true });
    const yard = { height: () => 0, desert: false, done, hedge, shrub() {}, paveAt: () => 5, clear: (x, z, r) => !houses.some((b) => Math.abs(x - b.x) < b.hx + r && Math.abs(z - b.z) < b.hz + r), ...extra };
    for (const b of houses) closeGaps(M, b, { layer: 0, tint: 0xffffff, trim: 0x333333 }, yard);
    return { drawn: faces.length + hedge.length, done, faces };
  };
  it("are closed once, whichever house comes first", () => {
    for (const gap of [2.5, 5, 8]) {
      const { drawn, done } = row(gap);
      expect(drawn).toBeGreaterThan(0);
      expect(done).toHaveLength(1);
      expect(done[0][0]).toBeCloseTo(5 + gap / 2, 0);
    }
  });
  it("stay open where a street runs through, on a steep slope and at the end of a row", () => {
    expect(row(5, { paveAt: () => -3 }).drawn).toBe(0);
    expect(row(5, { height: (x) => x * 0.5 }).drawn).toBe(0);
    expect(row(30).drawn).toBe(0);
  });
});

describe("the paving of a town", () => {
  it("has no single cells of grass in it, but keeps the gardens and the open land", () => {
    const W = 40, H = 30, pave = new Float32Array(W * H).fill(-1), road = new Float32Array(W * H).fill(8), at = (i, j) => j * W + i;
    const open = (i0, j0, i1, j1) => { for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) pave[at(i, j)] = 0.6; };
    open(5, 5, 5, 5); open(9, 5, 11, 6); open(15, 10, 22, 16); open(38, 20, 39, 20);
    pave[at(30, 8)] = 0.6; road[at(30, 8)] = -1; // a carriageway is hard ground too
    expect(closeHoles(pave, road, W, H)).toBe(2);
    expect([pave[at(5, 5)], pave[at(10, 6)]].every((d) => d < 0)).toBe(true);
    expect([pave[at(18, 12)], pave[at(39, 20)], pave[at(30, 8)]].every((d) => d > 0)).toBe(true);
  });
});

describe("rocks beside a fast road", () => {
  // A circle of two straights, 700 m long, joined by bends of 40 m radius, one station every 2.5 m
  const oval = (() => {
    const center = [], tangent = [], R = 40, L = 700, round = 2 * L + 2 * Math.PI * R, n = Math.round(round / 2.5);
    for (let i = 0; i < n; i++) {
      let s = (i / n) * round; const half = L + Math.PI * R, back = s >= half; if (back) s -= half;
      const a = s < L ? 0 : (s - L) / R, x = s < L ? s : L + Math.sin(a) * R, z = s < L ? 0 : R - Math.cos(a) * R, tx = Math.cos(a), tz = Math.sin(a);
      center.push(back ? [L - x, 0, 2 * R - z] : [x, 0, z]); tangent.push(back ? [-tx, 0, -tz] : [tx, 0, tz]);
    }
    return { S: n, center, tangent, width: Float32Array.from({ length: n }, () => 12) };
  })();
  const rock = (x, z, s = 1) => ({ p: [x, 0, z], sx: s, sz: s });

  it("knows where a car is fast", () => {
    const v = roadSpeeds(oval), top = Math.max(...v), at = (x) => v[Math.round((x / 2.5))];
    expect(top).toBeGreaterThan(65);
    expect(at(660)).toBeLessThan(at(560));
    expect(Math.min(...v)).toBeGreaterThan(20);
    expect(Math.min(...v)).toBeLessThan(40);
    expect(runOffRoom(80)).toBeGreaterThan(runOffRoom(30));
  });

  it("lets none stand bare where a car comes off, but keeps those behind a rail or far out", () => {
    const near = rock(450, -16), far = rock(450, -70), small = rock(300, -14, 0.4), rail = [[380, -14.8, 520, -14.8]];
    expect([...rocksInTheWay(oval, [near, far, small], [])]).toEqual([near, small]);
    expect([...rocksInTheWay(oval, [rock(450, -18)], rail)]).toEqual([]);
    // a rail that ends before the rock, or stands behind it, covers nothing
    expect(rocksInTheWay(oval, [near], [[200, -14.8, 380, -14.8]]).size).toBe(1);
    expect(rocksInTheWay(oval, [near], [[380, -19, 520, -19]]).size).toBe(1);
    // a tree must go although a rail stands before it
    expect(rocksInTheWay(oval, [rock(450, -18)], rail, roadSpeeds(oval), 1).size).toBe(1);
  });

  it("puts deep tyres before the gantry, the pit wall and the garages, and no solid tree in the run-off", () => {
    for (const name of ["gp", "rot-916936"]) {
      const { track, layout } = world(name), trees = layout.worldColliders.filter((c) => c.kind === COLLIDER_KIND.TREE_TRUNK);
      const start = layout.tyreRows.filter((r) => r.why === "start");
      expect(start).toHaveLength(5);
      for (const r of start) {
        const solid = layout.worldColliders.find((c) => c.kind === COLLIDER_KIND.TIRE_STACK && Math.hypot(c.pos[0] - r.pos[0], c.pos[2] - r.pos[2]) < 0.01);
        // the kernel lets tyres give way by 1.5 times half their thickness, 1.4 m at most
        expect(1.5 * Math.min(solid.half[0], solid.half[2])).toBeGreaterThan(1.4);
      }
      expect(layout.treesInTheWay(trees, (c) => c.pos).size).toBe(0);
    }
  });

  it("leaves nothing hard open to the road: masts, light panels, screens, rail ends, walls met head-on", () => {
    for (const [name, town] of [["gp"], ["club"], ["rot-916936"], ["rot-916937"], ["gp", true]]) {
      const { track, layout } = world(name, town), seen = inspectTrackside(track, layout), told = (list) => list.map((h) => `${h.what} from ${h.station}`), where = name + (town ? " as a town" : "");
      expect(seen.slides, where).toBeGreaterThan(3000);
      expect(told(seen.open), where).toEqual([]);
      expect(told(seen.bare), where).toEqual([]);
      expect(told(seen.ends), where).toEqual([]);
      expect(told(seen.walls), where).toEqual([]);
      // Light all round the lap: as many masts as were asked for, none far from the next
      const n = track.S, at = layout.mastSites.map((m) => { let k = 0, best = 1e9; for (let i = 0; i < n; i++) { const d = Math.hypot(track.center[i][0] - m.p[0], track.center[i][2] - m.p[2]); if (d < best) { best = d; k = i; } } return k; }).sort((a, b) => a - b);
      expect(at.length, where).toBeGreaterThan((n / 24) * 0.9);
      expect(Math.max(...at.map((k, i) => ((at[(i + 1) % at.length] - k + n) % n) * 2.5)), where).toBeLessThan(150);
    }
  });

  it("sees what stands bare, so that the test above means something", () => {
    const { track, layout } = world("rot-916936"), gone = new Set(["perimeterLayout"]), bare = Object.fromEntries(Object.entries(layout).filter(([k]) => !gone.has(k)));
    bare.worldColliders = layout.worldColliders.filter((c) => c.kind !== COLLIDER_KIND.ARMCO_RAIL && c.kind !== COLLIDER_KIND.TIRE_STACK);
    const seen = inspectTrackside(track, bare);
    expect(seen.open.filter((h) => h.what === "floodlight").length).toBeGreaterThan(20);
    expect(seen.bare.length).toBeGreaterThan(50);
  });

  it("holds on the circuits of the game", () => {
    for (const name of ["gp", "rot-916936"]) {
      const { track, layout } = world(name), stones = [...layout.boulders, ...layout.mesas], barriers = layout.perimeterLayout.railSpans.map(([a, b]) => [a[0], a[2], b[0], b[2]]);
      for (const q of track.props) barriers.push([q.pos[0] - Math.cos(q.yaw) * q.half[0], q.pos[2] + Math.sin(q.yaw) * q.half[0], q.pos[0] + Math.cos(q.yaw) * q.half[0], q.pos[2] - Math.sin(q.yaw) * q.half[0]]);
      expect(stones.length).toBeGreaterThan(100);
      expect(rocksInTheWay(track, stones, barriers).size).toBe(0);
      expect(layout.worldColliders.some((c) => c.kind === COLLIDER_KIND.BOULDER)).toBe(true);
      expect(layout.worldColliders.length).toBeLessThanOrEqual(3900);
    }
  });
});
