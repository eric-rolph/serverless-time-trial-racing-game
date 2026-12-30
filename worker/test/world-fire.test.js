import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { RaceEffects } from "../public/js/effects.js";
import { DestructionManager } from "../public/js/destruction.js";

// World-space fires, car-contact impact bursts, extinguisher spray and spectator-area smashing.

function makeCanvasStub() {
  const base = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  });
  return { width: 256, height: 256, getContext: () => ctx };
}

beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => makeCanvasStub() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function rig() {
  const scene = new THREE.Scene();
  const fx = new RaceEffects(scene);
  const car = new THREE.Group();
  car.position.set(0, 0.55, 0);
  scene.add(car);
  const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000);
  cam.position.set(0, 3, -12);
  cam.lookAt(0, 1, 0);
  cam.updateMatrixWorld();
  const state = {
    tick: 10,
    speed: 0,
    linVel: [0, 0, 0],
    wheels: Array.from({ length: 4 }, (_, w) => ({
      pos: [w % 2 ? 0.84 : -0.84, 0.33, w < 2 ? 1.3 : -1.3], compression: 0.05, slipAngle: 0, slipRatio: 0,
    })),
  };
  const step = (frames = 1, dt = 1 / 60, over = null) => {
    for (let f = 0; f < frames; f++) fx.update({ state, carGroup: car, wheelMeshes: [], camera: cam, dtSec: dt, ...over });
  };
  const countPointLights = () => {
    let n = 0;
    scene.traverse((o) => { if (o.isPointLight) n++; });
    return n;
  };
  return { scene, fx, car, cam, step, countPointLights };
}

const alive = (pool) => pool.filter((p) => p.alive).length;

/** effects.js draws from Math.random: give the statistical checks the same particles on every run. */
function seedRandom(seed = 1) {
  let a = seed >>> 0;
  vi.spyOn(Math, "random").mockImplementation(() => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  });
}

// Seat, cup and railing colours of smashSpectatorArea in destruction.js
const SEATS = [0xc8102e, 0x1e4fa8, 0xf2c200, 0xe8eaee, 0x2a2e36, 0x0f7a3a];
const CUPS = [0xf6f7f9, 0xd8282e, 0xf4c21c, 0x2a64c8, 0xe8e2d4];
const RAILS = [0xb8bec6, 0x9aa1aa, 0xd2d6dc, 0x6c737c];

/** A stand hit on its front wall; `slope` is how steeply the ground climbs towards the track. */
function standRig({ slope = 0, tiers = 8, halfL = 20, angle = 2.1 } = {}) {
  const fx = Math.cos(angle), fz = Math.sin(angle); // away from the track
  const base = { x: 40, z: -25 };
  const ground = (x, z) => 3 - slope * ((x - base.x) * fx + (z - base.z) * fz);
  const scene = new THREE.Scene();
  const dm = new DestructionManager(scene, null, [], { userData: { sampleGroundHeight: ground } }, null, null);
  const stand = { x: base.x, y: 3, z: base.z, rx: -fz, rz: fx, fx, fz, halfL, depth: tiers * 1.06, tiers, stepD: 1.06, stepH: 0.49 };
  const n = new THREE.Vector3(-fx, 0, -fz);
  const t = new THREE.Vector3(-n.z, 0, n.x);
  const pos = new THREE.Vector3(base.x, 0, base.z).addScaledVector(n, 0.39);
  pos.y = ground(pos.x, pos.z) + 0.5;
  /** [along the wall, out towards the track] from the point of impact. */
  const rel = (p) => [(p.x - pos.x) * t.x + (p.z - pos.z) * t.z, (p.x - pos.x) * n.x + (p.z - pos.z) * n.z];
  const smash = (sev = 1.3, along = 0, opts = { stand }) => dm.smashSpectatorArea(
    pos, n, n.clone().multiplyScalar(-30).addScaledVector(t, along), sev, opts,
  );
  const run = (sec) => { for (let f = 0; f < sec * 60; f++) dm.update(1 / 60); };
  const wreck = () => dm.root.children.find((m) => m.name === "Stand wreckage");
  return { scene, dm, stand, ground, pos, n, t, rel, smash, run, wreck };
}
const loose = (pool) => pool.items.filter((s) => s.active);

