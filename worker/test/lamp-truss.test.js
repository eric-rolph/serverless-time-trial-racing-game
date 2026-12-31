import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { buildWorldLayout, parseTrackBytes } from "../public/js/world-colliders.js";
import { Lighting, WORLD_ATMO } from "../public/js/lighting.js";
import { buildTruss, planTruss, TRUSS, TRUSS_LAMP } from "../public/js/lamp-truss.js";

// The light of a street circuit: a truss with a lamp every four metres behind the first barrier of one side.

// A circuit of the repo is turned into a street circuit here. Its barriers stand further from the road than the walls of
// a real one, so the row is allowed further out. STREET_TRACK names the track.bin of a real street circuit, tested as it is.
const real = process.env.STREET_TRACK;
const track = parseTrackBytes(new Uint8Array(readFileSync(real ?? new URL("../../assets/tracks/rot-916936/track.bin", import.meta.url))));
if (!real) track.ext = { v: 1, ...track.ext, character: "street", biome: "alpine" };
const layout = buildWorldLayout(track);
const solids = layout.worldColliders.concat(layout.city?.colliders ?? []);
const row = planTruss(track, { rails: layout.perimeterLayout?.railSpans ?? [], solids, free: (x, z, r) => layout.clearOfBuildings(x, z, r), near: real ? undefined : 16 });

describe("lamp truss of a street circuit", () => {
  it("follows the road as a row of lamps four metres apart, on pylons, ten metres up", () => {
    expect(row.length).toBeGreaterThan(200);
    let run = 0, sincePylon = 0;
    row.forEach((l, k) => {
      run++;
      if (l.pylon) sincePylon = 0; else sincePylon++;
      expect(sincePylon).toBeLessThan(TRUSS.pylon + 4); // a pylon that cannot stand moves along a lamp or two
      expect(Math.hypot(l.ax, l.ay, l.az)).toBeCloseTo(1, 5);
      expect(Math.abs(l.ax * l.tx + l.az * l.tz)).toBeLessThan(0.5); // it looks across the truss, at the road
      if (l.last) { expect(run).toBeGreaterThanOrEqual(4); expect(l.pylon).toBe(true); run = 0; return; }
      const next = row[k + 1];
      expect(Math.hypot(next.x - l.x, next.z - l.z)).toBeGreaterThan(TRUSS.every - 0.6);
      expect(Math.hypot(next.x - l.x, next.z - l.z)).toBeLessThan(TRUSS.every + 0.6);
    });
  });

  it("stands behind a barrier, off the road and in nothing solid", () => {
    const c = track.center;
    for (const l of row) {
      let best = Infinity, at = 0;
      for (let i = 0; i < c.length; i++) {
        const d = (c[i][0] - l.x) ** 2 + (c[i][2] - l.z) ** 2;
        if (d < best) { best = d; at = i; }
      }
      const off = Math.sqrt(best) - track.width[at] / 2;
      expect(off).toBeGreaterThan(1.5);
      expect(l.y - c[at][1]).toBeGreaterThan(TRUSS.height - 1.5);
      // towards the road means towards the road
      expect((c[at][0] - l.x) * l.tx + (c[at][2] - l.z) * l.tz).toBeGreaterThan(0);
      for (const q of solids) {
        if (!q.half || q.pos[1] + q.half[1] < l.y - 1.5) continue;
        const dx = l.x - q.pos[0], dz = l.z - q.pos[2], co = Math.cos(q.yaw || 0), si = Math.sin(q.yaw || 0);
        expect(Math.abs(dx * co - dz * si) < q.half[0] && Math.abs(dx * si + dz * co) < q.half[2]).toBe(false);
      }
    }
  });

  it("is drawn as three instanced meshes whose lamps the lighting finds like those on a fence", () => {
    const merge = (geos) => {
      const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g)), n = parts.reduce((s, g) => s + g.attributes.position.count, 0);
      const out = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
      let o = 0;
      for (const g of parts) { pos.set(g.attributes.position.array, o); nor.set(g.attributes.normal.array, o); o += g.attributes.position.count * 3; }
      out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      return out;
    };
    const [steel, panes, pylons] = buildTruss(row, new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial(), merge);
    expect([steel.name, panes.name, pylons.name]).toEqual(["Fence floodlight poles", "Fence floodlights", "Lamp truss pylons"]);
    expect(panes.count).toBe(row.length);
    expect(pylons.count).toBe(row.filter((l) => l.pylon).length);
    expect(panes.geometry.getAttribute("aLamp").count).toBe(row.length);
    expect(panes.userData.lampKit).toBe(TRUSS_LAMP);
    expect(steel.geometry.attributes.position.count / 3 * steel.count).toBeLessThan(60000); // triangles of the whole row
    // every lit face looks down and at the road
    const n = new THREE.Vector3().fromBufferAttribute(panes.geometry.getAttribute("normal"), 0), m = new THREE.Matrix4();
    row.forEach((l, k) => {
      panes.getMatrixAt(k, m);
      const w = n.clone().transformDirection(m);
      expect(w.y).toBeLessThan(-0.6);
      expect(w.x * l.tx + w.z * l.tz).toBeGreaterThan(0.2);
    });
  });

  it("lies on a wet road as streaks of the nearest lamps, bright enough to see, and hardly shows on a dry one", () => {
    const lamps = row.slice(0, 60).map((l) => ({ pos: new THREE.Vector3(l.x, l.y, l.z), color: new THREE.Color(1, 1, 1), level: 1, set: 1, ...TRUSS_LAMP }));
    const at = lamps[30].pos, streaks = (wetness) => {
      Lighting.prototype._lampGlints.call({ _poleLampPos: lamps, _qualityTier: 0, wetness }, at, null, 1);
      return WORLD_ATMO.uLampGlint.value.map((v) => v.w);
    };
    const dry = streaks(0), wet = streaks(1);
    expect(wet.filter((w) => w > 0.1).length).toBeGreaterThanOrEqual(3);
    expect(wet[0]).toBeGreaterThan(0.5);
    expect(dry[0]).toBeLessThan(0.3);
    for (const v of WORLD_ATMO.uLampGlint.value) v.set(0, -999, 0, 0);
  });
});
