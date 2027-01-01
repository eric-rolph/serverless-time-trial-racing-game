import { expect, it, vi } from "vitest";
import { startPrograms, startupQueue } from "../public/js/startup-shaders.js";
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

it("submits screen passes before scenery, visiting only newly assembled branches without reparenting them", () => {
  const renderer = driver(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const calls = [], post = { _sceneRT: "hdr", queuePrograms: () => calls.push("passes") };
  renderer.compile.mockImplementation((root) => root.traverse(o => { if (o.isMesh) calls.push(o.name); }));
  const queue = startupQueue(renderer, camera, scene, post, () => true);
  const scenery = new THREE.Group(), first = new THREE.Group(), box = new THREE.Mesh();
  box.name = "stands";
  first.add(box);
  scenery.add(first);
  queue.scenery(scenery);
  queue.scenery(scenery);
  const fence = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide }));
  fence.name = "fence";
  const bridge = new THREE.Mesh();
  bridge.name = "bridge";
  scenery.add(fence, bridge);
  queue.scenery(scenery);
  // The final assembly selects a single pass for transparent double-sided
  // surfaces. Never compile an extra variant while the choice is pending.
  expect(calls).toEqual(["passes", "stands", "bridge"]);
  expect(scenery.children).toEqual([first, fence, bridge]);
  expect(first.parent).toBe(scenery);
  expect(bridge.parent).toBe(scenery);
  expect(fence.material.forceSinglePass).toBe(false);
  expect(renderer.target).toBe("previous");
  expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
});

it("never starts a speculative batch on synchronous drivers and stops permanently after loss", () => {
  const post = { _sceneRT: "hdr", queuePrograms: vi.fn() };
  const renderer = driver(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  expect(startupQueue(driver(false), camera, scene, post, () => true)).toBeNull();
  expect(startupQueue(renderer, camera, scene, post, () => false)).toBeNull();
  expect(post.queuePrograms).not.toHaveBeenCalled();
  let active = true;
  const queue = startupQueue(renderer, camera, scene, post, () => active);
  queue.roots("track", "car");
  active = false;
  queue.scenery(new THREE.Group().add(new THREE.Mesh()));
  active = true;
  queue.roots("retry", "retry");
  expect(renderer.compile.mock.calls.map(([o]) => o)).toEqual(["track", "car"]);
  expect(post.queuePrograms).toHaveBeenCalledOnce();
});

it("defers to the regular warm-up after a rejected batch and restores renderer state", () => {
  const renderer = driver(), post = { _sceneRT: "hdr", queuePrograms: vi.fn() };
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const queue = startupQueue(renderer, new THREE.PerspectiveCamera(), new THREE.Scene(), post, () => true);
    renderer.compile.mockImplementation(() => { throw Error("driver unavailable"); });
    queue.roots("track", "car");
    queue.scenery(new THREE.Group().add(new THREE.Mesh()));
    expect(warn).toHaveBeenCalledOnce();
    expect(renderer.compile).toHaveBeenCalledOnce();
    expect(renderer.getRenderTarget()).toBe("previous");
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
  } finally { warn.mockRestore(); }
});

it("reuses the browser's precomputed circuit and still plans once on the ordinary path", async () => {
  const layouts = await import("../public/js/world-colliders.js");
  const crowd = await import("../public/js/crowd-mesh.js");
  const { buildScenery } = await import("../public/js/ambience.js");
  const track = { S: 42 }, hash = 77n;
  const build = vi.spyOn(layouts, "buildWorldLayout").mockReturnValue({});
  const people = vi.spyOn(crowd, "createCrowdSystem").mockReturnValue({ group: new THREE.Group(), uniforms: {} });
  try {
    for (const options of [{ plannedLayout: {} }, undefined]) {
      const parts = buildScenery(track, hash, null, options);
      // The first two pauses bracket the layout decision, before geometry.
      expect(parts.next().value).toBe(.08);
      expect(parts.next().value).toBe(.20);
      parts.return();
      expect(build).toHaveBeenCalledTimes(options ? 0 : 1);
    }
    expect(build).toHaveBeenCalledWith(track, hash);
  } finally { people.mockRestore(); build.mockRestore(); }
});

it("leaves hidden scenery for later, except what the first picture shows", () => {
  const renderer = driver(), calls = [];
  renderer.compile.mockImplementation((root) => root.traverse((o) => { if (o.isMesh) calls.push(o.name); }));
  const queue = startupQueue(renderer, new THREE.PerspectiveCamera(), new THREE.Scene(), { _sceneRT: "hdr", queuePrograms() {} }, () => true);
  const mesh = (name, atOnce) => Object.assign(new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ userData: { atOnce } })), { name });
  const scenery = new THREE.Group(), away = new THREE.Group();
  away.visible = false;
  away.add(mesh("spare wheel"), mesh("pit crew", true));
  scenery.add(mesh("wall"), away);
  queue.scenery(scenery);
  expect(calls).toEqual(["wall", "pit crew"]);
});
