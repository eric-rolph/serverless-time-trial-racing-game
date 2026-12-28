import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PIT_APPROACHES, onPitApproach, planPitApproach } from "../public/js/pit-route.js";
import { buildWorldLayout, parseTrackBytes } from "../public/js/world-colliders.js";
import { PitLaneManager, computePitLossAndRejoin } from "../public/js/pit-lane.js";

function straight(length = 180, side = -1, step = 2.5) {
  const S = 900;
  const frame = i => ({ c: [(i > S / 2 ? i - S : i) * step, 0, 0], t: [1, 0, 0], side: [0, 0, -1] });
  const k = Array.from({ length: S }, (_, i) => Math.abs(frame(i).c[0]) > length ? .024 : 0);
  const placement = {
    base: [0, 0, -20.8 * side], fwdOut: [0, 0, -side], th0: [1, 0, 0],
    sideOut: side, wallShift: -3.6, pitL: 58.88,
  };
  return (dir, variant) => planPitApproach({ S, width: Array(S).fill(10) }, frame, k, placement, () => 0, dir, variant);
}

describe("independent pit approaches", () => {
  it("fits each profile on either side without folding or leaving an unpaved centre", () => {
    for (const side of [-1, 1]) for (const dir of [-1, 1]) {
      const plan = straight(180, side);
      const names = [];
      for (let i = 0; i < PIT_APPROACHES.length; i++) {
        const route = plan(dir, i), rows = route.sections;
        names.push(route.name);
        const [tip, mouth] = dir < 0 ? [rows[0], rows.at(-1)] : [rows.at(-1), rows[0]];
        expect(route.span).toBeGreaterThanOrEqual(PIT_APPROACHES[i].length - 1e-5);
        expect(tip.center).toBeCloseTo(-16.15);
        expect(mouth.center).toBeCloseTo(-6.25);
        expect(mouth.inner).toBeCloseTo(-9.38);
        expect(mouth.outer).toBeCloseTo(.55);
        for (let j = 1; j < rows.length; ++j) {
          const a = rows[j - 1], b = rows[j];
          expect(b.along).toBeGreaterThan(a.along);
          expect(b.rail - b.outer).toBeGreaterThan(1);
          expect(Math.abs(b.center - a.center) / (b.along - a.along)).toBeLessThan(.34);
          const s = (a.along + b.along) * .5;
          if (Math.abs(s - tip.along) > 14) expect(onPitApproach(route, s, (a.center + b.center) * .5)).toBe(true);
          expect(onPitApproach(route, s, -16.3)).toBe(false);
        }
        if (route.name === "parallel") {
          const mid = rows[Math.floor(rows.length / 2)];
          expect(mid.center).toBeCloseTo(rows[Math.floor(rows.length / 2) - 1].center, 6);
          expect(mid.inner).toBeGreaterThan(-15);
        }
        if (route.name === "dogleg") expect(Math.max(...rows.map(r => r.center))).toBeGreaterThan(-4.1);
      }
      expect(new Set(names).size).toBe(4);
    }
  });

  it("shortens before a bend, handles different sample pitches and rejects an impossible fit", () => {
    for (const pitch of [1.5, 2.5, 3]) {
      const place = straight(94, -1, pitch)(-1, 3);
      expect(place.name).toBe("sweep");
      expect(Math.abs(place.sections[0].along)).toBeLessThan(85);
    }
    expect(straight(180, -1, .2)(1, 3)).toBeNull();
  });

  it.each(["gp", "club", "week-902651"])("keeps the racing line out of the pits and applies the limit at the two lines on %s", name => {
    const track = parseTrackBytes(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));
    const layout = buildWorldLayout(track), lane = layout.pitLane;
    const pit = new PitLaneManager(lane, { serviceEnabled: true });
    const complete = pit.computePitLossAndRejoin(1500, 4000, 52, [], 3).pitLossSec;
    const limited = computePitLossAndRejoin(1500, 4000, 52, [], 3, { ...lane, entry: null, exit: null }).pitLossSec;
    expect(complete).toBeLessThan(limited);
    expect(complete).toBeGreaterThan(3);
    expect(complete).toBeCloseTo(computePitLossAndRejoin(1500, 4000, 52, [], 3, lane).pitLossSec, 9);
    const at = (along, z = lane.laneZ) => lane.base.map((v, i) => v + along * lane.th0[i] + z * lane.fwdOut[i]);
    for (const p of track.center) expect(pit.project(p).onPitAsphalt).toBe(false);
    expect(pit.project(lane.entryPts[Math.floor(lane.entryPts.length / 2)]).approaching).toBe(true);
    for (const [pos, active] of [[lane.limitInAlong - .1, false], [lane.limitInAlong + .1, true],
      [lane.limitOutAlong - .1, true], [lane.limitOutAlong + .1, false]]) {
      const s = pit.step(1 / 400, { pos: at(pos), speed: 20 });
      expect(s.limiterActive).toBe(active);
      expect(s.onPitAsphalt).toBe(true);
    }
    expect(pit.project(at(lane.exit.sections.at(-1).along + 1)).onPitAsphalt).toBe(false);
  });
});
