// Two calibrated stops on a simulated gamepad axis. Uses a fresh browser
// profile, local static assets and no USB device. Build worker/dist first.
// Run node tools/rig-smoke.mjs through the PC queue with GPU access.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--dir", "dist", "--visitor", "--port", "0"], { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
let browser;
try {
  const first = await createInterface({ input: practice.stdout })[Symbol.asyncIterator]().next();
  const url = first.value?.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(url, "Local practice failed to start");
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  browser = await chromium.launch({ channel: "chrome", args });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const req = route.request();
    if (req.method() === "GET" && req.url().startsWith(url) && !req.url().startsWith(url + "api/")) return route.continue();
    errors.push("Unexpected request " + req.method() + " " + new URL(req.url()).pathname);
    return route.abort();
  });
  await page.addInitScript(() => {
    const wheel = { id: "Test wheel", index: 0, axes: [0,0], buttons: [], connected: true, mapping: "" };
    Object.defineProperty(navigator, "getGamepads", { value: () => [wheel] });
    Object.defineProperty(navigator, "hid", { value: undefined });
    window.spinRig = x => { wheel.axes[0] = -x; };
    localStorage.setItem("sttr-input-cal-v2", JSON.stringify({ steer: { id: wheel.id, axis: 0, rest: 0, ext: -1, right: 1 } }));
    localStorage.setItem("sttr-steer-settings", JSON.stringify({ range: 900, sign2: true }));
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 120000 });
  const by = id => page.locator("#" + id);
  async function spin(value, expected) {
    await page.evaluate(x => window.spinRig(x), value);
    await page.waitForFunction(s => document.getElementById("rimAngle").value === s, expected, { timeout: 6000 });
  }
  await by("btnSetup").click();
  await by("rigTab").click();
  await page.locator("#rigPanel details.moreRows summary").click();
  assert.equal(await by("wheelRange").inputValue(), "900");
  assert.equal(await by("carLock").inputValue(), "classic");
  await spin(1, "390° L");
  await by("carLock").selectOption("car");
  await spin(1, "342° L");
  await spin(-.5, "225° R");
  await by("carLock").selectOption("classic");
  await by("resetTab").click();
  assert.equal(await by("wheelRange").inputValue(), "0");
  assert.ok(await by("lockRow").isHidden());
  await by("undoReset").click();
  assert.equal(await by("carLock").inputValue(), "classic");
  await spin(-1, "390° R");
  await by("carLock").selectOption("car");
  await by("wheelRange").selectOption("540");
  await spin(1, "270° L");
  assert.ok(await by("lockRow").isHidden());
  await by("wheelRange").selectOption("684");
  await spin(-1, "342° R");
  await by("wheelRange").selectOption("900");
  assert.ok(await by("lockRow").isVisible());
  await spin(.2, "90° L");
  await by("dismiss").click();
  await by("drive").click();
  await page.waitForFunction(() => window.__sttr.info().ticks > 15);
  for (const angle of [90, -135]) {
    await page.evaluate(x => window.spinRig(x), angle / 450);
    await page.waitForFunction(deg => {
      const rim = window.__sttr.car.getObjectByName("AR-01 / rim");
      return Math.abs(rim.rotation.z * 180 / Math.PI + deg) < 1;
    }, angle, { timeout: 6000 });
  }
  assert.ok(await page.evaluate(() => !window.__sttr.fault));
  assert.deepEqual(errors, []);
  console.log("PASS saved rig, reset, undo, shorter ranges and 3D rim travel");
} finally {
  await browser?.close();
  practice.kill();
}
