import { describe, expect, it } from "vitest";
import { crestRoad, incidenceDeg } from "../../tools/aero-loads.mjs";
import { straightOval } from "../../tools/straight-oval.mjs";
import { parseTrack } from "../public/js/track.js";

describe("airflow and crest measurements", () => {
  it("separates nose angle from motion up or down a grade", () => {
    for (const sign of [-1, 1]) {
      const angle = sign * Math.PI / 15;
      const quat = [-Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];
      expect(incidenceDeg({ quat, linVel: [0, 0, 80] })).toBeCloseTo(sign * 12, 9);
      const climb = [0, 80 * Math.sin(angle), 80 * Math.cos(angle)];
      expect(incidenceDeg({ quat, linVel: climb })).toBeCloseTo(0, 9);
      expect(incidenceDeg({ quat: [0, 0, 0, 1], linVel: climb })).toBeCloseTo(-sign * 12, 9);
    }
    expect(incidenceDeg({ quat: [0, 0, 0, 1], linVel: [0, 0, 0] })).toBeNull();
  });

  it("keeps the same incidence when the car turns 90 degrees", () => {
    const angle = .15, s = Math.SQRT1_2 * Math.sin(angle / 2), c = Math.SQRT1_2 * Math.cos(angle / 2);
    expect(incidenceDeg({ quat: [-s, c, s, c], linVel: [70, 0, 0] })).toBeCloseTo(angle * 180 / Math.PI, 9);
  });

  it("preserves the flat road and joins each hill at zero height and slope", () => {
    const flat = straightOval(4500);
    expect(Buffer.from(crestRoad(0)).equals(flat)).toBe(true);
    const reference = parseTrack(flat.buffer);
    for (const span of [35, 100, 400]) {
      const hill = parseTrack(crestRoad(span).buffer);
      const peak = reference.center.findIndex(p => p[0] === 0 && p[2] === -450);
      expect(peak).toBeGreaterThan(0);
      expect(hill.center[peak][1]).toBeCloseTo(.114 * span * 2 / Math.PI, 4);
      for (const sign of [-1, 1]) {
        const end = peak + sign * span / 2.5;
        expect(hill.center[end]).toEqual(reference.center[end]);
        expect(hill.tangent[end][1]).toBeCloseTo(0, 9);
        expect(hill.up[end][2]).toBeCloseTo(0, 9);
        const mid = peak + sign * span / 5;
        const [, y, z] = hill.tangent[mid], [, uy, uz] = hill.up[mid];
        expect(y / z).toBeCloseTo(-sign * .114, 6);
        expect(y * uy + z * uz).toBeCloseTo(0, 8);
      }
    }
  });
});
