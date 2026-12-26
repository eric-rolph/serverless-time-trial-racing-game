import { expect, it, vi } from "vitest";
import { startPrograms } from "../public/js/startup-shaders.js";
import * as THREE from "../public/vendor/three.module.js";

function driver(parallel = true) {
  const flush = vi.fn();
  return {
    extensions: { has: (name) => parallel && name === "KHR_parallel_shader_compile" },
    toneMapping: THREE.ACESFilmicToneMapping, target: "previous",
    getRenderTarget() { return this.target; }, setRenderTarget(v) { this.target = v; },
    getContext: () => ({ flush }), compile: vi.fn(),
  };
}

it("leaves the regular path alone on synchronous drivers or without a scene target", () => {
  for (const [r, target] of [[driver(false), "hdr"], [driver(), null]]) {
    startPrograms(r, {}, {}, target);
    expect(r.compile).not.toHaveBeenCalled();
  }
});

it("queues both roots without adding to the scene and restores the renderer on success or failure", () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  for (const fail of [false, true]) {
    const r = driver();
    const compile = () => startPrograms(r, camera, scene, "hdr", "road", "car");
    r.compile.mockImplementation((root, view, lights) => {
      expect(r.toneMapping).toBe(THREE.NoToneMapping);
      expect(r.target).toBe("hdr");
      expect(view).toBe(camera);
      expect(lights).not.toBe(scene);
      if (fail && root === "car") throw Error("context lost");
    });
    if (fail) expect(compile).toThrow("context lost"); else compile();
    expect(r.compile.mock.calls.map(([root]) => root)).toEqual(["road", "car"]);
    expect(r.getContext().flush).toHaveBeenCalledTimes(fail ? 0 : 1);
    expect(r.getRenderTarget()).toBe("previous");
    expect(r.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect(scene.children).toHaveLength(0);
  }
});
