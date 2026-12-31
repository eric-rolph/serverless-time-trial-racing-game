// Run against the practice bundle or explicitly opt into the public course.
// Only read the course. Chrome stays muted. Count actual starts, not fetches.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { RADIO } from "../worker/public/js/radio-catalog.js";
import { EVENTS } from "../worker/public/js/event-catalog.js";
import { ADVICE } from "../worker/public/js/advice-catalog.js";
import { FIELD } from "../worker/public/js/field-catalog.js";

const [target = "8788", output, extra] = process.argv.slice(2);
const port = Number(target);
assert.ok(target === "--live" || Number.isInteger(port) && port > 0 && port < 65536);
const origin = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + port;
const strategy = extra === "--advice";
assert.ok(!extra || strategy);
const catalog = strategy ? { ...FIELD, ...EVENTS, ...ADVICE, v_strategy: RADIO.v_strategy } : FIELD;
const hashes = {};
for (const key of Object.keys(catalog)) {
  const dir = key === "v_strategy" ? "radio" : Object.hasOwn(EVENTS, key) ? "events" : Object.hasOwn(ADVICE, key) ? "advice" : "field";
  const file = new URL("../worker/public/" + dir + "/" + key + ".mp3", import.meta.url);
  hashes[key] = createHash("sha256").update(await readFile(file)).digest("hex");
}

// Runs inside each fresh browser context. A dry pass and a wet pass have
// identical byte counts, durations and slice offsets. Follow buffer identity
// from the request through decode and verify the bytes independently.
function traceBanks(catalog) {
  const named = new WeakMap(), decoded = new WeakMap();
  const phrases = new Map();
  const trace = window.fieldTrace = { reports: [], hashes: {}, decodes: [], plays: [], failures: [], calls: 0 };
  localStorage.setItem("sttr-race-settings", JSON.stringify({
    gridSize: 8, laps: catalog.v_strategy ? 5 : 3, chosenSlot: 8, placementMode: "choose", skillMode: "club",
  }));
  localStorage.setItem("sttr-picture", "medium");
  localStorage.setItem("sttr-resolution", "100");
  localStorage.setItem("sttr-frame-target", "60");

  const read = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function (...args) {
    const data = await read.apply(this, args);
    const key = this.url.match(/\/(?:field|radio|events|advice)\/([a-z0-9_-]+)\.mp3$/)?.[1];
    if (key && catalog[key]) {
      named.set(data, key);
      const digest = await crypto.subtle.digest("SHA-256", data);
      trace.hashes[key] = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    return data;
  };
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (...args) {
    const key = named.get(args[0]);
    const result = decode.apply(this, args);
    if (key) result.then(buffer => {
      decoded.set(buffer, key);
      if (["values", "readouts", "intervals", "temperatures"].includes(key)) phrases.set(key, buffer);
      trace.decodes.push({ key, hz: buffer.sampleRate, bytes: buffer.length * buffer.numberOfChannels * 4 });
    }, () => trace.failures.push(key));
    return result;
  };
  const active = new WeakMap();
  const stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.stop = function (...args) {
    const result = stop.apply(this, args);
    const play = active.get(this);
    if (play) play.stopMs = Math.round(this.context.currentTime * 1000);
    return result;
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const result = start.apply(this, args);
    trace.calls++;
    // Identify the actual assembled number by matching each word against the decoded
    // mono take. Do not infer success from the caption or from a download.
    if (this.buffer?.sampleRate === 16000 && this.buffer.numberOfChannels === 1 && !decoded.has(this.buffer) && phrases.has("readouts")) {
      const out = this.buffer.getChannelData(0), words = [];
      let at = 0;
      while (at < out.length) {
        let found;
        for (const [key, buf] of phrases) {
          const samples = buf.getChannelData(0);
          for (const [name, [start, count]] of Object.entries(catalog[key].clips)) {
            const offset = Math.round(start / 3), n = Math.round(count / 3);
            if (at + n > out.length) continue;
            let diff = 0;
            for (let j = 40; j < n - 40 && diff < .00001; j += 17)
              diff += Math.abs(out[at+j] - samples[offset+j]);
            if (diff < .00001) { found = { name, n }; break; }
          }
          if (found) break;
        }
        if (!found) break;
        words.push(found.name.replace(/^v_timing_/, ""));
        at += found.n + 416;
      }
      if (words.length) {
        trace.reports.push({ words, intervals: phrases.has("intervals"), ms: Math.round(this.context.currentTime * 1000), complete: at - 416 === out.length });
        const line = trace.reports.at(-1);
        line.duration = Math.round(this.buffer.duration * 1000);
        this.addEventListener("ended", () => { line.endMs = Math.round(this.context.currentTime * 1000); });
        active.set(this, line);
      }
    }
    const key = decoded.get(this.buffer);
    if (key) {
      const frame = (args[1] || 0) * 48000;
      const id = Object.entries(catalog[key].clips).find(([, [a, n]]) => frame >= a - .1 && frame < a + n)?.[0];
      trace.plays.push({ key, id, loop: this.loop, state: this.context.state,
        ms: Math.round(this.context.currentTime * 1000), camera: window.__sttr?.info().camera });
      if (key === "v_strategy") active.set(this, trace.plays.at(-1));
    }
    return result;
  };
}

const sessions = [];
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--renderer-process-limit=2", "--enable-gpu", "--ignore-gpu-blocklist",
  ...process.platform === "win32" ? ["--use-angle=d3d11"] : [],
] });

