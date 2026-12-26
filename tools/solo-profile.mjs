#!/usr/bin/env node
// Queue this GPU measurement alone on a shared PC. One real-time Club lap,
// one fresh Chrome context. No live referee, network opponents or replay UI.
// node tools/solo-profile.mjs --dir dist --out solo.json [--quality low] [--check] [--native]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { club, create, pilot } from "../worker/test/online-club.js";
import { STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { assessDrive } from "./drive-report.mjs";

const { values } = parseArgs({ options: {
  dir: { type: "string", default: "public" }, out: { type: "string" },
  trace: { type: "boolean" }, quality: { type: "string", default: "auto" }, check: { type: "boolean" }, native: { type: "boolean" },
} });
assert.ok(["public", "dist"].includes(values.dir));
assert.ok(["auto", "low", "medium", "high"].includes(values.quality));
assert.ok(values.out, "Choose a report path with --out solo.json");
const GROUP = 10, MIN_SECONDS = 65;

// Prepare a legal, reproducible drive before Chrome starts. The shared Club
// fixture sets up a side-by-side grid. Reset to the solo spawn before driving.
async function reference() {
  const { sims: [sim] } = await create();
  sim.reset();
  sim.setSetup(STOCK);
  const drive = pilot(club, sim, 0), tape = [];
  let state = sim.state(), input;
  for (let i = 0; i < 180 * TICK_RATE; ++i) {
    if (i % GROUP === 0) {
      input = drive(state);
      tape.push(input);
    }
    const status = sim.step(input.steer, input.throttle, input.brake, input.flags);
    state = sim.state();
    assert.equal(status & (STATUS.ERROR | STATUS.LIMITS | STATUS.LAP_INVALID), 0, "invalid reference lap");
    if (status & STATUS.LAP_COMPLETE) {
      assert.equal(sim.lapTimeTicks(), state.tick);
      assert.ok(state.tick > MIN_SECONDS * TICK_RATE, "reference too short for this test");
      return { tape, ticks: state.tick, stamp: sim.stateHash().toString(16) };
    }
  }
  throw Error("Club pilot did not finish");
}

const ref = await reference(), errors = [];
const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--port", "0", "--dir", values.dir], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: practice.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio", "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
    serviceWorkers: "block" });
  // Auto leaves the profile completely fresh. A fixed picture level still
  // uses Apex's normal 60 fps adaptive resolution. Report actual scale.
  if (values.quality !== "auto") await context.addInitScript(level => {
    localStorage.setItem("sttr-picture", level);
  }, values.quality);
  await context.routeWebSocket(/.*/, ws => { errors.push("Unexpected WebSocket"); void ws.close(); });
  await context.route("**/*", route => {
    const req = route.request();
    if (req.method() !== "GET" || !req.url().startsWith(url)) {
      errors.push("Unexpected network request");
      return route.abort();
    }
    if (req.url().startsWith(url + "house/")) return route.fulfill({ json: null });
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  await page.goto(url + "?layout=club", { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 120000 });
  await page.evaluate(({ tape, group, trace }) => {
    const app = window.__sttr;
    if (document.hidden || app.fault) throw Error("Client hidden or graphics failed");
    document.getElementById("trialTab").click();
    const run = window.soloProfile = { peak: 0, progress: 0, moving: 0, hidden: false, restarted: false };
    document.addEventListener("visibilitychange", () => { if (document.hidden) run.hidden = true; });
    const commands = tape.map(q => ({
      steer: q.steer / 32767, throttle: q.throttle / 65535, brake: q.brake / 65535,
      shiftUp: !!(q.flags & 2), shiftDown: !!(q.flags & 4), source: "keyboard",
    }));
    // Only supply controls. The production animation loop decides how many
    // ticks to advance. No manual stepping, synthetic clock or forced renders.
    // Optional diagnosis happens only in this loopback client. Record elapsed
    // times at input and post-processing boundaries without GPU readbacks.
    let last = -1, firstInput = 0;
    if (trace) {
      run.slowSubmissions = [];
      const fx = app.postFx, original = fx.render;
      fx.render = function (...args) {
        const begin = performance.now();
        const result = original.apply(this, args);
        const end = performance.now();
        if (firstInput && end - firstInput > 30 && run.slowSubmissions.length < 48) {
          const { programs, memory } = fx.renderer.info;
          run.slowSubmissions.push({ tick: last, beforeSceneMs: Math.round(begin - firstInput),
            sceneMs: Math.round(end - begin), programs: programs.length,
            geometries: memory.geometries, textures: memory.textures });
        }
        firstInput = 0;
        return result;
      };
    }
    app.setInputOverride(state => {
      if (trace && !firstInput) firstInput = performance.now();
      if (state.tick < last) run.restarted = true;
      if (state.tick > last && state.speed > 5) ++run.moving;
      last = state.tick;
      run.peak = Math.max(run.peak, state.speed);
      run.progress = Math.max(run.progress, state.lapProgress);
      return commands[Math.min(commands.length - 1, Math.floor(state.tick / group))];
    });
  }, { tape: ref.tape, group: GROUP, trace: values.trace });
  await page.locator("#drive").click({ timeout: 60000 });
  await page.waitForFunction(() => {
    const info = window.__sttr.info(), run = window.soloProfile;
    return run.restarted || run.hidden || info.invalid || (info.started && info.frozen);
  }, null, { polling: 150, timeout: 210000 });
  const result = await page.evaluate(() => {
    const app = window.__sttr, info = app.info(), renderer = app.postFx.renderer;
    return { ...window.soloProfile, report: app.drivePerformance(), ticks: info.ticks,
      lapTicks: app.sim.lapTimeTicks(), stamp: app.sim.stateHash().toString(16), camera: info.camera,
      clean: info.frozen && !info.invalid && !info.ranked && !info.wet && !app.online() && !app.replayTape,
      drawn: !app.fault && renderer.info.render.calls > 0 && !renderer.getContext().isContextLost() };
  });
  assert.deepEqual(errors, []);
  assert.ok(result.clean && result.drawn && !result.hidden && !result.restarted, "interrupted or invalid solo run");
  assert.ok(result.progress > .95 && result.peak > 20 && result.moving >= MIN_SECONDS * TICK_RATE, "insufficient driving");
  assert.equal(result.ticks, ref.ticks);
  assert.equal(result.lapTicks, ref.ticks);
  assert.equal(result.stamp, ref.stamp, "browser and reference physics diverged");
  const report = result.report;
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, JSON.stringify(report, null, 2) + "\n");
  if (values.trace) await writeFile(values.out + ".trace.json", JSON.stringify(result.slowSubmissions, null, 2) + "\n");
  const verdict = assessDrive(report, values.native);
  console.log(JSON.stringify({ quality: values.quality, chrome: browser.version(), camera: result.camera,
    lapSeconds: ref.ticks / TICK_RATE, peakKmh: Math.round(result.peak * 3.6), report, verdict }, null, 2));
  assert.deepEqual([report.width, report.height, report.targetFps, report.mode], [1920, 1080, 60, "solo"]);
  assert.ok(report.enoughData && report.seconds >= MIN_SECONDS, "less than 65 active seconds recorded");
  if ((values.check || values.native) && verdict.status !== "pass") process.exitCode = 1;
} finally {
  practice.kill();
  await browser?.close();
}
