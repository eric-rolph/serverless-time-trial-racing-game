import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { buildAmbience } from "../public/js/ambience.js";
import { parseTrack } from "../public/js/track.js";

// Exercise the actual small circuit, including the shared light and cloth
// mode, without a WebGL context or a second copy of the signal controller.
function canvas() {
  const data = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
  const gradient = () => ({ addColorStop() {} });
  const ctx = new Proxy({
    createImageData: data, getImageData: (_, __, w, h) => data(w, h),
    createLinearGradient: gradient, createRadialGradient: gradient,
    measureText: () => ({ width: 20 }), createPattern: () => ({}),
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  return { width: 256, height: 256, getContext: () => ctx };
}

function material(mesh) {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
  const shader = { uniforms: {}, vertexShader, fragmentShader };
  mesh.material.onBeforeCompile(shader);
  return shader;
}

let world, posts, flag, panel, time = 0;
const far = new THREE.Vector3(10000, 0, 10000);
const step = (dt, pos = far, wet = 0) => world.updateAmbience(time += dt, wet, pos);

beforeAll(() => {
  vi.stubGlobal("document", { createElement: canvas });
  const bytes = readFileSync(new URL("../../assets/tracks/dev4/track.bin", import.meta.url));
  const scene = buildAmbience(parseTrack(Uint8Array.from(bytes).buffer));
  world = scene.userData;
  posts = scene.getObjectByName("Human flag marshals");
  flag = material(posts);
  panel = material(scene.getObjectByName("Marshal panels"));
  world.setCrowdCars([], 0);
  step(0);
}, 60000);

afterAll(() => vi.unstubAllGlobals());

const amplitudes = [.085, .22, .40, .46, .24];
function stroke(i) {
  const { aWave, aRhythm } = posts.geometry.attributes;
  if (aWave) return [aWave.getX(i), aWave.getY(i), aWave.getZ(i), aWave.getW(i)];
  // The previous shader read the colour switch directly.
  const { uFlagMode, uMarshalPhase } = flag.uniforms;
  const seed = aRhythm.getX(i), phase = uMarshalPhase.value, a = amplitudes[uFlagMode.value];
  return [a * Math.sin(phase + seed), 0, 0, .30 * a * Math.sin(.5 * phase + 1.7 * seed)];
}

// Project points on the rigid grip above both sleeve blends. Measure in
// local metres so the post orientation and camera cannot hide a jump.
function pole([shoulder, elbow, wrist, yaw], height = 2.96) {
  let x = -.38, y = height;
  function rotate(px, py, angle) {
    const dx = x - px, dy = y - py, c = Math.cos(angle), s = Math.sin(angle);
    x = px + c * dx - s * dy;
    y = py + s * dx + c * dy;
  }
  rotate(-.380, 1.790, wrist);
  rotate(-.331, 1.578, elbow);
  rotate(-.175, 1.405, shoulder);
  return new THREE.Vector3(-.175 + (x + .175) * Math.cos(yaw) - .27 * Math.sin(yaw),
    y, -(x + .175) * Math.sin(yaw) - .27 * Math.cos(yaw));
}

describe("Ordinary flag marshals", () => {
  it("changes the cloth and panel together on command, including automatic wet and dry", () => {
    expect(posts.count).toBeGreaterThan(1);
    expect(flag.uniforms.uFlagMode).toBe(panel.uniforms.uFlagMode);
    for (const mode of [2, 4, 3, 0, 1]) {
      world.setFlagMode(mode);
      expect(flag.uniforms.uFlagMode.value).toBe(mode);
      step(0);
      expect(panel.uniforms.uFlagMode.value).toBe(mode);
    }
    world.setFlagMode(null);
    step(1 / 60, far, .36);
    expect(flag.uniforms.uFlagMode.value).toBe(1);
    step(1 / 60, far, .35);
    expect(flag.uniforms.uFlagMode.value).toBe(0);
  });

  it("keeps the stroke on the cloth clock during slow motion and replay holds", () => {
    world.destructibleWorld.resetDestructibles();
    world.setFlagMode(3);
    step(0);
    const saved = world.breakageRate;
    try {
      for (const rate of [1, 0, 1, .25, .5, 2]) {
        world.breakageRate = rate;
        let peak = 0, speed = 0, previous = pole(stroke(0));
        for (let i = 0; i < 150; i++) {
          step(1 / 60);
          const angles = stroke(0), tip = pole(angles);
          speed = Math.max(speed, 60 * tip.distanceTo(previous));
          if (i > 30) peak = Math.max(peak, Math.abs(angles[0] + angles[1] + angles[2]));
          previous = tip;
        }
        expect(speed).toBeLessThan(3.7);
        expect(peak).toBeGreaterThan(.40);
        expect(peak).toBeLessThan(.49);
      }
    } finally {
      world.breakageRate = saved;
    }
  });

  it.each([24, 30, 60, 120])("keeps the stroke continuous over all twenty signal changes at %i Hz", hz => {
    world.destructibleWorld.resetDestructibles();
    world.setFlagMode(0);
    step(0);
    const angles = Array.from({ length: posts.count }, (_, i) => stroke(i));
    const reached = amplitudes.map(() => 0);
    let jump = 0, speed = 0, grip = 0, lengthError = 0, delay = 0;
    for (const mode of [0, 1, 2, 3, 4, 0, 2, 4, 1, 3, 0, 3, 1, 4, 2, 0, 4, 3, 2, 1, 0]) {
      world.setFlagMode(mode);
      for (let i = 0; i < posts.count; i++) {
        jump = Math.max(jump, pole(angles[i]).distanceTo(pole(stroke(i))));
      }
      for (let j = 0; j < hz * (mode === 0 ? 3 : 1.65); j++) {
        step(1 / hz);
        for (let i = 0; i < posts.count; i++) {
          const w = stroke(i), tip = pole(w), glove = pole(w, 1.835);
          speed = Math.max(speed, hz * tip.distanceTo(pole(angles[i])));
          grip = Math.max(grip, hz * glove.distanceTo(pole(angles[i], 1.835)));
          lengthError = Math.max(lengthError, Math.abs(tip.distanceTo(pole(w, 1.82)) - 1.14));
          if (j > .45 * hz) {
            reached[mode] = Math.max(reached[mode], Math.abs(w[0] + w[1] + w[2]));
            if (mode === 3 && w[0] * w[2] < 0) delay++;
          }
          angles[i] = w;
        }
      }
    }
    expect(jump).toBeLessThan(.0001);
    expect(speed).toBeLessThan(3.7);
    expect(grip).toBeLessThan(1.2);
    expect(lengthError).toBeLessThan(.00001);
    expect(delay).toBeGreaterThan(0);
    for (const [i, amplitude] of amplitudes.entries()) {
      expect(reached[i]).toBeGreaterThan(.86 * amplitude);
      expect(reached[i]).toBeLessThan(1.12 * amplitude);
    }
  });

  it.each([24, 30, 60, 120])("plants one boot through a stationary reversal at %i Hz", hz => {
    world.destructibleWorld.resetDestructibles();
    world.setFlagMode(0);
    step(0);
    const matrix = new THREE.Matrix4();
    posts.getMatrixAt(0, matrix);
    const post = new THREE.Vector3().setFromMatrixPosition(matrix);
    const across = new THREE.Vector3().setFromMatrixColumn(matrix, 0);
    const from = post.clone().addScaledVector(across, -18), to = post.clone().addScaledVector(across, 18);
    const { position, aAct, aRhythm, aPivot } = posts.geometry.attributes;
    // Find one actual toe on each sole. Below the cuff the counterturn
    // is rigid, with only swing lift and the existing stride to apply.
    const toes = [1, -1].map(side => {
      let index = -1;
      for (let i = 0; i < position.count; i++) {
        if (position.getY(i) < .011 && position.getX(i) * side > 0 &&
            (index < 0 || position.getZ(i) < position.getZ(index))) index = i;
      }
      expect(index).toBeGreaterThanOrEqual(0);
      return new THREE.Vector3().fromBufferAttribute(position, index);
    });
    const up = new THREE.Vector3(0, 1, 0);
    const contact = () => toes.map((toe, i) => {
      const lift = (aPivot?.getZ(0) || 0) * (i ? -1 : 1);
      const yaw = aPivot ? (i ? aPivot.getY(0) : aPivot.getX(0)) : 0;
      const phase = aRhythm.getX(0) + aRhythm.getY(0) + (i ? 0 : Math.PI);
      const swing = .62 * aAct.getZ(0) * Math.sin(phase);
      const foot = toe.clone().applyAxisAngle(up, yaw);
      foot.z += Math.sin(swing) * (.92 - toe.y);
      foot.y += Math.max(0, lift) + (1 - Math.cos(swing)) * (.92 - toe.y) * .55;
      return foot.applyMatrix4(matrix);
    });
    let prev = contact(), slip = 0, rise = 0, speed = 0, drift = 0, turn = 0;
    const center = new THREE.Vector3(), mouth = new THREE.Vector3();
    for (let j = 0; j < hz * 6; j++) {
      const t = j / hz;
      step(1 / hz, t < .55 ? far : t < 2.8 ? from : t < 4.4 ? to : far);
      posts.getMatrixAt(0, matrix);
      drift = Math.max(drift, center.setFromMatrixPosition(matrix).distanceTo(post));
      turn = Math.max(turn, Math.abs(aAct.getX(0)));
      const feet = contact(), moves = feet.map((f, i) => f.distanceTo(prev[i]));
      slip = Math.max(slip, Math.min(...moves));
      rise = Math.max(rise, ...feet.map((f, i) => f.y - post.y - toes[i].y));
      speed = Math.max(speed, hz * Math.max(...moves));
      prev = feet;
    }
    expect(turn).toBeGreaterThan(.7);
    expect(drift).toBeLessThan(.001);
    expect(slip).toBeLessThan(.001);
    expect(rise).toBeGreaterThan(.018);
    expect(rise).toBeLessThan(.042);
    expect(speed).toBeLessThan(2.2);
    expect(world.nearestFlagMarshal(post.x, post.z, 1, mouth)).toBe(true);
    expect(mouth.y - post.y).toBeCloseTo(1.6, 1);
    const uploads = aPivot.version;
    for (let i = 0; i < hz; i++) step(1 / hz);
    expect(aPivot.version).toBe(uploads);
    world.destructibleWorld.resetDestructibles();
    expect(aPivot.array.every(v => v === 0)).toBe(true);

    // A small change in bearing on a receding car should not provoke a
    // new step every time the head or shoulders change direction.
    const ahead = new THREE.Vector3().setFromMatrixColumn(matrix, 2);
    const car = new THREE.Vector3();
    let steps = 0, last = 0;
    for (let j = 0; j < hz * 9; j++) {
      car.copy(post).addScaledVector(across, (j / hz - 3.2) * 32).addScaledVector(ahead, -12);
      step(1 / hz, car);
      const side = Math.sign(aPivot.getZ(0));
      if (side && side !== last) steps++;
      last = side;
    }
    expect(steps).toBeGreaterThan(2);
    expect(steps).toBeLessThanOrEqual(12);
  });

  it("lets a turning boot catch up with a double-speed replay at 24 Hz", () => {
    const saved = world.breakageRate;
    try {
      world.breakageRate = 2;
      world.destructibleWorld.resetDestructibles();
      world.setFlagMode(0);
      step(0);
      const matrix = new THREE.Matrix4();
      posts.getMatrixAt(0, matrix);
      const post = new THREE.Vector3().setFromMatrixPosition(matrix);
      const across = new THREE.Vector3().setFromMatrixColumn(matrix, 0);
      const ahead = new THREE.Vector3().setFromMatrixColumn(matrix, 2);
      const { aPivot } = posts.geometry.attributes;
      const car = post.clone().addScaledVector(across, -18 * Math.sin(2.85)).addScaledVector(ahead, -18 * Math.cos(2.85));
      let twist = 0, lift = 0;
      for (let j = 0; j < 24 * 9; j++) {
        step(1 / 24, j < 14 || j >= 156 ? far : car);
        twist = Math.max(twist, Math.abs(aPivot.getX(0)), Math.abs(aPivot.getY(0)));
        lift = Math.max(lift, Math.abs(aPivot.getZ(0)));
      }
      expect(lift).toBeGreaterThan(.01);
      expect(twist).toBeLessThan(1);
    } finally {
      world.breakageRate = saved;
      world.destructibleWorld.resetDestructibles();
    }
  });
});
