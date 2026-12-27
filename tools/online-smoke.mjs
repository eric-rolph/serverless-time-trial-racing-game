#!/usr/bin/env node
// Two independent 3D clients, their normal controls and the real RTC data channel.
// node tools/online-smoke.mjs [--dir dist] [--out path/to/screenshots] [--delay 35] [--lap [--three] [--rematch]] [--grid] [--low] [--profile] [--both-hd] [--timing] [--cpu-profile] [--relay]
// Requires Chrome and tools' Playwright dependency. Queue this GPU job on the shared PC.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({ options: {
  "both-hd": { type: "boolean" }, timing: { type: "boolean" }, "cpu-profile": { type: "boolean" },
  lap: { type: "boolean" }, three: { type: "boolean" }, low: { type: "boolean" }, rematch: { type: "boolean" },
  profile: { type: "boolean" }, grid: { type: "boolean" }, relay: { type: "boolean" },
  dir: { type: "string", default: "public" }, out: { type: "string" }, delay: { type: "string", default: "0" },
} });
assert.ok(["public", "dist"].includes(values.dir));
assert.ok(!values.three || values.lap, "Use --three with --lap for a complete direct race.");
assert.ok(!values.rematch || (values.lap && !values.profile), "Use --rematch with --lap outside a performance run.");
assert.ok(!values.low || !values.profile, "Keep the performance profile at its usual graphics settings.");
assert.ok(!values.profile || (values.lap && values.out), "Use --profile with --lap and --out. Queue performance runs alone.");
assert.ok(!(values["both-hd"] || values["cpu-profile"]) || values.profile, "Use diagnostic flags with --profile");
assert.ok(!values.timing || (values.profile && values.dir === "public" && !values["cpu-profile"]),
  "Use --timing with --dir public --profile, separately from CPU profiling");
const delay = Number(values.delay);
assert.ok(Number.isFinite(delay) && delay >= 0 && delay <= 150);
if (values.out) mkdirSync(values.out, { recursive: true });

assert.ok(!values.relay || (!delay && !values.lap), "test the relay separately");
let relay, temp, credentials;
const errors = [], pages = [];
const both = fn => Promise.all(pages.map(fn));
const redact = text => String(text).replace(/APEX\d+\.[IR]\.[^\s"']+/g, "<private code>");
const picture = async (page, name) => {
  if (values.out) await page.screenshot({
    path: join(values.out, name + ".png"), timeout: 15000,
    mask: [page.locator("#onlineIn:visible, #onlineOut:visible, #onlineTicket:visible")], maskColor: "#223541",
  });
};

async function open(browser, url, seat) {
  const context = await browser.newContext({ viewport: values.profile && (seat === 0 || values["both-hd"]) ? { width: 1920, height: 1080 } : { width: 1024, height: 640 }, serviceWorkers: "block" });
  const fail = message => errors.push("Driver " + (seat + 1) + " " + redact(message).slice(0, 240));
  // Two full 3D clients share the same GPU. For functional checks on a
  // busy machine use the normal low graphics options in the test profiles.
  if (values.low) await context.addInitScript(() => {
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-resolution", "60");
    localStorage.setItem("sttr-postfx", "false");
  });
  if (relay) await context.addInitScript(() => { globalThis.apexRelay = "wss://relay.invalid/duel"; });
  await context.routeWebSocket(/.*/, async ws => {
    if (!relay || ws.url() !== "wss://relay.invalid/duel") {
      fail("unexpected WebSocket");
      return ws.close();
    }
    // Model the TLS reverse proxy on loopback. No external host or real tickets.
    const { WebSocket } = await import("ws");
    const socket = new WebSocket("ws://127.0.0.1:" + relay.port + "/duel", { origin: "https://game.example" });
    socket.on("message", data => ws.send(data.toString()));
    socket.on("error", () => fail("relay error"));
    socket.on("close", () => void ws.close());
    ws.onClose(() => socket.close());
    ws.onMessage(data => {
      if (socket.readyState === WebSocket.CONNECTING) socket.once("open", () => socket.send(data));
      else if (socket.readyState === WebSocket.OPEN) socket.send(data);
    });
  });
  await context.route("**/*", route => {
    const req = route.request();
    if (values.dir === "dist" && !values.lap && req.url().startsWith(url + "api/")) {
      fail("unexpected referee request");
      return route.abort();
    }
    if (req.method() !== "GET" || !req.url().startsWith(url)) {
      fail("blocked " + req.method() + " " + new URL(req.url()).pathname);
      return route.abort();
    }
    // A missing medal set starts an expensive local generator unrelated to this race.
    if (req.url().startsWith(url + "house/")) return route.fulfill({ json: null });
    return route.continue();
  });
  // Keep the browser transport real and insert optional application latency in both directions.
  if (delay) await context.addInitScript(ms => {
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data) {
      setTimeout(() => { if (this.readyState === "open") send.call(this, data); }, ms);
    };
  }, delay);
  const page = pages[seat] = await context.newPage();
  page.on("pageerror", err => fail(err.message));
  page.on("crash", () => fail("page crashed"));
  page.on("console", m => { if (m.type() === "error") fail(m.text()); });
  await page.goto(values.lap ? url + "?layout=club" : url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 120000 });
  assert.ok(await page.evaluate(() => !document.hidden && !window.__sttr.fault), "client hidden or failed to load");
}

