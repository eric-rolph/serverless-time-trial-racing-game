// Simulate a returning player in a new Chrome context, with no result submission.
// e.g. node tools/season-return-check.mjs 8799 (local --visitor) or --live
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { SEASON_KEY, SEASON_COPY_KEY, Season, periodOf } from "../worker/public/js/season.js";

const target = process.argv[2];
assert.ok(/^\d+$/.test(target) || target === "--live");
const base = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + target;
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--renderer-process-limit=2",
  "--enable-gpu", "--ignore-gpu-blocklist", ...process.platform === "win32" ? ["--use-angle=d3d11"] : []] });
try {
  for (const gap of [2, 4]) {
    const errors = [], submissions = [];
    let rosterRequests = 0;
    const page = await browser.newPage({ serviceWorkers: "block", viewport: {width: 1366, height: 820} });
    page.setDefaultTimeout(60000);
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      // A cold cache or missing optional request cannot change historic points.
      if (url.pathname.endsWith("/data/rivals.json")) { rosterRequests++; return route.abort(); }
      if (!["GET","HEAD"].includes(req.method())) {
        if (/claim|session|score|submit/.test(url.pathname)) submissions.push(url.pathname);
        return route.abort();
      }
      return url.origin === base || ["blob:", "data:"].includes(url.protocol) ? route.continue() : route.abort();
    });
    const s = new Season({ storage: null, playerTeamId: "valenza" });
    s.record({ period: periodOf() - gap, rows: ["player", ...s.field()].map((id, i) => ({
      id, pos:i+1, isPlayer:!i, retired:id==="brenner", hurt:id==="brenner" ? 3 : 0,
    })) });
    await page.addInitScript(([key, seed]) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, seed);
      localStorage.setItem("sttr-team-livery", "valenza");
      localStorage.setItem("sttr-race-settings", JSON.stringify({
        gridSize:8, laps:3, chosenSlot:8, placementMode:"choose", skillMode:"club",
      }));
    }, [SEASON_KEY, JSON.stringify(s.data)]);
    await page.goto(base, { waitUntil: "commit" });
    const ready = () => page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
    const save = () => page.evaluate(keys => keys.map(k => JSON.parse(localStorage.getItem(k))), [SEASON_KEY, SEASON_COPY_KEY]);
    await ready();
    const [primary, copy] = await save();
    assert.equal(primary.rounds.length, gap, "Use the current circuit and local --visitor mode");
    assert.deepEqual(primary, copy);
    assert.deepEqual(primary.rounds[0], s.data.rounds[0]);
    for (const r of primary.rounds.slice(1)) {
      assert(r.missed && r.out.includes("brenner") && r.ids.includes("wilczur"));
      assert.notEqual(r.fast, "brenner");
    }
    assert.equal(primary.hurt.brenner ?? 0, 4 - gap);
    await page.reload({ waitUntil:"commit" });
    await ready();
    assert.deepEqual(await save(), [primary, copy]);
    await page.keyboard.press("q");
    await page.evaluate(() => __sttr.startAIRace());
    await page.waitForFunction(() => __sttr.info().started && __sttr.aiRace?.cars.length === 7);
    const grid = await page.evaluate(() => __sttr.aiRace.cars.map(c => c.profile.id));
    assert.equal(new Set(grid).size, 7);
    assert.equal(grid.includes("brenner"), gap === 4);
    assert.equal(grid.includes("wilczur"), gap === 2);
    assert.deepEqual(errors, []);
    assert.deepEqual(submissions, []);
    assert.equal(rosterRequests, 0, "The bundled roster must be available at season open");
    console.log("Round", gap + 1, "valid saves, missed rounds", gap - 1, "regular", grid.includes("brenner"), "stand-in", grid.includes("wilczur"));
    await page.close();
  }
} finally { await browser.close(); }
