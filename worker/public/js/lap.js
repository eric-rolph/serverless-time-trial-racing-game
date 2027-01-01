// LAPLOG v1/v2 serialization, Ed25519 identity (noble, key persisted locally),
// and WebSocket submission per CONTRACTS §§3-5.
import * as ed from "../vendor/ed25519.js";
import { fnv1a64 } from "./track.js";
import { isSetup3, setupBytes, writeSetup, writeSetup3 } from "./car-setup.js";
import { unpackLog } from "./lap-store.js";
import { TICK_RATE } from "./sim.js";

const KEY_STORAGE = "sttr-ed25519-seed";
const HEX64_RE = /^[0-9a-f]{64}$/i;
let fallbackSeedHex = null;

async function identity() {
  let hex = null;
  try { hex = localStorage.getItem(KEY_STORAGE); } catch {}
  if (!hex || !HEX64_RE.test(hex)) hex = fallbackSeedHex;
  if (!hex || !HEX64_RE.test(hex)) {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    hex = [...seed].map((b) => b.toString(16).padStart(2, "0")).join("");
    fallbackSeedHex = hex;
    try { localStorage.setItem(KEY_STORAGE, hex); } catch {}
  } else {
    fallbackSeedHex = hex;
  }
  const priv = seedBytes(hex);
  const pub = await ed.getPublicKeyAsync(priv);
  return { priv, pub };
}

// ---------------------------------------------------------------- the driver's key as a file or a code
const OLD_KEYS = "sttr-ed25519-seed-old", CODE_TAG = "APEX1";
const DIGITS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // no I, L, O or U: they get misread
const CODE_BYTES = 35; // the key and three bytes that catch typing errors

