#!/usr/bin/env node
// Run locally in the GPU queue against tools/practice.mjs --dir dist.
// node tools/tyre-radio-check.mjs PORT rot-916938   (repeat with rot-916937)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { drivePractice } from "./drive-club.mjs";

const [port, layout] = process.argv.slice(2);
assert.match(port, /^\d+$/);
const checks = new Map([
  ["rot-916938", ["rl", "left rear", 19, 26]],
  ["rot-916937", ["rr", "right rear", 58, 65]],
]);
assert.ok(checks.has(layout));
const [corner, name, start, end] = checks.get(layout);
const base = "http://127.0.0.1:" + port;
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist",
  ...process.platform === "win32" ? ["--use-angle=d3d11"] : [],
] });
try {
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(180000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const r = route.request(), url = new URL(r.url());
    return ["GET", "HEAD"].includes(r.method()) && (url.origin === base || ["blob:", "data:"].includes(url.protocol))
      ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getGamepads", { value: () => [] });
    localStorage.setItem("sttr-frame-target", "60");
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 5, placementMode: "choose", chosenSlot: 1,
      skillMode: "club", level: 30, raceFormat: "straight",
    }));
    // Make field selection repeatable. Traffic can still vary between runs.
    let seed = 1775963;
    Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  });
  await page.goto(base, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.click("#raceTab");
  await page.getByRole("button", { name: "Start race", exact: true }).click();
  await page.waitForFunction(() => __sttr.info().started && __sttr.aiRace.cars.length === 7);
  await page.evaluate(() => {
    const { engineer, aiRace, sim } = __sttr;
    const events = window.radioCheck = [];
    const note = code => events.push({ code, sec: aiRace.raceElapsedMs / 1000,
      rear: [sim.tireTemp(3), sim.tireTemp(2)] });
    const radio = engineer.onRadio.bind(engineer);
    engineer.onRadio = (message, role, ev) => {
      note(ev?.code);
      return radio(message, role, ev);
    };
    const play = engineer.audio.playRadioVoiceBuffer.bind(engineer.audio);
    engineer.audio.playRadioVoiceBuffer = (buffer, options) => {
      const ok = play(buffer, options);
      if (ok) note(options.recording);
      return ok;
    };
  });
  await drivePractice(page, layout);
  await page.waitForFunction(end => radioCheck.some(x => x.code === "tires_hot") ||
    __sttr.aiRace.raceElapsedMs > end * 1000 || __sttr.info().invalid || __sttr.info().frozen, end);
  const calls = await page.evaluate(() => radioCheck);
  console.log(layout, calls);
  const warning = calls.find(x => x.code === "tires_hot");
  assert.ok(warning && warning.sec >= start && warning.sec <= end, "Missing or late tyre warning");
  assert.ok(warning.rear[corner === "rl" ? 0 : 1] > 108);
  const caption = page.locator("#rrText");
  await caption.waitFor({ state: "visible", timeout: 2500 });
  assert.ok((await caption.innerText()).toLowerCase().includes(name));
  await page.waitForFunction(id => radioCheck.some(x => x.code === id),
    "v_tyre_engineer_" + corner + "_hot", { timeout: 2500 });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
