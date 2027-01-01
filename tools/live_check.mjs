#!/usr/bin/env node
// Plays the public game as a visitor would and fails when something is broken: it loads, one lap can be finished, and a
// race is still running after six minutes. Runs every day (.github/workflows/live-check.yml) and before a release.
//
//   node tools/live_check.mjs [--url https://...] [--out folder] [--channel chrome] [--race-seconds 375] [--only load|lap|race|grid] [--gpu]
//
// It only reads. Every request that is not a GET, and every connection to the referee, is stopped inside the browser,
// so no lap, no name and no race request ever reaches the site.
//
// Exit 0: fine. Exit 1: something is broken; the pictures are in --out. Needs `npm ci` in tools/ and a browser.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: options } = parseArgs({ options: {
  url: { type: "string", default: process.env.WORKER_URL || "https://sttr-referee.ericrolph.workers.dev" },
  out: { type: "string", default: join(tmpdir(), "apex-live-check") }, channel: { type: "string" }, only: { type: "string", default: "" },
  "race-seconds": { type: "string", default: "375" }, gpu: { type: "boolean" },
} });
const LOAD_MS = 180_000, LAP_TRIES = 3, RACE_TRIES = 2, LAP_SECONDS = 290, STILL_MS = 20_000;
const wait = (ms) => new Promise((next) => setTimeout(next, ms));

/** Runs in the page before the game: a gamepad that the pilot below moves. */
function plugInPad() {
  const pad = {
    id: "Live check pad (STANDARD GAMEPAD)", index: 0, connected: true, mapping: "standard", timestamp: 1, axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  };
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad] });
  window.__pad = pad;
  localStorage.setItem("sttr-race-settings", JSON.stringify({ sessionMode: "trial", raceFormat: "straight", laps: 10, gridSize: 6 }));
}

/** Runs in the page: a careful driver who sees only what the page shows about the car and the road. */
function letPilotDrive() {
  const { track } = window.__sttr, road = track.center, n = road.length, plan = new Float64Array(n);
  const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  for (let i = 0; i < n; i++) {
    const a = road[(i - 5 + n) % n], b = road[i], c = road[(i + 5) % n];
    const area = Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]));
    const bend = 2 * area / Math.max(1e-6, flat(a, b) * flat(b, c) * flat(a, c));
    plan[i] = Math.min(52, Math.sqrt(6.2 / Math.max(bend, 1e-5)));
  }
  for (let i = 2 * n; i-- > 0;) plan[i % n] = Math.min(plan[i % n], Math.sqrt(plan[(i + 1) % n] ** 2 + 2 * 4 * flat(road[i % n], road[(i + 1) % n])));
  const pad = window.__pad, clamp = (v, low, high) => Math.max(low, Math.min(high, v));
  const press = (button, value) => { pad.buttons[button].value = value; pad.buttons[button].pressed = value > 0.05; };
  let steer = 0;
  window.__pilot ??= { frames: 0 };
  clearInterval(window.__pilot.timer);
  window.__pilot.timer = setInterval(() => {
    const s = window.__sttr.info(), at = Math.floor(s.lapProgress * n) % n;
    const goal = road[(at + Math.max(3, Math.round((4 + 0.42 * s.speed) / 2.5))) % n], dx = goal[0] - s.pos[0], dz = goal[2] - s.pos[2];
    const [x, y, z, w] = s.quat;
    const side = dx * (1 - 2 * (y * y + z * z)) + dz * 2 * (x * z - y * w), ahead = dx * 2 * (x * z + y * w) + dz * (1 - 2 * (x * x + y * y));
    steer += clamp(Math.atan2(side, Math.max(1, ahead)) / (Math.PI / 6) - steer, -0.12, 0.12);
    const more = plan[(at + 3) % n] - s.speed;
    pad.axes[0] = clamp(-steer, -1, 1); // the kernel steers the other way round
    press(7, clamp(0.12 + 0.25 * more, 0, 0.85)); // right trigger
    press(6, clamp(-0.22 * more, 0, 0.6)); // left trigger
    pad.timestamp = performance.now();
  }, 16);
}

/** The picture is checked once, then nothing is drawn any more: a build machine has no graphics card. */
function stopDrawing() {
  const gl = WebGL2RenderingContext.prototype;
  for (const call of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]) gl[call] = () => {};
}

/** Contrast of a picture, 0 for one flat colour. A page that draws nothing stays under 4. */
async function contrast(page, png) {
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(160, 90), pen = canvas.getContext("2d");
    pen.drawImage(bitmap, 0, 0, 160, 90);
    const { data: p } = pen.getImageData(0, 0, 160, 90), light = [];
    for (let i = 0; i < p.length; i += 4) light.push(0.3 * p[i] + 0.6 * p[i + 1] + 0.1 * p[i + 2]);
    const mean = light.reduce((a, b) => a + b) / light.length;
    return Math.sqrt(light.reduce((a, b) => a + (b - mean) ** 2, 0) / light.length);
  }, png.toString("base64"));
}

