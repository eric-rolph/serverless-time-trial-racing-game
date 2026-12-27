// Cloudflare SQLite Durable Object hosting a single 2–8 driver multiplayer room.
// Uses WebSocket Hibernation API so idle/lobby rooms consume zero CPU/duration.
// Wraps the shared pure-JS core in worker/public/js/online-room-protocol.js with
// per-socket token-bucket rate limiting and automatic 15-minute expiry.

// @ts-expect-error -- shared JS room core
import { CLIENT_INPUT_BYTES, ROOM_MAX_TEXT_BYTES, createRoomCore } from "../public/js/online-room-protocol.js";

const ROOM_MAX_LIFETIME_MS = 15 * 60_000;
const SOCKET_RATE_PER_SEC = 120;
const SOCKET_BURST = 64;

interface SocketAttachment {
  peerId: string;
}

interface Bucket {
  tokens: number;
  at: number;
}

function admit(bucket: Bucket, now: number): boolean {
  bucket.tokens = Math.min(SOCKET_BURST, bucket.tokens + SOCKET_RATE_PER_SEC * (now - bucket.at) / 1000);
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

export class RaceRoom {
  private core: ReturnType<typeof createRoomCore> | null = null;
  private sockets = new Map<string, WebSocket>();
  private buckets = new Map<string, Bucket>();
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly state: DurableObjectState) {}

  private ensureCore(code: string) {
    if (this.core) return this.core;
    this.core = createRoomCore({
      code,
      sendText: (peerId: string, obj: unknown) => {
        const ws = this.sockets.get(peerId);
        if (!ws) return;
        try { ws.send(JSON.stringify(obj)); } catch { this.dropPeer(peerId); }
      },
      sendBinary: (peerId: string, bytes: Uint8Array) => {
        const ws = this.sockets.get(peerId);
        if (!ws) return;
        try { ws.send(bytes); } catch { this.dropPeer(peerId); }
      },
      closePeer: (peerId: string, closeCode: number, reason: string) => {
        const ws = this.sockets.get(peerId);
        this.sockets.delete(peerId);
        this.buckets.delete(peerId);
        if (ws) {
          try { ws.close(closeCode, reason); } catch { /* ignore */ }
        }
      },
      now: () => Date.now(),
      schedule: (ms: number, fn: () => void) => {
        const id = setTimeout(() => {
          this.timers.delete(id);
          fn();
        }, ms);
        this.timers.add(id);
        return () => {
          clearTimeout(id);
          this.timers.delete(id);
        };
      },
    });
    return this.core;
  }

  private dropPeer(peerId: string) {
    const ws = this.sockets.get(peerId);
    this.sockets.delete(peerId);
    this.buckets.delete(peerId);
    if (ws) {
      try { ws.close(1011, "closed"); } catch { /* ignore */ }
    }
    this.core?.handleLeave(peerId, false);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const url = new URL(request.url);
    const code = url.pathname.split("/").pop()?.toUpperCase() ?? "";
    if (!/^[2-9A-HJ-NP-Z]{6}$/.test(code)) {
      return new Response("invalid room code", { status: 400 });
    }
    if (this.sockets.size >= 8) {
      return new Response("room full", { status: 409 });
    }
    this.ensureCore(code);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const peerId = crypto.randomUUID();
    server.serializeAttachment({ peerId } satisfies SocketAttachment);
    this.state.acceptWebSocket(server);
    this.sockets.set(peerId, server);
    this.buckets.set(peerId, { tokens: SOCKET_BURST, at: Date.now() });
    await this.state.storage.setAlarm(Date.now() + ROOM_MAX_LIFETIME_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.peerId || !this.core) return;
    let bucket = this.buckets.get(att.peerId);
    if (!bucket) {
      bucket = { tokens: SOCKET_BURST, at: Date.now() };
      this.buckets.set(att.peerId, bucket);
    }
    if (!admit(bucket, Date.now())) {
      this.dropPeer(att.peerId);
      return;
    }
    if (typeof message === "string") {
      if (message.length > ROOM_MAX_TEXT_BYTES) return;
      this.core.handleText(att.peerId, message);
      return;
    }
    if (message.byteLength === CLIENT_INPUT_BYTES) {
      this.core.handleBinary(att.peerId, new Uint8Array(message));
    }
  }

  async webSocketClose(ws: WebSocket, closeCode?: number): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.peerId) return;
    this.sockets.delete(att.peerId);
    this.buckets.delete(att.peerId);
    // Clean voluntary close (1000) retires immediately; unexpected drop (1006/etc.) triggers 15 s reconnect grace.
    this.core?.handleLeave(att.peerId, closeCode === 1000);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.peerId) return;
    this.dropPeer(att.peerId);
  }

  async alarm(): Promise<void> {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    for (const ws of this.sockets.values()) {
      try { ws.close(4000, "expired"); } catch { /* ignore */ }
    }
    this.sockets.clear();
    this.buckets.clear();
    this.core?.close();
    this.core = null;
  }
}
