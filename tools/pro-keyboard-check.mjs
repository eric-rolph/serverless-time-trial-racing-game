// Run against the local practice port, or --live. Fresh storage and GET-only network.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const [, , target, folder] = process.argv;
assert.ok(/^\d+$/.test(target) || target === "--live");
const url = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev/" : "http://127.0.0.1:" + target + "/";
if (folder) await mkdir(folder, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--disable-gamepad", "--enable-gpu", "--ignore-gpu-blocklist",
  ...(process.platform === "win32" ? ["--use-angle=d3d11"] : []),
] });
try {
  const errors = [];
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1366, height: 820 } });
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", r => {
    const u = new URL(r.request().url());
    const allowed = u.origin === new URL(url).origin || ["blob:", "data:"].includes(u.protocol);
    return allowed && r.request().method() === "GET" ? r.continue() : r.abort();
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getGamepads", { value: () => [] });
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 3, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
    localStorage.setItem("sttr-sound-v1", JSON.stringify({ muted: true, radio: "off", music: false }));
  });
  const click = selector => page.locator(selector).click({ timeout: 7000 });
  const capture = async name => {
    if (folder) await page.screenshot({ path: join(folder, name + ".png") });
  };
  const open = async () => {
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 80000 });
    await page.evaluate(() => document.getElementById("btnSetup").click());
    await click("#assistsTab");
  };
  const expectPedals = async (level, enabled, throttle = .75, brake = .5) => {
    const state = await page.evaluate(() => {
      const body = document.querySelector("#setupBody");
      return [document.querySelector('[data-level][aria-pressed="true"]').dataset.level,
        document.querySelector("#proPedals").checked,
        document.querySelector("#fineGas").valueAsNumber / 100,
        document.querySelector("#fineBrake").valueAsNumber / 100,
        !!document.querySelector("#proPedalRow").offsetHeight, !!document.querySelector("#fineGas").offsetHeight,
        !!document.querySelector("#fineBrake").offsetHeight, body.scrollWidth - body.clientWidth];
    });
    const pro = level === "pro";
    assert.deepEqual(state, [level, enabled, throttle, brake, pro, pro && enabled, pro && enabled, 0]);
  };
  await open();
  await expectPedals("normal", false);
  await click('[data-level="pro"]');
  await expectPedals("pro", false);
  await click("#proPedals");
  await expectPedals("pro", true);
  await page.locator("#fineGas").press("ArrowLeft");
  await page.locator("#fineBrake").press("ArrowRight");
  await expectPedals("pro", true, .70, .55);
  await click("#resetTab");
  await expectPedals("normal", false);
  await click("#undoReset");
  await expectPedals("pro", true, .70, .55);
  await click('[data-level="normal"]');
  await expectPedals("normal", true, .70, .55);
  await click('[data-level="pro"]');
  await click("#closeConfig");
  await open();
  await expectPedals("pro", true, .70, .55);
  assert.equal(await page.locator("#autoGear").isChecked(), false);
  await capture("direct");
  await page.setViewportSize({ width: 390, height: 790 });
  await expectPedals("pro", true, .70, .55);
  await capture("narrow");
  await page.setViewportSize({ width: 1366, height: 820 });
  await click("#closeConfig");
  // Take the public path. Input and reset debug hooks are local-only.
  await page.evaluate(() => __sttr.startAIRace());
  await page.waitForFunction(() => __sttr.info().started && __sttr.info().ticks > 40 && __sttr.info().countdownMs <= 0);
  await page.evaluate(() => {
    const sim = __sttr.sim, step = sim.step;
    window.observed = [];
    sim.step = function (...args) {
      observed.push([args[1], args[2], Number(args[3]), sim.gear()]);
      if (observed.length > 32) observed.shift();
      return step.apply(this, args);
    };
  });
  // Require an actual plateau in the commands handed to WASM. Frame timing
  // and transient values on the way to a pedal stop vary between machines.
  async function expectCommand(gas, brake, hand, gear) {
    const want = [gas, brake, hand, gear];
    await page.waitForFunction(w => observed.length >= 12 && observed.slice(-12).every(c =>
      c.every((v, i) => v === w[i])), want, { timeout: 5000 });
    console.log("gas, brake, handbrake, gear", want);
  }
  const keys = page.keyboard;
  await keys.down("Shift");
  await keys.down("w");
  await expectCommand(45875, 0, 0, 1);
  await keys.up("Shift");
  await expectCommand(65535, 0, 0, 1);
  await page.waitForFunction(() => __sttr.info().speed > 8);
  await keys.press("e", { delay: 110 });
  await expectCommand(65535, 0, 0, 2);
  await capture("upshift");
  await keys.up("w");
  await keys.down("Shift");
  await keys.down("ArrowDown");
  await expectCommand(0, 36044, 0, 2);
  await keys.up("Shift");
  await expectCommand(0, 65535, 0, 2);
  await keys.up("ArrowDown");
  await keys.down("Space");
  await expectCommand(0, 0, 1, 2);
  await keys.up("Space");
  assert.deepEqual(errors, []);
  console.log("Pro keyboard checks passed.");
} finally {
  await browser.close();
}
