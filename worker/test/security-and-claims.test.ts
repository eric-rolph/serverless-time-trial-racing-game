/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../assets/sim.wasm", () => ({ default: {} as WebAssembly.Module }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

import type { RuntimeBehaviorV1 } from "../src/behavior";
import { createRefereeHandler, type Env } from "../src/index";
import {
  bytesToHex,
  canonicalClaimNameMessage,
  canonicalSubmitEnvelopeV2,
  CLAIM_NAME_DOMAIN_TAG,
  currentRotationInfo,
  resetIntegrityKeyCache,
  ROTATION_PERIOD_MS,
  sanitizeDriverName,
  sha256Hex,
  SUBMIT_V2_DOMAIN_TAG,
} from "../src/integrity";
import { resetLeaderboardCache, type LeaderboardEntry } from "../src/leaderboard";
import { b64encode, BEHAVIOR_DOMAIN_TAG, fnv1a64, hex64, parseLapLog, SIGNING_DOMAIN_TAG, TICK_RATE, ticksToMs } from "../src/protocol";
import { resetReplayCache } from "../src/replay";
import { resetSessionSecretCache } from "../src/session";
// @ts-expect-error browser ES module without .d.ts
import { speedPlan } from "../public/js/guide-lap.js";
// @ts-expect-error browser ES module without .d.ts
import { buildLapLog, LapInputs } from "../public/js/lap.js";
// @ts-expect-error browser ES module without .d.ts
import { Sim, STATUS } from "../public/js/sim.js";
// @ts-expect-error browser ES module without .d.ts
import { circuitGuide, parseTrack } from "../public/js/track.js";
import { inferCircuitBiome, WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const SESSION_SECRET = "audit-test-hmac-secret-32bytes-!!";

class MockSocket {
  readyState = 1;
  peer: MockSocket | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();
  private accepted = false;
  private inbound: unknown[] = [];

  accept(): void {
    this.accepted = true;
    while (this.inbound.length > 0 && this.readyState === 1) {
      this.emit("message", { data: this.inbound.shift() });
    }
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let s = this.listeners.get(type);
    if (!s) { s = new Set(); this.listeners.set(type, s); }
    s.add(fn);
  }
  private emit(type: string, ev: unknown): void {
    const s = this.listeners.get(type);
    if (!s) return;
    for (const fn of [...s]) fn(ev);
  }
  send(data: string | ArrayBuffer | ArrayBufferView): void {
    const target = this.peer;
    if (!target || target.readyState !== 1) return;
    queueMicrotask(() => {
      if (target.readyState !== 1) return;
      if (!target.accepted) { target.inbound.push(data); return; }
      target.emit("message", { data });
    });
  }
  close(code = 1000): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    const target = this.peer;
    queueMicrotask(() => {
      this.emit("close", { code });
      if (target && target.readyState !== 3) {
        target.readyState = 3;
        target.emit("close", { code });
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
    a.peer = b; b.peer = a;
    this[0] = a; this[1] = b;
  }
}

function createMockKV() {
  const store = new Map<string, { value: string | ArrayBuffer; metadata?: unknown }>();
  const kv = {
    get: async (key: string, type?: string) => {
      const rec = store.get(key);
      if (!rec) return null;
      if (type === "arrayBuffer") {
        return rec.value instanceof ArrayBuffer ? rec.value.slice(0) : enc.encode(rec.value).buffer;
      }
      const str = rec.value instanceof ArrayBuffer ? dec.decode(rec.value) : rec.value;
      return type === "json" ? JSON.parse(str) : str;
    },
    put: async (key: string, value: string | ArrayBuffer | ArrayBufferView, opts?: { metadata?: unknown }) => {
      const stored = typeof value === "string"
        ? value
        : value instanceof ArrayBuffer
          ? value.slice(0)
          : (value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
      store.set(key, { value: stored, metadata: opts?.metadata });
    },
    delete: async (key: string) => { store.delete(key); },
    list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) => {
      const keys = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, limit)
        .map(([name, rec]) => (rec.metadata !== undefined ? { name, metadata: rec.metadata } : { name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

function createExecCtx() {
  const tasks: Promise<unknown>[] = [];
  const ctx: ExecutionContext = {
    waitUntil(p: Promise<unknown>) { tasks.push(p); },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return { ctx, flush: async () => { await Promise.all(tasks); } };
}

async function makeKeypair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  return { priv: kp.privateKey, pub, pubB64: b64encode(pub), pubHex: bytesToHex(pub) };
}

async function signTagged(priv: CryptoKey, tag: string, payload: Uint8Array | string): Promise<string> {
  const t = enc.encode(tag);
  const body = typeof payload === "string" ? enc.encode(payload) : payload;
  const msg = new Uint8Array(t.length + body.length);
  msg.set(t, 0);
  msg.set(body, t.length);
  return b64encode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, priv, msg)));
}

function makeCleanBehavior(
  logBytes: Uint8Array,
  tickCount: number,
  sessionId?: string,
  overrides: Partial<RuntimeBehaviorV1> = {},
): RuntimeBehaviorV1 {
  const simMs = ticksToMs(tickCount);
  const s1 = Math.round(simMs / 3);
  const s2 = Math.round(simMs / 3);
  const s3 = simMs - s1 - s2;
  return {
    v: 1,
    client: "web",
    inputMode: "analog",
    logHash: hex64(fnv1a64(logBytes)),
    sessionId,
    simTicks: tickCount,
    simDurationMs: simMs,
    wallDurationMs: simMs + 250,
    pauseDurationMs: 0,
    focusLossCount: 0,
    sectorWallMs: [s1 + 80, s2 + 80, s3 + 90],
    sectorSimMs: [s1, s2, s3],
    frameCount: Math.max(400, Math.round(simMs / 16.6)),
    frameDtMeanMs: 16.67,
    frameDtStdMs: 0.42,
    maxTickBatch: 12,
    singleTickFrameRatio: 0.02,
    rawInputEvents: 40,
    untrustedEventCount: 0,
    uniquePadTimestamps: 180,
    keyPressCount: 0,
    keyDwellMinMs: 0,
    keyDwellMeanMs: 0,
    keyDwellCv: 0,
    subHumanTapCount: 0,
    rawSteerChanges: 420,
    ...overrides,
  };
}

let simBytes: Uint8Array;
let trackBytes: Uint8Array;
let simModule: WebAssembly.Module;
let trackHashHex: string;
let simHashHex: string;
let validLapLog: Uint8Array;
let validLapTicks: number;
let fasterLapLog: Uint8Array;
let fasterLapTicks: number;

async function driveRealLap(
  mod: WebAssembly.Module,
  trkBuf: Uint8Array,
  seed = 1337,
  lateral = 7.5,
  braking = 6.2,
): Promise<{ log: Uint8Array; ticks: number }> {
  const trackBuf = trkBuf.buffer.slice(trkBuf.byteOffset, trkBuf.byteOffset + trkBuf.byteLength);
  const track = parseTrack(trackBuf);
  const speeds = speedPlan(track, lateral, braking);
  const { lineOff } = circuitGuide(track);
  const route = track.center.map(([x, , z]: [number, number, number], i: number) => {
    const [tx, , tz] = track.tangent[i];
    const offset = 0.55 * lineOff[i];
    return [x + tz * offset, z - tx * offset];
  });

  const sim = await Sim.instantiate(mod);
  sim.loadTrack(track.bytes, false);
  const ticks = new LapInputs(TICK_RATE * 180);
  let stateSeed = seed >>> 0;
  const rnd = () => { stateSeed = (Math.imul(stateSeed, 1664525) + 1013904223) >>> 0; return stateSeed / 2 ** 32; };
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
    handDrift = 0.96 * handDrift + (rnd() - 0.5) * 0.0022;
    footDrift = 0.95 * footDrift + (rnd() - 0.5) * 0.002;
    const adcSteer = (rnd() - 0.5) * (8 / 32767);
    const adcPedal = (rnd() - 0.5) * (8 / 65535);

    let flags = 0;
    if (t < 1600) {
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

      if (pulseTicks > 0) {
        flags = pulseBit;
        pulseTicks--;
      } else if (--cooldown <= 0) {
        if (sim.rpm() > 7050 && sim.gear() < 6) {
          pulseBit = 2; pulseTicks = 7; flags = 2; cooldown = 150;
        } else if (sim.rpm() < 4400 && sim.gear() > 1) {
          pulseBit = 4; pulseTicks = 7; flags = 4; cooldown = 150;
        }
      }
    }

    const q = {
      steer: Math.max(-32767, Math.min(32767, Math.round((steer + handDrift + adcSteer) * 32767))),
      throttle: Math.max(0, Math.min(65535, Math.round((throttle + (throttle > 0.05 ? footDrift + adcPedal : 0)) * 65535))),
      brake: Math.max(0, Math.min(65535, Math.round((brake + (brake > 0.05 ? footDrift * 0.5 + adcPedal : 0)) * 65535))),
      flags,
    };
    const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    ticks.push(q);
    s = sim.state();
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.OFF_TRACK)) {
      throw new Error(`clean lap went invalid at tick ${t}`);
    }
    if (status & STATUS.LAP_COMPLETE) {
      const log = buildLapLog(track.bytes, ticks, sim.stateHash(), sim.lapTimeTicks()) as Uint8Array;
      return { log, ticks: parseLapLog(log).tickCount };
    }
  }
  throw new Error("failed to complete real lap for security test");
}

type WorkerReq = Parameters<NonNullable<ExportedHandler<Env>["fetch"]>>[0];
function makeReq(url: string, init?: RequestInit): WorkerReq {
  return new Request(url, init) as unknown as WorkerReq;
}

describe("Security audit, deferred name claim, integrity sealing & 3-day rotation", () => {
  const origWsPair = (globalThis as Record<string, unknown>).WebSocketPair;
  const origResponse = globalThis.Response;

  beforeAll(async () => {
    simBytes = Uint8Array.from(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    trackBytes = Uint8Array.from(readFileSync(new URL("../../assets/tracks/week-902651/track.bin", import.meta.url)));
    const WasmModuleCtor = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
    simModule = new WasmModuleCtor(simBytes);
    trackHashHex = hex64(fnv1a64(trackBytes));
    simHashHex = hex64(fnv1a64(simBytes));
    const slow = await driveRealLap(simModule, trackBytes, 2021, 7.2, 5.9);
    const fast = await driveRealLap(simModule, trackBytes, 3037, 7.6, 6.3);
    if (fast.ticks < slow.ticks) {
      validLapLog = slow.log; validLapTicks = slow.ticks;
      fasterLapLog = fast.log; fasterLapTicks = fast.ticks;
    } else {
      validLapLog = fast.log; validLapTicks = fast.ticks;
      fasterLapLog = slow.log; fasterLapTicks = slow.ticks;
    }
  }, 60_000);

  beforeEach(() => {
    resetLeaderboardCache();
    resetReplayCache();
    resetSessionSecretCache();
    resetIntegrityKeyCache();
    (globalThis as Record<string, unknown>).WebSocketPair = MockWebSocketPair;
    const BaseResp = origResponse;
    (globalThis as Record<string, unknown>).Response = class MockWorkerResponse extends BaseResp {
      readonly webSocket: WebSocket | null = null;
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket | null }) {
        const safeStatus = init?.status === 101 ? 200 : init?.status;
        super(body, init ? { ...init, status: safeStatus } : undefined);
        if (init?.status === 101) {
          Object.defineProperty(this, "status", { value: 101, enumerable: true });
          Object.defineProperty(this, "webSocket", { value: init.webSocket ?? null, enumerable: true });
        }
      }
    };
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).WebSocketPair = origWsPair;
    globalThis.Response = origResponse;
    vi.restoreAllMocks();
  });

  async function wsSubmit(
    handler: ExportedHandler<Env>,
    env: Env,
    headerObj: Record<string, unknown>,
    rawLog: Uint8Array,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ httpStatus: number; result?: Record<string, unknown> }> {
    const { ctx, flush } = createExecCtx();
    const req = makeReq("https://sttr-referee.example/api/submit", {
      headers: { Upgrade: "websocket", ...extraHeaders },
    });
    const resp = await handler.fetch!(req, env, ctx);
    if (resp.status !== 101) return { httpStatus: resp.status };
    const client = (resp as unknown as { webSocket: MockSocket }).webSocket;
    let finalResult: Record<string, unknown> | undefined;
    client.addEventListener("message", (ev) => {
      const m = JSON.parse(String((ev as { data: string }).data));
      if (m.type === "result") finalResult = m;
    });
    client.accept();
    client.send(JSON.stringify(headerObj));
    client.send(new Uint8Array(rawLog));
    for (let i = 0; i < 60 && !finalResult; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await flush();
    return { httpStatus: 101, result: finalResult };
  }

  async function issueAgedSession(
    handler: ExportedHandler<Env>,
    env: Env,
    pubkeyPrefix: string,
    ageMs: number,
  ): Promise<{ token: string; sid: string; event: string }> {
    const realNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(realNow - ageMs);
    const { ctx } = createExecCtx();
    const sResp = await handler.fetch!(
      makeReq(`https://sttr-referee.example/api/session?pk=${pubkeyPrefix}`),
      env,
      ctx,
    );
    expect(sResp.status).toBe(200);
    const body = (await sResp.json()) as { token: string; sid: string; event: string };
    vi.spyOn(Date, "now").mockReturnValue(realNow);
    return body;
  }

  async function buildSignedSubmitHeader(
    kp: Awaited<ReturnType<typeof makeKeypair>>,
    rawLog: Uint8Array,
    lapTicks: number,
    opts: {
      name?: string;
      claimMode?: "immediate" | "deferred";
      sessionToken?: string;
      sessionId?: string;
      behaviorOverrides?: Partial<RuntimeBehaviorV1>;
      omitBehavior?: boolean;
      signV2?: boolean;
    } = {},
  ) {
    const sig = await signTagged(kp.priv, SIGNING_DOMAIN_TAG, rawLog);
    const header: Record<string, unknown> = {
      type: "submit",
      pubkey: kp.pubB64,
      sig,
      name: opts.name ?? "",
      logBytes: rawLog.byteLength,
    };
    if (opts.claimMode) header.claimMode = opts.claimMode;
    if (opts.sessionToken) header.sessionToken = opts.sessionToken;
    let behaviorJson = "";
    if (!opts.omitBehavior) {
      const beh = makeCleanBehavior(rawLog, lapTicks, opts.sessionId, opts.behaviorOverrides);
      behaviorJson = JSON.stringify(beh);
      header.behaviorJson = behaviorJson;
      header.behaviorSig = await signTagged(kp.priv, BEHAVIOR_DOMAIN_TAG, behaviorJson);
    }
    if (opts.signV2 !== false) {
      const logSha256 = await sha256Hex(rawLog);
      const behaviorSha256 = behaviorJson ? await sha256Hex(behaviorJson) : "";
      const wireName = opts.claimMode === "deferred" ? (opts.name ?? "") : (opts.name || "anon");
      const envMsg = canonicalSubmitEnvelopeV2({
        trackHashHex,
        logSha256,
        name: wireName,
        claimMode: opts.claimMode ?? "immediate",
        sessionId: opts.sessionId ?? "",
        behaviorSha256,
      });
      header.submitSig = await signTagged(kp.priv, SUBMIT_V2_DOMAIN_TAG, envMsg);
    }
    return header;
  }

  it("stages unnamed qualifying hot lap securely, rejects every claim attack, and populates standings on valid Ed25519 claim", async () => {
    const handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    const { kv } = createMockKV();
    const env: Env = { LEADERBOARD: kv, SESSION_SECRET, REQUIRE_SESSION_PROOF: "true" };
    const driver = await makeKeypair();
    const attacker = await makeKeypair();

    // 1. Driver runs a valid hot lap WITHOUT having entered a driver name -> claimMode: "deferred"
    const s1 = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const h1 = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, {
      name: "",
      claimMode: "deferred",
      sessionToken: s1.token,
      sessionId: s1.sid,
    });
    const sub1 = await wsSubmit(handler, env, h1, validLapLog);
    expect(sub1.result?.status).toBe("unclaimed");
    expect(sub1.result?.qualifies).toBe(true);
    expect(sub1.result?.projectedRank).toBe(1);
    expect(typeof sub1.result?.claimId).toBe("string");
    expect(typeof sub1.result?.claimMac).toBe("string");

    // Public standings must NOT be polluted with "anon" yet!
    const { ctx } = createExecCtx();
    const lbBefore = (await (await handler.fetch!(makeReq("https://sttr-referee.example/api/leaderboard"), env, ctx)).json()) as {
      entries: LeaderboardEntry[];
    };
    expect(lbBefore.entries).toHaveLength(0);

    // 2. Driver runs a FASTER unnamed hot lap -> staged claim upgrades automatically to the faster lap!
    const s2 = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(fasterLapTicks) + 4000);
    const h2 = await buildSignedSubmitHeader(driver, fasterLapLog, fasterLapTicks, {
      name: "",
      claimMode: "deferred",
      sessionToken: s2.token,
      sessionId: s2.sid,
    });
    const sub2 = await wsSubmit(handler, env, h2, fasterLapLog);
    expect(sub2.result?.status).toBe("unclaimed");
    expect(sub2.result?.lapTimeMs).toBe(ticksToMs(fasterLapTicks));
    const claimId = String(sub2.result?.claimId);
    const claimMac = String(sub2.result?.claimMac);
    const eventKey = String(sub2.result?.eventKey);

    // Helper to sign POST /api/claim-name
    const postClaim = async (kp: typeof driver, overrides: Record<string, unknown> = {}) => {
      const ts = (overrides.timestamp as number) ?? Date.now();
      const nonce = (overrides.nonce as string) ?? b64encode(crypto.getRandomValues(new Uint8Array(16))).replace(/[+/=]/g, "a");
      const name = (overrides.name as string) ?? "MaxV";
      const cid = (overrides.claimId as string) ?? claimId;
      const ev = (overrides.eventKey as string) ?? eventKey;
      const msg = canonicalClaimNameMessage({ eventKey: ev, claimId: cid, name, timestamp: ts, nonce });
      const sig = (overrides.sig as string) ?? (await signTagged(kp.priv, CLAIM_NAME_DOMAIN_TAG, msg));
      return handler.fetch!(
        makeReq("https://sttr-referee.example/api/claim-name", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            eventKey: ev,
            claimId: cid,
            claimMac: overrides.claimMac ?? claimMac,
            pubkey: overrides.pubkey ?? kp.pubB64,
            name,
            timestamp: ts,
            nonce,
            sig,
            // Malicious client attempt to inject fake ticks/ms/rank must be completely ignored!
            ticks: 1,
            ms: 2,
            rank: 1,
          }),
        }),
        env,
        ctx,
      );
    };

    // Attack A: Attacker steals claimId + claimMac and signs with attacker's own Ed25519 key -> BLOCKED!
    expect((await postClaim(attacker, { name: "Hacker" })).status).toBe(404);
    // Attack B: Forged claimMac -> BLOCKED (403)!
    expect((await postClaim(driver, { claimMac: "A".repeat(43) })).status).toBe(403);
    // Attack C: Wrong claimId -> BLOCKED (403)!
    expect((await postClaim(driver, { claimId: "forged-claim-id-123456" })).status).toBe(403);
    // Attack D: Trying to claim blank or "anon" -> BLOCKED (400)!
    expect((await postClaim(driver, { name: "   " })).status).toBe(400);
    expect((await postClaim(driver, { name: "anon" })).status).toBe(400);
    // Attack E: Tampered signature -> BLOCKED (403)!
    expect((await postClaim(driver, { sig: b64encode(new Uint8Array(64)) })).status).toBe(403);

    // 3. Legitimate Ed25519-signed claim by the real driver -> PROMOTES FASTER VERIFIED LAP TO P1!
    const replayNonce = "valid-single-use-nonce-12345";
    const okResp = await postClaim(driver, { name: "Ayrton", nonce: replayNonce });
    expect(okResp.status).toBe(200);
    const okData = (await okResp.json()) as Record<string, unknown>;
    expect(okData.status).toBe("claimed");
    expect(okData.improved).toBe(true);
    expect(okData.rank).toBe(1);
    expect(okData.name).toBe("Ayrton");
    // Server strictly used its own WASM-verified ticks, NOT the attacker's ticks: 1!
    expect(okData.lapTimeMs).toBe(ticksToMs(fasterLapTicks));
    expect(typeof okData.entryMac).toBe("string");
    expect(typeof okData.digest).toBe("string");

    // Verify standings now show Ayrton #1 with sealed MAC & replay ghost available!
    const lbAfter = (await (await handler.fetch!(makeReq("https://sttr-referee.example/api/leaderboard"), env, ctx)).json()) as {
      entries: LeaderboardEntry[];
      digest: string;
    };
    expect(lbAfter.entries).toHaveLength(1);
    expect(lbAfter.entries[0].name).toBe("Ayrton");
    expect(lbAfter.entries[0].ticks).toBe(fasterLapTicks);
    expect(typeof lbAfter.entries[0].mac).toBe("string");
    const replayResp = await handler.fetch!(
      makeReq(`https://sttr-referee.example/api/replay?player=${driver.pubHex.slice(0, 16)}`),
      env,
      ctx,
    );
    expect(replayResp.status).toBe(200);
    expect((await replayResp.arrayBuffer()).byteLength).toBe(fasterLapLog.byteLength);

    // Attack F: Replaying the exact same claim request or trying to rename published entry -> BLOCKED!
    expect((await postClaim(driver, { name: "Ayrton", nonce: replayNonce })).status).toBe(409);
    expect((await postClaim(driver, { name: "Imposter" })).status).toBe(404);
  }, 30_000);

  it("detects and strips tampered KV leaderboard entries via HMAC-SHA256 verification", async () => {
    const handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    const { kv, store } = createMockKV();
    const env: Env = { LEADERBOARD: kv, SESSION_SECRET, REQUIRE_SESSION_PROOF: "true" };
    const driver = await makeKeypair();

    const s = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const h = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, {
      name: "LegitDriver",
      sessionToken: s.token,
      sessionId: s.sid,
    });
    const res = await wsSubmit(handler, env, h, validLapLog);
    expect(res.result?.status).toBe("accepted");

    // Attacker directly mutates KV to forge a fake P1 entry with 100 ticks and a bogus MAC,
    // AND alters LegitDriver's name in KV!
    const evKey = `${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION}`;
    const forgedEntry: LeaderboardEntry = {
      pubkey: "ff".repeat(32),
      name: "CHEATER",
      ticks: 100,
      ms: 250,
      submittedAt: new Date().toISOString(),
      flags: [],
      trust: "verified",
      mac: "forged-invalid-hmac-00000000000000000000000",
    };
    store.set(`lb:${evKey}:00000100:ffffffffffffffff`, { value: JSON.stringify(forgedEntry), metadata: forgedEntry });

    const { ctx } = createExecCtx();
    resetLeaderboardCache();
    const lbResp = await handler.fetch!(makeReq("https://sttr-referee.example/api/leaderboard"), env, ctx);
    const lbData = (await lbResp.json()) as { entries: LeaderboardEntry[] };
    // Forged entry MUST be quarantined & stripped; legitimate sealed entry remains!
    expect(lbData.entries.map((e) => e.name)).toEqual(["LegitDriver"]);

    // Now tamper with LegitDriver's stored ticks in KV -> must ALSO be detected & stripped!
    for (const [k, rec] of store.entries()) {
      if (k.startsWith(`lb:${evKey}:`) && !k.includes("ffffffff")) {
        const parsed = JSON.parse(String(rec.value)) as LeaderboardEntry;
        const tampered = { ...parsed, ticks: 500, ms: 1250 };
        store.set(k, { value: JSON.stringify(tampered), metadata: tampered });
      }
    }
    resetLeaderboardCache();
    const lbTampered = (await (await handler.fetch!(makeReq("https://sttr-referee.example/api/leaderboard"), env, ctx)).json()) as {
      entries: LeaderboardEntry[];
    };
    expect(lbTampered.entries).toHaveLength(0);
  }, 30_000);

  it("hard-rejects unsigned name tampering (v2 envelope), clock-impossible submits, missing session proof, pubkey mismatch, CSWSH origins & exact log replays", async () => {
    const handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    const { kv } = createMockKV();
    const env: Env = { LEADERBOARD: kv, SESSION_SECRET, REQUIRE_SESSION_PROOF: "true" };
    const driver = await makeKeypair();
    const other = await makeKeypair();

    // 1. Cross-site WebSocket hijacking (evil Origin) -> 403!
    const evilWs = await wsSubmit(handler, env, {}, validLapLog, { Origin: "https://evil-site.example" });
    expect(evilWs.httpStatus).toBe(403);

    // 2. Missing sessionToken when REQUIRE_SESSION_PROOF="true" -> hard rejected!
    const noSessH = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, { name: "OfflineBot", omitBehavior: true });
    const noSessRes = await wsSubmit(handler, env, noSessH, validLapLog);
    expect(noSessRes.result?.status).toBe("rejected");
    expect(noSessRes.result?.detail).toBe("session_proof_required");

    // 3. Session token bound to driver's pubkey used by a DIFFERENT pubkey -> hard rejected!
    const sBound = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const stolenH = await buildSignedSubmitHeader(other, validLapLog, validLapTicks, {
      name: "TokenThief",
      sessionToken: sBound.token,
      sessionId: sBound.sid,
    });
    const stolenRes = await wsSubmit(handler, env, stolenH, validLapLog);
    expect(stolenRes.result?.status).toBe("rejected");
    expect(stolenRes.result?.detail).toBe("session_pubkey_mismatch");

    // 4. Instant offline solver upload (1s elapsed for >30s lap -> session_clock_impossible) -> HARD REJECTED!
    const sFresh = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), 1_000);
    const fastClockH = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, {
      name: "FastSolver",
      sessionToken: sFresh.token,
      sessionId: sFresh.sid,
    });
    const fastClockRes = await wsSubmit(handler, env, fastClockH, validLapLog);
    expect(fastClockRes.result?.status).toBe("rejected");
    expect(fastClockRes.result?.detail).toBe("session_clock_impossible");

    // 5. MITM/header tampering of driver name under signed submitSig v2 envelope -> HARD REJECTED!
    const sTamper = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const tamperH = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, {
      name: "HonestName",
      sessionToken: sTamper.token,
      sessionId: sTamper.sid,
    });
    tamperH.name = "SpoofedName";
    const tamperRes = await wsSubmit(handler, env, tamperH, validLapLog);
    expect(tamperRes.result?.status).toBe("rejected");
    expect(tamperRes.result?.reason).toBe("bad_signature");

    // 6. Synthetic DOM dispatchEvent (untrustedEventCount > 0) -> HARD REJECTED!
    const sDom = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const domH = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, {
      name: "MacroBot",
      sessionToken: sDom.token,
      sessionId: sDom.sid,
      behaviorOverrides: { untrustedEventCount: 3 },
    });
    const domRes = await wsSubmit(handler, env, domH, validLapLog);
    expect(domRes.result?.status).toBe("rejected");
    expect(domRes.result?.detail).toBe("synthetic_dom_events");

    // 7. Exact LAPLOG copy submitted by a second keypair -> HARD REJECTED via logSha256 dedup!
    const sOrig = await issueAgedSession(handler, env, driver.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const origH = await buildSignedSubmitHeader(driver, validLapLog, validLapTicks, {
      name: "Original",
      sessionToken: sOrig.token,
      sessionId: sOrig.sid,
    });
    expect((await wsSubmit(handler, env, origH, validLapLog)).result?.status).toBe("accepted");

    const sCopy = await issueAgedSession(handler, env, other.pubHex.slice(0, 16), ticksToMs(validLapTicks) + 4000);
    const copyH = await buildSignedSubmitHeader(other, validLapLog, validLapTicks, {
      name: "Copycat",
      sessionToken: sCopy.token,
      sessionId: sCopy.sid,
    });
    const copyRes = await wsSubmit(handler, env, copyH, validLapLog);
    expect(copyRes.result?.status).toBe("rejected");
    expect(copyRes.result?.detail).toBe("replay_clone");

    // 8. Transparency endpoint /api/integrity reports valid digest & security state
    const { ctx } = createExecCtx();
    const intResp = await handler.fetch!(makeReq("https://sttr-referee.example/api/integrity"), env, ctx);
    expect(intResp.status).toBe(200);
    expect(intResp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(intResp.headers.get("x-frame-options")).toBe("DENY");
    const intBody = (await intResp.json()) as Record<string, unknown>;
    expect(intBody.entryCount).toBe(1);
    expect(intBody.sealedCount).toBe(1);
    expect(intBody.sessionProofRequired).toBe(true);
  }, 30_000);

  it("sanitizes driver names against XSS, BiDi, zero-width invisibles & Zalgo while keeping international accents, and computes exact 3-day procedural rotations", () => {
    expect(sanitizeDriverName("<script>alert(1)</script>")).toBe("scriptalert(1)/script");
    expect(sanitizeDriverName("Pro\u202e\u200b\ufeffDriver")).toBe("ProDriver");
    expect(sanitizeDriverName("Sébastien")).toBe("Sébastien");
    expect(sanitizeDriverName("Z\u0300\u0301\u0302\u0303\u0304algo")).toBe("Z\u0300algo");
    expect(sanitizeDriverName("anon", { fallbackAnon: false, rejectReserved: true })).toBe("");

    const t0 = Date.UTC(2026, 11, 19, 12, 0, 0);
    const r0 = currentRotationInfo(t0);
    const r1 = currentRotationInfo(t0 + ROTATION_PERIOD_MS);
    expect(r0.periodDays).toBe(3);
    expect(r1.epoch).toBe(r0.epoch + 1);
    expect(r1.seed).toBe(r0.seed + 1);
    expect(r0.seed).toBeGreaterThanOrEqual(910_000);
    expect(r0.nextRotationMs - new Date(r0.startsAt).getTime()).toBe(ROTATION_PERIOD_MS);

    // Pinned legacy/practice tracks stay bit-locked; new procedural 3-day tracks rotate across all 3 GIS biomes
    expect(inferCircuitBiome({ S: 1500 }, 0x5cfd08055b56a1e8n)).toBe("alpine");
    expect(inferCircuitBiome({ S: 1500 }, 0x1af3d34e95b4c727n)).toBe("eifel");
    expect(inferCircuitBiome({ S: 1500 }, 0xa536a86bb2ea2e20n)).toBe("moab");
    const seen = new Set<string>();
    for (let k = 1n; k <= 12n; k++) {
      seen.add(inferCircuitBiome({ S: 1400 }, (k << 16n) | 0x1234n));
    }
    expect(seen).toEqual(new Set(["alpine", "eifel", "moab"]));
  });
});
