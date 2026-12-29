// Use a synthetic full-length zone so the check works on any rotation.
// An ordinary start, a scripted rear impact and a repair use the live HUD
// and physics. Requests are GET/HEAD only in a disposable browser context.
// node tools/aero-wing-check.mjs <local port or --live> <capture directory>
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const target = process.argv[2], output = process.argv[3];
await mkdir(output, { recursive: true });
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
    const race = __sttr.aiRace;
    race.drsZones = [{ id: 1, startS: 0, endS: race.geom.totalLen, length: race.geom.totalLen }];
  });
  await page.keyboard.down("w");
  await page.waitForFunction(() => __sttr.info().speed > 19 && __sttr.aiRace.playerDrsEligible);
  await page.keyboard.up("w");
  async function sample(label, available) {
    await page.waitForFunction(ok => {
      const arc = document.getElementById("hudArcDrs").style.strokeDashoffset;
      return __sttr.aiRace.playerDrsEligible === ok && arc === (ok ? "60" : "100");
    }, available, {timeout: 5000});
    const state = await page.evaluate(() => ({
      eligible: __sttr.aiRace.playerDrsEligible, open: __sttr.aiRace.playerDrsOpen,
      zone: __sttr.aiRace.playerDrsZoneId, flags: __sttr.sim.partFlags(),
      arc: document.getElementById("hudArcDrs").style.strokeDashoffset,
    }));
    console.log(label, state);
    assert.equal(state.zone, 1);
    assert.equal(Boolean(state.flags & 8), !available);
    assert.equal(state.open, false);
    assert.equal(state.eligible, available);
    await page.screenshot({ path: join(output, label + ".png") });
  }
  await sample("intact", true);
  await page.evaluate(() => {
    const sim = __sttr.sim;
    const { pos, quat } = sim.state();
    const [x,y,z,w] = quat;
    const fx = 2*(x*z + w*y), fy = 2*(y*z - w*x), fz = 1 - 2*(x*x + y*y);
    sim.applyCarContact(pos[0] - 2*fx, pos[1] - 2*fy, pos[2] - 2*fz, fx, fy, fz, 13, 5200, 1);
  });
  await sample("rear-wing-off", false);
  await page.evaluate(() => __sttr.sim.pitRepair());
  await sample("repaired", true);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