async function open(browser, faults) {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 } }), page = await context.newPage(), counted = { requests: 0, stopped: 0 };
  page.on("pageerror", (e) => faults.push(`page error: ${e.message}`));
  page.on("crash", () => faults.push("the page crashed"));
  page.on("request", () => counted.requests++);
  // The page itself is blocked by nothing but this: only reading passes
  await context.route("**/*", (route) => {
    if (route.request().method() === "GET") return route.continue();
    counted.stopped++;
    return route.abort();
  });
  await context.routeWebSocket(/.*/, (socket) => { counted.stopped++; void socket.close(); });
  await page.addInitScript(plugInPad);
  const started = Date.now();
  await page.goto(options.url, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
  while (!await page.evaluate(() => Boolean(window.__sttr) && !document.body.classList.contains("loading"))) {
    if (faults.length) throw new Error(`the game did not start: ${faults[0]}`);
    if (Date.now() - started > LOAD_MS) throw new Error(`the game was still loading after ${LOAD_MS / 1000} s: ${await page.evaluate(() => document.querySelector("#statusText")?.textContent)}`);
    await wait(500);
  }
  return { context, page, counted, seconds: (Date.now() - started) / 1000 };
}

async function photograph(page, name) {
  const png = await page.screenshot({ timeout: 90_000 });
  writeFileSync(join(options.out, `${name}.png`), png);
  return png;
}

async function lap(page, faults) {
  let why = "";
  for (let attempt = 1; attempt <= LAP_TRIES; attempt++) {
    if (attempt === 1) await page.click("#drive");
    else if (await page.evaluate(() => Boolean(document.querySelector("#menu[open]")))) await page.click("#again");
    else await page.keyboard.press("KeyR");
    await page.waitForFunction(() => window.__sttr.info().started && window.__sttr.info().countdownMs <= 0, null, { timeout: LOAD_MS }); // the first start builds what the start screen did not need
    await page.evaluate(letPilotDrive);
    const started = Date.now();
    let ticks = -1, moved = Date.now();
    for (;;) {
      await wait(1000);
      if (faults.length) throw new Error(faults[0]);
      // A counted lap first shows its time over the picture; the result page opens from there
      await page.evaluate(() => { const next = document.querySelector("#toResults"); if (next?.checkVisibility()) next.click(); });
      const now = await page.evaluate(() => ({ ...window.__sttr.info(), verdict: document.querySelector("#menu[open] #verdict")?.textContent ?? "" }));
      // A finished lap opens the result page, whatever it calls it; the others are about laps that do not count
      if (now.verdict && !/invalid|incomplete|limit|paused/i.test(now.verdict)) return { ticks: now.ticks, attempt };
      if (now.ticks !== ticks) { ticks = now.ticks; moved = Date.now(); }
      why = now.verdict || `at ${(100 * now.lapProgress).toFixed(0)} % of the lap after ${LAP_SECONDS} s`;
      if (now.verdict || Date.now() - started > LAP_SECONDS * 1000) break; // off the road: once more
      if (Date.now() - moved > STILL_MS) throw new Error(`the lap stood still at tick ${ticks}`);
    }
  }
  throw new Error(`no lap was finished in ${LAP_TRIES} tries, the last one ended ${why}`);
}

/** Inspect the actual shader inputs as soon as the grid is ready, before the lights go out. */
async function gridPaint() {
  const { aiRace, postFx, startAIRace } = window.__sttr;
  const { properties } = postFx.renderer;
  const names = ["uLiveryTop", "uLiverySide", "uLiverySpecTop", "uLiverySpecSide"];
  const results = [];
  for (const phase of ["start", "restart"]) {
    // Shader preparation yields to the browser. A frame can upload a map before
    // startAIRace resolves, so remember its state at the first lookup on this grid.
    const previous = aiRace.cars, first = new Map(), get = properties.get;
    properties.get = function (object) {
      const entry = get.call(this, object);
      if (aiRace.cars !== previous && object.isTexture && !first.has(object)) first.set(object, entry.__version === object.version);
      return entry;
    };
    try { await startAIRace(); } finally { properties.get = get; }
    if (aiRace.cars === previous) throw new Error(`${phase}: no new grid`);
    if (aiRace.cars.length !== 5) throw new Error(`${phase}: expected five rivals, found ${aiRace.cars.length}`);
    let ready = 0;
    for (const car of aiRace.cars) {
      const maps = new Set();
      car.mesh.traverse(({ material }) => {
        for (const m of material ? [material].flat() : []) {
          const uniforms = properties.get(m).uniforms;
          for (const key of names) {
            const texture = uniforms?.[key]?.value;
            if (texture?.isTexture) maps.add(texture);
          }
        }
      });
      if (maps.size !== names.length) throw new Error(`${phase}: a rival has ${maps.size} paint maps instead of four`);
      for (const texture of maps) {
        if (first.get(texture) !== false && properties.get(texture).__version === texture.version) ready++;
      }
    }
    const total = names.length * aiRace.cars.length;
    if (ready !== total) throw new Error(`${phase}: ${total - ready} of ${total} rival paint maps were late`);
    results.push(`${phase} ${ready}/${total}`);
  }
  return results.join(", ");
}

