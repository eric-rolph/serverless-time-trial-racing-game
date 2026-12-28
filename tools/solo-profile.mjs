#!/usr/bin/env node
// Queue this GPU measurement alone on a shared PC. One real-time Club lap,
// one fresh Chrome context. No live referee, network opponents or replay UI.
// node tools/solo-profile.mjs --dir dist --out solo.json [--environment development] [--quality low] [--check] [--native] [--trace] [--draws] [--budgets] [--no-shader-cache] [--late-textures]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, release, totalmem } from "node:os";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { club, create, pilot } from "../worker/test/online-club.js";
import { STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { assessDrive, testEnvironment } from "./drive-report.mjs";
import { installDriveBudgets, readClientEvidence, summarizeBudgets, summarizeLoading, viewportSteps } from "./drive-evidence.mjs";

const { values } = parseArgs({ options: {
  dir: { type: "string", default: "public" }, out: { type: "string" },
  environment: { type: "string" },
  budgets: { type: "boolean" },
  trace: { type: "boolean" }, draws: { type: "boolean" }, "no-shader-cache": { type: "boolean" }, "late-textures": { type: "boolean" },
  quality: { type: "string", default: "auto" }, check: { type: "boolean" }, native: { type: "boolean" },
} });
assert.ok(["public", "dist"].includes(values.dir));
assert.ok(["auto", "low", "medium", "high"].includes(values.quality));
assert.ok(values.out, "Choose a report path with --out solo.json");
const environment = testEnvironment(values.environment);
if (values.draws) values.trace = true;
const GROUP = 10, MIN_SECONDS = 65;

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: fileURLToPath(new URL("../", import.meta.url)),
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  } catch { return null; }
}
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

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
const identity = {
  revision: git("rev-parse", "HEAD"), cleanTrackedFiles: git("status", "--porcelain", "--untracked-files=no") === "",
  cpu: cpus()[0]?.model?.trim() ?? null, os: process.platform, release: release(), logicalCpus: cpus().length,
  installedBytes: totalmem(), node: process.version, tickHz: TICK_RATE, inputGroupTicks: GROUP,
  inputSha256: sha(JSON.stringify(ref.tape)), setupSha256: sha(JSON.stringify(STOCK)),
  trackSha256: sha(await readFile(new URL("../assets/tracks/club/track.bin", import.meta.url))),
  kernelSha256: sha(await readFile(new URL("../assets/practice/ar01.wasm", import.meta.url))),
};
const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--port", "0", "--dir", values.dir], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser, allow;
try {
  const lines = createInterface({ input: practice.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio", "--disable-background-networking", "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  if (values["no-shader-cache"]) args.push("--disable-gpu-shader-disk-cache");
  browser = await chromium.launch({ channel: "chrome", headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
    serviceWorkers: "block" });
  await context.addInitScript(() => {
    performance.setResourceTimingBufferSize(4096);
    performance.addEventListener("resourcetimingbufferfull", () => { window.apexResourceOverflow = true; });
  });
  // Auto leaves the profile completely fresh. A fixed picture level still
  // uses Apex's normal 60 fps adaptive resolution. Report actual scale.
  if (values.quality !== "auto") await context.addInitScript(level => {
    localStorage.setItem("sttr-picture", level);
  }, values.quality);
  await context.routeWebSocket(/.*/, ws => { errors.push("Unexpected WebSocket"); void ws.close(); });
  const held = new Set(), requested = [];
  let released = false;
  const extras = new Promise(resolve => { allow = resolve; });
  await context.route("**/*", async route => {
    const req = route.request();
    if (req.method() !== "GET" || !req.url().startsWith(url)) {
      errors.push("Unexpected network request");
      return route.abort();
    }
    requested.push(new URL(req.url()).pathname);
    if (req.url().startsWith(url + "house/")) return route.fulfill({ json: null });
    if (values["late-textures"] && !released && /\/textures\/(?:camps(?:_n)?|fleet_d|people_\w+)\.webp$/.test(req.url())) {
      held.add(req.url());
      await extras;
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.bringToFront();
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  await page.goto(url + "?layout=club", { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 120000 });
  await page.evaluate(({ tape, group, trace, draws }) => {
    const app = window.__sttr;
    if (document.hidden || !document.hasFocus() || app.fault) throw Error("Client outside foreground or graphics failed");
    document.getElementById("trialTab").click();
    const run = window.soloProfile = { readyMs: performance.now(), peak: 0, progress: 0, moving: 0, hidden: false, restarted: false };
    document.getElementById("drive").addEventListener("click", () => { run.driveClickMs = performance.now(); },
      { once: true, capture: true });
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
      // Optional diagnosis only. Per-draw timers add CPU work. Never
      // compare these runs directly with uninstrumented frame rates.
      const r = fx.renderer;
      let active = false, events = [], first = [], prior = 0;
      if (draws) {
        const init = r.initTexture;
        run.uploads = []; run.long = [];
        if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
          new PerformanceObserver(list => {
            for (const frame of list.getEntries()) run.long.push([Math.round(frame.startTime), Math.round(frame.duration),
              frame.scripts.map(s => [s.invoker, s.sourceFunctionName, s.sourceCharPosition, Math.round(s.duration)])]);
          }).observe({ type: "long-animation-frame" });
        }
        r.initTexture = function(texture) {
          const packed = app.packedPictures?.ms ?? 0;
          const t = performance.now(), value = init.apply(this, arguments), ms = performance.now() - t;
          const extra = (app.packedPictures?.ms ?? 0) - packed;
          if (ms >= 1) run.uploads.push([last, texture.name || texture.id, texture.image?.width, +ms.toFixed(1), +extra.toFixed(1)]);
          return value;
        };
        for (const [target, key] of [[app.car.userData, "renderMirrors"],[app.lighting, "update"],[app.ambience.userData,"updateAmbience"],[app.crowdLife,"update"],[app.campLife,"update"]]) {
          const method = target?.[key]; if (typeof method !== "function" || Object.isFrozen(target)) continue;
          target[key] = function() {
            const t = performance.now(), value = method.apply(this, arguments), ms = performance.now() - t;
            if (ms >= 9 && firstInput) events.push({ ms: +ms.toFixed(2), name: target === app.lighting ? "lighting" : target === app.crowdLife ? "crowd" : target === app.campLife ? "camp" : key });
            return value;
          };
        }
        const draw = r.renderBufferDirect, render = r.render, seen = new Set();
        const name = o => o?.name || (o?.type || "?") + "#" + o?.id;
        r.renderBufferDirect = function(camera, scene, g, m, obj) {
          if (!active) return draw.apply(this, arguments);
          const t = performance.now(), result = draw.apply(this, arguments), ms = performance.now() - t;
          const fresh = !seen.has(g.id);
          if (fresh) seen.add(g.id);
          if ((ms >= 3 || (fresh && last > 100)) && events.length + first.length < 40) {
            const detail = { ms: +ms.toFixed(2), name: name(obj), group: name(obj.parent), material: name(m),
              geometry: g.id, fresh, vertices: g.attributes?.position?.count, count: obj.count, target: r.getRenderTarget()?.texture?.name };
            (ms >= 3 ? events : first).push(detail);
          }
          return result;
        };
        r.render = function(scene, camera) {
          if (!active) return render.apply(this, arguments);
          const t = performance.now(), result = render.apply(this, arguments), ms = performance.now() - t;
          if (ms >= 9 && events.length < 40) events.push({ ms: +ms.toFixed(2), scene: name(scene), camera: name(camera) });
          return result;
        };
      }
      fx.render = function (...args) {
        const begin = performance.now();
        active = draws && !!firstInput;
        const result = original.apply(this, args);
        const end = performance.now(), gap = prior ? end - prior : 0;
        active = false;
        if (firstInput && (end - firstInput > 30 || (draws && (gap > 30 || events.length || first.length))) &&
            run.slowSubmissions.length < (draws ? 400 : 48)) {
          const { programs, memory } = fx.renderer.info;
          run.slowSubmissions.push({ tick: last, beforeSceneMs: Math.round(begin - firstInput),
            sceneMs: Math.round(end - begin), programs: programs.length,
            geometries: memory.geometries, textures: memory.textures,
            ...(draws ? { gap: Math.round(gap), events, first } : {}) });
          events = []; first = [];
        }
        if (firstInput) prior = end;
        firstInput = 0;
        return result;
      };
    }
    app.setInputOverride(state => {
      if (!run.firstTickMs && state.tick > 0) run.firstTickMs = performance.now();
      window.apexDriveBudgets?.input(state.tick);
      if (trace && !firstInput) firstInput = performance.now();
      if (state.tick < last) run.restarted = true;
      if (state.tick > last && state.speed > 5) ++run.moving;
      last = state.tick;
      run.peak = Math.max(run.peak, state.speed);
      run.progress = Math.max(run.progress, state.lapProgress);
      return commands[Math.min(commands.length - 1, Math.floor(state.tick / group))];
    });
  }, { tape: ref.tape, group: GROUP, trace: values.trace, draws: values.draws });
  if (values.budgets) await page.evaluate(installDriveBudgets, { ticks: ref.ticks });
  await page.locator("#drive").click({ timeout: 60000 });
  if (values["late-textures"]) {
    await page.waitForFunction(() => window.__sttr.info().ticks > 1800, null, { timeout: 60000 });
    released = true;
    allow();
    assert.ok([...held].some(path => path.endsWith("/people_faces.webp")), "the close-up people were never delayed");
  }
  await page.waitForFunction(() => {
    const info = window.__sttr.info(), run = window.soloProfile;
    return run.restarted || run.hidden || info.invalid || (info.started && info.frozen);
  }, null, { polling: 150, timeout: 210000 });
  const result = await page.evaluate(() => {
    const app = window.__sttr, info = app.info(), renderer = app.postFx.renderer;
    let personVertices = 0;
    app.scene.traverse(o => {
      if (o.name === "People close by" && o.isBatchedMesh) personVertices = o.geometry.attributes.position.count;
    });
    return { ...window.soloProfile, personVertices, report: app.drivePerformance(), ticks: info.ticks,
      lapTicks: app.sim.lapTimeTicks(), stamp: app.sim.stateHash().toString(16), camera: info.camera,
      clean: info.frozen && !info.invalid && !info.ranked && !info.wet && !app.online() && !app.replayTape,
      drawn: !app.fault && renderer.info.render.calls > 0 && !renderer.getContext().isContextLost() };
  });
  const costs = values.budgets ? await page.evaluate(() => window.apexDriveBudgets.finish()) : null;
  const client = await page.evaluate(readClientEvidence);
  const loading = summarizeLoading(client.loading, requested, result);
  const budgets = costs ? summarizeBudgets(costs) : null;
  const report = result.report;
  const checks = {
    client: !errors.length, textures: !values["late-textures"] || result.personVertices > 3,
    race: result.clean && result.drawn && !result.hidden && !result.restarted,
    driving: result.progress > .95 && result.peak > 20 && result.moving >= MIN_SECONDS * TICK_RATE,
    ticks: result.ticks === ref.ticks && result.lapTicks === ref.ticks, physics: result.stamp === ref.stamp,
  };
  const viewport = viewportSteps(report);
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out + ".evidence.json", JSON.stringify({ identity, environment, ...client, viewport, checks,
    expected: { ticks: ref.ticks, state: ref.stamp }, actual: { ticks: result.ticks, lapTicks: result.lapTicks, state: result.stamp },
    cache: "fresh loopback context, no-store, service workers blocked", requested, loadingSummary: loading,
    timings: { readyMs: result.readyMs, driveClickMs: result.driveClickMs, firstTickMs: result.firstTickMs },
    budgets, costs }, null, 2) + "\n");
  // The profile harness records its own context. Manual exports stay anonymous.
  report.profile = { environment, diagnostic: !!(values.trace || values.budgets || values["late-textures"]), quality: values.quality,
    camera: result.camera, chrome: browser.version(), platform: process.platform, source: values.dir,
    layout: "club", setup: "stock", ticks: result.ticks, finalHash: result.stamp, valid: Object.values(checks).every(Boolean),
    readyMs: result.readyMs, firstTickMs: result.firstTickMs, shaderDiskCacheDisabled: !!values["no-shader-cache"] };
  await writeFile(values.out, JSON.stringify(report, null, 2) + "\n");
  if (values.trace) await writeFile(values.out + ".trace.json", JSON.stringify(result.slowSubmissions, null, 2) + "\n");
  assert.deepEqual(errors, []);
  for (const [name, passed] of Object.entries(checks)) assert.ok(passed, "Invalid solo profile: " + name);
  const verdict = assessDrive(report, values.native);
  console.log(JSON.stringify({ quality: values.quality, chrome: browser.version(), camera: result.camera, readyMs: result.readyMs, firstTickMs: result.firstTickMs, draws: !!values.draws,
    shaderDiskCacheDisabled: !!values["no-shader-cache"],
    long: result.long, delayedTextures: held.size, personVertices: result.personVertices, uploads: result.uploads, lapSeconds: ref.ticks / TICK_RATE, peakKmh: Math.round(result.peak * 3.6),
    loading, budgets, viewport, report: { ...report, series: undefined }, verdict }, null, 2));
  assert.deepEqual([report.width, report.height, report.targetFps, report.mode], [1920, 1080, 60, "solo"]);
  assert.ok(report.enoughData && report.seconds >= MIN_SECONDS, "less than 65 active seconds recorded");
  if ((values.check || values.native) && verdict.status !== "pass") process.exitCode = 1;
} finally {
  allow?.();
  practice.kill();
  await browser?.close();
}
