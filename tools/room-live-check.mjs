#!/usr/bin/env node
// Local workerd + real WebSockets and SQLite-backed Durable Object. Each
// client receives its own delayed packet stream. Re-run each sealed stream
// through its own WASM grid, off the wall clock so hosts of any speed work.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { localRooms } from "./local-room-runtime.mjs";
import { Sim } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout } from "../worker/public/js/world-colliders.js";
import { OnlineWorld } from "../worker/public/js/online-world.js";
import { OnlineMultiRace, roomClassification } from "../worker/public/js/online-multi.js";
import { OnlineMultiRollback } from "../worker/public/js/online-rollback.js";
import { MULTI_REVISION } from "../worker/public/js/online-format.js";
import { RETIRE } from "../worker/public/js/online-pedals.js";
import { encodeClientInput, decodeSealedGroup, randomRoomCode } from "../worker/public/js/online-room-protocol.js";

const rtts = [20,48,65,90,120,155,210,250];
const count = rtts.length, disconnect = 6, retireAt = 164;
const code = randomRoomCode();
const trackName = process.argv[3] ?? "gp";
const data = new Uint8Array(readFileSync("assets/tracks/" + trackName + "/track.bin"));
const module = new WebAssembly.Module(readFileSync("assets/practice/ar01.wasm"));
const track = parseTrack(data.buffer);
const layout = buildWorldLayout(data), lane = layout.pitLane;

async function makeWorld() {
  const sims = await Promise.all(rtts.map(async () => {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(data, false);
    sim.registerColliders(layout.worldColliders);
    return sim;
  }));
  const world = new OnlineWorld(sims, track, MULTI_REVISION, lane);
  // Stage an unranked test grid at the marked service bay and in the
  // passing lane. No transforms are sent to the server.
  function park(seat, along, z) {
    const x = lane.base[0] + lane.th0[0]*along + lane.fwdOut[0]*z;
    const y = lane.base[2] + lane.th0[2]*along + lane.fwdOut[2]*z;
    sims[seat].setGridPose(x, layout.sampleGroundHeight(x,y) + .9, y, lane.yaw);
    world.states[seat] = sims[seat].state();
  }
  park(0, lane.playerBox.along, lane.boxZ);
  park(1, lane.playerBox.along - 19, lane.laneZ);
  return world;
}
function command(seat, group) {
  const retire = seat !== 0 && group >= retireAt;
  const gas = !retire && (seat === 0 || seat === 1 && group < 101);
  return { throttle: gas ? 65535 : 0, brake: gas || retire ? 0 : 65535, steer: 0, flags: retire ? RETIRE : 0 };
}

const host = await localRooms();
const sockets = new Set(), timers = new Set();
const messages = [], frames = rtts.map(() => new Map()), errors = [];
const deadline = (promise, ms, label) => {
  let timer;
  return Promise.race([promise, new Promise((_,fail) => {
    timer = setTimeout(() => fail(Error("Timeout: " + label)), ms);
  })]).finally(() => clearTimeout(timer));
};
const schedule = (fn, ms) => {
  const timer = setTimeout(() => { timers.delete(timer); fn(); }, Math.max(0,ms));
  timers.add(timer);
};
const url = host.ws + "/api/room/" + code;
function dial(seat, token) {
  const ws = new WebSocket(url + (token ? "?rejoin=1" : ""));
  sockets.add(ws);
  const send = msg => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const welcome = Promise.withResolvers(), start = Promise.withResolvers(), finish = Promise.withResolvers();
  const batch = Promise.withResolvers(), lobby = Promise.withResolvers();
  const oneWay = rtts[seat]/2;
  ws.on("open", () => {
    let fromGroup = 0;
    while (frames[seat].has(fromGroup)) fromGroup++;
    send(token ? { t: "rejoin", seat, token, fromGroup } :
      { t: seat === 0 ? "create" : "join", name: "Test " + seat, event: "local-" + trackName, laps: 1 });
  });
  ws.on("error", err => errors.push(err.message));
  ws.on("message", (raw,binary) => {
    if (binary) {
      const pkt = new Uint8Array(raw);
      schedule(() => {
        const frame = decodeSealedGroup(pkt);
        const table = frames[seat];
        if (frame.group <= retireAt + 4) {
          table.set(frame.group, pkt);
          if (table.size === retireAt + 5) batch.resolve();
        }
      }, oneWay);
      return;
    }
    const msg = JSON.parse(raw.toString());
    if (msg.t === "requests") for (const { id } of msg.drivers) send({ t: "admit", id, allow: true });
    if (msg.t === "welcome" || msg.t === "rejoined") {
      if (msg.seat !== seat) errors.push("wrong seat");
      welcome.resolve(msg);
    } else if (msg.t === "start") start.resolve(msg);
    else if (msg.t === "end") finish.resolve(msg);
    else if (msg.t === "lobby" && msg.phase === "lobby") {
      if (msg.seats.length === count) lobby.resolve(msg.seats);
    } else if (msg.t === "err" || msg.t === "desync") errors.push(msg.t);
    messages.push(msg.t);
  });
  return { ws, send, welcome, start, finish, batch, lobby };
}

