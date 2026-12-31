#!/usr/bin/env node
// Repeatable pictures of the running game for side-by-side reviews.
// The guide lap is a recording, so every run shows the same car at the same
// moment. The pack shot films a rival race through a long trackside lens.
//   node tools/broadcast-shots.mjs <new folder> [--only dry|wet|pack|drypack|side|road|wetroad|weather] [--track track.bin] [--size 1600x900] [--picture low|medium|high]
// --lights overcast,midday --cameras tv,chase,cockpit --moments .12,.33 take a part of the lap or other lights; --moving draws
// with the shutter of a running picture (60 a second), so that a panning lens leaves its streaks.
// --only weather photographs named situations of light and weather (weather-state.js): --weather all, or names such as
// high-noon,cloudburst; --surface dry|wet takes only those of one road. Pictures are named landscape-situation-camera-moment.
// --only series takes weather that runs as single pictures from one place: --series shower|night|clearing, --from and --to
// seconds of the session, --frames how many. --fine draws the game's own running path instead, one picture every --every
// thirtieths of a second from --from on, to look for flicker between neighbours.
// --only pace measures the time a picture takes with a full field at the start of a race: --surface dry|wet, --weather a
// situation (or --lights a plain light), --frames how many. The weather runs from --from seconds on; --still holds it there.
// --only run saves a piece of the running lap as single pictures; --only nightpack films the field in a --weather situation
// (--surface dry|wet); --only road --weather <situation> shows the ground under it.
// --shots high,kerb takes a part of the road pictures. --game <checkout> photographs another checkout with this tool, for matched before and after pictures.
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
    window.breathe = () => new Promise(raf);
    window.realNow = now;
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
async function save(page, name, step = moving ? 16.7 : 0) {
  const data = await page.evaluate(step => {
    // The canvas is cleared after every picture: draw and read in one go
    const gl = __sttr.postFx.renderer;
    gl.info.autoReset = false;
    gl.info.reset();
    __sttr.renderOnce(step);
    gl.info.autoReset = true;
    return { image: gl.domElement.toDataURL("image/jpeg", .95), calls: gl.info.render.calls, triangles: gl.info.render.triangles, error: gl.getContext().getError() };
  }, step);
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
            tick();
            if (k % 15 === 0) await breathe();
          }
          tape.playing = moving;
          for (let k = 0; moving && k < 6; k++) tick(16.7);
        }, [at, moving]);
        await save(page, `${surface}-${light ?? "rain"}-${camera}-${Math.round(at * 100)}`);
      }
    }
  }
  await page.close();
}

