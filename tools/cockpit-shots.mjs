#!/usr/bin/env node
// Repeatable pictures of the steering wheel and the driver's hands in the running game.
//   node tools/cockpit-shots.mjs <new folder> [--only eye|rain|wheel|hands|gloves|motion|time] [--track track.bin]
//     [--size 1600x900] [--picture low|medium|high] [--game <checkout>] [--at .33]
// cost (only when asked for): what the wheel and hands alone add to a frame, drawn in turns with and without them,
// and what building the gloves takes.
// eye: what the driver sees by day, under cloud and at night (rain: the same on a wet circuit).
// wheel: five close views (front, 45 degrees from each side, top, back). hands: 0, 90 and 180 degrees of lock,
// a paddle pull, a button press and an open hand changing grips. gloves: six close views of the hands. motion: 3 s of a corner as single frames.
// time: milliseconds per picture from the driver's seat. --game photographs another checkout with this tool.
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
const only = option("--only")?.split(","), track = option("--track"), at = Number(option("--at") ?? .33);
const wants = part => !only || only.includes(part);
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

// Camera places in the frame of the steering column (metres; x to the driver's left, y up the wheel face,
// z away from the driver): [eye, look at, lens angle, up, what to hide].
const WHEEL_VIEWS = {
  "wheel-front": [[0, .005, -.50], [0, .005, 0], 27, [0, 1, 0], "arms"],
  "wheel-left45": [[.34, .03, -.34], [0, 0, 0], 28, [0, 1, 0], "arms"],
  "wheel-right45": [[-.34, .03, -.34], [0, 0, 0], 28, [0, 1, 0], "arms"],
  "wheel-top": [[0, .44, -.05], [0, 0, .012], 27, [0, 0, 1], "arms"],
  "wheel-back": [[.10, .06, .46], [0, 0, .02], 28, [0, 1, 0], "car arms"],
};
// The same frame, hands on the wheel: [eye, look at, lens, up, hide, forced telemetry].
const HAND_VIEWS = {
  "hands-0": [[0, .17, -.40], [0, -.01, 0], 40, [0, 1, 0], null, { rimAngle: 0 }],
  "hands-90": [[0, .17, -.40], [0, -.01, 0], 40, [0, 1, 0], null, { rimAngle: Math.PI / 2 }],
  "hands-180": [[0, .17, -.40], [0, -.01, 0], 40, [0, 1, 0], null, { rimAngle: Math.PI }],
  "hands-paddle": [[-.30, .10, .16], [-.11, 0, .02], 30, [0, 1, 0], "car", { rimAngle: 0, pull: 1 }],
  "hands-button": [[.02, .12, -.30], [.08, .01, 0], 30, [0, 1, 0], null, { rimAngle: 0, otsActive: true, drs: true, wingPosition: 1 }],
  // The left hand in the air between two grips, open
  "hands-open": [[0, .17, -.40], [0, -.01, 0], 40, [0, 1, 0], null, { rimAngle: 115 * Math.PI / 180 }],
};
const GLOVE_VIEWS = {
  "glove-left-back": [[.30, .14, -.22], [.14, -.02, 0], 24, [0, 1, 0], null, { rimAngle: 0 }],
  "glove-right-back": [[-.30, .14, -.22], [-.14, -.02, 0], 24, [0, 1, 0], null, { rimAngle: 0 }],
  "glove-left-thumb": [[.02, .06, -.26], [.13, -.01, 0], 26, [0, 1, 0], null, { rimAngle: 0 }],
  "glove-right-thumb": [[-.02, .06, -.26], [-.13, -.01, 0], 26, [0, 1, 0], null, { rimAngle: 0 }],
  "glove-fingers-behind": [[.24, .02, .30], [.13, -.02, .01], 28, [0, 1, 0], "car", { rimAngle: 0 }],
  "glove-cuff": [[.34, .20, -.36], [.17, -.06, -.10], 30, [0, 1, 0], null, { rimAngle: 0 }],
};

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
  await page.evaluate(() => document.getElementById("watchGuide").click());
  await page.waitForFunction(() => __sttr.replayTape, null, { timeout: 60000 });
  await page.evaluate(() => {
    const game = __sttr, { car, postFx } = game, { camera } = postFx;
    if (game.replayTape.playing) document.getElementById("playRecording").click();
    game.setCamera("cockpit");
    // Telemetry the pictures need (lock, gear, buttons) replaces what the recording says
    const shot = window.cockpitShot = { force: null, view: null, bare: false };
    const tell = car.userData.updateTelemetry;
    car.userData.updateTelemetry = p => tell(p && shot.force ? { ...p, ...shot.force } : p);
    const column = car.getObjectByName("AR-01 / virtual wheel");
    // The arms hang on the car, the hands on the rim
    const arms = ["driver arms", "left hand pivot", "right hand pivot"].map(name => car.getObjectByName("AR-01 / " + name)).filter(Boolean);
    const draw = postFx.render.bind(postFx), eye = camera.position.clone(), look = eye.clone(), near = camera.near;
    const hidden = [];
    postFx.render = options => {
      const view = shot.view;
      if (shot.bare) { column.visible = false; draw(options); column.visible = true; return; }
      if (!view) { camera.near = near; return draw(options); }
      const [from, to, lens, up, hide] = view;
      column.updateWorldMatrix(true, false);
      camera.position.copy(column.localToWorld(eye.set(...from)));
      camera.up.set(...up).transformDirection(column.matrixWorld);
      camera.lookAt(column.localToWorld(look.set(...to)));
      camera.fov = lens; camera.near = .02;
      camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
      // The back of the wheel faces the bulkhead: the car steps aside for that picture
      if (hide?.includes("arms")) for (const part of arms) if (part.visible) hidden.push(part);
      if (hide?.includes("car")) for (const part of car.children) if (part !== column && part !== arms[0] && part.visible) hidden.push(part);
      for (const part of hidden) part.visible = false;
      draw({ ...options, speed: 0, aperture: 0 });
      for (const part of hidden) part.visible = true;
      hidden.length = 0;
    };
  });
  return page;
}
// Run into the moment, so that smoke, marks and the lens are as in play
const seek = (page, moment) => page.evaluate(async at => {
  const game = __sttr, seek = document.getElementById("replaySeek"), tape = game.replayTape;
  seek.value = Math.max(0, at - .03) * Number(seek.max);
  seek.dispatchEvent(new Event("input"));
  tape.playing = true;
  for (let k = 0; k < 90 && Number(seek.value) / Number(seek.max) < at; k++) {
    game.renderOnce(33.3);
    if (k % 15 === 0) await new Promise(requestAnimationFrame);
  }
  tape.playing = false;
}, moment);
async function save(page, name, quality = .95) {
  const data = await page.evaluate(q => {
    // The canvas is cleared after every picture: draw and read in one go
    const gl = __sttr.postFx.renderer;
    gl.info.autoReset = false;
    gl.info.reset();
    __sttr.renderOnce(0);
    gl.info.autoReset = true;
    return { image: gl.domElement.toDataURL("image/jpeg", q), calls: gl.info.render.calls, triangles: gl.info.render.triangles,
      programs: gl.info.programs.length, error: gl.getContext().getError() };
  }, quality);
  await writeFile(join(out, name + ".jpg"), Buffer.from(data.image.split(",")[1], "base64"));
  const { image, ...rest } = data;
  assert.ok(image.length > 30000, name + " is empty");
  report.push({ name, ...rest });
  console.log(name, JSON.stringify(rest));
}
// A still with its own camera and telemetry. Time runs by hand, so that a paddle is caught half way through its pull.
async function still(page, name, [from, to, lens, up, hide, force = { rimAngle: 0 }]) {
  await page.evaluate(async ([view, force]) => {
    const game = __sttr, shot = window.cockpitShot, { pull, ...rest } = force;
    shot.view = view;
    shot.force = { ...rest, gear: 3, timeSec: 50 };
    for (let k = 0; k < 40; k++) { shot.force.timeSec += .033; game.renderOnce(0); if (k % 10 === 0) await new Promise(requestAnimationFrame); }
    if (pull) {
      shot.force = { ...shot.force, gear: 4, timeSec: shot.force.timeSec + .001 };
      game.renderOnce(0);
      shot.force.timeSec += .054;
    }
  }, [[from, to, lens, up, hide], force]);
  await save(page, name);
  await page.evaluate(() => { cockpitShot.view = cockpitShot.force = null; });
}

