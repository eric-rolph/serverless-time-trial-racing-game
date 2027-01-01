// The asynchronous referee (docs/ARCHITECTURE.md, docs/SECURITY-AUDIT.md).
// Pipeline per submission:
//   Origin/rate-limit -> Ed25519 signature + v2 envelope -> session & behavioral proof ->
//   single-use atomic burn -> 4-channel forensics + clone/hash dedup -> WASM replay ->
//   HMAC-sealed, hash-chained Durable Object + KV standings (or secure deferred claim).

import SIM_WASM from "../assets/sim.wasm";
import SIM_WASM_BYTES from "../assets/sim_wasm.bin";
import TRACK_BIN from "../assets/track.bin";

import { verifyAndAnalyzeBehavior } from "./behavior";
import { BoardSnapshots, BOARD_FRESH_MS, BOARD_RETRY_S, sharedJson } from "./board-snapshot";
import {
  AI_DAILY_SOFT_CAP_NEURONS,
  adaptAIRace,
  generateAIGrid,
  getAiSystemStatus,
  utcDayString,
  type AIAdaptRequest,
  type AIGridRequest,
  type WorkersAIBinding,
} from "./ai-race";
// @ts-expect-error -- the game is plain JavaScript
import { packLog } from "../public/js/lap-store.js";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";
import {
  AURA2_NEURONS_PER_CHAR,
  getEngineerTtsStatus,
  normalizeEmotion,
  normalizeRole,
  sanitizeEngineerText,
  synthesizeEngineerVoice,
} from "./engineer-tts";
import { computeLapFingerprint, findReplayClone, isHouseLap } from "./fingerprint";
import { analyzeTelemetry, type HeuristicContext } from "./heuristics";
import {
  bytesToHex,
  canonicalClaimNameMessage,
  canonicalSubmitEnvelopeV2,
  CLAIM_NAME_DOMAIN_TAG,
  computeIpSubnetHash,
  computeLeaderboardDigest,
  currentRotationInfo,
  sanitizeDriverName,
  sealLeaderboardEntry,
  sha256Hex,
  signClaimMac,
  SUBMIT_V2_DOMAIN_TAG,
  toB64Url,
  verifyClaimMac,
  verifyLeaderboardEntry,
} from "./integrity";
import {
  checkAndRecordLogHashKV,
  deleteUnclaimedKV,
  getUnclaimedKV,
  invalidateLeaderboardEventCache,
  recordLap,
  stageUnclaimedKV,
  topEntries,
  type LeaderboardEntry,
} from "./leaderboard";
import {
  createLedgerClient,
  RefereeLedger,
  type LedgerClient,
  type Reference,
  type SessionClaim,
  type StagedUnclaimedRecord,
  type VerdictLedger,
} from "./ledger";
import { ratingOf } from "../public/js/driver-rating.js";
import { RaceRoom } from "./race-room";
import { routeDuel } from "./duel-channel";
import {
  b64decode,
  b64encode,
  fnv1a64,
  hex64,
  LogFormatError,
  MAX_LOG_BYTES,
  parseLapLog,
  parseSubmitHeader,
  ticksToMs,
  type LapLog,
  type SubmitHeader,
} from "./protocol";
import { replayLap } from "./replay";
import {
  finalizeClaimedSession,
  issueSessionToken,
  keepAnswerKV,
  LATE_LAP_MS,
  markSessionUsed,
  recallAnswerKV,
  resolveSessionSecret,
  tryClaimSession,
  verifySessionToken,
} from "./session";
import { verifySignature, verifyTaggedSignature } from "./verify";

export { RefereeLedger, RaceRoom };

export interface Env {
  LEADERBOARD: KVNamespace;
  /** Strongly-consistent SQLite Durable Object backing atomic nonce burn,
   *  rate limits, hash-chained standings, and deferred driver name claims. */
  REFEREE_LEDGER?: DurableObjectNamespace;
  /** SQLite Durable Object coordinating 2–8 human multiplayer rooms via WebSocket Hibernation. */
  RACE_ROOM?: DurableObjectNamespace;
  /** The static files: the house laps of the circuit are read from here to recognise copies of them. */
  ASSETS?: Fetcher;
  /** "edge" (default): replay at the edge, needs Workers Paid CPU budget.
   *  "queue": free-tier mode — verify signature + heuristics here, park the
   *  log in KV as pending:*, and let the GitHub Actions sweeper replay it. */
  VALIDATE_MODE?: string;
  /** Optional HMAC secret for stateless /api/session & leaderboard integrity seals.
   *  If unset, a 256-bit key is provisioned atomically once in RefereeLedger/KV. */
  SESSION_SECRET?: string;
  /** When "true" (enabled in production wrangler.toml), hard-rejects unauthenticated
   *  submissions missing a live /api/session token or signed RuntimeBehaviorV1. */
  REQUIRE_SESSION_PROOF?: string;
  /** Native Cloudflare Workers AI binding (free-tier guarded in RefereeLedger). */
  AI?: WorkersAIBinding;
  /** Optional paid SOTA emotional voice API keys (checked in order: ElevenLabs -> Gemini -> CF Aura-2). */
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_VOICE_ID?: string;
  ELEVENLABS_MODEL_ID?: string;
  GEMINI_API_KEY?: string;
  GEMINI_TTS_VOICE?: string;
}

export interface RefereeAssets {
  simModule: WebAssembly.Module;
  simBytes: ArrayBuffer | Uint8Array;
  trackBytes: ArrayBuffer | Uint8Array;
}

const encoder = new TextEncoder();
const MAX_DIAG_BYTES = 16 * 1024;
const MAX_CLAIM_BYTES = 4 * 1024;
const DIAG_RATE_LIMIT = 10;
const DIAG_WINDOW_MS = 60_000;
const SESSION_RATE_LIMIT = 30;
const SESSION_WINDOW_MS = 60_000;
const SUBMIT_IP_RATE_LIMIT = 12;
const SUBMIT_PK_RATE_LIMIT = 6;
const SUBMIT_WINDOW_MS = 60_000;
const CLAIM_RATE_LIMIT = 10;
const CLAIM_WINDOW_MS = 600_000;
const CLAIM_TTL_MS = 7 * 24 * 3600 * 1000;
const CLAIM_TTL_S = 7 * 24 * 3600;
const CLAIM_TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;
const SESSION_USED_TTL_MS = LATE_LAP_MS + 300_000;
const CHECK_FAILED = { type: "result", status: "rejected", reason: "check_failed" };
/** A circuit without house laps is asked for again after this long, in case the files were only late. */
const HOUSE_RETRY_MS = 60_000;
/** Drivers on a page of the standings, and how far the pages go. */
const BOARD_PAGE = 100;
const MAX_BOARD_PAGES = 50;
const CUP_FRESH_S = 300;
/** A cup has the six rounds of a season (season.js). */
const CUP_ROUNDS = 6;

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

const json = (obj: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      ...SECURITY_HEADERS,
      ...headers,
    },
  });

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function safeSend(ws: WebSocket, payload: string): boolean {
  try {
    ws.send(payload);
    return true;
  } catch {
    return false;
  }
}

function safeClose(ws: WebSocket, code = 1000): void {
  try {
    ws.close(code);
  } catch {
    // Client may already have disconnected.
  }
}

async function toBuffer(data: unknown): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.arrayBuffer();
  throw new Error(`unsupported binary frame type: ${Object.prototype.toString.call(data)}`);
}

function isAllowedWsOrigin(request: Request, reqUrl: URL): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // Native CLI / non-browser client
  try {
    const o = new URL(origin);
    if (o.host === reqUrl.host) return true;
    if (o.hostname === "localhost" || o.hostname === "127.0.0.1") return true;
    if (o.hostname.endsWith(".workers.dev") && o.protocol === "https:") return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Origin policy for paid/credentialed browser APIs (engineer TTS). Stricter than the WS policy:
 * same host, local dev (localhost / 127.0.0.1 / [::1]), or a sibling Worker on the SAME
 * `<account>.workers.dev` subdomain (preview URLs). Arbitrary third-party `*.workers.dev`
 * origins are rejected so other sites cannot proxy our TTS keys.
 *
 * Returns the origin to echo, `null` when no Origin header was sent (non-browser client,
 * covered by the rate limiter), or `false` when the origin is disallowed.
 */
export function allowedApiOrigin(request: Request, reqUrl: URL): string | null | false {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    const o = new URL(origin);
    if (o.protocol !== "https:" && o.protocol !== "http:") return false;
    if (o.host === reqUrl.host) return origin;
    if (o.hostname === "localhost" || o.hostname === "127.0.0.1" || o.hostname === "[::1]") return origin;
    if (reqUrl.hostname.endsWith(".workers.dev") && o.protocol === "https:") {
      const account = reqUrl.hostname.split(".").slice(-3).join(".");
      if (o.hostname.endsWith(`.${account}`)) return origin;
    }
    return false;
  } catch {
    return false;
  }
}

