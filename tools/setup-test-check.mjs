#!/usr/bin/env node
// Run through the shared GPU queue. Practice only, no referee or external assets.
// node tools/setup-test-check.mjs [optional screenshot directory]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { softwareCheck } from "./practice-browser.mjs";

import { readFileSync } from "node:fs";
import { guideLap } from "../worker/public/js/guide-lap.js";
import { Sim, STATUS } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { applyTestBalance, testSetup } from "../worker/public/js/setup-trial.js";

// Drive a complete lap with the same non-stock car in Node and the local
// browser. Use the guide's live commands, without writing a ranked log.
async function clubLap(roll, coast, hold = 0) {
  const read = path => readFileSync(new URL(path, import.meta.url));
  const test = await Sim.instantiate(new WebAssembly.Module(read("../worker/public/setup-test/balance.wasm")));
  const track = parseTrack(Uint8Array.from(read("../assets/tracks/club/track.bin")).buffer);
  const setup = test.setSetup.bind(test), step = test.step.bind(test);
  const commands = [];
  test.setSetup = car => {
    setup(car);
    applyTestBalance(test, testSetup(car, roll, coast));
  };
  test.step = (steer, gas, brake, flags) => {
    // The slower lap waits at the start with brake pressure. Feed the
    // resulting car state back to the guide for the rest of the run.
    if (commands.length < hold) { gas = 0; brake = 65535; flags = 0; }
    commands.push([steer, gas, brake, flags]);
    return step(steer, gas, brake, flags);
  };
  await guideLap(test, track, { background: true, setup: STOCK });
  return { commands, hash: String(test.stateHash()) };
}
const reference = await clubLap(1, -1);
const slower = await clubLap(1, -1, 220);
assert.ok(slower.commands.length > reference.commands.length);