// One situation after the other on the same lap, from the same places: only light and weather differ between the pictures.
// A situation belongs to a dry or to a wet road, and not every landscape knows every one: the game says which.
async function weather(surface) {
  const page = await open(surface);
  await page.evaluate(() => document.getElementById("watchGuide").click());
  await page.waitForFunction(() => __sttr.replayTape, null, { timeout: 60000 });
  await page.evaluate(() => { __sttr.replayTape.playing && document.getElementById("playRecording").click(); hold(); });
  const { place, keys } = await page.evaluate(() => __sttr.weather()), asked = option("--weather") ?? "all";
  for (const key of asked === "all" ? keys : asked.split(",").filter(k => keys.includes(k))) {
    assert.ok(await page.evaluate(key => __sttr.setWeather(key), key), key + " cannot be shown");
    const storm = await page.evaluate(() => __sttr.weatherTime?.(0)?.lightning.rate ?? 0); // the situation as it is named, before its weather moves on
    for (const camera of list("--cameras", ["tv", "cockpit"])) {
      await page.evaluate(mode => __sttr.setCamera(mode), camera);
      const live = camera === "cockpit";
      for (const at of list("--moments", [.33]).map(Number)) {
        await page.evaluate(async ([at, live]) => {
          const seek = document.getElementById("replaySeek"), tape = __sttr.replayTape;
          seek.value = Math.max(0, at - .03) * Number(seek.max);
          seek.dispatchEvent(new Event("input"));
          tape.playing = true;
          for (let k = 0; k < 90 && Number(seek.value) / Number(seek.max) < at; k++) {
            tick();
            if (k % 15 === 0) await breathe();
          }
          // From the seat the last pictures run at the game's own sixty a second: held after pictures at thirty, the
          // shutter smears the distance far more than in play and no braking board can be read
          for (let k = 0; live && k < 6; k++) tick(16.7);
          tape.playing = live;
        }, [at, live]);
        // A thunderstorm is shown at the second of the bolt of its first three minutes that stands best in the picture
        if (storm) await page.evaluate(async rate => {
          const { lightningAt } = await import("/js/weather-state.js"), L = __sttr.lighting, eye = L.dome.position, car = L.car;
          let x = car.position.x - eye.x, z = car.position.z - eye.z;
          if (Math.hypot(x, z) < 3) { const q = car.quaternion; x = 2 * (q.x * q.z + q.w * q.y); z = 1 - 2 * (q.x * q.x + q.y * q.y); } // from the seat: where the car points
          const far = Math.hypot(x, z) || 1, rad = Math.PI / 180;
          let best = 0, when = 0;
          for (let t = 0; t < 180; t += 0.02) {
            const b = lightningAt(rate, t, L._skyLight.seed), seen = b.flash * Math.max(0, (Math.cos(b.bearing * rad) * x + Math.sin(b.bearing * rad) * z) / far - 0.9);
            if (seen > best) { best = seen; when = t; }
          }
          __sttr.weatherTime(when);
          for (let j = 0; j < 3; j++) tick(16.7);
        }, storm);
        await save(page, `${place}-${key}-${camera}-${Math.round(at * 100)}`, live ? 16.7 : 0);
        await page.evaluate(() => { __sttr.replayTape.playing = false; });
      }
    }
  }
  await page.close();
}

// Weather that runs, from one place on a lap that stands still: only light and weather differ between the pictures.
const SERIES = { shower: ["wet", "passing-shower", 0, 900], night: ["dry", "golden-evening", 0, 1900], clearing: ["dry", "grey-sky", 0, 1200] };
async function series(name) {
  const [surface, key, start, end] = SERIES[name], from = Number(option("--from") ?? start), to = Number(option("--to") ?? end);
  const frames = Number(option("--frames") ?? 24), fine = args.includes("--fine"), every = Number(option("--every") ?? 1), at = Number(option("--moments") ?? .33);
  const page = await open(surface);
  await page.evaluate(() => document.getElementById("watchGuide").click());
  await page.waitForFunction(() => __sttr.replayTape, null, { timeout: 60000 });
  await page.evaluate(() => { __sttr.replayTape.playing && document.getElementById("playRecording").click(); hold(); });
  assert.ok(await page.evaluate(key => __sttr.setWeather(key), key), key + " cannot be shown");
  for (const camera of list("--cameras", ["tv"])) {
    await page.evaluate(async ([camera, at]) => {
      __sttr.setCamera(camera);
      const seek = document.getElementById("replaySeek"), tape = __sttr.replayTape;
      seek.value = Math.max(0, at - .03) * Number(seek.max);
      seek.dispatchEvent(new Event("input"));
      tape.playing = true;
      for (let k = 0; k < 90 && Number(seek.value) / Number(seek.max) < at; k++) {
        tick();
        if (k % 15 === 0) await breathe();
      }
      tape.playing = false;
    }, [camera, at]);
    if (fine) await page.evaluate(async from => { // let the sky settle where the series begins
      for (let k = 0; k < 30; k++) { __sttr.weatherTime(from, true); tick(); if (k % 15 === 0) await breathe(); }
    }, from);
    for (let k = 0; k < frames; k++) {
      const t = fine ? from + k * every / 30 : from + (to - from) * k / Math.max(1, frames - 1);
      const state = await page.evaluate(async ([t, fine, every]) => {
        let state = null;
        if (fine) for (let j = every - 1; j >= 0; j--) { state = __sttr.weatherTime(t - j / 30, true); if (j) tick(); }
        else { state = __sttr.weatherTime(t); for (let j = 0; j < 3; j++) tick(); }
        await breathe();
        return state;
      }, [t, fine, every]);
      await save(page, `${name}-${camera}-${String(k).padStart(3, "0")}-t${t.toFixed(fine ? 2 : 0)}`);
      Object.assign(report.at(-1), { seconds: t, hour: +state.hour.toFixed(3), sun: +state.sun.el.toFixed(2), cover: +state.sky.cover.toFixed(3), rain: +state.rain.rate.toFixed(3) });
    }
  }
  await page.close();
}

