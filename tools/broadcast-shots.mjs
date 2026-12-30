#!/usr/bin/env node
// Repeatable pictures of the running game for side-by-side reviews.
// The guide lap is a recording, so every run shows the same car at the same
// moment. The pack shot films a rival race through a long trackside lens.
//   node tools/broadcast-shots.mjs <new folder> [--only dry|wet|pack|drypack|side] [--track track.bin] [--size 1600x900] [--picture low|medium|high]
// --lights overcast,midday --cameras tv,chase,cockpit --moments .12,.33 take a part of the lap or other lights; --moving draws
// with the shutter of a running picture (60 a second), so that a panning lens leaves its streaks.
// --game <checkout> photographs another checkout with this tool, for matched before and after pictures.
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
    localStorage.setItem("sttr-picture", picture);
    localStorage.setItem("sttr-resolution", "100");
  }, option("--picture") ?? "high");
  await page.goto(`${url}?surface=${surface}`, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 180000 });
  await page.addStyleTag({ content: "body > *:not(#gl):not(:has(#gl)) { visibility: hidden !important }" });
  return page;
}
async function save(page, name) {
  const data = await page.evaluate(step => {
    // The canvas is cleared after every picture: draw and read in one go
    const gl = __sttr.postFx.renderer;
    gl.info.autoReset = false;
    gl.info.reset();
    __sttr.renderOnce(step);
    gl.info.autoReset = true;
    return { image: gl.domElement.toDataURL("image/jpeg", .95), calls: gl.info.render.calls, triangles: gl.info.render.triangles, error: gl.getContext().getError() };
  }, moving ? 16.7 : 0);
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
  await page.evaluate(() => { __sttr.replayTape.playing && document.getElementById("playRecording").click(); });
  for (const light of list("--lights", surface === "wet" ? [null] : ["midday", "overcast"])) {
    if (light) await page.evaluate(mode => __sttr.setLighting(mode), light);
    for (const camera of list("--cameras", ["tv", "chase", "cockpit"])) {
      await page.evaluate(mode => __sttr.setCamera(mode), camera);
      for (const at of list("--moments", camera === "tv" ? [.12, .33, .56, .8] : [.33, .7]).map(Number)) {
        // Run into the moment, so that spray, smoke, marks and the lens are as in play
        await page.evaluate(async ([at, moving]) => {
          const game = __sttr, seek = document.getElementById("replaySeek"), tape = game.replayTape;
          seek.value = Math.max(0, at - .03) * Number(seek.max);
          seek.dispatchEvent(new Event("input"));
          tape.playing = true;
          for (let k = 0; k < 90 && Number(seek.value) / Number(seek.max) < at; k++) {
            game.renderOnce(33.3);
            if (k % 15 === 0) await new Promise(requestAnimationFrame);
          }
          tape.playing = moving;
          for (let k = 0; moving && k < 6; k++) game.renderOnce(16.7);
        }, [at, moving]);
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
    await game.startAIRace();
    game.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 1, source: "keyboard" }));
    game.setCamera("chase");
    game.skipCountdown();
  });
  if (surface === "dry") await page.evaluate(mode => __sttr.setLighting(mode), option("--lights") ?? "overcast");
  for (const [far, lens] of [[70, 14], [130, 8], [45, 22]]) {
    const state = await page.evaluate(async ([far, lens, moving]) => {
      const game = __sttr, { postFx, effects } = game, { camera } = postFx, { center, tangent } = game.track, n = center.length;
      delete postFx.render; delete effects.updateRivals;
      const lead = () => game.aiRace.cars.reduce((a, b) => b.v > a.v ? b : a);
      const near = pos => { let best = 0, d = Infinity; center.forEach((c, i) => { const e = Math.hypot(c[0] - pos[0], c[2] - pos[2]); if (e < d) { d = e; best = i; } }); return best; };
      for (let k = 0; k < 90; k++) { game.renderOnce(33.3); if (k % 15 === 0) await new Promise(requestAnimationFrame); }
      const step = Math.hypot(center[1][0] - center[0][0], center[1][2] - center[0][2]), car = lead();
      const place = (near(car.pos) + Math.round((far + 260) / step)) % n, p = center[place], t = tangent[place];
      const eye = camera.position.clone().set(p[0] - t[2] * 8.5, p[1] + 2.4, p[2] + t[0] * 8.5);
      const rivals = effects.updateRivals.bind(effects), draw = postFx.render.bind(postFx);
      effects.updateRivals = (dt, list, wet, time) => rivals(dt, list, wet, time, eye);
      // Trees, tyre walls and stands pick their detail for the camera that draws, as in play: the game has only
      // told them where its own camera is
      let world = null;
      postFx.scene.traverse(o => { if (o.userData.focusVerge) world = o; });
      postFx.render = options => {
        camera.position.copy(eye); camera.up.set(0, 1, 0);
        camera.lookAt(car.pos[0], car.pos[1] + .5, car.pos[2]);
        camera.fov = lens; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
        world?.userData.focusVerge(camera);
        draw({ ...options, speed: 0, ...(moving && { speedNorm: 1 }) });
      };
      let away = Infinity, k = 0;
      for (; k < 420 && away > far; k++) {
        game.renderOnce(33.3);
        away = Math.hypot(car.pos[0] - eye.x, car.pos[2] - eye.z);
        if (k % 15 === 0) await new Promise(requestAnimationFrame);
      }
      return { away, frames: k, speed: car.v, puffs: effects._smokeMesh?.count };
    }, [far, lens, moving]);
    console.log(surface, JSON.stringify(state));
    await save(page, `${surface}-pack-${far}m`);
  }
  await page.close();
}

