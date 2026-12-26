#!/usr/bin/env node
// One real, fresh browser. Only files present in worker/dist may reach the local
// practice server. No public traffic, accounts, laps posted or live load tests.
// Build with the staged sim, circuit and house laps first. Queue this GPU job.
// node tools/viral-smoke.mjs [--out path/to/screenshots] [--status 429|503]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { WORLD_LAYOUT_VERSION } from "../worker/public/js/world-colliders.js";

const { values } = parseArgs({ options: {
  out: { type: "string" }, status: { type: "string" }, dir: { type: "string", default: "dist" },
} });
assert.equal(values.dir, "dist", "use the bundled build for static-asset checks");
if (values.status) assert.ok(["429", "503"].includes(values.status));
if (values.out) mkdirSync(values.out, { recursive: true });
const dir = fileURLToPath(new URL("../worker/dist/", import.meta.url));
const files = new Set(readdirSync(dir, { recursive: true }).map(path => "/" + path.split(sep).join("/")));
assert.ok(files.has("/index.html"), "build worker/dist before testing");
const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--visitor", "--port", "0", "--dir", values.dir], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
const errors = [], api = [], requested = new Set(), screen = { width: 1024, height: 640 };
let browser, page, challenge, stage = "loading";
const shot = async name => {
  if (values.out && page && !page.isClosed()) await page.screenshot({
    path: join(values.out, name + ".png"), timeout: 15000,
    maskColor: "#152237", mask: [page.locator("#name:visible, #entries:visible, #onlineIn:visible, #onlineOut:visible")],
  });
};
const click = selector => page.locator(selector).click({ timeout: 12000 });
const selected = () => page.locator("#btnRanked").getAttribute("aria-checked");
const drive = async () => {
  await click("#drive");
  await running();
};
const running = async () => page.waitForFunction(() => {
  const s = window.__sttr.info();
  return s.started && !s.frozen && s.countdownMs <= 0 && s.ticks > 0;
}, null, { timeout: 90000 });
async function accelerate() {
  await page.keyboard.down("w");
  try { await page.waitForFunction(() => window.__sttr.info().speed > 5); }
  finally { await page.keyboard.up("w"); }
}
async function restart() {
  await click("#restart");
  await page.waitForFunction(() => window.__sttr.info().speed < 1);
  await running();
}
async function grid() {
  await click("#pause");
  await click("#returnGrid");
  // An AI grid slot behind the timing line can be near the end of the lap.
  if (await page.locator("#returnGrid").textContent() === "Lose this lap?") await click("#returnGrid");
  await page.waitForFunction(() => !window.__sttr.info().started && !document.querySelector("dialog[open]"));
}
async function checkPhone(width, height) {
  await page.setViewportSize({ width, height });
  await page.locator("#touchPad.on .tcPedal.gas").waitFor({ timeout: 5000 });
  const problems = await page.evaluate(() => {
    const selectors = ["#hud", ".tcKeys", ".tcSteer", ".tcPedals"];
    const boxes = selectors.map(s => document.querySelector(s).getBoundingClientRect());
    const issues = [];
    for (const [i, box] of boxes.entries()) {
      if (!box.width || box.left < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1)
        issues.push(selectors[i] + " outside viewport");
    }
    // The steering capture area extends above the knob, behind the instruments.
    for (const [a, b] of [[0, 1], [0, 3], [1, 2], [1, 3], [2, 3]]) {
      const x = boxes[a], y = boxes[b];
      if (x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom)
        issues.push(selectors[a] + " overlaps " + selectors[b]);
    }
    for (const control of document.querySelectorAll("#touchPad .tcPedal, #touchPad .tcKeys button:not(.tcGear)")) {
      const b = control.getBoundingClientRect();
      if (b.width < 44 || b.height < 44 || !control.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)))
        issues.push("unreachable " + control.textContent);
    }
    return issues;
  });
  assert.deepEqual(problems, [], "touch controls at " + width + "px");
  await shot("phone-" + width);
}

