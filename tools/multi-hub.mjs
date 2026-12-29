// Local Node WebSocket room hub for 2–8 human drivers.
// Uses the exact same createRoomCore state machine as Cloudflare's RaceRoom DO
// so local dev, Vitest tests, and multi-browser smoke tests exercise identical wire code.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  CLIENT_INPUT_BYTES,
  ROOM_CODE_RE,
  ROOM_MAX_TEXT_BYTES,
  createRoomCore,
} from "../worker/public/js/online-room-protocol.js";

export function startMultiHub({ port = 0, host = "127.0.0.1", sealWaitMs = 75, onDesync = null } = {}) {
  const rooms = new Map(); // code -> { core, sockets: Map<peerId, ws> }
  const server = createServer((req, res) => {
    res.writeHead(404).end("not found");
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: ROOM_MAX_TEXT_BYTES });

  function getRoom(code) {
    let room = rooms.get(code);
    if (room) return room;
    const sockets = new Map();
    const core = createRoomCore({
      code,
      sealWaitMs,
      onDesync,
      sendText(peerId, obj) {
        const ws = sockets.get(peerId);
        if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
      },
      sendBinary(peerId, bytes) {
        const ws = sockets.get(peerId);
        if (ws && ws.readyState === ws.OPEN) ws.send(bytes);
      },
      closePeer(peerId, closeCode, reason) {
        const ws = sockets.get(peerId);
        sockets.delete(peerId);
        if (ws && ws.readyState <= ws.OPEN) ws.close(closeCode, reason);
      },
      now: () => Date.now(),
      schedule(ms, fn) {
        const id = setTimeout(fn, ms);
        id.unref?.();
        return () => clearTimeout(id);
      },
    });
    room = { core, sockets };
    rooms.set(code, room);
    return room;
  }

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const match = /^\/api\/room\/([2-9A-HJ-NP-Z]{6})$/i.exec(url.pathname);
    if (!match) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    const code = match[1].toUpperCase();
    if (!ROOM_CODE_RE.test(code)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      const room = getRoom(code);
      const peerId = randomUUID();
      room.sockets.set(peerId, ws);
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.concat(data);
          if (buf.byteLength === CLIENT_INPUT_BYTES) {
            room.core.handleBinary(peerId, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
          }
        } else {
          const text = String(data);
          if (text.length <= ROOM_MAX_TEXT_BYTES) room.core.handleText(peerId, text);
        }
      });
      const cleanup = closeCode => {
        if (!room.sockets.delete(peerId)) return;
        room.core.handleLeave(peerId, closeCode === 1000);
        if (room.sockets.size === 0) {
          room.core.close();
          rooms.delete(code);
        }
      };
      ws.on("close", closeCode => cleanup(closeCode));
      ws.on("error", () => cleanup(1011));
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `ws://${host}:${addr.port}`,
        rooms,
        async close() {
          for (const room of rooms.values()) {
            room.core.close();
            for (const ws of room.sockets.values()) ws.close();
          }
          rooms.clear();
          await new Promise(r => wss.close(() => r()));
          await new Promise(r => server.close(() => r()));
        },
      });
    });
  });
}
