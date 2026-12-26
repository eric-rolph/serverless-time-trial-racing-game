// Optional operator-run transport. Never imported by the browser or the Worker.
// Each ticket pair irrevocably reserves one allowance before either ticket leaves
// the CLI. A crash loses the unused bytes, never replenishes them.
import { randomBytes, createHash } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

export const ROOM_BYTES = 8 * 1024 * 1024;
const MAX_ROOMS = 16; // 128 MiB lifetime, both directions combined
const TICKET_LIFE = 180_000, ROOM_LIFE = 300_000, AUTH_MS = 5_000;
const MAX_FRAME = 1024, MAX_BACKLOG = 64 * 1024;
const ticketHash = text => createHash("sha256").update(text).digest("hex");
const filename = dir => join(dir, "relay.sqlite");
function check(condition, message = "Invalid relay state") {
  if (!condition) throw Error(message);
}
function validOrigin(value) {
  const url = new URL(value);
  check(url.protocol === "https:" && value === url.origin, "Specify one exact HTTPS game origin");
  return value;
}
function begin(db) {
  db.exec("PRAGMA synchronous=EXTRA; PRAGMA busy_timeout=500; BEGIN IMMEDIATE");
}

export function initialize(dir, origin, rooms) {
  validOrigin(origin);
  check(Number.isInteger(rooms) && rooms > 0 && rooms <= MAX_ROOMS, "Choose 1 to 16 rooms");
  mkdirSync(dir, { mode: 0o700 }); // Existing or missing parent directory fails closed.
  const db = new DatabaseSync(filename(dir));
  try {
    begin(db);
    db.exec("CREATE TABLE budget (" +
      "id INTEGER PRIMARY KEY CHECK(id=1), origin TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 16)," +
      "reserved INTEGER NOT NULL CHECK(reserved BETWEEN 0 AND capacity)) STRICT;" +
      "CREATE TABLE rooms (id INTEGER PRIMARY KEY, host TEXT UNIQUE NOT NULL, guest TEXT UNIQUE NOT NULL," +
      "issued INTEGER NOT NULL, used INTEGER NOT NULL CHECK(used BETWEEN 0 AND 3)) STRICT;");
    db.prepare("INSERT INTO budget VALUES(1, ?, ?, 0)").run(origin, rooms);
    db.exec("COMMIT");
  } finally { db.close(); }
}

function inspect(db) {
  const config = db.prepare("SELECT * FROM budget WHERE id=1").get();
  const rooms = db.prepare("SELECT * FROM rooms ORDER BY id").all();
  check(config && config.capacity >= 1 && config.capacity <= MAX_ROOMS && config.reserved === rooms.length
    && rooms.length <= config.capacity);
  validOrigin(config.origin);
  const keys = new Set();
  for (const [offset, room] of rooms.entries()) {
    check(room.id === offset + 1 && room.used >= 0 && room.used <= 3 && room.issued > 0);
    for (const key of [room.host, room.guest]) {
      check(/^[0-9a-f]{64}$/.test(key) && !keys.has(key));
      keys.add(key);
    }
  }
  return config;
}

function ledger(dir, work) {
  check(statSync(filename(dir), { throwIfNoEntry: false })?.isFile(), "Missing relay database");
  const db = new DatabaseSync(filename(dir));
  try {
    begin(db);
    check(db.prepare("PRAGMA quick_check(1)").get().quick_check === "ok");
    const result = work(db, inspect(db));
    db.exec("COMMIT");
    return result;
  } finally { db.close(); } // uncommitted transactions roll back
}

export function status(dir) {
  return ledger(dir, (_, { origin, capacity, reserved }) => ({
    origin, capacity, reserved, remaining: capacity - reserved, reservedBytes: reserved * ROOM_BYTES,
  }));
}

export function tickets(dir, now = Date.now()) {
  return ledger(dir, (db, { capacity, reserved }) => {
    check(reserved < capacity, "Relay budget exhausted");
    const host = randomBytes(32).toString("base64url"), guest = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO rooms VALUES(?, ?, ?, ?, 0)").run(reserved + 1, ticketHash(host), ticketHash(guest), now);
    db.exec("UPDATE budget SET reserved=reserved+1 WHERE id=1");
    return { host, guest, expiresAtMs: now + TICKET_LIFE };
  });
}

function consume(dir, origin, token, now) {
  return ledger(dir, (db, config) => {
    check(config.origin === origin);
    const digest = ticketHash(token);
    const row = db.prepare("SELECT * FROM rooms WHERE host=? OR guest=?").get(digest, digest);
    check(row && now >= row.issued && now < row.issued + TICKET_LIFE);
    const seat = row.host === digest ? 0 : 1, bit = 1 << seat;
    check(!(row.used & bit));
    db.prepare("UPDATE rooms SET used=used|? WHERE id=?").run(bit, row.id);
    return { id: row.id, seat, deadline: row.issued + TICKET_LIFE };
  });
}

