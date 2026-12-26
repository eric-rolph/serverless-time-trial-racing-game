#!/usr/bin/env node
// Two independent browser processes, actual WebRTC, no 3D renderer. The
// browser only receives local game modules, a circuit and a WASM kernel.
// This complements online-smoke.mjs. Queue on the shared workstation.
// node tools/online-browsers.mjs [--host chrome] [--guest firefox] [--grid] [--lap]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chromium, firefox } from "playwright";
import { club, create, pilot } from "../worker/test/online-club.js";
import { ABS, TC, RETIRE } from "../worker/public/js/online-pedals.js";
import { OnlineWorld } from "../worker/public/js/online-world.js";

const {values} = parseArgs({options: {
  host: {type:"string", default:"chrome"}, guest: {type:"string", default:"firefox"},
  grid: {type:"boolean"}, lap: {type:"boolean"},
}});
const cars = values.grid ? 4 : 2;
const origin = "http://127.0.0.1:31351";
const first = await create();
const reference = cars === 4 ? new OnlineWorld([...first.sims, ...(await create()).sims], club) : first;
const scripts = [[], []], drivers = [0, 1].map(i => pilot(club, reference.sims[i], i * 1100));
while (!reference.result && (values.lap || reference.tick < 1600)) {
  const pair = drivers.map((drive, i) => {
    const q = drive(reference.states[i]);
    q.flags |= TC | ABS;
    scripts[i].push(q);
    return q;
  });
  for (let i = 0; i < 10 && !reference.result; i++) reference.step(pair);
}
if (values.lap) assert.equal(reference.result?.reason, "Finish");
else scripts[1].push({steer:0, throttle:0, brake:0, flags:RETIRE});
const expected = reference.result ?? {winner:0, reason:"Retirement", tick:1600};
const engines = [], pages = [], faults = [];
async function open(name, seat) {
  assert.ok(["chrome", "msedge", "firefox"].includes(name));
  const engine = name === "firefox" ? await firefox.launch({firefoxUserPrefs:{
    "webgl.disabled":true, "layers.acceleration.disabled":true, "gfx.webrender.software":true,
  }}) : await chromium.launch({channel:name, args:["--disable-gpu", "--mute-audio", "--disable-background-timer-throttling"]});
  engines.push(engine);
  const page = await engine.newPage({serviceWorkers:"block"});
  pages.push(page);
  page.on("pageerror", error => faults.push([name, error.name]));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
    if (path === "/") return route.fulfill({contentType:"text/html", body:"<!doctype html><title>Local race transport check</title>"});
    if (path === "/favicon.ico") return route.fulfill({status:204});
    if (path === "/data/rivals.json" || /^\/textures\/[\w-]+\.webp$/.test(path)) {
      return route.fulfill({body:await readFile(new URL("../worker/public" + path, import.meta.url)),
        contentType:path.endsWith(".json") ? "application/json" : "image/webp"});
    }
    const file = path === "/sim.wasm" ? "../assets/practice/ar01.wasm" :
      path === "/club.bin" ? "../assets/tracks/club/track.bin" :
      /^\/(?:js|vendor)\/[a-zA-Z0-9_.-]+\.js$/.test(path) ? "../worker/public" + path : null;
    if (!file) { faults.push([name, "unexpected path", path.slice(0,100)]); return route.abort(); }
    return route.fulfill({body:await readFile(new URL(file, import.meta.url)), contentType:path.endsWith(".js") ? "text/javascript" : "application/octet-stream"});
  });
  await page.goto(origin);
  await page.evaluate(async ({cars, seat, script}) => {
    const {OnlineLink} = await import("/js/online-link.js");
    const {OnlineRace} = await import("/js/online-race.js");
    const {OnlineWorld} = await import("/js/online-world.js");
    const {OnlineTape, replayReview} = await import("/js/online-review.js");
    const {Sim} = await import("/js/sim.js");
    const {parseTrackBytes, buildWorldColliders} = await import("/js/world-colliders.js");
    const module = await WebAssembly.compile(await (await fetch("/sim.wasm")).arrayBuffer());
    const track = parseTrackBytes(new Uint8Array(await (await fetch("/club.bin")).arrayBuffer()));
    const barriers = buildWorldColliders(track);
    async function grid() {
      const sims = await Promise.all(Array.from({length:cars}, () => Sim.instantiate(module)));
      for (const sim of sims) { sim.loadTrack(track.bytes); sim.registerColliders(barriers); }
      return new OnlineWorld(sims, track);
    }
    const world = await grid();
    let i = 0;
    const state = window.test = {phase:"link", tick:0, error:null};
    const race = new OnlineRace({event:"browser-club", cars, seat,
      send: packet => link.send(packet),
      sample: () => script[Math.min(i++, script.length - 1)],
      change: r => {
        state.phase = r.phase;
        if (r.phase === "lights") r.tape = new OnlineTape(r);
        if (r.phase === "void") state.error = r.error;
      }});
    const link = state.link = new OnlineLink({
      stun:false, onOpen: () => race.open(), onMessage: p => race.receive(p),
      onClose: error => { if (race.phase !== "done") state.error = error; },
    });
    state.ready = () => {
      race.ready(world);
      function tick() {
        race.pump();
        while (race.step()) { /* all verified ticks due in this frame */ }
        state.tick = world.tick;
        if (!state.marked && world.tick >= 450 && race.phase === "live") state.marked = race.tape.mark();
        if (!state.error && race.phase !== "done") requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    };
    state.summary = async () => {
      if (state.error) return {phase:race.phase, tick:world.tick, error:state.error};
      const log = race.tape.finish(race), playback = await replayReview(log, await grid());
      const marked = playback.incidents.find(x => x.kind === "Marked");
      return {phase:race.phase, result:race.result, stamp:log.stamp, checksum:log.checksum, v:log.v,
        replayed: !!marked && !!playback.pedalsAt(marked.tick), stalls:race.stalls, rtt:race.rtt};
    };
  }, {cars, seat, script:scripts[seat]});
  console.log(name, engine.version(), "ready");
}
async function until(phase, timeout) {
  await Promise.all(pages.map(p => p.waitForFunction(goal => window.test.phase === goal || !!window.test.error, phase, {timeout})));
  const states = await Promise.all(pages.map(p => p.evaluate(() => [window.test.phase, window.test.tick, window.test.error])));
  for (const [current, tick, error] of states) assert.ok(!error && current === phase, JSON.stringify([current, tick, error]));
}
try {
  await open(values.host, 0);
  await open(values.guest, 1);
  // Exchange codes in memory only. Neither SDP, addresses nor nonces are logged.
  const invite = await pages[0].evaluate(() => window.test.link.invite());
  const answer = await pages[1].evaluate(code => window.test.link.join(code), invite);
  await pages[0].evaluate(code => window.test.link.accept(code), answer);
  await until("lobby", 35000);
  await Promise.all(pages.map(p => p.evaluate(() => window.test.ready())));
  await until("done", values.lap ? 200000 : 20000);
  const results = await Promise.all(pages.map(p => p.evaluate(() => window.test.summary())));
  assert.deepEqual([...new Set(faults.map(row => row.join(" ")))].slice(0,5), []);
  for (const r of results) {
    assert.equal(r.phase, "done");
    assert.deepEqual(r.result, expected);
    assert.equal(r.stamp, reference.stamp());
    assert.ok(r.replayed);
  }
  assert.equal(results[0].checksum, results[1].checksum);
  console.log("PASS", cars, "cars, matching peer states, offline reference and replay", expected, "waits", results.map(x => x.stalls));
} finally {
  await Promise.allSettled(engines.map(b => b.close()));
}