describe("RaceEffects.emitImpactBurst", () => {
  it("exists and bursts sparks, chips and dust for car contact (Vector3 or array, NaN-safe)", () => {
    const { fx, step } = rig();
    expect(typeof fx.emitImpactBurst).toBe("function");
    const sparks0 = alive(fx._sparkPool);
    const n = fx.emitImpactBurst(new THREE.Vector3(1, 0.6, 2), new THREE.Vector3(1, 0, 0), 0.9, 1);
    expect(n).toBeGreaterThan(10);
    expect(alive(fx._sparkPool)).toBeGreaterThan(sparks0);
    expect(alive(fx._pebblePool)).toBeGreaterThan(0);
    expect(alive(fx._smokePool)).toBeGreaterThan(0);
    expect(fx.emitImpactBurst([0, 0.5, 0], [0, 0, 1], 0.3, 2)).toBeGreaterThan(0);
    expect(fx.emitImpactBurst([NaN, 0, 0], null, 1)).toBe(0);
    expect(fx.emitImpactBurst(null)).toBe(0);
    expect(() => fx.emitImpactBurst({ x: 0, y: 1, z: 0 }, null, NaN, NaN)).not.toThrow();
    step(2);
    expect(fx._sparkMesh.count).toBeGreaterThan(0);
  });
});

describe("RaceEffects world fires", () => {
  it("ignites flames + smoke column + embers, lights the scene via the existing crash light, then burns out", () => {
    const { fx, step, countPointLights } = rig();
    const lights0 = countPointLights();
    const id = fx.emitWorldFire(new THREE.Vector3(0, 0.2, 6), 1.0, 4);
    expect(id).toBeGreaterThan(0);
    const fires = fx.getWorldFires();
    const slot = fires.find((f) => f.id === id);
    expect(slot.active).toBe(true);
    expect(slot.radius).toBeGreaterThan(1);
    step(60);
    expect(slot.level).toBeGreaterThan(0.5);
    expect(fx._fireMesh.visible).toBe(true);
    expect(fx._fireMesh.count).toBeGreaterThan(10);
    expect(fx._smokeMesh.count).toBeGreaterThan(5);
    expect(alive(fx._sparkPool)).toBeGreaterThan(0);
    expect(fx._crashLight.intensity).toBeGreaterThan(1);
    expect(countPointLights()).toBe(lights0); // no new PointLight

    // Fades out over the last quarter, then smolders, then the slot frees
    step(60 * 4);
    expect(slot.active).toBe(false);
    expect(slot.smoldering).toBe(true);
    step(60 * 5);
    expect(slot.smoldering).toBe(false);
    expect(fx._crashLight.intensity).toBe(0);
  }, 30_000);

  it("suppression knocks a fire down and out; unknown ids return -1", () => {
    const { fx, step } = rig();
    const id = fx.emitWorldFire([2, 0, 2], 1.2, 60);
    step(30);
    const slot = fx.getWorldFires().find((f) => f.id === id);
    const lvl0 = slot.level;
    expect(fx.suppressWorldFire(id, 0.5)).toBeCloseTo(0.5, 5);
    step(2);
    expect(slot.level).toBeLessThan(lvl0);
    expect(slot.active).toBe(true);
    expect(fx.suppressWorldFire(id, 0.6)).toBe(0);
    expect(slot.active).toBe(false);
    expect(slot.smoldering).toBe(true);
    expect(fx.suppressWorldFire(id, 0.1)).toBe(-1);
    expect(fx.suppressWorldFire(999999, 0.1)).toBe(-1);
    expect(() => fx.suppressWorldFire(id, NaN)).not.toThrow();
  });

  it("caps the pool at 3 concurrent fires with unique ids and rejects bad positions", () => {
    const { fx, step } = rig();
    const ids = [];
    for (let i = 0; i < 5; i++) {
      ids.push(fx.emitWorldFire([i * 10, 0, 0], 0.8, 30));
      step(3);
    }
    expect(new Set(ids).size).toBe(5);
    expect(ids.every((v) => v > 0)).toBe(true);
    const active = fx.getWorldFires().filter((f) => f.active);
    expect(active.length).toBeLessThanOrEqual(3);
    expect(fx.getWorldFires().length).toBe(3);
    expect(fx.emitWorldFire([NaN, 0, 0], 1, 10)).toBe(0);
    expect(fx.emitWorldFire(null)).toBe(0);
    // The fire pool never exceeds its instanced capacity
    step(120);
    expect(fx._fireMesh.count).toBeLessThanOrEqual(fx._fireMesh.instanceMatrix.count);
  });

  it("reset clears fires, light and pools", () => {
    const { fx, step } = rig();
    fx.emitWorldFire([0, 0, 5], 1, 30);
    step(20);
    fx.reset();
    expect(fx.getWorldFires().every((f) => !f.active && !f.smoldering)).toBe(true);
    expect(fx._crashLight.intensity).toBe(0);
    expect(fx._fireMesh.count).toBe(0);
    step(5);
    expect(fx._fireMesh.count).toBe(0);
    expect(fx._crashLight.intensity).toBe(0);
  });

  it("frozen updates (paused replay) neither age nor spawn a fire", () => {
    const { fx, car, cam } = rig();
    const id = fx.emitWorldFire([0, 0, 5], 1, 10);
    const slot = fx.getWorldFires().find((f) => f.id === id);
    const state = { tick: 1, speed: 0, linVel: [0, 0, 0], wheels: Array.from({ length: 4 }, () => ({ pos: [0, 0.3, 0], compression: 0.05, slipAngle: 0, slipRatio: 0 })) };
    for (let i = 0; i < 30; i++) fx.update({ state, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, frozen: true });
    expect(slot.age).toBe(0);
    expect(slot.active).toBe(true);
  });

  it("burns on behind the results screen when frozen updates bring world time, and only then", () => {
    seedRandom();
    const { fx, step } = rig();
    const id = fx.emitWorldFire([0, 0, 5], 1, 10);
    const slot = fx.getWorldFires().find((f) => f.id === id);
    step(60);
    const age = slot.age;
    const snapshot = () => fx._smokePool.filter((p) => p.alive).map((p) => [p.age, p.pos.x, p.pos.y, p.pos.z]);
    const still = snapshot();
    expect(still.length).toBeGreaterThan(5);
    for (const worldDtSec of [null, undefined, 0]) step(30, 1 / 60, { frozen: true, worldDtSec });
    expect(slot.age).toBe(age);
    expect(snapshot()).toEqual(still);

    step(60, 1 / 60, { frozen: true, worldDtSec: 1 / 60 });
    expect(slot.age).toBeCloseTo(age + 1, 5);
    expect(snapshot()).not.toEqual(still);
    expect(alive(fx._firePool)).toBeGreaterThan(5);
    // World time does not run twice while the race itself is running, and a long frame is capped
    step(60, 1 / 60, { worldDtSec: 1 / 60 });
    expect(slot.age).toBeCloseTo(age + 2, 5);
    step(1, 1 / 60, { frozen: true, worldDtSec: 3 });
    expect(slot.age).toBeCloseTo(age + 2.05, 5);
    // It goes out on time
    step(60 * 9, 1 / 60, { frozen: true, worldDtSec: 1 / 60 });
    expect(slot.active).toBe(false);
  });
});

