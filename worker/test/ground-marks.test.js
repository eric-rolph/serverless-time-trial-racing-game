// Marks on uneven ground: they lie along the slope and are judged a little nearer to the eye, or they cut through it and shimmer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { RaceEffects } from "../public/js/effects.js";

beforeEach(() => {
  const ctx = new Proxy({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (t, k) => (k in t ? t[k] : () => {}) });
  vi.stubGlobal("document", { createElement: () => ({ width: 64, height: 64, getContext: () => ctx }) });
});
afterEach(() => { vi.unstubAllGlobals(); });

const drawn = (material) => {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader);
  return shader.vertexShader;
};

describe("Marks a car leaves on the ground", () => {
  it("lie along the slope, however much the car rolls and dives", () => {
    const fx = new RaceEffects(new THREE.Scene()), slope = [0.08, -0.05], ground = (x, z) => 2 + slope[0] * x + slope[1] * z;
    fx.setWorld({ ground, biome: "moab" });
    const m = new THREE.Matrix4(), corner = new THREE.Vector3();
    for (const up of [[0.10, 0.99, 0.05], [-0.2, 0.97, 0.1], null]) {
      const x = 12, z = -7;
      fx.addTurfGouge(new THREE.Vector3(x, ground(x, z), z), new THREE.Vector3(1, 0, 0.4), up && new THREE.Vector3(...up), 0.8, 2.3);
      fx._turfGougeMesh.getMatrixAt(fx._turfGougeCount - 1, m);
      for (const u of [-0.5, 0.5]) for (const v of [-0.5, 0.5]) {
        corner.set(u, 0, v).applyMatrix4(m);
        const over = corner.y - ground(corner.x, corner.z);
        expect(over).toBeGreaterThan(0.015); expect(over).toBeLessThan(0.03);
      }
    }
    fx.dispose?.();
  });

  it("are drawn in front of the ground they lie on: tracks, ploughed soil and stains", () => {
    const fx = new RaceEffects(new THREE.Scene());
    for (const mesh of [fx._turfGougeMesh, fx._stainMesh, fx._skidMesh]) {
      const code = drawn(mesh.material);
      expect(code).toContain("float nearer =");
      expect(code.indexOf("float nearer =")).toBeGreaterThan(code.indexOf("#include <project_vertex>"));
    }
    fx.dispose?.();
  });
});
