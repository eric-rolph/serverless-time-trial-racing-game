import { describe, expect, it } from "vitest";
import { Group, PerspectiveCamera, Scene, Vector3, Vector4 } from "../public/vendor/three.module.js";
import { buildCar } from "../public/js/car.js";

// Exercise the actual glass, camera poses and scheduling without a GPU.
function rig() {
  const car = buildCar(), scene = new Scene(), view = new PerspectiveCamera(62, 16 / 9, 0.1, 2400);
  const pane = (side) => car.getObjectByName("AR-01 / " + side + " mirror");
  const wheel = new Group(), rival = new Group(), calls = [];
  wheel.userData.isPlayerWheel = true;
  rival.userData.isAICar = true;
  scene.add(car, wheel, rival);
  scene.userData.probeLayerReady = true;
  const viewport = new Vector4(12, 13, 610, 345), scissor = new Vector4(21, 22, 310, 222);
  const renderer = {
    domElement: { width: 1280, height: 720 },
    shadowMap: { autoUpdate: true, needsUpdate: true },
    target: null, toneMapping: 4, autoClear: false, scissorTest: true,
    getPixelRatio() { return 1.5; },
    getRenderTarget() { return this.target; },
    setRenderTarget(t) { this.target = t; },
    getViewport(v) { return v.copy(viewport); },
    setViewport(x, y, w, h) { if (x.isVector4) viewport.copy(x); else viewport.set(x, y, w, h); },
    getScissor(v) { return v.copy(scissor); },
    setScissor(x, y, w, h) { if (x.isVector4) scissor.copy(x); else scissor.set(x, y, w, h); },
    getScissorTest() { return this.scissorTest; },
    setScissorTest(test) { this.scissorTest = test; },
    render(s, camera) {
      expect(s.userData.apexMirrorPass).toBe(true);
      expect(wheel.visible).toBe(false);
      expect(rival.visible && rival.layers.test(camera.layers)).toBe(true);
      expect(camera.getWorldDirection(new Vector3()).z).toBeLessThan(-0.95);
      calls.push({ x: camera.position.x, width: this.target.width, height: this.target.height,
        aspect: camera.aspect, cropped: this.scissorTest, viewport: viewport.toArray().map((v) => Math.round(v * 1.5)) });
    },
  };
  function frame(timeSec, cameraMode, virtualMirror = false, angle = 62, glance = 0) {
    const { width, height } = renderer.domElement;
    view.aspect = width / height;
    view.fov = angle;
    view.updateProjectionMatrix();
    car.userData.placeCockpitEye(view, 0, 0, angle, null, 0, glance, 0, { calibrated: true });
    view.updateMatrixWorld();
    calls.length = 0;
    car.userData.updateTelemetry({ renderer, scene, timeSec, cameraMode, virtualMirror, mirrorCamera: view });
    return calls.slice();
  }
  return { car, scene, wheel, renderer, frame, pane, viewport, scissor };
}

