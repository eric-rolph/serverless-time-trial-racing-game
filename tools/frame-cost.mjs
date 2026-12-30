#!/usr/bin/env node
// Milliseconds per picture, processor and graphics card together, at fixed moments of a race and of the guide lap.
//   node tools/frame-cost.mjs <new folder> [--game other/checkout] [--track track.bin] [--size 1920x1080] [--picture high] [--grid 8]
// Run it through the shared PC queue with nothing beside it, old and new in turns. It says what a change costs on this
// machine. It does not stand for the frame rate on another one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const [out, ...args] = process.argv.slice(2);
assert.ok(out && !out.startsWith("--"), "Pass an output folder");
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const only = option("--only"), track = option("--track"), moving = args.includes("--moving");
const list = (name, or) => option(name)?.split(",") ?? or;
const [width, height] = (option("--size") ?? "1600x900").split("x").map(Number);
await mkdir(out, { recursive: true });

const here = option("--game") ? join(resolve(option("--game")), "tools") : fileURLToPath(new URL(".", import.meta.url));
const server = spawn(process.execPath, [join(here, "practice.mjs"), "--port", "0", ...(track ? ["--track", resolve(track)] : [])],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
const url = await new Promise((done, fail) => {
  createInterface({ input: server.stdout }).on("line", line => {
    const m = line.match(/http:\/\/127\.0\.0\.1:\d+\//);
    if (m) done(m[0]);
  });
  server.once("exit", code => fail(Error("Practice server stopped with " + code)));
});
const flags = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
if (process.platform === "win32") flags.push("--use-angle=d3d11");
const browser = await chromium.launch({ channel: "chrome", args: flags });
const issues = [], report = [];

async function open(surface) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: "block" });
  page.on("pageerror", e => issues.push(e.message));
  page.on("console", m => { if (m.type() === "error") issues.push(m.text().slice(0, 300)); });
  await page.route("**/*", route => {
    const req = route.request();
    if (!req.url().startsWith(url) || req.method() !== "GET" || /\/api\/(?:session|submit)/.test(req.url())) return route.abort();
    return route.continue();
  });
  await page.addInitScript(picture => {
    // From `hold` on the game only moves when a picture asks for it, by its own clock: every run then shows the same moment
    const raf = window.requestAnimationFrame.bind(window), now = performance.now.bind(performance);
    let clock = null;
    performance.now = () => clock ?? now();
    window.requestAnimationFrame = f => clock === null ? raf(f) : 0;
    window.realNow = now;
    window.breathe = () => new Promise(raf);
    window.hold = () => { clock ??= 1e6; };
    window.tick = (ms = 33.3) => { clock += ms; __sttr.renderOnce(ms); };
    localStorage.setItem("sttr-picture", picture);
    localStorage.setItem("sttr-resolution", "100");
  }, option("--picture") ?? "high");
  await page.goto(`${url}?surface=${surface}`, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 180000 });
  await page.addStyleTag({ content: "body > *:not(#gl):not(:has(#gl)) { visibility: hidden !important }" });
  return page;
}

const middle = (a, q = .5) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];
/** Draws `count` pictures of 16.7 ms and waits for the graphics card after each. */
const measure = (page, count) => page.evaluate(async count => {
  const gl = __sttr.postFx.renderer.getContext(), pixel = new Uint8Array(4), ms = [];
  for (let k = 0; k < count; k++) {
    const start = realNow();
    tick(16.7);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    if (k > 19) ms.push(realNow() - start);
    if (k % 20 === 19) await breathe();
  }
  return ms;
}, count);
const rows = {};
for (const surface of ["dry", "wet"]) {
  const page = await open(surface);
  await page.evaluate(async grid => {
    if (grid) document.querySelector(`#rcGridSize [data-val="${grid}"]`).click(); // 4, 6 or 8 cars
    const { aiRace } = __sttr, { setupRace } = aiRace;
    aiRace.setupRace = (grid, settings, ...rest) => setupRace.call(aiRace, grid, { ...settings, seed: 7 }, ...rest);
    hold();
    await __sttr.startAIRace();
    __sttr.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 1, source: "keyboard" }));
    __sttr.skipCountdown();
  }, option("--grid"));
  if (surface === "dry") await page.evaluate(() => __sttr.setLighting("midday"));
  for (const camera of ["chase", "cockpit"]) {
    await page.evaluate(mode => __sttr.setCamera(mode), camera);
    const ms = await measure(page, 220);
    // What one whole picture of the grid draws: all its passes together, and the programs compiled so far.
    const drawn = await page.evaluate(() => {
      const gl = __sttr.postFx.renderer;
      gl.info.autoReset = false;
      gl.info.reset();
      tick(16.7);
      gl.info.autoReset = true;
      return { calls: gl.info.render.calls, triangles: gl.info.render.triangles, programs: gl.info.programs.length, cars: __sttr.aiRace?.cars?.length ?? null };
    });
    rows[`${surface} start, ${camera}`] = { middle: +middle(ms).toFixed(2), slow: +middle(ms, .99).toFixed(2), ...drawn };
  }
  await page.close();
}
await browser.close();
server.kill();
await writeFile(join(out, "frame-cost.json"), JSON.stringify(rows, null, 1));
console.log(JSON.stringify(rows));
if (issues.length) console.log("page errors:", issues.slice(0, 3));
process.exit(0);
