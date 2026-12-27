import { setImmediate as yieldIO } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { OnlineRace, startInputClock } from "../public/js/online-race.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { RACE_REVISION, THREE_LAP_REVISION } from "../public/js/online-format.js";
import { OnlineTape, compareReviews, importReview, replayReview } from "../public/js/online-review.js";
import { club, create, park, pilot } from "./online-club.js";

// The world tests exercise the actual WASM. Here each driver has an independent
// state, a different clock origin and a FIFO copy of every message. Only the
// peer transport is simulated. Commitments use the real WebCrypto implementation.
const inputs = [
  { steer: -120, throttle: 2300, brake: 0, flags: 8 },
  { steer: 20, throttle: 0, brake: 4100, flags: 0 },
];

function world(finishAt = 1000, start = 0) {
  return {
    tick: 0, position: [start, 0], result: null,
    stamp() { return [this.tick, ...this.position].join("/"); },
    step(pair) {
      ++this.tick;
      pair.forEach((q, i) => { this.position[i] += q.throttle - q.brake + q.steer; });
      if (this.tick === finishAt) this.result = { winner: 0, tick: this.tick, reason: "Finish" };
    },
  };
}

function room(options = {}) {
  const wire = [], sent = [];
  const clock = { t: 0, transit: 0 };
  const peers = [0, 1].map(seat => new OnlineRace({
    ...options,
    seat, event: "track-kernel-w3", now: () => clock.t + seat * 71123,
    send(packet) {
      sent.push([seat, packet]);
      wire.push([seat, structuredClone(packet)]);
      return true;
    },
    sample: () => inputs[seat], change: () => {},
  }));
  const [a, b] = peers;
  function deliver(filter) {
    while (wire.length) {
      const [seat, packet] = wire.shift();
      if (filter?.(seat, packet) === false) continue;
      if (["ping", "pong", "go"].includes(packet[0])) clock.t += clock.transit;
      peers[1 - seat].receive(packet);
    }
  }
  function pair() {
    a.open();
    b.open();
    deliver();
  }
  function grid(finishAt) {
    a.ready(world(finishAt));
    b.ready(world(finishAt));
    deliver();
  }
  function begin(finishAt) {
    pair();
    grid(finishAt);
    clock.t += a.remaining;
  }
  // Yield solely for outstanding native hashes. These turns never advance
  // either race clock, and a missing message cannot spin the test forever.
  async function settle(done, filter) {
    const deadline = Date.now() + 5000;
    do {
      deliver(filter);
      if (done() || peers.some(p => p.phase === "void")) return;
      await yieldIO();
    } while (Date.now() < deadline);
    throw Error("Timed out waiting for the peers' commitment exchange");
  }
  async function drive(ms, filter) {
    clock.t += ms;
    for (const p of peers) p.pump();
    await settle(() => peers.every(p => [...p.frames.values()].every(f => f.other)), filter);
    if (peers.some(p => p.phase === "void")) return;
    for (const p of peers) while (p.step()) { /* spend all locally budgeted ticks */ }
    deliver(filter);
  }
  return { peers, a, b, sent, clock, deliver, pair, grid, begin, settle, drive };
}

// Replay a sequence of already verified timings on the local clock.
// Other cases below exercise the wire and verification end to end.
function measured(delay, frameMs, count, time) {
  const r = room();
  r.begin();
  const { a, clock } = r;
  a.start(delay, clock.t);
  a.frameMs = frameMs;
  for (let i = 0; i < count; ++i) {
    clock.t = a.zero + 25 * i + time(i);
    a.noteArrival(i, a.zero + 25 * i);
  }
  return r;
}

it("absorbs ordinary jitter on fast displays without taxing a slow one", () => {
  const times = i => i % 5 ? 78 : 97;
  const fast = measured(90, 1000 / 120, 120, times).a;
  const slow = measured(90, 1000 / 30, 120, times).a;
  expect(fast.reserve).toBeGreaterThan(5);
  expect(fast.reserve).toBeLessThanOrEqual(16);
  expect(slow.reserve).toBe(0);
  expect(fast.exchange).toBe(slow.exchange);
  expect(fast.trim).toBe(0);
});

