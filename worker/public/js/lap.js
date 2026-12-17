// LAPLOG v1 serialization, Ed25519 identity (noble, key persisted locally),
// and WebSocket submission per CONTRACTS §§3-5.
import * as ed from "../vendor/ed25519.js";
import { fnv1a64 } from "./track.js";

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
  const priv = new Uint8Array(32);
  for (let i = 0; i < 32; i++) priv[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const pub = await ed.getPublicKeyAsync(priv);
  return { priv, pub };
}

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
  push(command) {
    writeCommand(this.view,this.length*8,command);
    ++this.length;
  }
  clear() { this.length = 0; }
  get bytes() { return new Uint8Array(this.view.buffer,0,this.length*8); }
}

export function buildLapLog(trackBytes, ticks, finalHash, lapTicks) {
  const n = ticks.length;
  const buf = new ArrayBuffer(20 + 8 * n + 12);
  const dv = new DataView(buf);
  [0x53, 0x54, 0x4c, 0x47].forEach((b, i) => dv.setUint8(i, b)); // "STLG"
  dv.setUint16(4, 1, true);
  dv.setUint16(6, 400, true);
  dv.setBigUint64(8, fnv1a64(trackBytes), true);
  dv.setUint32(16, n, true);
  if (ticks instanceof LapInputs) new Uint8Array(buf,20,n*8).set(ticks.bytes);
  else ticks.forEach((t, i) => writeCommand(dv,20+8*i,t));
  dv.setBigUint64(20 + 8 * n, finalHash, true);
  dv.setUint32(28 + 8 * n, lapTicks, true);
  return new Uint8Array(buf);
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const enc = new TextEncoder();

/** Fetch a stateless HMAC-signed session challenge before a competitive run (ADR-009). */
export async function fetchSession() {
  const r = await fetch("/api/session", { cache: "no-store" });
  if (!r.ok) throw new Error(`session: ${r.status}`);
  return r.json();
}

const SESSION_REFRESH_MS = 20 * 60 * 1000;

/** Owns the competitive /api/session token lifecycle: proactive 20-minute
 *  refresh, monotonic generation guard discarding stale in-flight fetches,
 *  and an immutable per-lap snapshot locked at tick 0 until consume(). */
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

  snapshotForLap() {
    if (this._activeLap) return this._activeLap;
    if (this._current?.token && this._current?.sid) {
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
    this.refresh(true);
    return used;
  }
}

export async function submitLap(log, name, onStage, proof = null) {
  const { priv, pub } = await identity();
  const tag = enc.encode("sttr-lap-v1");
  const msg = new Uint8Array(tag.length + log.length);
  msg.set(tag, 0);
  msg.set(log, tag.length);
  const sig = await ed.signAsync(msg, priv);

  const header = { type: "submit", pubkey: b64(pub), sig: b64(sig), name, logBytes: log.length };
  if (proof?.sessionToken) header.sessionToken = proof.sessionToken;
  if (proof?.behavior) {
    const behaviorJson = JSON.stringify(proof.behavior);
    const bTag = enc.encode("sttr-behavior-v1");
    const bPayload = enc.encode(behaviorJson);
    const bMsg = new Uint8Array(bTag.length + bPayload.length);
    bMsg.set(bTag, 0);
    bMsg.set(bPayload, bTag.length);
    const bSig = await ed.signAsync(bMsg, priv);
    header.behaviorJson = behaviorJson;
    header.behaviorSig = b64(bSig);
  }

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
      fail(new Error("connection closed (" + e.code + ") before result — your lap is kept locally as your PB ghost; it was not accepted to the leaderboard"));
    };
  });
}

/** Lowercase hex of this client's 32-byte Ed25519 public key. */
export async function myPubkeyHex() {
  const { pub } = await identity();
  return [...pub].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function fetchLeaderboard({ fresh = false } = {}) {
  const r = fresh
    ? await fetch(`/api/leaderboard?_=${Date.now()}`, { cache: "no-store" })
    : await fetch("/api/leaderboard");
  if (!r.ok) throw new Error(`leaderboard: ${r.status}`);
  return (await r.json()).entries;
}

/** Download a leaderboard lap's validated input log (LAPLOG bytes). */
export async function fetchReplay(player16) {
  const r = await fetch(`/api/replay?player=${player16}`);
  if (r.status === 404) throw new Error("no replay stored for this lap");
  if (!r.ok) throw new Error(`replay: ${r.status}`);
  return r.arrayBuffer();
}

export const fmtMs = (ms) => {
  const total = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const m = Math.floor(total / 60000), s = Math.floor((total % 60000) / 1000), f = total % 1000;
  return `${m}:${String(s).padStart(2, "0")}.${String(f).padStart(3, "0")}`;
};
