// Manual signalling for a single pair. Codes contain network addresses and
// DTLS fingerprints. Exchange them privately, never in a URL or telemetry.
const CHANNEL = "apex-duel-1";
const STUN = "stun:stun.cloudflare.com:3478";
const MAX_CODE = 32768, MAX_PACKET = 1024, MAX_QUEUE = 32768;
// Leave room for one full 32-group window of commitments and reveals
// plus eight control packets delivered together after a brief stall.
const RATE = 120, BURST = 72;
const NO_ROUTE = "No direct route. Try enabling STUN on both devices, another network or a shared private VPN.";
const CANCELLED = "Connection cancelled.";
const utf8 = new TextEncoder();
const encode = s => btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const inviteId = () => encode(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));

function checkSdp(sdp) {
  // Never negotiate audio/video. The browser checks all remaining SDP and
  // performs the authenticated DTLS handshake against the supplied fingerprint.
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter(l => /^m=/i.test(l));
  const candidates = lines.filter(l => l.startsWith("a=candidate:"));
  if (lines[0] !== "v=0" || /[^\x20-\x7e\r\n]/.test(sdp) || /\r(?!\n)/.test(sdp) ||
      media.length !== 1 || !/^m=application \d{1,5} UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0]) ||
      !lines.some(l => l.startsWith("a=fingerprint:")) || !lines.some(l => l.startsWith("a=sctp-port:")) ||
      !candidates.length || candidates.length > 64) throw Error("Expected one WebRTC data channel.");
}

function readCode(text, kind) {
  const name = kind === "I" ? "invite" : "reply";
  try {
    if (typeof text !== "string" || text.length > MAX_CODE) throw Error();
    const code = text.replace(/\s/g, "");
    const match = /^APEX1\.([IR])\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]+)$/.exec(code);
    if (!match || match[1] !== kind) throw Error();
    const sdp = atob(match[3].replaceAll("-", "+").replaceAll("_", "/"));
    checkSdp(sdp);
    return { id: match[2], sdp };
  } catch {
    throw Error("Paste the complete Apex " + name + " code from the other driver.");
  }
}

function admit(bucket, time) {
  bucket.tokens = Math.min(BURST, bucket.tokens + RATE * (time - bucket.at) / 1000);
  bucket.at = time;
  if (bucket.tokens < 1) return false;
  --bucket.tokens;
  return true;
}

function packetSize(text) {
  if (typeof text !== "string" || !text.length || text.length > MAX_PACKET) return 0;
  const bytes = utf8.encode(text).length;
  return bytes <= MAX_PACKET ? bytes : 0;
}

export class OnlineLink {
  constructor({ onOpen, onMessage, onClose, onStatus, stun = false } = {}) {
    Object.assign(this, { onOpen, onMessage, onClose, onStatus, stun });
    this.closed = this.open = false;
    this.incoming = { tokens: BURST, at: performance.now() };
    this.outgoing = { ...this.incoming };
    this.cancelled = new Promise(resolve => { this.cancel = resolve; });
  }

  async invite() {
    this._start(true, inviteId());
    return this._negotiate("I");
  }

  async join(code) {
    const { id, sdp } = readCode(code, "I");
    this._start(false, id);
    return this._negotiate("R", sdp);
  }

  async accept(code) {
    const { id, sdp } = readCode(code, "R");
    if (this.closed || !this.host || !this.waiting) throw Error("Create an invite first.");
    if (id !== this.id) throw Error("That reply belongs to a different invite.");
    this.waiting = false;
    this._deadline(30000, NO_ROUTE);
    this.onStatus?.("Connecting to the other driver…");
    await this._negotiate(null, sdp);
  }

