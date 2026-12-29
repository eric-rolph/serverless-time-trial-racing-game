#!/usr/bin/env node
// Chrome in the GPU queue. node tools/finish-display-check.mjs <Club practice port|--live> <output> [--touch | --full]
// Drive from pole, then trigger a scripted 216 s crossing. Check layout, not AI results.
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const [target, output] = process.argv.slice(2);
const full = process.argv.includes("--full");
const live = target === "--live", touch = process.argv.includes("--touch");
assert.ok(!full || !live && !touch, "--full requires desktop Club practice on loopback");
assert.ok(live || /^\d+$/.test(target));
const base = live ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + target;
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--enable-gpu",
  "--ignore-gpu-blocklist", ...process.platform === "win32" ? ["--use-angle=d3d11"] : []] });
try {
  const errors = [];
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1280, height: 720 },
    isMobile: touch, hasTouch: touch, deviceScaleFactor: 1 });
  page.setDefaultTimeout(90000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const r = route.request(), url = new URL(r.url());
    return ["GET", "HEAD"].includes(r.method()) && (url.origin === base || ["blob:", "data:"].includes(url.protocol)) ?
      route.continue() : route.abort();
  });
  await page.addInitScript(full => {
    if (full) localStorage.setItem("sttr-frame-target", "60");
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 3, placementMode: "choose", chosenSlot: 1, skillMode: "rookie", level: 0,
    }));
  }, full);
  await page.goto(base, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.click("#raceTab");
  await page.getByRole("button", { name: "Start race", exact: true }).click();
  await page.waitForFunction(() => __sttr.info().started && __sttr.aiRace.cars.length === 7);
  assert.equal(await page.evaluate(() => __sttr.info().ranked), false);
  if (full) {
    const { checkClubFinish } = await import("./drive-club.mjs");
    await checkClubFinish(page, output);
  } else {
    await page.waitForFunction(() => __sttr.info().ticks > 5);
    await page.keyboard.down("w");
    try {
      await page.waitForFunction(() => __sttr.info().speed > 38, null, { timeout: 18000 });
    } finally { await page.keyboard.up("w"); }
    await page.evaluate(() => {
      const race = __sttr.aiRace;
      race.playerBestLapMs = 72000;
      race.playerLap = race._playerLapsDone = race.totalLaps;
      race.playerLapStartMs = race.raceElapsedMs = race.totalLaps * 72000;
      race.playerTotalDist += race.totalLaps * race.geom.totalLen;
      race._playerFlag(race.totalLaps, 72000);
      if (!race.victoryLap) throw Error("Expected a lap of honour");
    });
    const sizes = [[1280, 720], [1920, 1080], [844, 390], [690, 860], [390, 844], [320, 710]];
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const view = await page.evaluate(async () => {
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const box = id => {
          const el = document.getElementById(id);
          if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
          const { left, top, right, bottom } = el.getBoundingClientRect();
          return { left, top, right, bottom };
        };
        return {
          time: document.getElementById("lapTime").innerText, sector: document.getElementById("sectorId").innerText,
          text: document.getElementById("countdown").innerText, banner: box("countdown"),
          turn: box("cornerCue"), tower: box("orderBox"), clock: box("timing"), speed: box("hud"),
        };
      });
      console.log(width, JSON.stringify(view));
      await page.screenshot({ path: join(output, "flag-" + width + ".png") });
      assert.equal(view.time, "3:36.000");
      assert.equal(view.sector, "FLAG");
      assert.match(view.text, touch ? /tap for results/i : /enter for results/i);
      const a = view.banner;
      assert.ok(a && a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, "banner outside viewport");
      // Rotating venues may have a longer straight with no upcoming cue.
      if (!live) assert.ok(view.turn, "Club T1 guidance is hidden");
      for (const key of ["turn", "tower", "clock", "speed"]) {
        const b = view[key];
        assert.ok(!b || a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom,
          "finish banner overlaps " + key + " at " + width);
      }
    }
    if (touch) {
      const { x, y, width, height } = await page.locator(".victoryHint").boundingBox();
      await page.touchscreen.tap(x + width / 2, y + height / 2);
    } else await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Save race report" }).waitFor({ timeout: 5000 });
  }
  await page.locator("#again").click();
  await page.waitForFunction(() => __sttr.aiRace.phase === "grid_lights");
  assert.equal(await page.locator("#countdown").evaluate(e => e.parentNode.id), "startGantryWrap");
  assert.equal(await page.evaluate(() => __sttr.aiRace.victoryLap), false);
  assert.deepEqual(errors, []);
  console.log("Passed finish and restart", full ? "full race" : touch ? "touch" : "keyboard");
} finally { await browser.close(); }
