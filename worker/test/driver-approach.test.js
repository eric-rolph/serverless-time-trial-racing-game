import { expect, it } from "vitest";
import { DriverScene } from "../public/js/driver-scene.js";
import { carDistance } from "../public/js/crew-space.js";

// GP #23. Approaching diagonally from behind put the end of the last
// step through a rear tyre even though the driver's hips remained clear.
it.each([1, -1])("approaches a seated driver between the wheels from side %i", (side) => {
  const scene = new DriverScene({ seed: 6 });
  const yaw = 0.8, c = Math.cos(yaw), s = Math.sin(yaw);
  const quat = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
  const place = (x, z) => ({ x: x * c + z * s, y: 0.3, z: z * c - x * s });
  scene.begin(0, { carIndex: 1, pos: place(side * 8, -5), quat, condition: "ok" });
  scene.begin(1, { carIndex: 2, pos: place(0, 0), quat, condition: "trapped" });
  const [walker, seated] = scene.actors, start = place(side * 4.52, -4.12);
  seated.it = null;
  walker.m.place(start.x, start.z, yaw - side * 0.8);
  Object.assign(walker.st, { seated: false, out: true, clearOfCar: true });
  walker.it = walker.askOther();
  const parts = new Float64Array(16 * 7);
  let nearest = Infinity;
  for (let frame = 0; frame < 900 && walker.it; ++frame) {
    scene.update(1 / 60);
    scene.capsules(0, parts);
    for (const foot of [9, 15]) for (const end of [0, 3]) {
      const k = 7 * foot + end, x = parts[k], z = parts[k + 2];
      nearest = Math.min(nearest, carDistance(x * c - z * s, parts[k + 1] - 0.3, z * c + x * s) - parts[7 * foot + 6]);
    }
  }
  expect(seated.asks === walker).toBe(true);
  expect(nearest).toBeGreaterThan(0);
  expect((walker.m.x * c - walker.m.z * s) * side).toBeGreaterThan(1.45);
  expect(Math.abs(walker.m.z * c + walker.m.x * s)).toBeLessThan(0.55);
});