it("gives back only sustained excess delay and resets it between rounds", () => {
  expect(measured(155, 16, 38, () => 35).a.trim).toBe(0);
  expect(measured(55, 16, 200, () => 35).a.trim).toBe(0);
  const { a, clock } = measured(155, 16, 1200, () => 35);
  expect(a.arrivals.length).toBe(40);
  expect(a.delay).toBe(155);
  expect(a.trim).toBeGreaterThan(90);
  expect(a.trim).toBeLessThanOrEqual(100);
  expect(a.world.tick).toBe(0);
  a.start(25, clock.t);
  expect(a.trim).toBe(0);
  expect(a.jitter).toBe(0);
  expect(a.arrivals).toEqual([]);
});

it("covers a recurring late first pair without charging it to the route", () => {
  const { a, clock, begin } = room();
  begin();
  a.rtt = 156;
  a.start(200, 0);
  a.frameMs = 1000 / 75;
  const pattern = [210, 185, 180, 180, 180]; // first two verified together
  for (let i = 0; i < 120; i++) {
    clock.t = 25 * i + pattern[i % 5];
    a.noteArrival(i, 25 * i);
  }
  expect(a.exchange).toBe(180);
  expect(a.delay).toBe(200);
  expect(a.trim).toBe(0);
  expect(a.reserve).toBeGreaterThan(5);
  expect(a.reserve).toBeLessThanOrEqual(10);
  for (let i = 120; i < 240; i++) {
    clock.t = 25 * i + 180;
    a.noteArrival(i, 25 * i);
  }
  expect(a.reserve).toBe(0);
  expect(a.world.tick).toBe(0);
});

it("caps extra burst cover at four physics ticks and clears the history on rematch", () => {
  // The head is 29 ms late, below the separate retransmit threshold.
  const { a, clock } = measured(130, 8, 180, i => [159, 134, 109, 105, 105, 105][i % 6]);
  expect(a.arrivals).toHaveLength(40);
  expect(a.reserve).toBe(10);
  expect(a.exchange).toBe(105);
  expect(a.burstDelays).toHaveLength(40);
  a.start(130, clock.t);
  expect(a.reserve).toBe(0);
  expect(a.burstDelays).toEqual([]);
});

it("does not treat a backlog delivered together as a faster route", () => {
  const { a, clock } = measured(155, 16, 1, () => 40);
  clock.t += 500;
  for (let i = 1; i <= 50; ++i) a.noteArrival(i, clock.t - 8);
  expect(a.arrivals).toHaveLength(2);
  expect(a.trim).toBe(0);
});

it("gives up recovered time on a missing disclosure without advancing either car", () => {
  const { a, clock } = room();
  a.world = world();
  a.start(155, clock.t);
  a.phase = "live";
  a.trim = 90;
  a.budget = 10;
  clock.t += 145;
  expect(a.step()).toBeNull();
  expect(a.world.tick).toBe(0);
  expect(a.trim).toBe(10);
  clock.t += 20;
  expect(a.step()).toBeNull();
  expect(a.trim).toBe(0);
  expect(a.stalls).toBe(1);
});

it("does not grant extra time before voiding a frozen race", () => {
  const { a, clock } = room();
  a.world = world();
  a.start(155, clock.t);
  a.trim = 90;
  clock.t += 155 - 90 + 701;
  a.pump();
  expect(a.phase).toBe("void");
  expect(a.world.tick).toBe(0);
});

it("samples each held key at its own deadline when rendering stalls across a tap", async () => {
  const r = room(), taps = [];
  r.begin();
  r.a.sample = (dt, at) => {
    const ms = at - r.a.zero;
    const down = ms >= 12 && ms < 57;
    taps.push([dt, ms, down]);
    return inputs[down ? 0 : 1];
  };
  await r.drive(80);
  expect(taps).toEqual([[.025, 0, false], [.025, 25, true], [.025, 50, true], [.025, 75, false]]);
  expect(r.a.world.position).toEqual(r.b.world.position);
});

it("marks only the newest of six missed groups as eligible for an untimed reading", async () => {
  const r = room(), groups = [];
  r.begin();
  r.a.sample = (dt, at, latest) => {
    groups.push([at - r.a.zero, latest]);
    return inputs[latest ? 0 : 1];
  };
  await r.drive(0);
  await r.drive(150);
  expect(groups).toEqual([[0, true], [25, false], [50, false], [75, false],
    [100, false], [125, false], [150, true]]);
  expect(r.a.world.position).toEqual(r.b.world.position);
});

