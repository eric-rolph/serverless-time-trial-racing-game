import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLapLog, fetchLeaderboard, fetchReplay, fmtMs, LapInputs, SessionManager } from "../public/js/lap.js";
import { packLog } from "../public/js/lap-store.js";
import { fnv1a64 } from "../public/js/track.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function loadFreshLap() {
  vi.resetModules();
  return import("../public/js/lap.js");
}

function makeDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MockWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.binaryType = "";
    this.sent = [];
    this.closed = false;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    new.target.instances.push(this);
  }
  send(data) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

describe("identity() localStorage resilience", () => {
  it.each(["", "x", "zzzz", "deadbeef"])(
    "recovers cleanly from corrupted sttr-ed25519-seed=%j",
    async (corrupt) => {
      const db = new Map([["sttr-ed25519-seed", corrupt]]);
      vi.stubGlobal("localStorage", {
        getItem: (k) => (db.has(k) ? db.get(k) : null),
        setItem: (k, v) => db.set(k, String(v)),
      });

      const lap = await loadFreshLap();
      const pub1 = await lap.myPubkeyHex();
      expect(pub1).toMatch(/^[0-9a-f]{64}$/);
      expect(db.get("sttr-ed25519-seed")).toMatch(/^[0-9a-f]{64}$/);
      // Stable across repeated calls
      expect(await lap.myPubkeyHex()).toBe(pub1);
    },
  );

  it("survives QuotaExceededError throwing localStorage using in-memory fallback seed", async () => {
    const quotaErr = Object.assign(new Error("QuotaExceededError"), { name: "QuotaExceededError" });
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw quotaErr;
      },
      setItem: () => {
        throw quotaErr;
      },
    });

    const lap = await loadFreshLap();
    const pub1 = await lap.myPubkeyHex();
    const pub2 = await lap.myPubkeyHex();
    expect(pub1).toMatch(/^[0-9a-f]{64}$/);
    expect(pub2).toBe(pub1);
  });
});

describe("submitLap WebSocket behavior & error paths", () => {
  function setupWsEnv(WsClass = MockWebSocket) {
    WsClass.instances = [];
    const db = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (db.has(k) ? db.get(k) : null),
      setItem: (k, v) => db.set(k, String(v)),
    });
    vi.stubGlobal("location", { protocol: "https:", host: "apex.example.test" });
    vi.stubGlobal("WebSocket", WsClass);
  }

  it("slices subarray Uint8Array accurately and forwards stages + proof to referee", async () => {
    setupWsEnv();
    const lap = await loadFreshLap();
    const backing = new Uint8Array(128);
    for (let i = 0; i < backing.length; i++) backing[i] = i & 0xff;
    const sub = backing.subarray(20, 68); // 48-byte subarray with non-zero byteOffset

    const stages = [];
    const submitPromise = lap.submitLap(sub, "SubarrayRacer", (s) => stages.push(s), {
      sessionToken: "tok.mac",
      behavior: { v: 1, simTicks: 10 },
    });

    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1), { timeout: 10_000 });
    const ws = MockWebSocket.instances[0];
    expect(ws.url).toBe("wss://apex.example.test/api/submit");
    expect(ws.binaryType).toBe("arraybuffer");

    ws.onopen();
    expect(ws.sent).toHaveLength(2);
    const hdr = JSON.parse(ws.sent[0]);
    expect(hdr.type).toBe("submit");
    expect(hdr.name).toBe("SubarrayRacer");
    expect(hdr.logBytes).toBe(48);
    expect(hdr.sessionToken).toBe("tok.mac");
    expect(hdr.behaviorJson).toBe(JSON.stringify({ v: 1, simTicks: 10 }));
    expect(typeof hdr.behaviorSig).toBe("string");

    expect(ws.sent[1]).toBeInstanceOf(ArrayBuffer);
    expect(ws.sent[1].byteLength).toBe(48);
    expect(new Uint8Array(ws.sent[1])).toEqual(sub);

    ws.onmessage({ data: JSON.stringify({ type: "ack", stage: "received" }) });
    ws.onmessage({ data: JSON.stringify({ type: "ack", stage: "verified" }) });
    ws.onmessage({ data: JSON.stringify({ type: "result", status: "accepted", rank: 1 }) });

    const res = await submitPromise;
    expect(res).toEqual({ type: "result", status: "accepted", rank: 1 });
    expect(stages).toEqual(["received", "verified"]);
    expect(ws.closed).toBe(true);
  });

  it("rejects on ws.onerror", async () => {
    setupWsEnv();
    const lap = await loadFreshLap();
    const p = lap.submitLap(new Uint8Array(32), "ErrTest");
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1), { timeout: 10_000 });
    MockWebSocket.instances[0].onerror(new Event("error"));
    await expect(p).rejects.toThrow("websocket error");
  });

  it("rejects on premature ws.onclose before result", async () => {
    setupWsEnv();
    const lap = await loadFreshLap();
    const p = lap.submitLap(new Uint8Array(32), "CloseTest");
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1), { timeout: 10_000 });
    const ws = MockWebSocket.instances[0];
    ws.onopen();
    ws.onmessage({ data: JSON.stringify({ type: "ack", stage: "received" }) });
    ws.onclose({ code: 1006 });
    await expect(p).rejects.toThrow(/connection closed before the referee answered \(1006\)/);
  });

  it("rejects on malformed referee JSON", async () => {
    setupWsEnv();
    const lap = await loadFreshLap();
    const p = lap.submitLap(new Uint8Array(32), "BadJsonTest");
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1), { timeout: 10_000 });
    const ws = MockWebSocket.instances[0];
    ws.onopen();
    ws.onmessage({ data: "{invalid-json" });
    await expect(p).rejects.toThrow("malformed referee response");
  });

  it("rejects if ws.send throws inside ws.onopen", async () => {
    class ThrowingWs extends MockWebSocket {
      send() {
        throw new Error("send buffer exploded");
      }
    }
    setupWsEnv(ThrowingWs);
    const lap = await loadFreshLap();
    const p = lap.submitLap(new Uint8Array(32), "ThrowSend");
    await vi.waitFor(() => expect(ThrowingWs.instances.length).toBe(1), { timeout: 10_000 });
    ThrowingWs.instances[0].onopen();
    await expect(p).rejects.toThrow("send buffer exploded");
  });
});