describe("RaceEffects fire against a wall", () => {
  // The wall face lies 0.6 m behind the fire, as app.js places it
  const wallFire = (normal, intensity = 1.2) => {
    seedRandom(3);
    const r = rig();
    const pos = new THREE.Vector3(12, 0.4, -30);
    r.cam.position.set(pos.x + (normal?.[0] ?? 0) * 12, 3, pos.z + (normal?.[2] ?? 1) * 12);
    const id = r.fx.emitWorldFire(pos, intensity, 60, normal);
    const [nx, , nz] = normal ?? [0, 0, 1];
    const out = (p) => (p.pos.x - pos.x) * nx + (p.pos.z - pos.z) * nz;
    const along = (p) => -(p.pos.x - pos.x) * nz + (p.pos.z - pos.z) * nx;
    return { ...r, id, out, along };
  };
  /** Extent of a pool over `sec` seconds: out from the wall and along it. */
  const extent = (r, pool, sec, fresh = Infinity) => {
    const e = { min: Infinity, max: -Infinity, wide: 0, n: 0 };
    for (let f = 0; f < sec * 60; f++) {
      r.step(1);
      for (const p of r.fx[pool]) {
        if (!p.alive || p.age > fresh) continue;
        const d = r.out(p);
        e.min = Math.min(e.min, d);
        e.max = Math.max(e.max, d);
        e.wide = Math.max(e.wide, Math.abs(r.along(p)));
        e.n++;
      }
    }
    return e;
  };

  it("keeps flames, smoke and embers on the track side, in a strip along the wall", () => {
    for (const normal of [[0, 0, 1], [-1, 0, 0], [0.6, 0, -0.8]]) {
      const flames = extent(wallFire(normal), "_firePool", 8);
      expect(flames.n).toBeGreaterThan(5000);
      expect(flames.min).toBeGreaterThan(-0.7); // no more than licking the face of the wall
      expect(flames.max).toBeLessThan(1.6);
      expect(flames.wide).toBeGreaterThan(1.8);
      const smoke = extent(wallFire(normal), "_smokePool", 8, 0.05);
      expect(smoke.n).toBeGreaterThan(100);
      expect(smoke.min).toBeGreaterThan(0);
      expect(smoke.max).toBeLessThan(1);
      const embers = extent(wallFire(normal), "_sparkPool", 8);
      expect(embers.n).toBeGreaterThan(100);
      expect(embers.min).toBeGreaterThan(-0.7);
      expect(embers.max).toBeLessThan(1.6);
    }
  });

  it("burns as a round fire in the open", () => {
    const flames = extent(wallFire(null), "_firePool", 8);
    expect(flames.min).toBeLessThan(-1.5);
    expect(flames.max).toBeGreaterThan(1.5);
  });

  it("smolders on the track side too once it has been put out", () => {
    const r = wallFire([0, 0, 1]);
    r.step(60);
    expect(r.fx.suppressWorldFire(r.id, 1)).toBe(0);
    const smoke = extent(r, "_smokePool", 4, 0.02);
    expect(smoke.n).toBeGreaterThan(8);
    expect(smoke.min).toBeGreaterThan(-0.6);
  });
});

