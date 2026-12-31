import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting, WORLD_ATMO, lampsNear } from "../public/js/lighting.js";
import { CameraFlight } from "../public/js/effects.js";

beforeEach(() => {
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}  }) }),
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** Light of the lamps on the ground, read back from the baked map as the shader does. */
function lampAt(x, z) {
  const { data, width, height } = WORLD_ATMO.uCircuitLightMap.value.image, b = WORLD_ATMO.uCircuitBounds.value;
  const u = Math.floor((x - b.x) * b.z * width), v = Math.floor((z - b.y) * b.w * height);
  if (u < 0 || v < 0 || u >= width || v >= height) return 0;
  return THREE.DataUtils.fromHalfFloat(data[(v * width + u) * 4]) * 8;
}

const ROAD = 14, HALF = 7; // a straight road along x, 14 m wide, with masts every 45 m on one side
function circuit(key = "night") {
  const scene = new THREE.Scene(), car = new THREE.Group(), xs = [0, 45, 90, 135, 180];
  scene.fog = new THREE.Fog(0x000000, 8, 100);
  scene.add(car);
  const panels = new THREE.InstancedMesh(new THREE.PlaneGeometry(3, 1).translate(0, 15, 2), new THREE.MeshStandardMaterial(), xs.length);
  panels.name = "Circuit floodlights";
  xs.forEach((x, i) => panels.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0)));
  scene.add(panels);
  const center = Array.from({ length: 60 }, (_, i) => [i * 5 - 60, 0, ROAD]);
  const lighting = new Lighting(scene, car, [], null, { center, width: center.map(() => 2 * HALF), S: center.length });
  lighting.override = key;
  lighting.update(1);
  return { scene, car, lighting };
}