describe("LapInputs in a race longer than a counted lap", () => {
  it("goes on counting past its limit without an error, and keeps what it has", () => {
    const inputs = new LapInputs(4), log = (n) => { for (let i = 0; i < n; i++) inputs.push({ steer: i, throttle: 1, brake: 0, flags: 0 }); };
    log(4);
    const full = Uint8Array.from(inputs.bytes);
    expect(full).toHaveLength(32);
    expect(() => log(1000)).not.toThrow();
    expect(inputs.length).toBe(1004);
    expect(Uint8Array.from(inputs.bytes)).toEqual(full);
    inputs.clear(); log(2);
    expect(inputs.bytes).toHaveLength(16);
  });
});

describe("fmtMs edge cases", () => {
  it("formats zero, negative, non-finite, and minute-carry rounding cleanly", () => {
    expect(fmtMs(0)).toBe("0:00.000");
    expect(fmtMs(-5)).toBe("0:00.000");
    expect(fmtMs(NaN)).toBe("0:00.000");
    expect(fmtMs(Infinity)).toBe("0:00.000");
    expect(fmtMs(-Infinity)).toBe("0:00.000");
    expect(fmtMs(59999.6)).toBe("1:00.000");
    expect(fmtMs(61234.4)).toBe("1:01.234");
  });
});

describe("SessionManager lifecycle & generation races", () => {
  it("locks activeLapSession across mid-lap fetches and rotates cleanly on consume()", async () => {
    let nowMs = 1_000;
    let seq = 0;
    const states = [];
    const fetchFn = vi.fn(async () => {
      seq++;
      return { token: `tok-${seq}.mac`, sid: `sid-${seq}` };
    });

    const mgr = new SessionManager({
      fetchFn,
      now: () => nowMs,
      ttlMs: 10_000,
      onStateChange: (st) => states.push(st),
    });

    await mgr.refresh();
    expect(mgr.state).toBe("ready");
    expect(mgr.current.sid).toBe("sid-1");

    // Lock session for the active lap
    const locked = mgr.snapshotForLap();
    expect(locked.sid).toBe("sid-1");
    expect(mgr.activeLapSession).toBe(locked);

    // Mid-lap TTL expires and a background refresh fetches sid-2
    nowMs += 15_000;
    await mgr.refresh();
    expect(mgr.current.sid).toBe("sid-2");
    // Active lap snapshot MUST remain pinned to sid-1
    expect(mgr.activeLapSession.sid).toBe("sid-1");
    expect(mgr.snapshotForLap().sid).toBe("sid-1");

    // Consuming a proof never starts another request. A newer challenge stays available.
    const used = mgr.consume();
    expect(used.sid).toBe("sid-1");
    expect(mgr.activeLapSession).toBeNull();
    expect(mgr.inFlight).toBeNull();
    expect(mgr.current.sid).toBe("sid-2");
    expect(states).toContain("ready");
  });

  it("discards stale in-flight fetch responses when refresh(true) supersedes them", async () => {
    const d1 = makeDeferred();
    const d2 = makeDeferred();
    const queue = [d1, d2];
    const fetchFn = vi.fn(() => queue.shift().promise);

    const mgr = new SessionManager({ fetchFn, now: () => 5000 });

    const p1 = mgr.refresh(true);
    const p2 = mgr.refresh(true);

    // Newer generation (d2) resolves first
    d2.resolve({ token: "new.mac", sid: "sid-new" });
    await p2;
    expect(mgr.state).toBe("ready");
    expect(mgr.current.sid).toBe("sid-new");

    // Stale generation (d1) resolves AFTER d2 -> MUST NOT overwrite current
    d1.resolve({ token: "old.mac", sid: "sid-old" });
    await p1;
    expect(mgr.current.sid).toBe("sid-new");
    expect(mgr.state).toBe("ready");

    // Same for stale rejection: start d3 (fails later) and d4 (succeeds first)
    const d3 = makeDeferred();
    const d4 = makeDeferred();
    queue.push(d3, d4);
    const p3 = mgr.refresh(true);
    const p4 = mgr.refresh(true);
    d4.resolve({ token: "newest.mac", sid: "sid-newest" });
    await p4;
    d3.reject(new Error("stale network timeout"));
    await p3;
    expect(mgr.current.sid).toBe("sid-newest");
    expect(mgr.state).toBe("ready");
  });

  it("clears expired _current and transitions offline on malformed 200 payload {}", async () => {
    let nowMs = 1_000;
    const responses = [{ token: "tok-1.mac", sid: "sid-1" }, {}];
    const fetchFn = vi.fn(async () => responses.shift());

    const mgr = new SessionManager({
      fetchFn,
      now: () => nowMs,
      ttlMs: 10_000,
    });

    await mgr.refresh();
    expect(mgr.state).toBe("ready");
    expect(mgr.current?.sid).toBe("sid-1");

    // Expire _current and return a malformed 200 payload lacking token/sid
    nowMs += 15_000;
    const res = await mgr.refresh();
    expect(res).toBeNull();
    expect(mgr.state).toBe("offline");
    expect(mgr.current).toBeNull();
    expect(mgr.snapshotForLap()).toBeNull();
  });
});

