import { describe, expect, it } from "vitest";
import { carry, GAIT_N, RUNNING, runOf, WAYS, wayOf } from "../public/js/human-gait.js";

const O = new Float64Array(GAIT_N), DEG = 180 / Math.PI;
const over = (run, v, way, ran, f) => { const all = []; for (let k = 0; k < 100; k++) { carry(O, 0.4, 3 + k / 100, run, v, way, ran); all.push(f(O)); } return all; };
const span = (a) => Math.max(...a) - Math.min(...a), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

describe("how people carry themselves on foot", () => {
  it("runners bend their elbows past a right angle and swing behind the body, walkers let them hang", () => {
    for (let r = 0; r < RUNNING; r++) {
      expect(mean(over(1, 3, 0, r, (o) => o[15] + o[7])) * DEG).toBeGreaterThan(90);
      expect(mean(over(1, 3, 0, r, (o) => o[13] + o[5])) * DEG).toBeLessThan(-10);
    }
    for (let w = 0; w < WAYS; w++) expect(mean(over(0, 1.3, w, 0, (o) => o[15] + o[7])) * DEG).toBeLessThan(50);
  });
  it("arms go against the legs: the left one is behind where the left foot lands, and ahead half a stride later", () => {
    for (let w = 0; w < WAYS; w++) { carry(O, 0.4, 5, 0, 1.3, w, 0); const l = O[5], r = O[9]; carry(O, 0.4, 5.5, 0, 1.3, w, 0); expect(l).toBeLessThan(O[5]); expect(r).toBeGreaterThan(O[9]); }
  });
  it("people differ, and nobody swings both arms alike", () => {
    const seen = new Set(), ran = new Set(); for (let k = 0; k < 300; k++) { seen.add(wayOf(k / 300)); ran.add(runOf(k / 300)); }
    expect(seen.size).toBe(WAYS); expect(ran.size).toBe(RUNNING);
    let uneven = 0; for (let w = 0; w < WAYS; w++) { const l = span(over(0, 1.3, w, 0, (o) => o[5])), r = span(over(0, 1.3, w, 0, (o) => o[9])); if (Math.abs(l - r) > 0.1 * Math.max(l, r)) uneven++; }
    expect(uneven).toBeGreaterThan(WAYS / 2);
  });
  it("turned left for right is the same person in a mirror", () => {
    const P = new Float64Array(GAIT_N); carry(P, 0.4, 7.2, 0, 1.3, 2, 0); const back = P[0], turned = P[2]; carry(O, 0.4, 7.7, 0, 1.3, 3, 0);
    expect(O[0]).toBeCloseTo(back, 9); expect(O[2]).toBeCloseTo(-turned, 9); expect(O[17]).toBeCloseTo(P[13], 9);
  });
  it("runs on without a jump from stride to stride and from a walk into a run", () => {
    const was = new Float64Array(GAIT_N); carry(was, 0.7, 0, 0, 1);
    for (let k = 1; k < 1200; k++) { const t = k / 120, run = Math.min(1, Math.max(0, t - 5)); carry(O, 0.7, t * 1.2, run, 1 + 2 * run); for (let c = 0; c < 13; c++) expect(Math.abs(O[c] + (c > 4 ? O[c + 8] : 0) - was[c] - (c > 4 ? was[c + 8] : 0)) * 120).toBeLessThan(11); was.set(O); }
  });
  it("slower is smaller, and the head turns back against the shoulders", () => {
    for (let w = 0; w < WAYS; w++) {
      expect(span(over(0, 0.5, w, 0, (o) => o[5]))).toBeLessThan(0.75 * span(over(0, 1.3, w, 0, (o) => o[5])));
      expect(span(over(0, 1.3, w, 0, (o) => o[2] + o[4]))).toBeLessThan(span(over(0, 1.3, w, 0, (o) => o[2])));
    }
  });
});
