/// <reference types="node" />
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error vendored Three.js ES module without .d.ts
import * as THREE from "../public/vendor/three.module.js";
// @ts-expect-error browser ES module without .d.ts
import { buildAmbience } from "../public/js/ambience.js";
// @ts-expect-error browser ES module without .d.ts
import { parseTrack } from "../public/js/track.js";
import { BANK_BOARD_H, broadcastCameras, buildWorldLayout, COLLIDER_KIND, fnv1a64, MAX_WORLD_COLLIDERS, parseTrackBytes, rockRing, TOWN_WALL_AT } from "../public/js/world-colliders.js";
import type { WorldCollider } from "../public/js/world-colliders.js";
// @ts-expect-error browser ES module without .d.ts
import { broadcastPlan } from "../public/js/presentation.js";
// @ts-expect-error browser ES module without .d.ts
import { PitLaneManager, PIT_SERVICE_DURATION_SEC } from "../public/js/pit-lane.js";
// @ts-expect-error browser ES module without .d.ts
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
// @ts-expect-error browser ES module without .d.ts
import { Sim } from "../public/js/sim.js";

function loadAsset(relPath: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(relPath, import.meta.url)));
}

function stubCanvasDocument() {
  const base = {
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      return prop in target ? (target as Record<string | symbol, unknown>)[prop] : () => {};
    },
  });
  vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => ctx }) });
}

