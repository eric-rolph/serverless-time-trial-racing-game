// Exercise a saved, unranked Free running entry in a disposable Chrome profile.
import assert from "node:assert/strict";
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
  await page.goto(base, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.keyboard.press("q");
  const trace = () => page.evaluate(() => {
    const { ticks, speed, pos, gear, rpm, ranked } = __sttr.info();
    const sim = __sttr.sim;
    return { speed, pos, gear, rpm, ranked, hash: sim.stateHash().toString(16),
      temps: [0,1,2,3].map(i => sim.tireTemp(i)) };
  });
  const shot = async name => { if (output) await page.screenshot({ path: join(output, name + ".png") }); };
  try {
    await page.locator("#practiceTab").click();
    await page.locator("#pcFree").click();
    await page.waitForFunction(() => __sttr.info().started && __sttr.info().countdownMs <= 0);
    await page.keyboard.down("w");
    await page.waitForFunction(() => __sttr.info().speed >= 12 || __sttr.info().ticks >= 3000);
    await page.keyboard.press("Escape");
    await page.keyboard.up("w");
    await page.locator("#pointPanel").waitFor();
    const before = await trace();
    assert.equal(before.ranked, false);
    assert(before.speed > 5);
    await page.locator("#markPoint").click();
    await shot("point-saved");
    const label = await page.locator("#pointNote").innerText();
    console.log(label, before.hash);
    assert.match(label, /Turn [0-9]+/);
    const restore = async key => {
      if (key) await page.keyboard.press(key);
      else await page.locator("#runPoint").click();
      await page.waitForFunction(() => document.body.classList.contains("drilling") &&
        __sttr.info().ticks === 0 && __sttr.info().countdownMs > 0 && !document.querySelector("#preparing").open);
      assert.deepEqual(await trace(), before);
      assert.equal(await page.evaluate(() => __sttr.info().ghost), false);
      assert.deepEqual(errors, []);
    };
    await restore();
    await shot("point-countdown");
    await page.waitForFunction(() => __sttr.info().ticks > 60);
    assert.notEqual((await trace()).hash, before.hash);
    await restore("r");
    await page.waitForFunction(() => __sttr.info().ticks > 60);
    await restore("z");
    await page.waitForFunction(() => __sttr.info().ticks > 60);
    await page.keyboard.press("Escape");
    await page.locator("#exitPoint").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("point-narrow");
    await page.locator("#exitPoint").click();
    await page.waitForFunction(() => document.body.classList.contains("practising") && !document.body.classList.contains("drilling"));
    assert.equal((await trace()).ranked, false);
    assert.deepEqual(errors, []);
    console.log("Three restores matched car hash, tyre temperatures, position, speed, gear and RPM. Back in free running.");
  } catch (e) {
    console.log(errors, await page.evaluate(() => [__sttr.info(), document.getElementById("pointNote")?.textContent,
      document.getElementById("response")?.textContent, document.getElementById("statusText")?.textContent, document.body.className]));
    await shot("point-failure");
    throw e;
  }
} finally { await browser.close(); }
