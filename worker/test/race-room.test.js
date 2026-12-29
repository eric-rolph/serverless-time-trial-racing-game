import { afterEach, expect, it, vi } from "vitest";
import { RaceRoom } from "../src/race-room.ts";
import { createRoomCore, decodeSealedGroup, encodeClientInput, encodeSealedGroup,
  GROUP_MS, GROUP_TICKS, LIGHTS_MS, RECONNECT_GRACE_MS, SEAL_HISTORY_LIMIT } from "../public/js/online-room-protocol.js";
import { OnlineMultiRace, roomClassification } from "../public/js/online-multi.js";
import { RETIRE } from "../public/js/online-pedals.js";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const input = { throttle: 40000, brake: 0, steer: 0, flags: 0 };
const join = { t: "join", event: "dry" };

function fixture() {
  let time = 100;
  const inbox = [], packets = [];
  const fresh = () => createRoomCore({ code: "RA4EV8", now: () => time, sealWaitMs: 50,
    sendText: (id, msg) => inbox.push({ id, ...msg }),
    sendBinary: (id, pkt) => packets.push({ id, ...decodeSealedGroup(pkt) }) });
  const hub = fresh();
  const send = (who, body, server = hub) => server.handleText(who, JSON.stringify(body));
  for (let i = 0; i < 8; i++) {
    send("s" + i, { ...join, t: i ? "join" : "create", name: "P" + i });
    if (i) send("s0", { t: "admit", id: inbox.at(-1).drivers[0].id, allow: true });
  }
  const start = () => { send("s0", { t: "start" }); time += LIGHTS_MS; hub.tick(); };
  const ids = n => new Set(Array.from({ length: n }, (_, i) => "s" + i));
  const advance = (ms, server = hub) => { time += ms; server.tick(); };
  return { fresh, hub, inbox, packets, send, start, ids, advance };
}

it("promotes the next connected lobby driver after a cold close and never starts a missing seat", () => {
  const { fresh, hub, inbox, send } = fixture();
  const other = fresh();
  expect(other.restoreSnapshot(hub.exportSnapshot(), new Set(["s4","s7"]))).toBe(true);
  expect(other.count).toBe(2);
  expect(inbox.findLast(x => x.t === "seat" && x.id === "s4")).toMatchObject({ host: 0, seat: 0 });
  send("s4", { t: "start" }, other);
  expect(inbox.at(-1)).toMatchObject({ cars: 2, names: ["P4","P7"] });
});

it("restores all 30 seconds, pending inputs and a missing driver's grace while rejecting cursors outside the ring", () => {
  const { fresh, hub, advance, start, send, inbox, packets, ids } = fixture();
  start();
  advance(GROUP_MS * (SEAL_HISTORY_LIMIT + 30));
  hub.handleBinary("s2", encodeClientInput(hub.nextGroup, input));
  const saved = structuredClone(hub.exportSnapshot());
  expect(saved.history.byteLength).toBe(1200 * 74);
  const wake = fresh();
  expect(wake.restoreSnapshot(saved, ids(7))).toBe(true);
  expect(wake.rejoinSlots).toBe(1);
  expect(wake.staleMask & 128).toBe(128);
  const token = inbox.find(x => x.id === "s7" && x.t === "welcome").token;
  const rejoin = { t: "rejoin", token, seat: 7 };
  for (const fromGroup of [0, -1, hub.nextGroup + 1, null]) {
    send("bad", { ...rejoin, fromGroup }, wake);
    expect(inbox.at(-1).t).toBe("err");
  }
  advance(10000, wake);
  expect(packets.find(x => x.group === saved.nextGroup).inputs[2].throttle).toBe(input.throttle);
  send("back", { ...rejoin, fromGroup: saved.nextGroup - 400 }, wake);
  const replay = packets.filter(x => x.id === "back");
  expect(replay.length).toBe(800);
  expect(replay.every((x, i) => x.group === i + saved.nextGroup - 400)).toBe(true);
  expect(wake.rejoinSlots).toBe(0);
  wake.handleLeave("back");
  advance(RECONNECT_GRACE_MS + GROUP_MS, wake);
  expect(wake.rejoinSlots).toBe(0);
  expect(packets.at(-1).inputs[7].flags).toBe(RETIRE);
  expect(packets.at(-1).activeMask & 128).toBe(0);
});

