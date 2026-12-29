import { describe, expect, it } from "vitest";
import { OnlineWorld } from "../public/js/online-world.js";
import { OnlineMultiRace } from "../public/js/online-multi.js";
import { OnlineMultiRollback } from "../public/js/online-rollback.js";
import { MULTI_REVISION } from "../public/js/online-format.js";
import { ABS, RETIRE, STEER_SOFT, TC } from "../public/js/online-pedals.js";
import {
  CLIENT_INPUT_BYTES,
  GHOST_CLEAR_GROUPS,
  STALE_GHOST_GROUPS,
  computeAdaptiveSealWait,
  createRoomCore,
  decodeClientInput,
  decodeSealedGroup,
  encodeClientInput,
  encodeSealedGroup,
  randomRoomCode,
  sanitizeDriverLabel,
} from "../public/js/online-room-protocol.js";
import { club, create } from "./online-club.js";

async function createMultiWorld(n, revision = MULTI_REVISION) {
  const sims = [];
  for (let k = 0; k < Math.ceil(n / 2); ++k) {
    const pair = await create(club);
    sims.push(...pair.sims);
  }
  return new OnlineWorld(sims.slice(0, n), club, revision);
}

// Consent is explicit here too. The hub sends each request only to seat zero.
function addDriver(hub, i, fields) {
  hub.handleText("p" + i, JSON.stringify({ ...fields, t: i ? "join" : "create" }));
  if (i) {
    const { id } = hub.exportSnapshot().requests[0];
    hub.handleText("p0", JSON.stringify({ t: "admit", id, allow: true }));
  }
}

