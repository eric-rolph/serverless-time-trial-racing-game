import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { RaceEffects } from "../public/js/effects.js";
import { COLLIDER_MATERIAL as MAT, DestructionManager } from "../public/js/destruction.js";

// One shared CPU fixture. Count emissions, including ricochets, even when
// particles have expired or the ring has wrapped by the end of the run.
const car = new THREE.Group(), camera = new THREE.PerspectiveCamera();
const ground = () => 0;
const pos = [0, 0.3, 0], normal = [1, 0, 0];
const state = {
  speed: 70, linVel: [0, 0, 70],
  wheels: Array.from({ length: 4 }, (_, i) => ({
    pos: [i % 2 ? 0.84 : -0.84, 0.33, i < 2 ? 1.3 : -1.3], compression: 0.05, slipAngle: 0, slipRatio: 0,
  })),
};
let fx, spawn;
beforeAll(() => {
  const ctx = new Proxy({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (target, key) => target[key] ?? (() => {}) });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
  fx = new RaceEffects(new THREE.Scene());
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  fx.reset();
  fx.setWorld({ ground });
  car.position.set(...pos);
  camera.position.set(0, 3, -6);
  state.linVel = [0, 0, 70];
  for (const wheel of state.wheels) wheel.compression = 0.05;
  let seed = 3;
  vi.spyOn(Math, "random").mockImplementation(() => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296));
  spawn = vi.spyOn(fx, "_spawnSpark");
});
afterEach(() => vi.restoreAllMocks());

function step(hz, options) {
  fx.update({ state, carGroup: car, wheelMeshes: [], camera, dtSec: 1 / hz, ...options });
}

