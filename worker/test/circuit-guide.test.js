import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { circuitGuide, parseTrack, surfaceGuide } from "../public/js/track.js";

function loadCircuit(name) {
  const path = new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url);
  return parseTrack(Uint8Array.from(readFileSync(path)).buffer);
}

function distanceToEntry({ distance, length }, { start, index, fraction }) {
  const station = distance[index] + fraction * (distance[index + 1] - distance[index]);
  return (length + distance[start] - station) % length;
}

describe("circuit guide", () => {
  // Metres left from Road.line[] after native road_load at 8779a91
  // (Box3D 540ea38, FP contraction off). Include an entry, apex, exit,
  // chicane and a braking approach spanning the timing line.
  it.each([
    ["rot-916938", 107, 2.46276546, { 107: 1.04698741, 153: -2.04554176, 167: -5.71549988, 189: 1.78151083 }],
    ["rot-916936", 129, -2.54154158, { 129: -1.08961856, 175: 1.74887013, 189: 5.94255590, 213: 3.21949387 }],
    ["rot-916937", 52, -1.97854817, { 52: -0.74032462, 99: 1.76329827, 112: 5.04921150, 149: -0.86669439 }],
    ["week-902651", 601, -1.47381639, { 601: -0.63195008, 109: -1.35614395, 119: -5.00978708, 136: 4.40126801 }],
    ["dev3", 376, 2.48887181, { 376: 1.43813217, 0: 1.88924980, 1: 2.31254935, 43: -1.43548334 }],
  ])("matches the native groove on %s without moving the pilot or brake cues", (name, i, pilot, samples) => {
    const track = loadCircuit(name), driver = circuitGuide(track), surface = surfaceGuide(track);
    expect(driver.lineOff[i]).toBeCloseTo(pilot, 5);
    for (const [station, metres] of Object.entries(samples)) {
      expect(surface.lineOff[station]).toBeCloseTo(metres, 5);
    }
    expect(surface.turns).toEqual(driver.turns);
    expect(surface.boards).toEqual(driver.boards);
    expect(surface.brake).toEqual(driver.brake);
  });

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