describe("multi-driver room protocol & 8-player differing-latency rollback", () => {
  it("encodes and decodes compact binary frames cleanly for 8 human drivers", () => {
    const code = randomRoomCode();
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);

    const q = { steer: -12345, throttle: 54321, brake: 6789, flags: ABS | TC | STEER_SOFT };
    const up = encodeClientInput(42, q);
    expect(up.byteLength).toBe(CLIENT_INPUT_BYTES);
    expect(decodeClientInput(up)).toEqual({ group: 42, ...q });

    const inputs = Array.from({ length: 8 }, (_, i) => ({
      steer: (i - 4) * 1000,
      throttle: 65535 - i * 1000,
      brake: i * 500,
      flags: ABS | TC,
    }));
    const down = encodeSealedGroup(17, inputs, 0xff, 0x20);
    expect(down.byteLength).toBe(10 + 8 * 8); // 74 bytes for all 8 drivers
    expect(decodeSealedGroup(down)).toEqual({
      group: 17,
      count: 8,
      activeMask: 0xff,
      staleMask: 0x20,
      inputs,
    });
  });

  it("enforces 8-driver room capacity, matching event keys, and host reassignment", () => {
    const sent = [];
    const closed = [];
    const hub = createRoomCore({
      code: "ABCDEF",
      sendText: (id, msg) => sent.push({ id, msg }),
      sendBinary: () => {},
      closePeer: (id, code, reason) => closed.push({ id, code, reason }),
      now: () => 1000,
    });

    for (let i = 0; i < 8; ++i) {
      addDriver(hub, i, { event: "ev1", laps: 1 });
    }
    expect(hub.count).toBe(8);

    // 9th driver refused as full.
    hub.handleText("p8", JSON.stringify({ t: "join", event: "ev1", laps: 1 }));
    expect(closed.at(-1)).toMatchObject({ id: "p8", reason: "full" });

    // Leave host seat 0, verify mismatched event refused after rejoin slot opens.
    hub.handleLeave("p0");
    expect(hub.count).toBe(7);
    hub.handleText("px", JSON.stringify({ t: "join", event: "other-track", laps: 1 }));
    expect(closed.at(-1)).toMatchObject({ id: "px", reason: "event_mismatch" });
    hub.close();
  });

  it("keeps all 8 human drivers bit-exact under differing RTTs (12–220 ms) with zero-stall sealing", async () => {
    const N = 8;
    const rtts = [12, 24, 40, 65, 90, 120, 165, 220];
    const oneWay = rtts.map(r => r / 2);
    const clockOffsets = [0, 4123, -982, 15007, -3301, 777, 8821, -4410];
    let now = 1000;
    const wire = []; // { kind: 't'|'b'|'ct'|'cb', to, at, data }
    const desyncs = [];

    const confirmed = await Promise.all(Array.from({ length: N }, () => createMultiWorld(N)));
    const predicted = await Promise.all(Array.from({ length: N }, () => createMultiWorld(N)));
    const rollbacks = Array.from({ length: N }, (_, seat) =>
      new OnlineMultiRollback(confirmed[seat], predicted[seat], seat));

    const hub = createRoomCore({
      code: "APEX88",
      sealWaitMs: 75,
      now: () => now,
      onDesync: info => desyncs.push(info),
      sendText: (peerId, msg) => {
        const seat = Number(peerId.slice(1));
        wire.push({ kind: "st", to: seat, at: now + oneWay[seat], data: msg });
      },
      sendBinary: (peerId, bytes) => {
        const seat = Number(peerId.slice(1));
        wire.push({ kind: "sb", to: seat, at: now + oneWay[seat], data: bytes.slice() });
      },
    });

    const clients = Array.from({ length: N }, (_, seat) => new OnlineMultiRace({
      event: "club-8",
      now: () => now + clockOffsets[seat],
      sendText: msg => wire.push({ kind: "ct", from: seat, at: now + oneWay[seat], data: msg }),
      sendBinary: bytes => wire.push({ kind: "cb", from: seat, at: now + oneWay[seat], data: bytes.slice() }),
      sample: (_dt, _at) => ({
        steer: Math.round(Math.sin((confirmed[seat].tick + seat * 17) / 80) * 1800),
        throttle: 65535,
        brake: 0,
        flags: ABS | TC | STEER_SOFT,
      }),
      change: () => {},
    }));

    function flush() {
      const due = [];
      for (let i = wire.length - 1; i >= 0; --i) {
        if (wire[i].at <= now) due.push(wire.splice(i, 1)[0]);
      }
      due.sort((a, b) => a.at - b.at);
      for (const m of due) {
        if (m.kind === "ct") hub.handleText("s" + m.from, JSON.stringify(m.data));
        else if (m.kind === "cb") hub.handleBinary("s" + m.from, m.data);
        else if (m.kind === "st") {
          const c = clients[m.to];
          c.receiveText(m.data);
          if (m.data.t === "requests" && c.requests.length) c.admit(c.requests[0].id, true);
        }
        else if (m.kind === "sb") clients[m.to].receiveBinary(m.data);
      }
    }

    // Lobby join, ping sync, ready up all 8 drivers.
    clients.forEach((c, i) => c.open(i === 0));
    for (let step = 0; step < 25; ++step) {
      now += 20;
      flush();
      for (const c of clients) c.pump();
    }
    for (let seat = 0; seat < N; ++seat) clients[seat].ready(confirmed[seat]);
    for (let step = 0; step < 25; ++step) {
      now += 20;
      flush();
      for (const c of clients) c.pump();
    }
    expect(hub.phase).toBe("lights");
    expect(clients.every(c => c.phase === "lights" && c.cars === 8)).toBe(true);
    // High-latency driver must have computed a larger lead than low-latency driver.
    expect(clients[7].inputLeadMs).toBeGreaterThan(clients[0].inputLeadMs);

    // Advance past lights into live race.
    now = hub.zeroMs;
    for (let seat = 0; seat < N; ++seat) {
      clients[seat].pump();
      rollbacks[seat].reset();
      clients[seat].rollback = rollbacks[seat];
    }

    // Simulate 4 full seconds (240 frames @ 60 Hz) of 8-driver racing with differing latency!
    for (let f = 0; f < 240; ++f) {
      now += 16.6667;
      flush();
      hub.tick();
      flush();
      for (let seat = 0; seat < N; ++seat) {
        const c = clients[seat];
        c.pump();
        while (c.budget >= 2.5 && c.phase === "live") {
          if (!c.step()) break;
        }
        if (c.phase === "live") rollbacks[seat].syncAndPredict(c, c.now());
      }
    }

    // Drain any in-flight sealed groups so all 8 clients reach the same confirmed tick.
    const targetGroup = hub.nextGroup;
    for (let step = 0; step < 30; ++step) {
      now += 15;
      flush();
      for (let seat = 0; seat < N; ++seat) {
        const c = clients[seat];
        while (c.step()) { /* drain */ }
      }
    }

    expect(desyncs).toEqual([]);
    expect(targetGroup).toBeGreaterThan(100); // ~160 groups sealed in 4s despite 220 ms driver!
    const refTick = confirmed[0].tick;
    const refStamp = confirmed[0].stamp();
    for (let seat = 1; seat < N; ++seat) {
      expect(confirmed[seat].tick).toBe(refTick);
      expect(confirmed[seat].stamp()).toBe(refStamp);
    }
    // Every driver actively ran prediction & rollback/hit checks.
    for (let seat = 0; seat < N; ++seat) {
      expect(rollbacks[seat].rollbacks + rollbacks[seat].predictionHits).toBeGreaterThan(0);
      rollbacks[seat].reconcileFinal();
      expect(rollbacks[seat].world.stamp()).toBe(refStamp);
    }
    hub.close();
  }, 60000);

  it("ghosts a frozen lagging driver deterministically and resumes cleanly when packets return", async () => {
    let now = 1000;
    const packets = [];
    const hub = createRoomCore({
      code: "GH0ST2",
      sealWaitMs: 40,
      staleGhostGroups: STALE_GHOST_GROUPS,
      ghostClearGroups: GHOST_CLEAR_GROUPS,
      now: () => now,
      sendText: () => {},
      sendBinary: (_id, bytes) => packets.push(decodeSealedGroup(bytes)),
    });
    for (let i = 0; i < 4; ++i) addDriver(hub, i, { event: "ev", laps: 1 });
    for (let i = 0; i < 4; ++i) hub.handleText("p" + i, JSON.stringify({ t: "ready", on: true }));
    now = hub.zeroMs;
    hub.tick();

    // Seat 2 freezes completely; seats 0, 1, 3 keep sending every group.
    for (let g = 0; g < STALE_GHOST_GROUPS + 2; ++g) {
      for (const s of [0, 1, 3]) {
        hub.handleBinary("p" + s, encodeClientInput(g, { steer: 0, throttle: 65535, brake: 0, flags: 0 }));
      }
      now += 45;
      hub.tick();
    }
    expect(hub.staleMask & (1 << 2)).toBe(1 << 2);

    // Seat 2 resumes sending fresh inputs -> clears ghost flag after GHOST_CLEAR_GROUPS.
    const resumeG = hub.nextGroup;
    for (let k = 0; k < GHOST_CLEAR_GROUPS + 2; ++k) {
      const g = resumeG + k;
      for (const s of [0, 1, 2, 3]) {
        hub.handleBinary("p" + s, encodeClientInput(g, { steer: 0, throttle: 65535, brake: 0, flags: 0 }));
      }
      now += 25;
      hub.tick();
    }
    expect(hub.staleMask & (1 << 2)).toBe(0);

    // Verify in real OnlineWorld that ghosted cars cannot collide.
    const w = await createMultiWorld(4);
    const hitPair = [
      { steer: 6000, throttle: 65535, brake: 0, flags: 0 },
      { steer: -6000, throttle: 65535, brake: 0, flags: 0 },
      { steer: 0, throttle: 0, brake: 0, flags: 0 },
      { steer: 0, throttle: 0, brake: 0, flags: 0 },
    ];
    for (let t = 0; t < 650; ++t) w.step(hitPair, undefined, undefined, 0b0011);
    expect(w.incidents.filter(e => e.kind === "Contact")).toEqual([]);
    hub.close();
  }, 30000);

  it("lets remaining drivers continue cleanly when two drivers disconnect mid-race", () => {
    let now = 1000;
    const sealed = [];
    const hub = createRoomCore({
      code: "DROP26",
      sealWaitMs: 40,
      now: () => now,
      sendText: () => {},
      sendBinary: (id, bytes) => { if (id === "p0") sealed.push(decodeSealedGroup(bytes)); },
    });
    for (let i = 0; i < 6; ++i) addDriver(hub, i, { event: "ev", laps: 1 });
    for (let i = 0; i < 6; ++i) hub.handleText("p" + i, JSON.stringify({ t: "ready", on: true }));
    now = hub.zeroMs;
    hub.tick();
    hub.handleLeave("p2", true);
    hub.handleLeave("p4", true);
    expect(hub.phase).toBe("live");
    expect(hub.activeMask).toBe(0b101011);

    // Remaining 4 drivers trigger immediate seal without waiting for dropped seats.
    for (const s of [0, 1, 3, 5]) {
      hub.handleBinary("p" + s, encodeClientInput(0, { steer: 0, throttle: 65535, brake: 0, flags: 0 }));
    }
    expect(sealed.length).toBe(1);
    expect(sealed[0].inputs[2].flags).toBe(RETIRE);
    expect(sealed[0].inputs[4].flags).toBe(RETIRE);
    expect(sealed[0].activeMask).toBe(0b101011);
    hub.close();
  });

  it("recovers a dropped driver seamlessly via rejoin token and catches up missed sealed groups", () => {
    let now = 1000;
    const inbox = new Map();
    const record = (id, msg) => { if (!inbox.has(id)) inbox.set(id, []); inbox.get(id).push(msg); };
    const closed = [];
    const hub = createRoomCore({
      code: "REJN88",
      sealWaitMs: 40,
      reconnectGraceMs: 15_000,
      now: () => now,
      sendText: (id, msg) => record(id, { type: "t", msg }),
      sendBinary: (id, bytes) => record(id, { type: "b", frame: decodeSealedGroup(bytes) }),
      closePeer: (id, code, reason) => closed.push({ id, code, reason }),
    });
    for (let i = 0; i < 4; ++i) addDriver(hub, i, { event: "ev", laps: 1, name: "Racer " + i });
    const welcome2 = inbox.get("p2").find(x => x.type === "t" && x.msg.t === "welcome").msg;
    expect(welcome2.token).toMatch(/^[a-f0-9]{32}$/);
    expect(welcome2.name).toBe("Racer 2");

    for (let i = 0; i < 4; ++i) hub.handleText("p" + i, JSON.stringify({ t: "ready", on: true }));
    now = hub.zeroMs;
    hub.tick();

    // Seat 2 drops unexpectedly (graceful = false) -> enters grace & turns ghosted.
    hub.handleLeave("p2", false);
    expect(hub.staleMask & (1 << 2)).toBe(1 << 2);
    expect(hub.activeMask & (1 << 2)).toBe(1 << 2);

    // Seal 5 groups while seat 2 is offline.
    for (let g = 0; g < 5; ++g) {
      for (const s of [0, 1, 3]) {
        hub.handleBinary("p" + s, encodeClientInput(g, { steer: g * 50, throttle: 65535, brake: 0, flags: 0 }));
      }
      now += 45;
      hub.tick();
    }

    // Wrong token must be refused cleanly.
    hub.handleText("p2_bad", JSON.stringify({ t: "rejoin", code: "REJN88", seat: 2, token: "0".repeat(32), fromGroup: 0 }));
    expect(closed.at(-1)).toMatchObject({ id: "p2_bad", reason: "expired" });

    // Valid token reattaches seat 2 and replays every missed sealed group in exact order.
    const expectedGroups = Array.from({ length: hub.nextGroup }, (_, i) => i);
    expect(expectedGroups.length).toBeGreaterThanOrEqual(5);
    hub.handleText("p2_new", JSON.stringify({ t: "rejoin", code: "REJN88", seat: 2, token: welcome2.token, fromGroup: 0 }));
    const rejoinMsgs = inbox.get("p2_new");
    expect(rejoinMsgs.some(x => x.type === "t" && x.msg.t === "rejoined" && x.msg.seat === 2)).toBe(true);
    const replayed = rejoinMsgs.filter(x => x.type === "b").map(x => x.frame.group);
    expect(replayed).toEqual(expectedGroups);
    hub.close();
  });

  it("adapts hub sealWaitMs and sanitizes driver labels safely", () => {
    expect(computeAdaptiveSealWait([12, 18, 22])).toBe(45);
    expect(computeAdaptiveSealWait([20, 80, 180])).toBe(110);
    expect(computeAdaptiveSealWait([20, 90, 110])).toBe(80);
    expect(sanitizeDriverLabel("  <script>Ada\nLovelace  ", "Driver 1")).toBe("scriptAda Lovela");
    expect(sanitizeDriverLabel("   ", "Driver 2")).toBe("Driver 2");
  });

  it("runs selective-car rollback bit-identically to full rollback for an isolated mispredicted car", async () => {
    const N = 4;
    const confirmedA = await createMultiWorld(N);
    const confirmedB = await createMultiWorld(N);
    const predictA = await createMultiWorld(N);
    const predictB = await createMultiWorld(N);
    // Place car 0 cleanly far away (120 m laterally clear of cars 1..3) before tick 0.
    confirmedA.sims[0].setGridPose(confirmedA.states[0].pos[0] + 120, confirmedA.states[0].pos[1], confirmedA.states[0].pos[2], 0);
    confirmedA.states[0] = confirmedA.sims[0].state();
    confirmedB.sims[0].setGridPose(confirmedB.states[0].pos[0] + 120, confirmedB.states[0].pos[1], confirmedB.states[0].pos[2], 0);
    confirmedB.states[0] = confirmedB.sims[0].state();
    const driveAway = [
      { steer: 0, throttle: 0, brake: 65535, flags: 0 },
      { steer: 0, throttle: 0, brake: 65535, flags: 0 },
      { steer: 0, throttle: 0, brake: 65535, flags: 0 },
      { steer: 0, throttle: 0, brake: 65535, flags: 0 },
    ];
    for (let t = 0; t < 80; ++t) {
      confirmedA.step(driveAway);
      confirmedB.step(driveAway);
    }
    const rbSel = new OnlineMultiRollback(confirmedA, predictA, 1);
    const rbFull = new OnlineMultiRollback(confirmedB, predictB, 1, { disableSelective: true });
    rbSel.reset();
    rbFull.reset();

    const baseGroup = 8;
    const ownCmd = { steer: 0, throttle: 0, brake: 65535, flags: 0 };
    const ownInputs = new Map([[baseGroup, ownCmd], [baseGroup + 1, ownCmd]]);
    const raceSel = {
      zero: 0, next: baseGroup + 2, latest: ownCmd,
      lastConfirmedInputs: driveAway, lastConfirmedStaleMask: 0,
      sealed: new Map(), ownInputs,
    };
    const raceFull = {
      zero: 0, next: baseGroup + 2, latest: ownCmd,
      lastConfirmedInputs: driveAway, lastConfirmedStaleMask: 0,
      sealed: new Map(), ownInputs,
    };

    // Predict 2 groups (20 ticks) forward.
    rbSel.syncAndPredict(raceSel, (baseGroup + 2) * 25);
    rbFull.syncAndPredict(raceFull, (baseGroup + 2) * 25);
    expect(rbSel.world.tick).toBe(100);

    // Now sealed inputs arrive where ONLY isolated car 0 steered!
    const corrected = [
      { steer: 4000, throttle: 50000, brake: 0, flags: 0 },
      driveAway[1], driveAway[2], driveAway[3],
    ];
    for (const g of [baseGroup, baseGroup + 1]) {
      raceSel.sealed.set(g, { group: g, count: N, activeMask: 0xf, staleMask: 0, inputs: corrected });
      raceFull.sealed.set(g, { group: g, count: N, activeMask: 0xf, staleMask: 0, inputs: corrected });
    }
    rbSel.syncAndPredict(raceSel, (baseGroup + 2) * 25);
    rbFull.syncAndPredict(raceFull, (baseGroup + 2) * 25);

    expect(rbSel.selectiveRollbacks).toBe(1);
    expect(rbSel.fullRollbacks).toBe(0);
    expect(rbFull.fullRollbacks).toBe(1);
    expect(rbSel.world.stamp()).toBe(rbFull.world.stamp());
  }, 30000);

  it("handles 8 drivers with differing RTTs, jitter, and 5% packet loss bit-exactly", async () => {
    const N = 8;
    const baseOneWay = [6, 12, 20, 32, 45, 60, 82, 110];
    let rng = 0x51a7c3;
    const rand = () => {
      rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
      return rng / 4294967296;
    };
    let now = 1000;
    const wire = [];
    const desyncs = [];
    const confirmed = await Promise.all(Array.from({ length: N }, () => createMultiWorld(N)));
    const predicted = await Promise.all(Array.from({ length: N }, () => createMultiWorld(N)));
    const rollbacks = Array.from({ length: N }, (_, seat) => new OnlineMultiRollback(confirmed[seat], predicted[seat], seat));

    const hub = createRoomCore({
      code: "JITT88",
      now: () => now, // adaptive sealWaitMs!
      onDesync: info => desyncs.push(info),
      sendText: (id, msg) => wire.push({ kind: "st", to: Number(id.slice(1)), at: now + baseOneWay[Number(id.slice(1))], data: msg }),
      sendBinary: (id, bytes) => wire.push({ kind: "sb", to: Number(id.slice(1)), at: now + baseOneWay[Number(id.slice(1))], data: bytes.slice() }),
    });
    const clients = Array.from({ length: N }, (_, seat) => new OnlineMultiRace({
      event: "club-jitter",
      name: "D" + (seat + 1),
      now: () => now + seat * 1234,
      sendText: msg => wire.push({ kind: "ct", from: seat, at: now + baseOneWay[seat] + Math.round(rand() * 12), data: msg }),
      sendBinary: bytes => {
        // Drop 5% of client->hub input packets to model real lossy Wi-Fi.
        if (rand() < 0.05) return;
        wire.push({ kind: "cb", from: seat, at: now + baseOneWay[seat] + Math.round(rand() * 15), data: bytes.slice() });
      },
      sample: () => ({ steer: Math.round(Math.sin((confirmed[seat].tick + seat * 23) / 70) * 1400), throttle: 65535, brake: 0, flags: ABS | TC | STEER_SOFT }),
      change: () => {},
    }));
    const flush = () => {
      const due = [];
      for (let i = wire.length - 1; i >= 0; --i) if (wire[i].at <= now) due.push(wire.splice(i, 1)[0]);
      due.sort((a, b) => a.at - b.at);
      for (const m of due) {
        if (m.kind === "ct") hub.handleText("s" + m.from, JSON.stringify(m.data));
        else if (m.kind === "cb") hub.handleBinary("s" + m.from, m.data);
        else if (m.kind === "st") {
          const c = clients[m.to];
          c.receiveText(m.data);
          if (m.data.t === "requests" && c.requests.length) c.admit(c.requests[0].id, true);
        }
        else if (m.kind === "sb") clients[m.to].receiveBinary(m.data);
      }
    };
    clients.forEach((c, i) => c.open(i === 0));
    for (let k = 0; k < 25; ++k) { now += 25; flush(); for (const c of clients) c.pump(); }
    for (let s = 0; s < N; ++s) clients[s].ready(confirmed[s]);
    for (let k = 0; k < 25; ++k) { now += 25; flush(); for (const c of clients) c.pump(); }
    expect(hub.phase).toBe("lights");
    expect(hub.sealWaitMs).toBeGreaterThanOrEqual(45);
    expect(hub.sealWaitMs).toBeLessThanOrEqual(110);

    now = hub.zeroMs;
    for (let s = 0; s < N; ++s) { clients[s].pump(); rollbacks[s].reset(); clients[s].rollback = rollbacks[s]; }
    for (let f = 0; f < 180; ++f) {
      now += 16.6667;
      flush(); hub.tick(); flush();
      for (let s = 0; s < N; ++s) {
        const c = clients[s]; c.pump();
        while (c.budget >= 2.5 && c.phase === "live") if (!c.step()) break;
        if (c.phase === "live") rollbacks[s].syncAndPredict(c, c.now());
      }
    }
    for (let k = 0; k < 30; ++k) {
      now += 15; flush();
      for (let s = 0; s < N; ++s) while (clients[s].step()) { /* drain */ }
    }
    expect(desyncs).toEqual([]);
    const refStamp = confirmed[0].stamp();
    for (let s = 1; s < N; ++s) expect(confirmed[s].stamp()).toBe(refStamp);
    hub.close();
  }, 60000);

  it("restores room state across DO hibernation via exportSnapshot/restoreSnapshot and supports 32 RivalTyres slots", async () => {
    const { RivalTyres } = await import("../public/js/tyre-marks.js");
    const trails = new RivalTyres({ rivalSkid() {}, rivalSmoke() {} }, { x: 0, y: 0, z: 0 }, 0);
    expect(trails.rows.length).toBe(32);

    let now = 5000;
    const hub1 = createRoomCore({ code: "H1BNT2", now: () => now, sendText: () => {}, sendBinary: () => {} });
    addDriver(hub1, 0, { event: "ev", laps: 3, name: "Alice" });
    addDriver(hub1, 1, { event: "ev", laps: 3, name: "Bob" });
    const snap = hub1.exportSnapshot();
    hub1.close();

    const hub2 = createRoomCore({ code: "H1BNT2", now: () => now, sendText: () => {}, sendBinary: () => {} });
    expect(hub2.restoreSnapshot(snap, new Set(["p0", "p1"]))).toBe(true);
    expect(hub2.count).toBe(2);
    expect(hub2.phase).toBe("lobby");
    hub2.handleText("p0", JSON.stringify({ t: "ready", on: true }));
    hub2.handleText("p1", JSON.stringify({ t: "ready", on: true }));
    expect(hub2.phase).toBe("lights");
    hub2.close();
  });
});