describe("RaceEffects.emitExtinguisherSpray", () => {
  it("emits a rate-limited white powder cloud along the nozzle direction", () => {
    const { fx, step } = rig();
    const smoke0 = alive(fx._smokePool);
    const n = fx.emitExtinguisherSpray(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -0.2, 1), 1.0);
    expect(n).toBeGreaterThan(0);
    const fresh = fx._smokePool.filter((p) => p.alive);
    expect(fresh.length).toBe(smoke0 + n);
    const puff = fresh[fresh.length - 1];
    expect(puff.vel.z).toBeGreaterThan(2);
    expect(puff.r).toBeGreaterThan(0.7); // near-white powder (linear)
    // Token bucket: a burst of calls in one frame cannot exceed the bucket
    let total = n;
    for (let i = 0; i < 30; i++) total += fx.emitExtinguisherSpray([0, 1, 0], [0, 0, 1], 1.5);
    expect(total).toBeLessThanOrEqual(24);
    step(30); // refills
    expect(fx.emitExtinguisherSpray([0, 1, 0], [1, 0, 0], 1)).toBeGreaterThan(0);
    expect(fx.emitExtinguisherSpray([0, 1, 0], [0, 0, 0], 1)).toBe(0);
    expect(fx.emitExtinguisherSpray([NaN, 1, 0], [0, 0, 1], 1)).toBe(0);
  });

  it("holds two marshals spraying every frame to about 90 puffs a second", () => {
    const { fx, step } = rig();
    let first = 0, later = 0;
    for (let f = 0; f < 120; f++) {
      const n = fx.emitExtinguisherSpray([0, 1, 0], [0, 0, 1], 1.2) + fx.emitExtinguisherSpray([4, 1, 0], [0, 0, 1], 1.2);
      if (f < 60) first += n; else later += n;
      step(1);
    }
    expect(first).toBeLessThanOrEqual(24 + 90);
    expect(later).toBeLessThanOrEqual(91);
    expect(later).toBeGreaterThan(75); // and not much less, or the nozzles stutter
  });

  it("gives every puff the ground height below the nozzle, also when sprayed downwards", () => {
    const { fx } = rig();
    const ground = 7.3;
    const before = new Set(fx._smokePool.filter((p) => p.alive));
    const n = fx.emitExtinguisherSpray([0, ground + 1.1, 0], [0, -0.5, 1], 1, ground);
    const puffs = fx._smokePool.filter((p) => p.alive && !before.has(p));
    expect(puffs).toHaveLength(n);
    for (const p of puffs) expect(p.groundY).toBe(ground);
    // Without a height each puff is taken to start just above the grass
    const free = fx.emitExtinguisherSpray([50, 1, 0], [0, 0, 1], 1);
    expect(free).toBeGreaterThan(0);
    for (const p of fx._smokePool.filter((q) => q.alive && q.pos.x > 40)) expect(p.groundY).toBeLessThan(p.pos.y);
  });
});

