// Stateless HMAC-SHA256 real-time session tokens (ADR-009, CONTRACTS §5).
//
// Issued via GET /api/session before a competitive lap begins (0 KV writes).
// Verified on submission to bound minimum real wall-clock elapsed time against
// the claimed lap duration, blocking instant offline solver uploads and
// fast-forward speedhacks without introducing KV write latency.

import type { LedgerClient, SessionClaim } from "./ledger";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SESSION_TTL_MS = 6 * 3600 * 1000; // 6 hours max validity
/**
 * How long a finished lap may take to arrive. It may have been driven offline, so this is as long as a circuit lives.
 * The lower bound (no lap faster than real time) is what stops solvers; an upper bound does not, since a solver can
 * ask for a token after it has finished computing.
 */
export const LATE_LAP_MS = 75 * 3600 * 1000;
const SESSION_USED_TTL_S = LATE_LAP_MS / 1000 + 300; // outlives every token it guards
const SESSION_USED_TTL_MS = SESSION_USED_TTL_S * 1000;
const MAX_USED_SIDS = 4096;
const MIN_WALL_RATIO = 0.94; // allow minor clock skew / NTP step (~6% margin)
const KV_SECRET_KEY = "sys:session-hmac-key-v1";
const SESSION_MAC_DOMAIN = "sttr-session-v1.";

let cachedKeyBytes: Uint8Array | null = null;
let cachedHmacSecret: Uint8Array | null = null;
let cachedHmacKey: CryptoKey | null = null;
const usedSids = new Map<string, number>();
const inFlightSids = new Set<string>();

function recordUsedSid(sid: string, nowMs = Date.now()): void {
  if (usedSids.has(sid)) usedSids.delete(sid);
  if (usedSids.size >= MAX_USED_SIDS) {
    for (const [k, exp] of usedSids) {
      if (exp <= nowMs) usedSids.delete(k);
    }
    while (usedSids.size >= MAX_USED_SIDS) {
      const oldest = usedSids.keys().next().value;
      if (oldest === undefined) break;
      usedSids.delete(oldest);
    }
  }
  usedSids.set(sid, nowMs + SESSION_USED_TTL_MS);
}

export interface SessionTokenPayload {
  v: 1;
  sid: string;
  track: string;
  sim: string;
  layout: number;
  iat: number; // server UTC epoch ms when issued
  /** Optional 16-hex prefix of driver's Ed25519 pubkey binding the session to one keypair. */
  pk?: string;
  /** Optional 16-hex HMAC of client IP subnet (/24 or /48) binding the session to origin network. */
  iph?: string;
}

export interface SessionBindOptions {
  pubkeyPrefix?: string;
  ipSubnetHash?: string;
  /** Oldest token to accept, 6 hours unless said otherwise. */
  maxAgeMs?: number;
}