try {
  for (const surface of ["dry", "wet"]) {
    const parts = surface === "wet" ? ["rain"] : ["eye", "wheel", "hands", "gloves", "motion", "time", "cost"];
    if (!parts.some(wants)) continue;
    const page = await open(surface);
    await seek(page, at);
    if (surface === "wet") await save(page, "eye-rain");
    if (surface === "dry" && wants("eye")) for (const [name, light] of [["eye-day", "midday"], ["eye-overcast", "overcast"], ["eye-night", "night"]]) {
      await page.evaluate(async mode => {
        __sttr.setLighting(mode);
        for (let k = 0; k < 20; k++) { __sttr.renderOnce(0); if (k % 10 === 0) await new Promise(requestAnimationFrame); }
      }, light);
      await save(page, name);
    }
    if (surface === "dry") await page.evaluate(() => __sttr.setLighting("overcast"));
    for (const [part, views] of [["wheel", WHEEL_VIEWS], ["hands", HAND_VIEWS], ["gloves", GLOVE_VIEWS]]) {
      if (surface !== "dry" || !wants(part)) continue;
      for (const [name, view] of Object.entries(views)) await still(page, name, view);
    }
    if (surface === "dry" && wants("wheel")) {
      // The wheel by night with its lamps on, and by day in the sun
      for (const light of ["night", "midday"]) {
        await page.evaluate(mode => __sttr.setLighting(mode), light);
        await still(page, "wheel-front-" + light, [...WHEEL_VIEWS["wheel-front"], { rimAngle: 0, rpm: 6900, pitLimiter: light === "night" }]);
      }
      await page.evaluate(() => __sttr.setLighting("overcast"));
    }
    if (surface === "dry" && wants("motion")) {
      // 3 s through a corner, 12 pictures a second
      const corner = Number(option("--corner") ?? .30);
      await seek(page, corner);
      await mkdir(join(out, "motion"), { recursive: true });
      for (let k = 0; k < 36; k++) {
        const image = await page.evaluate(() => {
          const game = __sttr, tape = game.replayTape;
          tape.playing = true;
          for (let j = 0; j < 4; j++) game.renderOnce(20.83);
          tape.playing = false;
          game.renderOnce(0);
          return game.postFx.renderer.domElement.toDataURL("image/jpeg", .9);
        });
        await writeFile(join(out, "motion", String(k).padStart(2, "0") + ".jpg"), Buffer.from(image.split(",")[1], "base64"));
      }
    }
    if (surface === "dry" && wants("time")) {
      // Whole frames from the seat while the lap runs, finished on the graphics card before the clock is read
      await seek(page, at);
      const time = await page.evaluate(async () => {
        const game = __sttr, gl = game.postFx.renderer.getContext(), tape = game.replayTape, ms = [], pixel = new Uint8Array(4);
        const info = game.postFx.renderer.info;
        tape.playing = true;
        for (let k = 0; k < 260; k++) {
          const start = performance.now();
          game.renderOnce(16.7);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (k >= 20) ms.push(performance.now() - start);
          if (k % 20 === 0) await new Promise(requestAnimationFrame);
        }
        tape.playing = false;
        ms.sort((a, b) => a - b);
        return { median: ms[ms.length >> 1], low: ms[ms.length >> 3], high: ms[ms.length - (ms.length >> 3)], programs: info.programs.length };
      });
      console.log("time", JSON.stringify(time));
      report.push({ name: "time", ...time });
    }
    if (surface === "dry" && only?.includes("cost")) {
      await seek(page, at);
      const cost = await page.evaluate(async () => {
        const game = __sttr, gl = game.postFx.renderer.getContext(), pixel = new Uint8Array(4), shot = window.cockpitShot, sums = [[], []];
        const frame = () => { const start = performance.now(); game.renderOnce(0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); return performance.now() - start; };
        for (let k = 0; k < 30; k++) frame();
        for (let block = 0; block < 24; block++) {
          shot.bare = block % 2 === 1;
          frame(); frame();
          let sum = 0;
          for (let k = 0; k < 25; k++) sum += frame();
          sums[block % 2].push(sum / 25);
          await new Promise(requestAnimationFrame);
        }
        shot.bare = false;
        const mid = list => list.sort((a, b) => a - b)[list.length >> 1];
        return { with: mid(sums[0]), without: mid(sums[1]), wheel: mid(sums[0]) - mid(sums[1]) };
      });
      console.log("cost", JSON.stringify(cost));
      report.push({ name: "cost", ...cost });
      // What the gloves take at the start: painting and weaving their cloth, then building both hands
      const build = await page.evaluate(async () => {
        const T = await import("./vendor/three.module.js"), G = await import("./js/cockpit-glove.js").catch(() => null);
        if (!G) return null;
        const mat = new T.MeshStandardMaterial(), start = performance.now();
        G.dressGloveMaterial(mat, {});
        const cloth = performance.now() - start;
        const hands = [1, -1].map(side => G.buildGlove({ side, material: mat }));
        return { clothMs: cloth, handsMs: performance.now() - start - cloth, triangles: hands[0].triangles() + hands[1].triangles() };
      });
      if (build) { console.log("gloves", JSON.stringify(build)); report.push({ name: "gloves", ...build }); }
    }
    await page.close();
  }
  await writeFile(join(out, `report${only ? "-" + only.join("-") : ""}.json`), JSON.stringify({ width, height, issues, report }, null, 2));
  if (issues.length) console.log("Page problems", [...new Set(issues)]);
} finally {
  await browser.close();
  server.kill();
}