const seedBytes = (hex) => Uint8Array.from({ length: 32 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
async function withCheck(seed) {
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", seed)), out = new Uint8Array(CODE_BYTES);
  out.set(seed);
  out.set(sum.subarray(0, 3), 32);
  return out;
}

async function seedFromText(text) {
  let code = String(text).trim();
  if (code.startsWith("{")) {
    try { code = String(JSON.parse(code).key); } catch { throw new Error("This file is not a driver key."); }
  }
  code = code.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (!code.startsWith(CODE_TAG)) throw new Error(`This is not a driver key. A key starts with ${CODE_TAG}.`);
  code = code.slice(CODE_TAG.length);
  const bytes = new Uint8Array(CODE_BYTES);
  let bits = 0, value = 0, at = 0;
  for (const c of code) {
    const d = DIGITS.indexOf(c);
    if (d < 0 || at >= CODE_BYTES) throw new Error("This key has a typing error. Check it and try again.");
    value = value << 5 | d; bits += 5;
    if (bits >= 8) { bits -= 8; bytes[at++] = value >> bits; value &= (1 << bits) - 1; }
  }
  const seed = bytes.slice(0, 32);
  if (at !== CODE_BYTES || (await withCheck(seed)).some((b, i) => b !== bytes[i])) {
    throw new Error("This key has a typing error. Check it and try again.");
  }
  return [...seed].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function oldKeys() {
  try { return JSON.parse(localStorage.getItem(OLD_KEYS)) ?? []; } catch { return []; }
}

/** Move a driver to another computer. The key never leaves this page except into the player's own hands. */
export const driverKey = {
  warning: "Whoever has this key is you: they can post laps under your name. Keep it to yourself.",

  /** {code, publicKey, fileName, file}: a code to type or paste, and the same as a small file. */
  async export() {
    const { priv, pub } = await identity(), bytes = await withCheck(priv);
    let text = "", bits = 0, value = 0;
    for (const b of bytes) {
      value = value << 8 | b; bits += 8;
      while (bits >= 5) { bits -= 5; text += DIGITS[value >> bits]; value &= (1 << bits) - 1; }
    }
    const code = `${CODE_TAG}-${text.match(/.{1,4}/g).join("-")}`;
    const publicKey = [...pub].map((b) => b.toString(16).padStart(2, "0")).join("");
    const file = JSON.stringify({ game: "APEX", key: code, note: this.warning }, null, 2);
    return { code, publicKey, fileName: `apex-driver-${publicKey.slice(0, 6)}.json`, file };
  },

  /** Become the driver of a code or of a file's text. The key used until now is kept. Reload the page afterwards. */
  async import(text) {
    const hex = await seedFromText(text);
    let now = null;
    try { now = localStorage.getItem(KEY_STORAGE); } catch { /* blocked: the next line says so */ }
    try {
      if (now && now !== hex) localStorage.setItem(OLD_KEYS, JSON.stringify([now, ...oldKeys().filter((k) => k !== now)].slice(0, 5)));
      localStorage.setItem(KEY_STORAGE, hex);
    } catch { throw new Error("This browser does not let the game store anything, so the key cannot be kept."); }
    fallbackSeedHex = hex;
    return { publicKey: await myPubkeyHex(), changed: now !== hex };
  },

  /** Can the last import be taken back? */
  get hasPrevious() { return oldKeys().length > 0; },
  async usePrevious() {
    const [last] = oldKeys();
    if (!last || !HEX64_RE.test(last)) throw new Error("No earlier key is kept here.");
    const now = localStorage.getItem(KEY_STORAGE);
    localStorage.setItem(OLD_KEYS, JSON.stringify([now, ...oldKeys().filter((k) => k !== last && k !== now)].filter(Boolean)));
    localStorage.setItem(KEY_STORAGE, last);
    fallbackSeedHex = last;
    return { publicKey: await myPubkeyHex() };
  },
};

// Store the quantized command as its exact eight wire bytes, not one JS
// object per tick. A completed log owns a copy so a restart can reuse storage.
function writeCommand(view, offset, t) {
  view.setInt16(offset, t.steer, true);
  view.setUint16(offset + 2, t.throttle, true);
  view.setUint16(offset + 4, t.brake, true);
  view.setUint16(offset + 6, t.flags, true);
}

export class LapInputs {
  constructor(limit) {
    this.view = new DataView(new ArrayBuffer(limit*8));
    this.length = 0;
  }
  /**
   * False when there is no room left. A race runs on past the limit of a counted lap: the ticks go on being counted, but
   * their inputs are not kept, and they are never sent anywhere.
   */
  push(command) {
    const fits = (this.length+1)*8 <= this.view.byteLength;
    if (fits) writeCommand(this.view,this.length*8,command);
    ++this.length;
    return fits;
  }
  clear() { this.length = 0; }
  get bytes() { return new Uint8Array(this.view.buffer,0,Math.min(this.length*8,this.view.byteLength)); }
}

export function buildLapLog(trackBytes, ticks, finalHash, lapTicks, setup = null) {
  const n = ticks.length;
  const version = setup === null ? 1 : isSetup3(setup) ? 3 : 2;
  const tail = 20 + 8 * n + setupBytes(version);
  const buf = new ArrayBuffer(tail + 12);
  const dv = new DataView(buf);
  [0x53, 0x54, 0x4c, 0x47].forEach((b, i) => dv.setUint8(i, b)); // "STLG"
  dv.setUint16(4, version, true);
  dv.setUint16(6, TICK_RATE, true);
  dv.setBigUint64(8, fnv1a64(trackBytes), true);
  dv.setUint32(16, n, true);
  if (ticks instanceof LapInputs) new Uint8Array(buf,20,n*8).set(ticks.bytes);
  else ticks.forEach((t, i) => writeCommand(dv,20+8*i,t));
  if (version === 3) writeSetup3(dv, tail - 12, setup);
  else if (version === 2) writeSetup(dv, tail - 4, setup);
  dv.setBigUint64(tail, finalHash, true);
  dv.setUint32(tail + 8, lapTicks, true);
  return new Uint8Array(buf);
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const b64Url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const enc = new TextEncoder();
const UNSAFE_NAME_RE = /[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>"'`]/g;
const EXCESS_COMBINING_RE = /(\p{M})\p{M}+/gu;
const COMBINING_LEAD_RE = /^\p{M}+/u;

export function sanitizeClientDriverName(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.normalize("NFKC").replace(UNSAFE_NAME_RE, "").replace(EXCESS_COMBINING_RE, "$1").replace(COMBINING_LEAD_RE, "");
  s = s.replace(/\s+/g, " ").trim();
  const cp = [...s];
  if (cp.length > 24) s = cp.slice(0, 24).join("").trim();
  return s;
}

async function sha256Hex(data) {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signTagged(priv, tagStr, payload) {
  const tag = enc.encode(tagStr);
  const body = typeof payload === "string" ? enc.encode(payload) : payload;
  const msg = new Uint8Array(tag.length + body.length);
  msg.set(tag, 0);
  msg.set(body, tag.length);
  return ed.signAsync(msg, priv);
}

/** Fetch a stateless HMAC-signed session challenge bound to this driver's pubkey prefix (ADR-009). */
export async function fetchSession(signal) {
  let qs = "";
  try {
    const pkHex = await myPubkeyHex();
    if (pkHex && pkHex.length >= 16) qs = `?pk=${pkHex.slice(0, 16)}`;
  } catch {}
  const r = await fetch(`/api/session${qs}`, { cache: "no-store", signal });
  if (!r.ok) throw new Error(`session: ${r.status}`);
  return r.json();
}

const SESSION_REFRESH_MS = 20 * 60 * 1000;

/** Only a requested ranked start may obtain a challenge. Pin it before tick
 *  zero and discard out-of-order or expired responses. */
export class SessionManager {
  constructor({ fetchFn = fetchSession, now = () => Date.now(), ttlMs = SESSION_REFRESH_MS, onStateChange = null } = {}) {
    this._fetchFn = fetchFn;
    this._now = now;
    this._ttlMs = ttlMs;
    this._onStateChange = onStateChange;
    this._gen = 0;
    this._current = null;
    this._activeLap = null;
    this._inFlight = null;
    this._state = "pending";
  }

  get state() {
    return this._state;
  }

  get current() {
    return this._current;
  }

  get activeLapSession() {
    return this._activeLap;
  }

  get inFlight() {
    return this._inFlight;
  }

  _setState(next) {
    if (this._state === next) return;
    this._state = next;
    this._onStateChange?.(next, this._current);
  }

  _isFresh(session) {
    return !!session?.token && !!session?.sid && (this._now() - session.fetchedAtMs < this._ttlMs);
  }

  refresh(force = false) {
    if (!force && this._isFresh(this._current)) {
      this._setState("ready");
      return Promise.resolve(this._current);
    }
    if (!force && this._inFlight) {
      return this._inFlight;
    }
    const gen = ++this._gen;
    if (!this._isFresh(this._current)) this._setState("pending");
    const p = Promise.resolve()
      .then(() => this._fetchFn())
      .then((s) => {
        if (gen !== this._gen) return this._current;
        if (s?.token && s?.sid) {
          this._current = { ...s, fetchedAtMs: this._now() };
          this._setState("ready");
          return this._current;
        }
        if (!this._isFresh(this._current)) {
          this._current = null;
          this._setState("offline");
        }
        return null;
      })
      .catch(() => {
        if (gen !== this._gen) return this._current;
        if (!this._isFresh(this._current)) {
          this._current = null;
          this._setState("offline");
        }
        return null;
      })
      .finally(() => {
        if (this._inFlight === p) this._inFlight = null;
      });
    this._inFlight = p;
    return p;
  }

  /** Wait only at a ranked start. A timed-out result cannot turn a local lap
   *  into a ranked one after driving has begun, even if key storage stalled. */
  async forStart({ force = false, timeout = 1200 } = {}) {
    if (globalThis.navigator?.onLine === false) return null;
    let timer;
    if (force) this._current = null;
    const pending = this.refresh(force);
    try {
      const reply = await Promise.race([
        pending,
        new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); }),
      ]);
      if (!reply && this._inFlight === pending) {
        this._gen++;
        this._inFlight = null;
        this._current = null;
        this._setState("offline");
      }
      return reply && reply === this._current && this._isFresh(reply) ? reply : null;
    } finally {
      clearTimeout(timer);
    }
  }

  snapshotForLap() {
    if (this._activeLap) return this._activeLap;
    if (this._isFresh(this._current)) {
      this._activeLap = this._current;
    }
    return this._activeLap;
  }

  clearLap() {
    this._activeLap = null;
  }

  consume() {
    const used = this._activeLap;
    this._activeLap = null;
    if (used && this._current === used) {
      this._current = null;
    }
    return used;
  }
}

/** Which circuit a log was driven on, as the referee writes it. */
export function trackOfLog(log) {
  return new DataView(log.buffer, log.byteOffset, log.byteLength).getBigUint64(8, true).toString(16).padStart(16, "0");
}

/**
 * Everything the referee needs besides the log itself. Signed once and kept: a lap that has to be sent again goes out
 * with the same signature and the same session, so the referee recognises it.
 */
export async function signLap(log, name, proof = null, opts = null) {
  const { priv, pub } = await identity();
  const sig = await signTagged(priv, "sttr-lap-v1", log);
  const claimMode = opts?.claimMode === "deferred" ? "deferred" : "immediate";
  const cleanName = sanitizeClientDriverName(name);
  const wireName = claimMode === "deferred" ? cleanName : (cleanName || "anon");

  const header = { type: "submit", pubkey: b64(pub), sig: b64(sig), name: wireName, logBytes: log.length };
  if (claimMode === "deferred") header.claimMode = "deferred";
  if (proof?.sessionToken) header.sessionToken = proof.sessionToken;
  let behaviorJson = "";
  if (proof?.behavior) {
    behaviorJson = JSON.stringify(proof.behavior);
    const bSig = await signTagged(priv, "sttr-behavior-v1", behaviorJson);
    header.behaviorJson = behaviorJson;
    header.behaviorSig = b64(bSig);
  }
  // Cryptographically sign header envelope (v2) binding name, claimMode, sessionId, behaviorSha256 & logSha256
  if (log.byteLength >= 16 && typeof crypto?.subtle?.digest === "function") {
    try {
      const trackHashHex = trackOfLog(log);
      const logSha256 = await sha256Hex(log);
      const behaviorSha256 = behaviorJson ? await sha256Hex(behaviorJson) : "";
      const sessionId = typeof proof?.sessionId === "string"
        ? proof.sessionId
        : typeof proof?.behavior?.sessionId === "string"
          ? proof.behavior.sessionId
          : "";
      const envMsg = ["v2", trackHashHex, logSha256, wireName, claimMode, sessionId, behaviorSha256].join("|");
      const envSig = await signTagged(priv, "sttr-submit-v2", envMsg);
      header.submitSig = b64(envSig);
    } catch {}
  }
  return header;
}

/** One attempt. Resolves with the referee's answer, rejects when the connection did not hold until then. */
export function postLap(header, log, onStage) {
  const payloadBuf = log.byteOffset === 0 && log.byteLength === log.buffer.byteLength
    ? log.buffer
    : log.slice().buffer;

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/submit`);
  ws.binaryType = "arraybuffer";
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { ws.close(); } catch {}
      fn(arg);
    };
    const finish = (m) => settle(resolve, m);
    const fail = (err) => settle(reject, err);
    const timeout = setTimeout(() => fail(new Error("submit timeout")), 60_000);
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify(header));
        ws.send(payloadBuf);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.type === "ack") onStage?.(m.stage);
        if (m.type === "result") finish(m);
      } catch {
        fail(new Error("malformed referee response"));
      }
    };
    ws.onerror = () => fail(new Error("websocket error"));
    ws.onclose = (e) => {
      fail(new Error(`the connection closed before the referee answered (${e.code})`));
    };
  });
}

/** Sign and send once. A lap that must not get lost goes through outbox.js. */
export async function submitLap(log, name, onStage, proof = null, opts = null) {
  return postLap(await signLap(log, name, proof, opts), log, onStage);
}

/**
 * Does this run count for the standings? Null when it does, otherwise the reason in words. Asked at the start of a lap,
 * where no session is opened for one that does not count, and again before anything is sent.
 */
export function whyUnranked(run = {}) {
  if (run.localTools) return "Practice on this computer. Not ranked.";
  if (run.own) return "Your own circuit. Not ranked.";
  if (run.archive) return "A past circuit. Not ranked.";
  if (run.wet) return "Wet practice. Not ranked.";
  if (run.corner) return "Corner practice. Not ranked.";
  if (run.guide) return "Guide lap. Not ranked.";
  if (run.free) return "Free running. Not ranked.";
  if (run.race) return "Race lap. Not ranked.";
  if (run.circuitChanged) return "The circuit has changed. Reload the page to drive the new one.";
  if (run.limits) return "You left the track too often or for too long, so this lap does not count.";
  if (run.rescue) return "You touched a rescue vehicle, so this lap does not count.";
  if (run.tainted) return "Test controls were used. Not ranked.";
  return null;
}

/** Cryptographically claim a server-verified unclaimed hot lap under a driver name (POST /api/claim-name). */
export async function claimDriverName({ eventKey, claimId, claimMac, name }) {
  const cleanName = sanitizeClientDriverName(name);
  if (!cleanName || cleanName.toLowerCase() === "anon" || cleanName.toLowerCase() === "anonymous") {
    throw new Error("Please enter a valid driver name.");
  }
  const { priv, pub } = await identity();
  const timestamp = Date.now();
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = b64Url(nonceBytes);
  const msg = ["v1", eventKey, claimId, cleanName, String(timestamp), nonce].join("|");
  const sig = await signTagged(priv, "sttr-claim-name-v1", msg);
  const resp = await fetch("/api/claim-name", {
    method: "POST",
    signal: AbortSignal.timeout(6000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      eventKey,
      claimId,
      claimMac,
      pubkey: b64(pub),
      name: cleanName,
      timestamp,
      nonce,
      sig: b64(sig),
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.detail || data?.error || `claim failed (${resp.status})`);
    err.code = data?.error || String(resp.status);
    err.status = resp.status;
    throw err;
  }
  return data;
}

/** Lowercase hex of this client's 32-byte Ed25519 public key. */
export async function myPubkeyHex() {
  const { pub } = await identity();
  return [...pub].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The standings of one circuit: pass the one that is loaded, or the board may belong to the next one already. */
export async function fetchLeaderboardPayload({ fresh = false, track = "", page = 1 } = {}) {
  const query = new URLSearchParams();
  if (track) query.set("track", track);
  if (page > 1) query.set("page", page);
  const url = `/api/leaderboard${query.size ? `?${query}` : ""}`;
  const r = await fetch(url, { cache: fresh ? "reload" : "default", signal: AbortSignal.timeout(4000) });
  if (r.status === 409) return r.json(); // the rotation watcher needs the current circuit hashes
  if (!r.ok) throw new Error(`leaderboard: ${r.status}`);
  return r.json();
}

/** Where a driver stands among all: { total, place: { rank, total, slower, ms } or null }. */
export async function fetchPlace(player16) {
  const r = await fetch(`/api/place?player=${player16}`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`place: ${r.status}`);
  return r.json();
}

/** "cup": the cup of the real drivers. "driver": the laps one driver's rating is made of. */
export async function fetchRanked(what, player16 = "") {
  const r = await fetch(`/api/${what}${player16 && `?player=${player16}`}`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`${what}: ${r.status}`);
  return r.json();
}

export async function fetchLeaderboard(options = {}) {
  return (await fetchLeaderboardPayload(options)).entries;
}

/** The finish tick is the last field in both LAPLOG versions. Match the referee's rounding. */
export function replayMatchesTime(log, ms) {
  if (log.byteLength < 32) return false;
  const view = new DataView(log.buffer, log.byteOffset, log.byteLength);
  const ticks = view.getUint32(view.byteLength - 4, true);
  return view.getUint16(6, true) === TICK_RATE && view.getUint32(16, true) === ticks &&
    Math.round(ticks * 1000 / TICK_RATE) === ms;
}

/** The same driver and time may occur on several layouts of one circuit. */
export async function fetchReplay(player16, track = "", ms = 0, event = "") {
  const query = new URLSearchParams({ player: player16 });
  if (track) query.set("track", track);
  if (ms) query.set("ms", ms);
  if (event) query.set("event", event);
  query.set("pack", "1");
  const r = await fetch(`/api/replay?${query}`, { signal: AbortSignal.timeout(6000) });
  if (r.status === 404) throw new Error("no replay stored for this lap");
  if (r.status === 409 || (r.ok && event && r.headers.get("x-event-hash") !== event)) {
    throw new Error("This replay does not match the event or lap time. Reload the page.");
  }
  if (!r.ok) throw new Error(`replay: ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const log = bytes[0] < 2 ? await unpackLog(bytes) : bytes; // a plain lap begins with its name, "STLG"
  if (ms && !replayMatchesTime(log, ms)) throw new Error("The replay time has changed. Refresh the standings.");
  return log.buffer;
}

export const fmtMs = (ms) => {
  const total = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const m = Math.floor(total / 60000), s = Math.floor((total % 60000) / 1000), f = total % 1000;
  return `${m}:${String(s).padStart(2, "0")}.${String(f).padStart(3, "0")}`;
};
