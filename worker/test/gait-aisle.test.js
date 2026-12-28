import { expect, it } from "vitest";
import { Gait } from "../public/js/gait.js";

// A level concourse meets a grandstand aisle. Ease round the turn at
// the top, descend six rows, and repeat the same walk uphill. Sample
// the pelvis actually used to pose the upper body, including the hips'
// response to both planted legs.
function crossAisle(hz, uphill, seed) {
  const g = new Gait(seed);
  const pose = [0.03, 0.06, 0.03, 0.06, 0, 0];
  const ground = { under: (x,z) => 3 - Math.min(5, Math.max(z, 0)) * (0.49 / 1.06) };
  const dt = 1 / hz;
  let lastY, lastPhase, vertical = 0, rate = 0, misses = 0;
  let x = 0, z = uphill ? 5.9 : -0.9;
  for (let j = 0; j < 7.1 * hz; j++) {
    const yaw = (uphill ? Math.PI : 0) + 1.24 * Math.min(1, Math.max(0, -z / 0.74));
    const speed = 0.96;
    x += speed * dt * Math.sin(yaw);
    z += speed * dt * Math.cos(yaw);
    const y = ground.under(x, z);
    g.clock(x, z, yaw, 1, dt);
    g.home(pose, 0, 1, 2, 3, 4, 5);
    g.solve(y, 0.05 + 0.85 * Math.cos(0.03), ground);
    const c = Math.cos(yaw + g.turn), s = Math.sin(yaw + g.turn);
    const cr = Math.cos(g.roll), sr = Math.sin(g.roll);
    const hips = y + g.up;
    const frame = [
      c * cr, sr, -s * cr, -c * sr, cr, s * sr, s, 0, c,
      x + Math.cos(yaw) * g.dx, hips, z - Math.sin(yaw) * g.dx,
    ];
    g.legs(frame, 0, pose, 0, 1, 2, 3, 4);
    if (j > 0.45 * hz) {
      vertical = Math.max(vertical, Math.abs(hips - lastY) * hz);
      rate = Math.max(rate, Math.abs(g.ph - lastPhase) * hz);
      misses = g.miss;
    }
    lastY = hips;
    lastPhase = g.ph;
  }
  return { vertical, rate, misses, z };
}

it.each([24, 30, 60, 72, 120, 144])("keeps the aisle walker supported through the landing and turn at %i Hz", (hz) => {
  for (const uphill of [false, true]) {
    for (const seed of [0.1, 0.3, 0.57, 0.7, 0.9]) {
      const { vertical, rate, misses, z } = crossAisle(hz, uphill, seed);
      expect(uphill ? -z : z - 5).toBeGreaterThan(0);
      expect(vertical).toBeLessThan(1.50);
      expect(rate).toBeLessThan(2.2);
      expect(misses).toBe(0);
    }
  }
});