// How long a picture takes: the whole field leaves the grid, the player stays and looks after it. Every picture is
// waited for until the card has drawn it, so the numbers are work done and not the beat of the screen.
async function pace(surface) {
  const page = await open(surface);
  await page.evaluate(async () => {
    const game = __sttr, { aiRace } = game, { setupRace } = aiRace;
    aiRace.setupRace = (grid, settings, ...rest) => setupRace.call(aiRace, grid, { ...settings, seed: 7 }, ...rest);
    hold();
    await game.startAIRace();
    game.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 1, source: "keyboard" }));
    game.setCamera("chase");
    game.skipCountdown();
  });
  const key = option("--weather"), from = Number(option("--from") ?? 0);
  if (key) assert.ok(await page.evaluate(key => __sttr.setWeather(key), key), key + " cannot be shown");
  else if (option("--lights")) await page.evaluate(mode => __sttr.setLighting(mode), option("--lights"));
  const times = await page.evaluate(async ([frames, from, still, weather]) => {
    const gl = __sttr.postFx.renderer.getContext(), px = new Uint8Array(4), times = [];
    if (weather) __sttr.weatherTime(from, !still);
    for (let k = 0; k < 150; k++) { tick(16.7); if (k % 30 === 0) await breathe(); }
    for (let k = 0; k < frames; k++) {
      const t = realNow();
      tick(16.7);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      times.push(realNow() - t);
      if (k % 60 === 59) await breathe();
    }
    return times;
  }, [Number(option("--frames") ?? 480), from, args.includes("--still"), !!key]);
  const sorted = [...times].sort((a, b) => a - b), at = share => +sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))].toFixed(2);
  const result = { name: `pace-${surface}-${key ?? option("--lights") ?? "day"}${args.includes("--still") ? "-still" : ""}`, frames: times.length,
    mean: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(2), median: at(.5), p95: at(.95), p99: at(.99), max: at(1), times: times.map(t => +t.toFixed(2)) };
  report.push(result);
  const { times: _, ...short } = result;
  console.log(JSON.stringify(short));
  await save(page, result.name);
  await page.close();
}