async function run() {
  const clients = [], tokens = [];
  for (let i = 0; i < count; i++) {
    const c = dial(i);
    const reply = await deadline(c.welcome.promise, 5000, "welcome");
    clients.push(c);
    tokens.push(reply.token);
    c.send({ t: "ping", seq: 1, rtt: rtts[i] });
  }
  const seats = await deadline(clients[0].lobby.promise, 3000, "lobby");
  const full = new WebSocket(url + "?rejoin=1");
  const capacity = await deadline(new Promise((ok, fail) => {
    full.on("unexpected-response", (req, res) => { res.resume(); req.destroy(); ok(res.statusCode); });
    full.on("error", () => {});
    full.on("open", () => { full.close(); fail(Error("ninth socket admitted")); });
  }), 3000, "capacity");
  assert.equal(capacity, 409);
  // A quiet interval with no application timers or pings lets the runtime
  // hibernate the lobby. Explicit cold-object restoration is tested in Vitest.
  if (process.argv.includes("--idle")) await delay(12500);
  clients.forEach(c => c.send({ t: "ready", on: true }));
  const starts = await deadline(Promise.all(clients.map(c => c.start.promise)), 5000, "start");
  const { zeroMs, sealWaitMs } = starts[0];
  assert.ok(starts.every(s => s.cars === count && s.zeroMs === zeroMs));
  console.log("Eight active sockets, ninth refused, hub seal wait", sealWaitMs);
  for (let s = 0; s < count; s++) {
    for (let g = 0; g <= retireAt + 5; g++) {
      const lag = rtts[s]/2, jitter = ((g*7+s*17)%17)-8;
      const lead = lag + 12;
      schedule(() => {
        const ws = clients[s].ws;
        schedule(() => { if (ws.readyState === 1) ws.send(encodeClientInput(g, command(s,g))); },lag+jitter);
      }, zeroMs + 25*g - lead - Date.now());
    }
  }
  await delay(Math.max(0,zeroMs + 850 - Date.now()));
  clients[disconnect].ws.terminate();
  await delay(840);
  const returning = clients[disconnect] = dial(disconnect,tokens[disconnect]);
  const recovered = await deadline(returning.welcome.promise, 4000, "rejoin");
  assert.equal(recovered.t, "rejoined");
  await deadline(Promise.all(clients.map(c => c.batch.promise)), 9000, "all groups");
  for (let i = 1; i < count; i++) for (const [g, p] of frames[0]) {
    if (!Buffer.from(p).equals(frames[i].get(g))) throw Error("Seal divergence at " + g);
  }
  console.log("Equal seals at every socket, including the reconnecting driver");
  const stamps = new Set(), totals = [];
  for (let i = 0; i < count; i++) {
    const world = await makeWorld();
    const rb = i === 0 || i === disconnect ? new OnlineMultiRollback(world, await makeWorld(), i) : null;
    let now = 0;
    const race = new OnlineMultiRace({ sendText: clients[i].send, change() {}, sendBinary() {}, sample: () => command(i,race.next-1), now: () => now });
    Object.assign(race, { world, seat: i, cars: count, seats, phase: "live", zero: 0, rollback: rb });
    const log = { seat: i, ghostTicks: 0, holdTicks: 0, visits: 0, clear: false, passing: 0, rollbacks: 0 };
    for (let g = 0; g <= retireAt + 4 && !world.result; g++) {
      now = (g+2)*25;
      race.receiveBinary(frames[i].get(g));
      race.pump();
      while (race.budget > 0 && race.step()) {
        if (world.ghosted[disconnect]) log.ghostTicks++;
        else if (log.ghostTicks) log.clear = true;
        if (world.pits[0].unsafeReleaseHold) log.holdTicks++;
        if (world.pits[1].onPitAsphalt) log.passing = Math.max(log.passing, world.states[1].speed * 3.6);
        if (world.result) break;
      }
      if (rb && !world.result) rb.syncAndPredict(race, now);
    }
    assert.ok(world.result, "no retirement result");
    if (rb) {
      rb.reconcileFinal();
      log.rollbacks = rb.rollbacks;
      assert.equal(rb.world.stamp(), world.stamp());
    }
    log.visits = world.pits[0].pitVisits;
    log.tick = world.tick;
    log.reason = world.result.reason;
    log.place = roomClassification(race).find(s => s.seat === i).place;
    if (i === 0) console.log(log, "incidents", world.incidents);
    stamps.add(world.stamp());
    totals.push(log);
    assert.equal(world.result.winner, 0);
    assert.ok(world.incidents.every(x => x.kind === "Retirement"));
    assert.ok(log.ghostTicks >= 100 && log.clear && log.visits === 1 && log.holdTicks > 0);
  }
  await deadline(Promise.all(clients.map(c => c.finish.promise)), 3000, "end");
  assert.equal(stamps.size, 1);
  assert.deepEqual(errors, []);
  const old = messages.filter(t => t === "lobby").length;
  clients[0].send({ t: "rematch" });
  await delay(180);
  assert.ok(messages.filter(t => t === "lobby").length >= old+8);
  clients.forEach(c => c.ws.close(1000));
  const result = { trackName, capacity, rtts, sealWaitMs, replayGroups: frames[0].size,
    terminalStamps: stamps.size, errors, totals, rematch: true };
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(result, null, 2));
  console.log("PASS", result);
}
try { await run(); } finally {
  timers.forEach(clearTimeout);
  for (const ws of sockets) ws.terminate();
  await host.close();
}
