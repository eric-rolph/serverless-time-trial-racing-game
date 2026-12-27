#!/usr/bin/env node
// APEX_SOFTWARE_GL=1 node tools/grid-layout-check.mjs
// DOM and controller navigation only. Stay on the local practice grid.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { softwareCheck } from "./practice-browser.mjs";

const screens = [
  { touch: false, sizes: [[1024,576], [768,432], [820,562], [900,600], [1280,720], [1366,768], [1600,900]] },
  { touch: true, sizes: [[568,320], [667,375], [720,360], [844,390], [320,568], [390,844], [1024,768]] },
];

// Retain the real PadMenu inside the page so each resize uses the same focus rules.
async function inspectGrid() {
  const { PadMenu } = await import("/js/pad-menu.js");
  const pad = new PadMenu(document), $ = id => document.getElementById(id);
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const visible = selector => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length);
  const describe = el => el?.id || el?.textContent.trim().slice(0, 30) || el?.tagName || "none";
  function check(el) {
    if (!el) throw Error("No focused control");
    const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
    const at = document.elementFromPoint(left + width / 2, top + height / 2);
    if (!width || !height || el.disabled || left < -0.5 || right > innerWidth + 0.5 || !el.contains(at)) {
      throw Error(describe(el) + " unreachable at " + [left, top, right, bottom].map(Math.round) + ", hit " + describe(at));
    }
  }
  function fits(el) {
    const extra = el.scrollWidth - el.clientWidth;
    if (extra > 1) throw Error(describe(el) + " scrolls horizontally by " + extra + " px");
  }
  function skill(label) {
    const el = document.activeElement;
    if (!el.matches("#rcSkill button") || el.textContent.trim() !== label) {
      throw Error("Expected keyboard focus on " + label + ", reached " + describe(el));
    }
    check(el);
    fits(el);
  }
  function selected(id) {
    const active = visible('nav button[aria-pressed="true"]').map(el => el.id);
    if (active.length !== 1 || active[0] !== id) throw Error("Expected " + id + ", selected " + active);
  }
  async function race() {
    const root = $("grid"), more = $("rcMore"), settings = $("raceConfig");
    selected("raceTab");
    if (settings.hidden || !/start race/i.test($("drive").textContent)) throw Error("Wrong session on restored grid");
    more.open = false;
    pad.mark(false);
    document.activeElement?.blur();
    await frame();
    $("event").scrollTo(0, 0);
    await frame();
    fits($("event"));
    fits(settings);
    check($("drive"));
    for (const el of visible("header button, header input")) check(el);
    const first = document.querySelector('#rcSkill [aria-pressed="true"]');
    if (!first) throw Error("No selected AI skill");
    const path = [];
    for (let step = 0; step < 10; ++step) {
      // Begin at the selected skill, try the adjacent skill, then navigate down.
      pad.move(root, step === 1 ? 1 : 0, step === 1 ? 0 : 1, first);
      const el = pad.at(root);
      check(el);
      if (!settings.contains(el)) throw Error("Controller left Race settings for " + describe(el) + " via " + path);
      path.push(el.parentElement.id);
      if (el === more.querySelector("summary")) break;
    }
    if (!path.includes("rcFormat") || path.at(-1) !== "rcMore") throw Error("Missed Format or Race rules via " + path);
    pad.press(root);
    await frame();
    if (!more.open) throw Error("Race rules did not open");
    const rules = more.querySelector(".rcMoreBody");
    fits(rules);
    // The wide desktop layout intentionally places the panel beside the grid.
    // It contributes to scrollWidth even when no ancestor scrolls or clips it.
    if (getComputedStyle(rules).position === "absolute") {
      const { left, top, right, bottom } = rules.getBoundingClientRect();
      if (left < settings.getBoundingClientRect().right || top < 0 || right > innerWidth || bottom > innerHeight) {
        throw Error("Race rules outside free space at " + [left, top, right, bottom].map(Math.round));
      }
      for (const el of [$("event"), settings, more]) {
        if (getComputedStyle(el).overflowX !== "visible") throw Error(el.id + " clips Race rules");
      }
    } else {
      fits($("event"));
      fits(settings);
    }
    const controls = visible("#rcMore button");
    if (!controls.length) throw Error("No Race rules controls");
    for (const el of controls) {
      pad.take(el);
      check(pad.at(root));
    }
    more.open = false;
    pad.mark(false);
  }
  function garage() {
    const root = $("setupBody");
    pad.take($("balanceSetup").querySelector("summary"));
    for (const id of ["rollBars", "coastLock", "testBalance"]) {
      pad.move(root, 0, 1);
      const el = pad.at(root);
      if (el !== $(id)) throw Error("Expected " + id + ", reached " + describe(el));
      check(el);
    }
  }
  return { race, selected, garage, skill, check: id => check($(id)) };
}