async function passCode(from, to) {
  await from.waitForFunction(() => !!document.querySelector("#onlineOut")?.value?.trim());
  await to.locator("#onlineIn").fill(await from.locator("#onlineOut").inputValue());
}

async function snapshot(page) {
  return page.evaluate(() => {
    const app = window.__sttr, net = app?.online?.(), info = app?.info();
    return { seat: net?.seat, phase: net?.phase, tick: net?.tick, peer: net?.peerVisible,
      cars: net?.cars, bots: net?.botVisible, rtt: net?.rtt, delay: net?.delay, stalls: net?.stalls,
      predictTick: net?.predictTick, rollbacks: net?.rollbacks, predictionHits: net?.predictionHits,
      maxRollbackTicks: net?.maxRollbackTicks,
      reviewing: !!document.querySelector("#onlineInspector:not([hidden])"),
      markers: document.querySelector("#onlineIncident")?.options?.length,
      speed: info?.speed, started: info?.started, countdown: info?.countdownMs,
      status: document.querySelector("#onlineStatus")?.textContent,
      verdict: document.querySelector("#onlineVerdict")?.textContent };
  });
}

// The local model and first fleet mesh swap seats in a guest review.
// Compare actual rendered transforms in grid order, independent of the HUD.
function reviewPoses(page, seat) {
  return page.evaluate(localSeat => {
    const { car, aiRace } = window.__sttr;
    const grid = [car, ...[...aiRace._meshPool.values()].slice(0, 3)];
    if (localSeat === 1) [grid[0], grid[1]] = [grid[1], grid[0]];
    return grid.map(mesh => [...mesh.position.toArray(), ...mesh.quaternion.toArray()]);
  }, seat);
}