it("spreads recovery over several renders without throwing away a physics tick", async () => {
  const r = room();
  r.begin(1000);
  await r.drive(0);
  for (let i = 0; i < 30; ++i) await r.drive(16);
  const at = r.a.world.tick;
  await r.drive(350);
  expect(r.a.world.tick).toBeGreaterThan(at);
  expect(r.a.world.tick - at).toBeLessThanOrEqual(12);
  for (let i = 0; i < 45; ++i) await r.drive(16);
  expect(r.a.world.tick).toBe(Math.floor((30 * 16 + 350 + 45 * 16 - r.a.delay) / 2.5));
  expect(r.a.world.stamp()).toBe(r.b.world.stamp());
});

it("recovers from a very short first render on a 30 Hz screen", async () => {
  const r = room();
  r.begin(1800);
  await r.drive(0);
  await r.drive(.1);
  for (let i = 0; i < 60; ++i) await r.drive(33);
  expect(r.a.phase).toBe("live");
  expect(r.a.world.tick).toBe(Math.floor((60 * 33 + .1 - r.a.delay) / 2.5));
  expect(r.a.world.stamp()).toBe(r.b.world.stamp());
});

it("agrees on launch, tick budget, car order, checkpoints and finish despite different clock origins", async () => {
  const r = room(), { a, b } = r;
  r.clock.transit = 30;
  r.pair();
  expect(a.session).toEqual(b.session);
  r.grid(427);
  expect(a.remaining).toBe(b.remaining);
  expect(a.delay).toBe(b.delay);
  expect(a.delay).toBeGreaterThanOrEqual(60);
  await r.drive(a.remaining - 1);
  expect(a.phase).toBe("lights");
  expect(a.world.tick).toBe(0);
  await r.drive(1 + a.delay + 25);
  expect(a.world.tick).toBe(10);
  expect(a.world.position).toEqual([21800, -40800]);
  expect(a.world.position).toEqual(b.world.position);
  await r.drive(0);
  expect(a.world.tick).toBe(10);
  for (let i = 0; i < 11; i++) await r.drive(100);
  for (const p of r.peers) {
    expect(p.phase).toBe("done");
    expect(p.result).toEqual({ tick: 427, winner: 0, reason: "Finish" });
    expect(p.checks.size).toBe(0);
  }
  expect(r.sent.filter(([, p]) => p[0] === "check").map(([, p]) => p[2])).toEqual([400, 400]);
});

it("keeps lights together after a slow timing probe and a late start message", async () => {
  const r = room();
  r.pair();
  r.clock.transit = 20;
  r.a.ready(world());
  r.b.ready(world());
  r.deliver((_, p) => {
    if (p[0] === "go") r.clock.t += 275;
    if (p[0] === "pong" && p[2] === 2) r.clock.t += 500;
  });
  expect(r.a.remaining).toBe(2925);
  expect(r.b.remaining).toBe(r.a.remaining);
  expect(r.a.delay).toBe(60);
  expect(r.b.delay).toBe(60);
  expect(r.b.rtt).toBe(40);
  await r.drive(r.a.remaining + r.a.delay + 25);
  expect(r.peers.map(p => p.world.tick)).toEqual([10, 10]);
});

it("rejects an unbounded launch time or repeated timing probe", () => {
  for (const kind of ["go", "ping"]) {
    const r = room();
    r.pair();
    r.a.ready(world());
    r.b.ready(world());
    r.deliver((_, p) => {
      if (kind === "go" && p[0] === kind) p[4] += 5000;
      if (kind === "ping" && p[0] === kind && p[2] === 1) p[2] = 0;
    });
    expect(r.b.phase).toBe("void");
  }
});

it("withholds controls until both peers commit and stalls if a disclosure is missing", async () => {
  const r = room();
  r.begin();
  r.clock.t += 100;
  r.a.pump();
  await r.settle(() => r.sent.some(([, p]) => p[0] === "c"));
  expect(r.sent.some(([, p]) => p[0] === "d")).toBe(false);
  expect(r.a.step()).toBeNull();
  r.b.pump();
  await r.settle(() => r.sent.some(([seat, p]) => seat === 1 && p[0] === "d"),
    (seat, p) => !(seat === 1 && p[0] === "d"));
  expect(r.a.step()).toBeNull();
  expect(r.a.world.tick).toBe(0);
  r.clock.t += 1000;
  r.a.pump();
  expect(r.a.phase).toBe("void");
});