async function visit(page, ui, hasGarage) {
  const click = id => page.locator("#" + id).click();
  const reach = async id => {
    await page.locator("#" + id).scrollIntoViewIfNeeded();
    await ui.evaluate((test, id) => test.check(id), id);
  };
  await click("btnSetup");
  await click("assistsTab");
  if (hasGarage) assert.ok(await page.locator("#balanceSetup").isHidden(), "Private setup exposed in a race");
  await click("dismiss");
  await click("onlineTab");
  await reach("onlineCreate");
  await page.locator("#onlineCreate").focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "onlinePractice");
  await reach("onlinePractice");
  await click("onlineLeave");
  await click("practiceTab");
  await ui.evaluate(test => test.selected("practiceTab"));
  await reach("pcFree");
  if (hasGarage) {
    const values = () => page.locator("#balanceSetup select").evaluateAll(fields => fields.map(el => el.value));
    const before = await values();
    // A previous successful launch must not prevent a later dismissal from returning.
    await page.locator("#config").evaluate(dialog => { dialog.returnValue = "driving"; });
    await reach("pcSetup");
    await click("pcSetup");
    await page.locator("#config[open] #balanceSetup[open]").waitFor();
    assert.equal(await page.locator("#assistsTab").getAttribute("aria-selected"), "true");
    assert.equal(await page.evaluate(() => document.activeElement.id), "rollBars");
    await ui.evaluate(test => test.check("rollBars"));
    await ui.evaluate(test => test.garage());
    await click("dismiss");
    await page.waitForFunction(() => document.activeElement.id === "pcSetup" && !document.querySelector("#config").open);
    await ui.evaluate(test => test.selected("practiceTab"));
    await ui.evaluate(test => test.check("pcSetup"));
    assert.deepEqual(await values(), before);
    assert.equal(await page.evaluate(() => window.__sttr.info().started), false);
  }
  await click("trialTab");
  await ui.evaluate(test => test.selected("trialTab"));
  await click("btnSetup");
  await click("assistsTab");
  await reach("carGearing");
  if (hasGarage) {
    const details = page.locator("#balanceSetup");
    if (!await details.evaluate(el => el.open)) await details.locator("summary").click();
    await ui.evaluate(test => test.garage());
  }
  await click("dismiss");
  await click("raceTab");
  await ui.evaluate(test => test.selected("raceTab"));
}

const server = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)), "--port", "0"],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: server.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
  if (process.env.APEX_SOFTWARE_GL === "1") args.push("--use-angle=swiftshader");
  else if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  for (const { touch, sizes } of screens) {
    const [width, height] = sizes[0], errors = [];
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, serviceWorkers: "block" });
    await softwareCheck(page);
    page.setDefaultTimeout(45000);
    page.on("pageerror", e => errors.push(e.message));
    await page.routeWebSocket(/.*/, socket => { errors.push("Unexpected socket"); socket.close(); });
    await page.route("**/*", route => {
      const req = route.request(), target = req.url();
      if (req.method() !== "GET" || !target.startsWith(url) || /\/api\/(?:session|submit)/.test(target)) {
        errors.push("Unexpected " + req.method() + " " + new URL(target).pathname);
        return route.abort();
      }
      if (target.startsWith(url + "house/")) return route.fulfill({ json: null });
      return route.continue();
    });
    await page.addInitScript(() => {
      // Keep Create focusable for the Tab check without allowing peer connections.
      window.RTCPeerConnection = class {
        constructor() { window.peerAttempt = true; throw Error("Unexpected peer connection"); }
      };
      localStorage.setItem("sttr-race-settings", JSON.stringify({
        sessionMode: "ai_race", gridSize: 8, laps: 3, chosenSlot: 4, placementMode: "choose",
      }));
      localStorage.setItem("sttr-picture", "low");
      localStorage.setItem("sttr-resolution", "60");
      localStorage.setItem("sttr-postfx", "false");
    });
    await page.goto(url + "?layout=club", { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 150000 });
    await page.evaluate(async () => { await document.fonts.ready; });
    const ui = await page.evaluateHandle(inspectGrid);
    const hasGarage = await page.locator("#balanceSetup").count() > 0;
    for (const [width, height] of sizes) {
      console.log(touch ? "Touch" : "Desktop", width, height, hasGarage ? "with private setup" : "standard setup");
      await page.setViewportSize({ width, height });
      await ui.evaluate(test => test.race());
      await page.locator("#rcSkill button").first().focus();
      for (const label of ["Adaptive", "Rookie", "Club", "Pro", "Extreme"]) {
        if (label !== "Adaptive") await page.keyboard.press("Tab");
        await ui.evaluate((test, name) => test.skill(name), label);
      }
      await page.keyboard.press("Shift+Tab");
      await ui.evaluate(test => test.skill("Pro"));
      if ([320, 390, 568, 844, 1024, 1280].includes(width)) await visit(page, ui, hasGarage);
      assert.equal(await page.evaluate(() => Boolean(window.__sttr.info().started || window.peerAttempt)), false);
      assert.deepEqual(errors, []);
    }
    await ui.dispose();
    await page.close();
  }
  console.log("PASS restored race, grid controls, rules, practice and setup navigation.");
} finally {
  await browser?.close();
  server.kill();
}
