import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting } from "../public/js/lighting.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Use the live camera and filter scheduler. Only replace WebGL allocation and
// drawing so the test can record the face sent to the cube on each frame.
function paint() {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({
    createRadialGradient: () => ({ addColorStop() {} }), fillRect() {},
  }) }) });
  const scene = new THREE.Scene(), car = new THREE.Group();
  scene.add(car);
  const light = new Lighting(scene, car, [], null, {});
  const filter = vi.spyOn(THREE.PMREMGenerator.prototype, "fromCubemap")
    .mockImplementation((_, prior) => prior || new THREE.WebGLRenderTarget(8, 8));
  const faces = [];
  light._pmrem = {};
  light.renderer = {
    xr: { enabled: false }, shadowMap: { autoUpdate: true, needsUpdate: true },
    toneMapping: THREE.ACESFilmicToneMapping, autoClear: true,
    compile() {}, extensions: { has: () => false }, coordinateSystem: THREE.WebGLCoordinateSystem,
    getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget: (cube, i) => { if (cube) faces.push(i); }, render() {},
  };
  let time = 0;
  const frame = (dirty, sky = 1, dt = .02) => {
    light._syncPaintProbe(false, sky, false, time += dt, dirty);
    expect(light._probeFailed).toBeFalsy();
  };
  for (let i = 0; i < 6; i++) frame(true);
  expect(faces).toEqual([0, 1, 2, 3, 4, 5]);
  expect(filter).toHaveBeenCalledOnce();
  for (let i = 0; i < 10; i++) frame(false);
  expect(faces.slice(6)).toEqual([0, 1, 2, 3, 4]);
  return { frame, faces, filter, light };
}

it("waits through one busy frame but finishes a paint cube under repeated far-shadow updates", () => {
  const { frame, faces, filter } = paint();
  frame(false); // mandatory gap after the previous face
  frame(true); // first eligible frame also needs a new far shadow
  expect(faces).toHaveLength(11);
  expect(filter).toHaveBeenCalledOnce();
  frame(true, 1, 0); // a second call at the same timestamp is still the busy frame
  expect(faces).toHaveLength(11);
  frame(true); // the sixth face and filter cannot starve
  expect(faces.at(-1)).toBe(5);
  expect(filter).toHaveBeenCalledTimes(2);
  frame(true);
  expect(faces).toHaveLength(12); // no collision with the next mirror slot
});

it("starts a fresh cube on weather changes even when a filter was waiting", () => {
  const { frame, faces, filter } = paint();
  frame(false);
  frame(true);
  for (let i = 0; i < 6; i++) frame(true, 2);
  expect(faces.slice(11)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(filter).toHaveBeenCalledTimes(2);
});

it("respects slower face pacing before deferring the last face", () => {
  const { frame, faces, filter, light } = paint();
  light._probePace = .083;
  for (let i = 0; i < 5; i++) frame(true);
  expect(faces).toHaveLength(11);
  frame(true);
  expect(faces.at(-1)).toBe(5);
  expect(filter).toHaveBeenCalledTimes(2);
});

it("allows the filter to finish without a frame clock", () => {
  const { frame, faces, filter, light } = paint();
  frame(false);
  light._syncPaintProbe(false, 1, false, null, true);
  expect(faces).toHaveLength(11);
  light._syncPaintProbe(false, 1, false, null, true);
  expect(faces.at(-1)).toBe(5);
  expect(filter).toHaveBeenCalledTimes(2);
});

it("keeps the normal six-face cadence when only ineligible frames are busy", () => {
  const { frame, faces, filter } = paint();
  frame(true); // the mirror slot already separated these passes
  frame(false);
  expect(faces.at(-1)).toBe(5);
  expect(filter).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 12; i++) frame(false);
  expect(faces.slice(12)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(filter).toHaveBeenCalledTimes(3);
});
