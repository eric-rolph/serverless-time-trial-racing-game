import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { DestructionManager } from "../public/js/destruction.js";

// Loose pieces against the world: they land on the ground, stop at walls, and come from what was hit.

beforeEach(() => {
  const ctx = new Proxy({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  }, { get: (t, k) => (k in t ? t[k] : () => {}) });
  vi.stubGlobal("document", { createElement: () => ({ width: 64, height: 64, getContext: () => ctx }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const RAIL = 1, WALL = 2, POST = 7, MOVABLE = 10;
const STEEL = 1, CONCRETE = 2, PLASTIC = 6;

/** Colliders in the layout's own format: id = index + 1. */
const world = (list) => list.map((c, i) => ({ id: i + 1, yaw: 0, mass: 0, breakSpeed: 0, deformMax: 0, ...c }));

function rig(colliders = [], { ground = () => 0, dw = null, layout = null, car = null, track = null } = {}) {
  const scene = new THREE.Scene();
  const ambience = { userData: { sampleGroundHeight: ground, worldColliders: colliders, layout, destructibleWorld: dw } };
  if (car) scene.add(car);
  const dm = new DestructionManager(scene, car, [], ambience, track, null);
  const run = (sec, pose = null) => {
    for (let f = 0; f < sec * 60; f++) dm.update(1 / 60, null, null, pose?.(f / 60) ?? null, pose ? new THREE.Quaternion() : null);
  };
  const objects = () => { let n = 0; scene.traverse(() => n++); return n; };
  return { scene, dm, run, objects, ground };
}

const pools = (dm) => ({ panel: dm._panelPool, pole: dm._polePool, bit: dm._bitPool, tyre: dm._tirePool, cloth: dm._clothPool, shard: dm._shardPool });
const live = (pool) => pool.items.filter((b) => b.active);
const rigid = (dm) => [dm._panelPool, dm._polePool, dm._bitPool, dm._tirePool].flatMap(live);

/** The eight corners of a body's box in the world. */
function corners(b) {
  const out = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    out.push(new THREE.Vector3(x * b.hx, y * b.hy, z * b.hz).applyQuaternion(b.quat).add(b.pos));
  }
  return out;
}
/** How deep a point sits inside an upright box, 0 when it is outside. */
function depthIn(c, p) {
  const s = Math.sin(c.yaw), k = Math.cos(c.yaw), dx = p.x - c.pos[0], dz = p.z - c.pos[2];
  const d = [c.half[0] - Math.abs(dx * k - dz * s), c.half[1] - Math.abs(p.y - c.pos[1]), c.half[2] - Math.abs(dx * s + dz * k)];
  return Math.max(0, Math.min(...d));
}

describe("debris and the world", () => {
  it("comes to rest on the ground, also on a slope", () => {
    const ground = (x, z) => 2 + 0.12 * x - 0.05 * z;
    const up = new THREE.Vector3(-0.12, 1, 0.05).normalize();
    const { dm, run } = rig([], { ground });
    for (let k = 0; k < 6; k++) {
      const p = new THREE.Vector3(k * 2, ground(k * 2, 0) + 1.2, 0), v = new THREE.Vector3(6, 2, k - 3);
      dm._spawnPanel(p, v, 1.1, 0.6, 0.5, 0xffffff, STEEL);
      dm._spawnPole(p, v, 1.4, 0.05, 0xffffff, STEEL);
      dm._spawnBit(p, v, [0xffffff, 0.3, 0.2, 0.2]);
      dm._spawnLooseTire({ pos: [p.x, p.y, 4], radius: 1.1, height: 0.3 }, new THREE.Vector3(1, 0, 0), 1);
    }
    run(20);
    const all = rigid(dm);
    expect(all).toHaveLength(24);
    for (const b of all) {
      dm._readRotation(b.quat);
      const gap = (b.pos.y - ground(b.pos.x, b.pos.z)) * up.y - dm._extent(b, up.x, up.y, up.z);
      expect(b.sleeping).toBe(true);
      expect(gap).toBeGreaterThan(-0.03);
      expect(gap).toBeLessThan(0.04);
    }
  });

  it("stops at walls and rails and never ends up inside them", () => {
    const list = world([
      { kind: WALL, material: CONCRETE, pos: [10, 0.6, 0], yaw: 0.35, half: [0.2, 0.6, 14] },
      { kind: RAIL, material: STEEL, pos: [-10, 0.62, 0], yaw: Math.PI / 2, half: [14, 0.62, 0.2] },
    ]);
    const { dm, run } = rig(list);
    for (let k = 0; k < 10; k++) {
      for (const side of [1, -1]) {
        const p = new THREE.Vector3(0, 0.7, k - 5), v = new THREE.Vector3(side * (12 + 4 * k), 1, 0);
        dm._spawnPanel(p, v, 0.8, 0.5, 0.4, 0xffffff, STEEL);
        dm._spawnBit(p, v, [0xffffff, 0.25, 0.2, 0.2]);
      }
      dm._spawnLooseTire({ pos: [6, 0.4, k - 5], radius: 0.33, height: 0.28 }, new THREE.Vector3(1, 0, 0), 2);
    }
    run(12);
    for (const b of rigid(dm)) {
      for (const c of list) {
        expect(depthIn(c, b.pos)).toBe(0);
        for (const p of corners(b)) expect(depthIn(c, p)).toBeLessThan(0.12);
      }
      // Thrown at chest height: some clear the wall, none tunnel through the rail and its fence
      expect(b.pos.x).toBeGreaterThan(-10);
    }
  });

  it("does not let a fast piece through a thin rail", () => {
    const { dm, run } = rig(world([{ kind: RAIL, material: STEEL, pos: [0, 0.62, 5], yaw: 0, half: [30, 0.62, 0.2] }]));
    for (let k = 0; k < 30; k++) {
      dm._spawnPanel(new THREE.Vector3(k - 15, 0.6, 0), new THREE.Vector3(0, 0, 60 + k), 0.4, 0.3, 0.3, 0xffffff, STEEL);
    }
    run(3);
    for (const b of live(dm._panelPool)) expect(b.pos.z).toBeLessThan(5);
  });

  it("rolls out loose tyres of a car's size, whatever outline the stack has", () => {
    const { dm } = rig();
    for (const radius of [0.2, 0.33, 1.1]) dm._spawnLooseTire({ pos: [0, 0, 0], radius, height: 0.9 }, new THREE.Vector3(1, 0, 0), 1);
    for (const b of live(dm._tirePool)) {
      expect(b.hx).toBeGreaterThanOrEqual(0.299);
      expect(b.hx).toBeLessThanOrEqual(0.361);
      expect(b.hy * 2).toBeLessThanOrEqual(0.341);
    }
  });

  it("follows what the physics has moved, lets pieces fall when their support goes, and puts it all back on reset", () => {
    const list = world([{ kind: MOVABLE, material: PLASTIC, tag: "table", pos: [0, 0.4, 0], half: [1, 0.4, 1] }]);
    const { dm, run } = rig(list);
    const bit = dm._spawnBit(new THREE.Vector3(0, 1.1, 0), new THREE.Vector3(), [0xffffff, 0.3, 0.2, 0.3]);
    run(4);
    expect(bit.sleeping).toBe(true);
    expect(bit.pos.y).toBeGreaterThan(0.8);
    const moved = [{ id: 1, awake: true, pos: [8, 0.4, 0], quat: [0, 0, 0, 1], vel: [0, 0, 0] }];
    moved.count = 1;
    dm.syncMoved(moved);
    for (let f = 0; f < 180; f++) { dm.syncMoved(moved); dm.update(1 / 60); }
    expect(bit.pos.y).toBeLessThan(0.25);
    const other = dm._spawnBit(new THREE.Vector3(3, 0.4, 0), new THREE.Vector3(12, 0, 0), [0xffffff, 0.3, 0.2, 0.3]);
    for (let f = 0; f < 180; f++) { dm.syncMoved(moved); dm.update(1 / 60); }
    expect(other.pos.x).toBeLessThan(7);
    dm.reset();
    expect(dm._world.byId.get(1)).toMatchObject({ x: 0, z: 0, on: true, loose: false });
    expect(rigid(dm)).toHaveLength(0);
  });
});

describe("wheels and panels of the car", () => {
  const carRig = () => {
    const car = new THREE.Group();
    car.userData.detachableParts = {};
    return rig([], { car });
  };
  const at = (x) => new THREE.Vector3(x, 0.55, 0);

  it("keeps about half of the lost wheels on their cables after a moderate hit", () => {
    let held = 0;
    for (let k = 0; k < 24; k++) {
      const { dm } = carRig();
      dm._rngState = (0x9e3779b1 * (k + 1)) >>> 0;
      dm.handleImpact({ colliderId: 0, kind: 2, material: CONCRETE, approachSpeed: 20, worldPos: [0, 0.4, 2], worldNormal: [0, 0, -1] }, at(0), [0, 0, 0, 1], [0, 0, 20], [0, 0, 0]);
      dm.syncCarParts(0b1111 << 10, at(0), [0, 0, 0, 1], [0, 0, 12], [0, 0, 0], []);
      held += dm._detachedWheels.filter((w) => w.body.tether).length;
    }
    expect(held / 96).toBeGreaterThan(0.3);
    expect(held / 96).toBeLessThan(0.7);
  });

  it("drags a tethered wheel along near its corner, and leaves it when the car is put back", () => {
    const { dm, run } = carRig();
    dm._rand = () => 0.3; // held
    dm.syncCarParts(1 << 11, at(0), [0, 0, 0, 1], [6, 0, 0], [0, 0, 0], []);
    const wheel = dm._detachedWheels[1].body;
    expect(wheel.tether).toBeTruthy();
    run(4, (t) => at(6 * t));
    expect(wheel.tether).toBeTruthy();
    expect(Math.abs(wheel.pos.x - 24)).toBeLessThan(2.6);
    dm.update(1 / 60, null, null, at(400), new THREE.Quaternion());
    dm.update(1 / 60, null, null, at(400), new THREE.Quaternion());
    expect(wheel.tether).toBeNull();
  });
});

describe("DestructionManager.smashItem", () => {
  const HALF = [1, 0.6, 0.8];
  const smash = (dm, tag, sev = 1, seed = 5) => dm.smashItem(tag, [4, 0, 0], 0.4, HALF, [18, 0, 3], sev, seed);

  it("throws what the thing is made of", () => {
    const count = (tag) => {
      const { dm } = rig();
      expect(smash(dm, tag)).toBeGreaterThan(0);
      const p = pools(dm);
      return Object.fromEntries(Object.entries(p).map(([k, v]) => [k, live(v).length]));
    };
    const coach = count("coach");
    expect(coach.panel).toBeGreaterThan(4);
    expect(coach.bit).toBeGreaterThan(2); // household things
    expect(coach.shard).toBeGreaterThan(20); // glass
    const tent = count("tent");
    expect(tent.cloth).toBeGreaterThan(1);
    expect(tent.pole).toBeGreaterThan(3);
    expect(tent.panel).toBe(0);
    const table = count("serving_table");
    expect(table.panel).toBe(0);
    expect(table.pole).toBeGreaterThan(5); // split boards and legs
    expect(table.bit).toBeGreaterThan(8); // food and plates
    expect(count("camp_chair").cloth).toBe(1);
  });

  it("knows every kind of loose thing in the layout, and ignores the rest", () => {
    const { dm } = rig();
    for (const tag of [
      "coach", "pickup", "awning", "gazebo", "grill", "prep_table", "serving_table", "table", "cooler", "camp_chair",
      "bin", "rope_post", "camp_flagpole", "booth", "food_truck", "tv_truck", "restroom", "umbrella_table", "tent",
      "small_tent", "parked_car", "jumbotron", "medical_car", "ambulance", "fire_pickup", "course_car", "stand_panel",
      "moped", "bike", "telly", "planter", "tyres", "hammock", "firebowl", "log", "paddling_pool",
    ]) expect(smash(dm, tag), tag).toBeGreaterThan(0);
    expect(smash(dm, "floodlight")).toBe(0);
    expect(dm.smashItem("coach", null)).toBe(0);
  });

  it("gives the same pieces for the same seed and more of them for a harder hit", () => {
    const shot = (sev, seed) => {
      const { dm } = rig();
      const n = smash(dm, "booth", sev, seed);
      return { n, pos: live(dm._panelPool).map((b) => b.pos.toArray()) };
    };
    expect(shot(1, 9)).toEqual(shot(1, 9));
    expect(shot(1, 9).pos).not.toEqual(shot(1, 10).pos);
    expect(shot(1.8, 9).n).toBeGreaterThan(shot(0.4, 9).n);
  });

  it("stays inside its pools however much is smashed, and empties them on reset", () => {
    const { dm, run, objects } = rig();
    const before = objects();
    for (let k = 0; k < 40; k++) {
      smash(dm, k % 2 ? "coach" : "tent", 2, k + 1);
      run(0.1);
    }
    expect(objects()).toBe(before);
    for (const p of Object.values(pools(dm))) {
      expect(live(p).length).toBeLessThanOrEqual(p.maxCount);
      for (const b of live(p)) expect(Number.isFinite(b.pos.x + b.pos.y + b.pos.z + b.quat.w)).toBe(true);
    }
    dm.reset();
    for (const p of Object.values(pools(dm))) expect(live(p)).toHaveLength(0);
  });
});

describe("what a hit throws up", () => {
  const list = world([
    { kind: MOVABLE, material: PLASTIC, tag: "serving_table", pos: [0, 0.45, 5], half: [0.9, 0.45, 0.38], breakSpeed: 1, item: 0 },
    { kind: MOVABLE, material: STEEL, tag: "coach", pos: [20, 1.6, 5], half: [4, 1.6, 1.25], breakSpeed: 7, item: 1 },
    { kind: POST, material: STEEL, pos: [40, 1, 5], half: [0.1, 1, 0.1], breakSpeed: 7 },
  ]);
  const layout = { items: [{ index: 0, tag: "serving_table", seed: 11 }, { index: 1, tag: "coach", seed: 12 }] };
  const hit = (dm, id, speed, broken = false) => {
    const c = list[id - 1];
    return dm.handleImpact({
      colliderId: id, kind: c.kind, material: c.material, approachSpeed: speed, flags: broken ? 1 : 0,
      worldPos: [c.pos[0], 0.4, c.pos[2] - c.half[2]], worldNormal: [0, 0, -1],
    }, [c.pos[0], 0.5, 2], [0, 0, 0, 1], [0, 0, speed], [0, 0, 0]);
  };

  it("asks the world for a broken thing once and frees its place", () => {
    const dw = { hitTireStack: vi.fn(), deformArmco: vi.fn(), breakObject: vi.fn(() => ({ type: "serving_table", tag: "serving_table" })) };
    const { dm } = rig(list, { dw, layout });
    hit(dm, 1, 14, true);
    expect(dw.breakObject).toHaveBeenCalledTimes(1);
    expect(dm._world.byId.get(1).on).toBe(false);
    expect(live(dm._bitPool).length).toBeGreaterThan(5);
    expect(live(dm._polePool).length).toBeGreaterThan(4);
  });

  it("tears panels and glass off a coach that only gets shoved", () => {
    const dw = { hitTireStack: vi.fn(), deformArmco: vi.fn(), breakObject: vi.fn(() => null) };
    const { dm } = rig(list, { dw, layout });
    hit(dm, 2, 22);
    const n = live(dm._panelPool).length;
    expect(n).toBeGreaterThan(1);
    expect(dm._world.byId.get(2).on).toBe(true);
    // They come off at the side that was struck, not out of the middle
    for (const b of live(dm._panelPool)) expect(b.pos.z).toBeLessThan(5);
  });

  it("throws no camp furniture when something else is hit", () => {
    const { dm } = rig(list, { layout });
    hit(dm, 3, 14, true);
    expect(live(dm._bitPool)).toHaveLength(0);
    expect(live(dm._clothPool)).toHaveLength(0);
  });
});

describe("DestructionManager.damageCar", () => {
  const rival = () => {
    const car = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.8, 4.4, 8, 5, 16), new THREE.MeshBasicMaterial());
    body.name = "AR-01 / rival body batch";
    car.add(body);
    const pivots = [0, 1, 2, 3].map(() => new THREE.Group());
    for (const p of pivots) car.add(p);
    const off = [false, false, false, false];
    car.userData = { attachedWheels: pivots, setWheelDetached: (w, d) => { off[w] = d; } };
    car.updateMatrixWorld(true);
    return { car, body, off, pivots };
  };

  it("dents where it was hit, more for a harder hit, and straightens exactly", () => {
    const bent = [];
    for (const sev of [0.4, 1.4]) {
      const { car, body } = rival();
      const { dm, run } = rig();
      const pos = body.geometry.attributes.position, before = Float32Array.from(pos.array);
      dm.damageCar(car, sev, [0, 0.1, 2.2], [0, 0, -1]);
      run(0.5);
      let front = 0, rear = 0;
      for (let i = 0; i < pos.count; i++) {
        const d = Math.hypot(pos.array[i * 3] - before[i * 3], pos.array[i * 3 + 1] - before[i * 3 + 1], pos.array[i * 3 + 2] - before[i * 3 + 2]);
        if (before[i * 3 + 2] > 0) front = Math.max(front, d);
        else rear = Math.max(rear, d);
      }
      expect(front).toBeGreaterThan(0.05);
      expect(rear).toBeLessThan(0.02);
      bent.push(front);
      dm.repairCar(car);
      run(0.1);
      expect(Array.from(pos.array)).toEqual(Array.from(before));
    }
    expect(bent[1]).toBeGreaterThan(bent[0]);
  });

  it("tears a wheel off a wreck when asked, and gives it back", () => {
    const { car, off, pivots } = rival();
    const { dm } = rig();
    expect(dm.damageCar(car, 1.4, [0.8, 0, 1.4], [-1, 0, 0])).toBe(-1);
    expect(dm.damageCar(car, 1.4, [0.8, 0, 1.4], [-1, 0, 0], { vel: [0, 0, 20], wheels: true })).toBe(1);
    expect(off).toEqual([false, true, false, false]);
    expect(pivots[1].visible).toBe(false);
    dm.reset();
    expect(off).toEqual([false, false, false, false]);
    expect(pivots[1].visible).toBe(true);
  });
});