it("voids a changed but otherwise legal control before either car can consume that input", async () => {
  const r = room();
  r.begin();
  await r.drive(100, (seat, p) => { if (seat === 1 && p[0] === "d" && p[2] === 0) p[4]++; });
  expect(r.a.error).toMatch(/changed after commitment/);
  expect(r.a.world.tick).toBe(0);
});

it("a complete valid commitment and disclosure cannot move to a different session", async () => {
  const previous = room(), next = room();
  previous.begin();
  await previous.drive(100);
  next.begin();
  await next.drive(100, (seat, p) => {
    if (seat !== 1 || p[2] !== 0 || !["c", "d"].includes(p[0])) return;
    const [, old] = previous.sent.find(([s, packet]) => s === seat && packet[0] === p[0] && packet[2] === 0);
    p.splice(0, p.length, ...old);
  });
  expect(next.a.error).toMatch(/changed after commitment/);
  expect(next.a.world.tick).toBe(0);
});

it("voids a race if a peer stops sending periodic checks but keeps driving", async () => {
  const r = room();
  r.begin(2000);
  for (let i = 0; i < 32; ++i) await r.drive(100, (_, p) => p[0] !== "check");
  for (const p of r.peers) {
    expect(p.phase).toBe("void");
    expect(p.result).toBeNull();
  }
});

it("compares grid, periodic and final states independently of claimed wins", async () => {
  const wrong = room();
  wrong.pair();
  wrong.a.ready(world());
  wrong.b.ready(world(100, 1));
  wrong.deliver();
  expect(wrong.peers.every(p => p.phase === "void")).toBe(true);

  const drift = room();
  drift.begin();
  drift.b.world.position[0]++;
  for (let i = 0; i < 11; i++) await drift.drive(100);
  expect(drift.peers.every(p => p.error?.includes("disagree"))).toBe(true);

  const fake = room();
  fake.begin(6);
  await fake.drive(100, (seat, p) => { if (seat === 1 && p[0] === "finish") p[3] = "claimed win"; });
  expect(fake.a.phase).toBe("void");
  expect(fake.a.result).toBeNull();
});

it("rejects replayed, malformed, out-of-order and implausibly early input", async () => {
  const hash = "1".repeat(64);
  for (const packet of [null, ["teleport", 1, 0, 3], ["c", 1, 0, "bad"], ["c", 2, 0, hash],
    ["c", 1, 1, hash], ["c", 1, 0, hash, 4], ["d", 1, 0, "f".repeat(32), 0, 0, 0, 0]]) {
    const r = room();
    r.begin();
    r.a.receive(packet);
    expect(r.a.phase).toBe("void");
  }
  const early = room();
  early.pair();
  early.grid();
  early.a.receive(["c", 1, 0, hash]);
  expect(early.a.phase).toBe("void");

  const duplicate = room();
  duplicate.begin();
  duplicate.a.receive(["c", 1, 0, hash]);
  expect(duplicate.a.phase).toBe("lights");
  duplicate.a.receive(["c", 1, 0, hash]);
  expect(duplicate.a.phase).toBe("void");

  for (const [index, value] of [[4, -32768], [5, 1.2], [6, 65536], [7, 63], [7, 32]]) {
    const r = room();
    r.begin();
    await r.drive(100, (seat, p) => { if (seat === 1 && p[0] === "d") p[index] = value; });
    expect(r.a.error).toMatch(/Unexpected driving data/);
  }
});

it("requires a fresh matching peer identity, event and round", async () => {
  const mirror = room();
  mirror.a.open();
  mirror.a.receive(mirror.sent[0][1]);
  expect(mirror.a.phase).toBe("void");
  const different = room();
  different.b.event = "old car";
  different.pair();
  expect(different.a.error).toMatch(/Different circuit/);

  const repeat = room();
  repeat.begin(4);
  await repeat.drive(100);
  expect(repeat.a.round).toBe(2);
  repeat.b.ready(world());
  repeat.deliver();
  expect(repeat.a.phase).toBe("done");
  repeat.a.ready(world());
  repeat.deliver();
  expect(repeat.a.phase).toBe("lights");
  await repeat.drive(repeat.a.remaining + repeat.a.delay + 25);
  expect(repeat.a.world.tick).toBe(10);
  repeat.a.receive(repeat.sent.find(([, p]) => p[0] === "c")[1]);
  expect(repeat.a.phase).toBe("void");
});

