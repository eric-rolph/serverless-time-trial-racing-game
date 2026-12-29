import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting, WORLD_ATMO } from "../public/js/lighting.js";
import { balloonEnvelope, balloonFlight } from "../public/js/sky-balloons.js";

afterEach(() => vi.unstubAllGlobals());

it("projects a round crown from every azimuth with the original triangle budget", () => {
  const g = balloonEnvelope(), p = g.attributes.position;
  expect(g.index.count / 3).toBeLessThanOrEqual(504);
  // The rim seen along an orthographic sight line is the most distant
  // vertex along each screen axis. Sample the shoulder through the apex.
  let min = Infinity, max = -Infinity;
  for (let az = 0; az < 360; az += 3) for (let el = 0; el <= 90; el += 3) {
    const v = new THREE.Vector3().setFromSphericalCoords(1, (90 - el) * Math.PI / 180, az * Math.PI / 180);
    let edge = -Infinity;
    for (let i = 0; i < p.count; i++) {
      edge = Math.max(edge, p.getX(i) * v.x + (p.getY(i) - 8.6) * v.y + p.getZ(i) * v.z);
    }
    min = Math.min(min, edge);
    max = Math.max(max, edge);
  }
  expect(min).toBeGreaterThan(6.4 * 0.98);
  expect(max).toBeCloseTo(6.4, 4);
  // The open throat still meets the basket cables.
  const rim = [];
  for (let i = 0; i < p.count; i++) if (p.getY(i) <= 0) rim.push(Math.hypot(p.getX(i), p.getZ(i)));
  expect(Math.min(...rim)).toBeCloseTo(1.15, 5);
  expect(Math.max(...rim)).toBeCloseTo(1.15, 5);
});

it("waits for daylight, keeps both grounded through night and detail changes, and resumes their drift", () => {
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ({
      createRadialGradient: () => ({ addColorStop() {} }), fillRect() {},
    }) }),
  });
  const scene = new THREE.Scene(), car = new THREE.Group();
  scene.fog = new THREE.Fog(0, 8, 100);
  scene.add(car);
  const light = new Lighting(scene, car, [], null, {}, { updateSurface() {} });
  const balloons = [0.7, 3.6].map(phase => ({
    phase, group: new THREE.Group(), flame: new THREE.Mesh(),
    baseX: 40, baseY: 100, baseZ: -500,
  }));
  const flight = balloonFlight(balloons, WORLD_ATMO);
  const visible = expected => expect(balloons.map(b => b.group.visible)).toEqual([expected, expected]);
  function frame(preset, t) {
    light.override = preset;
    light.update(t);
    flight.update(t, light.wetness);
  }
  flight.setDetail("high");
  visible(false);
  frame("night", 0);
  for (const level of ["low", "high", "medium"]) {
    flight.setDetail(level);
    visible(false);
  }
  frame("midday", 1);
  visible(true);
  const start = balloons[0].group.position.clone();
  flight.setDetail("low");
  frame("golden", 12);
  visible(false);
  flight.setDetail("high");
  visible(true);
  expect(balloons[0].group.position.distanceTo(start)).toBeGreaterThan(1);
  frame("wet", 13);
  visible(false);
  frame("overcast", 14);
  visible(true);
  frame("golden", 7.88);
  expect(balloons.map(b => b.flame.visible)).toEqual([true, false]);
  frame("golden", 10.99);
  expect(balloons.map(b => b.flame.visible)).toEqual([false, true]);
  // Switching quality between the lighting and scenery updates is safe.
  light.override = "night";
  light.update(15);
  flight.setDetail("medium");
  visible(false);
  expect(balloons.some(b => b.flame.visible)).toBe(false);
  light.setMood({ key: "fog", name: "Mist", base: "midday", el: 32, az: 0, light: { mist: 1 } });
  frame("today", 15);
  visible(false);
  light.setMood({ key: "floodlights", name: "Floodlights", base: "night", el: 47, az: 245, light: {} });
  frame("today", 16);
  visible(false);
  for (const hour of [0, 4.5, 5.5, 6.5, 12, 18, 19.25, 20.5, 23]) {
    light.hour = () => hour;
    frame(null, 16 + hour);
    visible(hour >= 6.5 && hour <= 18);
  }
});