async function race(page, faults, seconds, attempt = 1) {
  await page.evaluate(() => { void window.__sttr.startAIRace(); });
  await page.waitForFunction(() => window.__sttr.aiRace.cars.length > 0 && window.__sttr.info().started, null, { timeout: LOAD_MS });
  await page.evaluate(letPilotDrive);
  let last = -1, moved = Date.now(), marks = [];
  for (;;) {
    await wait(2000);
    if (faults.length) throw new Error(`after ${last.toFixed(0)} s of racing: ${faults[0]}`);
    const now = await page.evaluate(() => {
      const { raceElapsedMs, phase, cars, _redRows } = window.__sttr.aiRace;
      return { seconds: raceElapsedMs / 1000, phase, red: Boolean(_redRows), leader: Math.max(...cars.map((c) => c.lap)), menu: document.querySelector("#menu[open] #verdict")?.textContent ?? "" };
    });
    // An accident can stop a race by the rules of the game, and its result page may be open already. That is no fault, but it
    // proves nothing either: race again.
    if (now.red && (now.menu || now.phase === "finished") && attempt < RACE_TRIES) {
      console.log(`race: stopped by a red flag after ${now.seconds.toFixed(0)} s, once more`);
      return race(page, faults, seconds, attempt + 1);
    }
    if (now.menu) throw new Error(`the race was interrupted after ${now.seconds.toFixed(0)} s: ${now.menu}`);
    if (now.seconds !== last) { last = now.seconds; moved = Date.now(); }
    for (const mark of [60, 180, 360]) if (last > mark && !marks.includes(mark)) { marks.push(mark); console.log(`race: ${mark} s passed, leader in lap ${now.leader}`); }
    if (last >= seconds) return { seconds: last, leader: now.leader };
    if (now.phase === "finished") {
      throw new Error(`the race was over after ${last.toFixed(0)} s, ${now.red ? `red flag in ${attempt} tries` : "too early to prove anything"}`);
    }
    if (Date.now() - moved > STILL_MS) throw new Error(`the race froze after ${last.toFixed(0)} s`);
  }
}

mkdirSync(options.out, { recursive: true });
const browser = await chromium.launch({
  headless: true, ...(options.channel ? { channel: options.channel } : {}),
  args: ["--mute-audio", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required",
    ...(options.gpu ? ["--enable-gpu"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])],
});
// A page that has crashed can leave every call waiting: the whole check ends in any case
setTimeout(() => {
  console.log("FAIL  the check itself did not come to an end");
  process.exit(1);
}, 35 * 60_000).unref();
let failed = 0;
const check = async (name, work) => {
  if (options.only && options.only !== name) return;
  const faults = [];
  let game = null;
  try {
    game = await open(browser, faults);
    console.log(`ok    ${name}: ${await work(game, faults)}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}: ${error.message}`);
    if (game && !faults.includes("the page crashed")) await photograph(game.page, `${name}-failed`).catch(() => {});
  } finally { await Promise.race([game?.context.close(), wait(10_000)]); }
};
try {
  // Opt in to two rendered starts separately from the daily software-rendered race.
  if (options.only === "grid") await check("grid", async ({ page }, faults) => {
    const summary = await page.evaluate(gridPaint);
    if (faults.length) throw new Error(faults[0]);
    return summary;
  });
  await check("load", async ({ page, counted, seconds }) => {
    const value = await contrast(page, await photograph(page, "menu"));
    if (value < 4) throw new Error(`the start screen is blank (contrast ${value.toFixed(1)})`);
    return `${seconds.toFixed(0)} s, ${counted.requests} requests, contrast ${value.toFixed(0)}`;
  });
  await check("lap", async ({ page }, faults) => {
    await page.evaluate(stopDrawing);
    const { ticks, attempt } = await lap(page, faults);
    // The lap driven again for MoTeC: a file of its own format with every channel in it
    if (await page.evaluate(() => !document.querySelector("#exportMotec").checkVisibility())) await page.click("#moreToggle"); // on a small screen
    const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.click("#exportMotec", { timeout: 10_000 })]);
    const bytes = readFileSync(await file.path()), channels = bytes.readUInt32LE(86), samples = bytes.readUInt32LE(13384 + 12);
    if (!file.suggestedFilename().endsWith(".ld") || bytes.readUInt32LE(0) !== 0x40 || channels < 60 || Math.abs(samples - ticks / 2) > 2) throw new Error(`the lap for MoTeC is wrong: ${channels} channels, ${samples} samples for ${ticks} ticks`);
    return `${(ticks / 400).toFixed(1)} s, try ${attempt}, ${(bytes.length / 1e6).toFixed(1)} MB for MoTeC`;
  });
  await check("race", async ({ page }, faults) => {
    await page.evaluate(stopDrawing);
    const { seconds, leader } = await race(page, faults, Number(options["race-seconds"]));
    return `still running after ${seconds.toFixed(0)} s, leader in lap ${leader}`;
  });
} finally { await Promise.race([browser.close(), wait(10_000)]); }
process.exit(failed ? 1 : 0);
