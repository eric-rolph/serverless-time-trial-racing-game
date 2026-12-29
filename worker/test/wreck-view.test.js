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

// A second trace clears the top wire, then drops nearly three metres from the sidepod.
const landing = [
  [0, -29.98, 1.87, -15.61], [1, -29.98, 1.87, -15.61],
  [2, -29.99, 2.21, -16.18], [3, -29.94, 2.55, -16.32],
  [4, -29.72, 2.65, -16.30], [5, -29.67, 2.77, -16.37],
  [6, -29.36, 2.89, -16.32], [6.5, -29.40, 2.92, -16.35],
  [7, -28.83, 2.78, -16.18], [7.25, -28.60, 2.43, -15.98],
  [7.44, -28.44, 1.72, -15.78], [7.55, -28.35, 1.18, -15.70],
  [7.65, -28.26, .53, -15.64], [7.72, -28.19, .08, -15.61],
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
  it.each([
    ["climb", 36, climb], ["climb", 120, climb], ["jump", 36, landing], ["jump", 120, landing],
  ])("keeps the helmet in the picture throughout the %s at %i Hz", (phase, hz, trace) => {
    const { head, cam, view, sc, stage } = scene();
    if (phase === "jump") {
      Object.assign(sc.pos, { x: -29.99, y: 1.38, z: -15.54 });
      sc.yaw = Math.PI / 2;
      stage.rescue.wreckPose[0].quat = { x: -.0041, y: -.9744, z: .225, w: .001 };
      cam.position.set(-23.39, 3.03, -15.59);
    }
    const projected = new Vector3();
    let extent = 0;
    for (let tick = 0, j = 1; tick / hz <= trace.at(-1)[0]; tick++) {
      const t = tick / hz;
      while (t > trace[j][0]) j++;
      const a = trace[j - 1], b = trace[j], u = (t - a[0]) / (b[0] - a[0]);
      for (let i = 0; i < 3; i++) head[i] = a[i + 1] + u * (b[i + 1] - a[i + 1]);
      if (phase === "jump" && t > 6.5) sc.drv.phase = "jump";
      view.camera(cam, 1 / hz);
      // Fix the starting shot to the side view beside the steps. Later framing is live.
      if (phase === "jump" && tick === 0) {
        Object.assign(view.eye, { x: -23.39, y: 3.03, z: -15.59 });
        view.t = 4;
      }
      cam.updateMatrixWorld();
      projected.fromArray(head).project(cam);
      extent = Math.max(extent, Math.abs(projected.x), Math.abs(projected.y));
    }
    expect(view.kind).toBe("cockpit");
    expect(extent).toBeLessThan(.84);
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
