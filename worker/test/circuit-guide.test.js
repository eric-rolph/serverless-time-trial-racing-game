import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { circuitGuide, parseTrack } from "../public/js/track.js";

function loadCircuit(name) {
  const path = new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url);
  return parseTrack(Uint8Array.from(readFileSync(path)).buffer);
}

function distanceToEntry({ distance, length }, { start, index, fraction }) {
  const station = distance[index] + fraction * (distance[index + 1] - distance[index]);
  return (length + distance[start] - station) % length;
}

describe("circuit guide", () => {
  it.each([["club",1876.42,10],["gp",4158.56,11],["week-902651",3105.25,14]])(
    "includes sustained fast bends on %s without adding braking boards", (name, length, turns) => {
      const guide = circuitGuide(loadCircuit(name));
      expect(guide.length).toBeCloseTo(length, 1);
      expect(guide.turns).toHaveLength(turns);
      const fast = guide.turns.filter(t => t.peak < .01);
      expect(guide.boards.some(b => fast.some(t => t.start === b.start))).toBe(false);
    });

  it.each(["dev", "circuit1", "week-902651", "club", "gp"])("measures the 3D approach on %s", name => {
    const track = loadCircuit(name);
    const guide = circuitGuide(track);
    expect(guide.boards.length).toBeGreaterThan(0);
    for (const board of guide.boards) {
      expect([50, 100, 150]).toContain(board.meters);
      expect(board.fraction).toBeGreaterThanOrEqual(0);
      expect(board.fraction).toBeLessThanOrEqual(1);
      expect(distanceToEntry(guide, board)).toBeCloseTo(board.meters, 6);
    }
    expect(guide.lineOff.every((v, i) => Math.abs(v) <= track.width[i] / 2 - 1.549)).toBe(true);
    expect(guide.brake.every(v => v >= 0 && v <= 1)).toBe(true);
  });

  it("sets up outside a right-left chicane and never counts down across its first leg", () => {
    const guide = circuitGuide(loadCircuit("week-902651"));
    const [first, second] = guide.turns;
    expect(guide.length).toBeCloseTo(3105.2534, 2);
    expect([first.direction, second.direction]).toEqual([1, -1]);
    expect(guide.boards.filter(b => b.start === first.start).map(b => b.meters)).toEqual([50, 100, 150]);
    expect(guide.boards.some(b => b.start === second.start)).toBe(false);
    expect(guide.lineOff[first.start - 20]).toBeGreaterThan(0);
    expect(guide.lineOff[first.peakIdx]).toBeLessThan(0);
    expect(guide.lineOff[second.peakIdx]).toBeGreaterThan(0);
  });

  it("wraps an approach across the timing line without duplicating the corner", () => {
    const track = loadCircuit("week-902651");
    const offset = circuitGuide(track).turns[0].start - 5;
    for (const key of ["center", "tangent", "up", "width"]) {
      track[key] = track[key].slice(offset).concat(track[key].slice(0, offset));
    }
    const guide = circuitGuide(track);
    const approach = guide.boards.filter(b => b.start === 5);
    expect(approach).toHaveLength(3);
    for (const board of approach) {
      expect(board.index).toBeGreaterThan(board.start);
      expect(distanceToEntry(guide, board)).toBeCloseTo(board.meters, 6);
    }
  });
});