describe("RaceEffects puffs", () => {
  it("fades tyre smoke, brake dust and spray out at the road and every other puff at the ground under it", () => {
    const road = 5;
    const dust = (p) => p.r + p.g + p.b < 0.2;
    // Locked wheels, wheels on the edge of locking, a wet road
    for (const [slipRatio, wet, dusty] of [[-0.8, 0, false], [-0.1, 0, true], [0, 1, false]]) {
      const { fx, step } = rig();
      fx.setWorld({ ground: () => road });
      const wheels = Array.from({ length: 4 }, (_, w) => ({
        pos: [w % 2 ? 0.84 : -0.84, road + 0.33, w < 2 ? 1.3 : -1.3], compression: 0.05, slipAngle: 0, slipRatio,
      }));
      const car = new THREE.Group();
      car.position.set(0, road + 0.33, 0);
      for (let k = 0; k < 20; k++) {
        if (wet) { car.position.z += 0.5; for (const w of wheels) w.pos[2] += 0.5; } // the water is laid over the way the car comes
        step(1, 1 / 60, { state: { tick: 10, speed: 30, linVel: [0, 0, 30], wheels }, carGroup: car, brake: wet ? 0 : 1, wetness: wet });
      }
      // Spray has its own puffs (wake-spray.js): aKind.x is the height of the road under each
      const water = fx.spray.mesh.geometry.attributes, wetPuffs = [];
      for (let i = 0; i < water.aBorn.count; i++) if (water.aBorn.getW(i) >= -2) wetPuffs.push({ r: 1, g: 1, b: 1, groundY: water.aKind.getX(i) });
      const puffs = wet ? wetPuffs : fx._smokePool.filter((p) => p.alive);
      if (!wet) expect(wetPuffs).toEqual([]);
      expect(puffs.length).toBeGreaterThan(dusty ? 20 : 40);
      expect(puffs.filter(dust).length > 0, `slip ${slipRatio}`).toBe(dusty); // a disc that stands still grinds nothing off its pads
      for (const p of puffs) expect(Math.abs(p.groundY - road)).toBeLessThan(0.05);
    }
    const { fx } = rig();
    fx.setWorld({ ground: (x) => road + 0.1 * x });
    expect(fx._spawnSmoke(new THREE.Vector3(10, road + 3, 0), new THREE.Vector3(), 0.3, 2, 1, 0xffffff).groundY).toBeCloseTo(road + 1, 6);
  });
});

describe("RaceEffects held still", () => {
  it("throws no new spray in the rain, wherever the wheels are", () => {
    const { fx, step } = rig();
    const wheels = Array.from({ length: 4 }, () => ({ pos: null, compression: 0.05, slipAngle: 0, slipRatio: 0 }));
    step(5, 1 / 60, { state: { tick: 10, speed: 40, linVel: [0, 0, 40], wheels }, wetness: 1, frozen: true, worldDtSec: 1 / 60 });
    expect(fx._smokePool.some((p) => p.alive)).toBe(false);
    expect(fx.spray.mesh.visible).toBe(false);
  });
});

describe("RaceEffects.updateRivals", () => {
  const lockup = [{ id: "a", pos: [0, 0.3, 0], yaw: 0, v: 40, gear: 6, lockupIntensity: 1, lockupSide: 1 }];
  const smokeFrom = (away, fov) => {
    const { fx, step } = rig(), camera = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 2000);
    camera.position.set(0, 3, away);
    step(1, 1 / 60, { camera });
    for (let i = 0; i < 20; i++) fx.updateRivals(1 / 60, lockup, 0, 1, camera.position);
    return alive(fx._smokePool);
  };
  it("asks how large a car is in the picture, not how far away it stands", () => {
    expect(smokeFrom(300, 60)).toBe(0);
    expect(smokeFrom(300, 8)).toBeGreaterThan(5);
    expect(smokeFrom(40, 60)).toBeGreaterThan(5);
  });

  it("gives every rival its water by its model, as far off as it may be", () => {
    const { fx, step, scene } = rig();
    const cars = [20, 350, 900].map((z) => { const c = new THREE.Group(); c.userData.isAICar = true; c.position.set(8, 0.3, z); scene.add(c); return c; });
    for (let k = 0; k < 30; k++) { for (const c of cars) c.position.z += 1; step(1, 1 / 60, { wetness: 1, state: { tick: 1, speed: 0, linVel: [0, 0, 0], wheels: Array.from({ length: 4 }, () => ({ pos: [0, 0.33, -60], compression: 0, slipAngle: 0, slipRatio: 0 })) } }); }
    const at = fx.spray.mesh.geometry.attributes.aBorn, near = (z) => Array.from({ length: at.count }, (_, i) => i).filter((i) => at.getW(i) > -10 && Math.abs(at.getZ(i) - z) < 90).length;
    for (const z of [20, 350, 900]) expect(near(z), `${z} m`).toBeGreaterThan(50);
  });
});

