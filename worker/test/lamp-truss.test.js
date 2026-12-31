import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { buildWorldLayout, parseTrackBytes } from "../public/js/world-colliders.js";
import { Lighting, WORLD_ATMO, rowPieces } from "../public/js/lighting.js";
import { buildTruss, levelLamps, mastLights, planTruss, TRUSS, TRUSS_LAMP } from "../public/js/lamp-truss.js";

// The light of a street circuit: a truss with a lamp every four metres behind the first barrier of one side.

// A circuit of the repo is turned into a street circuit here. Its barriers stand further from the road than the walls of
// a real one, so the row is allowed further out. STREET_TRACK names the track.bin of a real street circuit, tested as it is
// (the first one of several with ; between them).
const real = process.env.STREET_TRACK?.split(";")[0];
const track = parseTrackBytes(new Uint8Array(readFileSync(real ?? new URL("../../assets/tracks/rot-916936/track.bin", import.meta.url))));
if (!real) track.ext = { v: 1, ...track.ext, character: "street", biome: "alpine" };
const layout = buildWorldLayout(track);
const solids = layout.worldColliders.concat(layout.city?.colliders ?? []);
const place = { rails: layout.perimeterLayout?.railSpans ?? [], solids, free: (x, z, r) => layout.clearOfBuildings(x, z, r), near: real ? undefined : 16 };
const row = planTruss(track, place), planned = row.length, gaps = levelLamps(track, row, mastLights(layout.mastSites, 29), place);