it("expires incomplete handshakes, excessive round trips and unconfirmed finishes", async () => {
  const none = room();
  none.clock.t += 12001;
  none.a.pump();
  expect(none.a.phase).toBe("void");

  const waiting = room();
  waiting.pair();
  waiting.a.ready(world());
  waiting.b.ready(world());
  waiting.deliver((_, p) => p[0] !== "pong");
  waiting.clock.t += 6001;
  waiting.a.pump();
  expect(waiting.a.phase).toBe("void");

  const slow = room();
  slow.clock.transit = 226;
  slow.pair();
  slow.grid();
  expect(slow.a.phase).toBe("void");

  const incomplete = room();
  incomplete.begin(5);
  await incomplete.drive(100, (_, p) => p[0] !== "finish");
  expect(incomplete.a.phase).toBe("confirm");
  expect(incomplete.a.result).toBeNull();
  incomplete.clock.t += 3501;
  incomplete.a.pump();
  expect(incomplete.a.phase).toBe("void");
  expect(incomplete.a.result).toBeNull();
});

it("confirms a retirement on the first group or later and treats two retirements as a draw", async () => {
  for (const [delay, both] of [[0, false], [100, false], [100, true]]) {
    const r = room();
    r.begin();
    if (delay) await r.drive(delay);
    r.a.retiring = true;
    r.b.retiring = both;
    await r.drive(125);
    for (const p of r.peers) {
      expect(p.phase).toBe("done");
      expect(p.result).toEqual({ winner: both ? -1 : 1, tick: delay ? 50 : 0, reason: "Retirement" });
    }
  }
});

it("a failed ready transmission cannot resurrect a disconnected session", () => {
  const r = room();
  r.pair();
  r.b.ready(world());
  r.deliver();
  r.a.send = () => false;
  r.a.ready(world());
  expect(r.a.phase).toBe("void");
});

it("checks up to twelve lobby echoes without costing a start tick or blocking Ready", () => {
  const r = room();
  r.pair();
  for (let i = 0; i < 15; ++i) {
    for (const p of r.peers) p.pump();
    r.clock.t += 31;
    r.deliver();
    r.clock.t += 205;
  }
  expect(r.a.testTimes).toEqual(Array(12).fill(31));
  expect(r.b.testTimes).toEqual(r.a.testTimes);
  r.grid();
  expect(r.peers.map(p => p.delay)).toEqual([25, 25]);
  expect(r.a.world.tick).toBe(0);

  const edge = room();
  edge.pair();
  edge.a.pump();
  edge.grid();
  expect(edge.a.phase).toBe("lights");
  edge.a.receive(["echo", 0]);
  expect(edge.a.phase).toBe("void");
});

it("binds the host grid to both sessions and rejects incompatible clients and swapped fields", () => {
  const r = room();
  r.a.cars = 4;
  r.pair();
  expect(r.b.cars).toBe(4);
  expect(r.a.session).toEqual(r.b.session);
  r.b.ready({ ...world(), sims: [{}, {}] });
  expect(r.b.phase).toBe("void");
  for (const [index, value] of [[1, 1], [1, 2], [5, 5]]) {
    const other = room();
    other.a.open();
    other.deliver((_, p) => { p[index] = value; });
    expect(other.b.phase).toBe("void");
  }
});

it("keeps one lap as the default and restricts three laps to direct host proposals", () => {
  for (const r of [room(), room({ laps: 3, relayed: true })]) {
    r.pair();
    expect(r.peers.map(p => p.laps)).toEqual([1, 1]);
    expect(r.sent.every(([, p]) => p.length === 6 && p[1] === RACE_REVISION)).toBe(true);
    expect(r.a.maxGroups).toBe(7200);
  }
  for (const [seat, relayed, laps] of [[1, false, 3], [0, true, 3], [0, false, 1], [0, false, 99]]) {
    const r = room({ relayed });
    r.peers[1 - seat].receive(["hello", THREE_LAP_REVISION, seat, r.a.event, "a".repeat(32), 2, laps]);
    expect(r.peers[1 - seat].phase).toBe("void");
  }
  const wrong = room({ laps: 3 });
  wrong.pair();
  wrong.b.ready(world());
  expect(wrong.b.phase).toBe("void");
});

