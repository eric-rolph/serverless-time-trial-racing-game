// Browser check on the local unranked server. Use physical simulation
// inputs on a straight. Observe actual HUD and director calls untouched.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const port = process.argv[2];
assert.match(port, /^\d+$/);
const base = "http://127.0.0.1:" + port;
const chrome = await chromium.launch({ channel:"chrome", args: ["--mute-audio",
  "--renderer-process-limit=2","--enable-gpu","--ignore-gpu-blocklist",
  ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])] });
try {
  for (const race of [false,true]) {
    const errors = [], writes = [];
    const page = await chrome.newPage({ serviceWorkers: "block", viewport: {width:1366,height:820} });
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (!["GET","HEAD"].includes(req.method())) { writes.push(url.pathname); return route.abort(); }
      return url.origin === base || ["blob:","data:"].includes(url.protocol) ? route.continue() : route.abort();
    });
    await page.addInitScript(() => localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize:8, laps:3, chosenSlot:1, placementMode:"choose", skillMode:"club",
    })));
    await page.goto(base, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
    await page.keyboard.press("q");
    if (race) {
      await page.evaluate(() => __sttr.startAIRace());
      await page.waitForFunction(() => __sttr.info().ticks > 40 && __sttr.info().countdownMs <= 0);
    } else {
      await page.locator("#practiceTab").click();
      await page.locator("#pcFree").click();
      await page.waitForFunction(() => __sttr.info().started && __sttr.info().countdownMs > 0);
    }
    const result = await page.evaluate(race => {
      const {engineer, sim} = __sttr;
      const events = [], badges = [], times = [];
      const observe = engineer.update;
      engineer.update = function(t,tel) {
        const ev = observe.call(this, t, tel);
        times.push(sim.state().tick);
        if (tel.frontLockEvent) events.push([tel.inRace, tel.brakedLater, ev?.code ?? "no transmission"]);
        return ev;
      };
      if (!race) __sttr.skipCountdown();
      let brakeAt = null, vmax = 0;
      const path = [];
      __sttr.setInputOverride(state => {
        vmax = Math.max(vmax, state.speed*3.6);
        if (state.tick % 200 === 0) path.push([state.tick, Math.round(state.speed*3.6),
          sim.gear(), Math.round(sim.rpm()), ...state.pos.map(Math.round)]);
        // Brake on the opening straight, before a shift or a pass.
        if (vmax >= 90 && brakeAt == null) brakeAt = state.tick;
        return { source:"analog", steer:0, throttle: brakeAt == null ? 1 : 0,
          brake: brakeAt != null && state.tick - brakeAt < 220 ? 1 : 0,
          shiftUp: false };
      });
      for (let i=0;i<140 && brakeAt==null && !__sttr.info().frozen;i++) __sttr.advance(30);
      for (let i=0;i<60 && !__sttr.info().frozen;i++) {
        __sttr.renderOnce(25);
        const el = document.querySelector("#flagLock");
        const text = el.classList.contains("on") ? el.textContent : "";
        if (badges.at(-1) !== text) badges.push(text);
        if (brakeAt != null && sim.state().tick >= brakeAt+400) break;
      }
      engineer.update = observe;
      __sttr.setInputOverride(null);
      return { race, brakeAt, vmax, badges, events, times, slot:race ? __sttr.aiRace.playerGridSlot : null, path, tick:sim.state().tick, frozen:__sttr.info().frozen, ranked:__sttr.info().ranked };
    },race);
    const { path, times, ...summary } = result;
    console.log(JSON.stringify({ ...summary, errors, writes }));
    if (!result.brakeAt || !result.events.length) console.log("Samples", path, times);
    assert.deepEqual(errors, []);
    assert.equal(result.ranked,false);
    assert.deepEqual(writes.filter(x => /submit|claim|session|score/.test(x)), []);
    assert(result.brakeAt > 0 && result.badges.includes("Lock"));
    assert.equal(result.badges.at(-1), "");
    assert.equal(result.events.length,1);
    assert.equal(result.events[0][0],race);
    assert.equal(result.events[0][1],false);
    if (!race) assert.equal(result.events[0][2], "player_lockup");
    await page.close();
  }
} finally {
  await chrome.close();
}