export interface SessionVerification {
  ok: boolean;
  tampered: boolean;
  reason?: string;
  payload?: SessionTokenPayload;
  elapsedMs?: number;
  flags: string[];
}

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromB64Url(s: string): Uint8Array | null {
  try {
    const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function importHmacKey(secret: Uint8Array): Promise<CryptoKey> {
  if (cachedHmacKey && cachedHmacSecret && bytesEqual(secret, cachedHmacSecret)) {
    return cachedHmacKey;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  cachedHmacSecret = secret.slice();
  cachedHmacKey = key;
  return key;
}

/** Resolve (or atomically provision once) a 256-bit HMAC key for session/integrity seals. */
export async function resolveSessionSecret(
  kv?: KVNamespace,
  envSecret?: string,
  ledger?: LedgerClient | null,
): Promise<Uint8Array> {
  if (envSecret && envSecret.length >= 16) {
    return encoder.encode(envSecret);
  }
  if (cachedKeyBytes) return cachedKeyBytes;
  if (ledger) {
    const b64 = await ledger.getOrCreateSecret();
    const parsed = fromB64Url(b64);
    if (parsed && parsed.length === 32) {
      cachedKeyBytes = parsed;
      // Keep KV mirrored if available so legacy helpers / diagnostics read the same key.
      if (kv) {
        const kvVal = await kv.get(KV_SECRET_KEY).catch(() => null);
        if (!kvVal) await kv.put(KV_SECRET_KEY, b64).catch(() => {});
      }
      return parsed;
    }
  }
  if (kv) {
    const stored = await kv.get(KV_SECRET_KEY);
    if (stored) {
      const parsed = fromB64Url(stored);
      if (parsed && parsed.length === 32) {
        cachedKeyBytes = parsed;
        return cachedKeyBytes;
      }
    }
    const fresh = new Uint8Array(32);
    crypto.getRandomValues(fresh);
    await kv.put(KV_SECRET_KEY, toB64Url(fresh));
    cachedKeyBytes = fresh;
    return fresh;
  }
  // Ephemeral fallback for unit tests without KV
  const fresh = new Uint8Array(32);
  crypto.getRandomValues(fresh);
  cachedKeyBytes = fresh;
  return fresh;
}

/** Reset cached isolate secret, imported CryptoKey, and session-claim maps (used in unit tests). */
export function resetSessionSecretCache(): void {
  cachedKeyBytes = null;
  cachedHmacSecret = null;
  cachedHmacKey = null;
  usedSids.clear();
  inFlightSids.clear();
}

/** Mint a stateless HMAC-SHA256 signed session challenge token (optionally bound to pubkey + IP subnet). */
export async function issueSessionToken(
  secret: Uint8Array,
  track: string,
  sim: string,
  nowMs = Date.now(),
  bind?: SessionBindOptions,
): Promise<{ token: string; payload: SessionTokenPayload }> {
  const sidBytes = new Uint8Array(12);
  crypto.getRandomValues(sidBytes);
  const payload: SessionTokenPayload = {
    v: 1,
    sid: toB64Url(sidBytes),
    track,
    sim,
    layout: WORLD_LAYOUT_VERSION,
    iat: Math.floor(nowMs),
  };
  if (bind?.pubkeyPrefix && /^[0-9a-f]{16}$/i.test(bind.pubkeyPrefix)) {
    payload.pk = bind.pubkeyPrefix.toLowerCase();
  }
  if (bind?.ipSubnetHash && /^[0-9a-f]{16}$/i.test(bind.ipSubnetHash)) {
    payload.iph = bind.ipSubnetHash.toLowerCase();
  }
  const bodyB64 = toB64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(SESSION_MAC_DOMAIN + bodyB64)),
  );
  return { token: `${bodyB64}.${toB64Url(mac)}`, payload };
}

/** Verify token authenticity, event/pubkey/IP binding, TTL, and real wall-clock lower bound. */
export async function verifySessionToken(
  secret: Uint8Array,
  token: string,
  expectedTrack: string,
  expectedSim: string,
  lapTimeMs: number,
  nowMs = Date.now(),
  kv?: KVNamespace,
  bind?: SessionBindOptions,
): Promise<SessionVerification> {
  if (!Number.isFinite(lapTimeMs) || lapTimeMs < 0) {
    return { ok: false, tampered: true, reason: "invalid_lap_time", flags: ["telemetry_tampered"] };
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return { ok: false, tampered: true, reason: "malformed_session_token", flags: ["telemetry_tampered"] };
  }
  const [bodyB64, macB64] = parts;
  const macBytes = fromB64Url(macB64);
  const bodyBytes = fromB64Url(bodyB64);
  if (!macBytes || macBytes.length !== 32 || !bodyBytes) {
    return { ok: false, tampered: true, reason: "malformed_session_mac", flags: ["telemetry_tampered"] };
  }
  const macInput = encoder.encode(SESSION_MAC_DOMAIN + bodyB64);
  const key = await importHmacKey(secret);
  let valid = await crypto.subtle.verify("HMAC", key, macBytes, macInput);
  if (!valid && kv && cachedKeyBytes && bytesEqual(secret, cachedKeyBytes)) {
    // Heal cold-start split-brain: re-read canonical KV secret once if MAC fails under KV-cached key.
    cachedKeyBytes = null;
    const stored = await kv.get(KV_SECRET_KEY);
    const refreshed = stored ? fromB64Url(stored) : null;
    if (refreshed && refreshed.length === 32) {
      cachedKeyBytes = refreshed;
      if (!bytesEqual(refreshed, secret)) {
        const refreshedKey = await importHmacKey(refreshed);
        valid = await crypto.subtle.verify("HMAC", refreshedKey, macBytes, macInput);
      }
    }
  }
  if (!valid) {
    return { ok: false, tampered: true, reason: "invalid_session_mac", flags: ["telemetry_tampered"] };
  }

  let payload: SessionTokenPayload;
  try {
    payload = JSON.parse(decoder.decode(bodyBytes)) as SessionTokenPayload;
  } catch {
    return { ok: false, tampered: true, reason: "invalid_session_json", flags: ["telemetry_tampered"] };
  }

  if (
    payload.v !== 1 ||
    typeof payload.sid !== "string" ||
    typeof payload.iat !== "number" ||
    !Number.isFinite(payload.iat)
  ) {
    return { ok: false, tampered: true, reason: "invalid_session_fields", flags: ["telemetry_tampered"] };
  }
  // Legacy tokens omitted the layout, so even matching track and kernel bytes
  // cannot establish which barriers were present when this lap began.
  if (payload.track !== expectedTrack || payload.sim !== expectedSim || payload.layout !== WORLD_LAYOUT_VERSION) {
    return { ok: false, tampered: true, reason: "session_event_mismatch", flags: ["telemetry_tampered"] };
  }
  if (payload.pk && bind?.pubkeyPrefix && payload.pk.toLowerCase() !== bind.pubkeyPrefix.toLowerCase()) {
    return { ok: false, tampered: true, reason: "session_pubkey_mismatch", payload, flags: ["telemetry_tampered"] };
  }

  const elapsedMs = nowMs - payload.iat;
  if (elapsedMs < -5000 || elapsedMs > (bind?.maxAgeMs ?? SESSION_TTL_MS)) {
    return { ok: false, tampered: true, reason: "session_expired", payload, elapsedMs, flags: ["telemetry_tampered"] };
  }

  const flags: string[] = [];
  if (payload.iph && bind?.ipSubnetHash && payload.iph.toLowerCase() !== bind.ipSubnetHash.toLowerCase()) {
    flags.push("session_ip_drift");
  }
  // Real-time wall-clock lower bound: cannot complete an 85s lap in 2s of real time!
  if (lapTimeMs >= 5000 && elapsedMs < lapTimeMs * MIN_WALL_RATIO) {
    flags.push("session_clock_impossible");
  }

  return { ok: true, tampered: false, payload, elapsedMs, flags };
}

/** Atomically claim a session challenge ID before any async work to block concurrent WS bursts. */
export async function tryClaimSession(kv: KVNamespace, sid: string): Promise<boolean> {
  const now = Date.now();
  if (inFlightSids.has(sid)) return false;
  const exp = usedSids.get(sid);
  if (exp !== undefined) {
    if (exp > now) return false;
    usedSids.delete(sid);
  }
  inFlightSids.add(sid);
  try {
    const existing = await kv.get(`sid:${sid}`);
    if (existing !== null) {
      recordUsedSid(sid, Date.now());
      inFlightSids.delete(sid);
      return false;
    }
    return true;
  } catch (err) {
    inFlightSids.delete(sid);
    throw err;
  }
}

/** Finalize a claimed session ID: burn into isolate cache + KV when burn=true, always release inFlightSids. */
export async function finalizeClaimedSession(
  kv: KVNamespace,
  sid: string,
  pubkeyHex: string,
  burn: boolean,
): Promise<void> {
  try {
    if (burn) {
      await kv.put(`sid:${sid}`, pubkeyHex, { expirationTtl: SESSION_USED_TTL_S });
      recordUsedSid(sid, Date.now());
    }
  } finally {
    inFlightSids.delete(sid);
  }
}

/** Without the ledger the answers live in KV, one entry beside each used token. */
export async function keepAnswerKV(
  kv: KVNamespace,
  sid: string,
  pubkey: string,
  logSha256: string,
  answer: Record<string, unknown> | null,
): Promise<void> {
  await kv.put(`ans:${sid}`, JSON.stringify({ pubkey, logSha256, answer }), { expirationTtl: SESSION_USED_TTL_S });
}

export async function recallAnswerKV(
  kv: KVNamespace,
  sid: string,
  pubkey: string,
  logSha256: string,
): Promise<SessionClaim> {
  const kept = await kv
    .get<{ pubkey: string; logSha256: string; answer: Record<string, unknown> | null }>(`ans:${sid}`, "json")
    .catch(() => null);
  if (!kept || kept.pubkey !== pubkey || kept.logSha256 !== logSha256) return { state: "used" };
  return kept.answer ? { state: "answered", answer: kept.answer } : { state: "checking" };
}

/** Check whether a session challenge ID has already been consumed by a validated submission. */
export async function isSessionUsed(kv: KVNamespace, sid: string): Promise<boolean> {
  const exp = usedSids.get(sid);
  if (exp !== undefined) {
    if (exp > Date.now()) return true;
    usedSids.delete(sid);
  }
  return (await kv.get(`sid:${sid}`)) !== null;
}

/** Mark a session challenge ID as single-use consumed (zero KV writes on GET /api/session). */
export async function markSessionUsed(
  kv: KVNamespace,
  sid: string,
  pubkeyHex: string,
): Promise<void> {
  await kv.put(`sid:${sid}`, pubkeyHex, { expirationTtl: SESSION_USED_TTL_S });
  recordUsedSid(sid, Date.now());
}