const pictures = process.argv[2];
if (pictures) await mkdir(pictures, { recursive: true });
const server = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)), "--port", "0",
  "--track", fileURLToPath(new URL("../assets/tracks/club/track.bin", import.meta.url))],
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, screen: { width: 3440, height: 1440 } });
  await softwareCheck(page);
  const errors = [], $ = id => page.locator("#" + id);
  const shot = async name => { if (pictures) await page.screenshot({ path: join(pictures, name + ".png") }); };
  page.setDefaultTimeout(45000);
  page.on("console", m => { if (m.type() === "warning" && /^Setup test/.test(m.text())) console.log(m.text().slice(0, 140)); });
  page.on("pageerror", error => errors.push(error.message));
  if (process.env.APEX_SOFTWARE_GL === "1") {
    // The graphics are software-rendered in the optional CI smoke test.
    // Use the shipping low preset there, with the same car and circuit.
    await page.addInitScript(() => {
      localStorage.setItem("sttr-picture", "low");
      localStorage.setItem("sttr-postfx", "false");
      localStorage.setItem("sttr-resolution", "60");
    });
    page.on("pageerror", error => console.error(error.message));
    page.on("console", m => { if (m.type() === "error") console.error(m.text().slice(0, 220)); });
    page.on("response", r => { if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname); });
  }
  const posts = [];
  let visitor = false, sessions = 0;
  let mode = "bad", loads = 0, unblock;
  const pause = new Promise(resolve => { unblock = resolve; });
  await page.route("**/*", async route => {
    const request = route.request(), target = request.url();
    if (request.method() !== "GET") posts.push(target);
    if (target.startsWith("blob:" + url) && request.method() === "GET") return route.continue();
    if (!target.startsWith(url) || request.method() !== "GET") return route.abort();
    if (target.startsWith(url + "api/session")) {
      sessions++;
      return route.fulfill({ status: 429, body: "Local test" });
    }
    if (visitor && target === url + "api/track/current") {
      const response = await route.fetch();
      const headers = response.headers();
      delete headers["x-apex-practice"];
      return route.fulfill({ response, headers });
    }
    if (target.startsWith(url + "house/")) return route.fulfill({ json: null });
    if (target.endsWith("/balance.wasm")) {
      loads++;
      // A malformed response should leave the regular game intact and allow a retry.
      if (mode === "bad") return route.fulfill({ status: 200, body: "broken", contentType: "application/wasm" });
      if (mode === "pending") await pause;
    }
    return route.continue();
  });
  const onGrid = () => page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading")
    && !window.__sttr.info().started && !document.querySelector("#drive").disabled, null, { timeout: 150000 }).catch(async err => {
    console.error("Grid load", await page.evaluate(() => [!!window.__sttr,
      document.body.className, document.body.innerText.slice(0, 240)]), errors);
    throw err;
  });
  // Closing a dialog clears .open before its close event releases input.
  const driving = () => page.waitForFunction(() => window.__sttr.canAdvance() &&
    !document.querySelector("#config").open && !document.querySelector("#menu").open);
  const open = async () => {
    await $("btnSetup").click();
    await $("assistsTab").click();
    await $("balanceSetup").waitFor({ state: "visible" });
    const summary = page.locator("#balanceSetup > summary");
    if (!await $("balanceSetup").evaluate(el => el.open)) await summary.click();
  };
  const stock = () => page.evaluate(() => {
    const { sim, input } = window.__sttr;
    return sim === window.originalCar && sim === input.simHandle && !sim.e.sim_set_practice_balance &&
      sim.constructor.module === window.originalModule && sim.constructor.build === window.originalBuild;
  });
  const launch = async () => {
    await $("testBalance").click();
    await driving();
    await $("practiceTag").waitFor({ state: "visible" });
    assert.match(await $("practiceTag").textContent(), /no scores/i);
    assert.ok(await $("ffbAutoBtn").isDisabled());
    assert.equal(await page.evaluate(() => window.__sttr.pitMgr.serviceEnabled), false);
    assert.equal(await page.evaluate(() => {
      const { input, sim, info } = window.__sttr;
      return !info().ranked && sim !== window.originalCar && input.simHandle === sim
        && typeof sim.e.sim_set_practice_balance === "function" && sim.constructor.module === window.originalModule;
    }), true);
  };
  const save = async (button, name) => {
    // Feedback remembers its disclosure independently of the active tab.
    // Search can leave this closed when a driver later returns to save.
    if (button === "saveRack") {
      const more = page.locator('#feedbackPanel details[data-tab="feedback"]');
      if (!await more.evaluate(el => el.open)) await more.locator(":scope > summary").click();
    }
    await $(button).waitFor({ state: "visible" });
    assert.equal(await $(button).isDisabled(), false,
      button + ": " + await $("rackSummary").textContent() + " " + errors.join(", "));
    let download;
    try {
      [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 18000 }),
        $(button).click({ timeout: 11000 }),
      ]);
    } catch (error) {
      await shot("save-" + button);
      console.error("Failed CSV export", button, errors, await $("rackSummary").textContent());
      throw error;
    }
    assert.match(download.suggestedFilename(), name);
    return readFileSync(await download.path(), "utf8").trim().split("\n").length;
  };
  const run = async () => {
    const info = await page.evaluate(() => {
      const game = window.__sttr;
      game.setInputOverride(() => ({ throttle: 1, brake: 0, steer: 0, source: "keyboard" }));
      game.skipCountdown();
      for (let i = 0; i < 10; ++i) game.advance(100);
      game.setInputOverride(null);
      return game.info();
    });
    assert.ok(info.ticks > 5 && info.speed > 1 && !info.ranked && !info.frozen, JSON.stringify(info));
  };
  const store = () => page.evaluate(() => localStorage.getItem("sttr-car-setup-v2"));
  const values = () => Promise.all([$("rollBars").inputValue(), $("coastLock").inputValue()]);
  const gridAgain = async () => {
    await page.keyboard.press("Escape");
    await $("returnGrid").click();
    await onGrid();
    assert.ok(await stock());
  };

  await page.goto(url + "?layout=club", { waitUntil: "commit" });
  await onGrid();
  const settings = await store();
  const normal = await page.evaluate(() => {
    const sim = window.originalCar = window.__sttr.sim;
    window.originalBuild = sim.constructor.build;
    window.originalModule = sim.constructor.module;
    return [document.querySelector("#practiceTag").textContent, document.querySelector("#ffbAutoBtn").disabled];
  });
  assert.ok(await stock());
  await $("trialTab").click();
  await open();
  const heading = page.locator("#balanceSetup > summary");
  await heading.click();
  await $("feedbackTab").click();
  for (const term of ["Practice setup", "anti roll", "differential", "coast", "Test drive"]) {
    await $("setupSearch").fill(term);
    for (const part of [heading, $("rollBars"), $("coastLock"), $("testBalance")]) {
      assert.ok(await part.isVisible(), "incomplete practice setup for " + term);
    }
  }
  await $("setupSearch").fill("brake balance");
  assert.ok(await $("carBias").isVisible() && await $("testBalance").isHidden());
  await $("setupSearch").fill("");
  await $("assistsTab").click();
  if (!await $("balanceSetup").evaluate(el => el.open)) await page.locator("#balanceSetup > summary").click();
  assert.deepEqual(await values(), ["0", "0"]);
  await $("rollBars").selectOption("-1");
  await $("coastLock").selectOption("1");
  await $("resetTab").click();
  assert.deepEqual(await values(), ["0", "0"]);
  await $("undoReset").click();
  assert.deepEqual(await values(), ["-1", "1"]);
  assert.equal(loads, 0, "optional module loaded without a request");
  await $("testBalance").scrollIntoViewIfNeeded();
  await shot("test-desktop");
  await $("testBalance").click();
  await page.waitForFunction(() => /unavailable/i.test(document.querySelector("#testNote").textContent));
  assert.ok(await stock() && await $("testBalance").isEnabled());

  mode = "pending";
  const requested = page.waitForRequest(r => r.url().endsWith("/balance.wasm"));
  await $("testBalance").click();
  await requested;
  assert.ok(await $("testBalance").isDisabled());
  await $("closeConfig").click();
  await open();
  mode = "ok";
  unblock();
  await page.waitForFunction(() => !document.querySelector("#testBalance").disabled);
  assert.ok(await stock() && await $("config").isVisible(), "an old request stole the next session");
  await page.setViewportSize({ width: 390, height: 844 });
  await $("testBalance").scrollIntoViewIfNeeded();
  assert.ok(await $("testBalance").evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await shot("test-portrait");
  await page.setViewportSize({ width: 1280, height: 720 });
  await launch();
  await shot("test-cockpit");
  await run();
  await page.keyboard.press("Escape");
  await $("again").waitFor();
  assert.match(await $("pauseContext").textContent(), /32\/22 bars.*32%/);
  await $("again").click();
  await driving();
  assert.equal(await stock(), false);
  await run();
  await page.keyboard.press("i");
  await $("feedbackTab").click();
  assert.ok(await save("saveRack", /-dry-w0-b0-g0-test-32-22-coast32\.csv$/) > 10);
  await $("assistsTab").click();
  await $("rollBars").selectOption("1");
  await $("coastLock").selectOption("-1");
  const best = await $("gridBest").textContent();
  await launch();
  const complete = (includeCut, lap = reference) => page.evaluate(({ tape, mask }) => {
    const game = window.__sttr, original = game.sim.step;
    if (!game.sim.e.sim_set_practice_balance) throw Error("Unexpected car");
    // A lap can complete with all checkpoints and a track-limits flag.
    // Reproduce that status in this isolated local test car only.
    if (mask) game.sim.step = function(...args) { return original.apply(this, args) | mask; };
    // The launch animation samples the pedals without advancing the
    // kernel. Consume that one frame before reading command zero.
    game.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 0, source: "keyboard" }));
    game.skipCountdown();
    game.advance(2.5);
    if (game.info().ticks !== 0 || game.info().countdownMs > 0) throw Error("Unexpected launch state");
    let index = 0;
    game.setInputOverride(() => {
      const [steer, gas, brake, flags] = tape[index++] ?? [0, 0, 0, 0];
      return { steer: steer / 32767, throttle: gas / 65535, brake: brake / 65535, source: "keyboard",
        shiftUp: !!(flags & 2), shiftDown: !!(flags & 4), drs: !!(flags & 8), boost: !!(flags & 16) };
    });
    for (let i = 0; i < 2000 && !game.info().frozen && index < tape.length; i++) game.advance(100);
    game.setInputOverride(null);
    if (mask) game.sim.step = original;
    return { index, hash: String(game.sim.stateHash()), info: game.info(), lap: game.sim.lapTimeTicks() };
  }, { tape: lap.commands, mask: includeCut ? STATUS.LIMITS : 0 });
  const cut = await complete(true);
  assert.ok(cut.info.frozen && !cut.info.ranked);
  assert.match(await $("verdict").textContent(), /Test lap not counted/);
  assert.equal(await $("response").textContent(), "Track limits");
  assert.ok(await $("exportTest").isVisible());
  await $("again").click();
  await driving();
  await page.waitForFunction(() => document.querySelector("#bestVal").textContent === "—");
  const full = await complete(false);
  assert.equal(full.lap, reference.commands.length, JSON.stringify(full));
  assert.equal(full.index, full.lap);
  assert.equal(full.hash, reference.hash);
  assert.ok(full.info.frozen && !full.info.invalid && !full.info.ranked);
  await $("exportTest").waitFor();
  assert.match(await $("verdict").textContent(), /Test lap ·/);
  assert.match(await $("response").textContent(), /Best on this setup/);
  await shot("test-finish");
  const suffix = /-dry-w0-b0-g0-test-40-14-coast12\.csv$/;
  const completeRows = await save("exportTest", suffix);
  assert.ok(completeRows > full.lap / 20, "missing finished telemetry");
  await $("menuSetup").click();
  await $("feedbackTab").click();
  assert.ok(await save("saveRack", suffix) >= completeRows, "missing finished wheel trace");
  assert.equal(await store(), settings);
  const fastest = await $("bestVal").textContent();
  await $("assistsTab").click();
  await page.evaluate(() => {
    for (const [id, value] of [["carWing", 2], ["carBias", 1], ["carGearing", -1]]) {
      const slider = document.getElementById(id);
      slider.value = value;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await $("rollBars").selectOption("-1");
  await $("coastLock").selectOption("1");
  const edited = await store();
  assert.notEqual(edited, settings);
  await $("closeConfig").click();
  await $("again").click();
  await driving();
  const slowerRun = await complete(false, slower);
  assert.equal(slowerRun.hash, slower.hash);
  assert.match(await $("verdict").textContent(), /Test lap ·/);
  assert.equal(await $("bestVal").textContent(), fastest);
  await save("exportTest", suffix);
  await $("again").click();
  await driving();
  await run();
  await page.keyboard.press("Escape");
  assert.ok(await save("exportTest", suffix) < completeRows, "old telemetry leaked into the next test");
  await $("menuSetup").click();
  await $("assistsTab").click();
  await launch();
  await page.waitForFunction(() => document.querySelector("#bestVal").textContent === "—");
  await run();
  assert.ok(await $("menu").isHidden(), "reconfiguring the test returned to Pause");
  await page.keyboard.press("Escape");
  await save("exportTest", /-dry-w2-b1-g-1-test-32-22-coast32\.csv$/);
  await $("returnGrid").click();
  await onGrid();
  assert.ok(await stock());
  assert.equal(await $("gridBest").textContent(), best, "practice changed a personal best");
  assert.equal(await $("watchLast").isHidden(), true);
  console.log("PASS Club setup, both traces, manual restart, no PB", full.lap, full.hash);
  assert.deepEqual([await $("practiceTag").textContent(), await $("ffbAutoBtn").isDisabled()], normal);
  assert.equal(await store(), edited);
  assert.equal(loads, 2);
  assert.deepEqual(posts, []);

  await $("raceTab").click();
  await $("btnSetup").click();
  assert.ok(await $("balanceSetup").isHidden() && await $("testBalance").isDisabled());
  await $("setupSearch").fill("Practice setup");
  assert.ok(await $("noSettings").isVisible() && await $("testBalance").isHidden());
  await $("closeConfig").click();
  await $("trialTab").click();
  await $("drive").click();
  await driving();
  assert.ok(await stock());
  await run();
  await page.keyboard.press("i");
  await $("config").waitFor();
  assert.ok(await $("balanceSetup").isHidden() && await $("testBalance").isDisabled());
  await $("closeConfig").click();
  await gridAgain();
  // The same loopback server supplies a public dry start. No input
  // override, debug tick or account service is needed to test eligibility.
  visitor = true;
  await page.goto(url, { waitUntil: "commit" });
  await onGrid();
  await $("trialTab").click();
  await $("btnRanked").click();
  assert.equal(await $("btnRanked").getAttribute("aria-checked"), "true");
  const history = () => page.evaluate(() => Object.entries(localStorage)
    .filter(([k]) => /^sttr-(sectors|car-setup|best|pb|lap)/.test(k)).sort());
  const previous = await history();
  await open();
  await $("testBalance").click();
  await driving();
  await page.waitForFunction(() => window.__sttr.info().ticks > 80);
  assert.equal(sessions, 0);
  await page.keyboard.press("Escape");
  await $("returnGrid").click();
  await onGrid();
  assert.deepEqual(await history(), previous);
  assert.equal(await $("btnRanked").getAttribute("aria-checked"), "true");
  await $("drive").click();
  await driving();
  assert.equal(sessions, 1);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
  console.log("PASS zero challenges for test with Ranked on, one for stock");
  console.log("PASS setup test launch, recovery, restart, CSV, exit and race isolation");
} finally {
  await browser?.close();
  server.kill();
}