async function reviewRace(page, driver, finish) {
  await page.locator("#onlineReview").click();
  await page.locator("#onlineInspector").waitFor({ state: "visible" });
  const incidents = page.locator("#onlineIncident");
  const index = await incidents.evaluate(el => [...el.options].findIndex(o => /mark|flag/i.test(o.text)));
  assert.ok(index > 0, "expected a manual marker after the start of the replay");
  await incidents.selectOption({ index });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await incidents.evaluate(el => el.selectedIndex), index);
  assert.ok(await page.evaluate(() => {
    const app = window.__sttr, r = app.postFx.renderer;
    return !app.fault && !r.getContext().isContextLost() && r.info.render.calls > 0;
  }), "3D review stopped rendering");
  // The big gauges must follow the focus, including the pedal result
  // after assists. A replay opened after a race used to show stale bars.
  for (const name of ["Guest", "Host"]) {
    await page.locator("#online" + name).click();
    await page.waitForFunction(n => document.getElementById("shiftMode").textContent === n, name);
    const hud = await page.evaluate(n => {
      const el = id => document.getElementById(id);
      const row = el("online" + n).parentElement.children;
      const bar = id => Math.round(100 * new DOMMatrix(el(id).style.transform).a);
      return { bars: [bar("gas"), bar("braking")],
        trace: [2, 3].map(k => parseInt(row[k].style.getPropertyValue("--level"), 10)) };
    }, name);
    assert.deepEqual(hud.bars, hud.trace, name + " pedals do not match the review");
  }
  const markedValues = await page.locator("#onlineInspector .netTrace span").allTextContents();
  const poses = await reviewPoses(page, driver);
  assert.equal(poses.length, 4);
  await picture(page, "incident-review");
  await page.locator("#onlineReviewExit").click();
  await page.locator("#onlineRoom[open]").waitFor();
  assert.equal(await page.evaluate(() => window.__sttr.online().stamp), finish.stamp, "review mutated the confirmed race");

  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#onlineDownload").click()]);
  const data = await readFile(await download.path(), "utf8");
  // Avoid printing a full recording or sensitive values on a failed privacy check.
  assert.ok(!/APEX\d+\.[IR]\.|a=candidate:|ice-ufrag|ice-pwd|a=fingerprint:|\b(?:\d{1,3}\.){3}\d{1,3}\b|"(?:ip|address|session|sessionId|sid|invite|reply|sdp|candidate|nonce|salt|privateKey)"\s*:/i.test(data),
    "private connection details in replay");
  const log = JSON.parse(data);
  assert.equal(log.cars, 4);
  assert.equal(log.tick, finish.tick);
  assert.equal(log.reason, "Retirement");
  assert.equal(log.winner, driver);
  assert.ok(log.inputs?.length > 0, "missing paired controls");
  const marks = log.incidents.filter(i => i.kind === "Marked");
  assert.equal(marks.length, 1);
  const controls = Buffer.from(log.inputs, "base64");
  const width = log.v === 5 || log.v === 6 ? 8 : 7;
  const offset = Math.floor((marks[0].tick - 1) / 10) * (2 * width);
  const expected = [offset, offset + width].flatMap(i => {
    const steer = Math.round(controls.readInt16LE(i) * 100 / 32767);
    return [steer ? (steer > 0 ? "L " : "R ") + Math.abs(steer) + "%" : "0%",
      ...[2, 4].map(k => Math.round(controls.readUInt16LE(i + k) * 100 / 65535) + "%")];
  });
  const requests = markedValues.map((cell, i) => {
    if (!(i % 3)) return cell;
    const pressure = /^(\d+)(?:→(\d+))?%$/.exec(cell);
    assert.ok(pressure && +pressure[1] <= 100 && +(pressure[2] ?? pressure[1]) <= +pressure[1],
      "Invalid requested or applied pressure");
    return pressure[1] + "%";
  });
  assert.deepEqual(requests, expected, "displayed marker controls disagree with the verified tape");
  assert.deepEqual(marks[0].seats, [driver]);
  assert.ok(marks[0].tick > 0 && marks[0].tick <= finish.tick);
  assert.ok(marks[0].tick > 0 && marks[0].tick < log.tick);
  // A review can travel privately as a file. The other driver should see
  // the host's marker without replacing the guest's own log or race state.
  const guest = pages[1 - driver];
  const saved = await guest.evaluate(() => localStorage.getItem("apex.online.review.v1"));
  assert.ok(saved);
  await guest.locator("#onlineFile").setInputFiles({
    name: "race.json", mimeType: "application/json", buffer: Buffer.from(data),
  });
  await guest.locator("#onlineInspector").waitFor({ state: "visible" });
  await guest.locator("#onlineIncident").selectOption({ index });
  await guest.locator("#onlineGuest").click();
  await guest.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await guest.locator("#onlineInspector .netTrace span").allTextContents(), markedValues,
    "The two drivers reconstructed different controls on the same review tick");
  await guest.locator('#onlineGuest[aria-pressed="true"]').waitFor({ timeout: 5000 });
  await guest.locator("#onlineReviewExit").click();
  await guest.locator("#onlineRoom[open]").waitFor();
  assert.ok(await guest.evaluate(s => localStorage.getItem("apex.online.review.v1") === s, saved), "import replaced the guest review");
  await guest.locator("#onlineReview").click();
  await guest.locator("#onlineInspector").waitFor({ state: "visible" });
  assert.equal(await guest.locator("#onlineIncident option").evaluateAll(opts => opts.some(o => /marked/i.test(o.text))), false);
  const chooser = guest.waitForEvent("filechooser");
  await guest.locator("#onlineCompare").click();
  await (await chooser).setFiles({ name: "rival.json", mimeType: "application/json", buffer: Buffer.from(data) });
  await guest.locator("#onlineComparison[data-match]").waitFor({ state: "visible", timeout: 5000 });
  await guest.locator("#onlineIncident").selectOption({ value: String(marks[0].tick) });
  await guest.locator('#onlineHost[aria-pressed="true"]').waitFor({ timeout: 5000 });
  await guest.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await guest.locator("#onlineInspector .netTrace span").allTextContents(), markedValues);
  assert.deepEqual(await reviewPoses(guest, 1 - driver), poses, "Compared mark changed the visible car poses");
  await picture(guest, "compare-replays");
  await guest.locator("#onlineOther").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await guest.locator("#onlineComparison:not([data-match])").waitFor();
  assert.equal(await guest.locator("#onlineIncident option").evaluateAll(opts => opts.some(o => /marked/i.test(o.text))), false);
  assert.ok(await guest.evaluate(s => localStorage.getItem("apex.online.review.v1") === s, saved), "comparison changed the saved race");
  await guest.locator("#onlineReviewExit").click();
  await guest.locator("#onlineRoom[open]").waitFor();
  console.log("PASS  Four-car replay, manual incident, local export and guest import", { tick: finish.tick, mark: marks[0].tick });
}