  _start(host, id) {
    if (this.pc || this.channel || this.closed) throw Error("Start a fresh connection.");
    if (typeof RTCPeerConnection !== "function") throw Error("This browser has no WebRTC support.");
    this.host = host;
    this.id = id;
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.stun ? [{ urls: STUN }] : [] });
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState))
        this._fail(this.open ? "The other driver disconnected." : NO_ROUTE);
    };
    pc.ondatachannel = e => this._bind(e.channel);
    this._deadline(15000, NO_ROUTE);
    this.onStatus?.("Finding a direct connection…");
  }

  // Gathering is non-trickle so each driver only needs to send one message.
  // A blocked STUN server need not prevent a local race.
  async _description(reply, sdp) {
    const pc = this.pc;
    if (sdp) await pc.setRemoteDescription({ type: this.host ? "answer" : "offer", sdp });
    if (this.closed || reply === null) return;
    if (this.host) this._bind(pc.createDataChannel(CHANNEL, { ordered: true }));
    const local = this.host ? await pc.createOffer() : await pc.createAnswer();
    if (this.closed) return;
    await pc.setLocalDescription(local);
    if (this.closed) return;
    if (pc.iceGatheringState !== "complete") await new Promise(resolve => {
      this.gather = resolve;
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") resolve(); };
      this.gatherTimer = setTimeout(resolve, 5500);
    });
    clearTimeout(this.gatherTimer);
    this.gather = pc.onicegatheringstatechange = null;
    if (this.closed) return;
    const description = pc.localDescription.sdp;
    checkSdp(description);
    const code = "APEX1." + reply + "." + this.id + "." + encode(description);
    if (code.length > MAX_CODE) throw Error();
    this.waiting = this.host;
    this._deadline(180000, "The invite expired. Start a new connection.");
    this.onStatus?.(this.host ? "Send your invite, then paste the reply." : "Send your reply to the host.");
    return code;
  }

  async _negotiate(kind, sdp) {
    // Closing a browser peer can leave a native negotiation promise pending.
    try {
      const result = await Promise.race([this._description(kind, sdp), this.cancelled]);
      if (!this.closed) return result;
    } catch {
      if (!this.closed) {
        const message = sdp ? "Could not connect. Exchange fresh codes and check both networks." : NO_ROUTE;
        this.close();
        throw Error(message);
      }
    }
    throw Error(this.failure || CANCELLED);
  }

  _deadline(ms, reason) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this._fail(reason), ms);
  }

  _bind(channel) {
    if (this.closed || this.channel || channel.label !== CHANNEL || !channel.ordered ||
        channel.maxRetransmits != null || channel.maxPacketLifeTime != null || channel.negotiated || channel.protocol) {
      channel.close();
      return this._fail("Unexpected race channel.");
    }
    this.channel = channel;
    channel.onopen = () => {
      if (this.closed || this.open) return;
      clearTimeout(this.timer);
      this.open = true;
      this.onStatus?.("Direct connection established.");
      this.onOpen?.();
    };
    channel.onclose = channel.onerror = () => this._fail("The race connection closed.");
    channel.onmessage = ({ data }) => this._receive(data);
    if (channel.readyState === "open") channel.onopen();
  }

  // An operator may provision a private, capped transport. Never take a URL
  // from an invite, page query or player. Authentication is the first TLS frame.
  relay(ticket) {
    if (this.pc || this.channel || this.closed) throw Error("Start a fresh connection.");
    const target = globalThis.apexRelay;
    if (!target || !/^wss:\/\/[^/?#@]+\/duel$/.test(target)) throw Error("No private relay configured.");
    if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw Error("Enter your one-use ticket.");
    const socket = this.channel = new WebSocket(target);
    this.relayed = true;
    this._deadline(180000, "The relay ticket expired.");
    this.onStatus?.("Waiting for the other driver…");
    socket.onopen = () => {
      if (!this.closed) socket.send("APEX-RELAY-1 " + ticket);
      ticket = "";
    };
    socket.onclose = socket.onerror = () => this._fail("Relay unavailable. Try a direct race.");
    socket.onmessage = ({ data }) => {
      if (this.closed) return;
      if (this.open) return this._receive(data);
      if (data !== "READY 0" && data !== "READY 1") return this._fail("Invalid relay response.");
      clearTimeout(this.timer);
      this.open = true;
      this.onOpen?.(Number(data.at(-1)));
    };
  }

  _receive(data) {
    if (this.closed) return;
    if (!this.open || !admit(this.incoming, performance.now()) || !packetSize(data))
      return this._fail("Race traffic exceeded the connection limits.");
    let packet;
    try { packet = JSON.parse(data); } catch { /* invalid packet */ }
    if (!Array.isArray(packet)) return this._fail("Invalid race message.");
    this.onMessage?.(packet);
  }

  send(packet) {
    if (!this.open || this.closed) return false;
    const ch = this.channel;
    try {
      const data = Array.isArray(packet) ? JSON.stringify(packet) : "";
      const size = packetSize(data);
      if (!size || !admit(this.outgoing, performance.now()) || ch.bufferedAmount + size > MAX_QUEUE)
        return this._fail("Race traffic exceeded the connection limits.");
      if (ch.readyState !== (this.relayed ? WebSocket.OPEN : "open")) return this._fail("The race connection closed.");
      ch.send(data);
      return true;
    } catch { return this._fail("Could not send a race message."); }
  }

  _fail(reason) {
    if (!this.closed) {
      this.failure = reason;
      this.close();
      this.onClose?.(reason);
    }
    return false;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    clearTimeout(this.timer);
    clearTimeout(this.gatherTimer);
    this.cancel();
    this.gather?.();
    this.channel?.close();
    this.pc?.close();
  }
}