it("agrees on the nine-minute timeout after precisely 21,600 verified input pairs", async () => {
  const r = room({ laps: 3 });
  r.pair();
  for (const p of r.peers) {
    p.sample = () => park;
    p.ready(new OnlineWorld((await create()).sims, club, THREE_LAP_REVISION));
  }
  r.deliver();
  r.clock.t += r.a.remaining;
  for (let i = 0; i < 5420 && r.a.phase !== "done" && r.a.phase !== "void"; ++i)
    await r.drive(i ? 100 : 0);
  for (const p of r.peers) {
    expect(p.phase).toBe("done");
    expect(p.result).toEqual({ reason: "Time limit", winner: -1, tick: 216000 });
    expect(p.next).toBe(21600);
    expect(p.reveal).toBe(21600);
    expect(p.checks.size).toBe(0);
    expect(p.frames.size).toBe(0);
  }
  expect(r.a.world.stamp()).toEqual(r.b.world.stamp());
}, 120000);

it.each([2, 4])("verifies a three-lap %i-car finish and reconstructs the guest's exact lap crossings", async cars => {
  const r = room({ laps: 3, cars });
  r.pair();
  expect(r.a.session).toEqual(r.b.session);
  const grid = async () => {
    const sims = (await create()).sims;
    if (cars === 4) sims.push(...(await create()).sims);
    return new OnlineWorld(sims, club, THREE_LAP_REVISION);
  };
  for (const p of r.peers) {
    expect(p.laps).toBe(3);
    expect(p.maxGroups).toBe(21600);
    const w = await grid();
    const driver = pilot(club, w.sims[p.seat], p.seat * 1100);
    p.sample = () => driver(w.states[p.seat]);
    p.ready(w);
    p.tape = new OnlineTape(p);
  }
  r.deliver();
  expect(r.a.phase).toBe("lights");
  r.clock.t += r.a.remaining;
  const marked = new Set();
  for (let i = 0; i < 21610 && r.a.phase !== "done" && r.a.phase !== "void"; ++i) {
    await r.drive(i ? 25 : 0);
    for (const p of r.peers) if (!marked.has(p) && p.world.completedLaps[p.seat] === p.seat + 1) {
      p.tape.mark();
      marked.add(p);
    }
  }
  expect(r.peers.map(p => p.phase)).toEqual(["done", "done"]);
  expect(r.a.result).toEqual(r.b.result);
  expect(r.a.result.reason).toBe("Finish");
  expect(r.a.result.tick).toBeGreaterThan(72000);
  expect(r.a.world.completedLaps[r.a.result.winner]).toBe(3);
  expect(r.a.world.stamp()).toEqual(r.b.world.stamp());
  const [host, guest] = r.peers.map(p => p.tape.finish(p));
  expect(guest).toMatchObject({ v: THREE_LAP_REVISION, laps: 3, cars });
  const comparison = compareReviews(guest, host);
  expect(comparison.kind).toBe("match");
  expect(comparison.marks).toHaveLength(1);
  const log = await importReview(new Blob([JSON.stringify(guest)]), r.b.event);
  const replay = await replayReview(log, await grid(), { extraTicks: comparison.marks.map(m => m.tick) });
  const laps = replay.highlights.filter(m => m.kind.startsWith("Lap ") && m.seats[0] === 1);
  expect(laps.map(m => m.kind)).toEqual(["Lap 2", "Lap 3"]);
  for (const m of [...laps, ...comparison.marks]) expect(replay.hasPoseAt(m.tick)).toBe(true);
  expect(replay.getEndTime()).toBe(r.b.result.tick / 400);
  expect(replay.pedalsAt(laps[1].tick)).toHaveLength(4);
  if (cars === 4) expect(replay.aiAt(laps[0].tick, 2)).toBeTruthy();
  for (const p of r.peers) {
    p.sample = () => inputs[p.seat];
    p.ready(await grid());
  }
  r.deliver();
  expect(r.peers.map(p => [p.phase, p.round, p.laps, ...p.world.completedLaps]))
    .toEqual(r.peers.map(() => ["lights", 2, 3, ...Array(cars).fill(0)]));
  r.clock.t += r.a.remaining;
  r.a.retiring = true;
  await r.drive(100);
  expect(r.peers.map(p => p.result)).toEqual(r.peers.map(() => ({ winner: 1, tick: 0, reason: "Retirement" })));
  r.grid(); // A rematch cannot downgrade to an unversioned one-lap world.
  expect(r.peers.map(p => p.phase)).toEqual(["void", "void"]);
}, 120000);

