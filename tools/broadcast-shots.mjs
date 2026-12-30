#!/usr/bin/env node
// Repeatable pictures of the running game for side-by-side reviews.
// The guide lap is a recording, so every run shows the same car at the same
// moment. The pack shot films a rival race through a long trackside lens.
//   node tools/broadcast-shots.mjs <new folder> [--only dry|wet|pack|drypack] [--track track.bin] [--size 1600x900] [--game other/checkout]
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
const only = option("--only"), track = option("--track");
const [width, height] = (option("--size") ?? "1600x900").split("x").map(Number);
await mkdir(out, { recursive: true });

const here = fileURLToPath(new URL(".", import.meta.url));
const game = option("--game"); // the same pictures of another checkout, for a comparison
const server = spawn(process.execPath, [game ? join(resolve(game), "tools", "practice.mjs") : join(here, "practice.mjs"), "--port", "0", ...(track ? ["--track", resolve(track)] : [])],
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
  await page.addInitScript(() => {
    // From `hold` on the game only moves when a picture asks for it, by its own clock: every run then shows the same moment
    const raf = window.requestAnimationFrame.bind(window), now = performance.now.bind(performance);
    let clock = null;
    performance.now = () => clock ?? now();
    window.requestAnimationFrame = f => clock === null ? raf(f) : 0;
    window.breathe = () => new Promise(raf);
    window.hold = () => { clock ??= 1e6; };
    window.tick = () => { clock += 33.3; __sttr.renderOnce(33.3); };
    localStorage.setItem("sttr-picture", "high");
    localStorage.setItem("sttr-resolution", "100");
  });
  await page.goto(`${url}?surface=${surface}`, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 180000 });
  await page.addStyleTag({ content: "body > *:not(#gl):not(:has(#gl)) { visibility: hidden !important }" });
  return page;
}
async function save(page, name) {
  const data = await page.evaluate(() => {
    // The canvas is cleared after every picture: draw and read in one go
    const gl = __sttr.postFx.renderer;
    gl.info.autoReset = false;
    gl.info.reset();
    __sttr.renderOnce();
    gl.info.autoReset = true;
    return { image: gl.domElement.toDataURL("image/jpeg", .95), calls: gl.info.render.calls, triangles: gl.info.render.triangles, error: gl.getContext().getError() };
  });
  await writeFile(join(out, name + ".jpg"), Buffer.from(data.image.split(",")[1], "base64"));
  const { image, ...rest } = data;
  assert.ok(image.length > 60000, name + " is empty");
  report.push({ name, ...rest });
  console.log(name, JSON.stringify(rest));
}

async function lap(surface) {
  const page = await open(surface);
  await page.evaluate(() => document.getElementById("watchGuide").click());
  await page.waitForFunction(() => __sttr.replayTape, null, { timeout: 60000 });
  await page.evaluate(() => { __sttr.replayTape.playing && document.getElementById("playRecording").click(); hold(); });
  for (const light of surface === "wet" ? [null] : ["midday", "overcast"]) {
    if (light) await page.evaluate(mode => __sttr.setLighting(mode), light);
    for (const camera of ["tv", "chase", "cockpit"]) {
      await page.evaluate(mode => __sttr.setCamera(mode), camera);
      for (const at of camera === "tv" ? [.12, .33, .56, .8] : [.33, .7]) {
        // Run into the moment, so that spray, smoke, marks and the lens are as in play
        await page.evaluate(async at => {
          const game = __sttr, seek = document.getElementById("replaySeek"), tape = game.replayTape;
          seek.value = Math.max(0, at - .03) * Number(seek.max);
          seek.dispatchEvent(new Event("input"));
          tape.playing = true;
          for (let k = 0; k < 90 && Number(seek.value) / Number(seek.max) < at; k++) {
            tick();
            if (k % 15 === 0) await breathe();
          }
          tape.playing = false;
        }, at);
        await save(page, `${surface}-${light ?? "rain"}-${camera}-${Math.round(at * 100)}`);
      }
    }
  }
  await page.close();
}