describe("lamp truss of a street circuit", () => {
  it("leaves no long stretch of the road without a lamp in sight", () => {
    const c = track.center, step = Math.hypot(c[1][0] - c[0][0], c[1][2] - c[0][2]);
    const near = c.map(([x, , z], i) => row.some((l) => Math.hypot(l.x - x, l.z - z) < 14 + track.width[i] / 2));
    expect(near.filter(Boolean).length / c.length).toBeGreaterThan(real ? 0.9 : 0.5); // the walls of a real street circuit carry it nearly all the way round
    if (!real) return;
    let run = 0, most = 0;
    for (let i = 0; i < c.length * 2; i++) { run = near[i % c.length] ? 0 : run + 1; most = Math.max(most, run); }
    expect(most * step).toBeLessThan(65); // how light it is there, night-ground.test.js measures
  });

  it("follows the road as a row of lamps four metres apart, on pylons, ten metres up", () => {
    expect(planned).toBeGreaterThan(200);
    let run = 0, sincePylon = 0;
    row.slice(0, planned).forEach((l, k) => {
      run++;
      if (l.pylon) sincePylon = 0; else sincePylon++;
      expect(sincePylon).toBeLessThan(TRUSS.pylon + 6); // a pylon that cannot stand moves along a lamp or two
      expect(Math.hypot(l.ax, l.ay, l.az)).toBeCloseTo(1, 5);
      expect(Math.abs(l.ax * l.tx + l.az * l.tz)).toBeLessThan(0.5); // it looks across the truss, at the road
      if (l.last) { expect(run).toBeGreaterThanOrEqual(4); expect(l.pylon).toBe(true); run = 0; return; }
      const next = row[k + 1];
      expect(Math.hypot(next.x - l.x, next.z - l.z)).toBeGreaterThan(TRUSS.every - 0.6);
      expect(Math.hypot(next.x - l.x, next.z - l.z)).toBeLessThan(TRUSS.every + 0.6);
    });
  });

  it("gets more lamps, each on a pole of its own, only where it would leave the road dark", () => {
    expect(row.length - planned).toBeLessThan(real ? 12 : 45);
    for (const l of row.slice(planned)) {
      expect([l.lone, l.pylon, l.last]).toEqual([true, true, true]);
      expect(l.power).toBeGreaterThan(TRUSS_LAMP.power);
    }
    expect(gaps.length).toBeLessThan(real ? 4 : 20); // light without a pole, where a house leaves no room
    // Taken away again, the light of what is left does not do
    if (row.length > planned) expect(levelLamps(track, row.slice(0, planned).map((l) => ({ ...l })), mastLights(layout.mastSites, 29), { ...place, poles: false }).length).toBeGreaterThan(gaps.length);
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
      expect(l.reach).toBeGreaterThan(off + track.width[at] * 0.5); // its light passes the middle of the road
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
    expect(steel.geometry.attributes.position.count / 3 * steel.count).toBeLessThan(80000); // triangles of the whole row, which runs nearly all the way round
    // a thousand pieces of thin steel are not drawn twice more in every frame, for the paint's reflections and the wet road's mirror
    for (const mesh of [steel, panes, pylons]) expect(mesh.userData.skipProbe).toBe(true);
    // every lit face looks down and at the road
    const n = new THREE.Vector3().fromBufferAttribute(panes.geometry.getAttribute("normal"), 0), m = new THREE.Matrix4();
    row.forEach((l, k) => {
      panes.getMatrixAt(k, m);
      const w = n.clone().transformDirection(m);
      expect(w.y).toBeLessThan(-0.6);
      expect(w.x * l.tx + w.z * l.tz).toBeGreaterThan(0.2);
    });
  });

  it("is known to the road and the lacquer as pieces that hold every lamp and bridge no gap", () => {
    const run = row.slice(0, planned), lamps = run.map((l) => ({ pos: new THREE.Vector3(l.x, l.y, l.z), color: new THREE.Color(1, 1, 1), level: 1, set: 1, row: true, ...TRUSS_LAMP }));
    const pieces = rowPieces(lamps, run.map((l) => l.last)), held = new Set();
    for (const q of pieces) {
      const from = lamps.indexOf(q.a), to = lamps.indexOf(q.b);
      expect(to - from).toBe(q.n);
      expect(q.last).toBe(row[to].last); // the lamp at the end of a run belongs to its own piece, every other one to the next
      expect(row.slice(from, to).some((l) => l.last)).toBe(false);
      for (let k = from; k <= to; k++) {
        held.add(k);
        // where the shader puts the lamp, on the straight line between both ends, one hangs
        const at = q.a.pos.clone().lerp(q.b.pos, (k - from) / q.n);
        expect(at.distanceTo(lamps[k].pos)).toBeLessThan(2);
      }
    }
    expect(held.size).toBe(lamps.length);
    // Ahead of the car the row is there at full strength, and a piece comes and goes with next to none
    const at = new THREE.Vector3(), light = { _poleLampPos: lamps, _rowPieces: pieces, _qualityTier: 0, wetness: 1 };
    let was = null;
    WORLD_ATMO.uNightDarken.value = 1;
    const from = run.findIndex((_, k) => run.slice(k, k + 41).length === 41 && !run.slice(k, k + 41).some((l) => l.last)); // forty lamps in one run
    for (let x = 0; x < 160; x++) {
      at.lerpVectors(lamps[from + (x >> 2)].pos, lamps[from + 1 + (x >> 2)].pos, (x & 3) / 4);
      Lighting.prototype._lampGlints.call(light, at, null, 1);
      const now = new Map(WORLD_ATMO.uLampRow.value.filter((v, k) => k % 2 === 0 && v.w > 0).map((v) => [v.x, v.w]));
      expect(Math.max(...now.values())).toBeGreaterThan(0.95);
      expect([...now.values()].filter((v) => v > 0.3).length).toBeGreaterThanOrEqual(4);
      if (was) {
        for (const [k, w] of now) if (!was.has(k)) expect(w).toBeLessThan(0.1);
        for (const [k, w] of was) if (!now.has(k)) expect(w).toBeLessThan(0.1);
      }
      was = now;
    }
    // A long lens sees lamps far away: those in its view come before nearer ones beside it and behind it, and their columns are as narrow in its picture as in any other
    const eye = new THREE.PerspectiveCamera(8, 16 / 9, 0.1, 3000), a = lamps[from].pos, b = lamps[from + 40].pos;
    eye.position.set(a.x * 2 - b.x, a.y, a.z * 2 - b.z); eye.lookAt(b); eye.updateMatrixWorld();
    Lighting.prototype._lampGlints.call(light, b, eye, 1);
    expect(WORLD_ATMO.uLampLens.value).toBeLessThan(0.2);
    const seen = WORLD_ATMO.uLampRow.value.filter((v, k) => k % 2 === 0 && v.w > 0.3).filter((v) => new THREE.Vector3(v.x, v.y, v.z).sub(eye.position).dot(eye.getWorldDirection(new THREE.Vector3())) > 0);
    expect(seen.length).toBeGreaterThanOrEqual(4);
    eye.fov = 60; eye.updateProjectionMatrix();
    Lighting.prototype._lampGlints.call(light, b, eye, 1);
    expect(WORLD_ATMO.uLampLens.value).toBe(1);
    // By day in the rain the lamps burn too, but the road shows the grey sky and not them
    WORLD_ATMO.uNightDarken.value = 0;
    Lighting.prototype._lampGlints.call(light, at, null, 1);
    expect(Math.max(...WORLD_ATMO.uLampRow.value.filter((_, k) => k % 2 === 0).map((v) => v.w))).toBe(0);
    WORLD_ATMO.uNightDarken.value = 1;
    // the low step mirrors no lamps
    Lighting.prototype._lampGlints.call({ _poleLampPos: lamps, _rowPieces: pieces, _qualityTier: 2, wetness: 1 }, at, null, 1);
    expect(Math.max(...WORLD_ATMO.uLampRow.value.filter((_, k) => k % 2 === 0).map((v) => v.w))).toBe(0);
    WORLD_ATMO.uNightDarken.value = 0;
    for (const v of WORLD_ATMO.uLampGlint.value) v.set(0, -999, 0, 0);
  });
});
