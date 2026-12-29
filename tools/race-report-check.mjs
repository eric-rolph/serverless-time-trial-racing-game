// Synthetic race events sent to a real bundled grid in a disposable browser.
// The test exercises the handlers and file download, without driving a timed
// human lap. A fresh context and GET-only network isolate actual player data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const target = process.argv[2], output = process.argv[3];
assert.ok(/^\d+$/.test(target) || target === "--live");
const base = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + target;
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--renderer-process-limit=2",
  "--enable-gpu", "--ignore-gpu-blocklist", ...process.platform === "win32" ? ["--use-angle=d3d11"] : []] });
try {
  const errors = [];
  const page = await browser.newPage({ serviceWorkers: "block", viewport: {width: 1366, height: 820} });
  page.setDefaultTimeout(60000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const r = route.request(), url = new URL(r.url());
    return ["GET", "HEAD"].includes(r.method()) && (url.origin === base || ["blob:", "data:"].includes(url.protocol)) ?
      route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 3, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
  });
  await page.goto(base, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.keyboard.press("q");
  await page.evaluate(() => __sttr.startAIRace());
  await page.waitForFunction(() => __sttr.info().started && __sttr.info().ticks > 40 && __sttr.info().countdownMs <= 0);
  await page.evaluate(() => {
    const {aiRace: race, pitMgr: pits} = __sttr;
    if (race.totalLaps !== 3 || race.cars.length !== 7) throw Error("need three laps and seven rivals");
    document.getElementById("name").value = "UNLISTED";
    race.playerBestLapMs = 64500;
    race.raceElapsedMs = 64500;
    race.playerLap = 2;
    race._playerLapsDone = 1;
    race.onLapProgress({ type: "lap_complete", lap: 1, nextLap: 2, lapMs: 64500 });
    for (const [lap, time, code] of [[2,88000,"M"],[3,165000,"H"]]) {
      race.raceElapsedMs = time;
      const snap = { ...pits.snapshot(), nextCompound: code, serviceDuration: 2.6, stoppedSeconds: 2.9 };
      pits.onServiceStart(snap);
      race.raceElapsedMs += 2900;
      pits.onServiceComplete(snap);
      if (lap === 2) {
        race.stewards.add(race, { reason: "pit_speed", text: "UNLISTED", seconds: 5 });
        race.raceElapsedMs = 140000;
        race.playerLap = 3;
        race._playerLapsDone = 2;
        race.onLapProgress({ type: "lap_complete", lap: 2, nextLap: 3, lapMs: 75500 });
      }
    }
    race.raceElapsedMs = 211200;
    race._playerLapsDone = 3;
    race._playerFlag(3, 71200);
    race.endCooldown();
  });
  const button = page.getByRole("button", { name: "Save race report" });
  await button.waitFor();
  await button.scrollIntoViewIfNeeded();
  if (output) await page.screenshot({ path: join(output, "race-results.png") });
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  assert.match(download.suggestedFilename(), /^apex-race-[a-f0-9]{8}-dry\.json$/);
  const text = await readFile(await download.path(), "utf8");
  assert.ok(!text.includes("UNLISTED"));
  if (output) await download.saveAs(join(output, "synthetic-race.json"));
  const report = JSON.parse(text);
  assert.equal(report.classification.length, 8);
  const driver = report.classification.find(x => x.driver === "player");
  assert.equal(driver.stops, 2);
  assert.equal(driver.penaltySec, 5);
  assert.equal(driver.finishTimeMs, 211200);
  assert.equal(driver.completedLaps, 3);
  assert.doesNotMatch(await page.locator("#result").innerText(), /with penalties the win goes/);
  assert.ok(report.decisions.some(d => d.driver === "player" && d.seconds === 5));
  assert.deepEqual(report.laps.map(l => l.lapMs), [64500,75500,71200]);
  assert.deepEqual(report.laps.map(l => l.compound), ["S","M","H"]);
  assert.deepEqual(report.services.map(s => [s.lap, s.before.compound, s.after.compound, s.workMs, s.holdMs]),
    [[2, "S", "M", 2600, 300], [3, "M", "H", 2600, 300]]);
  assert.equal(report.interruptedService, null);
  assert.deepEqual(errors, []);
  console.log("Downloaded", report.event, text.length, "characters, eight cars, three laps, two services, one penalty");
} finally { await browser.close(); }