// Independent token buckets for upgrades and each direction of each race.
function throttle(rate, burst) {
  let tokens = burst, last = performance.now();
  return () => {
    const now = performance.now();
    tokens = Math.min(burst, tokens + (now - last) * rate / 1000);
    last = now;
    if (tokens < 1) return false;
    tokens--;
    return true;
  };
}

// Both READY frames, all forwarded text and server WebSocket frame headers
// debit the same room. TLS, TCP and setup traffic require a separate host cap.
export function debit(room, length, backlog) {
  const bytes = length + (length < 126 ? 2 : 4);
  if (length > MAX_FRAME || backlog + bytes > MAX_BACKLOG || room.left < bytes) return false;
  room.left -= bytes;
  return true;
}

export async function serve(dir, port = 8798) {
  check(Number.isInteger(port) && port >= 0 && port <= 65535, "Invalid port");
  const { origin } = status(dir);
  const rooms = new Map(), admit = throttle(8, 16);
  const wss = new WebSocketServer({
    noServer: true, maxPayload: MAX_FRAME, maxFragments: 16, maxBufferedChunks: 64,
    perMessageDeflate: false, autoPong: false, closeTimeout: 1000,
  });
  const server = createServer({
    maxHeaderSize: 8192, headersTimeout: AUTH_MS, requestTimeout: AUTH_MS, connectionsCheckingInterval: 1000,
  }, (_, response) => response.destroy());
  server.maxConnections = 48;
  server.on("clientError", (_, socket) => socket.destroy());
  server.on("upgrade", (req, socket, head) => {
    if (req.method !== "GET" || req.url !== "/duel" || req.headers.origin !== origin ||
        req.headers["sec-websocket-protocol"] || wss.clients.size >= 40 || !admit()) return socket.destroy();
    wss.handleUpgrade(req, socket, head, connect);
  });

  function connect(ws) {
    let room, stopped = false;
    const allowed = throttle(120, 72);
    const auth = setTimeout(stop, AUTH_MS);
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(auth);
      if (!room) return ws.terminate();
      clearTimeout(room.timer);
      room.closed = true;
      rooms.delete(room.id);
      for (const peer of room.peers) peer?.terminate();
    }
    function send(peer, data) {
      check(peer.readyState === WebSocket.OPEN && debit(room, Buffer.byteLength(data), peer.bufferedAmount));
      peer.send(data, { binary: false, compress: false }, error => { if (error) stop(); });
    }
    function joinRoom(text) {
      const match = /^APEX-RELAY-1 ([A-Za-z0-9_-]{43})$/.exec(text);
      check(match);
      const { id, seat, deadline } = consume(dir, origin, match[1], Date.now());
      clearTimeout(auth);
      room = rooms.get(id);
      if (!room) {
        check(rooms.size < MAX_ROOMS);
        room = { id, peers: [null, null], left: ROOM_BYTES, timer: setTimeout(stop, Math.max(0, deadline - Date.now())) };
        rooms.set(id, room);
      }
      check(!room.peers[seat]);
      room.peers[seat] = ws;
      if (room.peers.every(Boolean)) {
        clearTimeout(room.timer);
        room.timer = setTimeout(stop, ROOM_LIFE);
        send(room.peers[0], "READY 0");
        send(room.peers[1], "READY 1");
      }
    }
    ws.on("error", stop);
    ws.on("close", stop);
    ws.on("ping", data => {
      // Browser keep-alives spend the same room budget as game traffic.
      if (!room || room.closed || !room.peers.every(Boolean) || !allowed()
          || !debit(room, data.length, ws.bufferedAmount)) return stop();
      ws.pong(data, false, error => { if (error) stop(); });
    });
    ws.on("pong", () => { if (!room || !allowed()) stop(); });
    ws.on("message", (data, binary) => {
      try {
        check(!stopped && !binary && data.length <= MAX_FRAME);
        const text = data.toString();
        if (!room) return joinRoom(text);
        check(!room.closed && allowed() && Array.isArray(JSON.parse(text)));
        const peer = room.peers[room.peers[0] === ws ? 1 : 0];
        check(peer);
        send(peer, text);
      } catch { stop(); }
    });
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    port: server.address().port,
    close: () => new Promise(resolve => {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, dir, ...args] = process.argv.slice(2);
  if (action === "init" && args.length === 2) {
    initialize(dir, args[0], Number(args[1]));
    console.log(status(dir));
  } else if (action === "tickets" && !args.length) console.log(tickets(dir));
  else if (action === "status" && !args.length) console.log(status(dir));
  else if (action === "serve" && args.length <= 1) {
    const relay = await serve(dir, args.length ? Number(args[0]) : undefined);
    console.log("Apex relay on 127.0.0.1 port", relay.port, "for", status(dir).origin);
  } else {
    throw Error("Usage: duel-relay.mjs init DIR HTTPS_ORIGIN ROOMS | tickets DIR | status DIR | serve DIR [PORT]");
  }
}