async function run(driver, label) {
  const [leader, other] = [pages[driver], pages[1 - driver]];
  const before = await both(snapshot);
  await both(page => page.evaluate(() => {
    const stamps = window.matchStamps = {};
    function sample() {
      if (window.matchStamps !== stamps) return;
      const s = window.__sttr.online();
      if (s?.phase === "live" && s.tick > 0 && s.stamp) stamps[s.tick] = s.stamp;
      requestAnimationFrame(sample);
    }
    sample();
  }));
  await leader.locator("#onlineReady").click();
  // Holding the throttle cannot skip the other player's consent or the start lights.
  await leader.keyboard.down("w");
  await leader.waitForTimeout(350);
  await leader.keyboard.up("w");
  assert.ok((await both(snapshot)).every((s, i) => (!s.tick || s.tick === before[i].tick) && s.phase !== "live"),
    "one ready driver started the race");
  await other.locator("#onlineReady").click();
  await both(page => page.waitForFunction(() => window.__sttr.info().started && window.__sttr.info().countdownMs > 0));
  await leader.keyboard.down("w");
  await leader.waitForTimeout(500);
  assert.ok((await both(snapshot)).every(s => !s.tick && s.phase !== "live"), "throttle skipped the lights");
  await both(page => page.waitForFunction(() => {
    const race = window.__sttr.online();
    return race?.phase === "live" && race.tick >= 40 && race.peerVisible;
  }));
  await both(async page => {
    await page.locator("#proxRadar.active").waitFor({ state: "visible", timeout: 3000 });
    assert.ok(await page.locator("#nextLine").isHidden(), "online race showed a solo medal");
    const interval = page.locator("#onlineInterval");
    assert.ok(await interval.isVisible(), "online interval missing");
    assert.match(await interval.innerText(), /^(Host|Guest|AI [12]) · (Alongside|\d+ m (ahead|behind))$/);
  });
  if (label === "first") await picture(leader, "grid-radar");
  if (values.grid && label === "first") {
    await leader.waitForFunction(() => window.__sttr.online()?.tick >= 400);
    await leader.locator("#onlineMark").click();
  }
  await leader.waitForFunction(() => window.__sttr.info().speed > 10 && window.__sttr.online().tick >= 800);
  await leader.keyboard.up("w");
  const states = await both(snapshot);
  assert.deepEqual(states.map(s => s.seat).sort(), [0, 1]);
  assert.ok(states.every(s => s.phase === "live" && s.tick > 400), "a simulation stopped");
  // A collision with a bot can move the driver who never touched the throttle.
  assert.ok(states[driver].speed > 10 && (values.grid || states[1 - driver].speed < 2), "controls crossed between cars");
  if (values.grid) {
    for (const state of states) {
      assert.equal(state.cars, 4);
      assert.equal(state.bots, 2);
      for (const metric of ["rtt", "delay", "stalls"])
        assert.ok(Number.isFinite(state[metric]) && state[metric] >= 0, "missing live metric " + metric);
    }
    assert.equal(states[0].delay, states[1].delay, "different start buffers");
  }
  assert.ok((await both(page => page.evaluate(() => {
    const r = window.__sttr.postFx.renderer;
    return !window.__sttr.fault && !r.getContext().isContextLost() && r.info.render.calls > 0;
  }))).every(Boolean), "3D renderer stopped");
  // Render frames can straddle different ticks. Compare the exact same
  // simulation ticks from both clients wherever those samples overlap.
  const [a, b] = await both(page => page.evaluate(() => {
    const samples = window.matchStamps;
    delete window.matchStamps;
    return samples;
  }));
  const shared = Object.keys(a).filter(t => t in b);
  for (const t of shared) assert.equal(a[t], b[t], "state disagreement at tick " + t);
  await picture(other, label + "-race");
  await other.locator("#onlineRetire").click();
  await both(page => page.locator("#onlineVerdict").waitFor({ state: "visible" }));
  const verdicts = await both(page => page.locator("#onlineVerdict").innerText());
  assert.equal(verdicts[driver].trim().toLowerCase(), "you win");
  assert.equal(verdicts[1 - driver].trim().toLowerCase(), "rival wins");
  await both(page => page.locator("#onlineReady").waitFor({ state: "visible" }));
  await picture(leader, label + "-result");
  if (values.grid) {
    const [host, guest] = await both(page => page.evaluate(() => window.__sttr.online()));
    assert.equal(host.phase, "done");
    assert.equal(guest.phase, "done");
    assert.ok(host.stamp && host.stamp === guest.stamp, "different four-car outcomes");
    if (label === "first") await reviewRace(leader, driver, host);
  }
  if (delay > 0) {
    assert.ok(states.every(s => s.predictTick !== null && s.predictTick >= s.tick && (s.rollbacks + s.predictionHits) > 0),
      "rollback prediction did not run under added delay: " + JSON.stringify(states.map(s => ({
        seat: s.seat, tick: s.tick, predictTick: s.predictTick, rollbacks: s.rollbacks, hits: s.predictionHits,
      }))));
  }
  console.log(label, { matched: shared.length, ticks: states.map(s => s.tick),
    predict: states.map(s => s.predictTick), rollbacks: states.map(s => s.rollbacks),
    hits: states.map(s => s.predictionHits), maxRb: states.map(s => s.maxRollbackTicks),
    kmh: states.map(s => Math.round(s.speed * 3.6)), verdicts });
}

