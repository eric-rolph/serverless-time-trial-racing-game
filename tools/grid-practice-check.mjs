#!/usr/bin/env node
// Local practice and Chrome only. Run in the shared GPU queue.
// node tools/grid-practice-check.mjs [optional screenshot directory]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { softwareCheck } from "./practice-browser.mjs";

import { OnlineTape } from "../worker/public/js/online-review.js";
import { RETIRE } from "../worker/public/js/online-pedals.js";
import { create, park } from "../worker/test/online-club.js";

// A real, locally valid review standing in for a previous multiplayer
// race. The practice run must leave these exact saved bytes intact.
const before = { seat: 1, event: "previous-round", world: await create(), phase: "done" };
const tape = new OnlineTape(before);
tape.record([park, park]);
for (let i = 0; i < 10; ++i) before.world.step([park, park]);
tape.record([{...park, brake: 0, flags: RETIRE}, park]);
before.result = { winner: 1, reason: "Retirement", tick: 10 };
const raw = JSON.stringify([Date.now(), tape.finish(before)]);
const out = process.argv[2];
if (out) await mkdir(out, { recursive: true });
const server = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)), "--port", "0"],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: server.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  // The optional Linux check uses software drawing on a standard runner.
  // It checks behaviour and has no frame-time or hardware assertions.
  if (process.env.APEX_SOFTWARE_GL === "1") args.push("--use-angle=swiftshader");
  browser = await chromium.launch({ channel: "chrome", args });
  const cpu = process.env.APEX_SOFTWARE_GL === "1";
  const viewport = cpu ? { width: 800, height: 450 } : { width: 1280, height: 720 };
  const page = await browser.newPage({ viewport, hasTouch: true });
  await softwareCheck(page);
  const errors = [], $ = id => page.locator("#online" + id);
  page.setDefaultTimeout(40000);
  const shot = async name => {
    if (out) await page.screenshot({ path: join(out, name + ".png") });
  };
  page.on("pageerror", e => errors.push(e.message));
  await page.routeWebSocket(/.*/, ws => { errors.push("Socket opened"); ws.close(); });
  await page.route("**/*", route => {
    const request = route.request(), target = request.url();
    if (request.method() !== "GET" || !target.startsWith(url) || /\/api\/(?:session|submit)/.test(target)) {
      errors.push("Unexpected " + request.method() + " " + new URL(target).pathname);
      return route.abort();
    }
    if (target.startsWith(url + "house/")) return route.fulfill({ json: null });
    return route.continue();
  });
  await page.addInitScript(data => {
    localStorage.setItem("apex.online.review.v1", data);
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-postfx", "false");
    localStorage.setItem("sttr-resolution", "60");
    window.RTCPeerConnection = undefined;
  }, raw);
  const grid = () => page.waitForFunction(() => window.__sttr && !window.__sttr.info().started &&
    !document.body.classList.contains("loading"), null, { timeout: 150000 });
  const lit = () => page.waitForFunction(() => window.__sttr.online()?.phase === "lights", null, { timeout: 110000 });
  const drive = async (tick, cars) => {
    await page.keyboard.down("ArrowUp");
    await page.waitForFunction(when => {
      const race = window.__sttr.online();
      if (race && ["done", "void"].includes(race.phase)) throw Error("Premature end " + race.phase);
      return race?.phase === "live" && race.tick >= when && window.__sttr.info().speed > 2;
    }, tick, { timeout: cpu ? 95000 : 40000 });
    assert.equal(await page.evaluate(() => window.__sttr.online().cars), cars);
    assert.equal(await $("Ping").textContent(), "AI");
    assert.equal(await page.evaluate(() => window.__sttr.info().ranked), false);
    await page.keyboard.up("ArrowUp");
    const perf = await page.evaluate(() => __sttr.drivePerformance());
    assert.equal(perf.mode, "practice" + cars);
    assert.ok(perf.controls?.groups > 10 && perf.controls.groups < tick / 10 + 45);
  };
  const exit = async () => {
    await $("Leave").click();
    await grid();
    assert.equal(await page.evaluate(() => localStorage.getItem("apex.online.review.v1")), raw);
    assert.equal(await page.evaluate(() => window.__sttr.online()), null);
  };
  try {
    await page.goto(url + "?layout=club", { waitUntil: "commit" });
    await grid();
    const stored = await page.locator("#gridBest").textContent();
    await $("Tab").click();
    assert.ok(await $("Create").isDisabled());
    assert.ok(await $("Practice").isEnabled());
    await $("Practice").click();
    await lit();
    await page.keyboard.press("Escape");
    await page.locator("#gridPause[open]").waitFor();
    await page.locator("#gridContinue").click();
    await drive(480, 2);
    await page.locator("#pause").click();
    await page.locator("#gridPause[open]").waitFor();
    const held = await page.evaluate(() => __sttr.online());
    assert.equal(held.phase, "paused");
    await page.waitForTimeout(880); // exceeds the live 700 ms cutoff
    assert.equal(await page.evaluate(() => __sttr.online().tick), held.tick);
    await page.keyboard.press("Escape");
    await page.waitForFunction(t => __sttr.online().tick > t, held.tick);
    await $("Retire").click();
    await $("Ready").waitFor({ state: "visible" });
    assert.equal(await $("Verdict").textContent(), "Retired");
    await exit();
    await page.evaluate(() => {
      window.RTCPeerConnection = class {
        constructor() { window.created = true; throw Error("Practice tried to make a connection"); }
      };
    });
    await $("Tab").click();
    assert.ok(await $("Create").isEnabled());
    assert.ok(await $("Download").isVisible());
    await $("Three").check();
    await $("Bots").check();
    assert.match(await $("Practice").textContent(), /3 AI/i);
    for (const [width, height] of [[320,568],[390,844],[844,390],[1280,720]]) {
      await page.setViewportSize({ width, height });
      for (const id of ["Create", "Practice"]) {
        await $(id).scrollIntoViewIfNeeded();
        const ok = await $(id).evaluate(e => {
          const { x, y, width, height } = e.getBoundingClientRect();
          return x >= 0 && x + width <= innerWidth && height >= 42 &&
            e.contains(document.elementFromPoint(x + width / 2, y + height / 2)) &&
            e.scrollWidth <= e.clientWidth + 2;
        });
        assert.ok(ok, id + " " + width);
      }
      await shot("local-" + width);
    }
    if (cpu) await page.setViewportSize(viewport);
    await $("Practice").click();
    await lit();
    await drive(540, 4);
    await $("Mark").click();
    await shot("race-four");
    await $("Retire").click();
    await $("Ready").waitFor({ state: "visible" });
    assert.match(await $("Summary").textContent(), /3 laps.*4 cars/);
    for (const name of ["Forget","Download","Import"]) assert.ok(await $(name).isHidden());
    assert.equal(await $("Title").textContent(), "AI practice");
    await $("Review").click();
    await $("Inspector").waitFor({ state: "visible" });
    assert.ok(await $("Compare").isHidden());
    assert.ok(await $("Incident").locator("option").count() > 0);
    assert.equal(await $("Host").textContent(), "You");
    assert.equal(await $("Guest").textContent(), "AI 1");
    await $("Guest").click();
    await shot("local-replay");
    await $("ReviewExit").click();
    await $("Ready").click();
    await lit();
    await drive(400, 4);
    await $("Retire").click();
    await $("Ready").waitFor({ state: "visible" });
    await exit();
    assert.equal(await page.locator("#gridBest").textContent(), stored);
    await $("Tab").click();
    assert.equal(await $("Title").textContent(), "Online race");
    assert.ok(await $("Download").isVisible());
    assert.ok(await $("Import").isVisible());
    assert.ok(await $("Create").isEnabled());
    assert.equal(await page.evaluate(() => !!window.created), false);
    assert.deepEqual(errors, []);
    // An interruption must always have a way out, even on a machine
    // where the next frame would miss the suspension deadline again.
    await $("Practice").click();
    await lit();
    await page.keyboard.press("Escape");
    await page.locator("#gridLeave").click();
    await grid();
    assert.equal(await page.evaluate(() => window.__sttr.online()), null);
    assert.equal(await page.evaluate(() => localStorage.getItem("apex.online.review.v1")), raw);
    assert.deepEqual(errors, []);
    console.log("PASS partner-free starts, no WebRTC, HUD, four-car replay, practice rematch, previous review retained.");
  } catch (error) {
    await shot("practice-failed");
    console.error(errors, await page.evaluate(() => ({ phase: window.__sttr?.onlinePhase(), tick: window.__sttr?.online()?.tick, status: document.querySelector("#onlineStatus")?.innerText })));
    throw error;
  }
} finally {
  await browser?.close();
  server.kill();
}
