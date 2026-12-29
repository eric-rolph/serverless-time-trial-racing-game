/// <reference types="node" />
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import process from "node:process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../assets/sim.wasm", () => ({ default: {} as WebAssembly.Module }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

import type { RuntimeBehaviorV1 } from "../src/behavior";
import { computeLapFingerprint, findReplayClone } from "../src/fingerprint";
import { analyzeTelemetry } from "../src/heuristics";
import { createRefereeHandler, type Env } from "../src/index";
import { resetLeaderboardCache, type LeaderboardEntry } from "../src/leaderboard";
import {
  b64encode,
  BEHAVIOR_DOMAIN_TAG,
  fnv1a64,
  hex64,
  MAX_LOG_BYTES,
  parseLapLog,
  SIGNING_DOMAIN_TAG,
  TICK_RATE,
  ticksToMs,
} from "../src/protocol";
import { replayLap, resetReplayCache } from "../src/replay";
import { resetSessionSecretCache } from "../src/session";
// @ts-expect-error Node script without .d.ts
import { sweepPending } from "../../tools/validate_pending.mjs";
// @ts-expect-error browser ES module without .d.ts
import { speedPlan } from "../public/js/guide-lap.js";
// @ts-expect-error browser ES module without .d.ts
import { buildLapLog, LapInputs } from "../public/js/lap.js";
// @ts-expect-error browser ES module without .d.ts
import { unpackLog } from "../public/js/lap-store.js";
// @ts-expect-error browser ES module without .d.ts
import { formatRejection } from "../public/js/rejection.js";
// @ts-expect-error browser ES module without .d.ts
import { Sim, STATUS } from "../public/js/sim.js";
// @ts-expect-error browser ES module without .d.ts
import { circuitGuide, parseTrack } from "../public/js/track.js";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";
import { sqliteLedger } from "./ledger-in-sqlite";

const enc = new TextEncoder();
const dec = new TextDecoder();
const SESSION_SECRET = "integration-test-hmac-secret-32bytes";

// ---- In-memory WebSocketPair & Workers 101 Response shim --------------------

class MockSocket {
  readyState = 1; // OPEN
  peer: MockSocket | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();
  private accepted = false;
  private inboundQueue: unknown[] = [];

  accept(): void {
    this.accepted = true;
    while (this.inboundQueue.length > 0 && this.readyState === 1) {
      const data = this.inboundQueue.shift();
      this.emit("message", { data });
    }
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  private emit(type: string, ev: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) fn(ev);
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== 1) throw new Error("WebSocket is closed");
    const target = this.peer;
    if (!target || target.readyState !== 1) return;
    queueMicrotask(() => {
      if (target.readyState !== 1) return;
      if (!target.accepted) {
        target.inboundQueue.push(data);
        return;
      }
      target.emit("message", { data });
    });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    const target = this.peer;
    queueMicrotask(() => {
      this.emit("close", { code, reason });
      if (target && target.readyState !== 3) {
        target.readyState = 3;
        target.emit("close", { code, reason });
      }
    });
  }
}

class MockWebSocketPair {
  0: MockSocket;
  1: MockSocket;
  constructor() {
    const a = new MockSocket();
    const b = new MockSocket();
    a.peer = b;
    b.peer = a;
    this[0] = a;
    this[1] = b;
  }
}

// ---- In-memory KVNamespace mock ---------------------------------------------

interface StoredKVRecord {
  value: string | ArrayBuffer;
  metadata?: unknown;
  expirationTtl?: number;
}

interface MockKVHandle {
  kv: KVNamespace;
  store: Map<string, StoredKVRecord>;
  counts: { get: number; put: number; delete: number; list: number };
  onGet?: (key: string) => void;
  beforePut?: (key: string) => Promise<void>;
}

function createMockKV(): MockKVHandle {
  const store = new Map<string, StoredKVRecord>();
  const counts = { get: 0, put: 0, delete: 0, list: 0 };
  const handle: MockKVHandle = {
    store,
    counts,
    kv: null as unknown as KVNamespace,
  };

  handle.kv = {
    get: async (key: string, type?: string) => {
      counts.get++;
      handle.onGet?.(key);
      const rec = store.get(key);
      if (!rec) return null;
      if (type === "arrayBuffer") {
        if (rec.value instanceof ArrayBuffer) return rec.value.slice(0);
        return enc.encode(rec.value).buffer;
      }
      const str = rec.value instanceof ArrayBuffer ? dec.decode(rec.value) : rec.value;
      return type === "json" ? JSON.parse(str) : str;
    },
    put: async (
      key: string,
      value: string | ArrayBuffer | ArrayBufferView,
      opts?: { metadata?: unknown; expirationTtl?: number },
    ) => {
      if (handle.beforePut) await handle.beforePut(key);
      counts.put++;
      let stored: string | ArrayBuffer;
      if (typeof value === "string") {
        stored = value;
      } else if (value instanceof ArrayBuffer) {
        stored = value.slice(0);
      } else {
        stored = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
      }
      store.set(key, {
        value: stored,
        metadata: opts?.metadata,
        expirationTtl: opts?.expirationTtl,
      });
    },
    delete: async (key: string) => {
      counts.delete++;
      store.delete(key);
    },
    list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) => {
      counts.list++;
      return {
        keys: [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .slice(0, limit)
          .map(([name, rec]) => (rec.metadata !== undefined ? { name, metadata: rec.metadata } : { name })),
        list_complete: true,
        cacheStatus: null,
      };
    },
  } as unknown as KVNamespace;

  return handle;
}

function createExecCtx() {
  const tasks: Promise<unknown>[] = [];
  const ctx: ExecutionContext = {
    waitUntil(p: Promise<unknown>) {
      tasks.push(p);
    },
    passThroughOnException() {
      // no-op
    },
  } as unknown as ExecutionContext;
  return {
    ctx,
    async flush() {
      while (tasks.length > 0) {
        const batch = tasks.splice(0);
        await Promise.all(batch);
      }
    },
  };
}

// ---- Crypto & real-lap synthesis helpers ------------------------------------

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

async function makeDriverKeypair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  const pubHex = [...pub].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { priv: kp.privateKey, pub, pubB64: b64encode(pub), pubHex };
}

async function signTagged(priv: CryptoKey, tag: string, payload: Uint8Array): Promise<string> {
  const t = enc.encode(tag);
  const msg = new Uint8Array(t.length + payload.length);
  msg.set(t, 0);
  msg.set(payload, t.length);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, priv, msg));
  return b64encode(sig);
}

/** Drive a genuine completed lap on real sim.wasm + track.bin with human-like
 *  correlated micro-drift, ±4 count ADC noise, and 8-tick auto-shifter pulses
 *  so it passes BOTH physics replay AND all anti-TAS telemetry heuristics cleanly. */
async function synthesizeCleanRealLap(
  simModule: WebAssembly.Module,
  trackBytes: Uint8Array,
  seed = 1337,
  lateral = 7.5,
  braking = 6.2,
  /** Metres beside the line between a third and a half of the lap: a driver who takes the grass there. */
  wide = 0,
): Promise<Uint8Array> {
  const trackBuf = trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength);
  const track = parseTrack(trackBuf);
  const speeds = speedPlan(track, lateral, braking);
  const { lineOff } = circuitGuide(track);
  const route = track.center.map(([x, , z]: [number, number, number], i: number) => {
    const [tx, , tz] = track.tangent[i];
    const offset = 0.55 * lineOff[i] + (i > track.S / 3 && i < track.S / 2 ? wide : 0);
    return [x + tz * offset, z - tx * offset];
  });

  const sim = await Sim.instantiate(simModule);
  sim.loadTrack(track.bytes, false);
  const ticks = new LapInputs(TICK_RATE * 180);
  const rnd = lcg(seed);
  const clamp = (v: number, hi = 1) => Math.max(0, Math.min(hi, v));

  let s = sim.state();
  let throttle = 0;
  let brake = 0;
  let steer = 0;
  let handDrift = 0;
  let footDrift = 0;
  let cooldown = 0;
  let pulseTicks = 0;
  let pulseBit = 0;

  for (let t = 0; t < TICK_RATE * 180; ++t) {
    // Correlated neuromuscular micro-drift + realistic ±4-count 16-bit encoder floor
    handDrift = 0.96 * handDrift + (rnd() - 0.5) * 0.0022;
    footDrift = 0.95 * footDrift + (rnd() - 0.5) * 0.002;
    const adcSteer = (rnd() - 0.5) * (8 / 32767);
    const adcPedal = (rnd() - 0.5) * (8 / 65535);

    let flags = 0;
    if (t < 1600) {
      // Smooth 4 s steering-lock check on the starting grid (brake held) so
      // 64-bin steering variance clears fingerprint.ts's 0.08 steerStd gate.
      steer = 0.58 * Math.sin((2 * Math.PI * t) / 1600);
      throttle = 0;
      brake = 0.78 + 0.08 * Math.sin((2 * Math.PI * t) / 800);
    } else {
      const station = Math.round(s.lapProgress * track.S);
      const lookahead = Math.max(4, Math.round((5 + 0.45 * s.speed) / 2.5));
      const target = route[(station + lookahead) % track.S];
      const dx = target[0] - s.pos[0];
      const dz = target[1] - s.pos[2];
      const [x, y, z, w] = s.quat;
      const side = dx * (1 - 2 * (y * y + z * z)) + dz * 2 * (x * z - y * w);
      const forward = dx * 2 * (x * z + y * w) + dz * (1 - 2 * (x * x + y * y));
      const aim = Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6);
      steer += Math.max(-0.007, Math.min(0.007, aim - steer));

      const v = speeds[(station + 2) % track.S];
      const error = v - s.speed;
      const floor = Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio);
      const spin = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
      const gas = clamp(0.13 + 0.28 * error, spin > 0.15 ? 0.38 : 0.96);
      const pressure = clamp(-0.24 * error, floor < -0.22 ? 0.25 : 0.59);
      throttle += (gas - throttle) * 0.04;
      brake += (pressure - brake) * 0.055;

      // 8-tick auto-shifter pulse matching worker/public/js/input.js AUTO_PULSE_S
      if (pulseTicks > 0) {
        flags = pulseBit;
        pulseTicks--;
      } else if (--cooldown <= 0) {
        if (sim.rpm() > 7050 && sim.gear() < 6) {
          pulseBit = 2;
          pulseTicks = 7;
          flags = 2;
          cooldown = 150;
        } else if (sim.rpm() < 4400 && sim.gear() > 1) {
          pulseBit = 4;
          pulseTicks = 7;
          flags = 4;
          cooldown = 150;
        }
      }
    }

    const q = {
      steer: Math.max(-32767, Math.min(32767, Math.round((steer + handDrift + adcSteer) * 32767))),
      throttle: Math.max(0, Math.min(65535, Math.round((throttle + (throttle > 0.05 ? footDrift + adcPedal : 0)) * 65535))),
      brake: Math.max(
        0,
        Math.min(65535, Math.round((brake + (brake > 0.05 ? footDrift * 0.5 + adcPedal : 0)) * 65535)),
      ),
      flags,
    };
    const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    ticks.push(q);
    s = sim.state();
    if (!wide && status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.OFF_TRACK)) {
      throw new Error(`clean lap went invalid at tick ${t} (status=0x${status.toString(16)})`);
    }
    if (status & STATUS.LAP_COMPLETE) {
      return buildLapLog(track.bytes, ticks, sim.stateHash(), sim.lapTimeTicks()) as Uint8Array;
    }
  }
  throw new Error("clean lap did not complete within 180s budget");
}

