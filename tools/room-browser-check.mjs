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
  }, page => page.addInitScript(ws => { window.apexRoomUrl = ws; }, env.ws));
} finally {
  for (const peer of peers) peer.terminate();
  await env.close();
}
