#!/usr/bin/env node
// Exercise both replay transports in the 3D client. Run through the shared GPU queue.
// node tools/review-touch.mjs [--dir dist] [--out path/to/screenshots] [--passes Apex-Club-Pedals.json]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: { dir, out, passes } } = parseArgs({ options: {
  dir: { type: "string", default: "public" }, out: { type: "string" }, passes: { type: "string" },
} });
assert.ok(["public", "dist"].includes(dir));
if (out) await mkdir(out, { recursive: true });
const file = name => fileURLToPath(new URL(name, import.meta.url));
const server = spawn(process.execPath, [file("practice.mjs"), "--port", "0", "--dir", dir,
  "--track", file("../assets/tracks/rot-916937/track.bin")], { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
let browser;
try {
  let url;
  for await (const line of createInterface({ input: server.stdout })) {
    url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    if (url) break;
  }
  assert.ok(url, "practice server did not start");
  browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu", "--ignore-gpu-blocklist",
    ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])] });
  const page = await browser.newPage({ isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const el = id => page.locator("#" + id);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 150000 });
  async function check(mode) {
    for (const [width, height] of [[390,844],[844,390],[667,375],[568,320],[951,720],[1121,700],[1280,720],[375,667],[320,568]]) {
      await page.setViewportSize({ width, height });
      const issues = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const errors = [];
        for (const e of document.querySelectorAll("#review :is(button,select,input),#onlineInspector :is(button,select)")) {
          if (!e.getClientRects().length) continue;
          const r = e.getBoundingClientRect();
          if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) errors.push(e.id + " outside viewport");
          if (!e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) errors.push(e.id + " covered");
        }
        const panel = document.getElementById("transport").getBoundingClientRect();
        const hud = document.getElementById("hud").getBoundingClientRect();
        if (hud.bottom > panel.top - 4) errors.push("speed display overlaps controls");
        return errors;
      });
      for (const id of ["playRecording", "stepBack", "stepFwd", "reviewRate", "reviewCamera", "reviewDirector",
        mode === "guide" ? "reviewTurn" : "reviewFocus"]) assert.ok(await el(id).isVisible(), id);
      errors.push(...issues.map(e => mode + " " + width + " " + e));
      if (out) await page.screenshot({ path: join(out, mode + width + ".png") });
    }
    await el("reviewRate").selectOption(".25");
    assert.equal(await el("reviewRate").inputValue(), ".25");
    await el("reviewCamera").tap();
    await el("reviewDirector").tap();
    await el("stepFwd").tap();
    await el("stepBack").tap();
  }
  await el("onlineTab").tap();
  await page.locator("#onlineRoom[open]").waitFor();
  async function openReplay(source) {
    await el("onlineFile").setInputFiles(source);
    try {
      await page.waitForFunction(() => !document.getElementById("onlineInspector").hidden ||
        document.getElementById("onlineStatus").hasAttribute("data-error") ||
        !document.getElementById("onlineSwitch").hidden, null, { timeout: 120000 });
      assert.ok(await el("onlineInspector").isVisible());
    } catch (e) {
      console.error("Replay did not open", await el("onlineStatus").textContent(),
        await el("onlineCircuit").textContent(), errors);
      if (out) await page.screenshot({ path: join(out, "failed.png") });
      throw e;
    }
  }
  await openReplay(file("../worker/test/fixtures/club-race-v1.json"));
  await el("onlineIncident").selectOption({ value: "731" });
  await page.waitForFunction(() => document.getElementById("onlineFrame").textContent.includes("km/h closing"));
  const impact = await el("onlineFrame").innerText();
  assert.match(impact, /^Tick 731 .*\d+ km\/h closing$/);
  console.log("Replayed first contact", impact);
  const pair = () => Promise.all(["onlineHost", "onlineGuest"].map(id => el(id).innerText()));
  assert.deepEqual(await pair(), ["Host", "Guest"]);
  await el("onlineIncident").selectOption({ value: "5288" });
  await page.waitForFunction(() => document.getElementById("onlineFrame").textContent.startsWith("Tick 5288 "));
  assert.deepEqual(await pair(), ["Guest", "AI 1"]);
  const mixed = await el("onlineFrame").innerText();
  assert.match(mixed, /km\/h closing/);
  console.log("Replayed Guest and AI 1", mixed);
  await el("onlineGuest").tap();
  await page.waitForFunction(() => document.getElementById("onlineGuest").getAttribute("aria-pressed") === "true");
  assert.equal(await el("reviewFocus").innerText(), "AI 1");
  await check("online");
  await el("onlineIncident").selectOption({ value: "0" });
  assert.deepEqual(await pair(), ["Host", "Guest"]);
  await el("reviewFocus").tap();
  await el("onlineReviewExit").tap();
  if (passes) {
    // The two-driver practice kit also contains the same event with the newer AI.
    await openReplay(passes);
    await el("onlineIncident").selectOption({ value: "4541" });
    await page.waitForFunction(() => document.getElementById("onlineFrame").textContent.includes("3.9 s alongside"));
    assert.deepEqual(await pair(), ["AI 2", "Host"]);
    assert.match(await page.locator("#onlineIncident option:checked").innerText(), /AI 2 passes Host/);
    assert.equal(await el("reviewFocus").innerText(), "AI 2");
    await check("passes");
    await el("onlineIncident").selectOption({ value: "10169" });
    await page.waitForFunction(() => document.getElementById("onlineFrame").textContent.includes("3.2 s alongside"));
    assert.deepEqual(await pair(), ["AI 1", "Host"]);
    await el("onlineReviewExit").tap();
  }
  await el("onlineLeave").tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await el("watchGuide").tap();
  await el("playRecording").waitFor({ timeout: 150000 });
  await el("playRecording").tap();
  await check("guide");
  await el("reviewTurn").selectOption({ index: 1 });
  await el("leaveReview").tap();
  assert.deepEqual(errors, []);
  console.log("PASS  Touch replay controls, private race and guide lap");
} finally {
  await browser?.close();
  server.kill();
}