/** Synthesize a short crash/off-track lap (invalid or incomplete) for warm-cache testing. */
async function synthesizeCrashLap(simModule: WebAssembly.Module, trackBytes: Uint8Array): Promise<Uint8Array> {
  const sim = await Sim.instantiate(simModule);
  sim.loadTrack(trackBytes, false);
  const ticks = new LapInputs(1200);
  for (let t = 0; t < 1200; t++) {
    const q = { steer: t > 100 ? 28000 : 0, throttle: 65535, brake: 0, flags: 0 };
    sim.step(q.steer, q.throttle, q.brake, q.flags);
    ticks.push(q);
  }
  return buildLapLog(trackBytes, ticks, sim.stateHash(), 1200) as Uint8Array;
}

function buildCleanBehavior(rawLap: Uint8Array, sessionId?: string): RuntimeBehaviorV1 {
  const parsed = parseLapLog(rawLap);
  const simMs = ticksToMs(parsed.tickCount);
  const s1 = Math.floor(simMs / 3);
  const s2 = Math.floor(simMs / 3);
  const s3 = simMs - s1 - s2;
  const frameCount = Math.max(300, Math.round(simMs / 16.67));
  return {
    v: 1,
    client: "web",
    inputMode: "analog",
    logHash: hex64(fnv1a64(rawLap)),
    ...(sessionId ? { sessionId } : {}),
    simTicks: parsed.tickCount,
    simDurationMs: simMs,
    wallDurationMs: simMs + 120,
    pauseDurationMs: 0,
    focusLossCount: 0,
    sectorWallMs: [s1 + 40, s2 + 40, s3 + 40],
    sectorSimMs: [s1, s2, s3],
    frameCount,
    frameDtMeanMs: 16.67,
    frameDtStdMs: 0.72,
    maxTickBatch: 8,
    singleTickFrameRatio: 0,
    rawInputEvents: 0,
    untrustedEventCount: 0,
    uniquePadTimestamps: Math.max(100, frameCount - 10),
    keyPressCount: 0,
    keyDwellMinMs: 0,
    keyDwellMeanMs: 0,
    keyDwellCv: 0,
    subHumanTapCount: 0,
    rawSteerChanges: Math.max(100, Math.floor(parsed.tickCount * 0.9)),
  };
}

// ---- Test suite -------------------------------------------------------------