beforeEach(() => {
  stubCanvasDocument();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CIRCUITS: Array<[string, string]> = [
  ["week-902651", "../../assets/tracks/week-902651/track.bin"],
  ["club", "../../assets/tracks/club/track.bin"],
  ["gp", "../../assets/tracks/gp/track.bin"],
];

// ---- What must hold on every circuit, whatever the generator drew ----
type Box = { x: number; z: number; ax: number; az: number; hx: number; hz: number; rad: number; y0: number; y1: number };
const boxOf = (c: Pick<WorldCollider, "pos" | "yaw" | "half">): Box => ({
  x: c.pos[0], z: c.pos[2], ax: Math.cos(c.yaw), az: -Math.sin(c.yaw),
  hx: c.half[0], hz: c.half[2], rad: Math.hypot(c.half[0], c.half[2]),
  y0: c.pos[1] - c.half[1], y1: c.pos[1] + c.half[1],
});
/** Free distance between two boxes seen from above; negative when they overlap. */
const boxGap = (a: Box, b: Box): number => {
  const dx = b.x - a.x, dz = b.z - a.z;
  let gap = -Infinity;
  for (const [ux, uz] of [[a.ax, a.az], [-a.az, a.ax], [b.ax, b.az], [-b.az, b.ax]] as const) {
    const reach = (q: Box) => Math.abs(q.ax * ux + q.az * uz) * q.hx + Math.abs(q.ax * uz - q.az * ux) * q.hz;
    gap = Math.max(gap, Math.abs(dx * ux + dz * uz) - reach(a) - reach(b));
  }
  return gap;
};
const pointGap = (q: Box, x: number, z: number): number => {
  const dx = x - q.x, dz = z - q.z;
  return Math.hypot(Math.max(0, Math.abs(dx * q.ax + dz * q.az) - q.hx), Math.max(0, Math.abs(dz * q.ax - dx * q.az) - q.hz));
};

const TRACK_DIR = new URL("../../assets/tracks/", import.meta.url);
/** Every different circuit in the repo, plus a folder of others named by EXTRA_TRACKS (one folder per circuit). */
const everyTrack = (): Array<[string, Uint8Array]> => {
  const all: Array<[string, Uint8Array]> = [];
  for (const name of readdirSync(TRACK_DIR).sort()) {
    const file = new URL(`${name}/track.bin`, TRACK_DIR);
    if (existsSync(file)) all.push([name, new Uint8Array(readFileSync(file))]);
  }
  const extra = process.env.EXTRA_TRACKS;
  if (extra) {
    for (const name of readdirSync(extra).sort()) {
      const file = `${extra}/${name}/track.bin`;
      if (existsSync(file)) all.push([name, new Uint8Array(readFileSync(file))]);
    }
  }
  const seen = new Set<bigint>();
  return all.filter(([, bytes]) => {
    const hash = fnv1a64(bytes);
    return seen.has(hash) ? false : Boolean(seen.add(hash));
  });
};
// Things that belong right beside the road. Everything else keeps behind the armco line.
/** The circuit in `bytes` as the generator would hand it out today: open terrain round the road and its settings behind the mesh. */
const onOpenLand = (bytes: Uint8Array, character: string, biome: string, phase: number, banks: object[] = []): Uint8Array => {
  const t: any = parseTrackBytes(bytes);
  const V = t.verts.length / 3, T = t.tris.length / 3, CELL = 12.5;
  const middle = (k: number) => t.center.reduce((sum: number, c: number[]) => sum + c[k], 0) / t.S;
  const cx = middle(0), cz = middle(2), r0 = Math.max(...t.center.map(([x, , z]: number[]) => Math.hypot(x - cx, z - cz))) + 90, r1 = r0 + 58;
  const floor = t.verts[(V - 1) * 3 + 1], n = Math.ceil(r1 / CELL), side = 2 * n + 1;
  const land = new Float32Array(side * side * 3), faces: number[] = [];
  for (let b = 0, k = 0; b < side; b++) {
    for (let a = 0; a < side; a++, k++) {
      const x = cx + (a - n) * CELL, z = cz + (b - n) * CELL;
      let gap = Infinity;
      for (let i = 0; i < t.S; i += 4) gap = Math.min(gap, Math.hypot(t.center[i][0] - x, t.center[i][2] - z));
      // Hills begin well off the road and lie down again towards the rim
      const share = Math.min(1, Math.max(0, (gap - 45) / 60)) * Math.min(1, Math.max(0, (r1 - Math.hypot(x - cx, z - cz)) / 70));
      land.set([x, floor + share * (4 + 2.5 * Math.sin(x * 0.013 + phase) + 1.5 * Math.cos(z * 0.021 - phase)), z], k * 3);
      const v = V - 4 + k;
      if (a < side - 1 && b < side - 1) faces.push(v, v + side, v + 1, v + 1, v + side, v + side + 1);
    }
  }
  const extra = land.length / 3, head = 28 + 40 * t.S + 4 * t.checkpoints.length;
  const text = new TextEncoder().encode(JSON.stringify({ v: 1, seed: 1, name: "Test", character, biome, banks, terrain: { verts: extra, cell: CELL, r0, r1 } }));
  const tail = bytes.subarray(head + 12 * V + 12 * T, head + 12 * V + 12 * T + 16 + 36 * t.props.length);
  const out = new Uint8Array(head + 12 * (V + extra) + 12 * T + 4 * faces.length + tail.length + 8 + text.length), dv = new DataView(out.buffer);
  out.set(bytes.subarray(0, head));
  dv.setUint32(20, V + extra, true);
  dv.setUint32(24, T + faces.length / 3, true);
  const verts = new Float32Array(out.buffer, head, (V + extra) * 3), tris = new Uint32Array(out.buffer, head + 12 * (V + extra), T * 3 + faces.length);
  verts.set(t.verts.subarray(0, (V - 4) * 3));
  verts.set(land, (V - 4) * 3);
  verts.set(t.verts.subarray((V - 4) * 3), (V - 4 + extra) * 3);
  // The last four vertices are the wide ground quad, which moves behind the terrain
  tris.set(t.tris.map((v: number) => (v >= V - 4 ? v + extra : v)));
  tris.set(faces, T * 3);
  const o = head + 12 * (V + extra) + 12 * T + 4 * faces.length;
  out.set(tail, o);
  dv.setUint32(o + tail.length, 0x31585254, true);
  dv.setUint32(o + tail.length + 4, text.length, true);
  out.set(text, o + tail.length + 8);
  return out;
};

const ROADSIDE = new Set(["marshal_post", "flag_pole", "foam_board", "flex_bollard", "windsock", "pit_bollard", "floodlight"]);

describe("Venue layout rules on every circuit", () => {
  const shipped = everyTrack();
  const named = (name: string) => shipped.find(([n]) => n === name)![1];
  // Only circuits with open terrain get rock, woods, farms and service roads
  const everything = shipped.concat([
    ["gp in the desert", onOpenLand(named("gp"), "power", "moab", 0.4)],
    ["club in the forest", onOpenLand(named("club"), "flowing", "eifel", 2.1)],
    ["week-902651 as a street circuit", onOpenLand(named("week-902651"), "street", "alpine", 4.2)],
  ]);
  // The oldest development circuits (format v1) carry no barriers and only have to load.
  const tracks = everything.filter(([, bytes]) => (parseTrackBytes(bytes) as any).props?.length > 0);

  it("never overlaps, blocks the road or the pits, floats, or leaves a thing without a collider", () => {
    for (const [name, bytes] of tracks) {
      const layout = buildWorldLayout(bytes)!;
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const problems: string[] = [];
      const colliders = layout.worldColliders;
      const boxes = colliders.map(boxOf);
      expect(colliders.length, name).toBeLessThanOrEqual(MAX_WORLD_COLLIDERS);

      for (const item of layout.items) {
        const c = colliders[item.colliderId - 1];
        if (!c || c.item !== item.index || c.tag !== item.tag) problems.push(`${item.tag} ${item.index} has no collider of its own`);
        const ground = layout.sampleGroundHeight!(item.pos[0], item.pos[2]);
        const slack = item.tag === "stand_panel" ? 2.6 : 0.06;
        if (Math.abs(item.pos[1] - ground) > slack) problems.push(`${item.tag} ${item.index} is ${(item.pos[1] - ground).toFixed(2)} m off the ground`);
      }
      for (let i = 0; i < colliders.length; i++) {
        const c = colliders[i], a = boxes[i];
        if (!c.tag && !c.owner) continue;
        for (let k = 0; k < colliders.length; k++) {
          const b = boxes[k];
          if (k === i || (k < i && (colliders[k].tag || colliders[k].owner))) continue;
          const dx = a.x - b.x, dz = a.z - b.z, reach = a.rad + b.rad;
          if (dx * dx + dz * dz > reach * reach || a.y0 > b.y1 || b.y0 > a.y1) continue;
          if (boxGap(a, b) < -0.02) problems.push(`${c.tag ?? c.owner} overlaps ${colliders[k].tag ?? `kind ${colliders[k].kind}`}`);
        }
        const clear = ROADSIDE.has(c.tag ?? "") ? 0.3 : 9;
        for (let s = 0; s < track.S; s++) {
          const p = track.center[s], hw = track.width[s] * 0.5;
          const dx = p[0] - a.x, dz = p[2] - a.z, reach = a.rad + hw + clear;
          if (dx * dx + dz * dz < reach * reach && pointGap(a, p[0], p[2]) < hw + clear) {
            problems.push(`${c.tag ?? c.owner} is too close to the road`);
            break;
          }
        }
      }
      for (const wp of layout.pitLane?.waypoints ?? []) {
        for (let i = 0; i < boxes.length; i++) {
          if (pointGap(boxes[i], wp[0], wp[2]) < 1.05) problems.push(`${colliders[i].tag ?? colliders[i].kind} blocks the pit lane`);
        }
      }
      expect(problems, name).toEqual([]);
    }
  }, 600_000);

  it("seats people all round the lap where they can see the road, with a barrier before them", () => {
    for (const [name, bytes] of tracks) {
      const layout = buildWorldLayout(bytes)!;
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const ground = layout.sampleGroundHeight!;
      const { rvCamps, fanZones, jumbotrons, medicalBay } = layout.raceDaySites;
      expect(rvCamps.length, name).toBeGreaterThanOrEqual(3);
      expect(rvCamps.length, name).toBeLessThanOrEqual(8);
      expect(fanZones.length, name).toBeGreaterThanOrEqual(1);
      expect(jumbotrons.length, name).toBeGreaterThanOrEqual(1);
      expect(medicalBay, name).toBeTruthy();
      expect(layout.standDefs[0].isMain, name).toBe(true);
      expect(layout.standDefs.length, name).toBeGreaterThanOrEqual(8);

      const people = layout.buildingFootprints
        .map((f: any) => f.rect)
        .filter((r: any) => ["stand", "bank", "camp", "rail", "fan"].includes(r.kind))
        .map((r: any): Box => ({ x: r.cx, z: r.cz, ax: r.rx, az: r.rz, hx: r.hx, hz: r.hz, rad: r.rad, y0: 0, y1: 0 }));
      let empty = 0, longest = 0;
      for (let k = 0; k < track.S * 2; k++) {
        const p = track.center[k % track.S];
        empty = people.some((q: Box) => pointGap(q, p[0], p[2]) < 60) ? 0 : empty + 2.5;
        longest = Math.max(longest, empty);
      }
      expect(longest, `${name}: metres of road without anybody near`).toBeLessThan(260);

      // An eye over the ground there and a car on the road: does the land hide it?
      const sees = (x: number, y: number, z: number, i: number) => {
        const c = track.center[((i % track.S) + track.S) % track.S];
        const d = Math.hypot(c[0] - x, c[2] - z), end = 1 - track.width[0] / 2 / d;
        for (let u = 1.5 / d; u < end; u += 1.5 / d) {
          if (ground(x + (c[0] - x) * u, z + (c[2] - z) * u) > y + (c[1] + 0.7 - y) * u + 0.05) return false;
        }
        return true;
      };
      for (const camp of rvCamps) {
        expect(camp.sight.length, name).toBe(24);
        const { a, b } = camp.stations.rope;
        const x = (a[0] + b[0]) / 2, z = (a[2] + b[2]) / 2;
        let open = 0;
        for (let k = -20; k <= 20; k += 4) if (sees(x, ground(x, z) + 1.65, z, camp.idx + k)) open++;
        expect(open, `${name} camp ${camp.id}`).toBeGreaterThanOrEqual(3);
        expect(camp.coaches.length, `${name} camp ${camp.id}`).toBeGreaterThanOrEqual(2);

        // Nobody is placed inside a vehicle, a grill or a table top
        const st = camp.stations;
        const places = [st.cook, st.helper, st.server, st.host, ...st.queue, ...st.chairs].map((p: any) => p.pos).concat(st.kids);
        const solid = layout.items.filter((i) => i.owner === `camp:${camp.id}` && !["awning", "gazebo", "camp_chair"].includes(i.tag)).map(boxOf);
        for (const p of places) {
          expect(Math.abs(p[1] - ground(p[0], p[2])), `${name} camp ${camp.id}`).toBeLessThan(0.02);
          for (const q of solid) expect(pointGap(q, p[0], p[2]), `${name} camp ${camp.id}`).toBeGreaterThan(0.12);
        }
      }
      const rails: Array<[number[], number[]]> = layout.perimeterLayout?.railSpans ?? [];
      // Camps look over bare armco: any post straight in front of one carries no catch fence
      const fence = layout.perimeterLayout;
      fence?.runs.forEach((run: any[], ri: number) => {
        expect(fence.meshRoom[ri].length, name).toBe(run.length + 1);
        run.forEach(([a]: [number[]], k: number) => {
          const inView = layout.raceDaySites.rvCamps.some((camp: any) => {
            const d = [a[0] - camp.pos[0], a[2] - camp.pos[2]];
            const ahead = d[0] * camp.toTrack[0] + d[1] * camp.toTrack[2];
            return Math.abs(d[0] * camp.right[0] + d[1] * camp.right[2]) < 10 && ahead > 10 && ahead < 25;
          });
          if (inView) expect(fence.meshRoom[ri][k], `${name} run ${ri} post ${k}`).toBe(0);
        });
      });
      for (const rc of layout.railCrowds) {
        const near = rails.some(([a, b]) => Math.hypot((a[0] + b[0]) / 2 - rc.base[0], (a[2] + b[2]) / 2 - rc.base[2]) < 4);
        expect(near, `${name}: rail crowd ${rc.id} has a barrier`).toBe(true);
        expect(sees(rc.base[0], rc.base[1] + 1.65, rc.base[2], rc.idx), `${name}: rail crowd ${rc.id} sees the road`).toBe(true);
      }
    }
  }, 600_000);

  it("keeps the land solid within reach, the road off its rock and roads, and the view from the banks open", () => {
    let pools = 0;
    for (const [name, bytes] of tracks) {
      const layout = buildWorldLayout(bytes)!;
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const colliders = layout.worldColliders;
      const edge = (x: number, z: number) => {
        let best = Infinity;
        for (let s = 0; s < track.S; s++) best = Math.min(best, Math.hypot(track.center[s][0] - x, track.center[s][2] - z) - track.width[s] * 0.5);
        return best;
      };

      // What a car can reach has a collider, or is not in the world at all
      const trunks = new Set(colliders.filter((c) => c.kind === COLLIDER_KIND.TREE_TRUNK).map((c) => `${c.pos[0].toFixed(2)},${c.pos[2].toFixed(2)}`));
      const trees = [...layout.conifers, ...layout.broads, ...layout.woodland, ...layout.woodlandBroad];
      const open = trees.filter((t: any) => layout.distToTrackXZ(t.p[0], t.p[2]) <= layout.land.reach && !trunks.has(`${t.p[0].toFixed(2)},${t.p[2].toFixed(2)}`));
      expect(open.length, `${name}: trees within reach without a trunk`).toBe(0);
      if (!layout.land.street) expect(trees.length, name).toBeGreaterThan(400);

      const biome = (track as any).ext?.biome, generated = Boolean((track as any).ext?.terrain);
      if (generated) {
        expect(layout.paths.length, `${name}: service roads`).toBeGreaterThan(2);
        expect(layout.farms.length, `${name}: farms`).toBeGreaterThan(0);
        if (biome === "moab") expect(layout.formations.length, `${name}: sandstone`).toBeGreaterThan(20);
        else expect(layout.formations, name).toEqual([]);
      }

      for (const f of layout.formations) {
        expect(edge(f.x, f.z) - Math.max(f.hx, f.hz), `${name}: ${f.kind} beside the road`).toBeGreaterThan(9);
        const near = colliders.filter((c) => c.tag === "rock_wall" && Math.abs(c.yaw - f.yaw) < 1e-6 && Math.hypot(c.pos[0] - f.x, c.pos[2] - f.z) < f.hx + 2);
        if (f.gap <= 120) expect(near.length, `${name}: ${f.kind} is solid`).toBeGreaterThan(0);

        // The drawn outline and the boxes agree: no wall where nothing stands, no rock to drive through
        const boxes = near.map(boxOf), cos = Math.cos(f.yaw), sin = Math.sin(f.yaw);
        const outlines = f.bodies.filter((b) => b.from === 0).map((body) => {
          const { ring, R } = rockRing(f, body, layout.land.noise);
          return ring.map((o) => {
            const u = body.u + o.x + o.nx * (R + o.push), w = body.w + o.z + o.nz * (R + o.push);
            return [f.x + cos * u + sin * w, f.z - sin * u + cos * w];
          });
        });
        if (boxes.length) {
          // Rocks over 90 m from the road are 1.35 times as large, and so is their roughness
          for (const line of outlines) for (const [x, z] of line) {
            expect(Math.min(...boxes.map((q) => pointGap(q, x, z))), `${name}: ${f.kind} drawn beyond its boxes`).toBeLessThan(f.gap > 90 ? 2.7 : 2);
          }
          for (const q of boxes) for (const e of [-1, 1]) {
            const x = q.x - q.az * e * q.hz, z = q.z + q.ax * e * q.hz;
            const away = Math.min(...outlines.flat().map(([a, b]) => Math.hypot(a - x, b - z)));
            expect(away, `${name}: ${f.kind} has a wall nobody sees`).toBeLessThan(3.5);
          }
        }
      }

      // Service roads: every two metres free of walls, trunks, rock and parked things for their whole width
      const solid = colliders.filter((c) => [COLLIDER_KIND.CONCRETE_WALL, COLLIDER_KIND.TREE_TRUNK, COLLIDER_KIND.BOULDER].includes(c.kind as any) || c.tag === "coach" || c.tag === "pickup");
      const blocks = solid.map(boxOf).concat(layout.formations.map((f) => ({ x: f.x, z: f.z, ax: Math.cos(f.yaw), az: -Math.sin(f.yaw), hx: f.hx, hz: f.hz, rad: Math.hypot(f.hx, f.hz), y0: 0, y1: 0 })));
      const crossed: string[] = [];
      for (const line of layout.paths) {
        for (let j = 1; j < line.length; j++) {
          const [ax, az, half] = line[j - 1], [bx, bz] = line[j], steps = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
          for (let k = 0; k <= steps; k++) {
            const x = ax + ((bx - ax) * k) / steps, z = az + ((bz - az) * k) / steps;
            if (edge(x, z) < 8) crossed.push(`${name}: service road beside the circuit at ${x.toFixed(0)}, ${z.toFixed(0)}`);
            const hit = blocks.findIndex((q) => Math.hypot(q.x - x, q.z - z) < q.rad + half && pointGap(q, x, z) < half);
            if (hit >= 0) crossed.push(`${name}: ${solid[hit]?.tag ?? solid[hit]?.kind ?? "rock"} on the service road at ${x.toFixed(0)}, ${z.toFixed(0)}`);
          }
        }
      }
      expect(crossed).toEqual([]);
      for (const [x, z, r] of layout.yards) for (const q of blocks) expect(pointGap(q, x, z), `${name}: turning place`).toBeGreaterThan(r - 1);
      for (const f of layout.farms) expect(edge(f.x, f.z), `${name}: farm`).toBeGreaterThan(85);

      const signs = layout.signPlacements.filter((s: any) => layout.land.inSight(s.p[0], s.p[2], 0));
      expect(signs.length, `${name}: boards in front of the banks`).toBeLessThanOrEqual(1);
      const masts = colliders.filter((c) => c.kind === COLLIDER_KIND.FLOODLIGHT_MAST && layout.land.inSight(c.pos[0], c.pos[2], 0));
      expect(masts.length, `${name}: masts in front of the banks`).toBeLessThanOrEqual(1);

      for (const pool of layout.items.filter((i) => i.tag === "paddling_pool")) {
        const c = colliders[pool.colliderId - 1];
        expect(c.kind, name).toBe(COLLIDER_KIND.FOAM_BOARD);
        expect(c.mass, name).toBeLessThan(40);
        expect(pool.owner, name).toMatch(/^camp:/);
        pools++;
      }
    }
    expect(pools).toBeGreaterThan(tracks.length);
  }, 600_000);

  it("puts no board between a TV camera and the road, and knows where those cameras stand", () => {
    const off = ([x, y, z]: number[], q: any) => Math.hypot(x - q.x, y - q.y, z - q.z);
    for (const [name, bytes] of tracks) {
      const layout = buildWorldLayout(bytes)!;
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const cameras = broadcastCameras(track), { shots } = broadcastPlan(track);
      expect(cameras.map((c) => [c.first, c.end, c.archetype]), name).toEqual(shots.map((s: any) => [s.first, s.end, s.archetype]));
      cameras.forEach((c, i) => expect(off(c.pos, shots[i].pos), `${name}: camera ${i}`).toBeLessThan(1e-6));

      // In a town every camera but the helicopter stands in front of the fence
      const inTown = broadcastCameras(track, { wallAt: TOWN_WALL_AT });
      for (const c of layout.city ? inTown : []) {
        if (c.archetype === "helicopter") continue;
        const past = Math.min(...track.center.map((p: number[], s: number) => Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]) - track.width[s] / 2));
        expect(past, `${name}: camera beside the road`).toBeLessThan(TOWN_WALL_AT - 0.2);
      }

      const boards = layout.signPlacements.map((s: any) => boxOf(layout.worldColliders[s.colliderId - 1]));
      const hidden: string[] = [];
      for (const c of layout.city ? inTown : cameras) {
        if (c.archetype === "helicopter") continue;
        for (let i = c.first; i < c.end; i++) {
          const p = track.center[i], far = Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]);
          for (const b of boards) {
            for (let d = 0.5; d < far; d += 0.25) {
              const u = d / far, y = c.pos[1] + (p[1] + 0.55 - c.pos[1]) * u;
              if (y > b.y0 && y < b.y1 && pointGap(b, c.pos[0] + (p[0] - c.pos[0]) * u, c.pos[2] + (p[2] - c.pos[2]) * u) === 0) { hidden.push(`${name}: a board hides the car at station ${i}`); break; }
            }
          }
        }
      }
      expect(hidden).toEqual([]);
    }
  }, 600_000);

  const withBanks = () => {
    const S = (parseTrackBytes(named("gp")) as any).S;
    const banks = Array.from({ length: 24 }, (_, k) => ({ i: Math.floor((k / 24) * S), side: k % 2 ? 1 : -1, toe: 11, len: 26, depth: 8, rise: -2 })); // its land falls away a little there
    return onOpenLand(named("gp"), "flowing", "eifel", 1, banks);
  };

  it("draws every board of a bank, takes it away when it breaks and puts the very same one back", () => {
    const bytes = withBanks();
    const amb = buildAmbience(parseTrack(bytes.buffer as ArrayBuffer)), { worldColliders, destructibleWorld } = amb.userData;
    const own = worldColliders.filter((c: any) => c.owner?.startsWith("bank:"));
    const faces: any[] = [], drawn: Float32Array[] = [];
    amb.traverse((o: any) => { if (o.name === "Bank advertising boards") { faces.push(o.geometry.attributes.position.array); drawn.push(o.geometry.attributes.position.array.slice()); } });
    const corners = () => faces.reduce((sum, a) => sum + a.filter((v: number, k: number) => k % 3 === 1 && v > -9000).length, 0);
    expect(own.length).toBeGreaterThan(4);
    expect(corners()).toBe(own.length * 4);
    own.forEach((c: any, k: number) => {
      expect(destructibleWorld.breakObject(c.id, c.pos, [18, 0, -9])?.type).toBe("foam_board");
      expect(corners()).toBe((own.length - k - 1) * 4);
    });
    destructibleWorld.resetDestructibles();
    faces.forEach((a, k) => expect(a).toEqual(drawn[k]));
  }, 600_000);

  it("stands the boards of the banks up as things that break, and leaves no scrap of rail or tree inside a rock", () => {
    let boards = 0, rocks = 0;
    for (const [name, bytes] of tracks.concat([["gp with banks", withBanks()]])) {
      const layout = buildWorldLayout(bytes)!;
      for (const it of layout.items.filter((i) => i.owner.startsWith("bank:"))) {
        const c = layout.worldColliders[it.colliderId - 1];
        expect([c.kind, c.item], name).toEqual([COLLIDER_KIND.FOAM_BOARD, it.index]);
        expect(c.mass, name).toBeGreaterThan(5);
        expect(c.mass, name).toBeLessThan(25);
        // Its top is as high as it is drawn, however much of it the ground hides
        const top = c.pos[1] + c.half[1];
        for (const e of [-1, 1]) {
          const x = c.pos[0] + Math.cos(c.yaw) * c.half[0] * e, z = c.pos[2] - Math.sin(c.yaw) * c.half[0] * e;
          expect(top - layout.sampleGroundHeight!(x, z), name).toBeLessThan(BANK_BOARD_H + 0.01);
        }
        boards++;
      }
      for (const run of layout.perimeterLayout?.runs ?? []) {
        const metres = run.reduce((sum: number, [a, b]: number[][]) => sum + Math.hypot(b[0] - a[0], b[2] - a[2]), 0);
        expect(metres, `${name}: a rail on its own`).toBeGreaterThan(8.9);
      }
      const rock = layout.worldColliders.filter((c) => c.kind === COLLIDER_KIND.BOULDER && c.tag !== "rock_wall").map(boxOf);
      for (const c of layout.worldColliders) {
        if (c.kind !== COLLIDER_KIND.TREE_TRUNK) continue;
        if (rock.some((q) => Math.hypot(q.x - c.pos[0], q.z - c.pos[2]) < q.rad && pointGap(q, c.pos[0], c.pos[2]) === 0)) throw new Error(`${name}: a tree grows out of a boulder`);
      }
      rocks += rock.length;
    }
    expect(boards).toBeGreaterThan(0);
    expect(rocks).toBeGreaterThan(0);
  }, 600_000);

  it("lays no two camps out alike, and keeps the heavy things they bring loose, weighed and out of everybody's way", () => {
    // What each weighs, in kg: a car shoves a moped aside and hardly notices a bicycle
    const HEAVY: Record<string, [number, number]> = {
      moped: [80, 120], bike: [9, 16], telly: [12, 30], planter: [8, 25], tyres: [15, 30], hammock: [12, 30], firebowl: [12, 30], log: [15, 40],
    };
    for (const [name, bytes] of tracks) {
      const layout = buildWorldLayout(bytes)!, camps = layout.raceDaySites.rvCamps, problems: string[] = [], met = new Set<string>();
      expect(new Set(camps.map((c: any) => `${c.plan} ${c.mirror}`)).size, name).toBe(camps.length);
      const mirrored = camps.filter((c: any) => c.mirror < 0).length;
      if (camps.length > 3) expect(Math.min(mirrored, camps.length - mirrored), name).toBeGreaterThanOrEqual(1);
      for (const camp of camps) {
        const own = layout.items.filter((q) => q.owner === `camp:${camp.id}`), st = camp.stations;
        const cloths = own.filter((q) => q.tag === "awning").map(boxOf), tents = own.filter((q) => q.tag === "small_tent").map(boxOf);
        const people = [st.cook, st.helper, st.server, st.host, ...st.queue, ...st.chairs, ...st.tables.flatMap((t: any) => t.seats)].map((q: any) => q.pos);
        const own2 = own.filter((q) => HEAVY[q.tag]);
        if (own2.length < 3) problems.push(`camp ${camp.id} has brought only ${own2.length} things`);
        for (const it of own2) {
          const c = layout.worldColliders[it.colliderId - 1], b = boxOf(it), what = `${it.tag} ${it.index} of camp ${camp.id}`, [lo, hi] = HEAVY[it.tag];
          met.add(it.tag);
          if (c.kind !== COLLIDER_KIND.MOVABLE || !(c.breakSpeed! >= 0.8)) problems.push(`${what} is not loose`);
          if (!(c.mass! >= lo && c.mass! <= hi)) problems.push(`${what} weighs ${c.mass} kg`);
          if (layout.land?.nearPath(it.pos[0], it.pos[2], 1.6 + b.rad)) problems.push(`${what} stands on a service road`);
          if (tents.some((t) => boxGap(b, t) < 0)) problems.push(`${what} stands in a tent`);
          for (const t of cloths) {
            // A set may stand under the cloth, never in the curtains at its ends; nothing else goes under it
            const along = Math.abs((b.x - t.x) * t.ax + (b.z - t.z) * t.az);
            if (boxGap(b, t) < 0 && !(it.tag === "telly" && along + b.hx < t.hx)) problems.push(`${what} stands in an awning`);
          }
          if (people.some((p: number[]) => pointGap(b, p[0], p[2]) < 0.45)) problems.push(`${what} is in somebody's place`);
          for (let k = 0; k <= 10; k++) {
            const at = (j: number) => st.cook.pos[j] + (st.host.pos[j] - st.cook.pos[j]) * (k / 10);
            if (pointGap(b, at(0), at(2)) < 0.7) { problems.push(`${what} is in the kitchen`); break; }
          }
        }
      }
      for (const tag of ["moped", "bike", "tyres", "firebowl"]) if (camps.length > 5 && !met.has(tag)) problems.push(`no ${tag} on the whole circuit`);
      expect(problems, name).toEqual([]);
    }
  }, 600_000);

  it("builds stand fronts from loose panels before a rigid block, and the same list every time", () => {
    for (const [name, bytes] of everything) {
      const layout = buildWorldLayout(bytes)!;
      expect(layout.worldColliders.length, name).toBeLessThanOrEqual(MAX_WORLD_COLLIDERS);
      for (const sd of layout.standDefs) {
        const block = layout.worldColliders[sd.blockId - 1];
        expect(block.kind, name).toBe(COLLIDER_KIND.CONCRETE_WALL);
        expect(sd.panelIds.length, name).toBe(Math.max(2, Math.round((sd.L + 0.3) / 6)));
        const dir = [sd.sh[0] * sd.out, sd.sh[2] * sd.out];
        const back = (c: WorldCollider) => (c.pos[0] - sd.base[0]) * dir[0] + (c.pos[2] - sd.base[2]) * dir[1];
        expect(back(block) - block.half[2], name).toBeCloseTo(1.5, 3);
        let along = -Infinity;
        for (const id of sd.panelIds) {
          const panel = layout.worldColliders[id - 1];
          expect(panel.tag, name).toBe("stand_panel");
          expect(panel.kind, name).toBe(COLLIDER_KIND.MOVABLE);
          expect(panel.mass, name).toBeGreaterThanOrEqual(3500);
          expect(panel.mass, name).toBeLessThanOrEqual(4500);
          expect(panel.breakSpeed, name).toBeGreaterThanOrEqual(18);
          expect(panel.half[0], name).toBeGreaterThan(2);
          expect(back(panel) + panel.half[2], name).toBeCloseTo(0, 3);
          expect(panel.pos[1] + panel.half[1], name).toBeCloseTo(sd.base[1] + 1.75, 3);
          // left to right along rightAlong = (fwdOut.z, 0, -fwdOut.x)
          const at = (panel.pos[0] - sd.base[0]) * dir[1] - (panel.pos[2] - sd.base[2]) * dir[0];
          expect(at, name).toBeGreaterThan(along);
          along = at;
        }
      }
      // A second build from a copy of the bytes at another offset gives the very same world
      const moved = new Uint8Array(bytes.length + 8);
      moved.set(bytes, 8);
      const again = buildWorldLayout(moved.subarray(8))!;
      expect(again.worldColliders, name).toEqual(layout.worldColliders);
      expect(again.items, name).toEqual(layout.items);
      expect(again.raceDaySites, name).toEqual(layout.raceDaySites);
      expect(again.railCrowds, name).toEqual(layout.railCrowds);
      expect(again.banks, name).toEqual(layout.banks);
    }
  }, 600_000);
});