// Reproduce a complete Club race through both live network connections.
// Feed the loopback-only input hook the controls of a clean reference drive.
// Even the finish time and both car hashes must match the offline simulation.
async function completeLap(rematch = false) {
  const { club, create, pilot } = await import("../worker/test/online-club.js");
  const first = await create(), tapes = [[], []];
  const { OnlineWorld } = await import("../worker/public/js/online-world.js");
  const { TC, ABS } = await import("../worker/public/js/online-pedals.js");
  const { RACE_REVISION, THREE_LAP_REVISION } = await import("../worker/public/js/online-format.js");
  const sims = values.grid ? [...first.sims, ...(await create()).sims] : first.sims;
  const world = new OnlineWorld(sims, club, values.three ? THREE_LAP_REVISION : RACE_REVISION);
  const crossings = [];
  const drive = [pilot(club, world.sims[0], 0), pilot(club, world.sims[1], 1100)];
  while (!world.result) {
    const pair = drive.map((fn, i) => {
      const q = fn(world.states[i]);
      return { ...q, flags: q.flags | ABS | TC };
    });
    pair.forEach((q, i) => tapes[i].push(q));
    for (let t = 0; t < 10 && !world.result; t++) {
      world.step(pair);
      if (values.three) world.completedLaps.forEach((count, seat) => {
        if (world.lastLapTick[seat] === world.tick && count < 3) crossings.push({ tick: world.tick, lap: count + 1, seat });
      });
    }
  }
  assert.equal(world.result.reason, "Finish");
  // The unbundled build lets us observe timing without shipping runtime
  // hooks. Keep only relative times and tick numbers, never packet contents.
  if (values.timing) await both(page => page.evaluate(async () => {
    const { OnlineRace } = await import("/js/online-race.js");
    const p = OnlineRace.prototype;
    const { start, pump, step, noteArrival } = p;
    const trace = window.raceTiming = { step: [], ready: [], reads: [], waits: [] };
    p.start = function (delay, zero) {
      trace.delay = delay;
      return start.call(this, delay, zero);
    };
    p.noteArrival = function (i, at) {
      trace.ready.push([i, at - this.zero, this.now() - this.zero]);
      return noteArrival.call(this, i, at);
    };
    p.pump = function () {
      const result = pump.call(this);
      if (this.phase === "live") trace.step.push([this.now() - this.zero, this.world.tick, this.reserve, this.trim]);
      return result;
    };
    p.step = function (onInput) {
      // Preserve the normal control timing callback while tracing this step.
      const tick = this.world.tick, before = this.stalls, result = step.call(this, onInput);
      if (this.stalls > before) trace.waits.push([this.now() - this.zero, tick]);
      if (tick % 10 === 0 && this.world.tick === tick + 1) trace.reads.push([this.now() - this.zero, tick]);
      return result;
    };
  }));
  await both(async (page, seat) => {
    await page.evaluate(tape => {
      const { input, onlinePhase } = window.__sttr;
      let i = 0;
      const { normal, collect } = window.referenceControls ??= {
        normal: input.sample.bind(input), collect: input.sampleOnline.bind(input),
      };
      const late = window.sampleLag = [];
      input.sampleOnline = (dt, state, at, latest) => {
        late.push(performance.now() - at);
        return collect(dt, state, at, latest);
      };
      input.sample = (dt, ...args) => {
        if (dt !== .025 || onlinePhase() !== "live") return normal(dt, ...args);
        const q = tape[Math.min(i++, tape.length - 1)];
        return { steer: q.steer / 32767, throttle: q.throttle / 65535, brake: q.brake / 65535,
          shiftUp: !!(q.flags & 2), shiftDown: !!(q.flags & 4), onlineAids: q.flags & ~31, onlineSteer: q.steer / 32767, source: "keyboard" };
      };
    }, tapes[seat]);
    await page.locator("#onlineReady").click();
  });
  // Only profile the race. Keep the pairing codes and all lobby activity out
  // of the capture. Measure release pacing separately without the sampler.
  let cdp;
  if (values["cpu-profile"]) {
    cdp = await pages[0].context().newCDPSession(pages[0]);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
    await cdp.send("Profiler.start");
  }
  if (rematch) {
    // Do not mistake the previous confirmed result for a second finish
    // while the two browsers are still preparing the fresh grid.
    await both(page => page.waitForFunction(() => {
      const phase = window.__sttr.onlinePhase();
      if (phase === "void") throw Error("Could not start the rematch");
      return phase === "lights" || phase === "live";
    }, null, { timeout: 60000 }));
  }
  if (values.three) {
    for (const lap of [1, 2, 3]) {
      await both(page => page.waitForFunction(n => {
        const phase = window.__sttr.onlinePhase();
        if (phase === "done" || phase === "void") throw Error("Race ended before lap " + n);
        const gap = document.getElementById("onlineGap");
        return phase === "live" && gap.offsetWidth && gap.textContent === "Lap " + n + "/3";
      }, lap, { timeout: 150000 }));
      // Avoid a screenshot readback during live verification. Both
      // browsers must keep processing controls at normal deadlines.
      console.log("PASS  Both drivers on lap", lap);
    }
  }
  await both(page => page.waitForFunction(() => ["done", "void"].includes(window.__sttr.onlinePhase()),
    null, { timeout: 200000 }));
  if (cdp) {
    const { profile } = await cdp.send("Profiler.stop");
    await cdp.detach();
    await writeFile(join(values.out, "host.cpuprofile"), JSON.stringify(profile));
  }
  const final = await both(page => page.evaluate(() => window.__sttr.online()));
  for (const r of final) {
    assert.equal(r.phase, "done");
    assert.equal(r.stamp, world.stamp());
  }
  // Hash the actual RGBA8 texture used by the road material. With the
  // same surface, both seats must leave the same marks, even after a stall.
  const maps = await both(page => page.evaluate(async () => {
    const data = window.__sttr.aiRace.track.trackEvoTex.image.data;
    const digest = await crypto.subtle.digest("SHA-256", data);
    const totals = [0,0,0,0];
    data.forEach((v, i) => { totals[i%4] += v; });
    return { digest: [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, "0")).join(""), totals };
  }));
  assert.deepEqual(maps[0], maps[1], "the two drivers see different tyre marks");
  assert.ok(maps[0].totals[0] > 0, "the race deposited no rubber");
  console.log("Road at the flag", maps[0]);
  const winner = world.result.winner;
  if (winner >= 2) {
    for (const p of pages) assert.equal((await p.locator("#onlineVerdict").innerText()).toLowerCase(), "ai " + (winner - 1) + " wins");
  } else {
    const page = pages[winner];
    if (world.result.reason === "Finish") {
      await page.locator("#finishFilm").waitFor({ state: "visible" });
      assert.equal(await pages[1 - winner].locator("#finishFilm").isVisible(), false);
      assert.equal(await page.locator("#onlineRoom").isVisible(), false);
      await page.locator("#toPits").click();
      await page.locator("#toPits").waitFor({ state: "hidden" });
      await picture(page, rematch ? "winner-again" : "winner");
      await page.locator("#toResults").click();
      assert.equal(await page.evaluate(() => window.__sttr.online().stamp), world.stamp());
    }
    await page.locator("#onlineVerdict").waitFor({ state: "visible" });
    assert.equal((await page.locator("#onlineVerdict").innerText()).toLowerCase(), "you win");
    const minis = page.locator("#sectors .miniSec");
    assert.ok(await minis.count() > 0);
    assert.match(await minis.last().getAttribute("class"), /\b(done|faster|slower)\b/, "the line closes the final split");
    assert.equal(await page.locator("#sectors .miniSec.current").count(), 0);
  }
  if (values.profile) {
    const results = await both(p => p.evaluate(() => window.__sttr.drivePerformance()));
    for (const [i, report] of results.entries()) {
      assert.ok(report.frames > 0 && report.mode === (values.grid ? "mixed" : "online"));
      const c = report.controls;
      assert.ok(c.groups > 300 && c.groups <= c.totalGroups && c.totalGroups <= Math.ceil(final[i].tick / 10));
      assert.ok(c.sampleLateMs.p50 >= 0 && c.dueToPhysicsMs.p95 >= c.sampleToPhysicsMs.p95);
      assert.ok(c.sampleToSubmitMs.p95 >= c.sampleToPhysicsMs.p95);
      await writeFile(join(values.out, i ? "guest.json" : "host.json"), JSON.stringify(report, null, 2));
    }
    const sampling = await both(p => p.evaluate(() => {
      const ms = window.sampleLag.sort((a,b) => a - b);
      const percentile = p => +ms[Math.ceil(ms.length * p) - 1].toFixed(2);
      return { count: ms.length, min: ms[0], p50: percentile(.5), p95: percentile(.95), max: percentile(1) };
    }));
    const links = final.map(({ tick, rtt, delay, stalls, worstWait, reserve }, i) => {
      assert.ok(sampling[i].count >= Math.ceil(tick / 10) && sampling[i].min >= -0.001, "invalid input deadline");
      return { tick, rtt, delay, stalls, worstWait, reserve, sampleLagMs: sampling[i] };
    });
    if (values.timing) await both(async (page, i) => {
      const trace = await page.evaluate(() => window.raceTiming);
      const link = links[i];
      assert.equal(trace.reads.length, Math.ceil(link.tick / 10));
      assert.equal(trace.waits.length, link.stalls);
      assert.equal(trace.delay, link.delay);
      const ms = trace.reads.map(([time, tick]) => time - tick * 2.5).sort((a, b) => a - b);
      const at = p => +ms[Math.ceil(ms.length * p) - 1].toFixed(2);
      link.appliedMs = { p50: at(.5), p95: at(.95), p99: at(.99), max: at(1) };
      link.heldFrames = trace.step.filter(([, tick], j, steps) => tick && tick === steps[j - 1]?.[1]).length;
      await writeFile(join(values.out, i ? "b-timing.json" : "a-timing.json"), JSON.stringify(trace));
    });
    await writeFile(join(values.out, "links.json"), JSON.stringify(links, null, 2));
    const host = results[0];
    assert.deepEqual([host.width, host.height, host.targetFps], [1920, 1080, 60]);
    assert.ok(host.enoughData, "host drive too short to evaluate");
    if (values["both-hd"]) {
      const guest = results[1];
      assert.deepEqual([guest.width, guest.height, guest.targetFps], [1920, 1080, 60]);
      assert.ok(guest.enoughData, "guest drive too short to evaluate");
    }
  }
  await picture(pages[0], rematch ? "rematch-finish" : "finish");
  console.log("PASS  Complete Club", rematch ? "rematch" : "race", "through WebRTC matches offline ticks, winner and all car hashes", world.result);
  if (values.three) {
    assert.ok(crossings.length >= 2);
    await both(async (page, i) => {
      await page.locator("#onlineReview").click();
      await page.locator("#onlineInspector").waitFor({ state: "visible", timeout: 120000 });
      const markers = page.locator("#onlineIncident");
      const recorded = await markers.evaluate(el => [...el.options].filter(o => / · Lap [23] · /.test(o.text)).map(o => ({
        tick: +o.value, label: o.text.split(" · ").slice(1).join(" · "),
      })));
      assert.deepEqual(recorded, crossings.map(({ tick, lap, seat }) => ({
        tick, label: "Lap " + lap + " · " + ["Host", "Guest", "AI 1", "AI 2"][seat],
      })));
      const start = crossings.find(c => c.lap === 3 && c.seat === i);
      await markers.selectOption(String(start.tick));
      await page.waitForFunction(tick => document.getElementById("onlineFrame").textContent.startsWith("Tick " + tick + " "), start.tick);
      await picture(page, (rematch ? "rematch-" : "") + "review-lap-3-" + i);
      await page.locator("#onlineReviewExit").click();
      await page.locator("#onlineRoom[open]").waitFor();
      assert.equal(await page.evaluate(() => window.__sttr.online().stamp), world.stamp());
    });
    console.log("PASS  Both WebRTC replays match the reference lap markers, including the final lap", crossings);
  }
}