it("uses a short delay on good connections and invalidates fabricated start budgets", () => {
  for (const [transit, expected] of [[0, 25], [17.5, 55], [40, 100], [80, 180], [225, 470]]) {
    const r = room();
    r.clock.transit = transit;
    r.begin();
    for (const p of r.peers) {
      expect(p.rtt).toBe(transit * 2);
      expect(p.delay).toBe(expected);
    }
  }
  const r = room();
  r.pair();
  r.a.ready(world());
  r.b.ready(world());
  r.deliver((_, p) => { if (p[0] === "go") p[2] = 500; });
  expect(r.b.phase).toBe("void");
});

it("does not award a retired race to a disqualified opponent", async () => {
  const r = room();
  r.begin();
  for (const p of r.peers) p.world.out = [false, true, false, false];
  r.a.retiring = true;
  await r.drive(100);
  expect(r.peers.map(p => p.result?.winner)).toEqual([-1, -1]);
});

it("commits between frames without spending simulation ticks or duplicating a group", () => {
  vi.useFakeTimers();
  const r = room(), stamps = [];
  r.begin();
  r.a.sample = (dt, at, latest) => { stamps.push([at - r.a.zero, latest]); return inputs[0]; };
  r.a.pump();
  const observe = vi.fn();
  const stop = startInputClock(r.a, observe);
  try {
    const budget = r.a.budget;
    r.clock.t += 24;
    vi.advanceTimersByTime(25); // an early wake must recheck the deadline
    expect(stamps).toEqual([[0, true]]);
    expect(observe).not.toHaveBeenCalled();
    r.clock.t++;
    vi.advanceTimersByTime(1);
    expect(stamps.at(-1)).toEqual([25, true]);
    expect(r.a.world.tick).toBe(0);
    expect(r.a.budget).toBe(budget);
    r.a.pump();
    r.clock.t += 80;
    vi.advanceTimersByTime(25);
    r.a.pump();
    expect(stamps).toEqual([[0,true], [25,true], [50,false], [75,false], [100,true]]);
    expect(observe).toHaveBeenCalledTimes(2); // one read per due wake
    stop();
    r.clock.t += 100;
    vi.advanceTimersByTime(200);
    expect(stamps).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  } finally { stop(); r.a.fail(); vi.useRealTimers(); }
});

it("stops the timer and voids an overdue race before sending a backlog", () => {
  vi.useFakeTimers();
  const r = room();
  r.begin();
  r.a.pump();
  const stop = startInputClock(r.a);
  try {
    r.clock.t += 950;
    vi.advanceTimersByTime(1000);
    expect(r.a.phase).toBe("void");
    expect(r.a.world.tick).toBe(0);
    expect(r.a.next).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally { stop(); vi.useRealTimers(); }
});

it("times each verified 25 ms group at its first step using only this driver's clock", async () => {
  const r = room();
  r.begin();
  const { a, b, peers, clock } = r;
  const start = a.zero;
  clock.t += 4;
  for (const p of peers) p.pump();
  await r.settle(() => peers.every(p => p.frames.get(0)?.other));
  clock.t += 26;
  for (const p of peers) p.pump();
  await r.settle(() => peers.every(p => p.frames.get(1)?.other));
  clock.t += 80;
  for (const p of peers) {
    p.budget = 52.5;
    const see = vi.fn();
    while (p.step(see)) { /* group two has no input yet */ }
    const origin = p === b ? start + 71123 : start;
    expect(p.world.tick).toBe(20);
    expect(see.mock.calls).toEqual([[origin, origin + 4, origin + 110], [origin + 25, origin + 30, origin + 110]]);
    p.budget = 5;
    expect(p.step(see)).toBeNull();
    expect(see).toHaveBeenCalledTimes(2);
  }
});
