#!/usr/bin/env node
// Exercise the live browser as the eighth driver, looking up the grid at
// seven loopback WebSocket peers. Pause and restore one before a rematch.
import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { checkWebGL } from "./practice-webgl.mjs";
import { localRooms } from "./local-room-runtime.mjs";
import { encodeClientInput, decodeSealedGroup, randomRoomCode } from "../worker/public/js/online-room-protocol.js";
import { RETIRE } from "../worker/public/js/online-pedals.js";
import { WORLD_LAYOUT_VERSION, fnv1a64 } from "../worker/public/js/world-colliders.js";

const out = process.argv[2];
const pinnedDisconnect = process.argv[3] === "pinned";
const delayedCloseMs = pinnedDisconnect ? 0 : Number(process.argv[3] ?? 0);
assert.ok([0, 200, 600].includes(delayedCloseMs));
assert.ok(out, "Pass an output directory");
mkdirSync(out, { recursive: true });
const env = await localRooms(), peers = [], code = randomRoomCode();
let silent = false, retire = false;
const park = { throttle: 0, brake: 65535, flags: 0, steer: 0 };
const stop = { throttle: 0, brake: 0, flags: RETIRE, steer: 0 };
async function add(event, seat) {
  const ws = new WebSocket(env.ws + "/api/room/" + code);
  peers.push(ws);
  const opened = Promise.withResolvers();
  ws.on("error", opened.reject);
  ws.on("open", () => ws.send(JSON.stringify({ t: seat === 0 ? "create" : "join", event, name: "Racer " + (seat+1) })));
  ws.on("message", (data, binary) => {
    if (ws.readyState !== 1) return;
    if (binary) {
      const g = decodeSealedGroup(new Uint8Array(data)).group;
      if (!silent || seat !== 5) ws.send(encodeClientInput(g + 2, retire ? stop : park));
    } else {
      const m = JSON.parse(data);
      if (m.t === "requests") for (const { id } of m.drivers) ws.send(JSON.stringify({ t: "admit", id, allow: true }));
      if (m.t === "welcome") opened.resolve(m.seat);
      if (m.t === "err") opened.reject(Error(m.msg));
      if (m.t === "start") for (let g = 0; g <= 1; ++g) ws.send(encodeClientInput(g,park));
    }
  });
  const timer = setTimeout(() => opened.reject(Error("Welcome timeout")),5000);
  try { assert.equal(await opened.promise, seat); } finally { clearTimeout(timer); }
}

