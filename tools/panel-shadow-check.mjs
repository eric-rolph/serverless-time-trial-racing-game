// Compare the actual packed shadow pixels on the same WebGL device.
// Run from the repository root with Chrome and tools dependencies installed.
// node tools/panel-shadow-check.mjs
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--port", "0", "--dir", "public"], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: practice.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url);
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  const page = await browser.newPage({ serviceWorkers: "block" }), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.route("**/*", route => {
    const path = route.request().url();
    if (path === url) return route.fulfill({ contentType: "text/html", body: '<link rel="icon" href="data:,">' });
    return path.startsWith(url) ? route.continue() : route.abort();
  });
  await page.goto(url);
  const reports = await page.evaluate(async () => {
    const T = await import("/vendor/three.module.js");
    const { buildCar } = await import("/js/car.js");
    const { Crumple } = await import("/js/crumple.js");
    const { batchPanelShadows } = await import("/js/panel-shadows.js");
    const { GLTFLoader } = await import("/vendor/GLTFLoader.js");
    const models = new GLTFLoader();
    const [ar01Body, f1Wheel, f1Helmet] = await Promise.all(["ar01_body", "f1_wheel", "f1_helmet"]
      .map(name => models.loadAsync("/models/" + name + ".glb")));
    const reports = [];
    for (const assets of [null, { ar01Body, f1Wheel, f1Helmet }]) {
      const car = buildCar(0xed3b31, 1, false, true, assets);
      const crumple = new Crumple(car), scene = new T.Scene(), camera = new T.PerspectiveCamera();
      camera.position.set(4, 2, 5);
      camera.lookAt(0, .35, 0);
      const renderer = new T.WebGLRenderer();
      renderer.setSize(384, 384);
      const shadows = renderer.shadowMap;
      shadows.enabled = true;
      shadows.type = T.PCFSoftShadowMap;
      const light = new T.DirectionalLight();
      light.castShadow = true;
      light.shadow.mapSize.set(1024, 1024);
      Object.assign(light.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: .2, far: 30 });
      light.shadow.camera.updateProjectionMatrix();
      scene.add(car, light, light.target);
      const original = shadows.render;
      batchPanelShadows(renderer, car);
      const panels = car.userData.bodyMeshes;
      const materials = panels.map(m => m.material);
      function sample(draw) {
        // The renderer owns the current lights and render state. Measure
        // only the nested shadow pass, then let it draw the paint as usual.
        const wrapped = shadows.render;
        let calls = 0, triangles = 0;
        shadows.render = function (...args) {
          const stats = renderer.info.render;
          const c = stats.calls, t = stats.triangles;
          draw.apply(this, args);
          calls += stats.calls - c;
          triangles += stats.triangles - t;
        };
        try { renderer.render(scene, camera); }
        finally { shadows.render = wrapped; }
        const gl = renderer.getContext();
        const color = new Uint8Array(384 * 384 * 4);
        gl.readPixels(0, 0, 384, 384, gl.RGBA, gl.UNSIGNED_BYTE, color);
        const image = new Uint8Array(1024 * 1024 * 4);
        renderer.readRenderTargetPixels(light.shadow.map, 0, 0, 1024, 1024, image);
        if (panels.some((m, i) => m.material !== materials[i])) throw new Error("Lost a paint group");
        return { calls, triangles, image, color };
      }
      function compare(name, x, y, z) {
        light.position.set(x, y, z);
        scene.updateMatrixWorld(true);
        const old = sample(original), fresh = sample(shadows.render);
        let changed = 0, painted = 0;
        for (let i = 0; i < old.image.length; ++i) {
          if (old.image[i] !== fresh.image[i]) changed++;
          if (old.image[i] !== 255) painted++;
        }
        if (fresh.color.some((b, i) => b !== old.color[i])) throw new Error(name + ": car image changed");
        reports.push({ model: assets ? "GLB" : "fallback", name, changed, painted,
          calls: [old.calls, fresh.calls], triangles: [old.triangles, fresh.triangles] });
      }
      compare("grid", 4, 10, 6);
      car.rotation.y = 0.86;
      compare("low sun", 5, 2, -8);
      crumple.applyPointImpact([0.5, 0.1, 2.2], [0, 0, -1], 24, 2);
      for (let i = 0; i < 60; ++i) crumple.update(1 / 60);
      if (!panels.some(m => m.geometry.attributes.position.version > 0)) throw new Error("No damage applied");
      compare("dented", -4, 9, 4);
      const wing = car.userData.detachableParts.front_wing_L;
      wing.visible = false;
      compare("missing wing", -4, 9, 4);
      wing.visible = true;
      crumple.reset();
      compare("reset", -4, 9, 4);
      renderer.dispose();
    }
    return reports;
  });
  assert.deepEqual(errors, []);
  for (const r of reports) {
    assert.ok(r.painted > 10000 && r.triangles[0] > 1000, "empty map");
    assert.equal(r.changed, 0, JSON.stringify(r));
    assert.equal(r.triangles[1], r.triangles[0], JSON.stringify(r));
    assert.ok(r.calls[1] < r.calls[0], JSON.stringify(r));
    console.log(r.model, r.name, r.triangles[0], "triangles", r.calls.join(" -> "), "draws");
  }
} finally {
  await browser?.close();
  practice.kill();
}