describe("DestructionManager.smashSpectatorArea", () => {
  it("throws seats, cups, railing and a sponsor board without touching colliders", () => {
    const scene = new THREE.Scene();
    const fx = new RaceEffects(scene);
    const dm = new DestructionManager(scene, null, [], null, null, fx);
    const shards0 = dm._shardPool.items.filter((s) => s.active).length;
    const n = dm.smashSpectatorArea(new THREE.Vector3(5, 0.6, 5), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 30), 1.1);
    expect(n).toBeGreaterThan(20);
    expect(dm._shardPool.items.filter((s) => s.active).length).toBeGreaterThan(shards0 + 15);
    expect(dm._foamPool.items.filter((s) => s.active).length).toBeGreaterThan(0);
    for (let f = 0; f < 10; f++) dm.update(1 / 60);
    expect(dm._shardPool.mesh.visible).toBe(true);
    // Fan-zone variant skips seats; bad input is a no-op
    expect(dm.smashSpectatorArea([0, 0, 0], [1, 0, 0], null, 0.8, { seats: false })).toBeGreaterThan(0);
    expect(dm.smashSpectatorArea(null)).toBe(0);
    dm.reset();
    expect(dm._shardPool.mesh.count).toBe(0);
  });

  it("tears seats, cups and railing off the stand, behind the wall that was hit", () => {
    const { dm, smash, rel, pos } = standRig();
    expect(smash()).toBe(loose(dm._shardPool).length + loose(dm._foamPool).length);
    const items = loose(dm._shardPool);
    const count = (palette) => items.filter((it) => palette.includes(it.hex)).length;
    expect(count(SEATS)).toBeGreaterThanOrEqual(12);
    expect(count(CUPS)).toBeGreaterThanOrEqual(10);
    expect(count(RAILS)).toBeGreaterThanOrEqual(4);
    expect(count([...SEATS, ...CUPS, ...RAILS])).toBe(items.length);
    for (const it of items) {
      const nums = [it.pos, it.vel, it.angVel, it.scale].flatMap((v) => [v.x, v.y, v.z]);
      expect(nums.every(Number.isFinite)).toBe(true);
      expect(rel(it.pos)[1]).toBeLessThan(0);
      expect(it.pos.y).toBeGreaterThan(pos.y);
    }
    // A harder hit throws more; a fan zone has no seats to throw
    const soft = standRig();
    expect(soft.smash(0.5)).toBeLessThan(items.length);
    const fans = standRig();
    fans.smash(1.3, 0, { seats: false, board: true, rail: true });
    expect(loose(fans.dm._shardPool).some((it) => SEATS.includes(it.hex))).toBe(false);
  });

  it("bursts the sponsor board along the wall and back towards the track", () => {
    for (const angle of [0, 0.8, 2.1, 4]) {
      const { dm, smash, rel, run } = standRig({ angle });
      smash(1.3, 20);
      const chunks = loose(dm._foamPool);
      expect(chunks).toHaveLength(14);
      const start = chunks.map((c) => rel(c.pos));
      const span = (k) => Math.max(...start.map((p) => p[k])) - Math.min(...start.map((p) => p[k]));
      expect(span(0)).toBeGreaterThan(1.5);
      expect(span(1)).toBeLessThan(0.4);
      expect(Math.min(...start.map((p) => p[1]))).toBeGreaterThan(0);
      run(3);
      const end = chunks.map((c) => rel(c.pos));
      expect(end.filter((p) => p[1] > 0).length).toBeGreaterThanOrEqual(12);
      expect(Math.max(...end.map((p) => p[1]))).toBeGreaterThan(1.5);
      // ... and slides on the way the car was going
      const mean = (pts) => pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
      expect(mean(end)).toBeGreaterThan(mean(start) + 0.8);
    }
  });

  it("lets what lands in the seats come to rest on the steps", () => {
    const { dm, stand, smash, run, ground } = standRig();
    smash(1.5);
    run(12);
    let inside = 0, raised = 0;
    for (const it of loose(dm._shardPool)) {
      const dx = it.pos.x - stand.x, dz = it.pos.z - stand.z;
      const back = dx * stand.fx + dz * stand.fz, along = dx * stand.rx + dz * stand.rz;
      expect(it.sleeping).toBe(true);
      if (back <= 0.05 || back >= stand.depth || Math.abs(along) >= stand.halfL) {
        expect(it.pos.y - ground(it.pos.x, it.pos.z)).toBeLessThan(0.6);
        continue;
      }
      const row = Math.min(stand.tiers, Math.floor(back / stand.stepD) + 1);
      const above = it.pos.y - (stand.y + row * stand.stepH);
      inside++;
      if (row > 1) raised++;
      expect(above).toBeGreaterThan(-0.01);
      expect(above).toBeLessThan(0.6);
    }
    expect(inside).toBeGreaterThan(5);
    expect(raised).toBeGreaterThan(1);
  });

  it("leaves wreckage on the stand front until reset, in one mesh however often it is hit", () => {
    const { scene, dm, smash, run, wreck, rel } = standRig();
    const objects = () => { let n = 0; scene.traverse(() => n++); return n; };
    const total = objects();
    const mesh = wreck();
    expect(mesh.isInstancedMesh).toBe(true);
    expect(mesh.visible).toBe(false);
    smash(1.3, 0, { seats: false }); // a fan zone has no wall to break
    expect(mesh.count).toBe(0);
    smash();
    const pieces = mesh.count;
    expect(mesh.visible).toBe(true);
    expect(pieces).toBeGreaterThanOrEqual(6);
    const m = new THREE.Matrix4(), p = new THREE.Vector3();
    for (let i = 0; i < pieces; i++) {
      mesh.getMatrixAt(i, m);
      const [along, out] = rel(p.setFromMatrixPosition(m));
      expect(Math.abs(along)).toBeLessThan(3.5);
      expect(out).toBeGreaterThan(0);
      expect(out).toBeLessThan(3);
    }
    run(20);
    expect(mesh.count).toBe(pieces);
    for (let i = 0; i < 8; i++) smash();
    expect(mesh.count).toBeLessThanOrEqual(mesh.instanceMatrix.count);
    expect(mesh.count).toBeGreaterThan(pieces);
    expect(objects()).toBe(total);

    dm.reset();
    expect(mesh.visible).toBe(false);
    expect(mesh.count).toBe(0);
    expect(loose(dm._shardPool)).toHaveLength(0);
    smash();
    expect(mesh.count).toBe(pieces);
  });

  /** Share of each flat piece (scorch mark and boards) whose upper side shows above the ground, and its highest point. */
  const flatPieces = ({ wreck, ground }) => {
    const mesh = wreck(), m = new THREE.Matrix4(), q = new THREE.Vector3(), up = new THREE.Vector3();
    mesh.geometry.computeBoundingBox();
    const { min, max } = mesh.geometry.boundingBox;
    const out = [];
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      up.setFromMatrixColumn(m, 2).normalize();
      if (Math.abs(up.y) < 0.8) continue; // standing panel or rail
      const z = up.y > 0 ? max.z : min.z;
      let shown = 0, high = -Infinity;
      for (let a = 0; a < 9; a++) {
        for (let b = 0; b < 9; b++) {
          q.set(min.x + (max.x - min.x) * a / 8, min.y + (max.y - min.y) * b / 8, z).applyMatrix4(m);
          const h = q.y - ground(q.x, q.z);
          if (h > 0) shown++;
          high = Math.max(high, h);
        }
      }
      out.push({ shown: shown / 81, high });
    }
    return out;
  };

  it("lays the scorch mark and the torn-off boards on level ground", () => {
    const r = standRig();
    r.smash();
    r.run(2); // the boards topple first
    const flatOnes = flatPieces(r);
    expect(flatOnes).toHaveLength(4);
    for (const { shown, high } of flatOnes) {
      expect(shown).toBeGreaterThan(0.75);
      expect(high).toBeLessThan(0.35);
    }
  });

  it("lays them on the bank in front of a corner terrace, not underneath it", () => {
    // The verge below the terraces climbs towards the track by 11 to 15 cm per metre
    const r = standRig({ slope: 0.13, tiers: 4, halfL: 9 });
    r.smash();
    r.run(2);
    const flatOnes = flatPieces(r);
    expect(flatOnes).toHaveLength(4);
    for (const { shown, high } of flatOnes) {
      expect(shown).toBeGreaterThan(0.4);
      expect(high).toBeLessThan(0.4);
    }
  });
});