try {
  await checkWebGL(["gp"], async page => {
    const hash = fnv1a64(readFileSync("assets/tracks/gp/track.bin")).toString(16).padStart(16,"0");
    const build = await page.evaluate(async () => (await import("/js/sim.js")).Sim.build);
    const event = hash + "-" + build + "-w" + WORLD_LAYOUT_VERSION;
    const shot = name => page.screenshot({ path: join(out, name + ".jpg"), quality: 94 });
    const button = id => page.locator("#online" + id);
    async function wait(fn) {
      try { await page.waitForFunction(fn, null, { timeout: 35000 }); }
      catch (e) {
        console.log("Room state", await page.evaluate(() => [__sttr.onlinePhase(),__sttr.online()?.tick,
          document.getElementById("onlineStatus").textContent.replace(/[2-9A-HJ-NP-Z]{6}/g,"[room]")]));
        await shot("failed");
        throw e;
      }
    }
    for (let seat = 0; seat < 7; ++seat) await add(event,seat);
    await button("Tab").click();
    await button("Multi").locator("summary").click();
    await button("DriverName").fill("Driver eight");
    await button("RoomCode").fill(code);
    await button("RoomJoin").click();
    await wait(() => __sttr.onlinePhase() === "lobby" && __sttr.online().cars === 8);
    console.log("Joined lobby");
    await shot("lobby");
    async function green() {
      await button("Ready").click();
      peers.forEach(ws => ws.send(JSON.stringify({ t: "ready", on: true })));
      await wait(() => __sttr.onlinePhase() === "live" && __sttr.online().tick > 200);
      const s = await page.evaluate(() => __sttr.online());
      assert.equal(s.seat,7);
      assert.ok(s.peerVisible && s.isMulti && s.cars === 8);
      console.log("8 on track", s.tick);
    }
    await green();
    await page.evaluate(() => __sttr.setCamera("chase"));
    await shot("field");
    silent = true;
    await wait(() => __sttr.online().ghostedMask & 32);
    await wait(() => document.getElementById("onlinePing").textContent.includes("ghost"));
    await page.waitForTimeout(340);
    await shot("ghost");
    silent = false;
    await wait(() => !__sttr.online().ghostedMask);
    await page.waitForTimeout(200);
    await shot("solid");
    retire = true;
    await wait(() => __sttr.onlinePhase() === "done");
    await button("Ready").waitFor({state:"visible"});
    await shot("results");
    assert.equal(await button("Files").isVisible(), false);
    assert.equal(await button("Seats").locator(".netSeatRow").count(),8);
    assert.equal(await button("Seats").locator(".is-you .netSeatPos").textContent(),"P1");
    assert.equal(await button("Seats").locator(".is-out").count(),7);
    retire = false;
    peers[0].send(JSON.stringify({ t: "rematch" }));
    await wait(() => __sttr.onlinePhase() === "lobby");
    assert.equal(await button("Seats").locator(".is-you .netSeatPos").textContent(),"P1");
    await button("Ready").click();
    assert.equal(await button("Seats").locator(".netSeatPos").count(),0);
    await green();
    await shot("rematch");
    assert.equal(await page.evaluate(() => __sttr.info().ranked),false);
    console.log("PASS lobby, eight-car grid, ghost and recovery, winner and rematch");

    // The host departs while the last seat is retired. Hold the final
    // messages in order until the new grid is already on three laps.
    const retired = Promise.withResolvers(), lastSeatOut = Promise.withResolvers();
    let regrid = true;
    peers[1].on("message", (data, binary) => {
      if (binary) {
        const packet = decodeSealedGroup(new Uint8Array(data));
        if (packet.inputs[7]?.flags === RETIRE) retired.resolve();
        if (packet.count === 7 && packet.inputs[6].flags === RETIRE) lastSeatOut.resolve();
      } else if (JSON.parse(data).t === "end" && regrid) {
        regrid = false;
        peers[1].send(JSON.stringify({ t: "rematch" }));
        peers[1].send(JSON.stringify({ t: "laps", laps: 3 }));
      }
    });
    await button("Retire").click();
    const timeout = setTimeout(() => retired.reject(Error("Retirement timeout")), 10000);
    try { await retired.promise; } finally { clearTimeout(timeout); }
    await page.evaluate(() => { window.held = []; });
    peers[0].close(1000);
    await wait(() => held.some(data => typeof data === "string" && JSON.parse(data).seats?.[0].connected === false));
    retire = true;
    await wait(() => held.some(data => typeof data === "string" && JSON.parse(data).laps === 3));
    retire = false;
    const rapidStart = delayedCloseMs === 200;
    if (rapidStart) {
      // Include the next countdown and controls in the same task as the
      // delayed flag. The first sealed group must reach the new world.
      peers[1].send(JSON.stringify({ t: "start" }));
      await wait(() => {
        const index = held.findIndex(m => typeof m === "string" && JSON.parse(m).t === "start");
        return index >= 0 && held.slice(index + 1).some(m => typeof m !== "string");
      });
      await page.evaluate(() => window.deliver());
    } else {
      await page.evaluate(() => window.deliver());
      await wait(() => __sttr.onlinePhase() === "lobby" && __sttr.online().cars === 7);
      assert.equal(await button("Seats").locator(".netSeatRow").count(), 8);
      assert.equal(await button("Seats").locator(".is-you .netSeatName").textContent(), "Driver eight");
      assert.equal(await button("Seats").locator(".is-you .netSeatPos").textContent(), "OUT");
      const ownRow = button("Seats").locator(".is-you");
      assert.equal(await ownRow.evaluate(el => getComputedStyle(el).opacity), "1");
      assert.match(await ownRow.locator(".netSeatTag").last().textContent(), /^\d+%$/);
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await shot("retired-phone");
      assert.ok(await ownRow.evaluate(el => el.scrollWidth <= el.clientWidth));
      await page.setViewportSize(size);
      await shot("retired");
      assert.equal(await button("Files").isVisible(), false);
      await button("Ready").click();
      assert.equal(await button("Seats").locator(".netSeatRow").count(), 7);
      assert.equal(await button("Seats").locator(".netSeatPos").count(), 0);
      assert.equal(await page.evaluate(() => __sttr.online().seat), 6);
      peers[1].send(JSON.stringify({ t: "start" }));
    }
    await wait(() => __sttr.onlinePhase() === "live" && __sttr.online().tick > 200);
    assert.equal(await page.evaluate(() => __sttr.online().cars), 7);
    assert.equal(await page.evaluate(() => __sttr.online().seat), 6);
    console.log(rapidStart ? "PASS rapid restart from eighth to seventh seat in the same batch as the flag"
                           : "PASS retired driver sees original eight rows, then rejoins seven on a new grid");
    if (delayedCloseMs) {
      await button("Retire").click();
      const timer = setTimeout(() => lastSeatOut.reject(Error("Last seat not retired")), 10000);
      try { await lastSeatOut.promise; } finally { clearTimeout(timer); }
      await page.evaluate(() => { window.held = []; });
      retire = true;
      await wait(() => held.some(data => typeof data === "string" && JSON.parse(data).t === "end"));
      await page.evaluate(async ms => {
        window.parked = [];
        window.deliver();
        if (__sttr.onlinePhase() !== "live") throw Error("Need a pending finish");
        const socket = window.roomSocket;
        await new Promise(resolve => {
          socket.addEventListener("close", resolve, { once: true });
          socket.close(1000);
        });
        await new Promise(resolve => setTimeout(resolve, ms));
        if (socket !== window.roomSocket) throw Error("Reconnected a finished race");
        const frames = window.parked;
        window.parked = null;
        for (const fn of frames) requestAnimationFrame(fn);
      }, delayedCloseMs);
      await wait(() => __sttr.onlinePhase() === "done");
      console.log("PASS disconnect before the last paint", delayedCloseMs);
    } else {
      retire = true;
      await wait(() => __sttr.onlinePhase() === "done");
      await button("Ready").waitFor({state:"visible"});
      if (pinnedDisconnect) {
        peers[1].send(JSON.stringify({ t: "rematch" }));
        await wait(() => __sttr.onlinePhase() === "lobby");
        assert.equal(await button("Seats").locator(".is-you .netSeatPos").textContent(), "P1");
      }
      await page.evaluate(() => window.roomSocket.close(1000));
    }
    await button("Ready").waitFor({state:"hidden", timeout: 4000});
    if (pinnedDisconnect) console.log("PASS result visible after another driver opens the next grid and the room disconnects");
    assert.match(await button("Status").textContent(), /disconnected/i);
    assert.equal(await button("Seats").locator(".is-you .netSeatPos").textContent(), delayedCloseMs ? "OUT" : "P1");
    await shot("closed");
    await button("Leave").click();
    await button("Tab").click();
    assert.equal(await button("Import").isVisible(), true);
    console.log("PASS result preserved after a room disconnect with no dead rematch button");
  }, page => page.addInitScript(ws => {
    window.apexRoomUrl = ws;
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = fn => raf(t => window.parked ? window.parked.push(fn) : fn(t));
    window.deliver = () => {
      const batch = window.held;
      window.held = null;
      for (const data of batch) window.roomSocket.onmessage({ data });
    };
    // Delay delivery only in this local test, keeping the real hub and
    // browser clients running. Replay the batch inside a single JS task.
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        if (!this.url.startsWith(ws + "/api/room/")) return;
        window.roomSocket = this;
        this.addEventListener("message", e => {
          if (!window.held) return;
          e.stopImmediatePropagation();
          window.held.push(e.data);
        });
      }
    };
  }, env.ws));
} finally {
  for (const peer of peers) peer.terminate();
  await env.close();
}
