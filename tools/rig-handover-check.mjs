#!/usr/bin/env node
// Through the shared GPU queue, run tools/rig-handover-check.mjs PORT app-HASH.js
// on a built practice server. Only virtual devices in a fresh browser context.
import { chromium } from "playwright";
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
  await page.addInitScript(() => {
    const rim = {
      id: "Fanatec CSL DD", index: 0, connected: true, mapping: "", axes: [0], buttons: [], timestamp: 1,
    };
    const pad = {
      id: "Nintendo Switch Pro Controller", index: 1, connected: true, mapping: "standard", timestamp: 1,
      axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false, touched: false })),
    };
    const devices = window.testDevices = [rim, pad];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => devices });
    localStorage.setItem("sttr-input-cal-v2", JSON.stringify({ steer: { id: rim.id, axis: 0, rest: 0, ext: -1 } }));
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 5, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
  });
  await page.goto(root, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  const app = await page.evaluate(() => [...document.scripts].map(x => x.src).find(u => /\/app-.*\.js$/.test(u)));
  assert.ok(app?.endsWith("/" + expected), "Expected " + expected + ", got " + app);
  await page.click("#raceTab");
  await page.getByRole("button", { name: "Start race", exact: true }).click();
  await page.waitForFunction(() => __sttr.info().started && __sttr.aiRace.cars.length === 7 &&
    __sttr.aiRace.phase === "racing" && __sttr.info().ticks > 25);
  const result = await page.evaluate(async () => {
    const game = window.__sttr, rec = game.raceReplay, devices = window.testDevices, [rim, pad] = devices;
    const calibration = localStorage.getItem("sttr-input-cal-v2"), samples = [], raw = [];
    const local = location.hostname === "127.0.0.1";
    if (game.info().ranked) throw Error("Expected a local AI race");
    // Loopback observes each actual kernel command without changing it.
    // Deployed smoke tests read the RAM replay only, at the recorded cadence.
    if (local) {
      const step = game.sim.step;
      game.sim.step = function(steer, gas, brake, flags) {
        raw.push([steer, gas, brake, Number(game.input.rimActive)]);
        return step.call(this, steer, gas, brake, flags);
      };
    }
    async function segment(name, pedal, stick, duration, unplug = false) {
      devices[0] = unplug ? null : rim;
      for (const i of [6, 7]) Object.assign(pad.buttons[i], {
        value: Number(pedal === i), pressed: pedal === i, touched: pedal === i,
      });
      pad.axes[0] = stick;
      pad.timestamp = rim.timestamp = performance.now();
      const start = game.info().ticks, slot = rec._writeIdx, first = raw.length;
      for (let i = 0; game.info().ticks - start < duration; ++i) {
        await new Promise(requestAnimationFrame);
        if (i > 630 || game.info().frozen || game.info().ranked) throw Error("Practice stalled at " + name);
      }
      // The first few seconds of an eight-car race fit without wrapping.
      const frames = rec._detail.frames, records = [];
      for (let i = slot; i < rec._writeIdx; i++) {
        const o = i * frames.length / rec.maxFrames;
        records.push([rec._buf[i * rec._frameFloats + 8], frames[o + 1], frames[o + 2]]);
      }
      const ticks = raw.slice(first);
      const wrong = stick ? ticks.filter(([turn, gas, brake, wheel]) => turn * stick >= 0 || gas || brake || wheel) : [];
      samples.push({ name, count: records.length, last: records.at(-1), firstCommand: ticks[0],
        gas: Math.max(...records.map(p => p[1])), brake: Math.max(...records.map(p => p[2])),
        ticks: ticks.length, lastCommand: ticks.at(-1), wrong: wrong.length });
    }
    await segment("gas", 7, 0, 224);
    await segment("idle", null, 0, 400);
    await segment("right", null, .74, 115);
    await segment("brake", 6, 0, 249, true);
    await segment("reconnected", null, 0, 400);
    await segment("left", null, -.74, 221);
    await segment("centre", null, 0, 400);
    await segment("opposite", null, .74, 144);
    return { samples, local, saved: calibration === localStorage.getItem("sttr-input-cal-v2"), fault: game.fault };
  });
  console.log(app, JSON.stringify(result));
  assert.equal(result.local, target !== "--live");
  assert.equal(result.saved, true);
  assert.ok(!result.fault);
  for (const s of result.samples) {
    assert.ok(s.count > 1, s.name);
    if (result.local) assert.ok(s.ticks > 0, s.name);
    if (s.name === "gas" || s.name === "brake") {
      assert.ok(s[s.name] > 30000, s.name);
    } else if (["left", "right", "opposite"].includes(s.name)) {
      assert.equal(s.gas, 0, s.name);
      assert.equal(s.brake, 0, s.name);
      assert.ok((s.name === "left" ? 1 : -1) * s.last[0] > .04, s.name);
      assert.equal(s.wrong, 0, s.name);
    } else {
      assert.deepEqual(s.last, [0, 0, 0], s.name);
      if (result.local) assert.equal(s.lastCommand[3], 1, s.name);
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