it("keeps a single finish report from ending the race, retains staged rematches and compacts disconnected seats", () => {
  const { hub, advance, start, send, inbox } = fixture();
  start();
  advance(300);
  const final = { t: "chk", final: true, stamp: "agreed", tick: 91 };
  send("s0", final);
  send("s0", { t: "rematch" });
  expect(hub.phase).toBe("live");
  hub.handleLeave("s2", true);
  for (const i of [1,3,4,5,6,7]) send("s" + i, final);
  expect(hub.phase).toBe("lobby");
  expect(hub.count).toBe(7);
  expect(inbox.filter(x => x.t === "end")).toHaveLength(7);
  expect(inbox.at(-1).seats.every((s,i) => s.seat === i && !s.ready)).toBe(true);
  send("s0", { t: "start" });
  expect(inbox.at(-1)).toMatchObject({ t: "start", cars: 7 });
});

it("seals the last group once, even with an empty input queue, and stops the timer", () => {
  const { hub, advance, start, inbox } = fixture();
  start();
  advance(181000);
  expect(hub.phase).toBe("done");
  expect(hub.nextGroup).toBe(7200);
  advance(15);
  expect(inbox.filter(x => x.t === "end")).toHaveLength(8);
});

it("classifies actual race distance, ties, lapped cars and a retirement on the flag tick", () => {
  const track = { S: 2, center: [[0,0,0],[10,0,0]] };
  const seats = Array.from({ length: 8 }, (_, seat) => ({ seat }));
  const states = [.5,.25,0,1,.2,.9,.95,.72].map((lapProgress, i) => ({ lapProgress, checkpoints: i === 6 ? 0 : 1 }));
  const world = { track, laps: 3, completedLaps: [2,2,3,3,1,0,2,2],
    lastLapTick: [0,0,63215,63215,0,0,0,0], out: seats.map(s => s.seat === 7), states };
  const rows = roomClassification({ seats, world, result: { winner: -1, reason: "Dead heat" } });
  expect(rows.map(x => x.seat)).toEqual([2,3,0,1,6,4,5,7]);
  expect(rows.map(x => x.place)).toEqual([1,1,3,4,5,6,7,8]);
  expect(rows[7].out).toBe(true);
});

it("drains the last sealed group before end, ignores stale updates, clears old worlds on a real rematch", () => {
  const sent = [];
  const race = new OnlineMultiRace({ now: () => 0, sendText: m => sent.push(m), change() {} });
  const world = race.world = { tick: 0, stamp: () => "correct", step() {
    if (++this.tick === 8) this.result = { tick: 8, winner: 1, reason: "Finish" };
  }};
  race.phase = "live";
  race.receiveBinary(encodeSealedGroup(0, [input, input], 3, 0));
  race.receiveText({ t: "end", reason: "Time limit", tick: GROUP_TICKS });
  expect(race.phase).toBe("live");
  for (let i = 0; i < 8; i++) race.step();
  expect(race.result).toEqual(world.result);
  expect(sent.at(-1)).toMatchObject({ t: "chk", final: true, tick: 8 });
  race.receiveText({ t: "lobby", phase: "live" });
  expect(race.phase).toBe("done");
  race.receiveText({ t: "lobby", phase: "lobby" });
  expect(race.phase).toBe("lobby");
  expect(race.world).toBeNull();
});

// The hub only needs final reports from connected, non-retired drivers.
// P7 is still connected but hasn't painted the group containing their retirement.
function delayedFinish(startAgain = false) {
  const { hub, start, send, advance, inbox, packets } = fixture();
  const rows = [], sent = [];
  const race = new OnlineMultiRace({ now: () => 0, sendText: m => sent.push(m), change(r) {
    if (r.phase === "done") rows.push({ seat: r.seat, laps: r.laps,
      winner: r.driverName(r.result.winner), order: roomClassification(r).map(x => x.name) });
  }});
  function deliver() {
    for (const msg of inbox.splice(0)) if (msg.id === "s7") race.receiveText(msg);
    for (const p of packets.splice(0)) if (p.id === "s7") {
      race.receiveBinary(encodeSealedGroup(p.group, p.inputs, p.activeMask, p.staleMask).buffer);
    }
  }
  start();
  deliver();
  race.phase = "live";
  const world = race.world = {
    tick: 0, laps: 1, completedLaps: Array(8).fill(0), lastLapTick: Array(8).fill(0),
    states: Array.from({ length: 8 }, (_, i) => ({ lapProgress: i / 10 })), out: [],
    stamp: () => "finish", step(inputs) {
      this.out = inputs.map(q => q.flags === RETIRE);
      if (++this.tick === 8) this.result = { tick: 8, winner: 2, reason: "Finish" };
    },
  };
  hub.handleLeave("s0", true);
  hub.handleBinary("s7", encodeClientInput(0, { ...input, flags: RETIRE, throttle: 0 }));
  advance(60);
  deliver();
  const final = { t: "chk", final: true, stamp: "finish", tick: 8 };
  send("s1", final);
  send("s1", { t: "rematch" });
  for (let i = 2; i < 7; ++i) send("s" + i, final);
  expect(hub.phase).toBe("lobby");
  send("s1", { t: "laps", laps: 3 });
  if (startAgain) {
    send("s1", { t: "start" });
    advance(LIGHTS_MS + 60);
  }
  deliver();
  return { race, rows, world, sent };
}

