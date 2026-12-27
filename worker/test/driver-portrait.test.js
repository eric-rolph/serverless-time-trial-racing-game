import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { AT, BONES, DriverFigure, FigureKit, Mover } from "../public/js/driver-figure.js";
import { sceneryImage } from "../public/js/loader.js";

vi.mock("../public/js/loader.js", () => ({ sceneryImage: vi.fn() }));

const image = { width: 1536, height: 1344, close: vi.fn() };
let kit, figure, mover, draw, scene;
beforeEach(() => {
  vi.clearAllMocks();
  sceneryImage.mockResolvedValue(image);
  scene = new THREE.Scene();
  kit = new FigureKit({ THREE, scene, doc: null });
  draw = new Proxy({
    drawImage: vi.fn(), lineTo: vi.fn(), ellipse: vi.fn(),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (target, key) => target[key] ?? (() => {}) });
  kit.doc = { defaultView: {}, createElement: () => ({ getContext: () => draw }) };
  figure = new DriverFigure(kit, scene);
  figure.dress(null, 27);
  mover = new Mover();
  mover.ground = () => 0;
  mover.reset(3);
  mover.place(0, 0, 0);
  mover.update(1 / 60);
});
afterEach(() => { figure.dispose(); kit.dispose(); });

function pose(hood = 0, helmet = AT.HAND_L, hide = false) {
  mover.props.helmet.f = helmet;
  mover.props.helmet.on = true;
  mover.hood.to(hood, 0);
  figure.pose(mover, hide);
  return figure.u.uPortrait.value.x;
}

it("rolls both sides of the suit collar up to the nape without a step or split seam", () => {
  const { position, normal, aLook } = kit.geometry.attributes;
  const sides = [[], []], seams = new Map();
  let duplicates = 0;
  for (let i = 0; i < position.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(position, i);
    if (aLook.getX(i) !== 0 || p.y < 1.510 || Math.abs(p.x) > .080 || Math.abs(p.z) > .041) continue;
    sides[p.x > 0 ? 1 : 0].push(p);
    const n = new THREE.Vector3().fromBufferAttribute(normal, i);
    expect(Math.abs(n.length() - 1)).toBeLessThan(.01);
    const key = p.toArray().join();
    if (seams.has(key)) {
      expect(n.equals(seams.get(key))).toBe(true);
      duplicates++;
    }
    seams.set(key, n);
  }
  expect(duplicates).toBeGreaterThan(0);
  // The back is 12 mm higher than the front. Sample the top edge across
  // the 80 mm transition, including the former vertical ledge at z = 0.
  for (const side of sides) for (let mm = -30; mm <= 30; mm += 10) {
    const band = side.filter(p => Math.abs(p.z - mm / 1000) < .01);
    const crest = Math.max(...band.map(p => p.y + .15 * p.z));
    expect(Math.abs(crest - 1.544)).toBeLessThan(.002);
  }
});

it("shows only on bare heads and leaves the original rescue figure intact on reuse", () => {
  expect(pose()).toBe(-1);
  expect(figure.portraitMap).toBeUndefined();
  figure.setPortrait(0);
  expect(pose(0, AT.HEAD)).toBe(-1);
  expect(pose(1)).toBe(-1);
  expect(pose(0.01)).toBe(-1);
  expect(pose(0, AT.HAND_R, true)).toBe(-1);
  expect(pose()).toBe(0);
  mover.props.helmet.on = false;
  mover.props.helmet.f = AT.HEAD;
  figure.pose(mover);
  expect(figure.u.uPortrait.value.x).toBe(0);
  expect(mover.body.size[BONES.hairA][0]).toBe(1);
  for (const level of [null, undefined, -1, 5, 2.5, "0"]) {
    figure.setPortrait(level);
    expect(pose()).toBe(-1);
  }
  expect(sceneryImage).not.toHaveBeenCalled();
});

