// Run against the practice bundle or explicitly opt into the public course.
// Only read the course. Chrome stays muted. Count actual starts, not fetches.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { FIELD } from "../worker/public/js/field-catalog.js";

const [target = "8788", output] = process.argv.slice(2);
const port = Number(target);
assert.ok(target === "--live" || Number.isInteger(port) && port > 0 && port < 65536);
const origin = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + port;
const hashes = {};
for (const key of Object.keys(FIELD)) {
  const file = new URL("../worker/public/field/" + key + ".mp3", import.meta.url);
  hashes[key] = createHash("sha256").update(await readFile(file)).digest("hex");
}

// Runs inside each fresh browser context. A dry pass and a wet pass have
// identical byte counts, durations and slice offsets. Follow buffer identity
// from the request through decode and verify the bytes independently.
function traceBanks(field) {
  const named = new WeakMap(), decoded = new WeakMap();
  const trace = window.fieldTrace = { hashes: {}, decodes: [], plays: [], failures: [], calls: 0 };
  localStorage.setItem("sttr-race-settings", JSON.stringify({
    gridSize: 8, chosenSlot: 8, placementMode: "choose", skillMode: "club",
  }));
  localStorage.setItem("sttr-picture", "medium");
  localStorage.setItem("sttr-resolution", "100");
  localStorage.setItem("sttr-frame-target", "60");

  const read = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function (...args) {
    const data = await read.apply(this, args);
    const key = this.url.match(/\/field\/([a-z0-9-]+)\.mp3$/)?.[1];
    if (key && field[key]) {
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
      trace.decodes.push({ key, hz: buffer.sampleRate, bytes: buffer.length * buffer.numberOfChannels * 4 });
    }, () => trace.failures.push(key));
    return result;
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const result = start.apply(this, args);
    trace.calls++;
    const key = decoded.get(this.buffer);
    if (key) {
      const frame = (args[1] || 0) * 48000;
      const id = Object.entries(field[key].clips).find(([, [a, n]]) => frame >= a - .1 && frame < a + n)?.[0];
      trace.plays.push({ key, id, loop: this.loop, state: this.context.state,
        ms: Math.round(this.context.currentTime * 1000), camera: window.__sttr?.info().camera });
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
    const key = url.pathname.match(/\/field\/([a-z0-9-]+)\.mp3$/)?.[1];
    if (key) {
      report.requests.push(key);
      if (failed) return route.abort("failed");
    }
    return route.continue();
  });
  page.on("response", response => {
    if (/\/field\/[^/]+\.mp3$/.test(response.url()))
      report.responses.push([response.status(), new URL(response.url()).pathname]);
  });
  page.on("pageerror", error => report.errors.push(error.message.slice(0, 160)));
  await page.addInitScript(traceBanks, FIELD);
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
  } finally {
    report.trace = await page.evaluate(() => window.fieldTrace).catch(() => null);
    await page.close();
    const t = report.trace;
    console.log(label, "early", report.early, "cars", report.grid, "requests", report.requests.length,
      "decoded bytes", t?.decodes.reduce((n, d) => n + d.bytes, 0), "field starts", t?.plays.length,
      "all starts", t?.calls, "errors", report.errors.length);
  }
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
    assert.deepEqual(trace.decodes, []);
    assert.deepEqual(trace.plays, []);
    return;
  }
  assert.equal(responses.length, requests.length);
  assert.ok(responses.every(([status]) => status === 200));
  assert.deepEqual(trace.failures, []);
  for (const key of requests) assert.equal(trace.hashes[key], hashes[key], key);
  assert.ok(trace.plays.every(p => p.id && p.state === "running"));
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