it.each([false, true])("keeps the final seat and distance until the render returns (early start %s)", async startAgain => {
  const { race, rows, world, sent } = delayedFinish(startAgain);
  expect([race.phase, race.seat, race.laps, race.cars]).toEqual(["live", 7, 1, 8]);
  for (let i = 0; i < 8; i++) expect(race.step()).toHaveLength(8);
  // The app still reads the confirmed world and reconciles the final rollback here.
  expect(race.world).toBe(world);
  expect(race.seat).toBe(7);
  expect(rows).toEqual([{ seat: 7, laps: 1, winner: "P2",
    order: ["P2", "P6", "P5", "P4", "P3", "P1", "P7", "P0"] }]);
  expect(sent.some(m => m.t === "chk")).toBe(false);
  await Promise.resolve();
  expect([race.phase, race.round, race.seat, race.cars, race.laps])
    .toEqual([startAgain ? "lights" : "lobby", 2, 6, 7, 3]);
  expect(race.driverName(6)).toBe("P7");
  expect(race.world).toBeNull();
  expect(race.result).toBeNull();
  expect(race.terminal).toBeNull();
  if (startAgain) expect(race.sealed.get(0)?.inputs).toHaveLength(7);
  else {
    race.ready(null);
    expect(sent.at(-1)).toEqual({ t: "ready", on: true });
  }
});

it("does not revive a failed room after the final paint", async () => {
  const { race } = delayedFinish(true);
  for (let i = 0; i < 8; i++) race.step();
  race.fail("Left room");
  await Promise.resolve();
  expect(race.phase).toBe("void");
  expect(race.sealed.size).toBe(0);
});

it("does not apply delayed checks or a rematch click to the following start", () => {
  const { hub, inbox, send, start, advance } = fixture();
  start();
  advance(100);
  const old = hub.zeroMs;
  const final = { t: "chk", tick: 8, final: true, stamp: "old", zeroMs: old };
  for (let i = 0; i < 8; i++) send("s" + i, final);
  send("s1", { t: "rematch", zeroMs: old });
  start();
  advance(100);
  expect(hub.zeroMs).not.toBe(old);
  send("s0", final);
  const current = { ...final, stamp: "new", zeroMs: hub.zeroMs };
  for (let i = 1; i < 8; i++) send("s" + i, current);
  expect(inbox.some(m => m.t === "desync")).toBe(false);
  expect(hub.phase).toBe("live");
  send("s0", current);
  expect(hub.phase).toBe("done");
  send("s1", { t: "rematch", zeroMs: old });
  expect(hub.phase).toBe("done");
  send("s1", { t: "rematch", zeroMs: hub.zeroMs });
  expect(hub.phase).toBe("lobby");
});

it("tags periodic and final checks with the original hub clock during a delayed finish", () => {
  const sent = [];
  const race = new OnlineMultiRace({ now: () => 1000, sendText: m => sent.push(m), change() {} });
  race.receiveText({ t: "start", serverNow: 1200, zeroMs: 4400, cars: 2 });
  race.phase = "live";
  race.world = { tick: 399, stamp: () => "ok", step() {
    if (++this.tick === 401) this.result = { tick: 401, winner: 0, reason: "Finish" };
  }};
  for (const group of [39,40]) race.receiveBinary(encodeSealedGroup(group,[input,input],3,0));
  race.receiveText({ t: "end", tick: 401 });
  race.step(); race.step();
  race.requestRematch();
  expect(sent).toEqual([
    { t: "chk", tick: 400, stamp: "ok", zeroMs: 4400 },
    { t: "chk", tick: 401, stamp: "ok", final: true, zeroMs: 4400 },
    { t: "rematch", zeroMs: 4400 },
  ]);
});

