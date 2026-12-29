// Exercise a saved, unranked Free running entry in a disposable Chrome profile.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { corpus, readCommands } from "./stock-ar01.mjs";

const target = process.argv[2], output = process.argv[3];
assert.match(target, /^\d+$/);
const base = "http://127.0.0.1:" + target;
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
  const wet = process.argv.includes("--wet"), name = wet ? "club-wet" : "club-dry";
  const requests = [];
  page.on("request", r => { if (!["GET", "HEAD"].includes(r.method())) requests.push(new URL(r.url()).pathname); });
  await page.goto(base + (wet ? "/?surface=wet" : "/"), { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.keyboard.press("q");
  try {
    const log = readFileSync(join(process.argv[4], name + ".stlg"));
    const commands = readCommands(log, corpus.laps[name], corpus.layouts.club.layoutHash);
    await page.locator("#practiceTab").click();
    await page.locator("#pcFree").click();
    await page.waitForFunction(() => __sttr.info().started && __sttr.info().countdownMs > 0);
    const storage = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) =>
      /best|time|lap|ghost|sector|turn|rank|challenge|claim|pending|career/i.test(k))));
    const initial = await storage();
    const saved = await page.evaluate(b64 => {
      const data = new DataView(Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer);
      __sttr.setInputOverride(state => {
        const p = state.tick * 8, flags = data.getUint16(p + 6, true);
        if (window.hardStop && state.tick >= 1200 && state.tick < 1380)
          return { source: "analog", steer: 0, throttle: 0, brake: 1 };
        return { source: "analog", steer: data.getInt16(p, true) / 32767,
          throttle: (window.delayInput && state.tick < 1150 ? .8 : 1) * data.getUint16(p+2, true) / 65535, brake: data.getUint16(p+4, true) / 65535,
          handbrake: !!(flags & 1), shiftUp: !!(flags & 2), shiftDown: !!(flags & 4),
          drs: !!(flags & 8), boost: !!(flags & 16) };
      });
      __sttr.skipCountdown();
      for (let i=0; i<16 && __sttr.info().ticks<1100; i++) __sttr.advance(250);
      const before = __sttr.sim.stateHash().toString(16);
      for (const type of ["keydown","keyup"]) document.body.dispatchEvent(new KeyboardEvent(type, { code: "KeyJ", key: "j", bubbles: true }));
      return { before, wet: __sttr.info().wet, text: document.querySelector("#statusText").textContent, tick: __sttr.info().ticks };
    }, commands.toString("base64"));
    console.log(name, saved);
    assert.equal(saved.wet, wet);
    assert.match(saved.text, /saved/);
    await page.keyboard.press("z");
    const passes = [];
    for (let trial=0; trial<3; ++trial) {
      if (trial) await page.locator("#again").click();
      await page.waitForFunction(() => document.body.classList.contains("drilling") && __sttr.info().countdownMs > 0 && !document.querySelector("#preparing").open);
      assert.equal(await page.evaluate(() => __sttr.sim.stateHash().toString(16)), saved.before);
      passes.push(await page.evaluate(slower => {
        __sttr.skipCountdown();
        if (slower) window.delayInput = true;
        for(let i=0;i<250&&!__sttr.info().frozen;++i) __sttr.advance(250);
        const { ticks, frozen, ranked } = __sttr.info();
        return { ticks, frozen, ranked, hash: __sttr.sim.stateHash().toString(16) };
      }, trial === 2));
      await page.locator("#menu[open] #again").waitFor({ timeout: 7000 });
      const text = await page.locator("#result").innerText();
      console.log(trial + 1, passes.at(-1), text);
      await page.screenshot({ path: join(output, name + "-" + trial + ".png") });
      assert(!/NaN|undefined|Reference|No time/.test(text));
      assert.equal(text.includes("Previous best"), trial > 0);
      const row = await page.locator(".turnBrakes tbody tr").first().innerText();
      assert.match(row, /0\.000 s$/);
      if (trial) assert.equal((await page.locator(".turnBrakes tbody tr").last().innerText()),
        row.replace(/^You/, "Previous best"));
      if (trial === 1) assert.match(text, /Even/);
      if (trial === 2) {
        assert(passes[2].ticks > passes[1].ticks, "expected the partial lift to cost time");
        assert.match(text, /\+\d+\.\d{3} s/);
        const clock = t => Math.round(t * 2.5);
        const shown = ((clock(passes[2].ticks) - clock(passes[1].ticks))/1000).toFixed(3);
        assert(text.includes("+" + shown + " s"));
      }
      assert.equal(passes.at(-1).ranked, false);
      assert.deepEqual(await storage(), initial);
      assert.deepEqual(errors, []);
    }
    assert.deepEqual(passes[0], passes[1]);
    assert.deepEqual(requests.filter(p => /submit|score|lap|rank|claim|session/.test(p)), []);
    console.log("Identical retries and slower third attempt, no record changes or result submissions.");
    // The fourth attempt brakes hard 250 ms after the saved approach.
    // Compare the individual wheel totals with the common lock interval.
    await page.locator("#again").click();
    await page.waitForFunction(() => __sttr.info().countdownMs > 0 && !document.querySelector("#preparing").open);
    const badges = await page.evaluate(() => {
      window.delayInput = false;
      window.hardStop = true;
      __sttr.skipCountdown();
      const changes = [];
      for (let i = 0; i < 60 && __sttr.info().ticks < 500 && !__sttr.info().frozen; i++) {
        __sttr.renderOnce(25);
        const el = document.querySelector("#flagLock");
        const label = el.classList.contains("on") ? el.textContent : "";
        if (changes.at(-1) !== label) changes.push(label);
      }
      for (let i = 0; i < 250 && !__sttr.info().frozen; i++) __sttr.advance(250);
      return changes;
    });
    await page.locator("#menu[open] #again").waitFor({ timeout: 7000 });
    const hard = await page.locator("#result").innerText();
    console.log("Hard stop", badges, hard);
    assert(badges.includes("Lock"), "No measured lock in the live HUD");
    assert.equal(badges.at(-1), "", "Stale lock after release");
    for (const width of [1366,390,320]) {
      await page.setViewportSize({ width, height: width === 1366 ? 820 : 844 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: join(output, name + "-braking-" + width + ".png") });
      const layout = await page.locator("#response").evaluate(el => ({
        right: el.getBoundingClientRect().right, width: el.clientWidth, text: el.scrollWidth, viewport: innerWidth,
      }));
      console.log(width, layout);
      assert(layout.text <= layout.width + 1 && layout.right <= layout.viewport + .5);
      assert(await page.locator(".turnBrakes").evaluate(el =>
        el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + .5));
    }
    assert.match(hard, /0\.250 s/);
    assert.match(hard, /100%/);
    assert.match(hard, /Lock time by tyre/);
    assert.match(hard, /Front (left|right)/);
    assert.deepEqual(await storage(), initial);
    assert.deepEqual(requests.filter(p => /submit|score|lap|rank|claim|session/.test(p)), []);
    await page.setViewportSize({ width: 1366, height: 820 });
    // Simulate a mismatch *after* installing the new car. The failed
    // attempt must be discarded, with an actionable message visible.
    await page.evaluate(() => {
      const proto = __sttr.sim.constructor.prototype, hash = proto.stateHash;
      let calls = 0;
      proto.stateHash = function() {
        const real = hash.call(this);
        if (++calls !== 2) return real;
        proto.stateHash = hash;
        return real + 1n;
      };
    });
    await page.locator("#again").click();
    await page.locator("#menu[open] #verdict").filter({ hasText: "Practice point unavailable" }).waitFor({ timeout: 12000 });
    assert(await page.locator("#response").isVisible());
    assert.equal(await page.locator("#runPoint").isVisible(), false);
    assert(await page.evaluate(() => !document.body.classList.contains("drilling") && __sttr.info().ticks === 0 && !__sttr.info().ranked));
    assert.deepEqual(await storage(), initial);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(output, name + "-recovered.png") });
    console.log("Post-reset mismatch returned to a paused fresh practice lap.");
  } catch(e) {
    console.log(errors,await page.evaluate(() => [__sttr.info(),document.body.className,document.querySelector("#response").innerText]));
    await page.screenshot({ path:join(output, name + "-failure.png") });
    throw e;
  }
} finally {await browser.close()}
