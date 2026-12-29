// Drive the keyboard and Gamepad API on a real bundled AI grid. This test
// owns a synthetic Standard Gamepad only. It has no wheel or write access.
import { chromium } from "playwright";
import assert from "node:assert/strict";
const target = process.argv[2];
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
  await page.addInitScript(() => {
    const pad = window.testPad = {
      id: "Practice (STANDARD GAMEPAD)", index: 0, connected: true, mapping: "standard",
      timestamp: 1, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false, touched: false })),
    };
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad] });
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 5, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
  });
  await page.goto(root, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.keyboard.press("q");
  await page.evaluate(() => __sttr.startAIRace());
  await page.waitForFunction(() => __sttr.info().started && __sttr.info().ticks > 40 && __sttr.info().countdownMs <= 0);
  const pad = (button = false, x = 0, y = 0, frames = 6) => page.evaluate(async ([button, x, y, frames]) => {
    const p = window.testPad;
    p.axes[2] = x;
    p.axes[3] = y;
    Object.assign(p.buttons[13], { pressed: button, value: Number(button), touched: button });
    p.timestamp = performance.now();
    for (let i = 0; i < frames; i++) await new Promise(requestAnimationFrame);
  }, [button, x, y, frames]);
  const check = async (label, limiter, box, tyre) => {
    const state = await page.evaluate(() => {
      const p = __sttr.pitMgr;
      return [p.manualLimiterOn, p.boxRequested, p.nextCompound];
    });
    console.log(label, JSON.stringify(state));
    assert.deepEqual(state, [limiter, box, tyre], label);
  };
  await check("start", false, false, "M");
  await pad(true);
  await check("limiter", true, false, "M");
  await pad(true);
  await check("held", true, false, "M");
  await pad();
  await pad(true);
  await check("limiter off", false, false, "M");
  await pad();
  await pad(false, .85, -.65);
  await pad(false, 0, -1);
  await check("glance", false, false, "M");
  await pad();
  await pad(false, 0, -1);
  await check("request", false, true, "M");
  await pad(false, 0, -.45);
  await pad(false, 0, -.95);
  await check("held with jitter", false, true, "M");
  await pad();
  await pad(false, 0, -1);
  await check("second request", false, true, "H");
  await pad();
  await page.keyboard.press("k");
  await check("key limiter", true, true, "H");
  await page.keyboard.press("y");
  await check("request key", true, true, "S");
  await page.keyboard.press("Shift+p");
  await check("shortcut", true, true, "M");
  await page.keyboard.press("p");
  await page.locator("#pmBoxBtn").waitFor({ timeout: 3000 });
  await check("strategy", true, true, "M");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
