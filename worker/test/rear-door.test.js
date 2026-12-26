import { describe, expect, it } from "vitest";
import { RescueDirector, _test } from "../public/js/rescue.js";

// The barrier is just beyond the rear door. A person can stand at the
// sill but their last step past the open door would land inside the rail.
function scene(kind, side, yaw) {
  const v = { kind, x: 13, z: -5, side, yaw, state: _test.V_PARKED,
    spec: { W: 1.9, L: 5 }, pivots: {}, doors: new Float32Array(4) };
  for (let door = 0; door < 4; door++)
    v.pivots[5 + door] = [door & 1 ? -.9 : .9, 0, door >= 2 ? -.04 : 1];
  const director = Object.assign(Object.create(RescueDirector.prototype), {
    crew: [], space: { wrecks: [] }, vehicles: [v],
    plan: { hit(x, z, margin) {
      const dx = x - v.x, dz = z - v.z;
      const u = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
      const w = Math.sin(yaw) * dx + Math.cos(yaw) * dz;
      return side * u > 2.02 - margin && w < -.95 + margin;
    } },
    _claim() { const c = {}; this.crew.push(c); return c; },
    _sit() {}, riders: { give() {} },
  });
  const sc = { jobs: [], vehicles: [] };
  sc.vehicles[_test.VEH_KIND.indexOf(kind)] = v;
  return { v, director, sc, front: side > 0 ? 0 : 1 };
}

describe.each(["firePickup", "medicalCar"])("%s rear door clearance", kind => {
  it.each([[1, 0], [-1, .78], [1, -2.39]])("checks the landing on side %i with heading %f", (side, yaw) => {
    const { director, sc, v, front } = scene(kind, side, yaw);
    expect(director._doorFree(v, front)).toBe(true);
    expect(director._doorFree(v, front + 2)).toBe(false);
    for (let i = 0; i < 3; i++) director._board(sc, v, i, i);
    expect(director.crew.map(c => c.door)).toEqual([front, front ^ 1, (front ^ 1) + 2]);
  });

  it("returns a displaced rider through the actual free door", () => {
    const { director, v } = scene(kind, 1, 1.2);
    const c = { veh: v, door: 0 };
    v.guest = 1;
    director.crew.push(c);
    director._seat(c);
    expect(c.door).toBe(1);
  });

  it("offers a driver the rear seat with a clear walk to it", () => {
    const { director, v, sc } = scene(kind, 1, .5);
    expect(director._rideFor(sc)).toBe(v);
    expect(director._rideSide).toBe(1);
  });
});
