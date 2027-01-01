#!/usr/bin/env node
// Cold first draft with the real clock and the entire dashboard visible.
// Run tools/practice.mjs --track assets/tracks/rot-916939/track.bin first.
// Then run node tools/draft-start.mjs [--control] [--url http://127.0.0.1:8788] [--out results]
// Use a fresh browser per run, alternating builds on an otherwise idle PC.
// --control expects the old cold gauge. It reports the stall without enforcing the 50 ms gate.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: { url, out, control } } = parseArgs({ options: {
  url: { type: "string", default: "http://127.0.0.1:8788" },
  out: { type: "string" }, control: { type: "boolean" },
} });
const course = new URL(url);
course.searchParams.set("surface", "wet");
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist",
  ...process.platform === "win32" ? ["--use-angle=d3d11"] : [],
] });
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" });
  page.setDefaultTimeout(120000);
  const errors = [];
  const assets = new Map();
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    for (const [key, file] of [["track", "track.bin"], ["sim", "sim.wasm"]]) {
      if (response.ok() && (path === "/api/" + key + "/current" || path.endsWith("/" + file)))
        assets.set(key, response);
    }
  });
  page.on("pageerror", err => errors.push(err.message));
  await page.route("**/*", route => {
    const req = route.request(), dest = new URL(req.url());
    if (req.method() !== "GET" || dest.origin !== course.origin || /^\/api\/(session|submit)\b/.test(dest.pathname))
      return route.abort();
    return route.continue();
  });
  await page.routeWebSocket(/.*/, socket => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem("sttr-picture", "high");
    localStorage.setItem("sttr-resolution", "100");
    localStorage.setItem("sttr-frame-target", "0");
    localStorage.setItem("sttr-seat", "cockpit");
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      raceFormat: "straight", gridSize: 6, placementMode: "choose", chosenSlot: 6, seed: 7,
    }));
  });
  await page.goto(course.href, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 180000 });
  const hashes = {};
  for (const key of ["track", "sim"]) {
    assert.ok(assets.has(key), "Missing " + key);
    hashes[key] = createHash("sha256").update(await assets.get(key).body()).digest("hex");
  }
  await page.click("#raceTab");
  await page.evaluate(() => {
    const meter = document.getElementById("towBar"), fill = document.getElementById("towFill");
    const before = fill.style.transform;
    let prepared = false, restoredAtExit;
    const visible = () => fill.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
      fill.getBoundingClientRect().width > 0;
    const watcher = new MutationObserver(() => {
      if (!document.body.classList.contains("loading")) return;
      if (prepared && !document.body.classList.contains("racing"))
        restoredAtExit ??= meter.hidden && fill.style.transform === before;
      if (!prepared && !meter.hidden) {
        requestAnimationFrame(() => {
          if (document.body.classList.contains("loading") && visible()) prepared = true;
        });
      }
    });
    watcher.observe(meter, { attributes: true, attributeFilter: ["hidden"] });
    watcher.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const start = performance.now();
    window.checkMeter = () => {
      watcher.disconnect();
      return { prepared, restoredAtExit, readyMs: performance.now() - start,
        restored: meter.hidden && fill.style.transform === before };
    };
  });
  await page.click("#drive");
  await page.waitForFunction(() => __sttr.info().started && __sttr.aiRace.active &&
    __sttr.aiRace.cars.length === 5 && !document.body.classList.contains("loading"), null, { timeout: 180000 });
  const grid = await page.evaluate(() => ({ ...window.checkMeter(), slot: __sttr.aiRace.playerGridSlot + 1,
    seed: __sttr.aiRace.settings.seed }));
  assert.equal(grid.slot, 6);
  assert.equal(grid.seed, 7);
  assert.ok(grid.restored, "The loading screen left the tow gauge active");
  await page.waitForFunction(() => __sttr.info().countdownMs <= 0);
  await page.keyboard.down("ArrowUp");
  const sample = await page.evaluate(async () => {
    const meter = document.getElementById("towBar"), fill = document.getElementById("towFill");
    const gl = __sttr.postFx.renderer.getContext(), ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    const frames = [];
    let onset = null, visible = false, firstTowEnded = false;
    // On slower starts the first tow can end before frame 420. Check its first
    // rendered box without forcing layout in the frame timing loop.
    const painted = new IntersectionObserver(([box]) => {
      if (firstTowEnded) return;
      visible = !meter.hidden && box.isIntersecting &&
        box.intersectionRect.width > 0 && box.intersectionRect.height > 0 &&
        fill.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      painted.disconnect();
    });
    const observer = new MutationObserver(() => {
      if (meter.hidden) {
        // Discard a queued box before a later tow can make the gauge visible again.
        firstTowEnded = onset !== null;
        painted.takeRecords();
        painted.disconnect();
      } else if (!onset) {
        onset = { frame: frames.length, draft: __sttr.aiRace.playerDraftBest, transform: fill.style.transform };
        painted.observe(fill);
      }
    });
    observer.observe(meter, { attributes: true, attributeFilter: ["hidden"] });
    const next = () => new Promise(requestAnimationFrame);
    await next();
    let last = performance.now();
    for (let i = 0; i < 420; i++) {
      await next();
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    observer.disconnect();
    painted.disconnect();
    const { camera, wet, speed } = __sttr.info(), perf = __sttr.drivePerformance();
    return { renderer, camera, wet, speed, frames, onset, size: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      visible, hiddenAtEnd: meter.hidden, breaks: perf.series.breakCount, scale: perf.scale.min, fault: __sttr.fault && String(__sttr.fault),
      error: gl.getError() };
  });
  await page.keyboard.up("ArrowUp");
  if (out) {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "draft.json"), JSON.stringify({ grid, sample, errors, hashes, browser: browser.version() }));
    await page.screenshot({ path: join(out, "draft.png") });
  }
  assert.deepEqual(errors, []);
  assert.ok(!sample.fault, sample.fault);
  assert.equal(sample.breaks, 0, "Interrupted drive");
  assert.ok(sample.renderer && !/SwiftShader|llvmpipe|Software Rasterizer/i.test(sample.renderer), sample.renderer);
  assert.equal(sample.error, 0);
  assert.deepEqual(sample.size, [1920, 1080]);
  assert.ok(sample.wet && sample.camera === "cockpit" && sample.speed > 7 && sample.scale === 1);
  const { frames, onset } = sample;
  assert.ok(onset?.draft > 0.06 && onset.frame + 8 <= frames.length, "No usable first draft in this run");
  assert.ok(sample.visible, "The first slipstream did not display a visible tow gauge");
  const pct = Math.round(Math.min(1, onset.draft) * 100);
  assert.equal(onset.transform, "scaleX(" + Number((pct / 100).toFixed(2)) + ")");
  const slow = [...frames].sort((a, b) => b - a).slice(0, Math.ceil(frames.length / 100));
  const peak = Math.max(...frames.slice(onset.frame, onset.frame + 8));
  console.log({ grid, onset, peakMs: peak, slowestPercentMs: slow.reduce((a, b) => a + b, 0) / slow.length });
  assert.equal(grid.prepared, !control, "Unexpected tow gauge state behind the loading screen");
  if (!control) {
    assert.ok(grid.restoredAtExit, "Gauge not restored at the end of rehearsal");
    assert.ok(peak <= 50, "First slipstream exceeded 50 ms");
  }
} finally {
  await browser.close();
}