// Rivals pass a camera that stands outside the road, as at a race. The player's car waits on the grid.
async function pack(surface) {
  const page = await open(surface);
  await page.evaluate(async () => {
    const game = __sttr;
    // The field draws its luck from one number and starts at the same time: the same race in every run
    const { aiRace } = game, { setupRace } = aiRace;
    aiRace.setupRace = (grid, settings, ...rest) => setupRace.call(aiRace, grid, { ...settings, seed: 7 }, ...rest);
    hold();
    await game.startAIRace();
    game.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 1, source: "keyboard" }));
    game.setCamera("chase");
    game.skipCountdown();
  });
  if (surface === "dry") await page.evaluate(() => __sttr.setLighting("overcast"));
  // The game has already drawn what the wet road shows, for its own camera: once more for ours
  await page.evaluate(() => {
    window.mirror = ({ renderer, scene, camera }, { wetness, timeSec }) => {
      for (const o of scene.children) o.userData.reflectSurface?.(renderer, scene, camera, 0, wetness ?? 0, timeSec ?? 0, true);
    };
  });
  for (const [far, lens] of [[70, 14], [130, 8], [45, 22]]) {
    const state = await page.evaluate(async ([far, lens]) => {
      const game = __sttr, { postFx, effects } = game, { camera } = postFx, { center, tangent } = game.track, n = center.length;
      delete postFx.render; delete effects.updateRivals;
      // The first of the field on its first lap: the fastest one changes from picture to picture
      const lead = () => { const way = c => (near(c.pos) + n / 10) % n; return game.aiRace.cars.reduce((a, b) => way(b) > way(a) ? b : a); };
      const near = pos => { let best = 0, d = Infinity; center.forEach((c, i) => { const e = Math.hypot(c[0] - pos[0], c[2] - pos[2]); if (e < d) { d = e; best = i; } }); return best; };
      for (let k = 0; k < 90; k++) { tick(); if (k % 15 === 0) await breathe(); }
      const step = Math.hypot(center[1][0] - center[0][0], center[1][2] - center[0][2]), car = lead();
      // Not where the road itself hides the car behind a crest
      const start = near(car.pos), away0 = Math.round(far / step);
      const open = place => { const a = center[place][1] + 2.4, b = center[(place - away0 + n) % n][1] + .6; for (let k = 2; k < away0 - 1; k++) if (center[(place - k + n) % n][1] > a + (b - a) * k / away0 - .2) return false; return true; };
      let place = (start + Math.round((far + 260) / step)) % n;
      for (let k = 0; k < 120 && !open(place); k++) place = (place + Math.round(5 / step)) % n;
      const p = center[place], t = tangent[place];
      const eye = camera.position.clone().set(p[0] - t[2] * 8.5, p[1] + 2.4, p[2] + t[0] * 8.5);
      const rivals = effects.updateRivals.bind(effects), draw = postFx.render.bind(postFx);
      effects.updateRivals = (dt, list, wet, time) => rivals(dt, list, wet, time, eye);
      postFx.render = options => {
        camera.position.copy(eye); camera.up.set(0, 1, 0);
        camera.lookAt(car.pos[0], car.pos[1] + .5, car.pos[2]);
        camera.fov = lens; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
        mirror(postFx, options);
        draw({ ...options, speed: 0 });
      };
      let away = Infinity, k = 0;
      for (; k < 700 && away > far; k++) {
        tick();
        away = Math.hypot(car.pos[0] - eye.x, car.pos[2] - eye.z);
        if (k % 15 === 0) await breathe();
      }
      return { away, frames: k, speed: car.v, puffs: effects._smokeMesh?.count };
    }, [far, lens]);
    console.log(surface, JSON.stringify(state));
    await save(page, `${surface}-pack-${far}m`);
  }
  // On board a rival that follows another one closely, then the lens beside the road as they go by
  for (const view of ["onboard", "side"]) {
    const state = await page.evaluate(async view => {
      const game = __sttr, { postFx, effects } = game, { camera } = postFx, { center, tangent } = game.track, n = center.length;
      delete postFx.render; delete effects.updateRivals;
      const ahead = (a, b) => { const x = b.pos[0] - a.pos[0], z = b.pos[2] - a.pos[2]; return x * Math.sin(a.yaw) + z * Math.cos(a.yaw) > 0.97 * Math.hypot(x, z) ? Math.hypot(x, z) : Infinity; };
      let car = null, gap = Infinity, k = 0;
      for (; k < 900 && !car; k++) {
        tick();
        if (k % 15 === 0) await breathe();
        if (k > 60 && k % 5 === 0) for (const a of game.aiRace.cars) for (const b of game.aiRace.cars) {
          const d = a === b || Math.min(a.v, b.v) < 40 - k / 45 ? Infinity : ahead(a, b);
          if (d > 12 && d < Math.min(gap, 30 + k / 15)) { car = a; gap = d; }
        }
      }
      if (!car) return { car: "none" };
      const eye = camera.position.clone(), aim = eye.clone(), rivals = effects.updateRivals.bind(effects), draw = postFx.render.bind(postFx);
      let side = null;
      if (view === "side") {
        let best = 0, d = Infinity;
        center.forEach((c, i) => { const e = Math.hypot(c[0] - car.pos[0], c[2] - car.pos[2]); if (e < d) { d = e; best = i; } });
        const step = Math.hypot(center[1][0] - center[0][0], center[1][2] - center[0][2]);
        side = (best + Math.round(120 / step)) % n;
        eye.set(center[side][0] - tangent[side][2] * 13, center[side][1] + 3.2, center[side][2] + tangent[side][0] * 13);
      }
      effects.updateRivals = (dt, list, wet, time) => rivals(dt, list, wet, time, eye);
      postFx.render = options => {
        const s = Math.sin(car.yaw), c = Math.cos(car.yaw), at = car.shown;
        if (view === "onboard") { eye.set(at[0] - s * 0.9, at[1] + 1.45, at[2] - c * 0.9); aim.set(at[0] + s * 40, at[1] + 0.4, at[2] + c * 40); }
        else aim.set(at[0], at[1] + 0.6, at[2]);
        camera.position.copy(eye); camera.up.set(0, 1, 0); camera.lookAt(aim);
        camera.fov = view === "onboard" ? 52 : 30; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
        mirror(postFx, options);
        draw({ ...options, speed: 0 });
      };
      for (k = 0; k < 300; k++) {
        tick();
        if (k % 15 === 0) await breathe();
        if (view === "onboard" ? k >= 20 : (car.pos[0] - center[side][0]) * tangent[side][0] + (car.pos[2] - center[side][2]) * tangent[side][2] > 4) break;
      }
      return { gap, frames: k, speed: car.v };
    }, view);
    console.log(surface, JSON.stringify(state));
    await save(page, `${surface}-pack-${view}`);
  }
  await page.close();
}

try {
  if (!only || only === "dry") await lap("dry");
  if (!only || only === "wet") await lap("wet");
  if (!only || only === "drypack") await pack("dry");
  if (!only || only === "pack") await pack("wet");
  await writeFile(join(out, "report.json"), JSON.stringify({ width, height, issues, report }, null, 2));
  if (issues.length) console.log("Page problems", [...new Set(issues)]);
} finally {
  await browser.close();
  server.kill();
}
