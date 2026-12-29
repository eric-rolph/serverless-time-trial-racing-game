// One short-lived invitation. No storage, room snapshots, reconnect or
// hibernation. The clients exchange their normal data-channel descriptions
// and then play peer to peer. Socket operations are synchronous.
const TTL = 180;
const CLAIM_MS = 5000;
const MAX_CODE = 32768;
const MAX_PENDING = 8;
const bytes = new TextEncoder();

function token(n) {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export const newDuelId = () => token(12);

function equal(a, b) {
  if (a.length !== b.length) return false;
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(a, b);
  // Node's Web Crypto does not expose the Workers extension.
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function close(ws, code) {
  try { ws.close(code, code === 1000 ? "complete" : "closed"); } catch { /* gone */ }
}

function read(data, type, field) {
  if (typeof data !== "string" || data.length > (type === "claim" ? 128 : MAX_CODE + 64)) return;
  try {
    const value = JSON.parse(data);
    if (value?.t === type && typeof value[field] === "string" && Object.keys(value).length === 2) return value[field];
  } catch { /* never report message contents */ }
}

// Match the APEX1 data-only envelope in online-link.js. Copy only its
// independent exchange ID, so a substring cannot keep the SDP alive.
function exchangeId(code, kind) {
  if (!code || code.length > MAX_CODE) return;
  const m = /^APEX1\.([IR])\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]+)$/.exec(code);
  if (!m || m[1] !== kind) return;
  let sdp;
  try { sdp = atob(m[3].replaceAll("-", "+").replaceAll("_", "/")); } catch { return; }
  if (/[^\x20-\x7e\r\n]|\r(?!\n)/.test(sdp)) return;
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter(l => /^m=/i.test(l));
  const candidates = lines.filter(l => l.startsWith("a=candidate:")).length;
  if (lines[0] !== "v=0" || media.length !== 1 || !/^m=application \d{1,5} UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0]) ||
      !lines.some(l => l.startsWith("a=fingerprint:")) || !lines.some(l => l.startsWith("a=sctp-port:")) ||
      !candidates || candidates > 64) return;
  return bytes.encode(m[2]);
}

export class DuelSignal {
  #id;
  #host;
  #guest;
  #key;
  #exchange;
  #expires;
  #timer;
  #pending = new Map();

  open(ws, id, isHost) {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(id)) return close(ws, 4004);
    if (isHost) {
      if (this.#id) return close(ws, 4001); // never overwrite an active or spent invite
      this.#id = id;
      this.#host = ws;
      const key = token(16);
      this.#key = bytes.encode(key);
      this.#expires = Date.now() + TTL * 1000;
      this.#timer = setTimeout(() => this.#end(4002), TTL * 1000);
      return this.#send(ws, { t: "invite", id, key, ttl: TTL });
    }
    if (!this.#live() || id !== this.#id || this.#guest || this.#pending.size >= MAX_PENDING) return close(ws, 4001);
    const timer = setTimeout(() => this.#reject(ws, 4002), CLAIM_MS);
    this.#pending.set(ws, { timer, until: Date.now() + CLAIM_MS });
  }

  message(ws, data) {
    if (!this.#live()) return;
    const pending = this.#pending.get(ws);
    if (pending) {
      if (Date.now() >= pending.until) return this.#reject(ws, 4002);
      const key = read(data, "claim", "key");
      if (!key || !/^[A-Za-z0-9_-]{22}$/.test(key)) return this.#reject(ws, 4004);
      if (ws.readyState !== 1 || !equal(this.#key, bytes.encode(key))) return this.#reject(ws, 4001);
      // Commit the first valid claim before any send or close can re-enter.
      this.#guest = ws;
      this.#key = undefined;
      this.#forget(ws);
      for (const other of this.#pending.keys()) this.#reject(other, 4001);
      return this.#send(this.#host, { t: "claimed" });
    }
    if (ws !== this.#host && ws !== this.#guest) return;
    if (ws === this.#host && this.#guest && !this.#exchange) {
      const code = read(data, "offer", "code");
      this.#exchange = exchangeId(code, "I");
      if (!this.#exchange) return this.#end(4004);
      return this.#send(this.#guest, { t: "offer", code });
    }
    if (ws === this.#guest && this.#exchange) {
      const code = read(data, "answer", "code");
      const id = exchangeId(code, "R");
      if (!id || !equal(id, this.#exchange)) return this.#end(4004);
      this.#send(this.#host, { t: "answer", code });
      return this.#end(1000);
    }
    this.#end(4004);
  }

  leave(ws) {
    if (ws === this.#host || ws === this.#guest) this.#end(4003);
    else if (this.#pending.has(ws)) this.#reject(ws, 4003);
  }

  #live() {
    if (this.#host && Date.now() >= this.#expires) this.#end(4002);
    if (this.#host && (this.#host.readyState !== 1 || (this.#guest && this.#guest.readyState !== 1))) this.#end(4003);
    return !!this.#host;
  }

  #send(ws, message) {
    try { ws.send(JSON.stringify(message)); } catch { this.#end(4003); }
  }

  #forget(ws) {
    clearTimeout(this.#pending.get(ws)?.timer);
    this.#pending.delete(ws);
  }

  #reject(ws, code) {
    this.#forget(ws);
    close(ws, code);
  }

  #end(code) {
    clearTimeout(this.#timer);
    const host = this.#host, guest = this.#guest;
    this.#host = this.#guest = this.#key = this.#exchange = undefined;
    for (const ws of this.#pending.keys()) this.#reject(ws, code);
    if (host) close(host, code);
    if (guest) close(guest, code);
  }
}
