#!/usr/bin/env node
// Run through the shared GPU queue. Practice only, no referee or external assets.
// node tools/cockpit-view-check.mjs [optional screenshot directory]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const pictures = process.argv[2];
if (pictures) await mkdir(pictures, { recursive: true });
const server = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)), "--port", "0"],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: server.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, screen: { width: 3440, height: 1440 } });
  const errors = [], $ = id => page.locator("#" + id);
  const shot = async name => { if (pictures) await page.screenshot({ path: join(pictures, name + ".png") }); };
  page.setDefaultTimeout(120000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 240)); });
  await page.route("**/*", route => {
    const req = route.request();
    if (req.method() !== "GET" || !req.url().startsWith(url)) return route.abort();
    if (req.url().startsWith(url + "house/")) return route.fulfill({ json: null });
    return route.continue();
  });
  await page.addInitScript(() => {
    if (localStorage.getItem("sttr-cockpitFov") === null) localStorage.setItem("sttr-cockpitFov", "54");
  });
  const open = async () => {
    await page.goto(url + "?layout=club", { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  };
  await open();
  await $("btnSetup").click();
  assert.equal(await $("cockpitFov").inputValue(), "54");
  assert.equal(await $("fixedCockpitFov").isChecked(), false);
  await page.locator('details[data-tab="display"] > summary').click();
  await $("fovDiagIn").fill("34");
  assert.equal(await $("fovCalcOut").textContent(), "29°");
  await $("fovDiagIn").fill("27");
  for (const [ratio, expected] of [["4:3","35°"],["16:10","31°"],["16:9","29°"]]) {
    await $("fovAspect").selectOption(ratio);
    assert.equal(await $("fovCalcOut").textContent(), expected);
  }
  for (const distance of ["", "0", "251"]) {
    await $("fovDistCm").fill(distance);
    assert.ok(await $("fovCalcBtn").isDisabled());
  }
  await $("fovDiagIn").fill("85");
  await $("fovDistCm").fill("30");
  assert.ok(await $("fovCalcBtn").isDisabled());
  assert.match(await $("fovCalcOut").textContent(), /^121°/);
  await $("fovDiagIn").fill("27");
  await $("fovDistCm").fill("65");
  await $("fovCalcBtn").click();
  assert.equal(await $("cockpitFov").inputValue(), "29");
  assert.ok(await $("fixedCockpitFov").isChecked());
  assert.equal(await $("cameraLock").isChecked(), false);
  for (const [width, height] of [[390,844],[844,390],[1280,720]]) {
    await page.setViewportSize({ width, height });
    await $("fovCalcBtn").scrollIntoViewIfNeeded();
    const fits = await page.locator(".fovCalcRow").evaluate(row =>
      row.scrollWidth <= row.clientWidth + 1 && [...row.querySelectorAll("input,button,output")].every(el =>
        el.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1) &&
      Math.abs(row.querySelector("input").getBoundingClientRect().top - row.querySelector("button").getBoundingClientRect().top) < 10);
    assert.ok(fits, "calculator exceeds setup width at " + width);
    await shot("settings-" + width);
  }
  await $("resetTab").click();
  assert.equal(await $("fixedCockpitFov").isChecked(), false);
  await $("undoReset").click();
  assert.ok(await $("fixedCockpitFov").isChecked());
  await $("assistsTab").click();
  await $("lineMode").selectOption("full");
  await page.locator('details[data-tab="driving"] > summary').click();
  await $("lineShapes").check();
  await $("lineOpacity").fill("96");
  await shot("line-settings");
  await $("dismiss").click();
  await open();
  assert.equal(await $("cockpitFov").inputValue(), "29");
  assert.equal(await $("fovAspect").inputValue(), "16:9");
  assert.ok(await $("fixedCockpitFov").isChecked());
  assert.ok(await $("lineShapes").isChecked());
  assert.equal(await $("lineOpacityText").textContent(), "96%");
  await $("trialTab").click();
  await page.evaluate(() => window.__sttr.setCamera("cockpit"));
  await $("drive").click();
  await page.waitForFunction(() => window.__sttr.info().started && window.__sttr.scene.getObjectByName("Reference line"));
  const drive = await page.evaluate(() => {
    const game = window.__sttr, camera = game.postFx.camera, samples = [];
    let braking = false;
    game.setInputOverride(() => ({ throttle: braking ? 0 : 1, brake: braking ? .8 : 0, steer: 0, source: "keyboard" }));
    game.skipCountdown();
    for (const mode of ["cockpit", "helmet"]) {
      game.setCamera(mode);
      braking = mode === "helmet";
      for (let i = 0; i < 12; i++) {
        game.advance(100);
        game.renderOnce();
        samples.push({ mode, angle: camera.fov, speed: game.info().speed });
      }
    }
    game.setInputOverride(null);
    const line = game.scene.getObjectByName("Reference line");
    return { samples, opacity: line.material.opacity, cues: [...new Set(line.userData.cues)], visible: line.visible,
      drawn: game.postFx.renderer.info.render.calls > 0, fault: Boolean(game.fault), ranked: game.info().ranked };
  });
  assert.ok(drive.drawn && !drive.fault && !drive.ranked);
  assert.equal(drive.opacity, .96);
  assert.ok(drive.visible && drive.cues.includes(0) && drive.cues.includes(2));
  assert.ok(drive.samples.every(frame => frame.angle === 29), JSON.stringify(drive.samples));
  const peak = Math.max(...drive.samples.map(frame => frame.speed));
  assert.ok(peak > 5 && drive.samples.at(-1).speed < peak - 2, JSON.stringify(drive.samples));
  await shot("helmet");
  await page.evaluate(() => window.__sttr.setCamera("cockpit"));
  await shot("cockpit");
  const cues = await page.evaluate(() => {
    const game = window.__sttr, scene = game.scene, line = () => scene.getObjectByName("Reference line");
    const original = line(), set = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    set("lineOpacity", "100");
    const sameGeometry = line() === original && line().material.opacity === 1;
    set("lineMode", "zones");
    const zones = line().userData.zonesOnly;
    document.getElementById("drivingLine").click();
    document.getElementById("drivingLine").click();
    const restored = document.getElementById("lineMode").value === "full" && !line().userData.zonesOnly;
    const marks = line().userData.cues;
    const target = (marks.findIndex(mark => mark === 2) - 3) / (marks.length + 1);
    game.setInputOverride(() => ({ throttle: 1, brake: 0, steer: 0, source: "keyboard" }));
    for (let step = 0; step < 120 && game.info().lapProgress < target; ++step) game.advance(50);
    game.renderOnce();
    game.setInputOverride(null);
    const start = line().geometry.drawRange.start / line().userData.verticesPerMark;
    return { sameGeometry, zones, restored, nearBrake: marks.slice(start, start + 6).includes(2), angle: game.postFx.camera.fov };
  });
  assert.deepEqual(cues, { sameGeometry: true, zones: true, restored: true, nearBrake: true, angle: 29 });
  await shot("braking-line");
  assert.deepEqual(errors, []);
  console.log("Calibrated view, setup reset/undo, persistence, live helmet and cockpit zoom, and racing marks passed", {
    chrome: browser.version(), frames: drive.samples.length, peakKmh: Math.round(peak * 3.6), cues: drive.cues });
} finally {
  server.kill();
  await browser?.close();
}