const practice = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)),
  "--port", "0", "--dir", values.dir, ...(values.lap ? [] : ["--visitor"])], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: practice.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio", "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  if (values.relay) {
    const { initialize, serve, tickets } = await import("./duel-relay.mjs");
    temp = mkdtempSync(join(tmpdir(), "apex-relay-smoke-"));
    const state = join(temp, "private");
    initialize(state, "https://game.example", 1);
    relay = await serve(state, 0);
    credentials = tickets(state);
  }
  browser = await chromium.launch({ channel: "chrome", args });
  await Promise.all([0, 1].map(i => open(browser, url, i)));
  const [host, guest] = pages;
  await picture(host, "grid");
  await both(async page => {
    await page.locator("#onlineTab").click();
    await page.locator("#onlineRoom[open]").waitFor();
    await page.locator("#onlineStun").uncheck();
  });
  if (values.grid || values.three) {
    if (values.grid) await host.locator("#onlineBots").check();
    if (values.three) await host.locator("#onlineThree").check();
    await picture(host, "host-setup");
  }
  if (relay) {
    await both(async (page, i) => {
      await page.locator("#onlineRelay summary").click();
      await page.locator("#onlineTicket").fill(i ? credentials.guest : credentials.host);
      await page.locator("#onlineConnectRelay").click();
    });
  } else {
    await host.locator("#onlineCreate").click();
    await passCode(host, guest);
    await picture(host, "invitation");
    await guest.locator("#onlineJoin").click();
    await passCode(guest, host);
    await host.locator("#onlineAccept").click();
  }
  await both(page => page.locator("#onlineReady").waitFor({ state: "visible" }));
  await both(async page => assert.equal(await page.locator("#onlineDistance").innerText(), values.three ? "3 laps" : "1 lap"));
  if (values.grid) {
    await both(page => page.locator("#onlineBotRow").waitFor({ state: "visible" }));
    await guest.waitForFunction(() => document.getElementById("onlineQuality").textContent.includes("ms peak"));
  }
  await picture(guest, "paired");
  if (values.lap) {
    await completeLap();
    if (values.rematch) {
      await both(async page => {
        assert.equal((await page.locator("#onlineReady").innerText()).toLowerCase(), "rematch");
        assert.equal(await page.locator("#onlineDistance").innerText(), values.three ? "3 laps" : "1 lap");
      });
      await completeLap(true);
    }
    assert.deepEqual(errors, []);
  } else {
    await run(0, "first");
    await run(1, "rematch");
    if (delay) {
      await both(page => page.locator("#onlineReady").click());
      await both(page => page.waitForFunction(() => window.__sttr.online()?.phase === "lights"));
      await both(page => page.keyboard.down("w"));
      await both(page => page.waitForFunction(() => window.__sttr.online().tick >= 1050 && window.__sttr.info().speed > 12));
      await picture(host, "side-by-side");
      await both(page => page.keyboard.up("w"));
      await guest.close();
      await host.waitForFunction(() => window.__sttr.online()?.phase === "void");
      assert.ok(await host.locator("#onlineVerdict").isHidden(), "a disconnect awarded a result");
    }
    await host.locator("#onlineLeave").click();
    await host.waitForFunction(() => !document.querySelector("#onlineRoom").open && !window.__sttr.info().started);
    assert.ok(await host.locator("#proxRadar").isHidden() && await host.locator("#onlineInterval").isHidden(),
      "race warnings remained after leaving the grid");
    if (!delay) {
      await guest.locator("#onlineReady").waitFor({ state: "hidden" });
      assert.equal((await guest.locator("#onlineVerdict").innerText()).toLowerCase(), "you win");
    }
    await host.locator("#drive").click();
    await host.keyboard.down("w");
    await host.waitForFunction(() => window.__sttr.online() === null && window.__sttr.info().speed > 2);
    await host.keyboard.up("w");
    assert.deepEqual(errors, []);
    console.log("PASS  Two 3D drivers, start, controls, results, rematch, disconnect and solo recovery. Added one-way delay (ms)", delay);
  }
} catch (err) {
  await Promise.allSettled(pages.map(async (page, i) => {
    if (page.isClosed()) return;
    console.error("Driver", i + 1, redact(JSON.stringify(await snapshot(page))));
    await picture(page, "failure-" + (i + 1));
  }));
  console.error(redact(err.stack ?? err), errors.slice(0, 6));
  process.exitCode = 1;
} finally {
  practice.kill();
  await browser?.close();
  await relay?.close();
  if (temp && temp.startsWith(join(tmpdir(), "apex-relay-smoke-"))) rmSync(temp, { recursive: true, force: true });
}
