// Binding contracts from docs/CONTRACTS.md — LAPLOG v1 to v3 (§3), quantization (§2).
import {
  CLAIM_NAME_DOMAIN_TAG,
  sanitizeDriverName,
  SUBMIT_V2_DOMAIN_TAG,
} from "./integrity";

import { CONTROL_MASK, flagsValid, readLogSetup, setupBytes, setupUsesControls, type CarSetup, type CarSetup3 } from "../public/js/car-setup.js";

export const TICK_RATE = 400;
export const MAX_TICKS = 72_000; // 3 minutes
export const LAPLOG_MAGIC = 0x474c5453; // "STLG" read as u32 LE
export const SIGNING_DOMAIN_TAG = "sttr-lap-v1";
export const BEHAVIOR_DOMAIN_TAG = "sttr-behavior-v1";
export { SUBMIT_V2_DOMAIN_TAG, CLAIM_NAME_DOMAIN_TAG };
export const MAX_LOG_BYTES = 1024 * 1024;
/** Tick flags a lap may carry: handbrake, shift up, shift down, drag reduction, boost (CONTRACTS section 2). */
export const TICK_FLAG_MASK = 0x001f;
/** A version 3 lap may also carry one live control command per tick: bits 8 to 12. */
export const TICK_FLAG_MASK_V3 = TICK_FLAG_MASK | CONTROL_MASK;

export interface LapLog {
  version: number;
  setup?: CarSetup | CarSetup3;
  /** Version 3 only: a control off stock in the setup, or a command in any tick. Needs a track with live controls. */
  usesControls?: boolean;
  tickRate: number;
  trackHash: bigint;
  tickCount: number;
  /** i16 steer values, one per tick (heuristics operate across steer/pedals) */
  steer: Int16Array;
  /** u16 throttle values, one per tick */
  throttle: Uint16Array;
  /** u16 brake values, one per tick */
  brake: Uint16Array;
  /** u16 bitfield flags, one per tick (TICK_FLAG_MASK, or TICK_FLAG_MASK_V3 in a version 3 log) */
  flags: Uint16Array;
  /** byte offset of the 8·N tick-record block inside the raw buffer */
  ticksByteOffset: number;
  finalStateHash: bigint;
  claimedLapTicks: number;
}

export class LogFormatError extends Error {}

export function parseLapLog(data: ArrayBuffer | ArrayBufferView): LapLog {
  // Single choke point for binary-frame normalization: runtimes disagree on
  // whether WebSocket binary messages arrive as ArrayBuffer or a view.
  const buf: ArrayBuffer = ArrayBuffer.isView(data)
    ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
    : data;
  if (buf.byteLength > MAX_LOG_BYTES) throw new LogFormatError("too_large");
  if (buf.byteLength < 32) throw new LogFormatError("truncated header");
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== LAPLOG_MAGIC) throw new LogFormatError("bad magic");
  const version = dv.getUint16(4, true);
  const setupSize = setupBytes(version);
  if (setupSize < 0) throw new LogFormatError(`unsupported version ${version}`);
  const tickRate = dv.getUint16(6, true);
  if (tickRate !== TICK_RATE) throw new LogFormatError(`tick rate ${tickRate} != ${TICK_RATE}`);
  const trackHash = dv.getBigUint64(8, true);
  const tickCount = dv.getUint32(16, true);
  if (tickCount < 1 || tickCount > MAX_TICKS) throw new LogFormatError("tick count out of range");
  const tail = 20 + 8 * tickCount + setupSize;
  const expected = tail + 12;
  if (buf.byteLength !== expected)
    throw new LogFormatError(`length ${buf.byteLength} != expected ${expected}`);

  let setup: CarSetup | CarSetup3 | undefined;
  if (version >= 2) {
    try { setup = readLogSetup(dv, version, tail) ?? undefined; }
    catch { throw new LogFormatError("invalid car setup"); }
  }
  let usesControls = setupUsesControls(setup);
  const steer = new Int16Array(tickCount);
  const throttle = new Uint16Array(tickCount);
  const brake = new Uint16Array(tickCount);
  const flags = new Uint16Array(tickCount);
  for (let i = 0; i < tickCount; i++) {
    const o = 20 + 8 * i;
    steer[i] = dv.getInt16(o, true);
    throttle[i] = dv.getUint16(o + 2, true);
    brake[i] = dv.getUint16(o + 4, true);
    const f = dv.getUint16(o + 6, true);
    if (!flagsValid(f, version)) throw new LogFormatError("reserved flag bits set");
    if ((f & CONTROL_MASK) !== 0) usesControls = true;
    flags[i] = f;
  }
  return {
    version,
    tickRate,
    trackHash,
    tickCount,
    steer,
    throttle,
    brake,
    flags,
    setup,
    ...(version === 3 ? { usesControls } : {}),
    ticksByteOffset: 20,
    finalStateHash: dv.getBigUint64(tail, true),
    claimedLapTicks: dv.getUint32(tail + 8, true),
  };
}

