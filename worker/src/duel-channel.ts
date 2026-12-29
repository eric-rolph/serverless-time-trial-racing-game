// @ts-expect-error -- also used directly by local two-client checks
import { DuelSignal, newDuelId } from "./duel-signal.js";

export async function routeDuel(request: Request, url: URL, rooms: DurableObjectNamespace | undefined,
  checkLimit: () => Promise<Response | null>): Promise<Response> {
  const match = /^\/api\/duel(?:\/([A-Za-z0-9_-]{16}))?$/.exec(url.pathname);
  if (!match) return new Response(null, { status: 404 });
  if (request.method !== "GET") return new Response(null, { status: 405 });
  if (url.protocol !== "https:" || request.headers.get("Origin") !== url.origin) return new Response(null, { status: 403 });
  if (url.href !== url.origin + url.pathname || request.headers.has("Sec-WebSocket-Protocol") ||
      request.headers.has("Authorization")) return new Response(null, { status: 400 });
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
  if (!rooms) return new Response(null, { status: 503 });
  const blocked = await checkLimit();
  if (blocked) return blocked;

  // A host cannot choose its own ID. Neither client can supply an internal
  // role, nor do we forward the browser's headers, cookies or referrer.
  const id: string = match[1] ?? newDuelId();
  const name = "duel:" + url.origin + ":" + id;
  const actor = rooms.get(rooms.idFromName(name));
  const role = match[1] ? "guest" : "host";
  return actor.fetch(new Request(url.origin + "/_duel/" + role + "/" + id, { headers: { Upgrade: "websocket" } }));
}

// Use ordinary WebSockets for this bounded exchange. If the actor disappears,
// its sockets and authorization disappear together. No room restore or writes.
export class DuelChannel {
  private readonly signal = new DuelSignal();

  connect(path: string): Response {
    const route = /^\/_duel\/(host|guest)\/([A-Za-z0-9_-]{16})$/.exec(path);
    if (!route) return new Response(null, { status: 404 });
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.addEventListener("message", event => this.signal.message(server, event.data));
    server.addEventListener("close", () => this.signal.leave(server));
    server.addEventListener("error", () => this.signal.leave(server));
    this.signal.open(server, route[2], route[1] === "host");
    return new Response(null, { status: 101, webSocket: client });
  }
}
