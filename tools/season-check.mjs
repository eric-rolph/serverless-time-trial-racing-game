// Chrome-only integration test. Use a disposable browser profile and a local
// six-round history. Never submit scores, import a driver key or join a room.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";
import { periodOf, Season, SEASON_KEY, SEASON_COPY_KEY } from "../worker/public/js/season.js";

const target = process.argv[2], output = process.argv[3];
assert.ok(/^\d+$/.test(target) || target === "--live");
const base = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + target;
const period = periodOf();
const data = new Map(), storage = { getItem: k => data.get(k) ?? null, setItem: (k, value) => data.set(k, value) };
const names = ["Club", "Marshals Bend", "Caldanche", "Pit Straight", "Seaside", "Old Town"];
for (let n = -6; n <= 0; n++) {
  const s = new Season({ storage });
  const ids = s.field().slice();
  ids.splice(n === 0 ? 1 : 0, 0, "player");
  s.record({ period: period + n, circuit: n ? names[n + 6] : "Cutler Landing Grand Prix",
    rows: ids.map((id, i) => ({ id, isPlayer: id === "player", pos: i + 1 })) });
}
const damaged = '{"v":1,"rounds":[null]}';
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
  await page.addInitScript(({primary, copy, damaged, saved}) => {
    if (localStorage.getItem(primary) === null) {
      localStorage.setItem(primary, damaged);
      localStorage.setItem(copy, saved);
    }
  }, { primary: SEASON_KEY, copy: SEASON_COPY_KEY, damaged, saved: data.get(SEASON_COPY_KEY) });
  await page.goto(base, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.locator("#driverBtn").evaluate(b => b.click());
  const dlg = page.locator("#driverDialog[open]");
  const status = dlg.locator(".seasonNotice");
  await status.waitFor();
  assert.match(await status.innerText(), /Recovered your season/);
  assert.match(await dlg.innerText(), /7 points behind/);
  assert.doesNotMatch(await dlg.innerText(), /3 more races can improve/);
  assert.match(await dlg.locator(".season tr.you").innerText(), /18/);
  const summary = dlg.locator(".pastSeasons summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  assert.match(await dlg.locator(".pastSeasons li").innerText(), /Season 1 · P1 · 150 points · You won/);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await status.evaluate(el => el.scrollIntoView({ block: "start" }));
    await dlg.evaluate(async el => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      el.scrollTop = Math.max(0, el.scrollTop - el.querySelector(".panelTitle").offsetHeight - 38);
    });
    const excess = await dlg.evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(excess <= 1, width + "px dialog overflows by " + excess + "px");
    if (output) await page.screenshot({ path: join(output, "season-" + width + ".png") });
  }
  assert.equal(await page.evaluate(k => localStorage.getItem(k), SEASON_KEY), damaged);
  await page.locator("#closeDriver").click();
  await dlg.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("Recovered P2, 18 points, seven behind. Past season P1, 150 points. Original retained.");
} finally { await browser.close(); }
