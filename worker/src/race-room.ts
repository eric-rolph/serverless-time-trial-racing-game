// Cloudflare SQLite Durable Object hosting a single 2–8 driver multiplayer room.
// Uses WebSocket Hibernation API so idle/lobby rooms consume zero CPU/duration.
// Wraps the shared pure-JS core in worker/public/js/online-room-protocol.js with
// per-socket token-bucket rate limiting and automatic 15-minute expiry.

// @ts-expect-error -- shared JS room core
import { CLIENT_INPUT_BYTES, ROOM_MAX_TEXT_BYTES, ROOM_MAX_LIFETIME_MS, createRoomCore } from "../public/js/online-room-protocol.js";
import { DuelChannel } from "./duel-channel";

const ROOM_STORAGE_KEY = "room";
const SOCKET_RATE_PER_SEC = 120;
const SOCKET_BURST = 64;

interface SocketAttachment {
  peerId: string;
  code?: string;
  acceptedAt?: number;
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
  private duel?: DuelChannel;
  private core: ReturnType<typeof createRoomCore> | null = null;
  private sockets = new Map<string, WebSocket>();
  private buckets = new Map<string, Bucket>();
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly state: DurableObjectState) {}

  private restoring: Promise<void> | null = null;
  private admissions = new Map<string, ReturnType<typeof setTimeout>>();

  private forget(peerId: string) {
    this.sockets.delete(peerId);
    this.buckets.delete(peerId);
    this.clearAdmission(peerId);
  }

  private clearAdmission(id: string) {
    const timer = this.admissions.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.admissions.delete(id);
  }

  // Make unclaimed sockets short lived. Their timer is gone as soon as
  // they authenticate, so a quiet lobby can still hibernate.
  private admitUntil(id: string, deadline: number) {
    const timer = setTimeout(() => {
      const ws = this.sockets.get(id);
      if (ws && !this.core?.hasPeer(id)) {
        this.forget(id);
        try { ws.close(4008, "join_timeout"); } catch { /* already closed */ }
      }
    }, Math.max(1, deadline - Date.now()));
    this.admissions.set(id, timer);
  }

  private prune(): boolean {
    let changed = false;
    for (const [peerId, ws] of this.sockets) {
      // CLOSING is still included in getWebSockets(). Do not just delete
      // the transport and leave the core holding a connected seat forever.
      if (ws.readyState >= WebSocket.CLOSING) {
        this.forget(peerId);
        this.core?.handleLeave(peerId, false);
        changed = true;
      }
    }
    return changed;
  }

  private async persistRoom(): Promise<void> {
    if (!this.core) return;
    if (this.core.count === 0 && this.core.phase === "lobby") {
      await this.state.storage.delete(ROOM_STORAGE_KEY);
      return;
    }
    await this.state.storage.put(ROOM_STORAGE_KEY, this.core.exportSnapshot());
  }

  private async restoreIfNeeded(code: string, closing?: string): Promise<void> {
    if (this.restoring) return this.restoring;
    if (this.core) return;
    this.restoring = this.restore(code, closing);
    try { await this.restoring; } finally { this.restoring = null; }
  }

  private async restore(code: string, closing?: string): Promise<void> {
    const snap = await this.state.storage.get<{ code: string }>(ROOM_STORAGE_KEY);
    const live = new Set<string>();
    const attachments = new Map<string, SocketAttachment>();
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att?.peerId || ws.readyState >= WebSocket.CLOSING) continue;
      this.sockets.set(att.peerId, ws);
      live.add(att.peerId);
      attachments.set(att.peerId, att);
      code ||= att.code ?? "";
    }
    // Let the close handler apply its actual close code to this one seat.
    if (closing) live.add(closing);
    code ||= snap?.code ?? "";
    if (!code) return;
    const core = this.ensureCore(code);
    if (snap) {
      if (!core.restoreSnapshot(snap, live)) throw new Error("Invalid room checkpoint");
      await this.persistRoom();
    }
    for (const [peerId, att] of attachments) {
      if (!core.hasPeer(peerId) && !core.hasRequest(peerId)) this.admitUntil(peerId, (att.acceptedAt ?? Date.now()) + 5000);
    }
  }

  private ensureCore(code: string) {
    if (this.core) return this.core;
    this.core = createRoomCore({
      code,
      sendText: (peerId: string, obj: unknown) => {
        const ws = this.sockets.get(peerId);
        if (!ws) return;
        try { ws.send(JSON.stringify(obj)); } catch { this.failedSend(peerId); }
      },
      sendBinary: (peerId: string, bytes: Uint8Array) => {
        const ws = this.sockets.get(peerId);
        if (!ws) return;
        try { ws.send(bytes); } catch { this.failedSend(peerId); }
      },
      closePeer: (peerId: string, closeCode: number, reason: string) => {
        const ws = this.sockets.get(peerId);
        this.forget(peerId);
        if (ws) {
          try { ws.close(closeCode, reason); } catch { /* ignore */ }
        }
      },
      now: () => Date.now(),
      schedule: (ms: number, fn: () => void) => {
        const id = setTimeout(() => {
          this.timers.delete(id);
          const previous = this.core?.phase, active = this.core?.activeMask;
          fn();
          if (previous !== this.core?.phase || active !== this.core?.activeMask) this.state.waitUntil(this.persistRoom());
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

  private failedSend(peerId: string) {
    // Avoid re-entering sealNextGroup() during its broadcast.
    const ws = this.sockets.get(peerId);
    if (!ws) return;
    this.forget(peerId);
    try { ws.close(1011, "closed"); } catch { /* already closed */ }
    this.state.waitUntil(Promise.resolve().then(async () => {
      this.core?.handleLeave(peerId, false);
      await this.persistRoom();
    }));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith("/_duel/")) return (this.duel ??= new DuelChannel()).connect(url.pathname);
    const code = url.pathname.split("/").pop()?.toUpperCase() ?? "";
    if (!/^[2-9A-HJ-NP-Z]{6}$/.test(code)) return new Response("invalid room code", { status: 400 });
    await this.restoreIfNeeded(code);
    if (this.prune()) await this.persistRoom();
    const core = this.ensureCore(code);
    const isRejoin = url.searchParams.get("rejoin") === "1";
    if (this.sockets.size >= 8 ||
        (isRejoin ? core.rejoinSlots <= this.admissions.size : core.phase !== "lobby")) {
      return new Response("room unavailable", { status: 409 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    const peerId = crypto.randomUUID();
    const acceptedAt = Date.now();
    this.state.acceptWebSocket(server, [peerId]);
    server.serializeAttachment({ peerId, code, acceptedAt } satisfies SocketAttachment);
    this.sockets.set(peerId, server);
    this.buckets.set(peerId, { tokens: SOCKET_BURST, at: acceptedAt });
    this.admitUntil(peerId, acceptedAt + 5000);
    if (this.sockets.size === 1 && core.phase === "lobby") {
      await this.state.storage.setAlarm(acceptedAt + ROOM_MAX_LIFETIME_MS);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.peerId || ws.readyState >= WebSocket.CLOSING) return;
    await this.restoreIfNeeded(att.code ?? "");
    const core = this.core;
    if (!core || this.sockets.get(att.peerId) !== ws) return;
    let bucket = this.buckets.get(att.peerId);
    if (!bucket) {
      bucket = { tokens: SOCKET_BURST, at: Date.now() };
      this.buckets.set(att.peerId, bucket);
    }
    if (!admit(bucket, Date.now())) {
      this.failedSend(att.peerId);
      return;
    }
    const before = core.phase;
    if (typeof message === "string") {
      if (message.length > ROOM_MAX_TEXT_BYTES || new TextEncoder().encode(message).length > ROOM_MAX_TEXT_BYTES) return;
      if (core.handleText(att.peerId, message)) {
        if (core.hasPeer(att.peerId) || core.hasRequest(att.peerId)) this.clearAdmission(att.peerId);
        await this.persistRoom();
        if (before === "lobby" && core.phase === "lights") {
          await this.state.storage.setAlarm(Date.now() + ROOM_MAX_LIFETIME_MS);
        }
      }
    } else if (message.byteLength === CLIENT_INPUT_BYTES) {
      const active = core.activeMask;
      core.handleBinary(att.peerId, new Uint8Array(message));
      if (before !== core.phase || active !== core.activeMask) await this.persistRoom();
    }
  }

  async webSocketClose(ws: WebSocket, closeCode?: number): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    const id = att?.peerId ?? this.state.getTags(ws)[0];
    if (!id) return;
    await this.restoreIfNeeded(att?.code ?? "", id);
    this.forget(id);
    if (!this.core || !(this.core.hasPeer(id) || this.core.hasRequest(id))) return;
    this.core.handleLeave(id, closeCode === 1000);
    await this.persistRoom();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1006);
    try { ws.close(1011, "closed"); } catch { /* already closed */ }
  }

  async alarm(): Promise<void> {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    for (const id of this.admissions.values()) clearTimeout(id);
    this.admissions.clear();
    // An alarm can be the first event after eviction.
    for (const ws of this.state.getWebSockets()) {
      try { ws.close(4000, "expired"); } catch { /* already closed */ }
    }
    this.sockets.clear();
    this.buckets.clear();
    this.core?.close();
    this.core = null;
    await this.state.storage.delete(ROOM_STORAGE_KEY);
  }
}
