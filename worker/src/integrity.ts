// SOTA cryptographic integrity, tamper-evident leaderboard attestation,
// deferred claim sealing, strict driver-name sanitization, and 3-day
// procedural track rotation epoch math (pure WebCrypto — zero Node deps).

const encoder = new TextEncoder();

export const SUBMIT_V2_DOMAIN_TAG = "sttr-submit-v2";
export const CLAIM_NAME_DOMAIN_TAG = "sttr-claim-name-v1";
export const ROTATION_DAYS = 3;
export const ROTATION_PERIOD_MS = ROTATION_DAYS * 86_400_000;
export const ROTATION_SEED_OFFSET = 910_000;

const KEY_DOMAIN_LB_ENTRY = "sttr-key-lb-entry-v1";
const KEY_DOMAIN_CLAIM = "sttr-key-claim-v1";
const KEY_DOMAIN_IP = "sttr-key-ip-v1";

// Strips C0/C1 controls, BiDi overrides/isolates, zero-width & soft formatting chars, and HTML meta-chars.
const UNSAFE_NAME_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>"'`]/g;
// Cap stacked combining diacritics (Zalgo protection) to at most 1 combining mark per base character.
const EXCESS_COMBINING_RE = /(\p{M})\p{M}+/gu;
const COMBINING_LEAD_RE = /^\p{M}+/u;
const RESERVED_ANON_NAMES = new Set(["anon", "anonymous"]);

