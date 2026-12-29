import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addPitEntryPaint } from "../public/js/race-day-world.js";
import { buildWorldLayout, parseTrackBytes } from "../public/js/world-colliders.js";
import { PitLaneManager } from "../public/js/pit-lane.js";

function paint(track, layout) {
  const coords = [], points = [];
  addPitEntryPaint(coords, track, layout);
  for (let i = 0; i < coords.length; i += 3) points.push(coords.slice(i, i + 3));
  return points;
}

function straight(sideOut) {
  // Travel along +X. The driver's right is +Z. Stations straddle letter edges.
  const distance = [0, 3, 8, 12, 15, 19, 28, 33, 37, 51, 55, 57, 59, 62];
  const track = {
    tangent: distance.map(() => [1, 0, 0]), up: distance.map(() => [0, 1, 0]),
    center: distance.map(x => [x, 0, 0]), width: distance.map(() => 10),
  };
  const guide = { distance, lineOff: distance.map(() => 0) };
  const pitLane = { sideOut, entryTrackIdx: distance.length - 1, entry: { name: "sweep" } };
  return { track, layout: { pitLane, guide, kappa: distance.map(() => 0) } };
}

describe("advance pit entry markings", () => {
  it.each([-1, 1])("keeps PIT upright on side %i of an irregularly sampled road", side => {
    const { track, layout } = straight(side);
    const points = paint(track, layout);
    const right = -side * (5 - 1.55);
    for (const start of [13, 50.5]) {
      const mark = points.filter(([x]) => x >= start && x <= start + 8);
      expect(mark.length).toBeGreaterThan(0);
      // At the driver's end the P stem is furthest left. The T only
      // reaches its full width at the far end, even for a left-hand entry.
      const near = mark.filter(([x]) => x === start).map(p => p[2]);
      const top = mark.filter(([x]) => x === start + 8).map(p => p[2]);
      expect(Math.min(...near)).toBeCloseTo(right - 1.11);
      expect(Math.max(...near)).toBeLessThan(right + 1);
      expect(Math.max(...top)).toBeCloseTo(right + 1.11);
    }
  });

  it("drops only the advance mark before a bend and skips unsuitable entries", () => {
    const { track, layout } = straight(-1);
    layout.kappa[6] = -.015;
    const remaining = paint(track, layout);
    expect(remaining.length).toBeGreaterThan(0);
    expect(Math.min(...remaining.map(p => p[0]))).toBeCloseTo(50.5);
    layout.guide.lineOff[11] = -2;
    expect(paint(track, layout)).toEqual([]);
    layout.guide.lineOff[11] = 0;
    layout.pitLane.entry.name = "bend";
    expect(paint(track, layout)).toEqual([]);
    expect(paint(track, { pitLane: null })).toEqual([]);
  });

  it("follows the bank, road crown and changing width without covering the edge", () => {
    const { track, layout } = straight(-1);
    const sn = Math.sin(.1), cs = Math.cos(.1);
    track.up.fill([0, cs, sn]);
    track.width = track.center.map(([x]) => 10 + .04 * x);
    const points = paint(track, layout);
    expect(points.length).toBeGreaterThan(0);
    for (const [x, y, z] of points) {
      const half = 5 + .02 * x, right = z * cs - y * sn;
      const crown = .005 - .025 * (right / half) ** 2;
      expect(y * cs + z * sn - crown).toBeCloseTo(.014, 4);
      expect(half - right).toBeGreaterThanOrEqual(.4399);
      expect(right).toBeGreaterThan(2);
    }
  });

  it.each(["club", "gp", "week-902651", "rot-916938"])("stays on the approach side of the split on %s", name => {
    const track = parseTrackBytes(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));
    const layout = buildWorldLayout(track), lane = layout.pitLane;
    const pit = new PitLaneManager(lane, { serviceEnabled: true });
    const points = paint(track, layout);
    const distances = points.map(p => {
      const projected = pit.project(p);
      expect(projected.onPitAsphalt).toBe(false);
      return lane.entry.sections[0].along - projected.along;
    });
    expect(Math.min(...distances)).toBeCloseTo(3.5, 1);
    expect(Math.max(...distances)).toBeCloseTo(49, 1);
    expect(distances.every(d => d <= 11.55 || d >= 40.95)).toBe(true);
  });
});
