import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "../public/vendor/three.module.js";
import { BONES } from "../public/js/driver-figure.js";
import { WreckView } from "../public/js/wreck-view.js";

// Helmet positions and tilted wreck from the GP stand escape, in world metres.
// A clear sightline to the car alone can leave the driver's head above frame.
const climb = [
  [0, -29.30, .13, -14.84],
  [2.24, -29.05, .50, -15.22],
  [3.96, -28.90, .93, -15.30],
  [5.82, -28.90, 1.19, -15.31],
  [8.21, -28.57, 1.18, -15.72],
  [10.29, -27.54, .60, -16.25],
  [11.50, -26.33, .08, -16.02],
];

function scene() {
  const head = climb[0].slice(1);
  const actor = { m: { body: { pos: { [BONES.head]: head } } } };
  const sc = {
    index: 0, t: 22, on: true, byPlayer: true, begun: true, vehicles: [],
    drv: { phase: "wheel on the nose", seated: false, out: false },
    pos: { x: -29.1457, y: -.3173, z: -14.6613 }, gy: -1.2264, yaw: 2.08,
  };
  sc.P = sc.pos;
  const rescue = {
    scenes: [sc], crew: [], vehicles: [], ground: () => sc.gy,
    drivers: { actors: [actor] },
    wreckPose: [{ active: true, quat: { x: .1259, y: -.8371, z: .2168, w: -.4863 } }],
  };
  const stage = {
    rescue, lamp: {}, crowd: { _actors: [] }, sight: () => 1,
    _toppled: () => false, _inTree: () => false, _vanBefore: () => false,
    _leaves: () => false, _crosses: () => false, _covered: () => 0,
    foreground: { cover: () => 0, sample() {} },
  };
  const cam = new PerspectiveCamera(45, 1.6, .1, 1000);
  cam.position.set(-23.9341, .7236, -15.5081);
  return { stage, head, cam, sc, view: new WreckView(stage) };
}

describe("driver leaving a tilted car", () => {
  it.each([36, 120])("keeps the helmet in the picture throughout the climb at %i Hz", hz => {
    const { head, cam, view } = scene();
    const projected = new Vector3();
    let extent = 0;
    for (let tick = 0, j = 1; tick / hz <= climb.at(-1)[0]; tick++) {
      const t = tick / hz;
      while (t > climb[j][0]) j++;
      const a = climb[j - 1], b = climb[j], u = (t - a[0]) / (b[0] - a[0]);
      for (let i = 0; i < 3; i++) head[i] = a[i + 1] + u * (b[i + 1] - a[i + 1]);
      view.camera(cam, 1 / hz);
      cam.updateMatrixWorld();
      projected.fromArray(head).project(cam);
      extent = Math.max(extent, Math.abs(projected.x), Math.abs(projected.y));
    }
    expect(view.kind).toBe("cockpit");
    expect(extent).toBeLessThan(.90);
  });

  it("rejects a sightline blocked at the helmet and clears that check on restart", () => {
    const { sc, view, stage, head } = scene();
    stage.sight = (x, y, z, a, b, c) => a === head[0] && b === head[1] && c === head[2] ? 0 : 1;
    view._subject(sc);
    const free = () => view._free(-23, 1, -15, { tall: 2.7 });
    expect(free()).toBe(0);
    view.reset();
    view._subject(null, sc.pos);
    expect(free()).toBe(1);
  });
});