describe("worker referee end-to-end integration", () => {
  const OrigResponse = globalThis.Response;
  let simBytes: Uint8Array;
  let trackBytes: Uint8Array;
  let simModule: WebAssembly.Module;
  let simHashHex: string;
  let trackHashHex: string;
  let eventHashHex: string;
  let cleanLapRaw: Uint8Array;
  let cleanLapMs: number;
  let crashLapRaw: Uint8Array;
  let handler: ExportedHandler<Env>;
  let clockMs = 1_750_000_000_000;

  beforeAll(async () => {
    class WorkersResponse extends OrigResponse {
      readonly webSocket: WebSocket | null = null;
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket | null }) {
        if (init?.status === 101) {
          super(null, { ...init, status: 200 });
          Object.defineProperty(this, "status", { value: 101, enumerable: true });
          Object.defineProperty(this, "webSocket", { value: init.webSocket ?? null, enumerable: true });
        } else {
          super(body, init);
        }
      }
    }
    vi.stubGlobal("Response", WorkersResponse);
    vi.stubGlobal("WebSocketPair", MockWebSocketPair);

    simBytes = Uint8Array.from(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    trackBytes = Uint8Array.from(
      readFileSync(new URL("../../assets/tracks/week-902651/track.bin", import.meta.url)),
    );
    const WasmModuleCtor = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
    simModule = new WasmModuleCtor(simBytes);
    simHashHex = hex64(fnv1a64(simBytes));
    trackHashHex = hex64(fnv1a64(trackBytes));
    eventHashHex = `${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION}`;

    cleanLapRaw = await synthesizeCleanRealLap(simModule, trackBytes, 1337);
    const parsedClean = parseLapLog(cleanLapRaw);
    cleanLapMs = ticksToMs(parsedClean.tickCount);
    // Sanity-check that our real synthesized lap passes all heuristics cleanly
    const hv = analyzeTelemetry(parsedClean.steer, parsedClean.throttle, parsedClean.brake, parsedClean.flags, {
      inputMode: "analog",
    });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);

    crashLapRaw = await synthesizeCrashLap(simModule, trackBytes);
    handler = createRefereeHandler({ simModule, simBytes, trackBytes });
  }, 60_000);

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    resetReplayCache();
    resetLeaderboardCache();
    resetSessionSecretCache();
    clockMs = 1_750_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clockMs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeEnv(kv: KVNamespace, extra: Partial<Env> = {}): Env {
    return { LEADERBOARD: kv, SESSION_SECRET, ...extra };
  }

  async function req(
    path: string,
    env: Env,
    init?: RequestInit,
  ): Promise<{ resp: Response; flush: () => Promise<void> }> {
    const { ctx, flush } = createExecCtx();
    const request = new Request(`https://referee.test${path}`, init);
    const resp = await handler.fetch!(request as unknown as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    return { resp, flush };
  }

  async function openSubmitWs(env: Env, upgradeHeader = "websocket") {
    const { ctx, flush } = createExecCtx();
    const request = new Request("https://referee.test/api/submit", {
      headers: { Upgrade: upgradeHeader },
    });
    const resp = await handler.fetch!(request as unknown as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    expect(resp.status).toBe(101);
    const ws = resp.webSocket as unknown as MockSocket;
    expect(ws).toBeTruthy();

    const messages: Array<Record<string, unknown>> = [];
    let closed = false;
    let closeCode: number | undefined;
    let resolveClose!: () => void;
    const closedPromise = new Promise<void>((r) => {
      resolveClose = r;
    });
    ws.addEventListener("message", (ev: unknown) => {
      const data = (ev as { data: string }).data;
      messages.push(JSON.parse(data) as Record<string, unknown>);
    });
    ws.addEventListener("close", (ev: unknown) => {
      closed = true;
      closeCode = (ev as { code?: number })?.code;
      resolveClose();
    });
    ws.accept();
    return {
      ws,
      messages,
      isClosed: () => closed,
      getCloseCode: () => closeCode,
      async waitForDone() {
        await closedPromise;
        await flush();
        return messages;
      },
      flush,
    };
  }

  async function issueSession(env: Env) {
    const { resp } = await req("/api/session", env);
    expect(resp.status).toBe(200);
    return (await resp.json()) as { token: string; sid: string; issuedAtMs: number; track: string; sim: string };
  }

  async function submitSignedLap(
    env: Env,
    kp: Awaited<ReturnType<typeof makeDriverKeypair>>,
    rawLap: Uint8Array,
    opts: {
      name?: string;
      sessionToken?: string;
      behavior?: RuntimeBehaviorV1;
      upgradeHeader?: string;
      /** Close the connection when this stage is reported, as a train in a tunnel does. */
      cutAt?: string;
    } = {},
  ) {
    const sig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, rawLap);
    const header: Record<string, unknown> = {
      type: "submit",
      pubkey: kp.pubB64,
      sig,
      name: opts.name ?? "driver",
      logBytes: rawLap.byteLength,
    };
    if (opts.sessionToken !== undefined) header.sessionToken = opts.sessionToken;
    if (opts.behavior !== undefined) {
      const bJson = JSON.stringify(opts.behavior);
      header.behaviorJson = bJson;
      header.behaviorSig = await signTagged(kp.priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));
    }
    const conn = await openSubmitWs(env, opts.upgradeHeader ?? "websocket");
    if (opts.cutAt) {
      conn.ws.addEventListener("message", (ev) => {
        const msg = JSON.parse((ev as { data: string }).data) as { stage?: string };
        if (msg.stage === opts.cutAt) conn.ws.close(1006);
      });
    }
    conn.ws.send(JSON.stringify(header));
    conn.ws.send(rawLap.slice().buffer);
    return conn.waitForDone();
  }

  it("handles all HTTP endpoints, ETag 304 revalidation, diagnostics limits, and Upgrade validation", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);

    // GET /
    const root = (await req("/", env)).resp;
    expect(root.status).toBe(200);
    const rootJson = (await root.json()) as Record<string, unknown>;
    expect(rootJson.service).toBe("sttr-referee");
    expect(rootJson.sim).toBe(simHashHex);
    expect(rootJson.track).toBe(trackHashHex);

    // GET /api/session -> 200 + 0 KV writes + POST 405
    mockKv.counts.put = 0;
    const sessResp = (await req("/api/session", env)).resp;
    expect(sessResp.status).toBe(200);
    expect(sessResp.headers.get("cache-control")).toBe("no-store");
    expect(mockKv.counts.put).toBe(0);
    const sessBody = (await sessResp.json()) as { token: string; sid: string; track: string; sim: string };
    expect(sessBody.token).toContain(".");
    expect(sessBody.track).toBe(trackHashHex);
    expect(sessBody.sim).toBe(simHashHex);
    expect((await req("/api/session", env, { method: "POST" })).resp.status).toBe(405);

    // GET /api/sim/current & /api/track/current -> 200 + ETag 304
    const simResp = (await req("/api/sim/current", env)).resp;
    expect(simResp.status).toBe(200);
    expect(simResp.headers.get("x-sim-hash")).toBe(simHashHex);
    expect(simResp.headers.get("x-event-hash")).toBe(eventHashHex);
    const simEtag = simResp.headers.get("etag")!;
    expect(simEtag).toBe(`"${simHashHex}"`);
    expect((await simResp.arrayBuffer()).byteLength).toBe(simBytes.byteLength);
    const sim304 = (await req("/api/sim/current", env, { headers: { "if-none-match": simEtag } })).resp;
    expect(sim304.status).toBe(304);

    const trkResp = (await req("/api/track/current", env)).resp;
    expect(trkResp.status).toBe(200);
    expect(trkResp.headers.get("x-track-hash")).toBe(trackHashHex);
    const trkEtag = trkResp.headers.get("etag")!;
    expect(trkEtag).toBe(`"${trackHashHex}"`);
    expect((await trkResp.arrayBuffer()).byteLength).toBe(trackBytes.byteLength);
    const trk304 = (await req("/api/track/current", env, { headers: { "if-none-match": `W/${trkEtag}` } })).resp;
    expect(trk304.status).toBe(304);

    // GET /api/leaderboard -> 200 + cache-control + 400 bad hash
    const lbResp = (await req("/api/leaderboard", env)).resp;
    expect(lbResp.status).toBe(200);
    expect(lbResp.headers.get("cache-control")).toContain("max-age=15");
    const lbBody = (await lbResp.json()) as Record<string, unknown>;
    expect(lbBody).toMatchObject({
      track: trackHashHex,
      sim: simHashHex,
      entries: [],
    });
    expect(typeof lbBody.digest).toBe("string");
    expect((lbBody.digest as string)).toMatch(/^[0-9a-f]{64}$/);
    expect((lbBody.rotation as Record<string, unknown>)?.periodDays).toBe(3);
    expect((await req("/api/leaderboard?track=not-a-hash", env)).resp.status).toBe(400);
    expect((await req("/api/leaderboard?track=0000000000000000", env)).resp.status).toBe(409);

    // GET /api/replay -> 400 bad id, 404 missing
    expect((await req("/api/replay?player=short", env)).resp.status).toBe(400);
    expect((await req("/api/replay?player=0123456789abcdef", env)).resp.status).toBe(404);

    // POST /api/diag -> 200 valid JSON / 400 bad JSON / 405 GET / 413 >16KB
    expect((await req("/api/diag", env, { method: "GET" })).resp.status).toBe(405);
    expect((await req("/api/diag", env, { method: "POST", body: "{not-json" })).resp.status).toBe(400);
    const okDiag = (await req("/api/diag", env, { method: "POST", body: JSON.stringify({ pad: "dd1" }) })).resp;
    expect(okDiag.status).toBe(200);
    const diagBody = (await okDiag.json()) as { key: string };
    expect(diagBody.key).toMatch(/^diag:/);
    expect(mockKv.store.has(diagBody.key)).toBe(true);
    const bigBody = JSON.stringify({ junk: "x".repeat(17_000) });
    expect((await req("/api/diag", env, { method: "POST", body: bigBody })).resp.status).toBe(413);

    // GET /api/submit -> 426 non-WS + 101 case-insensitive Upgrade: WebSocket
    expect((await req("/api/submit", env)).resp.status).toBe(426);
    const wsConn = await openSubmitWs(env, "WebSocket");
    wsConn.ws.close(1000);
    await wsConn.flush();

    // Unknown route -> 404
    expect((await req("/api/does-not-exist", env)).resp.status).toBe(404);
  });

  it("rejects a stale replay time on either side of a personal best update", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const kp = await makeDriverKeypair();
    const player = kp.pubHex.slice(0, 16);
    const earlier = await synthesizeCleanRealLap(simModule, trackBytes, 5, 5.5, 4.5);
    const earlierMs = ticksToMs(parseLapLog(earlier).claimedLapTicks);
    expect(earlierMs).toBeGreaterThan(cleanLapMs);
    const submit = async (lap: Uint8Array, ms: number) => {
      const session = await issueSession(env);
      clockMs += ms + 2_000;
      const msgs = await submitSignedLap(env, kp, lap, {
        name: "ApexPilot", sessionToken: session.token, behavior: buildCleanBehavior(lap, session.sid),
      });
      expect(msgs.find((m) => m.type === "result")).toMatchObject({ status: "accepted", lapTimeMs: ms });
    };
    const download = async (ms: number) =>
      (await req(`/api/replay?player=${player}&event=${eventHashHex}&ms=${ms}&pack=1`, env)).resp;
    const boardTime = async () => {
      const board = await (await req("/api/leaderboard", env)).resp.json() as { entries: LeaderboardEntry[] };
      return board.entries[0].ms;
    };
    await submit(earlier, earlierMs);
    const oldTime = await boardTime();
    expect(oldTime).toBe(earlierMs);
    // The new leaderboard entry is published before the replay KV write.
    const conflicts: Response[] = [];
    mockKv.beforePut = async (key) => {
      if (key === `log:${eventHashHex}:${player}`) conflicts.push(await download(await boardTime()));
    };
    await submit(cleanLapRaw, cleanLapMs);
    // A tab with the old standings can now fetch the faster replay.
    conflicts.push(await download(oldTime));
    expect(conflicts.map((r) => r.status)).toEqual([409, 409]);
    for (const r of conflicts) {
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(await r.json()).toEqual({ error: "replay_time_mismatch" });
    }
    const fresh = await download(cleanLapMs);
    expect(fresh.headers.get("cache-control")).toContain("immutable");
    expect((await unpackLog(new Uint8Array(await fresh.arrayBuffer()))).buffer).toEqual(cleanLapRaw.buffer);
  });

  it("completes full verified WS submission, burns single-use session token, and serves /api/replay", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const kp = await makeDriverKeypair();

    // 1. Issue session token, then advance wall clock past lap duration
    const sess = await issueSession(env);
    clockMs += cleanLapMs + 2_000;

    // 2. Submit signed LAPLOG + signed RuntimeBehaviorV1
    const behavior = buildCleanBehavior(cleanLapRaw, sess.sid);
    const msgs = await submitSignedLap(env, kp, cleanLapRaw, {
      name: "  ApexPilot  ",
      sessionToken: sess.token,
      behavior,
    });

    const stages = msgs.filter((m) => m.type === "ack").map((m) => m.stage);
    expect(stages).toEqual(["received", "verified", "heuristics", "replayed"]);
    const result = msgs.find((m) => m.type === "result")!;
    expect(result).toMatchObject({
      status: "accepted",
      rank: 1,
      trust: "verified",
      lapTimeMs: cleanLapMs,
    });
    expect(result.flags).toBeUndefined();

    // 3. Verify lb: / best: / log: persisted and /api/replay returns exact LAPLOG bytes
    const player16 = kp.pubHex.slice(0, 16);
    expect(mockKv.store.has(`best:${eventHashHex}:${kp.pubHex}`)).toBe(true);
    expect(mockKv.store.has(`log:${eventHashHex}:${player16}`)).toBe(true);
    expect([...mockKv.store.keys()].some((k) => k.startsWith(`lb:${eventHashHex}:`))).toBe(true);

    const replayResp = (await req(`/api/replay?player=${player16}`, env)).resp;
    expect(replayResp.status).toBe(200);
    expect(new Uint8Array(await replayResp.arrayBuffer())).toEqual(cleanLapRaw);
    expect(replayResp.headers.get("cache-control")).toBe("no-cache");

    // Only the event and time together identify an immutable download.
    const packed = async (ms: number, event = eventHashHex) =>
      (await req(`/api/replay?player=${player16}&ms=${ms}&pack=1${event ? "&event=" + event : ""}`, env)).resp;
    const small = await packed(cleanLapMs), body = new Uint8Array(await small.arrayBuffer());
    expect(small.headers.get("cache-control")).toContain("immutable");
    expect(small.headers.get("x-event-hash")).toBe(eventHashHex);
    expect(body.length).toBeLessThan(cleanLapRaw.length / 3);
    expect(await unpackLog(body)).toEqual(cleanLapRaw);
    const old = await packed(cleanLapMs, `${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION - 1}`);
    expect(old.status).toBe(409);
    expect(old.headers.get("cache-control")).toBe("no-store");
    const shared = await packed(cleanLapMs, "");
    expect(shared.headers.get("cache-control")).toBe("no-cache");
    expect(await unpackLog(new Uint8Array(await shared.arrayBuffer()))).toEqual(cleanLapRaw);
    expect((await packed(cleanLapMs - 100, "")).status).toBe(409);
    const latest = (await req(`/api/replay?player=${player16}&event=${eventHashHex}`, env)).resp;
    expect(latest.headers.get("cache-control")).toBe("no-cache");
    expect(await latest.arrayBuffer()).toEqual(cleanLapRaw.buffer);

    const lbResp = (await req("/api/leaderboard", env)).resp;
    const lbData = (await lbResp.json()) as { entries: LeaderboardEntry[] };
    expect(lbData.entries).toHaveLength(1);
    expect(lbData.entries[0]).toMatchObject({
      pubkey: kp.pubHex,
      name: "ApexPilot",
      trust: "verified",
      flags: [],
    });
    expect(typeof lbData.entries[0].fp).toBe("string");

    // 4. The same lap sent again, as after a lost connection, gets its answer again and adds nothing
    const again = await submitSignedLap(env, kp, cleanLapRaw, { name: "ApexPilot", sessionToken: sess.token, behavior });
    expect(again.find((m) => m.type === "result")).toEqual(result);
    expect([...mockKv.store.keys()].filter((k) => k.startsWith(`lb:${eventHashHex}:`))).toHaveLength(1);

    // 5. Single-use session token burn: any other lap with the same sessionToken hard-rejects
    const otherLap = cleanLapRaw.slice();
    otherLap[20] ^= 1;
    const reuseMsgs = await submitSignedLap(env, kp, otherLap, {
      name: "ApexPilot",
      sessionToken: sess.token,
      behavior: buildCleanBehavior(otherLap, sess.sid),
    });
    const reuseResult = reuseMsgs.find((m) => m.type === "result")!;
    expect(reuseResult).toMatchObject({
      status: "rejected",
      reason: "telemetry_tampered",
      detail: "session_token_reused",
    });
  });

  it("delivers a lap whose connection breaks during the check, once, with how it was driven", async () => {
    const mockKv = createMockKV();
    const ledger = sqliteLedger();
    const env = makeEnv(mockKv.kv, { REFEREE_LEDGER: ledger.binding });
    const kp = await makeDriverKeypair();
    const sess = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const behavior: RuntimeBehaviorV1 = { ...buildCleanBehavior(cleanLapRaw, sess.sid), assist: "easy" };
    const opts = { name: "Tunnel", sessionToken: sess.token, behavior };

    const cut = await submitSignedLap(env, kp, cleanLapRaw, { ...opts, cutAt: "verified" });
    expect(cut.some((m) => m.type === "result")).toBe(false);
    clockMs += 5_000;
    const result = (await submitSignedLap(env, kp, cleanLapRaw, opts)).find((m) => m.type === "result")!;
    expect(result).toMatchObject({ status: "accepted", rank: 1, lapTimeMs: cleanLapMs });

    clockMs += 60_000;
    const board = (await (await req("/api/leaderboard", env)).resp.json()) as { entries: LeaderboardEntry[] };
    expect(board.entries).toHaveLength(1);
    expect(board.entries[0]).toMatchObject({ name: "Tunnel", input: "analog", assist: "easy" });
    expect((ledger.db.prepare("SELECT COUNT(*) AS n FROM audit_chain").get() as { n: number }).n).toBe(1);
  });

  it("accepts a lap that was driven yesterday, and refuses one faster than real time", async () => {
    const env = makeEnv(createMockKV().kv, { REFEREE_LEDGER: sqliteLedger().binding });
    const kp = await makeDriverKeypair();
    const early = await issueSession(env);
    clockMs += 1_000;
    const soon = await submitSignedLap(env, kp, cleanLapRaw, {
      sessionToken: early.token, behavior: buildCleanBehavior(cleanLapRaw, early.sid),
    });
    expect(soon.find((m) => m.type === "result")).toMatchObject({ status: "rejected", reason: "telemetry_tampered" });
    clockMs += 26 * 3600_000;
    const late = await submitSignedLap(env, kp, cleanLapRaw, {
      sessionToken: early.token, behavior: buildCleanBehavior(cleanLapRaw, early.sid),
    });
    expect(late.find((m) => m.type === "result")).toMatchObject({ status: "accepted" });
  });

  it.each([WORLD_LAYOUT_VERSION - 1, undefined])("rejects a signed session from layout %s on the same track and kernel", async layout => {
    const mock = createMockKV(), env = makeEnv(mock.kv, { REQUIRE_SESSION_PROOF: "true" });
    const kp = await makeDriverKeypair();
    // Mint the old referee's genuine token format, including releases with no layout field.
    const sid = "old-layout-token";
    const body = Buffer.from(JSON.stringify({ v: 1, sid, track: trackHashHex, sim: simHashHex, layout, iat: clockMs })).toString("base64url");
    const mac = createHmac("sha256", SESSION_SECRET).update("sttr-session-v1." + body).digest("base64url");
    clockMs += cleanLapMs + 2_000;
    const messages = await submitSignedLap(env, kp, cleanLapRaw, {
      sessionToken: body + "." + mac, behavior: buildCleanBehavior(cleanLapRaw, sid),
    });
    const late = messages.find(m => m.type === "result")!;
    expect(late).toMatchObject({ status: "rejected", reason: "track_mismatch", detail: "session_event_mismatch" });
    expect(formatRejection(late.reason, late.detail)).toMatch(/Reload the page/);
    expect(messages.some(m => m.stage === "replayed")).toBe(false);
    expect([...mock.store.keys()].filter(k => /^(sid|lb|best|log|pending):/.test(k))).toEqual([]);
  });

  it("tells a driver whose lap is from before an update to reload, and accuses nobody", async () => {
    const env = makeEnv(createMockKV().kv, { REFEREE_LEDGER: sqliteLedger().binding });
    const kp = await makeDriverKeypair();
    // The same circuit with the kernel of the release before: an empty custom section gives it another hash
    handler = createRefereeHandler({ simModule, simBytes: Uint8Array.from([...simBytes, 0, 1, 0]), trackBytes });
    const before = await issueSession(env);
    handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    clockMs += cleanLapMs + 2_000;
    const behavior = buildCleanBehavior(cleanLapRaw, before.sid);
    const late = (await submitSignedLap(env, kp, cleanLapRaw, { sessionToken: before.token, behavior })).find((m) => m.type === "result")!;
    expect(late).toMatchObject({ status: "rejected", detail: "session_event_mismatch" });
    expect(formatRejection(late.reason, late.detail)).toMatch(/car has changed since this lap\. Reload the page/);
    // The same driver is as welcome as before
    const now = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const fresh = await submitSignedLap(env, kp, cleanLapRaw, { sessionToken: now.token, behavior: buildCleanBehavior(cleanLapRaw, now.sid) });
    expect(fresh.find((m) => m.type === "result")).toMatchObject({ status: "accepted", trust: "verified" });
  });

  it("refuses the game's own laps, whole or with noise, and still takes other laps on that circuit", async () => {
    const fingerprint = (lap: Uint8Array) => {
      const p = parseLapLog(lap);
      return computeLapFingerprint(p.steer, p.throttle, p.brake);
    };
    const asked: string[] = [];
    const ASSETS = {
      fetch: async (url: string) => {
        asked.push(new URL(url).pathname);
        return Response.json({ guard: [{ sha256: "0".repeat(64), fp: fingerprint(cleanLapRaw) }] });
      },
    } as unknown as Fetcher;
    const env = makeEnv(createMockKV().kv, { ASSETS });
    const send = async (lap: Uint8Array) => {
      const sess = await issueSession(env);
      clockMs += ticksToMs(parseLapLog(lap).tickCount) + 2_000;
      const msgs = await submitSignedLap(env, await makeDriverKeypair(), lap, {
        sessionToken: sess.token, behavior: buildCleanBehavior(lap, sess.sid),
      });
      return msgs.find((m) => m.type === "result")!;
    };
    // A referee of its own: the house laps are read once and kept
    handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    try {
      const noisy = await synthesizeCleanRealLap(simModule, trackBytes, 99);
      for (const lap of [cleanLapRaw, noisy]) {
        expect(await send(lap)).toMatchObject({ status: "rejected", reason: "heuristics_failed", detail: "replay_clone" });
      }
      expect(await send(await synthesizeCleanRealLap(simModule, trackBytes, 5, 5.5, 4.5))).toMatchObject({ status: "accepted" });
      expect(asked).toEqual([`/house/${trackHashHex}-${simHashHex}.json`]);
    } finally {
      handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    }
  });

  it("accepts legacy header (no session/behavior) on clean lap as trust=legacy with no_session_proof", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const kp = await makeDriverKeypair();

    const msgs = await submitSignedLap(env, kp, cleanLapRaw, { name: "LegacyRacer" });
    const result = msgs.find((m) => m.type === "result")!;
    expect(result).toMatchObject({
      status: "accepted",
      trust: "legacy",
      flags: ["no_session_proof"],
      rank: 1,
    });
  });

  it("hard-rejects a second pubkey cloning P1 lap inside processLog even with valid session + clean behavior", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const p1 = await makeDriverKeypair();
    const attacker = await makeDriverKeypair();

    // Legitimate P1 submits clean lap
    const s1 = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const res1 = (
      await submitSignedLap(env, p1, cleanLapRaw, {
        name: "Leader",
        sessionToken: s1.token,
        behavior: buildCleanBehavior(cleanLapRaw, s1.sid),
      })
    ).find((m) => m.type === "result")!;
    expect(res1.status).toBe("accepted");

    // Attacker downloads P1 replay, gets fresh valid session + clean behavior, re-signs under new key
    const s2 = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const res2 = (
      await submitSignedLap(env, attacker, cleanLapRaw, {
        name: "CloneBot",
        sessionToken: s2.token,
        behavior: buildCleanBehavior(cleanLapRaw, s2.sid),
      })
    ).find((m) => m.type === "result")!;
    expect(res2).toMatchObject({
      status: "rejected",
      reason: "heuristics_failed",
      detail: "replay_clone",
    });
  });

  it("queues laps cleanly in VALIDATE_MODE=queue with uncorrupted logB64", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv, { VALIDATE_MODE: "queue" });
    const kp = await makeDriverKeypair();

    const sess = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const msgs = await submitSignedLap(env, kp, cleanLapRaw, {
      name: "QueueDriver",
      sessionToken: sess.token,
      behavior: buildCleanBehavior(cleanLapRaw, sess.sid),
    });

    const result = msgs.find((m) => m.type === "result")!;
    expect(result).toMatchObject({
      status: "pending",
      lapTimeMs: cleanLapMs,
    });

    const pendingKeys = [...mockKv.store.keys()].filter((k) => k.startsWith("pending:"));
    expect(pendingKeys).toHaveLength(1);
    const queued = JSON.parse(mockKv.store.get(pendingKeys[0])!.value as string) as {
      event: string;
      logB64: string;
      trust: string;
      fp: string;
    };
    expect(queued.event).toBe(eventHashHex);
    expect(queued.trust).toBe("verified");
    expect(typeof queued.fp).toBe("string");
    // Uncorrupted base64: no mid-stream '=' padding and exact byte round-trip
    expect(queued.logB64.replace(/=+$/, "")).not.toContain("=");
    const decoded = Uint8Array.from(atob(queued.logB64), (c) => c.charCodeAt(0));
    expect(decoded).toEqual(cleanLapRaw);
    expect(mockKv.store.has(`sid:${sess.sid}`)).toBe(true);
  });

  it("gives every lap the same verdict at once and from the queue", async () => {
    const wide = await synthesizeCleanRealLap(simModule, trackBytes, 21, 5.5, 4.5, 9);
    const changed = (at: number, by: number) => {
      const lap = cleanLapRaw.slice(), i = at < 0 ? lap.length + at : at;
      lap[i] = (lap[i] + by) & 255;
      return lap;
    };
    const mid = 20 + 8 * Math.floor(parseLapLog(cleanLapRaw).tickCount / 2);
    const laps: Array<[string, Uint8Array, string]> = [
      ["clean", cleanLapRaw, "accepted"], ["over the grass", wide, "rejected"], ["not finished", crashLapRaw, "rejected"],
      ["other steering", changed(mid + 1, 40), "rejected"], ["other end", changed(-12, 1), "rejected"], ["other time", changed(-4, 1), "rejected"],
    ];
    const queue = createMockKV(), driver = await Promise.all(laps.map(() => makeDriverKeypair()));
    const canonical = (bytes: Uint8Array, kind: string, hash: string) =>
      new Response(bytes.slice().buffer, { headers: { [kind]: hash, "x-event-hash": eventHashHex } });
    const fetchFn = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
      const u = new URL(String(input)), key = decodeURIComponent(u.pathname.split("/values/")[1] ?? "");
      if (u.pathname === "/api/sim/current") return canonical(simBytes, "x-sim-hash", simHashHex);
      if (u.pathname === "/api/track/current") return canonical(trackBytes, "x-track-hash", trackHashHex);
      if (u.pathname.endsWith("/keys")) {
        const { keys } = await queue.kv.list({ prefix: u.searchParams.get("prefix") ?? "" });
        return Response.json({ success: true, result: keys });
      }
      if (!key) return new Response("not found", { status: 404 });
      if (init.method === "DELETE") await queue.kv.delete(key);
      else if (init.method === "PUT") await queue.kv.put(key, typeof init.body === "string" ? init.body : "kept");
      else {
        const text = await queue.kv.get(key);
        return new Response(text, { status: text === null ? 404 : 200 });
      }
      return Response.json({ success: true });
    };
    for (const [i, [what, lap, verdict]] of laps.entries()) {
      const now = (await submitSignedLap(makeEnv(createMockKV().kv), driver[i], lap)).find((m) => m.type === "result")!;
      const parked = (await submitSignedLap(makeEnv(queue.kv, { VALIDATE_MODE: "queue" }), driver[i], lap)).find((m) => m.type === "result")!;
      const swept = await sweepPending({ token: "t", accountId: "a", namespaceId: "n", workerUrl: "https://referee.test", fetchFn, log: () => {} });
      expect([what, swept.processed, swept.deferred]).toEqual([what, parked.status === "pending" ? 1 : 0, 0]);
      expect([what, now.status, swept.accepted ? "accepted" : "rejected"]).toEqual([what, verdict, verdict]);
    }
  }, 60_000);

  it("refuses a sweep before KV when matching deployment headers describe another layout or stale bytes", async () => {
    const old = `${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION - 1}`;
    for (const event of [old, "", eventHashHex]) {
      const track = trackBytes.slice();
      if (event === eventHashHex) track[track.length - 1] ^= 1;
      const fetchFn = vi.fn(async (url: string) => {
        const headers = new Headers();
        if (event) headers.set("x-event-hash", event);
        if (url.endsWith("/api/sim/current")) {
          headers.set("x-sim-hash", simHashHex);
          return new Response(simBytes.slice().buffer, { headers });
        }
        if (!url.endsWith("/api/track/current")) throw new Error("touched storage");
        headers.set("x-track-hash", trackHashHex);
        return new Response(track.buffer, { headers });
      });
      await expect(sweepPending({ token: "test", workerUrl: "https://referee.test", fetchFn, log: () => {} }))
        .rejects.toThrow(/before reading the queue/);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    }
  });

  it("promotes valid queued laps in sweepPending(), rejects invalid/clone entries, and preserves state on KV 500/429", async () => {
    const kvStore = new Map<string, { value: string | Uint8Array; metadata?: unknown; expirationTtl?: number }>();
    let failPutOnPattern: RegExp | null = null;
    let failStatus = 500;

    const workerUrl = "https://sttr-referee.test";
    const kvPrefix = "https://api.cloudflare.com/client/v4/accounts/acct/storage/kv/namespaces/ns";

    const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = String(input);
      if (urlStr === `${workerUrl}/api/sim/current`) {
        return new Response(simBytes.slice().buffer, {
          status: 200,
          headers: {
            "content-type": "application/wasm",
            "x-sim-hash": simHashHex,
            "x-event-hash": eventHashHex,
          },
        });
      }
      if (urlStr === `${workerUrl}/api/track/current`) {
        return new Response(trackBytes.slice().buffer, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "x-track-hash": trackHashHex,
            "x-event-hash": eventHashHex,
          },
        });
      }

      const u = new URL(urlStr);
      if (urlStr.startsWith(`${kvPrefix}/keys`)) {
        const prefix = u.searchParams.get("prefix") ?? "";
        const result = [...kvStore.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, rec]) => (rec.metadata !== undefined ? { name, metadata: rec.metadata } : { name }));
        return new Response(JSON.stringify({ success: true, result }), { status: 200 });
      }

      if (urlStr.startsWith(`${kvPrefix}/values/`)) {
        const key = decodeURIComponent(u.pathname.slice(`${new URL(kvPrefix).pathname}/values/`.length));
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          const rec = kvStore.get(key);
          if (!rec) return new Response("not found", { status: 404 });
          if (rec.value instanceof Uint8Array) {
            return new Response(rec.value.slice().buffer, { status: 200 });
          }
          return new Response(rec.value, { status: 200 });
        }
        if (method === "PUT") {
          if (failPutOnPattern && failPutOnPattern.test(key)) {
            return new Response("transient kv error", { status: failStatus });
          }
          const ttlParam = u.searchParams.get("expiration_ttl");
          const expirationTtl = ttlParam ? Number(ttlParam) : undefined;
          let storedValue: string | Uint8Array;
          let metadata: unknown;
          if (init?.body instanceof FormData) {
            const v = init.body.get("value");
            const m = init.body.get("metadata");
            storedValue = typeof v === "string" ? v : new Uint8Array(await (v as Blob).arrayBuffer());
            if (typeof m === "string") metadata = JSON.parse(m);
          } else if (typeof init?.body === "string") {
            storedValue = init.body;
          } else if (init?.body instanceof Uint8Array) {
            storedValue = init.body.slice();
          } else if (init?.body instanceof ArrayBuffer) {
            storedValue = new Uint8Array(init.body.slice(0));
          } else {
            storedValue = String(init?.body ?? "");
          }
          kvStore.set(key, { value: storedValue, metadata, expirationTtl });
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === "DELETE") {
          kvStore.delete(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
      return new Response("unexpected url", { status: 500 });
    };

    const p1 = await makeDriverKeypair();
    const p2Clone = await makeDriverKeypair();
    const p3Reserved = await makeDriverKeypair();

    // Valid queued lap
    const sig1 = await signTagged(p1.priv, SIGNING_DOMAIN_TAG, cleanLapRaw);
    kvStore.set("pending:001", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "SweptWinner",
        pubkey: p1.pubB64,
        sig: sig1,
        logB64: b64encode(cleanLapRaw),
        flags: [],
        trust: "verified",
        submittedAt: "2026-07-05T00:00:00Z",
      }),
    });

    // A sweeper may overlap a deploy. Other events and unversioned legacy
    // rows must survive for their own referee, without promoting them here.
    const pending = JSON.parse(kvStore.get("pending:001")!.value as string);
    for (const event of [`${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION - 1}`, undefined]) {
      const value = JSON.stringify({ ...pending, event });
      kvStore.set("pending:001", { value });
      const held = await sweepPending({ token: "test", accountId: "acct", namespaceId: "ns", workerUrl, fetchFn: mockFetch, log: () => {} });
      expect(held).toMatchObject({ accepted: 0, rejected: 0, deferred: 1 });
      expect([...kvStore]).toEqual([["pending:001", { value }]]);
    }
    kvStore.set("pending:001", { value: JSON.stringify(pending) });

    // Same-batch clone under p2Clone
    const sig2 = await signTagged(p2Clone.priv, SIGNING_DOMAIN_TAG, cleanLapRaw);
    kvStore.set("pending:002", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "BatchClone",
        pubkey: p2Clone.pubB64,
        sig: sig2,
        logB64: b64encode(cleanLapRaw),
        flags: [],
        trust: "verified",
        submittedAt: "2026-07-05T00:00:01Z",
      }),
    });

    // Unsigned pending lap
    kvStore.set("pending:003", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "NoSig",
        pubkey: p1.pubB64,
        logB64: b64encode(cleanLapRaw),
        flags: [],
      }),
    });

    // Malformed JSON pending entry
    kvStore.set("pending:004", { value: "{corrupted-json" });

    // Reserved flag bits (0x0008) set on tick 0, re-signed
    const reservedRaw = cleanLapRaw.slice();
    new DataView(reservedRaw.buffer, reservedRaw.byteOffset, reservedRaw.byteLength).setUint16(26, 0x0008, true);
    const sigReserved = await signTagged(p3Reserved.priv, SIGNING_DOMAIN_TAG, reservedRaw);
    kvStore.set("pending:005", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "ReservedBit",
        pubkey: p3Reserved.pubB64,
        sig: sigReserved,
        logB64: b64encode(reservedRaw),
        flags: [],
      }),
    });

    const sweepRes = await sweepPending({
      token: "cf-test-token",
      accountId: "acct",
      namespaceId: "ns",
      workerUrl,
      fetchFn: mockFetch,
      log: () => {},
    });

    expect(sweepRes.processed).toBe(5);
    expect(sweepRes.accepted).toBe(1);
    expect(sweepRes.rejected).toBe(4);
    expect(sweepRes.deferred).toBe(0);
    // All processed pending keys removed
    expect([...kvStore.keys()].filter((k) => k.startsWith("pending:"))).toEqual([]);

    // Promoted entry preserves fp, trust, KV metadata, and log TTL=2592000
    const lbKeys = [...kvStore.keys()].filter((k) => k.startsWith(`lb:${eventHashHex}:`));
    expect(lbKeys).toHaveLength(1);
    const lbRec = kvStore.get(lbKeys[0])!;
    const lbEntry = JSON.parse(lbRec.value as string) as LeaderboardEntry;
    expect(lbEntry).toMatchObject({
      pubkey: p1.pubHex,
      name: "SweptWinner",
      trust: "verified",
      flags: [],
    });
    expect(typeof lbEntry.fp).toBe("string");
    expect(lbRec.metadata).toEqual(lbEntry);

    const logKey = `log:${eventHashHex}:${p1.pubHex.slice(0, 16)}`;
    const logRec = kvStore.get(logKey)!;
    expect(logRec.expirationTtl).toBe(2_592_000);
    expect(new Uint8Array(logRec.value as Uint8Array)).toEqual(cleanLapRaw);

    // Transient KV error test (500 and 429): must NOT delete pending:* or corrupt existing PB
    const bestKey = `best:${eventHashHex}:${p1.pubHex}`;
    const savedBest = kvStore.get(bestKey)!.value;
    const p4 = await makeDriverKeypair();
    const sig4 = await signTagged(p4.priv, SIGNING_DOMAIN_TAG, cleanLapRaw);
    // Use a separate clean lap? Actually p4 against p1 would clone-reject before kvPut — instead
    // submit p1 again with a simulated faster PB by lowering existing best or using a distinct driver:
    // Better: remove p1's lb entry? No, keep p1's best intact and fail PUT on `lb:` for a new distinct lap OR
    // queue p1 improving PB (same pubkey never triggers replay_clone!) by setting p1's existing best to a slower tick!
    kvStore.set(bestKey, { value: "99999" });
    kvStore.set("pending:transient500", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "SweptWinner",
        pubkey: p1.pubB64,
        sig: sig1,
        logB64: b64encode(cleanLapRaw),
        flags: [],
      }),
    });

    for (const status of [500, 429]) {
      failPutOnPattern = /^lb:/;
      failStatus = status;
      const errRes = await sweepPending({
        token: "cf-test-token",
        accountId: "acct",
        namespaceId: "ns",
        workerUrl,
        fetchFn: mockFetch,
        log: () => {},
      });
      expect(errRes.deferred).toBe(1);
      expect(errRes.accepted).toBe(0);
      expect(errRes.errors).toHaveLength(1);
      // Pending entry MUST survive transient KV failure and best: MUST NOT be overwritten
      expect(kvStore.has("pending:transient500")).toBe(true);
      expect(kvStore.get(bestKey)!.value).toBe("99999");
    }
    // Restore original sanity
    kvStore.set(bestKey, { value: savedBest });
    void sig4;
    // Replays several laps through the WASM referee (~4.3 s on CI); give it headroom over the 5 s default.
  }, 20_000);

  it("handles malformed WS frames, control-char name sanitization, bounds, and mid-flight disconnects safely", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const kp = await makeDriverKeypair();
    const validSig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, cleanLapRaw);

    // 1. JSON "null"
    {
      const c = await openSubmitWs(env);
      c.ws.send("null");
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed" });
    }

    // 2. >16 KB header
    {
      const c = await openSubmitWs(env);
      c.ws.send(JSON.stringify({ type: "submit", pubkey: kp.pubB64, sig: validSig, name: "x".repeat(17_000) }));
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed" });
    }

    // 3. Duplicate header
    {
      const c = await openSubmitWs(env);
      const hdr = JSON.stringify({ type: "submit", pubkey: kp.pubB64, sig: validSig, name: "dup", logBytes: 100 });
      c.ws.send(hdr);
      c.ws.send(hdr);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed", detail: "duplicate header" });
    }

    // 4. Binary before header
    {
      const c = await openSubmitWs(env);
      c.ws.send(new ArrayBuffer(64));
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed", detail: "binary before header" });
    }

    // 5. Invalid base64 pubkey / sig
    {
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({
          type: "submit",
          pubkey: "!!!not-base64!!!",
          sig: validSig,
          name: "badb64",
          logBytes: cleanLapRaw.byteLength,
        }),
      );
      c.ws.send(cleanLapRaw.slice().buffer);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed" });
    }

    // 6. logBytes mismatch
    {
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({
          type: "submit",
          pubkey: kp.pubB64,
          sig: validSig,
          name: "mismatch",
          logBytes: cleanLapRaw.byteLength + 8,
        }),
      );
      c.ws.send(cleanLapRaw.slice().buffer);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed" });
    }

    // 7. > MAX_LOG_BYTES (both via header.logBytes and raw binary payload)
    {
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({
          type: "submit",
          pubkey: kp.pubB64,
          sig: validSig,
          name: "hugehdr",
          logBytes: MAX_LOG_BYTES + 1,
        }),
      );
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "too_large" });
    }
    {
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({
          type: "submit",
          pubkey: kp.pubB64,
          sig: validSig,
          name: "hugeraw",
          logBytes: 0,
        }),
      );
      c.ws.send(new ArrayBuffer(MAX_LOG_BYTES + 1));
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "too_large" });
    }

    // 8. Wrong track hash
    {
      const wrongTrack = cleanLapRaw.slice();
      new DataView(wrongTrack.buffer, wrongTrack.byteOffset, wrongTrack.byteLength).setBigUint64(
        8,
        0xffffffffffffffffn,
        true,
      );
      const sig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, wrongTrack);
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({ type: "submit", pubkey: kp.pubB64, sig, name: "wrongtrk", logBytes: wrongTrack.byteLength }),
      );
      c.ws.send(wrongTrack.slice().buffer);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "track_mismatch" });
    }

    // 9. Bad signature
    {
      const badSigBytes = new Uint8Array(64).fill(0x42);
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({
          type: "submit",
          pubkey: kp.pubB64,
          sig: b64encode(badSigBytes),
          name: "badsig",
          logBytes: cleanLapRaw.byteLength,
        }),
      );
      c.ws.send(cleanLapRaw.slice().buffer);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "bad_signature" });
    }

    // 10. claimedLapTicks: 0
    {
      const zeroClaim = cleanLapRaw.slice();
      const parsed = parseLapLog(zeroClaim);
      new DataView(zeroClaim.buffer, zeroClaim.byteOffset, zeroClaim.byteLength).setUint32(
        28 + 8 * parsed.tickCount,
        0,
        true,
      );
      const sig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, zeroClaim);
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({ type: "submit", pubkey: kp.pubB64, sig, name: "zero", logBytes: zeroClaim.byteLength }),
      );
      c.ws.send(zeroClaim.slice().buffer);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed" });
    }

    // A lap that is only the last part of its log: a run-up before the line would beat every standing start
    {
      const flying = cleanLapRaw.slice();
      const parsed = parseLapLog(flying);
      new DataView(flying.buffer, flying.byteOffset, flying.byteLength).setUint32(
        28 + 8 * parsed.tickCount,
        parsed.tickCount - 400,
        true,
      );
      const sig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, flying);
      const c = await openSubmitWs(env);
      c.ws.send(
        JSON.stringify({ type: "submit", pubkey: kp.pubB64, sig, name: "flying", logBytes: flying.byteLength }),
      );
      c.ws.send(flying.slice().buffer);
      const res = (await c.waitForDone()).find((m) => m.type === "result")!;
      expect(res).toMatchObject({ status: "rejected", reason: "log_malformed" });
    }

    // 11. Control-char name sanitization
    {
      const msgs = await submitSignedLap(env, kp, cleanLapRaw, {
        name: "\x00\u202e  Fast\t\nRacer\x7f  ",
      });
      const res = msgs.find((m) => m.type === "result")!;
      expect(res.status).toBe("accepted");
      const lbResp = (await req("/api/leaderboard", env)).resp;
      const lbData = (await lbResp.json()) as { entries: LeaderboardEntry[] };
      expect(lbData.entries[0].name).toBe("FastRacer");
    }

    // 12. Client disconnect mid-processLog (0 unhandled rejections)
    {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        const dropKv = createMockKV();
        const dropEnv = makeEnv(dropKv.kv);
        const conn = await openSubmitWs(dropEnv);
        // Close client socket right when processLog reads from KV mid-flight
        dropKv.onGet = () => {
          conn.ws.close(1006, "client dropped");
        };
        conn.ws.send(
          JSON.stringify({
            type: "submit",
            pubkey: kp.pubB64,
            sig: validSig,
            name: "DisconnectMidFlight",
            logBytes: cleanLapRaw.byteLength,
          }),
        );
        conn.ws.send(cleanLapRaw.slice().buffer);
        // Also close immediately after queueing frames to ensure server handles closed peer cleanly
        await new Promise((r) => setTimeout(r, 10));
        conn.ws.close(1006);
        await conn.flush();
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }
  });

  it("maintains bit-exact warm Wasm replayLap determinism after a crash/incomplete lap", () => {
    const crashParsed = parseLapLog(crashLapRaw);
    const cleanParsed = parseLapLog(cleanLapRaw);

    // 1. Prime cached Wasm instance with a crash/incomplete lap, then replay clean lap on the SAME reused instance
    resetReplayCache();
    const crashRes = replayLap(simModule, trackBytes, crashParsed, crashLapRaw);
    expect(crashRes.ok).toBe(false);
    expect(["lap_invalid", "lap_not_complete"]).toContain(crashRes.reason);

    const warmRes = replayLap(simModule, trackBytes, cleanParsed, cleanLapRaw);
    expect(warmRes.ok).toBe(true);
    expect(warmRes.stateHash).toBe(cleanParsed.finalStateHash);
    expect(warmRes.lapTicks).toBe(cleanParsed.claimedLapTicks);

    // 2. Compare against a completely fresh Wasm instance
    resetReplayCache();
    const freshRes = replayLap(simModule, trackBytes, cleanParsed, cleanLapRaw);
    expect(freshRes.ok).toBe(true);
    expect(warmRes.stateHash).toBe(freshRes.stateHash);
    expect(warmRes.lapTicks).toBe(freshRes.lapTicks);
    expect(warmRes.lapTimeMs).toBe(freshRes.lapTimeMs);
  });

  it("blocks concurrent WS claims by other drivers and lets the original driver check progress", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const [driver, other] = await Promise.all([makeDriverKeypair(), makeDriverKeypair()]);
    const sess = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const opts = { sessionToken: sess.token, behavior: buildCleanBehavior(cleanLapRaw, sess.sid) };

    // Hold the first claim after the pending answer is visible but before
    // sid is written. Neither a driver's name nor a timer orders the requests.
    let reached!: () => void, resume!: () => void;
    const pending = new Promise<void>((r) => { reached = r; });
    const release = new Promise<void>((r) => { resume = r; });
    let writes = 0;
    mockKv.beforePut = async (key) => {
      if (key !== `sid:${sess.sid}`) return;
      writes++;
      if (writes > 1) return;
      reached();
      await release;
    };
    const send = async (kp: typeof driver, name: string) =>
      (await submitSignedLap(env, kp, cleanLapRaw, { name, ...opts })).find((m) => m.type === "result")!;
    const first = send(driver, "ConcurrentA");
    try {
      // A premature verdict should fail the test instead of waiting forever.
      expect(await Promise.race([pending.then(() => true), first.then(() => false)])).toBe(true);
      const [retry, reuse] = await Promise.all([send(driver, "Renamed"), send(other, "ConcurrentB")]);
      expect(retry).toMatchObject({ status: "checking", retryAfterMs: 3000 });
      expect(reuse).toMatchObject({
        status: "rejected",
        reason: "telemetry_tampered",
        detail: "session_token_reused",
      });
    } finally {
      resume();
    }
    const verdict = await first;
    expect(verdict).toMatchObject({ status: "accepted" });
    expect(await send(driver, "Renamed")).toEqual(verdict);
    expect(writes).toBe(1);
    expect([...mockKv.store.keys()].filter((k) => k.startsWith(`lb:${eventHashHex}:`))).toHaveLength(1);
  });

  it("burns session tokens on failed heuristic and replay probes", async () => {
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);
    const kp = await makeDriverKeypair();

    // 1. Probe failing heuristics_failed burns the sessionToken immediately
    const tasTicks = new LapInputs(8000);
    const levels = [0, 15000, -22000, 8000, 0, -15000, 26000, 0];
    for (let t = 0; t < 8000; t++) {
      tasTicks.push({ steer: levels[Math.floor(t / 1000)], throttle: 65535, brake: 0, flags: 0 });
    }
    const tasLapRaw = buildLapLog(trackBytes, tasTicks, 0x123456789abcdef0n, 8000) as Uint8Array;
    const heurSess = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const heurRes = (
      await submitSignedLap(env, kp, tasLapRaw, {
        name: "HeurProbe",
        sessionToken: heurSess.token,
        behavior: buildCleanBehavior(tasLapRaw, heurSess.sid),
      })
    ).find((m) => m.type === "result")!;
    expect(heurRes).toMatchObject({ status: "rejected", reason: "heuristics_failed" });

    const heurReuse = (
      await submitSignedLap(env, kp, cleanLapRaw, {
        name: "HeurReuse",
        sessionToken: heurSess.token,
        behavior: buildCleanBehavior(cleanLapRaw, heurSess.sid),
      })
    ).find((m) => m.type === "result")!;
    expect(heurReuse).toMatchObject({
      status: "rejected",
      reason: "telemetry_tampered",
      detail: "session_token_reused",
    });

    // 2. Probe failing replay_mismatch burns the sessionToken immediately
    const replaySess = await issueSession(env);
    clockMs += cleanLapMs + 2_000;
    const replayRes = (
      await submitSignedLap(env, kp, crashLapRaw, {
        name: "ReplayProbe",
        sessionToken: replaySess.token,
        behavior: buildCleanBehavior(crashLapRaw, replaySess.sid),
      })
    ).find((m) => m.type === "result")!;
    expect(replayRes).toMatchObject({ status: "rejected", reason: "replay_mismatch" });

    const replayReuse = (
      await submitSignedLap(env, kp, cleanLapRaw, {
        name: "ReplayReuse",
        sessionToken: replaySess.token,
        behavior: buildCleanBehavior(cleanLapRaw, replaySess.sid),
      })
    ).find((m) => m.type === "result")!;
    expect(replayReuse).toMatchObject({
      status: "rejected",
      reason: "telemetry_tampered",
      detail: "session_token_reused",
    });
  });

  it("returns reason=internal with WS close code 1011 when env.LEADERBOARD throws inside processLog()", async () => {
    const throwingKv = {
      get: async () => {
        throw new Error("kv outage");
      },
      put: async () => {
        throw new Error("kv outage");
      },
      delete: async () => {
        throw new Error("kv outage");
      },
      list: async () => {
        throw new Error("kv outage");
      },
    } as unknown as KVNamespace;
    const env = makeEnv(throwingKv);
    const kp = await makeDriverKeypair();
    const sig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, cleanLapRaw);

    const conn = await openSubmitWs(env);
    conn.ws.send(
      JSON.stringify({
        type: "submit",
        pubkey: kp.pubB64,
        sig,
        name: "KvThrowTest",
        logBytes: cleanLapRaw.byteLength,
      }),
    );
    conn.ws.send(cleanLapRaw.slice().buffer);
    const msgs = await conn.waitForDone();

    const res = msgs.find((m) => m.type === "result")!;
    expect(res).toMatchObject({ status: "rejected", reason: "internal" });
    expect(String(res.detail)).toContain("kv outage");
    expect(conn.getCloseCode()).toBe(1011);
  });

  it("enforces /api/diag 10-per-60s sliding window rate limit and recovers after >60_000 ms", async () => {
    const diagHandler = createRefereeHandler({ simModule, simBytes, trackBytes });
    const mockKv = createMockKV();
    const env = makeEnv(mockKv.kv);

    const postDiag = async (idx: number) => {
      const { ctx } = createExecCtx();
      const request = new Request("https://referee.test/api/diag", {
        method: "POST",
        body: JSON.stringify({ n: idx }),
      });
      return diagHandler.fetch!(request as unknown as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    };

    for (let i = 0; i < 10; i++) {
      expect((await postDiag(i)).status).toBe(200);
    }
    expect((await postDiag(10)).status).toBe(429);

    clockMs += 60_001;
    expect((await postDiag(11)).status).toBe(200);
  });

  describe("/api/engineer/speak origin policy & rate limiting", () => {
    const auraBytes = new Uint8Array(256).fill(0x55);
    const makeAi = () => ({
      run: vi.fn(async () => new Response(auraBytes, { status: 200, headers: { "content-type": "audio/mpeg" } })),
    });
    const speak = async (
      h: ExportedHandler<Env>,
      env: Env,
      opts: { origin?: string; text?: string; ip?: string; method?: string; body?: BodyInit } = {},
    ) => {
      const { ctx } = createExecCtx();
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (opts.origin) headers.origin = opts.origin;
      if (opts.ip) headers["cf-connecting-ip"] = opts.ip;
      if (opts.method === "OPTIONS") headers["access-control-request-method"] = "POST";
      const request = new Request("https://referee.test/api/engineer/speak", {
        method: opts.method ?? "POST",
        headers,
        body: opts.method === "OPTIONS" ? undefined : (opts.body ?? JSON.stringify({ text: opts.text ?? "Box this lap.", role: "engineer" })),
      });
      return h.fetch!(request as unknown as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    };

    it("rejects disallowed browser origins with 403 (POST and preflight) and never calls the TTS provider", async () => {
      const h = createRefereeHandler({ simModule, simBytes, trackBytes });
      const ai = makeAi();
      const env = makeEnv(createMockKV().kv, { AI: ai as unknown as Env["AI"] });
      for (const origin of ["https://evil.example", "https://attacker.workers.dev", "null"]) {
        const r = await speak(h, env, { origin });
        expect(r.status).toBe(403);
        expect(r.headers.get("access-control-allow-origin")).toBeNull();
        const pre = await speak(h, env, { origin, method: "OPTIONS" });
        expect(pre.status).toBe(403);
        expect(pre.headers.get("access-control-allow-origin")).toBeNull();
      }
      expect(ai.run).not.toHaveBeenCalled();
    });

    it("echoes allowed origins (same host, local dev) instead of '*' and serves same-origin requests", async () => {
      const h = createRefereeHandler({ simModule, simBytes, trackBytes });
      const ai = makeAi();
      const env = makeEnv(createMockKV().kv, { AI: ai as unknown as Env["AI"] });
      for (const origin of ["https://referee.test", "http://localhost:8787", "http://127.0.0.1:5173"]) {
        const pre = await speak(h, env, { origin, method: "OPTIONS" });
        expect(pre.status).toBe(204);
        expect(pre.headers.get("access-control-allow-origin")).toBe(origin);
        expect(pre.headers.get("vary")).toContain("Origin");
        const r = await speak(h, env, { origin, text: `Copy that ${origin}` });
        expect(r.status).toBe(200);
        expect(r.headers.get("access-control-allow-origin")).toBe(origin);
        expect(r.headers.get("x-tts-provider")).toBe("cloudflare-aura-2");
      }
      // No Origin header (non-browser / same-origin GET-style) still works, without a wildcard.
      const noOrigin = await speak(h, env, { text: "Radio check." });
      expect(noOrigin.status).toBe(200);
      expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("rejects oversized bodies even without a content-length header", async () => {
      const h = createRefereeHandler({ simModule, simBytes, trackBytes });
      const env = makeEnv(createMockKV().kv, { AI: makeAi() as unknown as Env["AI"] });
      const big = JSON.stringify({ text: "x".repeat(4000) });
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(big));
          c.close();
        },
      });
      const { ctx } = createExecCtx();
      const request = new Request("https://referee.test/api/engineer/speak", {
        method: "POST",
        body: stream,
        // @ts-expect-error Node/undici requires duplex for streaming request bodies
        duplex: "half",
      });
      expect(request.headers.get("content-length")).toBeNull();
      const r = await h.fetch!(request as unknown as Request<unknown, IncomingRequestCfProperties>, env, ctx);
      expect(r.status).toBe(413);
    });

    it("applies the 30-per-minute TTS rate limit even without a REFEREE_LEDGER binding", async () => {
      const h = createRefereeHandler({ simModule, simBytes, trackBytes });
      const ai = makeAi();
      const env = makeEnv(createMockKV().kv, { AI: ai as unknown as Env["AI"] });
      expect(env.REFEREE_LEDGER).toBeUndefined();
      for (let i = 0; i < 30; i++) {
        const r = await speak(h, env, { ip: "203.0.113.7", text: `Lap ${i} looks good.` });
        expect(r.status).toBe(200);
      }
      const limited = await speak(h, env, { ip: "203.0.113.7", text: "One more." });
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(ai.run).toHaveBeenCalledTimes(30);
      // Requests without any client IP share a bucket and are limited too.
      for (let i = 0; i < 30; i++) {
        expect((await speak(h, env, { text: `No ip ${i}` })).status).toBe(200);
      }
      expect((await speak(h, env, { text: "No ip overflow" })).status).toBe(429);
      clockMs += 60_001;
      expect((await speak(h, env, { ip: "203.0.113.7", text: "Window reset." })).status).toBe(200);
    });
  });

  it("preserves P1 PB clone rejection in sweepPending() when P1 also submits a slower same-batch lap", async () => {
    const slowerLapRaw = await synthesizeCleanRealLap(simModule, trackBytes, 2025, 6.2, 5.2);
    const cleanParsed = parseLapLog(cleanLapRaw);
    const slowerParsed = parseLapLog(slowerLapRaw);
    expect(slowerParsed.claimedLapTicks).toBeGreaterThan(cleanParsed.claimedLapTicks);

    // Verify slower lap has a genuinely distinct fingerprint from PB so overwriting PB would have missed the clone
    const cleanFp = computeLapFingerprint(cleanParsed.steer, cleanParsed.throttle, cleanParsed.brake);
    const slowerFp = computeLapFingerprint(slowerParsed.steer, slowerParsed.throttle, slowerParsed.brake);
    expect(findReplayClone(cleanFp, "c".repeat(64), [{ pubkey: "a".repeat(64), fp: slowerFp }])).toBeNull();

    const kvStore = new Map<string, { value: string | Uint8Array; metadata?: unknown; expirationTtl?: number }>();
    const workerUrl = "https://sttr-referee.test";
    const kvPrefix = "https://api.cloudflare.com/client/v4/accounts/acct/storage/kv/namespaces/ns";

    const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = String(input);
      if (urlStr === `${workerUrl}/api/sim/current`) {
        return new Response(simBytes.slice().buffer, {
          status: 200,
          headers: { "x-sim-hash": simHashHex, "x-event-hash": eventHashHex },
        });
      }
      if (urlStr === `${workerUrl}/api/track/current`) {
        return new Response(trackBytes.slice().buffer, {
          status: 200,
          headers: { "x-track-hash": trackHashHex, "x-event-hash": eventHashHex },
        });
      }
      const u = new URL(urlStr);
      if (urlStr.startsWith(`${kvPrefix}/keys`)) {
        const prefix = u.searchParams.get("prefix") ?? "";
        const result = [...kvStore.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, rec]) => (rec.metadata !== undefined ? { name, metadata: rec.metadata } : { name }));
        return new Response(JSON.stringify({ success: true, result }), { status: 200 });
      }
      if (urlStr.startsWith(`${kvPrefix}/values/`)) {
        const key = decodeURIComponent(u.pathname.slice(`${new URL(kvPrefix).pathname}/values/`.length));
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          const rec = kvStore.get(key);
          if (!rec) return new Response("not found", { status: 404 });
          return rec.value instanceof Uint8Array
            ? new Response(rec.value.slice().buffer, { status: 200 })
            : new Response(rec.value, { status: 200 });
        }
        if (method === "PUT") {
          let storedValue: string | Uint8Array;
          let metadata: unknown;
          if (init?.body instanceof FormData) {
            const v = init.body.get("value");
            const m = init.body.get("metadata");
            storedValue = typeof v === "string" ? v : new Uint8Array(await (v as Blob).arrayBuffer());
            if (typeof m === "string") metadata = JSON.parse(m);
          } else if (typeof init?.body === "string") {
            storedValue = init.body;
          } else if (init?.body instanceof Uint8Array) {
            storedValue = init.body.slice();
          } else if (init?.body instanceof ArrayBuffer) {
            storedValue = new Uint8Array(init.body.slice(0));
          } else {
            storedValue = String(init?.body ?? "");
          }
          kvStore.set(key, { value: storedValue, metadata });
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === "DELETE") {
          kvStore.delete(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
      return new Response("unexpected url", { status: 500 });
    };

    const p1 = await makeDriverKeypair();
    const attacker = await makeDriverKeypair();

    // 1. P1 fast PB
    kvStore.set("pending:001", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "LeaderP1",
        pubkey: p1.pubB64,
        sig: await signTagged(p1.priv, SIGNING_DOMAIN_TAG, cleanLapRaw),
        logB64: b64encode(cleanLapRaw),
        flags: [],
      }),
    });
    // 2. P1 slower lap in the same batch (must NOT overwrite P1's PB fingerprint in knownEntries!)
    kvStore.set("pending:002", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "LeaderP1",
        pubkey: p1.pubB64,
        sig: await signTagged(p1.priv, SIGNING_DOMAIN_TAG, slowerLapRaw),
        logB64: b64encode(slowerLapRaw),
        flags: [],
      }),
    });
    // 3. Third-party attacker cloning P1's PB in the same batch
    kvStore.set("pending:003", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "PBCloner",
        pubkey: attacker.pubB64,
        sig: await signTagged(attacker.priv, SIGNING_DOMAIN_TAG, cleanLapRaw),
        logB64: b64encode(cleanLapRaw),
        flags: [],
      }),
    });

    const sweepRes = await sweepPending({
      token: "cf-test-token",
      accountId: "acct",
      namespaceId: "ns",
      workerUrl,
      fetchFn: mockFetch,
      log: () => {},
    });
    expect(sweepRes.processed).toBe(3);
    expect(sweepRes.accepted).toBe(2);
    expect(sweepRes.rejected).toBe(1);
    expect(sweepRes.deferred).toBe(0);

    const lbKeys = [...kvStore.keys()].filter((k) => k.startsWith(`lb:${eventHashHex}:`));
    expect(lbKeys).toHaveLength(1);
    const winner = JSON.parse(kvStore.get(lbKeys[0])!.value as string) as LeaderboardEntry;
    expect(winner.pubkey).toBe(p1.pubHex);
    expect(winner.ticks).toBe(cleanParsed.claimedLapTicks);
  }, 60_000);

  it("returns { ok: false, reason: 'sim_error' } from replayLap() when rawLog is shorter than tickCount", () => {
    const cleanParsed = parseLapLog(cleanLapRaw);
    const shortRaw = cleanLapRaw.subarray(0, 100);
    const res = replayLap(simModule, trackBytes, cleanParsed, shortRaw);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("sim_error");
  });
});
