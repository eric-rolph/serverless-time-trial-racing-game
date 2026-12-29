// Muted Chrome. Only --all reads the entire optional library, one bank at a time.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const target = process.argv[2];
assert.ok(target === "--live" || /^\d+$/.test(target));
const root = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev/" : "http://127.0.0.1:" + target + "/";
const response = await fetch(root);
assert.ok(response.ok);
const path = (await response.text()).match(/href="([^"]*\/listen\/index\.html)"/)?.[1];
assert.ok(path, "Missing library link in sound options");
const href = new URL(path, root);
assert.equal(href.origin, new URL(root).origin);
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
try {
  const page = await browser.newPage({ viewport: { width: 375, height: 750 } });
  const banks = [], errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", r => { if (/\.mp3$/.test(r.url())) banks.push(r.url()); });
  const res = await page.goto(href.href);
  assert.ok(res.ok());
  await page.waitForSelector("li button");
  assert.equal(banks.length, 0);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  for (const file of ["coverage.csv", "catalog.json"]) {
    const r = await fetch(new URL(file, page.url()));
    assert.ok(r.ok);
    const hash = buf => createHash("sha256").update(file.endsWith(".csv") ?
      Buffer.from(buf).toString("utf8").replaceAll("\r\n", "\n") : buf).digest("hex");
    assert.equal(hash(new Uint8Array(await r.arrayBuffer())), hash(await readFile(new URL("../worker/public/listen/" + file, import.meta.url))), file);
  }
  const inventory = await page.evaluate(async all => {
    const rows = await (await fetch("catalog.json")).json();
    const banks = new Map();
    for (const r of rows) {
      if (!banks.has(r.bank)) banks.set(r.bank, []);
      banks.get(r.bank).push(r);
    }
    let measured = 0;
    if (all) {
      const decoder = new OfflineAudioContext(2, 1, 48000);
      for (const [name, group] of banks) {
        const response = await fetch("banks/" + name + ".mp3");
        const bytes = await response.arrayBuffer();
        if (!response.ok || bytes.byteLength !== group[0].bytes) throw Error(name);
        const buffer = await decoder.decodeAudioData(bytes);
        for (const clip of group) {
          const end = clip.start + clip.frames;
          if (clip.start < 0 || clip.frames <= 0 || end > buffer.length) throw Error(clip.id + " out of bounds " + end + "/" + buffer.length);
          let peak = 0;
          for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
            const pcm = buffer.getChannelData(ch);
            for (let i = clip.start; i < end; i++) peak = Math.max(peak, Math.abs(pcm[i]));
          }
          if (!(peak > .00001)) throw Error("Silent slice " + clip.id);
          measured++;
        }
      }
    }
    return { count: rows.length, unique: new Set(rows.map(r => r.id)).size, banks: banks.size,
      direct: rows.filter(r => r.route).length, measured };
  }, process.argv.includes("--all"));
  console.log("Catalog", inventory);
  assert.equal(inventory.count, 1257);
  assert.equal(inventory.unique, inventory.count);
  assert.equal(inventory.banks, 406);
  assert.equal(inventory.direct, 613);
  if (process.argv.includes("--all")) assert.equal(inventory.measured, inventory.count);
  await page.selectOption("#use", "direct");
  assert.match(await page.textContent("#count"), /613 sounds/);
  await page.selectOption("#use", "");
  for (const kind of ["Dialogue", "Shots", "Loops", "Sequences"]) {
    await page.selectOption("#kind", kind);
    await page.locator("li button").first().click();
    await page.waitForFunction(() => document.querySelector("#now").textContent.includes(" · ") &&
      document.querySelector("#stop").disabled === false, null, { timeout: 10000 });
    await page.keyboard.press("Escape");
    assert.ok(await page.isDisabled("#stop"));
  }
  await page.selectOption("#kind", "");
  await page.fill("#search", "s_gunoff_1");
  assert.equal(await page.locator("li").count(), 1);
  await page.route("**/banks/*.mp3", route => route.abort());
  await page.locator("li button").click();
  await page.waitForFunction(() => document.querySelector("#now").textContent.startsWith("Preview unavailable"));
  assert.ok(await page.isDisabled("#stop"));
  assert.deepEqual(errors, []);
  console.log("Passed mobile width, no automatic audio, search, filters, playback, stop, unavailable bank and coverage on", page.url());
} finally {
  await browser.close();
}