describe("engine smoke", () => {
  it("puts a trail behind a dead engine that is seen from far, not the wisp of a grill", () => {
    const fx = new RaceEffects(new THREE.Scene()), at = new THREE.Vector3(0, 1, 0);
    const seen = (emit) => {
      for (const p of fx._smokePool) p.alive = false;
      for (let k = 0; k < 20; k++) emit();
      return fx._smokePool.reduce((sum, p) => sum + (p.alive ? p.size1 * p.size1 * p.peakAlpha : 0), 0);
    };
    const engine = seen(() => fx.emitEngineSmoke(at, 1)), stands = seen(() => fx.emitEngineSmoke(at, 0.25)), grill = seen(() => fx.emitGrillSmoke(at, 1));
    expect(engine).toBeGreaterThan(5 * grill);
    expect(engine).toBeGreaterThan(3 * stands);
    expect(stands).toBeGreaterThan(0);
  });
});

describe("particle pool ranges", () => {
  const names = ["smoke", "spark", "fire", "pebble", "visorShrapnel"];

  it("never reads a particle slot on a clear frame or after reset", () => {
    const { fx, step } = rig();
    let reads = 0;
    for (const name of names) {
      const k = "_" + name + "Pool";
      fx[k] = new Proxy(fx[k], { get(pool, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) ++reads;
        return pool[key];
      } });
    }
    step(5);
    expect(reads).toBe(0);
    fx.emitImpactBurst([0, .5, 0], [0, 0, 1], 1);
    fx.emitCockpitShrapnel();
    step();
    expect(reads).toBeGreaterThan(0);
    fx.reset();
    reads = 0;
    step(3);
    expect(reads).toBe(0);
  });

  it("matches a full scan down to the displayed transforms and colours", () => {
    function capture(full) {
      seedRandom(21);
      const { fx, step } = rig(), hash = createHash("sha256");
      for (const name of names) fx["_" + name + "Cursor"] = fx["_" + name + "Pool"].length - 2;
      for (let i = 0; i < 120; ++i) {
        if (i === 0) fx.emitWorldFire([0, 0, 6], 1, 3);
        if (i === 75) fx.reset();
        if (i < 8 || i === 80) {
          fx.emitImpactBurst([0, .5, 0], [0, 0, 1], 1, 1);
          fx.emitCockpitShrapnel();
        }
        if (full) for (const name of names) {
          const span = fx["_" + name + "Span"];
          span.first = 0;
          span.end = span.size;
        }
        step(1, 1 / 60, { frozen: i % 17 === 4 });
        for (const name of names) {
          const key = "_" + name, mesh = fx[key + "Mesh"];
          hash.update([name, mesh.count, mesh.visible, fx[key + "Cursor"]].join("/") + "\n");
          for (const attr of [mesh.instanceMatrix, mesh.instanceColor, fx[key + "ColAttr"],
            fx[key + "MetaAttr"], fx[key + "GroundAttr"]]) {
            if (attr?.array) hash.update(attr.array.subarray(0, mesh.count * attr.itemSize));
          }
        }
      }
      return hash.digest("hex");
    }
    expect(capture(false)).toEqual(capture(true));
  });

  it("keeps the live range through wraparound, ricochets, pauses and expiry", () => {
    const { fx, step } = rig();
    seedRandom();
    const pos = new THREE.Vector3(0, .04, 0), v = new THREE.Vector3(2, -7, 2);
    for (const name of names) fx["_" + name + "Cursor"] = fx["_" + name + "Pool"].length - 2;
    fx.emitCockpitShrapnel();
    for (let i = 0; i < 4; ++i) {
      fx._spawnSmoke(pos, v, .2, .7, .4, 0xffffff);
      fx._spawnSpark(pos, v, .4, 0, 2, 1, 0, 1, .5, 0);
      fx._spawnFire(pos, v, .1, .2, .3);
      fx._spawnPebble(pos, v, 0);
    }
    step(1, 1 / 60, { frozen: true });
    expect(alive(fx._visorShrapnelPool)).toBeGreaterThan(0);
    step();
    expect(fx._sparkPool.some(p => p.alive && p.isChild && p.age > 0)).toBe(true);
    for (let i = 0; i < 90; ++i) {
      step(1, 1 / 30);
      for (const name of names) {
        const pool = fx["_" + name + "Pool"], span = fx["_" + name + "Span"];
        const first = pool.findIndex(p => p.alive), last = pool.findLastIndex(p => p.alive);
        if ((first === -1 ? pool.length : first) !== span.first || last + 1 !== span.end)
          throw Error(name + " missed a live particle at frame " + i);
      }
    }
    for (const name of names) expect(alive(fx["_" + name + "Pool"])).toBe(0);
  });
});
