import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting } from "../public/js/lighting.js";

// Keep this independent of GPU support on CI. Use real three.js transforms
// and stub just the small radial texture painted during initialization.
beforeEach(() => {
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
      }),
    }),
  });
});
afterEach(() => vi.unstubAllGlobals());

function rig(sites = []) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x000000, 8, 100);
  const car = new THREE.Group();
  scene.add(car);
  if (sites.length) {
    const panels = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(3, 1).translate(0, 15, 2),
      new THREE.MeshStandardMaterial(),
      sites.length,
    );
    panels.name = "Circuit floodlights";
    panels.position.set(0, 2, 0);
    sites.forEach((x, i) => panels.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0)));
    scene.add(panels);
  }
  const surface = vi.fn();
  const lighting = new Lighting(scene, car, [], null, {}, { updateSurface:surface });
  return { scene, car, lighting, surface };
}

describe("circuit lighting", () => {
  it("tracks the camera and switches every condition without moving the vehicle", () => {
    const { scene, car, lighting, surface } = rig();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(45, 78, -210);
    car.position.set(9, 0, 21);
    for (const preset of ["golden", "midday", "overcast", "wet", "night"]) {
      lighting.cycle();
      lighting.update(17, camera);
      expect(lighting.conditionKey).toBe(preset);
      expect(lighting.dome.position.equals(camera.position)).toBe(true);
      expect(lighting.domeUniforms.sunDir.value.length()).toBeCloseTo(1);
      expect(scene.fog.far).toBeGreaterThan(scene.fog.near);
      expect(surface).toHaveBeenLastCalledWith(preset === "wet" ? 1 : 0, 17);
      expect(car.position.toArray()).toEqual([9, 0, 21]);
    }
    const target = lighting.sun.target.position.clone();
    camera.position.set(-100, 6, 0);
    lighting.update(18, camera);
    expect(lighting.sun.target.position.equals(target)).toBe(true);
  });

  it("places the pooled sources on the existing panels, including the parent transform", () => {
    const { scene, car, lighting } = rig([-45, 0, 45, 90]);
    lighting.override = "night";
    lighting.update(1);
    const lights = scene.children.filter(o => o.isPointLight);
    expect(lights).toHaveLength(2);
    expect(lights[0].position.toArray()).toEqual([0, 17, 2.38]);
    expect(lights[0].intensity).toBeGreaterThan(0);
    expect(lights[1].intensity).toBe(0); // second and third are tied
    expect(scene.getObjectByName("Floodlight glow").count).toBe(4);
    car.position.x = 81;
    lighting.update(2);
    expect(lights[0].position.x).toBe(90);
    expect(lights[1].position.x).toBe(45);
    lighting.override = "midday";
    lighting.update(3);
    expect(lights.every(l => !l.intensity)).toBe(true);
    expect(scene.getObjectByName("Floodlight glow").visible).toBe(false);
  });

  it("interpolates the clock through midnight without a jump in light direction", () => {
    const { lighting } = rig();
    const hour = vi.spyOn(lighting, "hour").mockReturnValue(23.99999);
    lighting.update(1);
    const before = lighting.domeUniforms.sunDir.value.clone();
    hour.mockReturnValue(.00001);
    lighting.update(2);
    expect(lighting.domeUniforms.sunDir.value.distanceTo(before)).toBeLessThan(1e-5);
    expect(lighting.wetness).toBe(0);
  });
});
