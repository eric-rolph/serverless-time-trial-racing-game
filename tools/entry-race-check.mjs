#!/usr/bin/env node
// Run in the GPU queue against a local, bundled practice server.
// node tools/entry-race-check.mjs PORT [--fault] [--road-fault]
import assert from "node:assert/strict";
import { chromium } from "playwright";

const port = process.argv[2], fail = process.argv.includes("--fault");
const roadFault = process.argv.includes("--road-fault");
assert.match(port ?? "", /^\d+$/, "Supply the local practice port");
const base = "http://127.0.0.1:" + port;
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--renderer-process-limit=2", "--enable-gpu", "--ignore-gpu-blocklist",
  ...process.platform === "win32" ? ["--use-angle=d3d11"] : [],
] });
try {
  const errors = [];
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1366, height: 820 } });
  page.setDefaultTimeout(120000);
  page.on("pageerror", e => errors.push(e.message));
  // Make the new entry unavailable until the first cache repair. Retrying
  // the document alone cannot fix the failure. Keep normal retry delays.
  let repairs = 0, documents = 0;
  await page.route("**/*", route => {
    const r = route.request(), url = new URL(r.url());
    if (!["GET", "HEAD"].includes(r.method()) || url.origin !== base && !["blob:", "data:"].includes(url.protocol))
      return route.abort();
    if (r.resourceType() === "document" && url.pathname === "/") documents++;
    if (fail && !repairs && /^\/b\/app-\w{8}\.js$/.test(url.pathname)) {
      if (r.resourceType() !== "fetch") return route.fulfill({ status: 404, body: "Missing entry" });
      assert.equal(r.headers().referer, undefined);
      repairs++;
    }
    return route.continue();
  });
  await page.addInitScript(roadFault => {
    // AudioWorklet module requests can bypass Playwright's page routing.
    // Simulate only the initial rejection, then await the real hashed URL.
    const load = Worklet.prototype.addModule;
    const requests = window.roadRequests = [];
    Worklet.prototype.addModule = function (src, options) {
      const url = new URL(src, location.href);
      if (/\/tires-road-[\w-]+\.js$/.test(url.pathname)) {
        requests.push(url.pathname + url.search);
        if (roadFault && requests.length === 1)
          return Promise.reject(new DOMException("Missing tyre module", "AbortError"));
      }
      return load.call(this, src, options);
    };
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 3, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
    Object.defineProperty(navigator, "getGamepads", { value: () => [] });
    for (const k of ["hid", "usb", "serial", "bluetooth"]) Object.defineProperty(navigator, k, { value: undefined });
    // Observe the game's own worklets without replacing their signal or their input.
    const nodes = window.observedNodes = {};
    const faults = window.processorFaults = [];
    window.roadNodes = 0;
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(ctx, name, options) {
        super(ctx, name, options);
        nodes[name] = this;
        if (name === "ar01-tires-road") window.roadNodes++;
        this.addEventListener("processorerror", () => faults.push(name));
      }
    };
  }, roadFault);
  const route = base + "/?surface=wet#review-check";
  await page.goto(route, { waitUntil: "commit" });
  if (fail) await page.waitForFunction(() => /Retrying/.test(document.querySelector("#statusText")?.textContent));
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  assert.equal(documents, fail ? 2 : 1);
  assert.equal(repairs, fail ? 1 : 0);
  assert.equal(page.url(), route);
  assert.ok(await page.evaluate(() => document.querySelector("#entry-recovery") && !history.state?.apexEntryRetry && __sttr.info().wet));

  await page.click("#raceTab");
  await page.getByRole("button", { name: "Start race", exact: true }).click();
  await page.waitForFunction(() => __sttr.info().started && __sttr.aiRace.cars.length === 7);
  assert.equal(await page.evaluate(() => __sttr.info().ranked), false);
  assert.equal(await page.evaluate(() => __sttr.fault?.message ?? null), null);
  await page.keyboard.down("w");
  await page.waitForFunction(() => __sttr.info().speed >= 21 || __sttr.info().ticks > 2800);
  assert.ok(await page.evaluate(() => __sttr.info().speed >= 21));
  await page.keyboard.up("w");
  await page.keyboard.down("Space");
  // At least two simultaneous readings of caliper and tyre. The service
  // brake must remain off until we switch to the brake key.
  await page.evaluate(() => { window.rearLockSamples = 0; });
  await page.waitForFunction(() => {
    const b = observedNodes["ar01-brakes"], t = observedNodes["ar01-tires-road"];
    if (!b || !t || b.context.state !== "running") return false;
    if (b.parameters.get("brake").value < .001 && b.parameters.get("rearLock").value > .25 &&
        Math.max(t.parameters.get("lockRL").value, t.parameters.get("lockRR").value) > .25)
      window.rearLockSamples++;
    return rearLockSamples >= 2;
  }, null, { timeout: 5500 });
  await page.keyboard.up("Space");
  await page.keyboard.down("s");
  await page.waitForFunction(() => {
    const bp = observedNodes["ar01-brakes"].parameters;
    return bp.get("brake").value > .12 && bp.get("wetness").value > .5;
  }, null, { timeout: 5500 });
  await page.keyboard.up("s");
  const roadRequests = await page.evaluate(() => window.roadRequests);
  console.log("Tyre module", roadRequests);
  assert.equal(roadRequests.length, roadFault ? 2 : 1);
  if (roadFault) assert.equal(roadRequests[1], roadRequests[0] + "?retry=1");
  const road = await page.evaluate(() => {
    const node = observedNodes["ar01-tires-road"];
    return [roadNodes, node.parameters.size, node.context === observedNodes["ar01-brakes"].context];
  });
  assert.deepEqual(road, [1, 75, true]);
  assert.deepEqual(await page.evaluate(() => processorFaults), []);
  assert.deepEqual(errors, []);
  console.log({ repairs, documents, wet: true, handbrake: true, serviceBrake: true });
} finally {
  await browser.close();
}