export function fnv1a64(bytes: Uint8Array): bigint {
  // 32-bit Math.imul FNV-1a-64 (16-bit split multiply by 0x01b3 + 2^40 shift into hi)
  // Bit-identical to BigInt FNV-1a-64 with zero per-byte BigInt allocations.
  let hi = 0xcbf29ce4 | 0;
  let lo = 0x84222325 | 0;
  for (let i = 0; i < bytes.length; i++) {
    lo ^= bytes[i];
    const t0 = Math.imul(lo & 0xffff, 0x01b3);
    const t1 = Math.imul(lo >>> 16, 0x01b3) + (t0 >>> 16);
    hi = (Math.imul(hi, 0x01b3) + (lo << 8) + (t1 >>> 16)) | 0;
    lo = (t0 & 0xffff) | ((t1 & 0xffff) << 16);
  }
  return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
}

export const hex64 = (v: bigint): string => v.toString(16).padStart(16, "0");

export function ticksToMs(ticks: number): number {
  return Math.round((ticks * 1000) / TICK_RATE);
}

export interface SubmitHeader {
  type: "submit";
  pubkey: string; // base64, 32 bytes
  sig: string; // base64, 64 bytes
  name: string;
  logBytes: number;
  /** "immediate" (default) posts directly; "deferred" stages verified unnamed lap for secure post-lap name claim. */
  claimMode?: "immediate" | "deferred";
  /** Optional Ed25519 signature over SUBMIT_V2_DOMAIN_TAG || canonicalSubmitEnvelopeV2 (authenticates name, mode, session, behavior, logSha256). */
  submitSig?: string;
  /** Optional stateless HMAC session token from GET /api/session (ADR-009). */
  sessionToken?: string;
  /** Optional canonical JSON string of RuntimeBehaviorV1 signed by the driver key. */
  behaviorJson?: string;
  /** Optional base64 64-byte Ed25519 signature over sttr-behavior-v1 || behaviorJson. */
  behaviorSig?: string;
}

const MAX_HEADER_CHARS = 16_384;
const B64_CHUNK_BYTES = 0x7ffe; // 32,766 — exact multiple of 3 so btoa() never emits mid-stream '=' padding

export function parseSubmitHeader(text: string): SubmitHeader {
  if (text.length > MAX_HEADER_CHARS) {
    throw new LogFormatError("header too large");
  }
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new LogFormatError("header is not JSON");
  }
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw new LogFormatError("header must be object");
  }
  const h = obj as Record<string, unknown>;
  if (h.type !== "submit") throw new LogFormatError("expected type=submit");
  if (typeof h.pubkey !== "string" || typeof h.sig !== "string")
    throw new LogFormatError("missing pubkey/sig");
  let claimMode: "immediate" | "deferred" = "immediate";
  if (h.claimMode !== undefined) {
    if (h.claimMode !== "immediate" && h.claimMode !== "deferred") {
      throw new LogFormatError("invalid claimMode");
    }
    claimMode = h.claimMode;
  }
  const cleanName = sanitizeDriverName(h.name, { fallbackAnon: false });
  const name = claimMode === "deferred" ? cleanName : (cleanName.length > 0 ? cleanName : "anon");
  let logBytes = 0;
  if (h.logBytes !== undefined) {
    if (
      typeof h.logBytes !== "number" ||
      !Number.isFinite(h.logBytes) ||
      !Number.isInteger(h.logBytes) ||
      h.logBytes < 0
    ) {
      throw new LogFormatError("invalid logBytes");
    }
    if (h.logBytes > MAX_LOG_BYTES) {
      throw new LogFormatError("too_large");
    }
    logBytes = h.logBytes;
  }
  const out: SubmitHeader = { type: "submit", pubkey: h.pubkey, sig: h.sig, name, logBytes };
  if (claimMode === "deferred") out.claimMode = "deferred";
  if (h.submitSig !== undefined) {
    if (typeof h.submitSig !== "string" || h.submitSig.length > 128) {
      throw new LogFormatError("invalid submitSig");
    }
    out.submitSig = h.submitSig;
  }
  if (h.sessionToken !== undefined) {
    if (typeof h.sessionToken !== "string" || h.sessionToken.length > 768) {
      throw new LogFormatError("invalid sessionToken");
    }
    out.sessionToken = h.sessionToken;
  }
  if (h.behaviorJson !== undefined) {
    if (typeof h.behaviorJson !== "string" || h.behaviorJson.length > 8192) {
      throw new LogFormatError("invalid behaviorJson");
    }
    out.behaviorJson = h.behaviorJson;
  }
  if (h.behaviorSig !== undefined) {
    if (typeof h.behaviorSig !== "string" || h.behaviorSig.length > 128) {
      throw new LogFormatError("invalid behaviorSig");
    }
    out.behaviorSig = h.behaviorSig;
  }
  return out;
}

export function b64encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let out = "";
  for (let i = 0; i < bytes.length; i += B64_CHUNK_BYTES) {
    const end = Math.min(i + B64_CHUNK_BYTES, bytes.length);
    let bin = "";
    for (let j = i; j < end; j++) bin += String.fromCharCode(bytes[j]);
    out += btoa(bin);
  }
  return out;
}

export function b64decode(s: string, expectedLen: number): Uint8Array {
  let bin: string;
  try {
    bin = atob(s);
  } catch {
    throw new LogFormatError("invalid base64");
  }
  if (bin.length !== expectedLen) throw new LogFormatError(`expected ${expectedLen} bytes`);
  const out = new Uint8Array(expectedLen);
  for (let i = 0; i < expectedLen; i++) out[i] = bin.charCodeAt(i);
  return out;
}