/** Read a request body as text, aborting once more than `maxBytes` have streamed in. */
async function readBodyCapped(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

function clientIp(request: Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null
  );
}

export function createRefereeHandler(assets: RefereeAssets): ExportedHandler<Env> {
  const simModule = assets.simModule;
  const simBuf = toArrayBuffer(assets.simBytes);
  const trackBuf = toArrayBuffer(assets.trackBytes);
  const trackBytes = new Uint8Array(trackBuf);
  const simBytes = new Uint8Array(simBuf);

  // Computed once per isolate/handler; identity of the currently deployed track & kernel.
  const trackHash = fnv1a64(trackBytes);
  const trackHashHex = hex64(trackHash);
  const simHashHex = hex64(fnv1a64(simBytes));
  const boards = new BoardSnapshots({ track: trackHashHex, sim: simHashHex });

  // A change of physics or of what stands beside the road creates a new competition even on the same circuit.
  const eventKey = (track: string) => `${track}-${simHashHex}-w${WORLD_LAYOUT_VERSION}`;

  // Per-isolate sliding-window fallback rate limiter (used when REFEREE_LEDGER DO is unbound).
  const localBuckets = new Map<string, number[]>();
  const localNonces = new Map<string, number>();

  interface HouseGuard {
    hashes: Set<string>;
    laps: string[];
    /** The time of the house lap that ratings are measured by. */
    referenceMs: number | null;
    retryAt: number;
  }
  let houseGuard: HouseGuard | null = null;

  async function checkRateLimit(
    ledger: LedgerClient | null,
    bucket: string,
    limit: number,
    windowMs: number,
  ): Promise<{ allowed: boolean; retryAfterMs: number }> {
    const now = Date.now();
    if (ledger) {
      const r = await ledger.rateLimit(bucket, limit, windowMs, now);
      return { allowed: r.allowed, retryAfterMs: r.retryAfterMs };
    }
    let arr = localBuckets.get(bucket);
    if (!arr) {
      if (localBuckets.size > 512) localBuckets.clear();
      arr = [];
      localBuckets.set(bucket, arr);
    }
    while (arr.length > 0 && now - arr[0] >= windowMs) arr.shift();
    if (arr.length >= limit) {
      return { allowed: false, retryAfterMs: Math.max(1000, arr[0] + windowMs - now) };
    }
    arr.push(now);
    return { allowed: true, retryAfterMs: 0 };
  }

  async function consumeClaimNonce(
    env: Env,
    ledger: LedgerClient | null,
    nonce: string,
  ): Promise<boolean> {
    const now = Date.now();
    if (ledger) {
      return ledger.consumeNonce(nonce, "claim", CLAIM_TIMESTAMP_WINDOW_MS * 2, now);
    }
    const prevExp = localNonces.get(nonce);
    if (prevExp !== undefined && prevExp > now) return false;
    const kvKey = `cnonce:${nonce}`;
    const existing = await env.LEADERBOARD.get(kvKey);
    if (existing !== null) {
      localNonces.set(nonce, now + CLAIM_TIMESTAMP_WINDOW_MS * 2);
      return false;
    }
    await env.LEADERBOARD.put(kvKey, "1", { expirationTtl: 600 });
    if (localNonces.size > 1024) localNonces.clear();
    localNonces.set(nonce, now + CLAIM_TIMESTAMP_WINDOW_MS * 2);
    return true;
  }

  /** Fetch verified top standings from DO + KV, stripping any entry with an invalid MAC. */
  async function loadVerifiedStandings(
    env: Env,
    ledger: LedgerClient | null,
    masterSecret: Uint8Array,
    evKey: string,
    limit = 100,
  ): Promise<{ entries: LeaderboardEntry[]; total: number; chainHead: string | null }> {
    const kvEntries = await topEntries(env.LEADERBOARD, evKey, limit, {
      secret: masterSecret,
      allowUnsealedLegacy: true,
    });
    if (!ledger) {
      return { entries: kvEntries, total: kvEntries.length, chainHead: null };
    }
    const { entries: doEntries, total, chainHead } = await ledger.topEntries(evKey, limit);
    // The ledger's order comes first: among equal times the next page goes on with it
    const merged = new Map<string, LeaderboardEntry>();
    for (const e of await sealedOnly(masterSecret, evKey, doEntries)) merged.set(e.pubkey, e);
    for (const e of kvEntries) {
      const cur = merged.get(e.pubkey);
      if (!cur || e.ticks < cur.ticks) merged.set(e.pubkey, e);
    }
    const sorted = [...merged.values()].sort((a, b) => a.ticks - b.ticks).slice(0, limit);
    return { entries: sorted, total: Math.max(Number(total) || 0, sorted.length), chainHead };
  }

  async function sealedOnly(masterSecret: Uint8Array, evKey: string, entries: LeaderboardEntry[]): Promise<LeaderboardEntry[]> {
    const valid: LeaderboardEntry[] = [];
    for (const e of entries) {
      if ((await verifyLeaderboardEntry(masterSecret, evKey, e, { allowUnsealedLegacy: false })).valid) valid.push(e);
    }
    return valid;
  }

  let zippedTrack: Promise<ArrayBuffer> | null = null;
  /** The edge packs text and wasm by itself, but not unknown binary data: the circuit would go out at its full size. */
  const zipTrack = (): Promise<ArrayBuffer> => {
    zippedTrack ??= new Response(new Blob([trackBuf]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
    zippedTrack.catch(() => { zippedTrack = null; });
    return zippedTrack;
  };

  const binaryWithEtag = async (
    request: Request,
    body: ArrayBuffer,
    contentType: string,
    hashHeader: string,
    hashHex: string,
    forever = false,
  ): Promise<Response> => {
    const etag = `"${hashHex}"`;
    const headers: Record<string, string> = {
      "content-type": contentType,
      [hashHeader]: hashHex,
      "x-event-hash": eventKey(trackHashHex),
      etag,
      "cache-control": forever ? "public, max-age=31536000, immutable" : "no-cache",
      "access-control-allow-origin": "*",
      ...SECURITY_HEADERS,
    };
    const inm = request.headers.get("if-none-match");
    if (inm && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag || t.trim() === "*")) {
      return new Response(null, { status: 304, headers });
    }
    const accepts = request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding") ?? "";
    if (body === trackBuf && /\bgzip\b/.test(String(accepts))) {
      const init = { headers: { ...headers, "content-encoding": "gzip", vary: "accept-encoding" }, encodeBody: "manual" as const };
      return new Response(await zipTrack(), init);
    }
    return new Response(body, { headers });
  };

  function handleSubmission(ws: WebSocket, env: Env, ctx: ExecutionContext, ip: string | null, origin: string): void {
    ws.accept();
    let header: SubmitHeader | null = null;
    let settled = false;

    ws.addEventListener("close", () => {
      settled = true;
    });
    ws.addEventListener("error", () => {
      settled = true;
    });

    const reject = (reason: string, detail?: string) => {
      settled = true;
      safeSend(ws, JSON.stringify({ type: "result", status: "rejected", reason, detail }));
      safeClose(ws, 1000);
    };

    ws.addEventListener("message", (event) => {
      if (settled) return;
      try {
        if (typeof event.data === "string") {
          if (header !== null) return reject("log_malformed", "duplicate header");
          header = parseSubmitHeader(event.data);
          safeSend(ws, JSON.stringify({ type: "ack", stage: "received" }));
          return;
        }
        if (header === null) return reject("log_malformed", "binary before header");
        const h = header;
        settled = true;
        ctx.waitUntil(
          (async () => {
            let raw: ArrayBuffer;
            try {
              raw = await toBuffer(event.data);
            } catch (err) {
              safeSend(
                ws,
                JSON.stringify({
                  type: "result",
                  status: "rejected",
                  reason: "log_malformed",
                  detail: String(err),
                }),
              );
              safeClose(ws, 1000);
              return;
            }
            try {
              await processLog(ws, env, h, raw, ip, origin);
            } catch (err) {
              safeSend(
                ws,
                JSON.stringify({
                  type: "result",
                  status: "rejected",
                  reason: "internal",
                  detail: String(err),
                }),
              );
              safeClose(ws, 1011);
            }
          })(),
        );
      } catch (err) {
        if (err instanceof LogFormatError) {
          reject(err.message === "too_large" ? "too_large" : "log_malformed", err.message);
        } else {
          reject("internal", String(err));
        }
      }
    });
  }

  async function processLog(
    ws: WebSocket,
    env: Env,
    header: SubmitHeader,
    raw: ArrayBuffer,
    ip: string | null,
    origin: string,
  ): Promise<void> {
    const rawBytes = new Uint8Array(raw);
    const done = (msg: Record<string, unknown>) => {
      safeSend(ws, JSON.stringify(msg));
      safeClose(ws, 1000);
    };

    if (rawBytes.byteLength > MAX_LOG_BYTES) {
      return done({
        type: "result",
        status: "rejected",
        reason: "too_large",
        detail: `bytes=${rawBytes.byteLength}`,
      });
    }
    if (header.logBytes !== 0 && header.logBytes !== rawBytes.byteLength) {
      return done({
        type: "result",
        status: "rejected",
        reason: "log_malformed",
        detail: `logBytes=${header.logBytes} actual=${rawBytes.byteLength}`,
      });
    }

    // Parse + track match --------------------------------------------------------
    let log;
    try {
      log = parseLapLog(raw);
    } catch (err) {
      const reason =
        err instanceof LogFormatError && err.message === "too_large" ? "too_large" : "log_malformed";
      return done({ type: "result", status: "rejected", reason, detail: String(err) });
    }
    // One lap from a standstill on the grid is the whole log: a run-up before the line would be a faster lap
    if (log.claimedLapTicks < 1 || log.claimedLapTicks !== log.tickCount) {
      return done({
        type: "result",
        status: "rejected",
        reason: "log_malformed",
        detail: `claimedLapTicks=${log.claimedLapTicks} tickCount=${log.tickCount}`,
      });
    }
    if (log.trackHash !== trackHash) {
      return done({
        type: "result",
        status: "rejected",
        reason: "track_mismatch",
        detail: `log=${hex64(log.trackHash)} active=${trackHashHex}`,
      });
    }

    // 1. Ed25519 Signature over raw LAPLOG --------------------------------------
    let pubkey: Uint8Array;
    let sig: Uint8Array;
    try {
      pubkey = b64decode(header.pubkey, 32);
      sig = b64decode(header.sig, 64);
    } catch (err) {
      return done({ type: "result", status: "rejected", reason: "log_malformed", detail: String(err) });
    }
    if (!(await verifySignature(pubkey, sig, rawBytes))) {
      return done({ type: "result", status: "rejected", reason: "bad_signature" });
    }
    const pubkeyHex = bytesToHex(pubkey);
    const ledger = createLedgerClient(env.REFEREE_LEDGER);
    const masterSecret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
    const ipHash = ip ? await computeIpSubnetHash(masterSecret, ip) : undefined;

    // Global per-pubkey submission rate limit (protects 30s WASM CPU budget from abuse).
    if (ledger) {
      const pkLimit = await checkRateLimit(ledger, `rl:submit:pk:${pubkeyHex.slice(0, 16)}`, SUBMIT_PK_RATE_LIMIT, SUBMIT_WINDOW_MS);
      if (!pkLimit.allowed) {
        return done({ type: "result", status: "rejected", reason: "rate_limited", detail: "too_many_submissions" });
      }
    }

    const logSha256 = await sha256Hex(rawBytes);

    // 2. Multi-layer Anti-TAS gate (ADR-006 + ADR-009 + Audit Hardening):
    const combinedFlags = new Set<string>();
    let expectedSid: string | undefined;
    let sessionElapsedMs: number | undefined;
    let heuristicContext: HeuristicContext | undefined;
    const labels: { input?: string; assist?: string } = {};

    if (header.sessionToken !== undefined) {
      const sv = await verifySessionToken(
        masterSecret,
        header.sessionToken,
        trackHashHex,
        simHashHex,
        ticksToMs(Math.max(log.tickCount, log.claimedLapTicks)),
        Date.now(),
        env.LEADERBOARD,
        { pubkeyPrefix: pubkeyHex.slice(0, 16), ipSubnetHash: ipHash, maxAgeMs: LATE_LAP_MS },
      );
      if (sv.tampered) {
        return done({
          type: "result",
          status: "rejected",
          reason: sv.reason === "session_event_mismatch" ? "track_mismatch" : "telemetry_tampered",
          detail: sv.reason,
        });
      }
      expectedSid = sv.payload?.sid;
      sessionElapsedMs = sv.elapsedMs;
      // Completing a >= 5s lap faster than real wall-clock time is physically impossible -> hard reject!
      if (sv.flags.includes("session_clock_impossible")) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "session_clock_impossible",
        });
      }
      for (const f of sv.flags) combinedFlags.add(f);
    }

    // Optional v2 header envelope signature: cryptographically binds name, claimMode,
    // sessionId, behaviorSha256, and logSha256 under the driver's Ed25519 key so no
    // field in the submit header can be spoofed or altered in transit.
    if (header.submitSig !== undefined) {
      let envSigBytes: Uint8Array;
      try {
        envSigBytes = b64decode(header.submitSig, 64);
      } catch {
        return done({ type: "result", status: "rejected", reason: "bad_signature", detail: "submit_sig_malformed" });
      }
      const behaviorSha256 = header.behaviorJson ? await sha256Hex(header.behaviorJson) : "";
      const envMsg = canonicalSubmitEnvelopeV2({
        trackHashHex,
        logSha256,
        name: header.name,
        claimMode: header.claimMode ?? "immediate",
        sessionId: expectedSid ?? "",
        behaviorSha256,
      });
      const envOk = await verifyTaggedSignature(pubkey, envSigBytes, SUBMIT_V2_DOMAIN_TAG, encoder.encode(envMsg));
      if (!envOk) {
        return done({ type: "result", status: "rejected", reason: "bad_signature", detail: "submit_envelope_invalid" });
      }
    }

    safeSend(ws, JSON.stringify({ type: "ack", stage: "verified" }));

    const hasBehavior = header.behaviorJson !== undefined || header.behaviorSig !== undefined;
    if (hasBehavior) {
      if (!header.behaviorJson || !header.behaviorSig) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "incomplete_behavior_envelope",
        });
      }
      const logHash64 = fnv1a64(rawBytes);
      const bv = await verifyAndAnalyzeBehavior(
        pubkey,
        header.behaviorJson,
        header.behaviorSig,
        log,
        logHash64,
        expectedSid,
        sessionElapsedMs,
      );
      if (bv.tampered) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: bv.reason,
        });
      }
      // Hard-reject cryptographic/browser-confirmed impossibilities (synthetic DOM events / mismatched behavior log).
      if (bv.flags.includes("synthetic_dom_events")) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "synthetic_dom_events",
        });
      }
      if (bv.flags.includes("telemetry_log_mismatch")) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "telemetry_log_mismatch",
        });
      }
      if (bv.parsed) {
        heuristicContext = { inputMode: bv.parsed.inputMode };
        labels.input = bv.parsed.inputMode;
        if (bv.parsed.assist) labels.assist = bv.parsed.assist;
      }
      for (const f of bv.flags) combinedFlags.add(f);
    }

    // In production (REQUIRE_SESSION_PROOF="true"), reject raw unauthenticated submissions
    // lacking a live /api/session challenge or signed RuntimeBehaviorV1 envelope.
    if ((!header.sessionToken || !hasBehavior) && env.REQUIRE_SESSION_PROOF === "true") {
      return done({
        type: "result",
        status: "rejected",
        reason: "telemetry_tampered",
        detail: "session_proof_required",
      });
    }

    // From here on the token is used up. The verdict is kept beside it: a driver whose connection broke sends the
    // same lap again and must get that verdict, while any other lap with this token stays refused.
    const sid = expectedSid;
    if (sid) {
      const claim = await claimSession(env, ledger, sid, pubkeyHex, logSha256);
      if (claim.state === "answered") return done(claim.answer);
      if (claim.state === "checking") return done({ type: "result", status: "checking", retryAfterMs: 3000 });
      if (claim.state === "used") {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "session_token_reused",
        });
      }
    }
    const settle = async (msg: Record<string, unknown>): Promise<void> => {
      if (sid && ledger) await ledger.storeAnswer(sid, pubkeyHex, logSha256, msg);
      else if (sid) await keepAnswerKV(env.LEADERBOARD, sid, pubkeyHex, logSha256, msg);
      done(msg);
    };
    try {
      await judge({
        origin, ws, env, header, raw, rawBytes, log, pubkeyHex, ledger, masterSecret, logSha256, hasBehavior, combinedFlags,
        heuristicContext, labels, settle,
      });
    } catch (err) {
      if (sid && ledger) await ledger.releaseSession(sid, pubkeyHex, logSha256).catch(() => {});
      else if (sid) await keepAnswerKV(env.LEADERBOARD, sid, pubkeyHex, logSha256, CHECK_FAILED).catch(() => {});
      throw err;
    }
  }

  /** Burn the single-use session token, atomically in the ledger, or say what became of it. */
  async function claimSession(
    env: Env,
    ledger: VerdictLedger | null,
    sid: string,
    pubkeyHex: string,
    logSha256: string,
  ): Promise<SessionClaim> {
    if (ledger) {
      const claim = await ledger.claimSession(sid, pubkeyHex, logSha256, SESSION_USED_TTL_MS);
      if (claim.state === "check") await markSessionUsed(env.LEADERBOARD, sid, pubkeyHex).catch(() => {});
      return claim;
    }
    if (!(await tryClaimSession(env.LEADERBOARD, sid))) {
      return recallAnswerKV(env.LEADERBOARD, sid, pubkeyHex, logSha256);
    }
    let burned = false;
    try {
      await keepAnswerKV(env.LEADERBOARD, sid, pubkeyHex, logSha256, null);
      await finalizeClaimedSession(env.LEADERBOARD, sid, pubkeyHex, true);
      burned = true;
    } finally {
      if (!burned) await finalizeClaimedSession(env.LEADERBOARD, sid, pubkeyHex, false);
    }
    return { state: "check" };
  }

  /** The laps the game itself drove on this circuit are public files, so a copy of one is nobody's lap. */
  async function loadHouseLaps(env: Env): Promise<HouseGuard> {
    if (houseGuard && (houseGuard.laps.length > 0 || Date.now() < houseGuard.retryAt)) return houseGuard;
    const guard: HouseGuard = { hashes: new Set(), laps: [], referenceMs: null, retryAt: Date.now() + HOUSE_RETRY_MS };
    try {
      const file = `https://assets.internal/house/${trackHashHex}-${simHashHex}.json`;
      const resp = await env.ASSETS?.fetch(file);
      const house = resp?.ok ? ((await resp.json()) as { referenceMs?: unknown; guard?: Array<{ sha256?: unknown; fp?: unknown }> }) : null;
      if (typeof house?.referenceMs === "number" && house.referenceMs > 0) guard.referenceMs = house.referenceMs;
      for (const lap of house?.guard ?? []) {
        if (typeof lap.sha256 === "string") guard.hashes.add(lap.sha256);
        if (typeof lap.fp === "string") guard.laps.push(lap.fp);
      }
    } catch {
      // Without the file the lap is judged as before; the next one asks again.
    }
    houseGuard = guard;
    return guard;
  }

  async function currentReference(env: Env): Promise<Reference | null> {
    const { referenceMs } = await loadHouseLaps(env);
    return referenceMs ? { eventKey: eventKey(trackHashHex), ms: referenceMs } : null;
  }

  interface Submission {
    origin: string;
    ws: WebSocket;
    env: Env;
    header: SubmitHeader;
    raw: ArrayBuffer;
    rawBytes: Uint8Array;
    log: LapLog;
    pubkeyHex: string;
    ledger: LedgerClient | null;
    masterSecret: Uint8Array;
    logSha256: string;
    hasBehavior: boolean;
    combinedFlags: Set<string>;
    heuristicContext?: HeuristicContext;
    labels: { input?: string; assist?: string };
    settle: (msg: Record<string, unknown>) => Promise<void>;
  }

  /** Forensics, copies, replay and the board. Every verdict goes through `settle`. */
  async function judge(submission: Submission): Promise<void> {
    const {
      ws, env, header, raw, rawBytes, log, pubkeyHex, ledger, masterSecret, logSha256, hasBehavior, combinedFlags,
      heuristicContext, labels, settle,
    } = submission;
    if (!header.sessionToken || !hasBehavior) {
      combinedFlags.add("no_session_proof");
    }

    const evKey = eventKey(trackHashHex);

    // Exact bit-for-bit cross-driver LAPLOG deduplication (catches stolen logs even on straight test tracks).
    const dupCheck = ledger
      ? await ledger.checkLogHash(evKey, logSha256, pubkeyHex)
      : await checkAndRecordLogHashKV(env.LEADERBOARD, evKey, logSha256, pubkeyHex);
    const house = await loadHouseLaps(env);
    if (dupCheck.duplicateOfOther || house.hashes.has(logSha256)) {
      return settle({
        type: "result",
        status: "rejected",
        reason: "heuristics_failed",
        detail: "replay_clone",
      });
    }

    const verdict = analyzeTelemetry(log.steer, log.throttle, log.brake, log.flags, heuristicContext);
    for (const f of verdict.flags) combinedFlags.add(f);

    const fp = computeLapFingerprint(log.steer, log.throttle, log.brake);
    const { entries: existingTop } = await loadVerifiedStandings(env, ledger, masterSecret, evKey, 100);
    const cloneMatch = findReplayClone(fp, pubkeyHex, existingTop);
    if (cloneMatch?.severe || isHouseLap(fp, house.laps)) {
      return settle({
        type: "result",
        status: "rejected",
        reason: "heuristics_failed",
        detail: "replay_clone",
      });
    }
    if (cloneMatch) combinedFlags.add("replay_clone");

    const allFlags = [...combinedFlags];
    if (allFlags.length >= 2) {
      return settle({
        type: "result",
        status: "rejected",
        reason: "heuristics_failed",
        detail: allFlags.join(","),
      });
    }
    safeSend(ws, JSON.stringify({ type: "ack", stage: "heuristics" }));

    const trust: "verified" | "legacy" | "flagged" =
      allFlags.length === 0
        ? "verified"
        : allFlags.length === 1 && allFlags[0] === "no_session_proof"
          ? "legacy"
          : "flagged";

    // Free-tier mode: defer the CPU-heavy replay to the Actions sweeper.
    if (env.VALIDATE_MODE === "queue") {
      const b64 = b64encode(rawBytes);
      const key = `pending:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`;
      await env.LEADERBOARD.put(
        key,
        JSON.stringify({
          event: evKey,
          name: header.name || "anon",
          pubkey: header.pubkey,
          sig: header.sig,
          logB64: b64,
          flags: allFlags,
          fp,
          trust,
          submittedAt: new Date().toISOString(),
        }),
        { expirationTtl: CLAIM_TTL_S },
      );
      return settle({ type: "result", status: "pending", lapTimeMs: ticksToMs(log.claimedLapTicks) });
    }

    // 3+4. Headless replay through the exact canonical WASM physics binary -------
    const replay = replayLap(simModule, trackBytes, log, rawBytes);
    if (!replay.ok) {
      return settle({
        type: "result",
        status: "rejected",
        reason: replay.reason === "track_limits" ? "track_limits" : "replay_mismatch",
        detail: replay.reason,
      });
    }
    safeSend(ws, JSON.stringify({ type: "ack", stage: "replayed" }));

    const lapTicks = replay.lapTicks!;
    const lapTimeMs = replay.lapTimeMs!;
    const stateHashHex = hex64(replay.stateHash!);
    const submittedAt = new Date().toISOString();

    // 5A. Deferred driver name claim mode: stage verified lap securely without polluting standings with "anon"
    if (header.claimMode === "deferred") {
      const nowMs = Date.now();
      const claimIdBytes = new Uint8Array(16);
      crypto.getRandomValues(claimIdBytes);
      const claimId = toB64Url(claimIdBytes);
      const expiresAt = nowMs + CLAIM_TTL_MS;
      const claimMac = await signClaimMac(masterSecret, {
        eventKey: evKey,
        claimId,
        pubkey: pubkeyHex,
        ticks: lapTicks,
        stateHash: stateHashHex,
        logSha256,
        expiresAt,
      });
      const record: StagedUnclaimedRecord = {
        eventKey: evKey,
        pubkey: pubkeyHex,
        claimId,
        ticks: lapTicks,
        ms: lapTimeMs,
        stateHash: stateHashHex,
        logSha256,
        trust,
        flags: allFlags,
        fp,
        submittedAt,
        claimMac,
        expiresAt,
        ...labels,
      };
      const stagedRes = ledger
        ? await ledger.stageUnclaimed(record, nowMs)
        : await stageUnclaimedKV(env.LEADERBOARD, record, nowMs);
      if (ledger && stagedRes.staged) {
        await stageUnclaimedKV(env.LEADERBOARD, stagedRes.active, nowMs).catch(() => {});
      }
      if (stagedRes.staged) {
        await env.LEADERBOARD.put(`unclaimed-log:${evKey}:${pubkeyHex}`, raw, {
          expirationTtl: CLAIM_TTL_S,
        });
      }
      const unclaimedMsg: Record<string, unknown> = {
        type: "result",
        status: "unclaimed",
        lapTimeMs: stagedRes.active.ms,
        projectedRank: stagedRes.projectedRank,
        qualifies: stagedRes.qualifies,
        claimId: stagedRes.active.claimId,
        claimMac: stagedRes.active.claimMac,
        claimExpiresAt: stagedRes.active.expiresAt,
        eventKey: evKey,
        trust,
      };
      if (allFlags.length > 0) unclaimedMsg.flags = allFlags;
      return settle(unclaimedMsg);
    }

    // 5B. Immediate named lap: HMAC-seal & commit atomically (DO hash chain + KV mirror)
    const sealedEntry = await sealLeaderboardEntry(masterSecret, evKey, {
      pubkey: pubkeyHex,
      name: header.name,
      ticks: lapTicks,
      ms: lapTimeMs,
      submittedAt,
      flags: allFlags,
      fp,
      trust,
      stateHash: stateHashHex,
      logSha256,
      ...labels,
    });

    let improved: boolean;
    let rank: number;
    let among: { total?: number; slower?: number } = {};
    if (ledger) {
      const res = await ledger.recordLap(evKey, sealedEntry, Date.now(), (await loadHouseLaps(env)).referenceMs);
      improved = res.improved;
      rank = res.rank;
      among = { total: res.total, slower: res.slower };
      if (improved) {
        await recordLap(env.LEADERBOARD, evKey, sealedEntry, masterSecret).catch(() => {});
        invalidateLeaderboardEventCache(evKey);
      }
    } else {
      const res = await recordLap(env.LEADERBOARD, evKey, sealedEntry, masterSecret);
      improved = res.improved;
      rank = res.rank;
    }

    if (improved) {
      await boards.invalidate(submission.origin, evKey);
      await env.LEADERBOARD.put(`log:${evKey}:${pubkeyHex.slice(0, 16)}`, raw, {
        expirationTtl: 30 * 24 * 3600,
      });
    }

    const acceptedMsg: Record<string, unknown> = {
      type: "result",
      status: "accepted",
      lapTimeMs: ticksToMs(lapTicks),
      rank,
      ...among,
      trust,
      entryMac: sealedEntry.mac,
    };
    if (allFlags.length > 0) acceptedMsg.flags = allFlags;
    return settle(acceptedMsg);
  }

  async function handleClaimName(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    const clHeader = request.headers.get("content-length");
    if (clHeader !== null) {
      const cl = Number(clHeader);
      if (Number.isFinite(cl) && cl > MAX_CLAIM_BYTES) return json({ error: "too large" }, 413);
    }
    const rawBody = await request.text();
    if (rawBody.length > MAX_CLAIM_BYTES || encoder.encode(rawBody).byteLength > MAX_CLAIM_BYTES) {
      return json({ error: "too large" }, 413);
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ error: "invalid json" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: "invalid json" }, 400);
    }

    const ledger = createLedgerClient(env.REFEREE_LEDGER);
    const masterSecret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
    const ip = clientIp(request);
    const ipHash = ip ? await computeIpSubnetHash(masterSecret, ip) : "anon";

    const ipRl = await checkRateLimit(ledger, `rl:claim:ip:${ipHash}`, CLAIM_RATE_LIMIT, CLAIM_WINDOW_MS);
    if (!ipRl.allowed) {
      return json(
        { error: "rate_limited", retryAfterMs: ipRl.retryAfterMs },
        429,
        { "retry-after": String(Math.ceil(ipRl.retryAfterMs / 1000)) },
      );
    }

    const activeEvKey = eventKey(trackHashHex);
    const reqEventKey = typeof body.eventKey === "string" ? body.eventKey : activeEvKey;
    if (reqEventKey !== activeEvKey) {
      return json({ error: "event_mismatch", detail: "track_or_sim_rotated" }, 409);
    }

    const claimId = typeof body.claimId === "string" ? body.claimId : "";
    const claimMac = typeof body.claimMac === "string" ? body.claimMac : "";
    const pubkeyB64 = typeof body.pubkey === "string" ? body.pubkey : "";
    const sigB64 = typeof body.sig === "string" ? body.sig : "";
    const nonce = typeof body.nonce === "string" ? body.nonce : "";
    const timestamp = typeof body.timestamp === "number" && Number.isFinite(body.timestamp) ? body.timestamp : NaN;

    if (
      claimId.length < 12 || claimId.length > 64 ||
      claimMac.length < 32 || claimMac.length > 64 ||
      nonce.length < 12 || nonce.length > 64 ||
      !Number.isFinite(timestamp)
    ) {
      return json({ error: "malformed_claim_request" }, 400);
    }

    const cleanName = sanitizeDriverName(body.name, { fallbackAnon: false, rejectReserved: true });
    if (cleanName.length === 0) {
      return json({ error: "invalid_name", detail: "enter_a_driver_name" }, 400);
    }

    const nowMs = Date.now();
    if (Math.abs(nowMs - timestamp) > CLAIM_TIMESTAMP_WINDOW_MS) {
      return json({ error: "timestamp_expired" }, 400);
    }

    let pubkey: Uint8Array;
    let sig: Uint8Array;
    try {
      pubkey = b64decode(pubkeyB64, 32);
      sig = b64decode(sigB64, 64);
    } catch {
      return json({ error: "invalid_key_or_sig" }, 400);
    }
    const pubkeyHex = bytesToHex(pubkey);

    const pkRl = await checkRateLimit(ledger, `rl:claim:pk:${pubkeyHex.slice(0, 16)}`, CLAIM_RATE_LIMIT, CLAIM_WINDOW_MS);
    if (!pkRl.allowed) {
      return json(
        { error: "rate_limited", retryAfterMs: pkRl.retryAfterMs },
        429,
        { "retry-after": String(Math.ceil(pkRl.retryAfterMs / 1000)) },
      );
    }

    // 1. Verify driver's Ed25519 signature proving possession of the EXACT keypair that drove the lap!
    const msg = canonicalClaimNameMessage({
      eventKey: reqEventKey,
      claimId,
      name: cleanName,
      timestamp,
      nonce,
    });
    const sigOk = await verifyTaggedSignature(pubkey, sig, CLAIM_NAME_DOMAIN_TAG, encoder.encode(msg));
    if (!sigOk) {
      return json({ error: "bad_signature" }, 403);
    }

    // 2. Burn single-use nonce atomically to block claim replay attacks.
    const nonceFresh = await consumeClaimNonce(env, ledger, nonce);
    if (!nonceFresh) {
      return json({ error: "nonce_reused" }, 409);
    }

    // 3. Load server-authoritative staged unclaimed lap (NEVER trusts client time/ticks/rank!).
    const stored = ledger
      ? await ledger.getUnclaimed(activeEvKey, pubkeyHex, nowMs)
      : await getUnclaimedKV(env.LEADERBOARD, activeEvKey, pubkeyHex, nowMs);
    if (!stored) {
      return json({ error: "no_unclaimed_lap" }, 404);
    }
    if (stored.claimId !== claimId) {
      return json({ error: "claim_id_mismatch" }, 403);
    }
    if (stored.expiresAt <= nowMs) {
      return json({ error: "claim_expired" }, 410);
    }

    // 4. Constant-time HMAC verification of server-issued claimMac over stored verified replay fields.
    const macValid = await verifyClaimMac(
      masterSecret,
      {
        eventKey: stored.eventKey,
        claimId: stored.claimId,
        pubkey: stored.pubkey,
        ticks: stored.ticks,
        stateHash: stored.stateHash,
        logSha256: stored.logSha256,
        expiresAt: stored.expiresAt,
      },
      claimMac,
    );
    if (!macValid) {
      return json({ error: "invalid_claim_mac" }, 403);
    }

    // 5. Re-verify replay-clone check against latest standings before promoting.
    const { entries: latestTop } = await loadVerifiedStandings(env, ledger, masterSecret, activeEvKey, 100);
    if (stored.fp) {
      const clone = findReplayClone(stored.fp, pubkeyHex, latestTop);
      if (clone?.severe) {
        if (!ledger) await deleteUnclaimedKV(env.LEADERBOARD, activeEvKey, pubkeyHex);
        return json({ error: "replay_clone" }, 403);
      }
    }

    // 6. Seal official named LeaderboardEntry using 100% server-verified fields & promote atomically!
    const sealedEntry = await sealLeaderboardEntry(masterSecret, activeEvKey, {
      pubkey: stored.pubkey,
      name: cleanName,
      ticks: stored.ticks,
      ms: stored.ms,
      submittedAt: stored.submittedAt,
      flags: stored.flags,
      fp: stored.fp,
      trust: stored.trust,
      stateHash: stored.stateHash,
      logSha256: stored.logSha256,
      ...(stored.input ? { input: stored.input } : {}),
      ...(stored.assist ? { assist: stored.assist } : {}),
    });

    let improved = false;
    let rank = 1;
    let chainHead: string | null = null;
    let among: { total?: number; slower?: number } = {};
    if (ledger) {
      const prom = await ledger.consumeUnclaimedAndPromote({
        eventKey: activeEvKey,
        pubkey: pubkeyHex,
        claimId,
        sealedEntry,
        nowMs,
        referenceMs: (await loadHouseLaps(env)).referenceMs,
      });
      if (!prom.ok) {
        return json({ error: prom.reason ?? "claim_failed" }, 409);
      }
      improved = !!prom.improved;
      rank = prom.rank ?? 1;
      among = { total: prom.total, slower: prom.slower };
      chainHead = prom.chainHead ?? null;
      await deleteUnclaimedKV(env.LEADERBOARD, activeEvKey, pubkeyHex).catch(() => {});
      if (improved) {
        await recordLap(env.LEADERBOARD, activeEvKey, sealedEntry, masterSecret).catch(() => {});
        invalidateLeaderboardEventCache(activeEvKey);
      }
    } else {
      await deleteUnclaimedKV(env.LEADERBOARD, activeEvKey, pubkeyHex);
      const res = await recordLap(env.LEADERBOARD, activeEvKey, sealedEntry, masterSecret);
      improved = res.improved;
      rank = res.rank;
    }

    // Promote the verified replay log so other drivers can race this newly claimed ghost!
    const stagedLogKey = `unclaimed-log:${activeEvKey}:${pubkeyHex}`;
    if (improved) {
      await boards.invalidate(new URL(request.url).origin, activeEvKey);
      const stagedLog = await env.LEADERBOARD.get(stagedLogKey, "arrayBuffer");
      if (stagedLog) {
        await env.LEADERBOARD.put(`log:${activeEvKey}:${pubkeyHex.slice(0, 16)}`, stagedLog, {
          expirationTtl: 30 * 24 * 3600,
        });
      }
    }
    await env.LEADERBOARD.delete(stagedLogKey).catch(() => {});

    const { entries: afterEntries } = await loadVerifiedStandings(env, ledger, masterSecret, activeEvKey, 100);
    const digest = await computeLeaderboardDigest(activeEvKey, afterEntries);

    return json(
      {
        status: "claimed",
        improved,
        rank,
        ...among,
        lapTimeMs: stored.ms,
        name: cleanName,
        trust: stored.trust,
        entryMac: sealedEntry.mac,
        digest,
        chainHead,
      },
      200,
      { "cache-control": "no-store", "x-leaderboard-root": digest },
    );
  }

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);

      if (url.pathname === "/api/duel" || url.pathname.startsWith("/api/duel/")) {
        return routeDuel(request, url, env.RACE_ROOM, async () => {
          const ip = clientIp(request);
          if (!ip) return new Response(null, { status: 403 });
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
          const hash = await computeIpSubnetHash(secret, ip);
          const rl = await checkRateLimit(ledger, `rl:duel:ip:${hash}`, SESSION_RATE_LIMIT, SESSION_WINDOW_MS);
          return rl.allowed ? null : new Response(null, {
            status: 429, headers: { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) },
          });
        });
      }

      if (request.method === "OPTIONS" && url.pathname === "/api/engineer/speak") {
        const origin = allowedApiOrigin(request, url);
        if (origin === false) {
          return new Response(null, { status: 403, headers: { vary: "Origin", ...SECURITY_HEADERS } });
        }
        const h: Record<string, string> = {
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "600",
          vary: "Origin",
          ...SECURITY_HEADERS,
        };
        if (origin) h["access-control-allow-origin"] = origin;
        return new Response(null, { status: 204, headers: h });
      }

      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "content-type",
            ...SECURITY_HEADERS,
          },
        });
      }

      switch (url.pathname) {
        case "/":
          return json({
            service: "sttr-referee",
            rev: 8,
            sim: simHashHex,
            track: trackHashHex,
            event: eventKey(trackHashHex),
            rotation: currentRotationInfo(),
            endpoints: [
              "/api/session",
              "/api/submit (ws)",
              "/api/claim-name (post)",
              "/api/leaderboard",
              "/api/integrity",
              "/api/track/current",
              "/api/sim/current",
              "/api/replay?track&player",
            ],
          });

        case "/api/session": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
          const ip = clientIp(request);
          const ipHash = ip ? await computeIpSubnetHash(secret, ip) : undefined;
          if (ledger && ipHash) {
            const rl = await checkRateLimit(ledger, `rl:session:${ipHash}`, SESSION_RATE_LIMIT, SESSION_WINDOW_MS);
            if (!rl.allowed) {
              return json({ error: "rate_limited" }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
            }
          }
          const pkParam = url.searchParams.get("pk") ?? "";
          const pubkeyPrefix = /^[0-9a-f]{16}$/i.test(pkParam) ? pkParam.toLowerCase() : undefined;
          const { token, payload } = await issueSessionToken(secret, trackHashHex, simHashHex, Date.now(), {
            pubkeyPrefix,
            ipSubnetHash: ipHash,
          });
          return json(
            {
              token,
              sid: payload.sid,
              issuedAtMs: payload.iat,
              track: payload.track,
              sim: payload.sim,
              event: eventKey(trackHashHex),
              rotation: currentRotationInfo(),
            },
            200,
            { "cache-control": "no-store" },
          );
        }

        case "/api/claim-name":
          return handleClaimName(request, env);

        case "/api/sim/current":
          return binaryWithEtag(request, simBuf, "application/wasm", "x-sim-hash", simHashHex);

        case "/api/diag": {
          if (request.method !== "POST") return json({ error: "POST only" }, 405);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const ip = clientIp(request);
          let diagBucket = "rl:diag:local";
          if (ledger && ip) {
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            diagBucket = `rl:diag:${await computeIpSubnetHash(secret, ip)}`;
          }
          const clHeader = request.headers.get("content-length");
          if (clHeader !== null) {
            const cl = Number(clHeader);
            if (Number.isFinite(cl) && cl > MAX_DIAG_BYTES) {
              return json({ error: "too large" }, 413);
            }
          }
          const body = await request.text();
          if (body.length > MAX_DIAG_BYTES || encoder.encode(body).byteLength > MAX_DIAG_BYTES) {
            return json({ error: "too large" }, 413);
          }
          try {
            JSON.parse(body);
          } catch {
            return json({ error: "invalid json" }, 400);
          }
          const rl = await checkRateLimit(ledger, diagBucket, DIAG_RATE_LIMIT, DIAG_WINDOW_MS);
          if (!rl.allowed) {
            return json({ error: "rate limited" }, 429);
          }
          const now = Date.now();
          const key = `diag:${new Date(now).toISOString()}:${crypto.randomUUID().slice(0, 8)}`;
          await env.LEADERBOARD.put(key, body, { expirationTtl: 7 * 24 * 3600 });
          return json({ key });
        }

        case "/api/replay": {
          const t = url.searchParams.get("track") ?? trackHashHex;
          const player = url.searchParams.get("player") ?? "";
          if (!/^[0-9a-f]{16}$/.test(t) || !/^[0-9a-f]{16}$/.test(player)) {
            return json({ error: "bad track/player id" }, 400);
          }
          const event = eventKey(t), requested = url.searchParams.get("event");
          if (requested !== null && requested !== event) {
            return json({ error: "event_mismatch" }, 409, { "cache-control": "no-store" });
          }
          const bytes = await env.LEADERBOARD.get(`log:${event}:${player}`, "arrayBuffer");
          if (!bytes) return json({ error: "no replay stored" }, 404);
          // A personal best replaces the driver's log separately from the board.
          // Compare the verified finish tick before packing or caching a specific lap.
          const ms = url.searchParams.get("ms");
          const finishTicks = new DataView(bytes).getUint32(bytes.byteLength - 4, true);
          if (ms !== null && ms !== String(ticksToMs(finishTicks))) {
            return json({ error: "replay_time_mismatch" }, 409, { "cache-control": "no-store" });
          }
          return new Response(url.searchParams.get("pack") === "1" ? await packLog(new Uint8Array(bytes)) : bytes, {
            headers: {
              "content-type": "application/octet-stream",
              "x-event-hash": event,
              "cache-control": requested && ms !== null ? "public, max-age=604800, immutable" : "no-cache",
              "access-control-allow-origin": "*",
              ...SECURITY_HEADERS,
            },
          });
        }

        case "/api/track/current":
          return binaryWithEtag(request, trackBuf, "application/octet-stream", "x-track-hash", trackHashHex);
        // The same under names that never change their content, so that a second visit need not ask at all
        case `/api/track/${trackHashHex}`:
          return binaryWithEtag(request, trackBuf, "application/octet-stream", "x-track-hash", trackHashHex, true);
        case `/api/sim/${simHashHex}`:
          return binaryWithEtag(request, simBuf, "application/wasm", "x-sim-hash", simHashHex, true);

        case "/api/leaderboard": {
          if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "GET only" }, 405);
          const track = url.searchParams.get("track") ?? trackHashHex;
          if (!/^[0-9a-f]{16}$/.test(track)) return json({ error: "bad track hash" }, 400);
          // Old events are in the static archive. Never create a storage read or
          // an independent cache key for an arbitrary track supplied by a visitor.
          if (track !== trackHashHex) return json({
            error: "track_mismatch", live: { track: trackHashHex, sim: simHashHex }, rotation: currentRotationInfo(),
          }, 409, { "cache-control": "no-store" });
          const evKey = eventKey(track), page = Number(url.searchParams.get("page") ?? 1);
          if (!Number.isInteger(page) || page < 1 || page > MAX_BOARD_PAGES) return json({ error: "bad page" }, 400);
          const board = await boards.read(url.origin, track, evKey, async () => {
            const ledger = createLedgerClient(env.REFEREE_LEDGER);
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            if (page === 1) return loadVerifiedStandings(env, ledger, secret, evKey, BOARD_PAGE);
            if (!ledger) return { entries: [], total: 0, chainHead: null };
            const more = await ledger.topEntries(evKey, BOARD_PAGE, (page - 1) * BOARD_PAGE);
            return { ...more, entries: await sealedOnly(secret, evKey, more.entries) };
          }, page);
          if (!board) return json({ error: "standings_unavailable" }, 503, {
            "retry-after": String(BOARD_RETRY_S), "cache-control": "no-store",
          });
          const etag = `"${board.digest}-${board.generatedAtMs}"`;
          const expires = Math.min(board.generatedAtMs + BOARD_FRESH_MS, board.rotation.nextRotationMs);
          const maxAge = Math.max(0, Math.min(15, Math.floor((expires - Date.now()) / 1000)));
          const headers: Record<string, string> = {
            ...SECURITY_HEADERS,
            "access-control-allow-origin": "*",
            "content-type": "application/json",
            "cache-control": board.stale ? "no-store" : `public, max-age=${maxAge}, must-revalidate`,
            "x-leaderboard-root": board.digest,
            "x-leaderboard-stale": String(board.stale),
          };
          if (!board.stale) {
            headers.etag = etag;
            if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
          }
          return new Response(request.method === "HEAD" ? null : JSON.stringify(board), { headers });
        }

        // Somebody's own place, for a driver who is not on the page of the standings that is open
        case "/api/place": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const player = url.searchParams.get("player") ?? "", evKey = eventKey(trackHashHex);
          if (!/^[0-9a-f]{16}$/.test(player)) return json({ error: "bad player" }, 400);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          if (!ledger) return json({ error: "standings_unavailable" }, 503, { "cache-control": "no-store" });
          return json({ event: evKey, ...(await ledger.placeOf(evKey, player)) }, 200, { "cache-control": "private, max-age=30" });
        }

        // Real drivers over the six circuits of a season. Shared by everybody, so it is a little behind.
        case "/api/cup": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const ledger = createLedgerClient(env.REFEREE_LEDGER), period = currentRotationInfo().epoch, cup = Math.floor(period / CUP_ROUNDS);
          if (!ledger) return json({ error: "standings_unavailable" }, 503, { "cache-control": "no-store" });
          const value = await sharedJson(`${url.origin}/_apex/cup/${period}.json`, CUP_FRESH_S, async () => {
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            const { events } = await ledger.cupEvents((cup - 1) * CUP_ROUNDS, period);
            const rounds = [];
            for (const e of events) {
              const top = (await sealedOnly(secret, e.eventKey, e.top)).map(({ pubkey, name, ms }) => ({ player: pubkey.slice(0, 16), name, ms }));
              rounds.push({ period: e.period, track: e.eventKey.slice(0, 16), top });
            }
            const now = rounds.filter((r) => r.period >= cup * CUP_ROUNDS);
            const players = [...new Set(now.flatMap((r) => r.top.map((t) => t.player)))].slice(0, 96);
            const { results } = await ledger.driverResults(players, await currentReference(env));
            const divisions: Record<string, number> = {};
            for (const p of players) {
              const { division } = ratingOf(results[p] ?? []);
              if (division) divisions[p] = division;
            }
            return { cup, period, rounds: now, last: rounds.filter((r) => r.period < cup * CUP_ROUNDS), divisions };
          });
          return json(value, 200, { "cache-control": "public, max-age=60" });
        }

        // What a driver's own rating is made of
        case "/api/driver": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const player = url.searchParams.get("player") ?? "";
          if (!/^[0-9a-f]{16}$/.test(player)) return json({ error: "bad player" }, 400);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          if (!ledger) return json({ error: "standings_unavailable" }, 503, { "cache-control": "no-store" });
          const { results } = await ledger.driverResults([player], await currentReference(env));
          return json({ results: (results[player] ?? []).map(({ eventKey: event, period, ms, reference }) => ({ track: event.slice(0, 16), period, ms, reference })) },
            200, { "cache-control": "private, max-age=30" });
        }

        case "/api/ai/status": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const st = await getAiSystemStatus(env.AI, ledger);
          return json(st, 200, { "cache-control": "no-store" });
        }

        case "/api/engineer/status": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          return json(getEngineerTtsStatus(env), 200, { "cache-control": "no-store" });
        }

        case "/api/engineer/speak": {
          // (OPTIONS preflight for this route is answered above, before the generic handler.)
          // Paid TTS keys: only our own origin (or local dev) may call this from a browser.
          const allowedOrigin = allowedApiOrigin(request, url);
          const corsHeaders: Record<string, string> = allowedOrigin
            ? { "access-control-allow-origin": allowedOrigin, vary: "Origin" }
            : { vary: "Origin" };
          const sj = (obj: unknown, status: number, extra: Record<string, string> = {}): Response => {
            const r = json(obj, status, { ...corsHeaders, ...extra });
            if (!allowedOrigin) r.headers.delete("access-control-allow-origin");
            return r;
          };
          if (allowedOrigin === false) return sj({ error: "origin_not_allowed" }, 403);
          if (request.method !== "POST") return sj({ error: "POST only" }, 405);
          const clHeader = request.headers.get("content-length");
          if (clHeader !== null) {
            const cl = Number(clHeader);
            if (Number.isFinite(cl) && cl > 1024) return sj({ error: "payload_too_large" }, 413);
          }
          const rawBody = await readBodyCapped(request, 1024);
          if (rawBody === null) return sj({ error: "payload_too_large" }, 413);
          let payload: { text?: unknown; emotion?: unknown; role?: unknown };
          try {
            payload = JSON.parse(rawBody) as { text?: unknown; emotion?: unknown; role?: unknown };
          } catch {
            return sj({ error: "invalid_json" }, 400);
          }
          const text = sanitizeEngineerText(payload?.text);
          if (!text) return sj({ error: "empty_text" }, 400);
          const emotion = normalizeEmotion(payload?.emotion);
          const role = normalizeRole(payload?.role);
          const status = getEngineerTtsStatus(env);
          if (!status.available) {
            return sj({ error: "tts_unavailable", provider: "browser-fallback" }, 503);
          }

          // Edge cache by SHA-256(provider + voice hints + emotion + role + text) to slash repeat TTS cost & latency
          const voiceHint = status.activeProvider === "elevenlabs"
            ? `${env.ELEVENLABS_VOICE_ID ?? ""}:${env.ELEVENLABS_MODEL_ID ?? ""}`
            : status.activeProvider === "gemini-tts"
              ? `${env.GEMINI_TTS_VOICE ?? ""}`
              : "aura2";
          const cacheHash = await sha256Hex(
            encoder.encode(`v1:${status.activeProvider}:${voiceHint}:${role}:${emotion}:${text}`),
          );
          const cacheReq = new Request(`https://engineer-tts.internal/cache/${cacheHash}`);
          const edgeCache = (typeof caches !== "undefined" && (caches as unknown as { default?: Cache }).default) || null;
          if (edgeCache) {
            try {
              const cached = await edgeCache.match(cacheReq);
              if (cached) {
                const hitHeaders = new Headers(cached.headers);
                hitHeaders.set("x-tts-cache", "hit");
                hitHeaders.set("vary", "Origin");
                if (allowedOrigin) hitHeaders.set("access-control-allow-origin", allowedOrigin);
                else hitHeaders.delete("access-control-allow-origin");
                return new Response(cached.body, { status: 200, headers: hitHeaders });
              }
            } catch { /* ignore local test Cache API quirks */ }
          }

          // Always rate-limit synthesis: the ledger DO when bound, otherwise the per-isolate fallback.
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const ip = clientIp(request);
          let ipHash: string | null = null;
          if (ip) {
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            ipHash = await computeIpSubnetHash(secret, ip);
          }
          const rl = await checkRateLimit(ledger, `rl:tts:ip:${ipHash ?? "noip"}`, 30, 60_000);
          if (!rl.allowed) {
            return sj({ error: "rate_limited" }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
          }

          // The voice model draws on the same daily allowance as the AI grid; without it the browser speaks
          if (ledger && status.activeProvider === "cloudflare-aura-2") {
            const spend = await ledger.reserveAiBudget(
              utcDayString(), Math.ceil(text.length * AURA2_NEURONS_PER_CHAR), AI_DAILY_SOFT_CAP_NEURONS);
            if (!spend.allowed) return sj({ error: "tts_unavailable", provider: "browser-fallback" }, 503);
          }

          const synthesized = await synthesizeEngineerVoice({ text, emotion, role }, env);
          if (!synthesized) {
            return sj({ error: "tts_synthesis_failed" }, 502);
          }
          const respHeaders: Record<string, string> = {
            "content-type": synthesized.contentType,
            "cache-control": "public, max-age=86400",
            "x-tts-provider": synthesized.provider,
            "x-tts-voice": synthesized.voice,
            "x-tts-cache": "miss",
            vary: "Origin",
            ...SECURITY_HEADERS,
          };
          if (allowedOrigin) respHeaders["access-control-allow-origin"] = allowedOrigin;
          const outRes = new Response(synthesized.audio.slice().buffer, { status: 200, headers: respHeaders });
          // Only cache under this key when the provider that answered is the one the key names;
          // a cascade fallback (e.g. ElevenLabs down -> Aura-2) must not poison the premium entry.
          if (edgeCache && synthesized.provider === status.activeProvider) {
            try {
              // Store an origin-neutral copy; the per-request CORS headers are re-applied on hit.
              const stored = outRes.clone();
              const storedHeaders = new Headers(stored.headers);
              storedHeaders.delete("access-control-allow-origin");
              storedHeaders.delete("vary");
              ctx.waitUntil(edgeCache.put(cacheReq, new Response(stored.body, { status: 200, headers: storedHeaders })));
            } catch { /* ignore */ }
          }
          return outRes;
        }

        case "/api/ai/grid": {
          if (request.method === "OPTIONS") {
            return new Response(null, {
              status: 204,
              headers: {
                "access-control-allow-origin": "*",
                "access-control-allow-methods": "POST, OPTIONS",
                "access-control-allow-headers": "content-type",
                ...SECURITY_HEADERS,
              },
            });
          }
          if (request.method !== "POST") return json({ error: "POST only" }, 405);
          const cl = Number(request.headers.get("content-length") ?? "0");
          if (Number.isFinite(cl) && cl > 8192) return json({ error: "payload_too_large" }, 413);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const ip = clientIp(request);
          if (ledger && ip) {
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            const ipHash = await computeIpSubnetHash(secret, ip);
            const rl = await checkRateLimit(ledger, `rl:ai:ip:${ipHash}`, 20, 60_000);
            if (!rl.allowed) {
              return json({ error: "rate_limited" }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
            }
          }
          const rawBody = await request.text();
          if (rawBody.length > 8192) return json({ error: "payload_too_large" }, 413);
          let payload: AIGridRequest;
          try {
            payload = JSON.parse(rawBody) as AIGridRequest;
          } catch {
            return json({ error: "invalid_json" }, 400);
          }
          const res = await generateAIGrid(payload ?? {}, { ai: env.AI, kv: env.LEADERBOARD, ledger });
          return json(res, 200, { "cache-control": "no-store" });
        }

        case "/api/ai/adapt": {
          if (request.method === "OPTIONS") {
            return new Response(null, {
              status: 204,
              headers: {
                "access-control-allow-origin": "*",
                "access-control-allow-methods": "POST, OPTIONS",
                "access-control-allow-headers": "content-type",
                ...SECURITY_HEADERS,
              },
            });
          }
          if (request.method !== "POST") return json({ error: "POST only" }, 405);
          const cl = Number(request.headers.get("content-length") ?? "0");
          if (Number.isFinite(cl) && cl > 8192) return json({ error: "payload_too_large" }, 413);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const ip = clientIp(request);
          if (ledger && ip) {
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            const ipHash = await computeIpSubnetHash(secret, ip);
            const rl = await checkRateLimit(ledger, `rl:ai:ip:${ipHash}`, 20, 60_000);
            if (!rl.allowed) {
              return json({ error: "rate_limited" }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
            }
          }
          const rawBody = await request.text();
          if (rawBody.length > 8192) return json({ error: "payload_too_large" }, 413);
          let payload: AIAdaptRequest;
          try {
            payload = JSON.parse(rawBody) as AIAdaptRequest;
          } catch {
            return json({ error: "invalid_json" }, 400);
          }
          const res = await adaptAIRace(payload ?? ({} as AIAdaptRequest), { ai: env.AI, ledger });
          return json(res, 200, { "cache-control": "no-store" });
        }

        case "/api/integrity": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const track = url.searchParams.get("track") ?? trackHashHex;
          if (!/^[0-9a-f]{16}$/.test(track)) return json({ error: "bad track hash" }, 400);
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
          const evKey = eventKey(track);
          const { entries } = await loadVerifiedStandings(env, ledger, secret, evKey, 100);
          const digest = await computeLeaderboardDigest(evKey, entries);
          const sealedCount = entries.filter((e) => typeof e.mac === "string" && e.mac.length > 0).length;
          const chain = ledger
            ? await ledger.auditChain(evKey, 200)
            : { count: 0, head: null, verified: true };
          return json(
            {
              track,
              sim: simHashHex,
              event: evKey,
              rotation: currentRotationInfo(),
              entryCount: entries.length,
              sealedCount,
              digest,
              chainHead: chain.head,
              chainCount: chain.count,
              chainVerified: chain.verified,
              ledgerBacked: !!ledger,
              sessionProofRequired: env.REQUIRE_SESSION_PROOF === "true",
            },
            200,
            { "cache-control": "no-store", "x-leaderboard-root": digest },
          );
        }

        case "/api/submit": {
          if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
            return json({ error: "expected websocket" }, 426);
          }
          if (!isAllowedWsOrigin(request, url)) {
            return json({ error: "forbidden origin" }, 403);
          }
          const ledger = createLedgerClient(env.REFEREE_LEDGER);
          const ip = clientIp(request);
          if (ledger && ip) {
            const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
            const ipHash = await computeIpSubnetHash(secret, ip);
            const rl = await checkRateLimit(ledger, `rl:submit:ip:${ipHash}`, SUBMIT_IP_RATE_LIMIT, SUBMIT_WINDOW_MS);
            if (!rl.allowed) {
              return json({ error: "rate_limited" }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
            }
          }
          const pair = new WebSocketPair();
          handleSubmission(pair[1], env, ctx, ip, url.origin);
          return new Response(null, { status: 101, webSocket: pair[0] });
        }

        default: {
          // 2–8 driver multiplayer room WebSocket upgrade (/api/room/ABCDEF).
          const roomMatch = /^\/api\/room\/([2-9A-HJ-NP-Z]{6})$/i.exec(url.pathname);
          if (roomMatch) {
            if (!env.RACE_ROOM) return json({ error: "rooms unavailable" }, 503);
            if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
              return json({ error: "expected websocket" }, 426);
            }
            if (!isAllowedWsOrigin(request, url)) {
              return json({ error: "forbidden origin" }, 403);
            }
            const ledger = createLedgerClient(env.REFEREE_LEDGER);
            const ip = clientIp(request);
            if (ledger && ip) {
              const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET, ledger);
              const ipHash = await computeIpSubnetHash(secret, ip);
              const rl = await checkRateLimit(ledger, `rl:room:ip:${ipHash}`, SESSION_RATE_LIMIT, SESSION_WINDOW_MS);
              if (!rl.allowed) {
                return json({ error: "rate_limited" }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
              }
            }
            const code = roomMatch[1].toUpperCase();
            const stub = env.RACE_ROOM.get(env.RACE_ROOM.idFromName(code));
            return stub.fetch(request);
          }
          // A page loaded in the seconds of a deploy may ask for the circuit before or after this one. It works out
          // for itself which one it got, so the current one is the right answer.
          const file = /^\/api\/(track|sim)\/[0-9a-f]{16}$/.exec(url.pathname);
          if (file) return new Response(null, { status: 307, headers: { location: `/api/${file[1]}/current`, "cache-control": "no-store" } });
          return json({ error: "not found" }, 404);
        }
      }
    },
  };
}

export default createRefereeHandler({
  simModule: SIM_WASM,
  simBytes: SIM_WASM_BYTES as ArrayBuffer,
  trackBytes: TRACK_BIN as ArrayBuffer,
}) satisfies ExportedHandler<Env>;
