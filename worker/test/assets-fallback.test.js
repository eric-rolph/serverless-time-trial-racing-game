import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { buildCar } from "../public/js/car.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("hero asset preloader graceful degradation", () => {
  it("resolves cleanly to {} in headless Node without window and emits 0 warnings/errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    vi.resetModules();
    const { loadHeroAssets, resetHeroAssetsCache } = await import("../public/js/assets.js");
    resetHeroAssetsCache();
    const assets = await loadHeroAssets();

    expect(assets).toEqual({});
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("degrades cleanly with 0 console.warn/console.error when GLTFLoader and TextureLoader reject", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", {});
    vi.spyOn(GLTFLoader.prototype, "loadAsync").mockRejectedValue(new Error("404 GLB missing"));
    vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockRejectedValue(new Error("404 texture missing"));

    vi.resetModules();
    const { loadHeroAssets, resetHeroAssetsCache } = await import("../public/js/assets.js");
    resetHeroAssetsCache();
    const assets = await loadHeroAssets();

    expect(assets).toEqual({
      ar01Body: null,
      f1Helmet: null,
      trees: null,
    });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });
});

describe("buildCar procedural & hero-wheel fallback when document === undefined (null OLED)", () => {
  it("builds valid non-empty THREE.Groups and runs updateTelemetry/updateSuspension without throwing", () => {
    expect(typeof document).toBe("undefined");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const fakeScene = new THREE.Group();
    fakeScene.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 0.16, 0.04),
        new THREE.MeshStandardMaterial({ color: 0x20242c, roughness: 0.45, metalness: 0.25 }),
      ),
    );

    const variants = [
      // The wheel is built in code, so it is there with or without downloaded models
      { label: "null heroAssets", arg: null, expectHeroWheel: true },
      { label: "empty heroAssets {}", arg: {}, expectHeroWheel: true },
      { label: "hero helmet with null oled", arg: { f1Helmet: { scene: fakeScene } }, expectHeroWheel: true },
    ];

    const wheelCoords = [
      new THREE.Vector3(-0.84, 0.03, 1.3),
      new THREE.Vector3(0.84, 0.03, 1.3),
      new THREE.Vector3(-0.84, 0.04, -1.3),
      new THREE.Vector3(0.84, 0.04, -1.3),
    ];

    for (const { label, arg, expectHeroWheel } of variants) {
      const car = buildCar(0xed3b31, 1, false, true, arg);
      expect(car, label).toBeInstanceOf(THREE.Group);
      expect(car.children.length, label).toBeGreaterThan(0);
      expect(car.userData.bodyMeshes.length, label).toBeGreaterThan(0);

      if (expectHeroWheel) {
        expect(car.getObjectByName("AR-01 / hero wheel")).toBeTruthy();
        expect(car.getObjectByName("AR-01 / oled")).toBeTruthy();
        expect(car.getObjectByName("AR-01 / shift lights")).toBeTruthy();
      }

      expect(() => car.userData.updateSuspension(wheelCoords), `${label} updateSuspension`).not.toThrow();
      expect(
        () =>
          car.userData.updateTelemetry({
            steerAngle: 0.18,
            rimAngle: 0.75,
            rpm: 7350,
            brake: 0.8,
            throttle: 0.6,
            speed: 52,
            gear: 4,
            wetness: 0.65,
            timeSec: 1.5,
            cameraMode: "cockpit",
            backfire: 0.9,
          }),
        `${label} updateTelemetry cockpit`,
      ).not.toThrow();
      expect(
        () =>
          car.userData.updateTelemetry({
            steerAngle: -0.1,
            rimAngle: -0.4,
            rpm: 4200,
            brake: 0,
            throttle: 1,
            speed: 38,
            gear: 3,
            wetness: 0,
            timeSec: 2.0,
            cameraMode: "chase",
            backfire: 0,
          }),
        `${label} updateTelemetry chase`,
      ).not.toThrow();
    }

    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });
});