// The edge of the circuit from a standing car: what a driver reads, a long lens along the fence, and close looks
// at fence, tyre wall and the back of a board. Not part of a full run: the other shots keep their numbers.
async function side() {
  const page = await open("dry");
  await page.evaluate(mode => __sttr.setLighting(mode), option("--light") ?? "overcast");
  const views = await page.evaluate(() => {
    const game = __sttr, { center, tangent } = game.track, n = center.length, views = [];
    const at = (f, across, up) => { const i = Math.floor(f * n) % n, p = center[i], t = tangent[i]; return [p[0] - t[2] * across, p[1] + up, p[2] + t[0] * across]; };
    const near = (x, z) => { let best = 0, d = Infinity; center.forEach((c, i) => { const e = Math.hypot(c[0] - x, c[2] - z); if (e < d) { d = e; best = i; } }); return best / n; };
    for (const f of [.04, .14, .24, .34, .46, .58, .68, .78, .9]) views.push([`side-drive-${Math.round(f * 100)}`, at(f, 0, 1.0), at(f + 55 / (n * 2), 0, 1.0), 55]);
    for (const f of [.1, .4, .62, .86]) views.push([`side-lens-${Math.round(f * 100)}`, at(f, 8.5, 2.4), at(f + 130 / (n * 2), 0, .5), 10]);
    for (const [f, s] of [[.2, 1], [.5, -1], [.74, 1]]) views.push([`side-fence-${Math.round(f * 100)}`, at(f, 0, 1.5), at(f + 9 / (n * 2), s * 14, 1.8), 42]);
    const scene = game.postFx.scene, named = name => { const list = []; scene.traverse(o => { if (o.name === name) list.push(o); }); return list; };
    named("Tire wall far").slice(0, 3).forEach((m, k) => {
      const c = m.boundingSphere?.center ?? m.geometry.boundingSphere.center, f = near(c.x, c.z), eye = at(f - 12 / (n * 2), 0, 1.3);
      views.push([`side-tyres-${k + 1}`, eye, [c.x, eye[1] - .4, c.z], 40]);
    });
    // The first free-standing board and one from the middle of all corners; the edges of the countdown trays do not count
    const signMesh = named("Circuit signs")[0], signs = signMesh?.geometry.attributes.position, signUp = signMesh?.geometry.attributes.normal;
    const trays = signs && Math.abs(signUp.getY(signs.count - 6)) > .5 ? 24 * signMesh.userData.countdowns.length : 0;
    if (signs) for (const b of [0, Math.floor((signs.count - trays) / 36) * 18]) {
      const c = [0, 1, 2].map(k => (signs.array[b * 3 + k] + signs.array[(b + 4) * 3 + k]) / 2), f = near(c[0], c[2]), road = at(f, 0, 0);
      const out = [c[0] - road[0], 0, c[2] - road[2]], l = Math.hypot(out[0], out[2]) || 1;
      // from between the board and the fence behind it
      views.push([`side-board-back-${b ? 2 : 1}`, [c[0] + out[0] / l * 2.8, c[1] + .3, c[2] + out[2] / l * 2.8 + 1.4], [c[0], c[1] - .5, c[2]], 62]);
    }
    // The back of a countdown board that stands on the fence: its last six corners, or the six before the edges of all the trays
    const fenceSigns = named("Circuit signs")[0];
    if (fenceSigns?.userData.countdowns.length) {
      const p = fenceSigns.geometry.attributes.position, q = fenceSigns.geometry.attributes.normal, b = p.count - 6 - trays;
      const c = [0, 1, 2].map(k => (p.array[b * 3 + k] + p.array[(b + 4) * 3 + k]) / 2);
      views.push(["side-count-back", [c[0] + q.getX(b) * 9 + q.getZ(b) * 3, c[1] - .6, c[2] + q.getZ(b) * 9 - q.getX(b) * 3], c, 40]);
    }
    // A row of advertising boards from behind, where the spectators stand
    const boards = named("Fence cloth")[0]?.geometry.attributes.position;
    if (boards) {
      const b = Math.floor(boards.count / 4) * 2, c = [0, 1, 2].map(k => boards.array[b * 3 + k]), f = near(c[0], c[2]), road = at(f, 0, 0);
      const out = [c[0] - road[0], 0, c[2] - road[2]], l = Math.hypot(out[0], out[2]) || 1, t = tangent[Math.floor(f * n) % n];
      views.push(["side-run-back", [c[0] + out[0] / l * 5 + t[0] * 5, c[1] + 1.3, c[2] + out[2] / l * 5 + t[2] * 5], [c[0], c[1] + .3, c[2]], 45]);
    }
    return views;
  });
  const wanted = option("--shots"); // part of a name, to repeat a few of them
  for (const [name, eye, look, lens] of views) {
    if (wanted && !name.includes(wanted)) continue;
    eye[0] += Number(option("--nudge") ?? 0); // metres: a second picture from a step aside shows what crawls
    await page.evaluate(async ([eye, look, lens]) => {
      const game = __sttr, { postFx } = game, { camera } = postFx;
      delete postFx.render;
      const draw = postFx.render.bind(postFx);
      let world = null; // see pack(): the scenery is told which camera draws
      postFx.scene.traverse(o => { if (o.userData.focusVerge) world = o; });
      postFx.render = options => {
        camera.position.set(...eye); camera.up.set(0, 1, 0); camera.lookAt(...look);
        camera.fov = lens; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
        world?.userData.focusVerge(camera);
        draw({ ...options, speed: 0, aperture: 0 }); // before the start the game blurs the picture
      };
      for (let k = 0; k < 24; k++) { game.renderOnce(33.3); if (k % 8 === 0) await new Promise(requestAnimationFrame); }
    }, [eye, look, lens]);
    await save(page, name);
  }
  await page.close();
}

try {
  if (only === "side") await side();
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
