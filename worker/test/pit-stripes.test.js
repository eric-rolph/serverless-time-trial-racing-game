import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { Raycaster, Vector3 } from "../public/vendor/three.module.js";
import { buildPitLaneVisuals } from "../public/js/race-day-world.js";
import { buildWorldLayout, parseTrackBytes, previewPitSide } from "../public/js/world-colliders.js";

afterEach(() => vi.unstubAllGlobals());

// Compare the actual two triangle meshes, independent of the height sampler.
// The PIT stencils on the main straight are outside these station ranges.
it.each([
  ["club", -1], ["rot-916938", -1], ["rot-916938", 1],
  ...["sweep", "taper"].flatMap(exit => [
    ["circuit1", 1, { entry: "dogleg", exit }],
    ["rot-916937", 1, { entry: "taper", exit }],
    ["week-902649", -1, { entry: "parallel", exit }],
  ]),
])("keeps both %s pit stripes above the pavement on side %s (case %#)", (name, side, profiles) => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  const bytes = readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url));
  const layout = (profiles || side === 1) ? previewPitSide(bytes, side, profiles) : buildWorldLayout(bytes);
  const lane = layout.pitLane;
  expect(lane.sideOut).toBe(side);
  if (profiles) expect([lane.entry.name, lane.exit.name]).toEqual([profiles.entry, profiles.exit]);
  const root = buildPitLaneVisuals(layout, null, null, null, parseTrackBytes(bytes));
  root.updateMatrixWorld(true);
  const marks = root.getObjectByName("Pit entry and exit markings");
  const pos = marks.geometry.attributes.position;
  const ray = new Raycaster(), p = new Vector3(), v = new Vector3();
  ray.ray.direction.set(0, -1, 0);
  for (const end of ["entry", "exit"]) {
    const rows = lane[end].sections, mesh = root.getObjectByName("Pit " + end + " throat");
    let samples = 0, min = Infinity, max = -Infinity;
    const measure = () => {
      ray.ray.origin.copy(p);
      ray.ray.origin.y += 1;
      const deck = ray.intersectObject(mesh, false)[0]?.point.y;
      min = Math.min(min, p.y - deck);
      max = Math.max(max, p.y - deck);
    };
    for (let i = 0; i < pos.count; i += 3) {
      p.set(0, 0, 0);
      for (let k = 0; k < 3; k++) p.add(v.fromBufferAttribute(pos, i + k));
      p.multiplyScalar(1 / 3);
      const along = (p.x - lane.base[0]) * lane.th0[0] + (p.z - lane.base[2]) * lane.th0[2];
      if (along < rows[0].along || along > rows.at(-1).along) continue;
      measure();
      // A crease can meet the long diagonal between the two centroids.
      // Each six-vertex stripe quad shares this edge.
      if (i % 6 === 0) {
        p.fromBufferAttribute(pos, i + 1).lerp(v.fromBufferAttribute(pos, i + 2), .5);
        measure();
      }
      samples++;
    }
    expect(samples, end).toBeGreaterThan(500);
    expect.soft(min, end).toBeGreaterThan(0.001);
    expect.soft(max, end).toBeLessThan(0.03);
  }
}, 15_000);