describe("Race-day spectators, trackside venues & driveable pit lane", () => {
  it("opens clear pit throats and populates walking spectators, RV camps, fan plaza, Jumbotrons & Medical bay on all procedural tracks", () => {
    const smoothRe = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;

    for (const [_name, relPath] of CIRCUITS) {
      const bytes = loadAsset(relPath);
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const layout = buildWorldLayout(bytes)!;
      expect(layout.pitLane).toBeTruthy();
      expect(layout.pitLane.boxes.length).toBeGreaterThanOrEqual(4);
      expect(layout.pitLane.playerBox?.number).toBe(27);

      // 1. Zero worldColliders may obstruct any pit entry, working lane, or pit exit waypoint!
      for (const wp of layout.pitLane.waypoints) {
        for (const c of layout.worldColliders) {
          const dx = wp[0] - c.pos[0];
          const dz = wp[2] - c.pos[2];
          const cy = Math.cos(c.yaw);
          const sy = Math.sin(c.yaw);
          const lx = dx * cy - dz * sy;
          const lz = dx * sy + dz * cy;
          const blocked = Math.abs(lx) < c.half[0] + 1.05 && Math.abs(lz) < c.half[2] + 1.05;
          expect(blocked).toBe(false);
        }
      }

      // 2. Full race-day venue coverage across every circuit/biome
      expect(layout.raceDaySites.fanZones.length).toBeGreaterThanOrEqual(1);
      expect(layout.raceDaySites.rvCamps.length).toBeGreaterThanOrEqual(3);
      expect(layout.raceDaySites.jumbotrons.length).toBeGreaterThanOrEqual(1);
      expect(layout.raceDaySites.medicalBay).toBeTruthy();

      // 3. Build 3D ambience & verify zero PointLights, finite InstancedMesh bounds, and shader hygiene
      const amb = buildAmbience(track);
      expect(amb.userData.pitLane).toBeTruthy();
      expect(amb.userData.raceDaySites).toBeTruthy();
      expect(typeof amb.userData.setPitBoxState).toBe("function");

      let pointLights = 0;
      amb.traverse((o: any) => {
        if (o.isPointLight) pointLights++;
        if (o.isInstancedMesh && o.count > 0) {
          expect(o.boundingSphere).not.toBeNull();
          expect(Number.isFinite(o.boundingSphere.radius) && o.boundingSphere.radius > 0).toBe(true);
        }
      });
      expect(pointLights).toBe(0);

      // Walking pedestrians exist OUTSIDE Spectators LOD and have valid ApexPedestrianWalk2026_v1 shader
      const peds = amb.getObjectByName("Pedestrians");
      expect(peds).toBeTruthy();
      expect(peds.userData.walkerCount).toBeGreaterThan(80);
      const pedShirt = peds.getObjectByName("Walking fans shirts");
      expect(pedShirt?.isInstancedMesh).toBe(true);
      expect(pedShirt.material.customProgramCacheKey?.()).toBe("ApexPedestrianWalk2026_v1");

      const pedShader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, any> } = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      pedShirt.material.onBeforeCompile(pedShader);
      expect(pedShader.vertexShader).toContain("apexEvalPedestrian");
      expect(pedShader.vertexShader).toContain("stepRise");
      expect(pedShader.uniforms.uWindTime).toBeDefined();
      expect(pedShader.uniforms.uCarPos).toBeDefined();
      expect(pedShader.uniforms.uCrowdCheer).toBeDefined();
      for (const m of pedShader.vertexShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      // Upgraded in-stand spectators include organic seat-to-stand rising wave & neighbor chat
      const specLod = amb.getObjectByName("Spectators");
      const nearTorso = specLod.levels[0].object.children.find((c: any) => c.name?.startsWith("Crowd torso pose"));
      const crowdShader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, any> } = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      nearTorso.material.onBeforeCompile(crowdShader);
      expect(crowdShader.vertexShader).toContain("seatRise");
      expect(crowdShader.vertexShader).toContain("chatWindow");
      expect(crowdShader.vertexShader).toContain("uCrowdFlagPhase");
      expect(crowdShader.vertexShader).toContain("flagAction");
      expect(crowdShader.uniforms.uCrowdFlagPhase).toBeDefined();
      expect(crowdShader.uniforms.uFlagMode).toBeDefined();
      for (const m of crowdShader.vertexShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      // Verify CPU-integrated phase advances monotonically slower on yellow caution vs checkered celebration
      const phaseU = crowdShader.uniforms.uCrowdFlagPhase;
      amb.userData.updateAmbience(10.0, 0, [0, 0, 0]);
      amb.userData.setFlagMode(2); // yellow caution
      amb.userData.setCrowdCheer(0.1);
      const p0 = phaseU.value;
      amb.userData.updateAmbience(10.04, 0, [0, 0, 0]);
      const dYellow = phaseU.value - p0;
      amb.userData.setFlagMode(3); // checkered celebration
      amb.userData.setCrowdCheer(1.0);
      const p1 = phaseU.value;
      amb.userData.updateAmbience(10.08, 0, [0, 0, 0]);
      const dCheckered = phaseU.value - p1;
      expect(dYellow).toBeGreaterThan(0);
      expect(dCheckered).toBeGreaterThan(dYellow * 2.5);
      amb.userData.setFlagMode(0);

      // Race-day trackside venues & pit lane visuals present (including seamless spline-locked throats!)
      expect(amb.getObjectByName("Pit lane asphalt")).toBeTruthy();
      const entryThroat = amb.getObjectByName("Pit entry throat");
      const exitThroat = amb.getObjectByName("Pit exit throat");
      expect(entryThroat).toBeTruthy();
      expect(exitThroat).toBeTruthy();
      for (const throat of [amb.getObjectByName("Pit lane asphalt"), entryThroat, exitThroat]) {
        const pos = throat.geometry.getAttribute("position");
        const nrm = throat.geometry.getAttribute("normal");
        expect(pos.count).toBeGreaterThan(100);
        let avgNy = 0;
        for (let k = 0; k < pos.count; k++) {
          expect(Number.isFinite(pos.getX(k))).toBe(true);
          expect(Number.isFinite(pos.getY(k))).toBe(true);
          expect(Number.isFinite(pos.getZ(k))).toBe(true);
          avgNy += nrm.getY(k);
        }
        expect(avgNy / pos.count).toBeGreaterThan(0.5);
      }
      const post = amb.userData.layout.items.find((it: any) => it.tag === "pit_bollard");
      const mark = amb.getObjectByName("Pit entry bollard");
      const coll = amb.userData.layout.worldColliders.find((c: any) => c.id === post.colliderId);
      expect(mark.position.toArray()).toEqual(post.pos);
      expect(mark.position.x).toBeCloseTo(coll.pos[0], 4);
      expect(mark.position.z).toBeCloseTo(coll.pos[2], 4);
      expect(amb.userData.movables.has(post.colliderId)).toBe(true);
      amb.updateMatrixWorld(true);
      const drain = amb.getObjectByName("Pit lane drainage grate");
      expect(drain.position.z).toBeCloseTo(-4.42 + amb.userData.pitLane.wallShift);
      for (const m of [drain, ...["entry", "exit"].map(end =>
        amb.getObjectByName("Pit " + end + " gantry").getObjectByName("Pit speed line"))]) {
        const a = m.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) {
          const p = new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld);
          const lift = p.y - amb.userData.layout.sampleGroundHeight(p.x, p.z);
          expect(lift).toBeGreaterThan(.011);
          expect(lift).toBeLessThan(.021);
        }
      }
      expect(amb.getObjectByName("Pit entry gantry")).toBeTruthy();
      expect(amb.getObjectByName("Pit exit gantry")).toBeTruthy();
      expect(amb.getObjectByName("Pit box 27 pad")).toBeTruthy();

      // Hyper-realistic pit complex, catch-fence, telemetry command stands, gantry traffic lights & Box #27 crew/equipment
      const pitBuilding = amb.getObjectByName("Team garages and race control");
      expect(pitBuilding).toBeTruthy();
      const pitDetailMesh = pitBuilding.getObjectByName("Service apron, shop equipment and team personnel");
      expect(pitDetailMesh?.isMesh).toBe(true);
      expect(pitDetailMesh.geometry.attributes.position.count).toBeGreaterThan(2500);
      // Mathematically verify 100% CLEAR DRIVEABLE PIT CORRIDOR (z in (-4.35, -0.95), y in (0.08, 2.24 m)):
      // ZERO ground props, booms, hanging light pods, wheel guns, or command stands may intrude into car headroom!
      const detPos = pitDetailMesh.geometry.attributes.position;
      for (let vi = 0; vi < detPos.count; vi++) {
        const py = detPos.getY(vi);
        const pz = detPos.getZ(vi);
        expect(Number.isFinite(py) && Number.isFinite(pz)).toBe(true);
        const inDriveCorridor = pz > -4.35 && pz < -0.95 && py > 0.08 && py < 2.24;
        expect(inDriveCorridor).toBe(false);
      }

      const epoxyFloor = pitBuilding.getObjectByName("Pit garage epoxy floor");
      expect(epoxyFloor?.isMesh).toBe(true);
      expect(epoxyFloor.material.roughness).toBeLessThan(0.35);

      const pitCatchFence = pitBuilding.getObjectByName("Pit wall catch fence");
      expect(pitCatchFence?.isMesh).toBe(true);
      // The wire covers a worked-out share of every pixel (trackside-steel.js): blended in, not cut out of a sheet
      expect(pitCatchFence.material.customProgramCacheKey()).toContain("TracksideFence");
      expect(pitCatchFence.material.transparent).toBe(true);
      expect(pitCatchFence.material.depthWrite).toBe(false);
      expect(pitCatchFence.material.alphaTest).toBeGreaterThan(0);
      expect(pitCatchFence.geometry.attributes.position.count).toBeGreaterThan(24);

      expect(pitBuilding.getObjectByName("Pit lane drainage grate")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit telemetry command screens")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit overhead LED diffusers")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit gantry release lights green")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit gantry release lights red")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit tire warmer displays")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("VIP glass balcony balustrade")?.isMesh).toBe(true);

      const entryGantry = amb.getObjectByName("Pit entry gantry");
      expect(entryGantry.getObjectByName("Pit entry gantry lattice truss")?.isMesh).toBe(true);
      expect(entryGantry.getObjectByName("Pit entry speed radar")).toBeTruthy();

      const exitGantry = amb.getObjectByName("Pit exit gantry");
      expect(exitGantry.getObjectByName("Pit exit gantry lattice truss")?.isMesh).toBe(true);
      const exitLights = exitGantry.getObjectByName("Pit exit traffic lights");
      expect(exitLights).toBeTruthy();
      expect(exitLights.children.length).toBeGreaterThanOrEqual(4);
      const pitSignal = amb.userData.raceDayWorld;
      const lens = (rgb: number) => exitLights.children.find((c: any) => c.material?.emissive?.getHex() === rgb).material;
      const blue = lens(0x1c94ff), green = lens(0x22ff58);
      const open = green.emissiveIntensity;
      expect(open).toBeGreaterThan(0);
      expect(blue.emissiveIntensity).toBe(0);
      pitSignal.setPitExitWarning(true, 0);
      const peak = blue.emissiveIntensity;
      expect(peak).toBeGreaterThan(2);
      pitSignal.setPitExitWarning(true, 1 / 3);
      expect(blue.emissiveIntensity).toBeLessThan(peak / 4);
      expect(green.emissiveIntensity).toBe(open);
      pitSignal.setPitExitWarning(false, 0);
      expect(blue.emissiveIntensity).toBe(0);
      expect(green.emissiveIntensity).toBe(open);

      const box27Crew = amb.getObjectByName("Pit box 27 crew");
      expect(box27Crew).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit box 27 tire warmers")).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit box 27 quick-lift jack")).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit box 27 nitrogen cage")).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit lollipop arm")).toBeTruthy();

      // Verify Box #27 GPU-animated pit crew shader compiles with strict smoothstep(a < b) & zero material.needsUpdate
      let crewSuitMat: any = null;
      box27Crew.traverse((o: any) => {
        if (o.isMesh && o.material?.customProgramCacheKey?.() === "ApexPitCrewSuit2026_v1") {
          crewSuitMat = o.material;
        }
      });
      expect(crewSuitMat).toBeTruthy();
      const crewShader = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      crewSuitMat.onBeforeCompile(crewShader);
      expect(crewShader.vertexShader).toContain("uPitBox");
      for (const m of crewShader.vertexShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      const crewSuitVersionBefore = crewSuitMat.version;

      expect(amb.getObjectByName("RV motorhomes")).toBeTruthy();
      expect(amb.getObjectByName("RV camp flags")).toBeTruthy();
      expect(amb.getObjectByName("RV BBQ smoke")).toBeTruthy();
      expect(amb.getObjectByName("Fan zone plaza")).toBeTruthy();
      const jumbotron = amb.getObjectByName("Trackside LED Jumbotron");
      expect(jumbotron).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron concrete footings")).toBeTruthy();
      // Every footing is inside the collider, the one under the ladder tower too
      jumbotron.updateWorldMatrix(true, true);
      const footings: any = jumbotron.getObjectByName("Jumbotron concrete footings");
      const gap = (c: any) => Math.hypot(c.pos[0] - jumbotron.position.x, c.pos[2] - jumbotron.position.z);
      const solid = (amb.userData.layout.worldColliders as any[]).filter((c) => c.tag === "jumbotron").sort((p, q) => gap(p) - gap(q))[0];
      const corner = new THREE.Vector3(), cos = Math.cos(solid.yaw), sin = Math.sin(solid.yaw);
      for (let v = 0; v < footings.geometry.attributes.position.count; v++) {
        corner.fromBufferAttribute(footings.geometry.attributes.position, v).applyMatrix4(footings.matrixWorld);
        const dx = corner.x - solid.pos[0], dz = corner.z - solid.pos[2];
        expect(Math.abs(dx * cos - dz * sin)).toBeLessThan(solid.half[0] + 0.35);
        expect(Math.abs(dx * sin + dz * cos)).toBeLessThan(solid.half[2] + 0.35);
      }
      expect(jumbotron.getObjectByName("Jumbotron galvanized lattice truss")).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron LED housing bezel")).toBeTruthy();
      const jumboScreen = jumbotron.getObjectByName("Jumbotron SMD LED screen");
      expect(jumboScreen).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron rear modular cabinets")).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron aviation beacons")).toBeTruthy();
      expect(amb.getObjectByName("Medical & Safety Car bay")).toBeTruthy();

      // Outdoor SMD LED shader (Jumbotron & Timing Tower) compiles cleanly with strict smoothstep(a < b)
      expect(jumboScreen.material.customProgramCacheKey?.()).toBe("ApexOutdoorSmdLed2026_v1_jumbotron");
      const ledShader = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      jumboScreen.material.onBeforeCompile(ledShader);
      expect(ledShader.fragmentShader).toContain("uLedGrid");
      expect(ledShader.fragmentShader).toContain("uCabGrid");
      expect(ledShader.fragmentShader).toContain("uNitRange");
      for (const m of ledShader.fragmentShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      // Live info-board telemetry updates run cleanly across AI Race, Time Trial, Wet & Night with ZERO material.needsUpdate
      expect(typeof amb.userData.updateInfoBoards).toBe("function");
      const ledVersionBefore = jumboScreen.material.version;
      amb.userData.updateInfoBoards({
        mode: "ai_race",
        venue: amb.userData.venue,
        lap: 2,
        totalLaps: 3,
        flagMode: 0,
        wet: false,
        weatherKey: "midday",
        speedUnit: "km/h",
        liveSpeedKmh: 285,
        speedTrapKmh: 318,
        bestMs: 78420,
        lastMs: 79150,
        optimalMs: 77900,
        sectorBests: [24100, 28600, 25200],
        sectorStates: [4, 3, 1],
        standings: [
          { pos: 1, code: "BRE", hexCss: "#e83428", gapSec: 0, isPlayer: false },
          { pos: 2, code: "ERI", hexCss: "#2d8cf0", gapSec: 0.4, isPlayer: true },
        ],
        boardEntries: [],
        carPos: [track.center[0][0], track.center[0][1], track.center[0][2]],
        ghostPos: null,
        aiDots: [{ pos: track.center[5], hexCss: "#e83428", code: "BRE" }],
        playerCode: "ERI",
        playerHexCss: "#2d8cf0",
        playerRank: null,
        timeSec: 12.5,
      }, true);
      amb.userData.updateInfoBoards({
        mode: "trial",
        venue: amb.userData.venue,
        lap: 1,
        totalLaps: 1,
        flagMode: 1,
        wet: true,
        weatherKey: "wet",
        speedUnit: "mph",
        liveSpeedKmh: 240,
        speedTrapKmh: 295,
        bestMs: 82100,
        lastMs: 82400,
        optimalMs: 81500,
        sectorBests: [25000, 30000, 26500],
        sectorStates: [3, 2, 1],
        standings: null,
        boardEntries: [{ name: "ALEX", ms: 81200 }, { name: "ERI", ms: 82100 }],
        carPos: [track.center[10][0], track.center[10][1], track.center[10][2]],
        ghostPos: track.center[12],
        aiDots: null,
        playerCode: "ERI",
        playerHexCss: "#e83428",
        playerRank: 2,
        timeSec: 14.0,
      }, true);
      expect(jumboScreen.material.version).toBe(ledVersionBefore);

      // Pit lollipop state transition works cleanly with zero material.needsUpdate
      amb.userData.setPitBoxState(true, true, false);
      amb.userData.setPitBoxState(true, false, true);
      amb.userData.setPitBoxState(false, false, false);
      expect(crewSuitMat.version).toBe(crewSuitVersionBefore);
    }
  }, 240_000);

  it("shows another row of motorhomes in every camp, and a reset puts back what a car wrecked, with a collider or without", () => {
    const bytes = loadAsset("../../assets/tracks/gp/track.bin");
    const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const amb = buildAmbience(track), ud = amb.userData, W = ud.raceDayWorld, layout = ud.layout;
    const rows = layout.raceDaySites.rvCamps.map((c: any) => c.coaches.map((q: any) => W.coachLooks.get(q.item).kind).join(" "));
    expect(rows.length).toBeGreaterThan(4);
    expect(new Set(rows).size, rows.join(" | ")).toBe(rows.length);

    // Detail follows what the lens shows, except in the mirrors
    const lod = [...W.venues.values()].map((v: any) => v.lod).find((l: any) => l?.levels.length > 2), look = (dist: number, fov: number, mirror = false) => {
      const cam = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 4000);
      cam.position.set(dist, 0, 0).add(new THREE.Vector3().setFromMatrixPosition(lod.matrixWorld)); cam.updateMatrixWorld(true);
      if (mirror) cam.layers.disable(0);
      lod.update(cam);
      expect(cam.zoom).toBe(1);
      return lod.getCurrentLevel();
    };
    amb.updateMatrixWorld(true);
    const edge = lod.levels[1].distance;
    expect([look(edge * 0.8, 62), look(edge * 1.5, 62), look(edge * 1.5, 24), look(edge * 1.5, 24, true), look(edge * 3.5, 8)]).toEqual([0, 1, 0, 1, 1]);

    const rowsOf = () => [...W.venues.values()].map((v: any) => Array.from(v.data as Float32Array));
    const before = rowsOf(), D = ud.destructibleWorld;
    // Under a canopy or over a beanbag: things without a collider give way to the car itself
    let t = 1;
    const soft = W.loose.filter((_: any, k: number) => k % 5 === 0).slice(0, 6);
    expect(soft.length).toBeGreaterThan(3);
    for (const l of soft) {
      for (let k = -8; k <= 8; k++) ud.updateAmbience(t += 1 / 60, 0, [l.p.x + k * 0.25, l.p.y + 0.4, l.p.z]);
    }
    expect(soft.filter((l: any) => l.broken).length).toBeGreaterThan(3);
    // and the heavy ones are carried off by the physics
    const heavy = ["moped", "bike", "tyres", "firebowl", "log", "telly", "planter", "hammock", "paddling_pool"].map((tag) => layout.items.find((q: any) => q.tag === tag)).filter(Boolean);
    expect(heavy.length).toBe(9);
    for (const it of heavy) {
      const c = layout.worldColliders[it.colliderId - 1];
      expect(D.breakObject(it.colliderId, c.pos, [9, 0, 3]), it.tag).toBeTruthy();
      D.setObjectPose(it.colliderId, [c.pos[0] + 4, c.pos[1] + 0.3, c.pos[2] + 1], [0.5, 0.5, 0.5, 0.5]);
    }
    for (let k = 0; k < 30; k++) ud.updateAmbience(t += 1 / 30, 0, [0, -900, 0]);
    expect(rowsOf()).not.toEqual(before);
    D.resetDestructibles();
    expect(W.loose.filter((l: any) => l.broken).length).toBe(0);
    expect(rowsOf()).toEqual(before);
  }, 120_000);

  it("repairs chassis damage, restores 85 C slicks, and enforces 80 km/h pit speed limiter in real sim.wasm", async () => {
    const simBytes = loadAsset("../../assets/practice/ar01.wasm");
    const trackBytes = loadAsset("../../assets/tracks/week-902651/track.bin");
    const WasmModuleCtor = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
    const simModule = new WasmModuleCtor(simBytes);
    const layout = buildWorldLayout(trackBytes)!;
    const pitLane = layout.pitLane;
    expect(pitLane).toBeTruthy();

    const sim = await Sim.instantiate(simModule);
    sim.loadTrack(trackBytes, false);
    sim.registerColliders(layout.worldColliders);

    // Grid placement resets the vehicle, so apply damage *after* placing it.
    const box = pitLane.playerBox;
    sim.setGridPose(box.pos[0], box.pos[1] + 0.90, box.pos[2], pitLane.yaw);
    sim.setPitSurface(1);
    for (let k = 0; k < 120; ++k) sim.step(0, 0, 65535, 0);
    sim.applyCarContact(box.pos[0], box.pos[1] + .8, box.pos[2], 0.85, 0, 1.4, 24.0, 0.72);
    sim.step(0, 0, 65535, 0);
    expect(sim.damage(0)).toBeGreaterThan(0.15);

    let startedSvc = 0;
    let completedSvc = 0;
    const pitMgr = new PitLaneManager(pitLane, {
      serviceEnabled: true,
      onServiceStart: () => { startedSvc++; },
      onServiceComplete: () => { completedSvc++; },
    });

    let st = sim.state();

    // First step inside Box #27 while stopped triggers servicing + smooth pit asphalt surface flag
    let snap = pitMgr.step(0.01, st, sim);
    expect(snap.state).toBe("servicing");
    expect(snap.onPitAsphalt).toBe(true);
    expect(snap.limiterActive).toBe(true);
    expect(startedSvc).toBe(1);

    // Hold inputs during service: PitLaneManager forces throttle=0, brake=1
    const rawHeld = pitMgr.filterInputs({ steer: 0, throttle: 1, brake: 0 }, st.speed);
    expect(rawHeld.throttle).toBe(0);
    expect(rawHeld.brake).toBe(1);

    // Advance the kernel as well as the service clock. Frozen poses hide a
    // launch if the initial chassis position is below the suspension rest height.
    let drift = 0;
    for (let k = 0; k < Math.ceil(PIT_SERVICE_DURATION_SEC * 400) + 2 && !completedSvc; k++) {
      sim.step(0, 0, 65535, 0);
      st = sim.state();
      drift = Math.max(drift, Math.hypot(st.pos[0] - box.pos[0], st.pos[2] - box.pos[2]));
      snap = pitMgr.step(1 / 400, st, sim);
    }
    expect(drift).toBeLessThan(.15);
    expect(st.speed).toBeLessThan(.15);
    expect(completedSvc).toBe(1);
    expect(snap.state).toBe("released");
    expect(snap.pitVisits).toBe(1);

    // Verify real WASM physics state: damage == 0, partFlags == 0, fresh warm 85 C slicks!
    sim.step(0, 0, 0, 0);
    expect(sim.damage(0)).toBe(0);
    expect(sim.partFlags()).toBe(0);
    for (let w = 0; w < 4; w++) {
      expect(sim.tireTemp(w)).toBeGreaterThanOrEqual(80);
      expect(sim.tireTemp(w)).toBeLessThanOrEqual(90);
      expect(sim.tireCore(w)).toBeGreaterThanOrEqual(78);
    }

    // 3. Pit speed limiter smoothly restricts throttle above 80 km/h (22.22 m/s)
    const overRaw = pitMgr.filterInputs({ steer: 0, throttle: 1.0, brake: 0 }, 26.0);
    expect(overRaw.throttle).toBe(0);
    expect(overRaw.brake).toBeGreaterThan(0.2);

    // 4. Driving back onto track past Pit Exit releases limiter & clears pit surface flag
    const cTrack = layout.pitLane.exitPts[layout.pitLane.exitPts.length - 1];
    const farTrackPos = [cTrack[0] + pitLane.th0[0] * 35, cTrack[1], cTrack[2] + pitLane.th0[2] * 35];
    snap = pitMgr.step(0.05, { pos: farTrackPos, speed: 30 }, sim);
    expect(snap.state).toBe("track");
    expect(snap.limiterActive).toBe(false);
    expect(pitMgr.lastSurfaceSent).toBe(0);
  }, 20_000);

  it("routes heavily damaged AI rivals into pitLane at <=80 km/h, repairs damage, and rejoins cleanly", () => {
    const trackBytes = loadAsset("../../assets/tracks/week-902651/track.bin");
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const layout = buildWorldLayout(trackBytes)!;
    const aiRace = new AIRaceManager(track, {
      sampleGroundHeight: layout.sampleGroundHeight,
      pitLane: layout.pitLane,
    });
    const grid = buildLocalFallbackGrid({ gridSize: 6, skillMode: "pro" });
    aiRace.setupRace(
      grid,
      { gridSize: 6, laps: 3, placementMode: "choose", chosenSlot: 1 },
      { wet: false },
    );
    aiRace.goGreen();

    // Place rival #0 right ahead of pit entry with severe damage (0.65)
    const rival = aiRace.cars[0];
    const entryS = aiRace.geom.cumS[layout.pitLane.entryTrackIdx % aiRace.geom.S];
    rival.s = (entryS - 4 + aiRace.geom.totalLen) % aiRace.geom.totalLen;
    rival.v = 24;
    rival.damage = 0.65;

    const fakePlayer = { pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], speed: 0 };
    let sawEntering = false;
    let sawPitting = false;
    let sawExiting = false, mergeSpeed = 0;
    let rejoinedTrack = false;

    for (let step = 0; step < 900; step++) {
      aiRace.stepPhysics(0.02, null, fakePlayer, false);
      if (rival.pitPhase === "entering") sawEntering = true;
      if (rival.pitPhase === "pitting") sawPitting = true;
      if (rival.pitPhase === "exiting") {
        sawExiting = true;
        if (rival.pitPrevAlong <= layout.pitLane.limitOutAlong) {
          expect(rival.v).toBeLessThanOrEqual(layout.pitLane.speedLimitMps + 1e-4);
        } else mergeSpeed = Math.max(mergeSpeed, rival.v);
      }
      if (sawExiting && rival.pitPhase === "track") {
        rejoinedTrack = true;
        break;
      }
    }

    expect(sawEntering).toBe(true);
    expect(sawPitting).toBe(true);
    expect(sawExiting).toBe(true);
    expect(mergeSpeed).toBeGreaterThan(layout.pitLane.speedLimitMps + 2);
    expect(rejoinedTrack).toBe(true);
    expect(rival.damage).toBe(0);
  });

  it("provides a two-lane FIA pit complex with a parallel passing lane on gp, club, and week-902651", () => {
    for (const [name, relPath] of CIRCUITS) {
      const layout = buildWorldLayout(loadAsset(relPath))!;
      const pl = layout.pitLane!;
      expect(pl, name).toBeTruthy();
      expect(pl.wallShift, `${name} wallShift`).toBeLessThanOrEqual(-2.4);
      const laneSep = Math.abs(pl.boxZ - pl.laneZ);
      expect(laneSep, `${name} lane separation`).toBeGreaterThanOrEqual(2.8);
      // 1.90 m car width -> >= 0.90 m clear passing gap (at full -3.6 shift, laneSep is 4.10 m -> 2.20 m clear gap)
      expect(laneSep - 1.9, `${name} clear passing gap`).toBeGreaterThanOrEqual(0.9);
      if (pl.wallShift === -3.6) {
        expect(laneSep, `${name} full FIA lane separation`).toBeCloseTo(4.1, 3);
      }
      expect(pl.laneHalfWidth, `${name} laneHalfWidth`).toBeGreaterThanOrEqual(3.5);
    }
  });
});
