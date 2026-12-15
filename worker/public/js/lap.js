// LAPLOG v1 serialization, Ed25519 identity (noble, key persisted locally),
// and WebSocket submission per CONTRACTS §§3-5.
import * as ed from "../vendor/ed25519.js";
import { fnv1a64 } from "./track.js";

const KEY_STORAGE = "sttr-ed25519-seed";

async function identity() {
  let hex = localStorage.getItem(KEY_STORAGE);
  if (!hex) {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    hex = [...seed].map((b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(KEY_STORAGE, hex);
  }
  const priv = new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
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

export async function submitLap(log, name, onStage) {
  const { priv, pub } = await identity();
  const tag = new TextEncoder().encode("sttr-lap-v1");
  const msg = new Uint8Array(tag.length + log.length);
  msg.set(tag, 0);
  msg.set(log, tag.length);
  const sig = await ed.signAsync(msg, priv);

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/submit`);
  ws.binaryType = "arraybuffer";
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => { settled = true; ws.close(); reject(new Error("submit timeout")); }, 60_000);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "submit", pubkey: b64(pub), sig: b64(sig), name, logBytes: log.length }));
      ws.send(log.buffer);
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.type === "ack") onStage?.(m.stage);
        if (m.type === "result") { settled = true; clearTimeout(timeout); ws.close(); resolve(m); }
      } catch (err) {
        settled = true;
        clearTimeout(timeout);
        ws.close();
        reject(new Error("malformed referee response"));
      }
    };
    ws.onerror = () => { settled = true; clearTimeout(timeout); reject(new Error("websocket error")); };
    ws.onclose = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error("connection closed (" + e.code + ") before result — your lap is kept locally as your PB ghost; it was not accepted to the leaderboard"));
    };
  });
}

/** Lowercase hex of this client's 32-byte Ed25519 public key. */
export async function myPubkeyHex() {
  const { pub } = await identity();
  return [...pub].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function fetchLeaderboard() {
  const r = await fetch("/api/leaderboard");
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
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000), f = Math.round(ms % 1000);
  return `${m}:${String(s).padStart(2, "0")}.${String(f).padStart(3, "0")}`;
};
