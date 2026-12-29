// Exercise the actual finishing handler while a local Club grid crosses a
// three-day boundary. Fresh Chrome profile, synthetic finish, no referee.
// From the repo root, run node tools/season-rollover-check.mjs via q.py.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { ROUND_MS, SEASON_KEY, SEASON_COPY_KEY, Season } from "../worker/public/js/season.js";

const file = name => fileURLToPath(new URL(name, import.meta.url));
const period = 6905;
const data = new Map();
for (let i = 5; i > 0; i--) {
  const s = new Season({ storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
  s.record({ period: period - i, circuit: "Circuit " + (6 - i),
    rows: ["player", ...s.field()].map((id, j) => ({ id, isPlayer: !j, pos: j + 1 })) });
}
const server = spawn(process.execPath, [file("practice.mjs"), "--visitor", "--port", "0",
  "--track", file("../assets/tracks/club/track.bin")], { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
let browser;
try {
  const first = await createInterface({ input: server.stdout })[Symbol.asyncIterator]().next();
  const base = first.value?.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, "Local visitor server unavailable");
  browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist",
    "--renderer-process-limit=2", ...process.platform === "win32" ? ["--use-angle=d3d11"] : []] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 680 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let gp = false;
  await page.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (!["GET", "HEAD"].includes(request.method()) || (url.origin !== base && !["blob:", "data:"].includes(url.protocol))) return route.abort();
    if (url.pathname.startsWith("/house/")) return route.fulfill({ status: 404 });
    if (gp && url.pathname === "/api/track/current") return route.fulfill({ path: file("../assets/tracks/gp/track.bin") });
    return route.continue();
  });
  await page.addInitScript(([key, copy, prior, boundary]) => {
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, prior);
      localStorage.setItem(copy, prior);
      localStorage.setItem("sttr-race-settings", JSON.stringify({
        gridSize: 4, laps: 3, chosenSlot: 4, placementMode: "choose", skillMode: "club",
      }));
    }
    const clock = Date.now;
    const offset = boundary - clock() - 300000;
    Date.now = () => clock() + offset + (window.afterBoundary ? 600000 : 0);
    window.afterBoundary = sessionStorage.getItem("after") === "1";
  }, [SEASON_KEY, SEASON_COPY_KEY, data.get(SEASON_KEY), (period + 1) * ROUND_MS]);
  async function drive(crossing) {
    await page.goto(base, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
    const circuit = await page.locator("#trackName").textContent();
    if (crossing === "parked") await page.evaluate(() => { window.afterBoundary = true; });
    await page.keyboard.press("q");
    await page.evaluate(() => __sttr.startAIRace());
    await page.waitForFunction(() => __sttr.info().started && __sttr.info().ticks > 40 && __sttr.info().countdownMs <= 0);
    await page.evaluate(crossing => {
      if (crossing === "racing") window.afterBoundary = true;
      const race = __sttr.aiRace;
      race.playerBestLapMs = 64500;
      race.raceElapsedMs = 211200;
      race.playerLap = race._playerLapsDone = 3;
      race._playerFlag(3, 71200);
      race.endCooldown();
    }, crossing);
    const result = await page.locator("#result .seasonLine").textContent();
    const [saved, backup] = await page.evaluate(keys => keys.map(k => JSON.parse(localStorage.getItem(k))), [SEASON_KEY, SEASON_COPY_KEY]);
    assert.deepEqual(saved, backup);
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#result .raceDownload").click()]);
    const report = JSON.parse(await readFile(await download.path(), "utf8"));
    if (crossing === "racing" || crossing === "current") {
      assert.deepEqual(report.season, { number: saved.n, round: saved.rounds.length, counted: true,
        bestRoundPoints: 26, position: 1, triesLeft: crossing === "current" ? 2 : 0 });
    } else assert.equal(report.season, null);
    console.log({ circuit, result, season: report.season, old: saved.old });
    assert.equal(saved.rounds.at(-1).circuit, circuit);
    return { saved, result };
  }
  const { saved: club, result: finalLine } = await drive("racing");
  assert.match(finalLine, /round 6 of 6: 26 points/);
  assert.match(finalLine, /round has closed/);
  assert.doesNotMatch(finalLine, /2 tries left/);
  assert.equal(club.n, 1);
  assert.equal(club.start, period - 5);
  assert.equal(club.rounds.length, 6);
  assert.equal(club.rounds[5].tries, 1);
  assert.deepEqual(club.rounds.slice(0, 5), JSON.parse(data.get(SEASON_KEY)).rounds);
  const parked = await drive("parked");
  assert.match(parked.result, /round has closed/);
  assert.deepEqual(parked.saved, club);
  await page.evaluate(() => sessionStorage.setItem("after", "1"));
  gp = true;
  const { saved: next, result: firstLine } = await drive("current");
  assert.match(firstLine, /round 1 of 6: 26 points.*2 tries left/);
  assert.equal(next.n, 2);
  assert.equal(next.start, period + 1);
  assert.equal(next.rounds.length, 1);
  assert.equal(next.rounds[0].tries, 1);
  assert.notEqual(next.rounds[0].circuit, club.rounds[5].circuit);
  assert.deepEqual(next.old, [{ n: 1, place: 1, points: 151, champion: "You" }]);
  await page.evaluate(() => sessionStorage.removeItem("after"));
  const { saved: retained, result: staleLine } = await drive("rewound");
  assert.match(staleLine, /round has closed/);
  assert.deepEqual(retained, next);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.kill();
}
