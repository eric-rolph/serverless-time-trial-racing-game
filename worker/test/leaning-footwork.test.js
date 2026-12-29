import { expect, it } from "vitest";
import { Gait } from "../public/js/gait.js";

// The rescue helper leans against the cockpit. A stance that repeatedly
// lifts and returns the same foot can show zero sliding while planted.
it("keeps both feet down on a bank until the helper actually moves", () => {
  const P = new Float64Array(20);
  const HL = 11, KL = 12, HR = 13, KR = 14, BOB = 15, HA = 17;
  P[0] = 0.87;
  P[HL] = -0.24; P[HR] = -0.22;
  P[KL] = P[KR] = 0.03; P[HA] = 0.10;
  const leg = i => 0.40 * Math.cos(P[i]) + 0.45 * Math.cos(P[i] - P[i + 1]);
  const hips = 0.05 + Math.max(leg(HL), leg(HR)) * Math.cos(P[HA]);
  for (const hz of [24, 25, 30, 45, 48, 60, 72]) for (const slope of [-0.19, -0.14, 0, 0.14, 0.19]) {
    const ground = { under: (x, z) => 0.04 * x + slope * z };
    const g = new Gait(0.33);
    g.brace = true; g.loose = false;
    const tick = z => {
      g.clock(0, z, 0, 0.95, 1 / hz);
      g.home(P, HL, KL, HR, KR, HA, BOB);
      g.solve(ground.under(0, z), hips, ground);
      return g.U[0] >= 0 || g.U[1] >= 0;
    };
    let swings = 0;
    for (let k = 0; k < hz * 4; ++k) if (tick(0)) swings++;
    expect(swings, `stationary at ${hz} Hz on ${slope}`).toBe(0);
    for (let k = 1; k <= hz; ++k) if (tick(-0.24 * k / hz)) swings++;
    expect(swings, `stepping back at ${hz} Hz on ${slope}`).toBeGreaterThan(0);
  }
});