describe("a floodlit night", () => {
  it("lights the road evenly from edge to edge and lets the land behind the fence fall into the dark", () => {
    circuit();
    const road = [];
    for (let x = 0; x <= 180; x += 3) for (const z of [ROAD - 5, ROAD, ROAD + 5]) road.push(lampAt(x, z));
    const low = Math.min(...road), high = Math.max(...road);
    expect(low).toBeGreaterThan(3.5);
    expect(low / high).toBeGreaterThan(0.75);
    let beyond = 0;
    for (let x = 0; x <= 180; x += 3) beyond = Math.max(beyond, lampAt(x, ROAD + HALF + 30));
    expect(beyond).toBeLessThan(low * 0.2);
  });

  it("is white light under a black sky", () => {
    const { lighting } = circuit(), sky = lighting.domeUniforms;
    for (const key of ["topColor", "horizonColor"]) {
      const c = sky[key].value;
      expect(Math.max(c.r, c.g, c.b)).toBeLessThan(0.02);
      expect(c.b).toBeLessThan(c.r * 2.6); // hardly blue
    }
  });

  it("says where the nearest lamps throw a car's shadows, never with a jump", () => {
    circuit();
    const out = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()], was = out.map(() => new THREE.Vector4());
    lampsNear(60, 0, ROAD, out);
    expect(out.filter((o) => o.w > 0).length).toBeGreaterThan(1);
    expect(out[0].x).toBeGreaterThan(0); // the nearest mast stands at 45: the shadow falls away from it
    expect(out[0].z).toBeGreaterThan(0);
    expect(out[0].w + out[1].w + out[2].w).toBeLessThanOrEqual(1);
    // Every shadow keeps its lamp, or has none left to show when another lamp takes its place
    for (let x = 20; x < 160; x += 0.25) {
      out.forEach((o, i) => was[i].copy(o));
      lampsNear(x, 0, ROAD, out);
      if (x === 20) continue;
      const sum = (list, f) => list.reduce((s, o) => s + o.w * f(o), 0);
      for (const f of [(o) => o.x, (o) => o.z, () => 1]) expect(Math.abs(sum(out, f) - sum(was, f))).toBeLessThan(0.05);
    }
  });

  it("lets the drawn shadows fall away from the lamps and swing from one to the next", () => {
    const { car, lighting } = circuit(), cast = WORLD_ATMO.uLampCast.value, way = new THREE.Vector3();
    expect(WORLD_ATMO.uLampAim.value).toBeCloseTo(1, 2);
    let last = null, most = 0;
    const seen = [];
    for (let x = 30; x <= 105; x += 0.5) {
      car.position.set(x, 0, ROAD);
      lighting.update(2);
      expect(cast.w).toBeGreaterThan(0.9);
      expect(cast.z).toBeLessThan(-0.2); // the masts stand at z = 0, the road at 14
      expect(cast.y).toBeGreaterThan(0.5);
      expect(Math.hypot(cast.x, cast.z)).toBeGreaterThan(0.4); // never straight down: between two lamps a car keeps a shadow beside it
      if (last) most = Math.max(most, Math.acos(Math.min(1, last.dot(way.set(cast.x, cast.y, cast.z)))));
      last = (last ?? new THREE.Vector3()).set(cast.x, cast.y, cast.z);
      seen.push(cast.x);
    }
    expect(most).toBeLessThan(0.12); // radians for half a metre: a swing, never a jump
    expect(Math.max(...seen)).toBeGreaterThan(0.25); // towards the mast ahead
    expect(Math.min(...seen)).toBeLessThan(-0.25); // and back to the one behind
    // the moon keeps its own place for the land
    expect(lighting.sun.position.clone().sub(lighting.sun.target.position).normalize().dot(lighting._dir)).toBeCloseTo(1, 5);
    lighting.setQuality("low");
    lighting.update(3);
    expect(WORLD_ATMO.uLampAim.value).toBe(0); // the low step keeps the one light from the moon's side
    lighting.setQuality("high");
  });

  it("picks the lamps that lie on the road as sheen and streaks, each fading in from nothing", () => {
    const { car, lighting } = circuit(), glint = WORLD_ATMO.uLampGlint.value;
    let was = null;
    for (let x = 0; x <= 180; x += 1) {
      car.position.set(x, 0, ROAD);
      lighting.update(2);
      const now = new Map(glint.filter((g) => g.w > 0).map((g) => [g.x, g.w]));
      expect(now.size).toBeGreaterThan(1);
      if (was) for (const [k, w] of now) if (!was.has(k)) expect(w).toBeLessThan(0.06);
      was = now;
    }
    lighting.override = "midday";
    lighting.update(3);
    expect(glint.every((g) => g.w === 0)).toBe(true);
  });

  it("throws no lamp shadows by day", () => {
    circuit("midday");
    const out = [new THREE.Vector4(1, 1, 1, 1), new THREE.Vector4(), new THREE.Vector4()];
    lampsNear(60, 0, ROAD, out);
    expect(out.every((o) => o.w === 0)).toBe(true);
  });
});

describe("rain past the lens", () => {
  const camera = (x = 0, y = 1, z = 0, yaw = 0) => ({ position: new THREE.Vector3(x, y, z), quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)) });

  it("follows the camera's own flight, not the car's", () => {
    const flight = new CameraFlight();
    for (let i = 0; i < 60; i++) flight.step(camera(0, 1, i * 60 / 60), 1 / 60, 60, 0); // 60 m/s along z
    expect(flight.speed.z).toBeCloseTo(60, 1);
    expect(flight.speed.x).toBeCloseTo(0, 1);
    for (let i = 0; i < 60; i++) flight.step(camera(500, 4, 0, i * 0.01), 1 / 60, 0, 0); // a camera on a tripod that turns
    expect(flight.speed.length()).toBeLessThan(0.1);
    expect(flight.turn.y).toBeCloseTo(0.6, 2);
    expect(Math.abs(flight.turn.x) + Math.abs(flight.turn.z)).toBeLessThan(1e-6);
  });

  it("starts at once with the car's speed after a cut and holds still while the game is paused", () => {
    const flight = new CameraFlight();
    flight.step(camera(0, 1, 0), 1 / 60, 0, 50);
    expect(flight.speed.toArray()).toEqual([0, 0, 50]);
    flight.step(camera(400, 1, 0), 1 / 60, 30, 0);
    expect(flight.speed.toArray()).toEqual([30, 0, 0]);
    flight.step(camera(400, 1, 0), 0, 0, 0);
    expect(flight.speed.toArray()).toEqual([30, 0, 0]);
  });
});
