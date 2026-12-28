// Real local browser and game, with all remote calls and submissions blocked.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

export async function freeze(page) {
  await page.evaluate(() => {
    window.holdPracticeFrame = true;
    const now = performance.now();
    performance.now = () => now;
  });
}

export async function checkWebGL(layouts, visit, configure) {
  const server = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)), "--port", "0"],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  let browser;
  try {
    const lines = createInterface({ input: server.stdout });
    const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
    assert.ok(url, "Practice server did not start");
    const args = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
    const software = process.env.APEX_SOFTWARE_GL === "1";
    if (software) args.push("--use-angle=swiftshader", "--enable-unsafe-swiftshader");
    else if (process.platform === "win32") args.push("--use-angle=d3d11");
    browser = await chromium.launch({ channel: "chrome", args });
    for (const name of layouts) {
      const page = await browser.newPage({ viewport: software ? { width: 1280, height: 720 } : { width: 1600, height: 900 }, deviceScaleFactor: 1, serviceWorkers: "block" });
      const errors = [];
      page.on("pageerror", error => { console.error(error); errors.push(error.message); });
      page.on("console", msg => { if (msg.type() === "error") { console.error(msg.text().slice(0, 500)); errors.push(msg.text().slice(0, 200)); } });
      await page.route("**/*", route => {
        const req = route.request();
        if (!req.url().startsWith(url) || req.method() !== "GET" || /\/api\/(?:session|submit)/.test(req.url())) return route.abort();
        if (req.url().startsWith(url + "house/")) return route.fulfill({ json: null });
        return route.continue();
      });
      await page.addInitScript(() => {
        window.apexNoHouse = true;
        localStorage.setItem("sttr-picture", "high");
        localStorage.setItem("sttr-resolution", "100");
        localStorage.setItem("sttr-postfx", "false");
        const raf = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = fn => raf(t => { if (!window.holdPracticeFrame) fn(t); });
      });
      await configure?.(page);
      console.log("Loading", name);
      await page.goto(url + (name === "week-902651" ? "" : "?layout=" + name), { waitUntil: "commit" });
      await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 180000 });
      await visit(page, name, errors);
      await page.close();
      assert.deepEqual(errors, []);
    }
  } finally {
    await browser?.close();
    server.kill();
  }
}