try {
  const lines = createInterface({ input: practice.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  const context = await browser.newContext({ viewport: screen, hasTouch: true, serviceWorkers: "block" });
  await context.routeWebSocket(/.*/, ws => { errors.push("unexpected WebSocket during " + stage); void ws.close(); });
  await context.route("**/*", route => {
    const req = route.request(), at = new URL(req.url()), path = at.pathname;
    if (at.origin !== new URL(url).origin) {
      errors.push("external request during " + stage);
      return route.abort();
    }
    if (path.startsWith("/api/")) {
      api.push(path);
      if (req.method() !== "GET") errors.push("unexpected write during " + stage);
      if (path === "/api/session" && challenge) return route.fulfill({ json: challenge });
      const status = Number(values.status) || (path === "/api/session" ? 429 : 503);
      return route.fulfill({ status, json: { error: "unavailable" }, headers: { "Retry-After": "60" } });
    }
    if (req.method() !== "GET" || !files.has(path === "/" ? "/index.html" : path)) {
      errors.push("unexpected route during " + stage + ": " + path);
      return route.abort();
    }
    requested.add(path);
    return route.continue();
  });
  page = await context.newPage();
  page.on("pageerror", err => errors.push(err.message.slice(0, 180)));
  page.on("crash", () => errors.push("page crashed"));
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 120000 });
  const boot = await page.evaluate(() => ({
    ...globalThis.apexCircuit,
    maps: globalThis.apexMobilePictures, bytes: globalThis.apexBytes, board: globalThis.apexBoard,
  }));
  assert.match(boot.track, /^\/f\/[a-f0-9]{16}\/track\.bin$/);
  assert.match(boot.sim, /^\/f\/[a-f0-9]{16}\/sim\.wasm$/);
  assert.ok(requested.has(boot.track) && requested.has(boot.sim), "missing static physics or circuit");
  assert.ok(boot.bytes.mobileAssets > 0 && boot.bytes.mobileAssets < boot.bytes.assets);
  const compact = Object.entries(boot.maps).filter(([, url]) => requested.has(url));
  assert.ok(compact.length > 0, "no mobile textures requested");
  assert.deepEqual(Object.keys(boot.maps).filter(url => requested.has(url)), [], "unnecessary full-size maps");
  assert.deepEqual(api, []);
  assert.equal(await selected(), "false");
  assert.deepEqual(errors, []);
  await shot("grid");
  await page.setViewportSize({ width: 320, height: 640 });
  for (const selector of ["#btnRanked", "#drive"]) {
    assert.ok(await page.locator(selector).evaluate(el => {
      const b = el.getBoundingClientRect();
      return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.height >= 44 &&
        el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }), selector + " unreachable on a small phone");
  }
  assert.ok(await page.evaluate(() => {
    const logo = document.querySelector("header .wordmark").getBoundingClientRect();
    const bar = document.querySelector("header nav").getBoundingClientRect();
    return logo.top >= 0 && logo.bottom <= bar.top && bar.bottom <= document.querySelector("#event").getBoundingClientRect().top + 1;
  }), "small phone header wrapped over the menu");
  await shot("grid-320");
  await page.setViewportSize(screen);
  console.log("PASS  Static boot, mobile maps requested:", compact.length, "asset estimates:", boot.bytes);

  stage = "casual driving";
  await drive();
  await checkPhone(320, 640);
  await checkPhone(360, 740);
  // Hold the actual on-screen pedal, with the same pointer events as a thumb.
  const gas = await page.locator("#touchPad .gas").boundingBox();
  await page.mouse.move(gas.x + gas.width / 2, gas.y + gas.height / 4);
  await page.mouse.down();
  try { await page.waitForFunction(() => window.__sttr.input.touchLive && window.__sttr.info().speed > 5); }
  finally { await page.mouse.up(); }
  await page.setViewportSize(screen);
  await restart();
  await accelerate();
  await shot("solo");
  await grid();
  assert.deepEqual(api, []);
  assert.deepEqual(errors, []);
  console.log("PASS  Solo drive, touch, restart and keyboard with no API requests");

  stage = "ranked fallback";
  await click("#trialTab");
  await click("#btnRanked");
  assert.equal(await selected(), "true");
  assert.deepEqual(api, [], "selecting the switch must not request a proof");
  await drive();
  await accelerate();
  assert.equal(await selected(), "false");
  assert.deepEqual(api, ["/api/session"]);
  await restart();
  await accelerate();
  await grid();
  assert.deepEqual(api, ["/api/session"], "automatic retry after fallback");
  console.log("PASS  Ranked attempt tried one challenge, drove locally and stayed unranked");

  stage = "local AI race";
  await click("#raceTab");
  await click('#rcFormat button[data-val="straight"]');
  await click('#rcGridSize button[data-val="4"]');
  await drive();
  await page.waitForFunction(() => window.__sttr.aiRace.active && window.__sttr.aiRace.cars.length > 0);
  await accelerate();
  await shot("ai");
  await grid();
  assert.deepEqual(api, ["/api/session"]);
  console.log("PASS  Local AI grid and driving during outage");

  stage = "standings";
  await click("#trialTab");
  await click("#boardTab");
  await page.locator("#boardLive:enabled").waitFor({ timeout: 8000 });
  if (boot.board) {
    assert.ok(requested.has(boot.board), "static snapshot was skipped");
    assert.match(await page.locator("#sessionStatus").textContent(), /^Snapshot/);
  }
  assert.deepEqual(api, ["/api/session"]);
  await click("#boardLive");
  await page.locator("#boardRetry").waitFor({ timeout: 8000 });
  assert.ok(await page.locator("#boardRetry").isDisabled(), "retry storm allowed");
  await click("#trialTab");
  assert.deepEqual(api, ["/api/session", "/api/leaderboard"], "unexpected retry or new session");
  assert.ok(await page.evaluate(() => {
    const app = window.__sttr, renderer = app.postFx.renderer;
    return !app.fault && !renderer.getContext().isContextLost() && renderer.info.render.calls > 0;
  }), "the renderer stopped");
  assert.deepEqual(errors, []);
  console.log("PASS  Standings offline, retries bounded, no external traffic or WebSockets");

  stage = "ranked recovery";
  const track = boot.trackHash, sim = boot.simHash;
  challenge = {
    track, sim, event: track + "-" + sim + "-w" + WORLD_LAYOUT_VERSION,
    sid: "a".repeat(32), token: "test-only", issuedAtMs: Date.now(),
  };
  await click("#btnRanked");
  await drive();
  await accelerate();
  assert.equal(await selected(), "true");
  assert.equal(await page.evaluate(() => window.__sttr.info().ranked), true);
  await grid();
  assert.deepEqual(api, ["/api/session", "/api/leaderboard", "/api/session"]);
  assert.deepEqual(errors, []);
  console.log("PASS  Explicit Ranked start pinned a matching mock challenge at tick zero");
} catch (err) {
  console.error("Failed during " + stage, err.message, errors.slice(0, 5), api);
  await shot("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  practice.kill();
  await browser?.close();
}
