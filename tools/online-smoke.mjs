#!/usr/bin/env node
// Two independent 3D clients, their normal controls and the real RTC data channel.
// node tools/online-smoke.mjs [--dir dist] [--out path/to/screenshots] [--delay 35] [--lap] [--relay]
// Requires Chrome and tools' Playwright dependency. Queue this GPU job on the shared PC.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({ options: {
  lap: { type: "boolean" }, relay: { type: "boolean" },
  dir: { type: "string", default: "public" }, out: { type: "string" }, delay: { type: "string", default: "0" },
} });
assert.ok(["public", "dist"].includes(values.dir));
const delay = Number(values.delay);
assert.ok(Number.isFinite(delay) && delay >= 0 && delay <= 150);
if (values.out) mkdirSync(values.out, { recursive: true });

assert.ok(!values.relay || (!delay && !values.lap), "test the relay separately");
let relay, temp, credentials;
const errors = [], pages = [];
const both = fn => Promise.all(pages.map(fn));
const redact = text => String(text).replace(/APEX1\.[IR]\.[^\s"']+/g, "<private code>");
const picture = async (page, name) => {
  if (values.out) await page.screenshot({
    path: join(values.out, name + ".png"), timeout: 15000,
    mask: [page.locator("#onlineIn:visible, #onlineOut:visible, #onlineTicket:visible")], maskColor: "#223541",
  });
};

async function open(browser, url, seat) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 640 }, serviceWorkers: "block" });
  const fail = message => errors.push("Driver " + (seat + 1) + " " + redact(message).slice(0, 240));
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
      speed: info?.speed, started: info?.started, countdown: info?.countdownMs,
      status: document.querySelector("#onlineStatus")?.textContent,
      verdict: document.querySelector("#onlineVerdict")?.textContent };
  });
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
  await leader.waitForFunction(() => window.__sttr.info().speed > 10 && window.__sttr.online().tick >= 800);
  await leader.keyboard.up("w");
  const states = await both(snapshot);
  assert.deepEqual(states.map(s => s.seat).sort(), [0, 1]);
  assert.ok(states.every(s => s.phase === "live" && s.tick > 400), "a simulation stopped");
  assert.ok(states[driver].speed > 10 && states[1 - driver].speed < 2, "controls crossed between cars");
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
  console.log(label, { matched: shared.length, ticks: states.map(s => s.tick), kmh: states.map(s => Math.round(s.speed * 3.6)), verdicts });
}

// Reproduce a complete Club lap through both live network connections.
// Feed the loopback-only input hook the controls of a clean reference drive.
// Even the finish time and both car hashes must match the offline simulation.
async function completeLap() {
  const { club, create, pilot } = await import("../worker/test/online-club.js");
  const world = await create(), tapes = [[], []];
  const drive = [pilot(club, world.sims[0], 0), pilot(club, world.sims[1], 1100)];
  while (!world.result) {
    const pair = drive.map((fn, i) => fn(world.states[i]));
    pair.forEach((q, i) => tapes[i].push(q));
    for (let t = 0; t < 10 && !world.result; t++) world.step(pair);
  }
  assert.equal(world.result.reason, "Finish");
  await both(async (page, seat) => {
    await page.evaluate(tape => {
      const { input, online } = window.__sttr;
      let i = 0;
      const normal = input.sample.bind(input);
      input.sample = (dt, ...args) => {
        if (dt !== .025 || online()?.phase !== "live") return normal(dt, ...args);
        const q = tape[Math.min(i++, tape.length - 1)];
        return { steer: q.steer / 32767, throttle: q.throttle / 65535, brake: q.brake / 65535,
          shiftUp: !!(q.flags & 2), shiftDown: !!(q.flags & 4), source: "keyboard" };
      };
    }, tapes[seat]);
    await page.locator("#onlineReady").click();
  });
  await both(page => page.waitForFunction(() => ["done", "void"].includes(window.__sttr.online()?.phase),
    null, { timeout: 200000 }));
  const final = await both(page => page.evaluate(() => window.__sttr.online()));
  for (const r of final) {
    assert.equal(r.phase, "done");
    assert.equal(r.stamp, world.stamp());
  }
  assert.equal((await pages[world.result.winner].locator("#onlineVerdict").innerText()).toLowerCase(), "you win");
  await picture(pages[0], "finish");
  console.log("PASS  Complete Club race through WebRTC matches offline ticks, winner and both hashes", world.result);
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
  await picture(guest, "paired");
  if (values.lap) {
    await completeLap();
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