// A piece of the lap as it runs, picture by picture at the game's own sixty a second: what swings, flickers or pops
// between neighbours. --weather a situation, --moments where it begins, --frames how many, --every ticks between two.
async function run(surface) {
  const page = await open(surface);
  await page.evaluate(() => document.getElementById("watchGuide").click());
  await page.waitForFunction(() => __sttr.replayTape, null, { timeout: 60000 });
  await page.evaluate(() => { __sttr.replayTape.playing && document.getElementById("playRecording").click(); hold(); });
  const key = option("--weather"), frames = Number(option("--frames") ?? 24), every = Number(option("--every") ?? 4);
  if (key) assert.ok(await page.evaluate(key => __sttr.setWeather(key) && (__sttr.weatherTime(0), true), key), key + " cannot be shown");
  else if (option("--lights")) await page.evaluate(mode => __sttr.setLighting(mode), option("--lights"));
  for (const camera of list("--cameras", ["chase"])) {
    await page.evaluate(mode => __sttr.setCamera(mode), camera);
    for (const at of list("--moments", [.33]).map(Number)) {
      await page.evaluate(async at => {
        const seek = document.getElementById("replaySeek"), tape = __sttr.replayTape;
        seek.value = Math.max(0, at - .02) * Number(seek.max);
        seek.dispatchEvent(new Event("input"));
        tape.playing = true;
        for (let k = 0; k < 120 && Number(seek.value) / Number(seek.max) < at; k++) {
          tick(16.7);
          if (k % 15 === 0) await breathe();
        }
      }, at);
      for (let k = 0; k < frames; k++) {
        await page.evaluate(async n => { for (let j = 0; j < n; j++) tick(16.7); await breathe(); }, every - 1);
        await save(page, `run-${key ?? option("--lights") ?? surface}-${camera}-${Math.round(at * 100)}-${String(k).padStart(3, "0")}`, 16.7);
      }
      await page.evaluate(() => { __sttr.replayTape.playing = false; });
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
  const key = option("--weather"), tag = key ?? surface;
  if (key) assert.ok(await page.evaluate(key => __sttr.setWeather(key) && (__sttr.weatherTime(0), true), key), key + " cannot be shown");
  else if (surface === "dry") await page.evaluate(mode => __sttr.setLighting(mode), option("--lights") ?? "overcast");
  // The game has already drawn what the wet road shows, for its own camera: once more for ours
  await page.evaluate(() => {
    window.mirror = ({ renderer, scene, camera }, { wetness, timeSec }) => {
      const { lighting } = __sttr; // and which lamps lie on it: the game picks them for the camera it draws with
      lighting._lampGlints?.(lighting.car.position, camera, lighting.halos?.material.uniforms.strength.value ?? 0);
      for (const o of scene.children) o.userData.reflectSurface?.(renderer, scene, camera, 0, wetness ?? 0, timeSec ?? 0, true);
    };
  });
  for (const [far, lens] of [[70, 14], [130, 8], [45, 22]]) {
    const state = await page.evaluate(async ([far, lens, moving]) => {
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
      // Trees, tyre walls and stands pick their detail for the camera that draws, as in play: the game has only
      // told them where its own camera is
      let world = null;
      postFx.scene.traverse(o => { if (o.userData.focusVerge) world = o; });
      postFx.render = options => {
        camera.position.copy(eye); camera.up.set(0, 1, 0);
        camera.lookAt(car.pos[0], car.pos[1] + .5, car.pos[2]);
        camera.fov = lens; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
        world?.userData.focusVerge(camera);
        mirror(postFx, options);
        draw({ ...options, speed: 0, ...(moving && { speedNorm: 1 }) });
      };
      let away = Infinity, k = 0;
      for (; k < 700 && away > far; k++) {
        tick();
        away = Math.hypot(car.pos[0] - eye.x, car.pos[2] - eye.z);
        if (k % 15 === 0) await breathe();
      }
      return { away, frames: k, speed: car.v, puffs: effects._smokeMesh?.count };
    }, [far, lens, moving]);
    console.log(surface, JSON.stringify(state));
    await save(page, `${tag}-pack-${far}m`);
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
    await save(page, `${tag}-pack-${view}`);
  }
  await page.close();
}

// The ground itself: the sharpest corner, its braking zone and exit, a kerb, gravel and the verge, from where a race
// is filmed. The guide car drives by for the scale.
async function road(surface) {
  const page = await open(surface);
  await page.evaluate(() => document.getElementById("watchGuide").click());
  await page.waitForFunction(() => __sttr.replayTape, null, { timeout: 60000 });
  await page.evaluate(() => {
    __sttr.replayTape.playing && document.getElementById("playRecording").click();
    hold();
    window.mirror = ({ renderer, scene, camera }, { wetness, timeSec }) => {
      const { lighting } = __sttr; // and which lamps lie on it: the game picks them for the camera it draws with
      lighting._lampGlints?.(lighting.car.position, camera, lighting.halos?.material.uniforms.strength.value ?? 0);
      for (const o of scene.children) o.userData.reflectSurface?.(renderer, scene, camera, 0, wetness ?? 0, timeSec ?? 0, true);
    };
  });
  // name: where the camera stands and looks (m along the road from the corner, m to its outside, m up), where the car is, lens
  const shots = {
    high: { eye: [-52, 25, 15], aim: [2, 0, 0], car: -12, lens: 30 },
    brake: { eye: [6, 9, 5.5], aim: [-85, 0, 0.3], car: -88, lens: 13 },
    line: { eye: [-175, -5, 2.6], aim: [-60, 0, 0], car: -110, lens: 11 },
    exit: { eye: [118, 11, 6.5], aim: [48, 1, 0], car: 44, lens: 17 },
    kerb: { eye: [-19, 3, 1.5], aim: [2, -6.5, 0], car: -5, lens: 30 },
    gravel: { eye: [-16, 12, 3.4], aim: [14, 10.5, 0], car: 26, lens: 38 },
    verge: { eye: [-150, 4, 1.6], aim: [-128, 7.8, 0], car: -100, lens: 38 },
  };
  for (const light of option("--weather") ? [option("--weather")] : surface === "wet" ? [null] : ["overcast", "midday"]) {
    if (option("--weather")) assert.ok(await page.evaluate(key => __sttr.setWeather(key) && (__sttr.weatherTime(0), true), light), light + " cannot be shown");
    else if (light) await page.evaluate(mode => __sttr.setLighting(mode), light);
    for (const [name, shot] of Object.entries(shots)) {
      if (option("--shots") && !option("--shots").split(",").includes(name)) continue;
      await page.evaluate(async shot => {
        const game = __sttr, { postFx } = game, { camera } = postFx, { center, tangent } = game.track, n = center.length;
        delete postFx.render;
        const step = Math.hypot(center[1][0] - center[0][0], center[1][2] - center[0][2]), wrap = i => ((i % n) + n) % n;
        const turn = (i, w) => { const a = tangent[wrap(i - w)], b = tangent[wrap(i + w)]; return a[0] * b[2] - a[2] * b[0]; };
        // The sharpest corner after a straight
        const w = Math.round(12 / step), far = Math.round(130 / step);
        let top = 0, most = -1;
        for (let i = 0; i < n; i++) { const v = Math.abs(turn(i, w)) - 0.8 * Math.abs(turn(i - far, w)); if (v > most) { most = v; top = i; } }
        const outside = turn(top, w) > 0 ? 1 : -1;
        const at = ([along, across, up]) => { const i = wrap(top + Math.round(along / step)), c = center[i], t = tangent[i]; return [c[0] + outside * t[2] * across, c[1] + up, c[2] - outside * t[0] * across]; };
        const eye = at(shot.eye), aim = at(shot.aim), there = center[wrap(top + Math.round(shot.car / step))];
        const seek = document.getElementById("replaySeek"), tape = game.replayTape, max = Number(seek.max);
        const go = v => { seek.value = v; seek.dispatchEvent(new Event("input")); game.renderOnce(); const p = game.car.position; return Math.hypot(p.x - there[0], p.z - there[2]); };
        let best = 0, d = Infinity;
        for (let k = 0; k < 60; k++) { const e = go(max * k / 60); if (e < d) { d = e; best = max * k / 60; } if (k % 10 === 0) await breathe(); }
        for (let span = max / 60; span > max / 4000; span /= 2) for (const v of [best - span / 2, best + span / 2]) { const e = go(v); if (e < d) { d = e; best = v; } }
        go(best);
        const draw = postFx.render.bind(postFx);
        postFx.render = options => {
          camera.position.set(...eye); camera.up.set(0, 1, 0); camera.lookAt(...aim);
          camera.fov = shot.lens; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
          game.ambience.userData.focusVerge?.(camera);
          mirror(postFx, options);
          draw({ ...options, speed: 0 });
        };
        for (let k = 0; k < 4; k++) { game.renderOnce(); await breathe(); }
        return { d };
      }, shot);
      await save(page, `road-${light ?? "rain"}-${name}`);
    }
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
  if (only === "run") await run(option("--surface") ?? "dry");
  if (only === "pace") await pace(option("--surface") ?? "wet");
  if (only === "series") for (const name of list("--series", Object.keys(SERIES))) await series(name);
  if (only === "weather") for (const surface of option("--surface") ? [option("--surface")] : ["dry", "wet"]) await weather(surface);
  if (!only || only === "dry") await lap("dry");
  if (!only || only === "wet") await lap("wet");
  if (!only || only === "drypack") await pack("dry");
  if (!only || only === "pack") await pack("wet");
  if (only === "nightpack") await pack(option("--surface") ?? "dry");
  if (only === "road") await road(option("--surface") ?? "dry");
  if (only === "wetroad") await road("wet");
  await writeFile(join(out, "report.json"), JSON.stringify({ width, height, issues, report }, null, 2));
  if (issues.length) console.log("Page problems", [...new Set(issues)]);
} finally {
  await browser.close();
  server.kill();
}