export function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromB64Url(s: string): Uint8Array | null {
  if (typeof s !== "string" || s.length === 0 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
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

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Strictly sanitize a player driver name:
 *  - NFKC normalization (blocks fullwidth/compatibility spoofing)
 *  - Strips control, BiDi override, zero-width invisible, and HTML chars
 *  - Caps combining diacritics (blocks Zalgo UI breakage while allowing accents)
 *  - Collapses whitespace & caps to 24 Unicode code points
 */
export function sanitizeDriverName(
  raw: unknown,
  opts: { fallbackAnon?: boolean; rejectReserved?: boolean } = {},
): string {
  const { fallbackAnon = true, rejectReserved = false } = opts;
  if (typeof raw !== "string") return fallbackAnon ? "anon" : "";
  let s = raw.normalize("NFKC");
  s = s.replace(UNSAFE_NAME_CHARS_RE, "");
  s = s.replace(EXCESS_COMBINING_RE, "$1");
  s = s.replace(COMBINING_LEAD_RE, "");
  s = s.replace(/\s+/g, " ").trim();
  const codePoints = [...s];
  if (codePoints.length > 24) s = codePoints.slice(0, 24).join("").trim();
  if (rejectReserved && RESERVED_ANON_NAMES.has(s.toLowerCase())) {
    return "";
  }
  if (s.length === 0) return fallbackAnon ? "anon" : "";
  return s;
}

// Per-isolate cache for derived domain-separated HMAC CryptoKeys.
const derivedKeyCache = new Map<string, CryptoKey>();

function secretCacheTag(secret: Uint8Array): string {
  // Fast non-cryptographic cache discriminant (key never leaves isolate memory).
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  for (let i = 0; i < secret.length; i++) {
    h1 = Math.imul(h1 ^ secret[i], 0x01000193);
    h2 = Math.imul(h2 ^ (secret[i] + i), 0x85ebca6b);
  }
  return `${secret.length}:${h1 >>> 0}:${h2 >>> 0}`;
}

export function resetIntegrityKeyCache(): void {
  derivedKeyCache.clear();
}

async function deriveDomainHmacKey(masterSecret: Uint8Array, domain: string): Promise<CryptoKey> {
  const cacheKey = `${domain}|${secretCacheTag(masterSecret)}`;
  const hit = derivedKeyCache.get(cacheKey);
  if (hit) return hit;

  const rootKey = await crypto.subtle.importKey(
    "raw",
    masterSecret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const subKeyRaw = await crypto.subtle.sign("HMAC", rootKey, encoder.encode(domain));
  const subKey = await crypto.subtle.importKey(
    "raw",
    subKeyRaw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  if (derivedKeyCache.size > 32) derivedKeyCache.clear();
  derivedKeyCache.set(cacheKey, subKey);
  return subKey;
}

export async function signDomainHmac(
  masterSecret: Uint8Array,
  domain: string,
  payload: string,
): Promise<string> {
  const key = await deriveDomainHmacKey(masterSecret, domain);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toB64Url(new Uint8Array(sig));
}

export async function verifyDomainHmac(
  masterSecret: Uint8Array,
  domain: string,
  payload: string,
  macB64Url: string,
): Promise<boolean> {
  const macBytes = fromB64Url(macB64Url);
  if (!macBytes || macBytes.length !== 32) return false;
  const key = await deriveDomainHmacKey(masterSecret, domain);
  return crypto.subtle.verify("HMAC", key, macBytes, encoder.encode(payload));
}

/** Privacy-preserving IP-subnet HMAC (/24 for IPv4, /48 for IPv6) for session/rate-limit binding. */
export function normalizeIpSubnet(ip: string | null | undefined): string {
  if (!ip) return "unknown";
  const trimmed = ip.trim().toLowerCase();
  if (trimmed.includes(".")) {
    const parts = trimmed.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  } else if (trimmed.includes(":")) {
    const groups = trimmed.split(":").slice(0, 3);
    return `${groups.join(":")}::/48`;
  }
  return trimmed.slice(0, 48);
}

export async function computeIpSubnetHash(
  masterSecret: Uint8Array,
  ip: string | null | undefined,
): Promise<string> {
  const norm = normalizeIpSubnet(ip);
  const key = await deriveDomainHmacKey(masterSecret, KEY_DOMAIN_IP);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(norm)));
  return bytesToHex(sig.subarray(0, 8)); // 16-hex prefix
}

// ---- Tamper-Evident Leaderboard Entry Sealing -------------------------------

export interface SealableLeaderboardEntry {
  pubkey: string;
  name: string;
  ticks: number;
  ms: number;
  submittedAt: string;
  flags: string[];
  fp?: string;
  trust?: "verified" | "legacy" | "flagged";
  stateHash?: string;
  logSha256?: string;
  mac?: string;
  /** How the lap was driven: display only and not sealed, so that entries from before keep their seal. */
  input?: string;
  assist?: string;
}

export function canonicalLeaderboardPayload(
  eventKey: string,
  entry: SealableLeaderboardEntry,
): string {
  const flagsStr = Array.isArray(entry.flags) ? [...entry.flags].sort().join(",") : "";
  return [
    "sttr-lb-entry-v1",
    eventKey,
    entry.pubkey,
    entry.name,
    String(entry.ticks),
    String(entry.ms),
    entry.stateHash ?? "",
    entry.logSha256 ?? "",
    entry.trust ?? "",
    flagsStr,
    entry.fp ?? "",
    entry.submittedAt,
  ].join("|");
}

export async function sealLeaderboardEntry<T extends SealableLeaderboardEntry>(
  masterSecret: Uint8Array,
  eventKey: string,
  entry: T,
): Promise<T & { mac: string }> {
  const payload = canonicalLeaderboardPayload(eventKey, entry);
  const mac = await signDomainHmac(masterSecret, KEY_DOMAIN_LB_ENTRY, payload);
  return { ...entry, mac };
}

export async function verifyLeaderboardEntry(
  masterSecret: Uint8Array,
  eventKey: string,
  entry: SealableLeaderboardEntry,
  opts: { allowUnsealedLegacy?: boolean } = {},
): Promise<{ valid: boolean; status: "sealed" | "legacy_unsealed" | "tampered" }> {
  const { allowUnsealedLegacy = true } = opts;
  if (!entry.mac) {
    return allowUnsealedLegacy
      ? { valid: true, status: "legacy_unsealed" }
      : { valid: false, status: "tampered" };
  }
  const payload = canonicalLeaderboardPayload(eventKey, entry);
  const ok = await verifyDomainHmac(masterSecret, KEY_DOMAIN_LB_ENTRY, payload, entry.mac);
  return ok ? { valid: true, status: "sealed" } : { valid: false, status: "tampered" };
}

/** Deterministic SHA-256 root digest over a sorted leaderboard snapshot. */
export async function computeLeaderboardDigest(
  eventKey: string,
  entries: ReadonlyArray<SealableLeaderboardEntry>,
): Promise<string> {
  const lines = [`sttr-lb-root-v1|${eventKey}|${entries.length}`];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    lines.push(`${i + 1}:${e.ticks}:${e.pubkey}:${e.name}:${e.mac ?? "unsealed"}`);
  }
  return sha256Hex(lines.join("\n"));
}

// ---- Cryptographic Deferred Driver Name Claim Sealing -----------------------

export interface ClaimMacInput {
  eventKey: string;
  claimId: string;
  pubkey: string;
  ticks: number;
  stateHash: string;
  logSha256: string;
  expiresAt: number;
}

export function canonicalClaimMacPayload(c: ClaimMacInput): string {
  return [
    "sttr-claim-v1",
    c.eventKey,
    c.claimId,
    c.pubkey,
    String(c.ticks),
    c.stateHash,
    c.logSha256,
    String(c.expiresAt),
  ].join("|");
}

export async function signClaimMac(
  masterSecret: Uint8Array,
  input: ClaimMacInput,
): Promise<string> {
  return signDomainHmac(masterSecret, KEY_DOMAIN_CLAIM, canonicalClaimMacPayload(input));
}

export async function verifyClaimMac(
  masterSecret: Uint8Array,
  input: ClaimMacInput,
  mac: string,
): Promise<boolean> {
  return verifyDomainHmac(masterSecret, KEY_DOMAIN_CLAIM, canonicalClaimMacPayload(input), mac);
}

/** Canonical message signed by the driver's Ed25519 key under CLAIM_NAME_DOMAIN_TAG. */
export function canonicalClaimNameMessage(args: {
  eventKey: string;
  claimId: string;
  name: string;
  timestamp: number;
  nonce: string;
}): string {
  return [
    "v1",
    args.eventKey,
    args.claimId,
    args.name,
    String(args.timestamp),
    args.nonce,
  ].join("|");
}

/** Canonical header envelope signed by the driver's Ed25519 key under SUBMIT_V2_DOMAIN_TAG. */
export function canonicalSubmitEnvelopeV2(args: {
  trackHashHex: string;
  logSha256: string;
  name: string;
  claimMode: string;
  sessionId: string;
  behaviorSha256: string;
}): string {
  return [
    "v2",
    args.trackHashHex,
    args.logSha256,
    args.name,
    args.claimMode,
    args.sessionId,
    args.behaviorSha256,
  ].join("|");
}

/** Next append-only SHA-256 audit chain hash linking standings mutations. */
export async function nextAuditChainHash(
  prevHash: string,
  eventKey: string,
  action: string,
  pubkey: string,
  ticks: number,
  entryMac: string,
  ts: number,
): Promise<string> {
  return sha256Hex(`${prevHash}|${eventKey}|${action}|${pubkey}|${ticks}|${entryMac}|${ts}`);
}

// ---- 3-Day Procedural Track Rotation Epoch Metadata -------------------------

export interface RotationInfo {
  periodDays: number;
  epoch: number;
  seed: number;
  startsAt: string;
  nextRotationAt: string;
  nextRotationMs: number;
}

export function currentRotationInfo(nowMs = Date.now()): RotationInfo {
  const safeNow = Number.isFinite(nowMs) && nowMs >= 0 ? nowMs : Date.now();
  const epoch = Math.floor(safeNow / ROTATION_PERIOD_MS);
  const startsAtMs = epoch * ROTATION_PERIOD_MS;
  const nextRotationMs = (epoch + 1) * ROTATION_PERIOD_MS;
  return {
    periodDays: ROTATION_DAYS,
    epoch,
    seed: ROTATION_SEED_OFFSET + epoch,
    startsAt: new Date(startsAtMs).toISOString(),
    nextRotationAt: new Date(nextRotationMs).toISOString(),
    nextRotationMs,
  };
}