describe("leaderboard ghost identity", () => {
  const circuit = Uint8Array.of(1), track = fnv1a64(circuit).toString(16).padStart(16, "0");
  const player = "b".repeat(16), sim = "c".repeat(16);
  const lap = (n, setup) => buildLapLog(circuit, Array(n).fill({ steer: 0, throttle: 0, brake: 0, flags: 0 }), 0n, n, setup);

  it("keeps equal times on different layouts distinct and refuses a mixed deployment", async () => {
    const bytes = lap(32400);
    const fetch = vi.fn(async url => {
      const requested = new URL(url, "https://test.invalid").searchParams.get("event");
      return new Response(bytes, { headers: requested ? { "x-event-hash": requested } : {} });
    });
    vi.stubGlobal("fetch", fetch);
    const previous = `${track}-${sim}-w5`, next = `${track}-${sim}-w6`;
    for (const event of [previous, next]) {
      expect(await fetchReplay(player, track, 81000, event)).toEqual(bytes.buffer);
      expect(fetch.mock.lastCall[0]).toContain("event=" + event);
    }
    fetch.mockResolvedValueOnce(new Response(bytes, { headers: { "x-event-hash": previous } }));
    await expect(fetchReplay(player, track, 81000, next)).rejects.toThrow(/event/);
    fetch.mockResolvedValueOnce(new Response(bytes));
    await expect(fetchReplay(player, track, 81000, next)).rejects.toThrow(/event/);
    expect(await fetchReplay(player, track, 81000)).toEqual(bytes.buffer);
  });

  it("checks the selected time even when an older Worker returns a different lap with HTTP 200", async () => {
    const event = `${track}-${sim}-w6`;
    const headers = { "x-event-hash": event };
    const faster = lap(32400), slower = lap(32401, { wing: 1, bias: -1, gearing: 0 });
    const packed = await packLog(slower);
    const fetch = vi.fn(async () => new Response(packed, { headers }));
    vi.stubGlobal("fetch", fetch);
    // 32,401 ticks at 400 Hz is 81,002.5 ms, rounded up by the referee.
    expect(await fetchReplay(player, track, 81003, event)).toEqual(slower.buffer);
    expect(await fetchReplay(player, track)).toEqual(slower.buffer);
    const downloadSize = async (ms) => (await fetchReplay(player, track, ms, event)).byteLength;
    await expect(downloadSize(81000)).rejects.toThrow(/time/);
    fetch.mockResolvedValueOnce(new Response(faster, { headers }));
    await expect(downloadSize(81003)).rejects.toThrow(/time/);
    fetch.mockResolvedValueOnce(new Response('{"error":"replay_time_mismatch"}', { status: 409 }));
    await expect(downloadSize(81003)).rejects.toThrow(/time/);
  });
});

describe("fetchLeaderboard cache behavior", () => {
  it("uses the same shared leaderboard URL for explicit refreshes", async () => {
    const entries = [{ name: "ApexDriver", ms: 61234, pubkey: "aa".repeat(32) }];
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ entries }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const cached = await fetchLeaderboard();
    expect(cached).toEqual(entries);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/leaderboard", { cache: "default", signal: expect.any(AbortSignal) });

    const fresh = await fetchLeaderboard({ fresh: true });
    expect(fresh).toEqual(entries);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/leaderboard");
    expect(init).toEqual({ cache: "reload", signal: expect.any(AbortSignal) });
  });
});
