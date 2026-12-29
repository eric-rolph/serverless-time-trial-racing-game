// Offline playback through the production bank decoder and voice graph.
// No game, server, speakers or network required. Run with node tools/event-check.mjs.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";

const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
try {
  const page = await browser.newPage();
  await page.route("**/*", async r => {
    const url = new URL(r.request().url());
    if (url.origin !== "http://localhost") return r.abort();
    if (url.pathname === "/") return r.fulfill({ body: "<!doctype html>", contentType: "text/html" });
    if (!/^\/(js\/[a-z-]+\.js|events\/[a-z]+\.mp3)$/.test(url.pathname)) return r.abort();
    const file = new URL("../worker/public" + url.pathname, import.meta.url);
    return r.fulfill({ body: await readFile(file), contentType: file.pathname.endsWith(".js") ? "text/javascript" : "audio/mpeg" });
  });
  await page.goto("http://localhost/");
  for (const rate of [44100, 48000, 96000]) {
    const result = await page.evaluate(async hz => {
      const { EventRecordings } = await import("/js/event-recordings.js");
      const { FieldVoice } = await import("/js/field-sound.js");
      const { EVENTS } = await import("/js/event-catalog.js");
      const slots = [];
      let length = 0;
      for (const bank of Object.values(EVENTS)) {
        for (const [id, [, n]] of Object.entries(bank.clips)) {
          const frames = Math.ceil(n * hz / 48000);
          slots.push({ id, at: length, frames });
          length += frames + Math.ceil(hz * .045);
        }
      }
      const ctx = new OfflineAudioContext(2, length, hz);
      const events = new EventRecordings({ ctx, trackside: { unlocked: true, places: [{}] },
        scene: "drive", audible: true, mix: { master: 1, crowd: 1, tires: 1, gears: 1 } }, { compact: false });
      events.watch(0);
      const banks = events.banks;
      for (const key of Object.keys(EVENTS)) if (!(await banks.warm(key))) throw Error("Decode failed " + key);
      for (const { id, at } of slots) {
        const clip = banks.clip(id), t = at / hz;
        const v = new FieldVoice(ctx, ctx.destination, clip, { delay: t, highpass: 65 });
        v.place(t, .2, 0, 4700, 1, .001);
      }
      const signal = (await ctx.startRendering()).getChannelData(0);
      let quietest = 1, peak = 0, tail = 0;
      const bad = [];
      for (const { id, at, frames } of slots) {
        let local = 0;
        for (let i = at; i < at + frames; i++) local = Math.max(local, Math.abs(signal[i]));
        if (!(local > .0001 && local < .35)) bad.push(id);
        peak = Math.max(peak, local);
        quietest = Math.min(quietest, local);
        for (let i = at + frames + Math.ceil(hz * .035); i < at + frames + Math.ceil(hz * .045); i++)
          tail = Math.max(tail, Math.abs(signal[i]));
      }
      return { hz, count: slots.length, bytes: banks.bytes, quietest, peak, tail, bad };
    }, rate);
    console.log(JSON.stringify(result));
    assert.equal(result.count, 314);
    assert.deepEqual(result.bad, []);
    assert.ok(result.bytes <= 28 * 1048576 && result.tail < .0001);
  }
} finally {
  await browser.close();
}
