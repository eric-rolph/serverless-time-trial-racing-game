import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../assets/sim.wasm", () => ({ default: {} }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

import { createRefereeHandler, RaceRoom } from "../src/index.ts";
import { sqliteLedger } from "./ledger-in-sqlite.ts";

const origin = "https://referee.test", id = "AbC1234_56789-aX";
const create = () => createRefereeHandler({ simModule: {}, simBytes: new ArrayBuffer(0), trackBytes: new ArrayBuffer(0) });

describe("duel Worker route", () => {
  let ledger, actor, rooms, env, worker;
  beforeEach(() => {
    ledger = sqliteLedger();
    actor = vi.fn(() => new Response(null, { status: 204 }));
    rooms = { idFromName: name => name, get: vi.fn(() => ({ fetch: actor })) };
    env = { SESSION_SECRET: "local-test-only-referee", RACE_ROOM: rooms, REFEREE_LEDGER: ledger.binding };
    worker = create();
  });
  afterEach(() => ledger.db.close());

  function open(path = "/api/duel", headers = {}, base = origin, method = "GET") {
    const h = new Headers({ Origin: base, Upgrade: "websocket", "cf-connecting-ip": "192.0.2.7" });
    for (const [name, value] of Object.entries(headers)) value === null ? h.delete(name) : h.set(name, value);
    return worker.fetch(new Request(base + path, { headers: h, method }), env, {});
  }

  it("assigns the host, isolates origins and forwards only the public ID and upgrade", async () => {
    expect((await open("/api/duel", { Cookie: "private=value", Referer: origin + "/?room=DUMMY" })).status).toBe(204);
    const host = actor.mock.calls[0][0];
    const assigned = new URL(host.url).pathname.split("/").pop();
    expect(assigned).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(host.url).toBe(origin + "/_duel/host/" + assigned);
    expect([...host.headers]).toEqual([["upgrade", "websocket"]]);
    const path = "/api/duel/" + assigned;
    await open(path);
    expect(actor.mock.calls[1][0].url).toBe(origin + "/_duel/guest/" + assigned);
    const other = "https://staging.test";
    await open(path, {}, other);
    expect(rooms.get.mock.calls.flat()).toEqual([origin, origin, other].map(base => "duel:" + base + ":" + assigned));
  });

  it("requires a clean HTTPS socket, exact Origin, client IP and the room binding before admission", async () => {
    const guest = "/api/duel/" + id;
    for (const headers of [{ Origin: null }, { Origin: "null" }, { Origin: origin + ".other.test" },
      { Origin: "https://sub.referee.test" }, { Origin: origin + ":8443" }, { "cf-connecting-ip": null }])
      expect((await open(guest, headers)).status).toBe(403);
    expect((await open(guest, {}, "http://referee.test")).status).toBe(403);
    for (const path of [guest + "?key=fake", "/api/duel?", guest + "#fake"])
      expect((await open(path)).status).toBe(400);
    for (const header of ["Authorization", "Sec-WebSocket-Protocol"])
      expect((await open(guest, { [header]: "fake" })).status).toBe(400);
    for (const path of [guest + "/", guest + "a", guest.slice(0, -1), "/_duel/host/" + id])
      expect((await open(path)).status).toBe(404);
    expect((await open(guest, { Upgrade: null })).status).toBe(426);
    expect((await open(guest, {}, origin, "OPTIONS")).status).toBe(405);
    env.RACE_ROOM = undefined;
    expect((await open()).status).toBe(503);
    expect(actor).not.toHaveBeenCalled();
    expect(ledger.calls).toHaveLength(0);
  });

  it("shares one hashed subnet limit across host, guest and process restarts", async () => {
    for (let i = 0; i < 30; ++i) {
      if (i === 15) { ledger.restart(); worker = create(); }
      expect((await open(i % 2 ? "/api/duel/" + id : "/api/duel")).status).toBe(204);
    }
    const denied = await open("/api/duel/" + id, { "cf-connecting-ip": "192.0.2.8" });
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(actor).toHaveBeenCalledTimes(30);
    expect(ledger.db.prepare("SELECT DISTINCT bucket FROM rate_limits").all())
      .toEqual([{ bucket: expect.stringMatching(/^rl:duel:ip:[0-9a-f]{16}$/) }]);
    expect((await open("/api/duel", { "cf-connecting-ip": "192.0.3.7" })).status).toBe(204);
  });
});

it("uses live sockets only, cancels both peers on transport loss and fails closed after eviction", async () => {
  class Socket extends EventTarget {
    sent = [];
    accept() { this.readyState = 1; }
    send(text) { this.sent.push(JSON.parse(text)); }
    close(code) { this.closed = code; this.readyState = 3; }
  }
  vi.useFakeTimers();
  vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = new Socket(); constructor() { this[0].peer = this[1]; } });
  vi.stubGlobal("Response", class { constructor(_, init) { Object.assign(this, init); } });
  try {
    const room = new RaceRoom({});
    async function open(role, target = room) {
      const res = await target.fetch(new Request(origin + "/_duel/" + role + "/" + id, { headers: { Upgrade: "websocket" } }));
      expect(res.status).toBe(101);
      return res.webSocket.peer;
    }
    const host = await open("host"), guest = await open("guest");
    expect((await open("guest", new RaceRoom({}))).closed).toBe(4001);
    guest.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ t: "claim", key: host.sent[0].key }) }));
    expect(host.sent[1]).toEqual({ t: "claimed" });
    host.dispatchEvent(new Event("error"));
    guest.dispatchEvent(new Event("close"));
    expect([host.closed, guest.closed]).toEqual([4003, 4003]);
    expect((await open("guest")).closed).toBe(4001);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
