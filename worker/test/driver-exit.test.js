import { describe, expect, it } from "vitest";
import { probeExit, report } from "../../tools/driver-exit.mjs";

// Measure the posed limbs. The keys alone can be well separated while the
// interpolator has already started taking the load off the supporting foot.
describe("transferring weight from seat to sidepod", () => {
  for (const hz of [30, 48, 60]) {
    for (const fire of [false, true]) {
      it(`has a support and room to step at ${hz} Hz${fire ? " in a hurry" : ""}`, () => {
        const sides = new Set();
        for (const seed of [1, 2, 5, 6]) {
          const exit = probeExit(seed, hz, fire, seed >= 5);
          const r = report(exit);
          const crossing = exit.frames.filter(f => f.step === "over the halo");
          sides.add(exit.side);
          expect(exit.bare).toBe(seed >= 5);
          expect(exit.ground).toBeLessThan(fire ? 9 : 32);
          expect(crossing.length).toBeGreaterThan(hz);
          expect(r.unsupported).toBe(0);
          expect(r.lift).toBeLessThan(.01);
          expect(r.miss).toBeLessThan(.025);
          expect(Math.min(r.thigh, r.shin, r.boot, r.forearm)).toBeGreaterThan(-.015);
          expect(r.hips).toBeLessThan(3);
          expect(Math.max(r.ankle, r.knee, r.wrist, r.elbow)).toBeLessThan(6.8);
          const shortest = Math.min(...crossing.flatMap(f => f.legs.map(l =>
            Math.hypot(...l.ankle.map((x, i) => x - l.hip[i])))));
          expect(shortest).toBeGreaterThan(.23);
        }
        expect(sides).toEqual(new Set([-1, 1]));
      });
    }
  }
});
