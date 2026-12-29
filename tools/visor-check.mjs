#!/usr/bin/env node
// Use the shared graphics queue with a built practice server.
// node tools/visor-check.mjs PORT app-HASH.js, or --live in place of PORT.
import { chromium } from "playwright";
import { EVENTS } from "../worker/public/js/event-catalog.js";
import assert from "node:assert/strict";
const [target, expected] = process.argv.slice(2);
assert.match(expected, /^app-[\w-]+\.js$/);
assert.ok(/^\d+$/.test(target) || target === "--live");
const root = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + target;
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--renderer-process-limit=2", "--enable-gpu", "--ignore-gpu-blocklist",
  ...process.platform === "win32" ? ["--use-angle=d3d11"] : [],
] });
try {
  const errors = [];
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(60000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", r => {
    const req = r.request(), url = new URL(req.url());
    return req.method() === "GET" && (url.origin === root || ["blob:", "data:"].includes(url.protocol)) ?
      r.continue() : r.abort();
  });
  await page.routeWebSocket(/.*/, socket => socket.close());
  await page.addInitScript((bank) => {
    Object.defineProperty(navigator, "getGamepads", { value: () => [] });
    for (const key of ["hid", "usb", "bluetooth", "serial"]) Object.defineProperty(navigator, key, { value: undefined });
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 3, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
    const log = window.peels = { clips: [], frames: [], ready: false };
    const decoded = new WeakSet();
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = function (...args) {
      const drive = args[0]?.byteLength === bank.bytes;
      const result = decode.apply(this, args);
      if (drive) result.then(b => {
        if (Math.abs(b.duration - bank.frames / 48000) < .005) {
          decoded.add(b);
          log.ready = true;
        }
      }, () => {});
      return result;
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const result = start.apply(this, args);
      if (decoded.has(this.buffer)) {
        for (const [id, [at, n]] of Object.entries(bank.clips)) {
          if (id.startsWith("s_tearoff_") && Math.abs(at - args[1] * 48000) < 1 && Math.abs(n - args[2] * 48000) < 1) {
            log.clips.push([id, window.__sttr.info().camera]);
          }
        }
      }
      return result;
    };
  }, EVENTS.drive);
  await page.goto(root + "/?layout=gp", { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  const app = await page.evaluate(() => [...document.scripts].map(x => x.src).find(u => /\/app-.*\.js$/.test(u)));
  assert.ok(app?.endsWith("/" + expected), "Unexpected bundle " + app);
  await page.click("#raceTab");
  await page.getByRole("button", { name: "Start race", exact: true }).click();
  await page.waitForFunction(() => peels.ready && __sttr.aiRace?.phase === "racing" && __sttr.info().ticks > 100);
  const result = await page.evaluate(async () => {
    const game = window.__sttr, log = window.peels;
    if (game.info().ranked || game.info().wet) throw Error("Expected a dry unranked grid");
    const fx = game.postFx, visor = fx.setVisorState;
    fx.setVisorState = function (...args) {
      if (args[2] > 0) log.frames.push(args[2]);
      return visor.apply(this, args);
    };
    const key = (code, repeat = false) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code, repeat, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keyup", { code, bubbles: true }));
    };
    const wait = async ticks => {
      const target = game.info().ticks + ticks;
      const deadline = performance.now() + 12000;
      while (game.info().ticks < target) {
        if (performance.now() > deadline) throw Error("Tick timeout");
        if (game.info().frozen || !game.info().started) throw Error("Drive interrupted");
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    };
    const cases = [];
    try {
      for (const [seat, repeat, mute, leave] of [[1], [2, true], [2], [3], [2, false, true], [3, false, false, true]]) {
        key("Digit" + seat);
        if (mute) key("KeyM");
        await wait(75);
        const before = log.clips.length;
        log.frames.length = 0;
        key("KeyO", repeat);
        if (!repeat) key("KeyO"); // a second request in the same frame
        await wait(20);
        key("KeyO", true);
        if (leave) key("Digit1");
        await wait(155);
        if (leave) { key("Digit3"); await wait(32); }
        const progress = log.frames;
        cases.push({ seat, frames: progress.length, starts: log.clips.length - before,
          monotone: progress.every((v, i) => v < 1 && (!i || v >= progress[i - 1])) });
        if (mute) {
          // The mute button releases decoded banks. A pull immediately
          // after unmuting stays silent, even when the next decode lands.
          log.ready = false;
          key("KeyM");
          const n = log.clips.length;
          key("KeyO");
          await wait(165);
          for (let k = 0; !log.ready && k < 20; k++) await wait(40);
          if (!log.ready) throw Error("Drive sounds did not reload");
          if (n !== log.clips.length) throw Error("A cold cue was replayed");
        }
      }
    } finally {
      fx.setVisorState = visor;
    }
    return { clips: log.clips, cases, ticks: game.info().ticks, ranked: game.info().ranked };
  });
  console.log(JSON.stringify(result));
  assert.equal(result.ranked, false);
  assert.deepEqual(result.cases.map(x => x.starts), [0, 0, 1, 1, 0, 1]);
  assert.deepEqual(result.cases.map(x => x.frames > 0), [false, false, true, true, true, true]);
  assert.ok(result.cases.every(x => x.monotone));
  assert.deepEqual(result.clips.slice(0, 2), [["s_tearoff_1", "cockpit"], ["s_tearoff_3", "helmet"]]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
