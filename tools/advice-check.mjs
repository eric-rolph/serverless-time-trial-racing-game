// Decode the shipped words in Chrome and measure the resulting radio calls.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";

const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--mute-audio"] });
try {
  const page = await browser.newPage();
  await page.route("**/*", async r => {
    const url = new URL(r.request().url());
    if (url.origin !== "http://localhost") return r.abort();
    if (url.pathname === "/") return r.fulfill({ body: "<!doctype html>", contentType: "text/html" });
    if (!/^\/(js\/[a-z-]+\.js|advice\/[a-z]+\.mp3)$/.test(url.pathname)) return r.abort();
    const file = new URL("../worker/public" + url.pathname, import.meta.url);
    return r.fulfill({ body: await readFile(file), contentType: file.pathname.endsWith(".js") ? "text/javascript" : "audio/mpeg" });
  });
  await page.goto("http://localhost/");
  for (const compact of [false, true]) {
    const report = await page.evaluate(async ({ compact, audition }) => {
      const { AdviceRecordings } = await import("/js/advice-recordings.js");
      const { ADVICE } = await import("/js/advice-catalog.js");
      const { gapReport, tyreReport, pitReport, phrasedReport } = await import("/js/radio-report.js");
      const decoder = new OfflineAudioContext(2, 1, 16000);
      const ctx = { state: "running", currentTime: 0, createBuffer: (...args) => decoder.createBuffer(...args) };
      const voice = new AdviceRecordings({ decoder, compact });
      const audio = { ctx, scene: "drive", mix: { master: 1, engineer: 1 } };
      voice.sync(audio, "full", { unlocked: true, race: true });
      const banks = voice.banks;
      const keys = [...banks.jobs.keys()];
      await Promise.all([...banks.jobs.values()].map(j => j.result));
      let count = 0, weakest = Infinity, peak = 0;
      for (const key of keys) for (const id of Object.keys(ADVICE[key].clips)) {
        const cut = banks.clip(id);
        if (!cut || cut.buffer.numberOfChannels !== 1 || cut.buffer.sampleRate !== 16000) throw Error(id);
        const offset = Math.round(cut.offset * 16000), frames = Math.round(cut.duration * 16000);
        if (id === "v_timing_gap_front") {
          // Require a short quiet lead-in, then speech, without a click.
          for (let ch = 0; ch < cut.buffer.numberOfChannels; ++ch) {
            const data = cut.buffer.getChannelData(ch);
            const peakAt = (from, to) => Math.max(...data.slice(offset + from, offset + to).map(Math.abs));
            if (peakAt(0, 240) > .003 || peakAt(240, 3200) < .05)
              throw Error("Check the opening of the gap call");
          }
        }
        const samples = cut.buffer.getChannelData(0);
        let local = 0;
        for (let i = offset; i < offset + frames; i++) local = Math.max(local, Math.abs(samples[i]));
        if (!(local > .01 && local <= 1)) throw Error(id + " peak " + local);
        weakest = Math.min(local, weakest);
        peak = Math.max(local, peak);
        count++;
      }
      const samples = [
        gapReport({ playerPos: 2, gapAheadSec: 1.3, gapBehindSec: 2.3 }, {}),
        tyreReport({ frontTireTemp: 101, rearTireTemp: 82 }, {}),
        pitReport({ totalLaps: 18, pitLossSec: 20.3, rejoinPos: 8 }, { laps: 12 }),
        gapReport({ playerPos: 2, gapAheadSec: 5.6, gapBehindSec: 6.5 }, {}),
      ];
      const durations = [], clips = [];
      for (const words of samples) {
        const call = voice.join(words);
        const expected = phrasedReport(words, !compact, !compact);
        if (!call || call.words.join() !== expected.join() || call.duration > 6.8 || call.buffer.numberOfChannels !== 1)
          throw Error("Incomplete " + words);
        durations.push(call.duration);
        if (audition) {
          let bytes = "";
          for (const sample of call.buffer.getChannelData(0)) {
            const pcm = Math.round(sample * 32767);
            bytes += String.fromCharCode(pcm & 255, (pcm >> 8) & 255);
          }
          clips.push(btoa(bytes));
        }
      }
      const resident = banks.bytes;
      const longer = gapReport({ playerPos: 2, gapAheadSec: 24.5, gapBehindSec: 23.7 }, {});
      if (!voice.join(longer) || voice.join([...longer, "v_timing_gap_hold", "v_timing_gap_hold"]) !== null)
        throw Error("Long report must fall back as a whole");
      voice.sync(audio, "off", { unlocked: true, race: true });
      return { keys, count, peak, weakest, resident, released: banks.bytes, durations, clips };
    }, { compact, audition: !!process.argv[2] && !compact });
    const { clips, ...metrics } = report;
    console.log(JSON.stringify(metrics));
    assert.equal(metrics.count, compact ? 76 : 201);
    assert.ok(metrics.resident > 0 && metrics.resident <= (compact ? 11 : 22) * 1048576);
    assert.equal(metrics.released, 0);
    for (const [i, encoded] of clips.entries())
      await writeFile(process.argv[2] + "-" + i + ".s16le", Buffer.from(encoded, "base64"), { flag: "wx" });
  }
} finally {
  await browser.close();
}
