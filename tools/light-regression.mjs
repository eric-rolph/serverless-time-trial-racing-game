// Render a guide on each dry and wet layout under a real WebGL2 driver.
// Requires Playwright and Chrome. Start tools/practice.mjs first.
// node light-regression.mjs [port] [dry|wet]
import assert from "node:assert/strict";
import { chromium } from "playwright";

const port = Number(process.argv[2] || 8788);
const only = process.argv[3];
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
if (only) assert.ok(["dry", "wet"].includes(only));

const views = [
  { width:1024, height:576, camera:"chase" },
  { width:390, height:844, camera:"cockpit" },
  { width:1600, height:900, camera:"tv" },
  { width:1366, height:768, camera:"bumper" },
];

async function renderViews({ camera, wet }) {
  const app = window.__sttr;
  const fx = app.postFx;
  const gl = fx.renderer.getContext();
  const seek = document.getElementById("replaySeek");
  const results = [];
  const presets = wet ? ["wet"] : ["golden", "midday", "overcast", "night"];
  app.setCamera(camera);
  for (const hdr of [true, false]) {
    app.setPostFx(hdr);
    for (const [index, mode] of presets.entries()) {
      if (!wet) app.setLighting(mode);
      seek.value = (wet ? .385 : .09 + index * .22) * Number(seek.max);
      seek.dispatchEvent(new Event("input"));
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      app.renderOnce();
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const pixel = new Uint8Array(4);
      const colors = [];
      for (const [u, v] of [[.5,.8],[.25,.35],[.6,.2],[.8,.5]]) {
        gl.readPixels(Math.floor(w*u), Math.floor(h*v), 1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        colors.push(Array.from(pixel.slice(0,3)).join(","));
      }
      const depth = fx._sceneRT?.depthTexture?.image;
      results.push({
        hdr, mode, camera, actual:app.lighting.conditionKey, err:gl.getError(),
        targetRestored:!fx.renderer.getRenderTarget(),
        depthFits:depth?.width === w && depth?.height === h,
        hdrAvailable:fx._enabled,
        colors:new Set(colors).size,
        lamps:app.lighting._poleLights.map(light => light.intensity),
      });
    }
  }
  app.setPostFx(true);
  return results;
}

const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--disable-background-timer-throttling"];
if (process.platform === "win32") args.push("--use-angle=d3d11");
const browser = await chromium.launch({ channel:"chrome", headless:true, args });
try {
  const page = await browser.newPage({ viewport:{ width:1024, height:576 } });
  const issues = [];
  page.on("console", msg => {
    if (["error", "warning"].includes(msg.type())) issues.push(msg.text().slice(0,400));
  });
  page.on("pageerror", err => issues.push(err.stack));
  for (const surface of only ? [only] : ["dry", "wet"]) {
    for (const layout of ["current", "club", "gp"]) {
      const wet = surface === "wet";
      await page.goto(`http://127.0.0.1:${port}/?layout=${layout}&surface=${surface}`);
      await page.waitForFunction(() => window.__sttr);
      assert.equal(await page.locator("#surfaceTag").textContent(), wet ? "Wet" : "Dry");
      await page.click("#watchGuide");
      await page.waitForSelector("#review");
      await page.click("#playRecording");
      const [masts, halos] = await page.evaluate(() => [
        __sttr.scene.getObjectByName("Circuit floodlights").count + (__sttr.scene.getObjectByName("Fence floodlights")?.count ?? 0), __sttr.lighting.halos.count,
      ]);
      assert.ok(masts > 0 && masts === halos);
      let count = 0;
      for (const { width, height, camera } of views) {
        await page.setViewportSize({ width, height });
        const samples = await page.evaluate(renderViews, { camera, wet });
        for (const sample of samples) {
          const detail = JSON.stringify(sample);
          assert.equal(sample.err, 0, detail);
          assert.equal(sample.actual, sample.mode, detail);
          assert.ok(sample.targetRestored && sample.depthFits && sample.hdrAvailable, detail);
          assert.ok(sample.lamps.every(x => Number.isFinite(x) && x >= 0), detail);
          if (sample.mode === "midday") assert.ok(sample.lamps.every(x => x === 0), detail);
          assert.ok(sample.colors > 1, detail);
          ++count;
        }
      }
      assert.deepEqual(issues, []);
      console.log(`${layout} ${surface} / ${masts} lamps / ${count} render checks passed`);
    }
  }
} finally {
  await browser.close();
}