it("uses five distinct looks for the same person in a single skinned draw", async () => {
  const identity = () => [figure.u.uSkin, figure.u.uHair, figure.u.uIris].map(u => u.value.getHex());
  const before = identity(), bones = figure.mesh.skeleton;
  const styles = new Set();
  pose();
  const head = figure.bones[BONES.head].matrixWorld.clone();
  for (let i = 0; i <= 4; i++) {
    draw.lineTo.mockClear(); draw.ellipse.mockClear(); draw.drawImage.mockClear();
    await figure.setPortrait(i);
    expect(pose()).toBe(i);
    const geometry = figure.mesh.geometry;
    if (i === 0 || i === 4) {
      expect(geometry).not.toBe(kit.geometry);
      const { aLook, skinIndex, skinWeight, position } = geometry.attributes;
      const start = kit.geometry.attributes.position.count;
      expect(position.count).toBeGreaterThan(start + (i === 4 ? 10000 : 400));
      let error = 0;
      for (let k = start; k < position.count; k++) {
        const weight = skinWeight.getX(k) + skinWeight.getY(k);
        error = Math.max(error, Math.abs(weight - 1), skinIndex.getX(k) === BONES.head ? 0 : 1,
          skinIndex.getY(k) === BONES.neck ? 0 : 1);
      }
      expect(position.array.every(Number.isFinite)).toBe(true);
      expect(error).toBeLessThan(1e-5);
      expect(geometry.index.array.some(v => [3, 4].includes(aLook.getX(v)) || v >= position.count)).toBe(false);
      expect(geometry.attributes.normal.array.every(Number.isFinite)).toBe(true);
      expect(pose(1)).toBe(-1);
      expect(figure.mesh.geometry).toBe(kit.geometry);
      pose();
      expect(figure.mesh.geometry).toBe(geometry);
    } else expect(geometry).toBe(kit.geometry);
    expect(figure.mesh.skeleton).toBe(bones);
    expect(figure.bones[BONES.head].matrixWorld.equals(head)).toBe(true);
    expect(identity()).toEqual(before);
    expect(scene.children).toEqual([figure.mesh]);
    styles.add([draw.lineTo.mock.calls.length, draw.ellipse.mock.calls.length, draw.drawImage.mock.calls.length].join("/"));
    if (i === 3) expect(draw.drawImage).toHaveBeenCalledWith(image, 1024, 0, 256, 336, 0, 0, 256, 336);
    else if (i < 3) expect(sceneryImage).not.toHaveBeenCalled();
    else expect(figure.u.uPortraitMap.value.image).toBe(image);
  }
  expect(styles.size).toBe(5);
  expect(sceneryImage.mock.calls).toEqual([["/textures/people_faces.webp"], ["/textures/driver-champion.webp"]]);
  const version = figure.portraitMap.version;
  await figure.setPortrait(4);
  expect(figure.portraitMap.version).toBe(version);
});

it("keeps the painted face when the optional detail image is missing", async () => {
  sceneryImage.mockRejectedValueOnce(new Error("offline"));
  await figure.setPortrait(4);
  expect(pose()).toBe(4);
  expect(figure.u.uPortrait.value.y).toBe(0);
  expect(figure.mesh.geometry).toBe(kit.geometry);
  expect(draw.ellipse).toHaveBeenCalled();
  expect(draw.drawImage).not.toHaveBeenCalled();
});

it("cannot overwrite a new drawing with a late photo", async () => {
  let resolve;
  sceneryImage.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  const pending = figure.setPortrait(3);
  figure.setPortrait(0);
  resolve(image);
  await pending;
  expect(pose()).toBe(0);
  expect(draw.drawImage).not.toHaveBeenCalled();
  expect(figure.u.uPortrait.value.y).toBe(0);
});

it("disposes its own texture and never draws into it after disposal", async () => {
  let resolve;
  sceneryImage.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  const pending = figure.setPortrait(4);
  const disposed = vi.fn();
  figure.portraitMap.addEventListener("dispose", disposed);
  figure.dispose();
  resolve(image);
  await pending;
  expect(disposed).toHaveBeenCalledOnce();
  expect(draw.drawImage).not.toHaveBeenCalled();
  expect(scene.children).toHaveLength(0);
});