async function visit(label) {
  const wet = label === "wet", failed = label === "unavailable";
  const page = await browser.newPage({
    serviceWorkers: "block", viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(100_000);
  const report = { label, errors: [], requests: [], responses: [] };
  sessions.push(report);
  await page.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== "GET" || url.origin !== origin && !["data:", "blob:"].includes(url.protocol))
      return route.abort();
    const key = url.pathname.match(/\/(?:field|radio|events|advice)\/([a-z0-9_-]+)\.mp3$/)?.[1];
    if (key && Object.hasOwn(catalog, key)) {
      report.requests.push(key);
      if (failed) return route.abort("failed");
    }
    return route.continue();
  });
  page.on("response", response => {
    if (/\/field\/[^/]+\.mp3$/.test(response.url()) || (strategy && /\/(?:radio\/v_strategy|events\/\w+|advice\/\w+)\.mp3$/.test(response.url())))
      report.responses.push([response.status(), new URL(response.url()).pathname]);
  });
  page.on("pageerror", error => report.errors.push(error.message.slice(0, 160)));
  await page.addInitScript(traceBanks, catalog);
  try {
    await page.goto(origin + (wet ? "/?surface=wet" : "/"), { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
    report.early = report.requests.length;
    report.graphics = await page.evaluate(() => {
      const gl = __sttr.postFx.renderer.getContext(), debug = gl.getExtension("WEBGL_debug_renderer_info");
      return debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
    });
    await page.keyboard.press("q");
    await page.evaluate(() => __sttr.startAIRace());
    await page.waitForFunction(() => __sttr.info().started && __sttr.info().ticks > 4 && __sttr.info().countdownMs <= 0);
    report.grid = await page.evaluate(() => __sttr.aiRace.cars.length + 1);
    await page.keyboard.down("w");
    await page.waitForFunction(() => __sttr.info().speed > 4);
    await page.keyboard.press("6");
    await page.waitForFunction(() => __sttr.info().camera === "tv");
    await page.waitForFunction(() => __sttr.info().ticks > 1180);
    await page.keyboard.up("w");
    await page.keyboard.down("s");
    await page.waitForFunction(() => __sttr.info().ticks > 2180);
    await page.keyboard.up("s");
    await page.evaluate(() => __sttr.setCamera("chase"));
    await page.waitForFunction(() => __sttr.info().ticks > 2590);
    report.end = await page.evaluate(() => {
      const { camera, started, ticks, wet } = __sttr.info();
      return { camera, started, ticks, wet };
    });
    if (strategy) await checkAdvice(page, report, failed);
  } finally {
    report.trace = await page.evaluate(() => window.fieldTrace).catch(() => null);
    await page.close();
    const t = report.trace;
    console.log(label, "early", report.early, "cars", report.grid, "requests", report.requests.length,
      "decoded bytes", t?.decodes.reduce((n, d) => n + d.bytes, 0), "traced starts", t?.plays.length,
      "all starts", t?.calls, "errors", report.errors.length);
  }
}

// Listen at capture time so the expected answer comes from the actual field
// on this tick. A later standings snapshot can include a different opponent.
async function checkAdvice(page, report, failed) {
  await page.evaluate(() => {
    window.addEventListener("keydown", event => {
      if (event.code !== "F3") return;
      const rows = __sttr.aiRace.getStandings(), i = rows.findIndex(r => r.isPlayer);
      const me = rows[i], ahead = rows[i - 1];
      window.advice = { tick: __sttr.info().ticks, pos: me.pos, code: ahead.code,
        gap: (me.gapSec - ahead.gapSec).toFixed(1) };
    }, { capture: true, once: true });
  });
  await page.keyboard.press("F3");
  report.gap = await page.evaluate(() => ({ ...window.advice,
    tag: document.querySelector("#raceRadio .rrTag").textContent,
    answer: document.querySelector("#rrText").textContent }));
  assert.equal(report.gap.pos, 8);
  assert.equal(report.gap.tag, "Engineer");
  assert.ok(report.gap.answer.includes(report.gap.code + " is " + report.gap.gap + " ahead"), JSON.stringify(report.gap));

  if (!failed) await page.waitForFunction(() => fieldTrace.decodes.some(b => b.key === "v_strategy"), null, { timeout: 9000 });
  // Dry races can include the urgent straight-mode instruction. In the wet there
  // is no wing override, so let the spoken report finish before placing orders.
  if (!failed && report.end.wet)
    await page.waitForFunction(() => fieldTrace.reports.some(p => p.words[0] === "gap_front" && p.endMs),
      null, { timeout: 9000 });
  await page.keyboard.press("p");
  const order = page.locator("#pmBoxBtn");
  await order.waitFor({ timeout: 3000 });
  const wet = report.end.wet;
  report.orders = [];
  if (!wet) await page.locator('#pmCompPills button[data-comp="M"]').click({ timeout: 2000 });
  for (const stop of [true, false]) {
    await order.click({ timeout: 3000 });
    const state = await page.evaluate(() => ({ tick: __sttr.info().ticks, box: __sttr.pitMgr.boxRequested,
      tag: document.querySelector("#raceRadio .rrTag").textContent,
      answer: document.querySelector("#rrText").textContent }));
    report.orders.push(state);
    assert.equal(state.box, stop);
    const spoken = stop ? (wet ? "Box for full wets." : "Box this lap. Mediums going on.") :
      "Understood. We're staying out.";
    const fallback = stop ? `Come in this lap. New ${wet ? "full wets" : "mediums"} are ready.` : "Understood, stay out.";
    assert.equal(state.answer, failed ? fallback : spoken);
    assert.equal(state.tag, "Engineer");
    const expected = stop ? (wet ? "v_strategy_box_wet" : "v_strategy_box_medium") : "v_strategy_plan_off_b";
    if (!failed) await page.waitForFunction(id => fieldTrace.plays.some(p => p.id === id), expected, { timeout: 3000 });
  }
  await page.keyboard.press("p");
}

function check(report) {
  const { label, errors, requests, responses, early, end, grid, graphics, trace } = report;
  assert.deepEqual(errors, []);
  assert.ok(graphics && !/SwiftShader|llvmpipe|Software Rasterizer/i.test(graphics), graphics);
  assert.equal(early, 0);
  assert.equal(grid, 8);
  assert.ok(end.started && end.camera === "chase");
  assert.equal(end.wet, label === "wet");
  assert.ok(requests.length && requests.every(key => Object.hasOwn(hashes, key)));
  assert.ok(trace.calls > trace.plays.length, "missing non-field sounds");
  if (label === "unavailable") {
    if (strategy) assert.ok(requests.includes("v_strategy") && requests.includes("drive"));
    assert.deepEqual(trace.decodes, []);
    assert.deepEqual(trace.plays, []);
    return;
  }
  assert.equal(responses.length, requests.length);
  assert.ok(responses.every(([status]) => status === 200));
  assert.deepEqual(trace.failures, []);
  for (const key of requests) assert.equal(trace.hashes[key], hashes[key], key);
  assert.ok(trace.plays.every(p => p.id && p.state === "running"));
  if (strategy) {
    const events = trace.plays.filter(p => Object.hasOwn(EVENTS, p.key));
    const readings = trace.reports.filter(p => p.words[0] === "gap_front");
    console.log(label, "spoken interval", JSON.stringify(readings));
    const [whole, tenth] = report.gap.gap.split(".").map(Number);
    const digits = whole > 20 && whole % 10 ? ["n" + (whole - whole % 10), "n" + whole % 10] : ["n" + whole];
    if (report.gap.answer.includes(". Straight mode ")) {
      assert.equal(end.wet, false);
      assert.deepEqual(readings, [], "Do not truncate a wing instruction to just the interval");
    } else {
      assert.equal(readings.length, 1);
      assert.ok(readings[0].complete);
      const expected = whole === 1 && !tenth ? ["unit_a"] :
        [...digits, ...tenth ? ["unit_pt", "n" + tenth] : [], "unit_s"];
      if (tenth && /^n[0-3]$/.test(digits.at(-1)) && readings[0].intervals) {
        expected.splice(digits.length - 1, 3, "v_tenths_" + digits.at(-1).slice(1) + tenth);
      }
      assert.deepEqual(readings[0].words, ["gap_front", ...expected]);
      if (end.wet) {
        assert.ok(readings[0].endMs - readings[0].ms >= readings[0].duration - 60);
        assert.equal(readings[0].stopMs, undefined);
      }
    }
    const speech = trace.decodes.filter(d => Object.hasOwn(ADVICE, d.key));
    assert.ok(speech.length >= 3 && speech.every(d => d.hz === 16000));
    assert.ok(speech.reduce((n, d) => n + d.bytes, 0) <= 22 * 1048576);
    console.log(label, "gameplay events", events.map(p => p.id).join(" "));
    assert.ok(events.some(p => p.key === "drive"), "Missing recorded drivetrain playback");
    assert.ok(events.some(p => p.key === "signals"), "Missing race signals");
    const memory = trace.decodes.filter(d => Object.hasOwn(EVENTS, d.key)).reduce((n, d) => n + d.bytes, 0);
    assert.ok(memory <= 28 * 1048576, "Decoded event budget");
    const orders = trace.plays.filter(p => p.key === "v_strategy");
    assert.deepEqual(orders.map(p => p.id), [end.wet ? "v_strategy_box_wet" : "v_strategy_box_medium", "v_strategy_plan_off_b"]);
    assert.ok(orders[0].stopMs >= orders[0].ms && orders[0].stopMs <= orders[1].ms,
      "The first recorded order must stop before the cancellation starts");
  }
  assert.ok(trace.plays.some(p => p.key === "power"));
  assert.ok(trace.decodes.some(d => d.key === (end.wet ? "spray" : "rush")));
  assert.ok(!requests.includes(end.wet ? "rush" : "spray"));
}

try {
  for (const label of ["dry", "wet", "unavailable"]) await visit(label);
  sessions.forEach(check);
  console.log("Three eight-car starts passed.");
} finally {
  await browser.close();
  if (output) await writeFile(output, JSON.stringify(sessions, null, 2) + "\n", { flag: "wx" });
}