describe.each([30, 60, 144])("contact effects at %i Hz", (hz) => {
  it("sees a loaded skid point below bump-stop travel and quenches visible chips in rain", () => {
    // Practice lap at the end of a fast straight. Rear tyres also deflect,
    // so the skid point can be at the road with 90 mm of suspension travel.
    const count = wetness => {
      fx.reset();
      spawn.mockClear();
      car.position.y = .209;
      for (let i = 2; i < 4; i++) state.wheels[i].compression = .090;
      for (let i = 0; i < hz; i++) step(hz, { wetness });
      expect(fx.plankContact).toBeCloseTo(2 / 3);
      expect(fx._plankPos.z).toBeLessThan(0);
      return spawn.mock.calls.length;
    };
    const dry = count(0), wet = count(1);
    // A two-thirds contact produces 54 × (2/3)² chips per second.
    // At exact whole numbers the accumulator can carry one to the next tick.
    expect(dry).toBeGreaterThanOrEqual(23);
    expect(dry).toBeLessThanOrEqual(24);
    expect(wet).toBe(7);
    step(hz, { frozen: true });
    expect(fx.plankContact).toBe(0);
  });

  it("fans a brief strike across the line of travel without repeating on each suspension stroke", () => {
    // Travel along X so a fan fixed to the world Z axis cannot pass both cases.
    const velocity = [];
    const emit = RaceEffects.prototype._spawnSpark;
    spawn.mockImplementation(function (p, v, ...rest) {
      velocity.push([v.x, v.y, v.z]);
      return emit.call(this, p, v, ...rest);
    });
    const strike = () => {
      for (const wheel of state.wheels) wheel.compression = .125;
      car.position.y = .201;
      velocity.length = 0;
      step(hz);
      return velocity.length;
    };
    const clear = () => {
      car.position.y = .3;
      for (const wheel of state.wheels) wheel.compression = .050;
      step(hz);
    };
    state.linVel = [70, 0, 0];
    clear();
    const n = strike();
    expect(n).toBe(11 + Math.floor(54 / hz));
    expect(velocity.every(([x, y, z]) => x > 18 && x < 50 && y > 0 && y < 2.4 && Math.abs(z) < 7.2)).toBe(true);
    expect(velocity.some(([, , z]) => z > 1.2)).toBe(true);
    expect(velocity.some(([, , z]) => z < -1.2)).toBe(true);
    clear();
    expect(strike()).toBe(Math.floor(54 / hz));
    for (let i = 0; i < Math.ceil(.23 * hz); i++) clear();
    state.linVel = [0, 0, -70];
    expect(strike()).toBe(n);
    expect(velocity.every(([x, , z]) => Math.abs(x) < 7.2 && z < -18 && z > -50)).toBe(true);
    expect(velocity.some(([x]) => Math.abs(x) > 2.5)).toBe(true);
  });

  it("rejects soft ground, wheel lift, vertical motion and a suspended floor", () => {
    car.position.y = .205;
    for (const wheel of state.wheels) wheel.compression = .095;
    fx.setWorld({ ground, roadEdge: () => 1.4 });
    for (let i = 0; i < hz; i++) step(hz);
    fx.setWorld({ ground });
    for (let i = 0; i < hz; i++) {
      step(hz, { offTrack: true });
      step(hz, { sim: { tireLoad: i => i % 2 ? 0 : 12000 } });
    }
    state.linVel = [0, 70, 0];
    for (let i = 0; i < hz; i++) step(hz);
    state.linVel = [0, 0, 70];
    car.position.y = .23;
    for (let i = 0; i < hz; i++) step(hz);
    expect(fx.plankContact).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("stays clear on a fast straight, with four rivals and a single loaded outside tyre", () => {
    const rivals = [1, 2, 3, 4].map(id => ({ id, pos: [0, 0.3, id * 10], v: 70, gear: 6 }));
    for (const wheel of state.wheels) wheel.compression = 0.08;
    for (let i = 0; i < hz; i++) {
      state.wheels[1].compression = i % 2 ? 0.145 : 0.08;
      fx.updateRivals(1 / hz, rivals);
      step(hz);
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it("requires near-ground heave and loaded tyres, then limits sustained contact", () => {
    step(hz);
    for (const wheel of state.wheels) wheel.compression = 0.14;
    step(hz); // still clear of the road
    car.position.y = 10;
    for (let i = 0; i < hz; i++) step(hz);
    car.position.y = 0.205;
    for (let i = 0; i < hz; i++) {
      step(hz, { sim: { tireLoad: () => 0 } });
      step(hz, { sim: { scrapeIntensity: () => 1 } }); // damage already owns this scrape
      step(hz, { frozen: true });
    }
    expect(spawn).not.toHaveBeenCalled();
    for (let i = 0; i < hz; i++) step(hz);
    expect(spawn.mock.calls.length).toBe(37);
    expect(fx._sparkPool.filter(p => p.alive).every(p => p.pos.y < 0.25 && p.vel.z > 0)).toBe(true);
  });

  it("rations a dragged hub by elapsed time, intensity and surface", () => {
    const drag = (speed, scrapeIntensity, y = 0.05) => {
      spawn.mockClear();
      for (let i = 0; i < hz; i++) {
        fx.updateDamagePlumes(1 / hz, car.position, car.quaternion, [0, 0, speed],
          { scrapeIntensity, scrapeWorldPos: [0, y, 0] });
      }
      return spawn.mock.calls.length;
    };
    expect(drag(0, 1)).toBe(0);
    expect(drag(40, 1, 0.35)).toBe(0);
    expect(drag(40, 0.1)).toBeLessThanOrEqual(2);
    const count = drag(40, 1);
    expect(count).toBeGreaterThanOrEqual(53);
    expect(count).toBeLessThanOrEqual(55);
    expect(fx._sparkPool.filter(p => p.alive).every(p => p.vel.z > 0 && p.life < 0.22)).toBe(true);
    fx.setWorld({ ground, roadEdge: () => 2 });
    expect(drag(40, 1)).toBe(0);
  });

  it("emits once for a pop, not for each visible frame of its flame", () => {
    fx.emitExhaustPop(car, 1);
    for (let i = 0; i < hz; i++) step(hz);
    expect(spawn.mock.calls.length).toBeGreaterThan(0);
    expect(spawn.mock.calls.length).toBeLessThanOrEqual(7);
  });

  it("preserves a large steel burst and caps repeated hits, including secondary fragments", () => {
    const strike = () => fx.emitMaterialImpact(pos, normal, 1.6, MAT.STEEL, 0);
    strike();
    expect(spawn.mock.calls.length).toBeGreaterThanOrEqual(60);
    expect(spawn.mock.calls.length).toBeLessThanOrEqual(75);
    expect(fx._sparkPool.filter(p => p.alive).every(p => p.life < 0.38 && p.vel.y <= 4.5)).toBe(true);
    for (let i = 0; i < hz; i++) {
      strike();
      fx.emitImpactSparks(pos, 1);
      step(hz);
    }
    expect(spawn.mock.calls.length).toBeLessThanOrEqual(130);
  });
});

it("sizes a hot chip against the active render target", () => {
  fx._sparkMesh.onBeforeRender({ getCurrentViewport: v => v.set(8, 16, 640, 360) });
  expect(fx._sparkMat.uniforms.uInvViewport.value.toArray()).toEqual([1 / 640, 1 / 360]);
});

it("shortens a trackside view of the same chip and holds the exposure through a pause", () => {
  const mat = new THREE.Matrix4();
  const length = () => {
    fx._sparkMesh.getMatrixAt(0, mat);
    return new THREE.Vector3().setFromMatrixColumn(mat, 2).length() * 0.24;
  };
  step(60);
  fx._spawnSpark(new THREE.Vector3(0, 0.3, 1), new THREE.Vector3(0, 0, 2), 0.3, 0, 4, 3, 2, 2, 1, 0);
  step(60);
  const stationary = length();
  camera.position.z += 70 / 60;
  step(60);
  const moving = length();
  expect(moving).toBeGreaterThan(3 * stationary);
  expect(moving).toBeLessThan(0.47);
  step(60, { frozen: true });
  expect(length()).toBeCloseTo(moving, 5);
});

it("keeps glancing taps and soft materials dark while a car-to-car hit still sheds chips", () => {
  fx.emitImpactBurst(pos, normal, 0.16);
  fx.emitMaterialImpact(pos, normal, 0.15, MAT.STEEL);
  for (const material of [MAT.RUBBER, MAT.FOAM, MAT.WOOD, MAT.PLASTIC]) {
    fx.emitMaterialImpact(pos, normal, 1.4, material);
  }
  expect(spawn).not.toHaveBeenCalled();
  expect(fx._crashLight.intensity).toBe(0);
  expect(fx.emitImpactBurst(pos, normal, 0.9)).toBeGreaterThan(10);
});

it("uses the speed of a metal fragment on a hard surface and never triggers a crash flash for it", () => {
  const dm = new DestructionManager(new THREE.Scene(), null, [], { userData: { sampleGroundHeight: ground } }, null, fx);
  const b = dm._carParts[0].body;
  b.pos.set(...pos);
  dm._onKnock(b, MAT.RUBBER, 20);
  dm._onLand(b, 3.5, 0);
  dm._roadEdge = () => 2;
  dm._onLand(b, 12, 0);
  expect(spawn).not.toHaveBeenCalled();
  dm._roadEdge = () => -1;
  dm._onLand(b, 12, 0);
  dm._onKnock(b, MAT.STEEL, 14);
  expect(spawn.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(spawn.mock.calls.length).toBeLessThanOrEqual(5);
  expect(fx._crashLight.intensity).toBe(0);
});
