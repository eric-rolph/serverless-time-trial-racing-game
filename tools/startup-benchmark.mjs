#!/usr/bin/env node
// Time a fresh browser from navigation to the grid, then immediately press Drive.
// Run on an idle machine: node tools/startup-benchmark.mjs [--dir dist] [--surface wet] [--max-ready-ms N] [--max-task-ms N]
// Use --dir for another worker-relative public folder. All requests stay on loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({ options: {
  dir: { type: "string", default: "public" }, surface: { type: "string", default: "dry" }, sim: { type: "string" },
  "max-ready-ms": { type: "string" }, "max-task-ms": { type: "string" },
} });
assert.ok(["dry", "wet"].includes(values.surface));
const budget = values["max-ready-ms"] === undefined ? Infinity : Number(values["max-ready-ms"]);
assert.ok(budget > 0, "provide the startup budget in milliseconds");
const taskBudget = values["max-task-ms"] === undefined ? Infinity : Number(values["max-task-ms"]);
assert.ok(taskBudget > 0, "provide the long task budget in milliseconds");
const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--port", "0", "--dir", values.dir, "--visitor", ...(values.sim ? ["--sim", values.sim] : [])],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: practice.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--disable-background-timer-throttling"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
  // Never run the separate minute-long local house-lap generator in a loading benchmark.
  await page.route("**/*", (route) => {
    const address = route.request().url();
    if (!address.startsWith(url)) return route.abort();
    if (address.startsWith(url + "house/")) return route.fulfill({ json: null });
    return route.continue();
  });
  // A good total can still hide a frozen progress bar or unresponsive tab.
  await page.addInitScript(() => {
    if (!PerformanceObserver.supportedEntryTypes.includes("longtask")) throw Error("Chrome long-task reporting unavailable");
    window.bootTasks = [];
    window.bootObserver = new PerformanceObserver((list) => window.bootTasks.push(...list.getEntries()));
    window.bootObserver.observe({ type: "longtask" });
  });
  await page.goto(url + "?surface=" + values.surface, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 90000 });
  const grid = await page.evaluate(() => {
    const gridMs = Math.round(performance.now());
    const phases = [["code", 0], ...performance.getEntriesByType("mark").filter((m) => m.name.startsWith("load:"))
      .map((m) => [m.name.slice(5), m.startTime])];
    const stepsMs = Object.fromEntries(phases.slice(0, -1).map(([s, t], i) => [s, Math.round(phases[i + 1][1] - t)]));
    const shaders = window.__sttr.postFx.renderer.info.programs.length;
    document.getElementById("trialTab").click();
    document.getElementById("drive").click();
    return { gridMs, stepsMs, shaders };
  });
  await page.waitForFunction(() => window.__sttr.info().started, null, { timeout: 60000 });
  const drive = await page.evaluate(() => {
    const readyMs = Math.round(performance.now());
    const app = window.__sttr, renderer = app.postFx.renderer, gl = renderer.getContext();
    const tasks = window.bootTasks.concat(window.bootObserver.takeRecords());
    window.bootObserver.disconnect();
    const land = performance.getEntriesByName("load:land")[0], light = performance.getEntriesByName("load:light")[0];
    const longest = (list) => list.reduce((ms, t) => Math.max(ms, t.duration), 0);
    const longestTaskMs = longest(tasks);
    const sceneryTaskMs = longest(tasks.filter((t) => t.startTime < light.startTime && t.startTime + t.duration > land.startTime));
    return { readyMs, longestTaskMs, sceneryTaskMs, width: gl.drawingBufferWidth, height: gl.drawingBufferHeight,
      shaders: renderer.info.programs.length, error: gl.getError(), lost: gl.isContextLost(),
      fault: app.fault && String(app.fault), drawn: renderer.info.render.calls > 0 };
  });
  const { gridMs, shaders: gridPrograms, stepsMs } = grid;
  console.log(JSON.stringify({ ...values, chrome: browser.version(), gridMs, stepsMs, gridPrograms, startMs: drive.readyMs - gridMs, ...drive }));
  assert.deepEqual(errors, []);
  assert.ok(!drive.error && !drive.fault && !drive.lost && drive.drawn);
  assert.ok(drive.longestTaskMs <= taskBudget, `Longest task took ${drive.longestTaskMs} ms, budget ${taskBudget} ms`);
  assert.ok(drive.readyMs <= budget, `Drive took ${drive.readyMs} ms, budget ${budget} ms`);
} finally {
  practice.kill();
  await browser?.close();
}