describe("driver mirrors", () => {
  it("keeps stereo for visible wings but uses only one continuous panorama with the top mirror", () => {
    const { car, frame, pane } = rig();
    expect(frame(1, "chase")).toEqual([]);
    const first = frame(1, "cockpit");
    expect(first.map((c) => c.x)).toEqual([-0.62, 0.62]);
    expect(first.map((c) => c.viewport)).toEqual([[0, 0, 256, 128], [256, 0, 256, 128]]);
    expect(first.every((c) => c.cropped && c.aspect === 2)).toBe(true);
    const feed = car.userData.mirrorTexture;
    expect(car.userData.virtualMirrorTexture).toBeNull();
    expect(frame(1.02, "cockpit")).toHaveLength(1);
    expect(frame(1.04, "cockpit")).toHaveLength(1);
    const panorama = frame(1.04, "helmet", true);
    expect(panorama).toEqual([{ x: 0, aspect: 4, width: 512, height: 128, cropped: false, viewport: [0, 0, 512, 128] }]);
    expect(car.userData.virtualMirrorTexture).toBe(feed);
    for (const side of ["left", "right"]) expect(pane(side).material.map).toBe(feed);
    expect(frame(1.045, "helmet", true)).toHaveLength(0);
    expect(frame(1.045, "cockpit")).toHaveLength(2);
    expect(car.userData.virtualMirrorTexture).toBeNull();
    expect(frame(1.046, "tcam")).toHaveLength(0);
    expect(frame(1.046, "tcam", true).map((c) => c.x)).toEqual([0]);
  });

  it("spends no scene passes on offscreen glass and refreshes just the side revealed by a glance", () => {
    const { car, frame, pane } = rig();
    expect(frame(1, "cockpit", false, 29)).toEqual([]);
    expect(car.userData.mirrorTexture).toBeNull();
    expect(frame(1.1, "helmet", true, 29).map((c) => c.x)).toEqual([0]);
    expect(pane("left").material.map).not.toBe(car.userData.mirrorTexture);
    expect(frame(1.1, "helmet", false, 29, 0.64).map((c) => c.x)).toEqual([0.62]);
    expect(frame(1.1, "helmet", false, 29, -0.64).map((c) => c.x)).toEqual([-0.62]);
    expect(frame(1.1, "cockpit", false, 29, Math.PI)).toEqual([]);
  });

  it("paints small screens on demand, repaints across resizes and honours low detail at desktop width", () => {
    const { frame, car, renderer } = rig(), size = renderer.domElement;
    Object.assign(size, { width: 273, height: 590 });
    expect(frame(5, "cockpit")).toEqual([]);
    expect(frame(5, "cockpit", true)).toMatchObject([{ x: 0, width: 320, height: 80 }]);
    expect(frame(5.04, "cockpit", true)).toEqual([]);
    expect(frame(5.06, "cockpit", true)).toHaveLength(1);
    Object.assign(size, { width: 819, height: 460 });
    expect(frame(5.06, "helmet")).toMatchObject([{ x: 0, width: 320 }]);
    size.width = 820;
    expect(frame(5.06, "cockpit")).toHaveLength(2);
    size.width = 819;
    expect(frame(5.06, "chase", true)).toMatchObject([{ x: 0, width: 320 }]);
    size.width = 0;
    expect(frame(5.06, "chase", true)).toEqual([]);
    expect(car.userData.virtualMirrorTexture).toBeNull();
    Object.assign(size, { width: 1280, height: 720 });
    car.userData.mirrorEconomy = true;
    expect(frame(5.06, "cockpit")).toMatchObject([{ x: 0, width: 320 }]);
    car.userData.mirrorEconomy = false;
    expect(frame(5.06, "cockpit")).toHaveLength(2);
  });

  it("caps the number of scene passes at high refresh rates without starving either wing", () => {
    const { frame, car } = rig();
    const second = (t, virtual) => Array.from({ length: 120 }, (_, i) => frame(t + i / 120, "cockpit", virtual)).flat();
    const stereo = second(1, false);
    // One extra pass on entry, then alternate. Both panes receive the same attention.
    expect(stereo.length).toBeLessThanOrEqual(61);
    for (const x of [-0.62, 0.62]) expect(stereo.filter((c) => c.x === x).length).toBeGreaterThanOrEqual(29);
    const shared = second(2, true);
    expect(shared.length).toBeGreaterThanOrEqual(24);
    expect(shared.length).toBeLessThanOrEqual(30);
    expect(shared.every((c) => c.x === 0)).toBe(true);
    car.userData.mirrorEconomy = true;
    const small = second(3, true);
    expect(small.length).toBeGreaterThanOrEqual(16);
    expect(small.length).toBeLessThanOrEqual(18);
    expect(small.every((c) => c.width === 320 && c.height === 80)).toBe(true);
  });

  it("honours broken glass, a backwards seek, a deferred probe tick and context restoration", () => {
    const { frame, car, scene } = rig(), u = car.userData;
    u.setMirrorBroken("left", true);
    expect(frame(3, "cockpit").map((c) => c.x)).toEqual([-0.62]);
    u.setMirrorBroken("right", true);
    expect(frame(4, "cockpit")).toEqual([]);
    expect(frame(4, "cockpit", true).map((c) => c.x)).toEqual([0]);
    const first = u.virtualMirrorTexture;
    scene.userData._probeSteppedAt = 4.1;
    expect(frame(4.1, "cockpit", true)).toEqual([]);
    scene.userData._probeSteppedAt = 4.11;
    expect(frame(4.11, "cockpit", true)).toHaveLength(1);
    expect(frame(3, "cockpit", true)).toHaveLength(1);
    u.setMirrorBroken("left", false);
    expect(frame(3, "cockpit").map((c) => c.x)).toEqual([0.62]);
    u.restoreContext();
    expect(u.virtualMirrorTexture).toBeNull();
    expect(u.mirrorTexture).toBeNull();
    expect(frame(3, "chase", true)).toHaveLength(1);
    expect(u.virtualMirrorTexture).not.toBe(first);
  });

  it("restores state on a failed draw and never publishes a stale or half-rendered feed", () => {
    const { frame, car, wheel, renderer, scene, scissor, viewport } = rig();
    frame(1, "chase", true);
    const render = renderer.render, target = renderer.target = {};
    renderer.render = () => { throw new Error("draw failed"); };
    car.visible = false;
    expect(() => frame(2, "chase", true)).toThrow("draw failed");
    expect(car.userData.virtualMirrorTexture).toBeNull();
    expect(car.visible).toBe(false);
    expect(wheel.visible).toBe(true);
    expect(scene.userData.apexMirrorPass).toBeUndefined();
    expect(renderer.target).toBe(target);
    expect(renderer.shadowMap).toEqual({ autoUpdate: true, needsUpdate: true });
    expect(renderer.autoClear).toBe(false);
    expect(renderer.toneMapping).toBe(4);
    expect(renderer.scissorTest).toBe(true);
    expect(viewport.toArray()).toEqual([12, 13, 610, 345]);
    expect(scissor.toArray()).toEqual([21, 22, 310, 222]);
    renderer.render = render;
    expect(frame(2, "chase", true)).toHaveLength(1);
  });
});