it("drops an overlong deferred grid without feeding its packets to the last race", () => {
  const { race } = delayedFinish(true);
  const packet = encodeSealedGroup(0, Array(7).fill(input), 127, 0);
  for (let i = 0; i <= SEAL_HISTORY_LIMIT; i++) race.receiveBinary(packet);
  expect(race.phase).toBe("void");
  expect(race.world.tick).toBe(0);
  expect(race.sealed.size).toBe(0);
});

function service() {
  vi.useFakeTimers();
  const sockets = [], data = new Map();
  class WS {
    static CLOSING = 2;
    readyState = 1;
    messages = [];
    serializeAttachment(v) { expect(this.accepted).toBe(true); this.att = v; }
    deserializeAttachment() { return this.att; }
    send(v) { this.messages.push(v); }
    close(code) { this.readyState = 2; this.code = code; }
  }
  vi.stubGlobal("WebSocket", WS);
  vi.stubGlobal("WebSocketPair", class { 0 = new WS(); 1 = new WS(); });
  vi.stubGlobal("Response", class { constructor(_, options) { Object.assign(this, options); } });
  const state = {
    waitUntil: task => task,
    getWebSockets: () => [...sockets],
    acceptWebSocket(ws, tags) { ws.accepted = true; ws.tags = tags; sockets.push(ws); },
    getTags: ws => ws.tags,
    storage: {
      get: async k => structuredClone(data.get(k)),
      put: async (k,v) => data.set(k, structuredClone(v)),
      delete: async k => data.delete(k),
      setAlarm: async () => {},
    },
  };
  const room = new RaceRoom(state);
  const fetch = (rejoin, server = room) => server.fetch({ headers: {get: () => "websocket"},
    url: "https://example.org/api/room/RA4EV8" + (rejoin ? "?rejoin=1" : "") });
  const add = async () => {
    await fetch(false);
    const host = sockets.find(ws => ws.readyState === 1);
    await room.webSocketMessage(sockets.at(-1), JSON.stringify({ ...join, t: host === sockets.at(-1) ? "create" : "join", extra: { t: "ping" } }));
    if (host !== sockets.at(-1)) {
      const id = JSON.parse(host.messages.at(-1)).drivers[0].id;
      await room.webSocketMessage(host, JSON.stringify({ t: "admit", id, allow: true }));
    }
  };
  return { state, sockets, data, room, fetch, add };
}

it("does not let ?rejoin bypass the eight socket cap and ignores late packets from pruned connections", async () => {
  const { sockets, data, room, fetch, add } = service();
  for (let i = 0; i < 8; i++) await add();
  expect(data.get("room").seats).toHaveLength(8);
  expect((await fetch(true)).status).toBe(409);
  sockets[0].close(1006);
  await add();
  expect(data.get("room").seats[0].peerId).toBe(sockets[1].att.peerId);
  await room.webSocketMessage(sockets[0], JSON.stringify({ t: "laps", laps: 3 }));
  expect(data.get("room").laps).toBe(1);
  await room.webSocketMessage(sockets[1], JSON.stringify({ t: "start" }));
  sockets[4].close(1006);
  expect((await fetch(true)).status).toBe(101);
  expect((await fetch(true)).status).toBe(409);
  expect((await fetch(false)).status).toBe(409);
  await vi.advanceTimersByTimeAsync(5001);
  expect(sockets.at(-1).code).toBe(4008);
  expect((await fetch(true)).status).toBe(101);
});

it("closes sockets on a cold alarm and honors voluntary leave from the first event after eviction", async () => {
  const { sockets, data, room, state, add } = service();
  await add(); await add();
  await room.webSocketMessage(sockets[0], JSON.stringify({ t: "start" }));
  sockets[1].close(1000);
  sockets[1].att = null;
  await new RaceRoom(state).webSocketClose(sockets[1], 1000);
  expect(data.get("room").seats[1]).toMatchObject({ retired: true, graceUntil: 0 });
  await new RaceRoom(state).alarm();
  expect(sockets[0].code).toBe(4000);
  expect(data.size).toBe(0);
});
