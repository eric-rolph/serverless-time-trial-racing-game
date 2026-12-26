import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { OnlineLink } from "../worker/public/js/online-link.js";
import { initialize, status, tickets, serve, ROOM_BYTES, debit } from "./duel-relay.mjs";

const origin = "https://game.example";
const hello = token => "APEX-RELAY-1 " + token;
function setup(t, capacity = 1) {
  const temp = mkdtempSync(join(tmpdir(), "apex-duel-")), dir = join(temp, "private");
  t.after(() => { if (dirname(temp) === tmpdir()) rmSync(temp, { recursive: true, force: true }); });
  initialize(dir, origin, capacity);
  return dir;
}
const connect = (relay, path = "/duel", from = origin) =>
  new WebSocket("ws://127.0.0.1:" + relay.port + path, { origin: from, handshakeTimeout: 1500 });
const wait = (ws, event) => once(ws, event, { signal: AbortSignal.timeout(2500) });
async function client(t, relay) {
  const ws = connect(relay);
  t.after(() => ws.terminate());
  await wait(ws, "open");
  return ws;
}
async function pair(t, relay, credentials) {
  const a = await client(t, relay), b = await client(t, relay);
  const ready = Promise.all([wait(a, "message"), wait(b, "message")]);
  b.send(hello(credentials.guest));
  a.send(hello(credentials.host));
  assert.deepEqual((await ready).map(([data]) => data.toString()), ["READY 0", "READY 1"]);
  return [a, b];
}

test("private state is explicit, bounded, persistent, and fails closed on damage", async t => {
  const dir = setup(t, 16);
  assert.throws(() => initialize(dir, origin, 16));
  assert.throws(() => initialize(dir + "-bad", origin, 17));
  assert.throws(() => initialize(dir + "-bad", "http://game.example", 1));
  assert.throws(() => initialize(dir + "-bad", origin + "/", 1));
  await assert.rejects(serve(dir + "-missing", 0), /Missing/);
  const first = tickets(dir);
  assert.notEqual(first.host, first.guest);
  for (const ticket of [first.host, first.guest]) {
    assert.match(ticket, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(readFileSync(join(dir, "relay.sqlite")).includes(ticket), false);
  }
  for (let i = 1; i < 16; i++) tickets(dir);
  assert.throws(() => tickets(dir), /exhausted/);
  assert.equal(status(dir).reservedBytes, 128 * 1024 * 1024);
  const db = new DatabaseSync(join(dir, "relay.sqlite"));
  db.exec("DELETE FROM rooms WHERE id=1");
  db.close();
  assert.throws(() => tickets(dir), /Invalid/);
  await assert.rejects(serve(dir, 0), /Invalid/);
  writeFileSync(join(dir, "relay.sqlite"), "corrupt");
  assert.throws(() => tickets(dir));
  await assert.rejects(serve(dir, 0));
});

test("paired sockets forward exactly one text array at a time, and a ticket never survives reuse or restart", async t => {
  const dir = setup(t), credentials = tickets(dir);
  const relay = await serve(dir, 0);
  t.after(() => relay.close());
  const [a, b] = await pair(t, relay, credentials);
  const duplicate = await client(t, relay);
  duplicate.send(hello(credentials.host));
  await wait(duplicate, "close");
  for (const [from, to] of [[a, b], [b, a]]) {
    const frame = '[1, "hello", [42], "é"]';
    const sent = wait(to, "message");
    from.send(frame);
    const [data, binary] = await sent;
    assert.equal(binary, false);
    assert.equal(data.toString(), frame);
  }
  const pong = wait(a, "pong");
  a.ping("live");
  assert.equal((await pong)[0].toString(), "live");
  const lost = wait(b, "close");
  a.close();
  await lost;
  const restarted = await serve(dir, 0);
  t.after(() => restarted.close());
  const reused = await client(t, restarted);
  reused.send(hello(credentials.guest));
  await wait(reused, "close");
  assert.throws(() => tickets(dir), /exhausted/);
});

test("the game client pairs both seats and sends packets through the real loopback server", { timeout: 4000 }, async t => {
  const dir = setup(t), relay = await serve(dir, 0);
  const { host, guest } = tickets(dir);
  const original = globalThis.WebSocket;
  globalThis.apexRelay = "wss://relay.example/duel";
  // The game uses its configured URL. Only the test substitutes the local TLS terminator.
  globalThis.WebSocket = class extends WebSocket {
    constructor(url) {
      assert.equal(url, "wss://relay.example/duel");
      super("ws://127.0.0.1:" + relay.port + "/duel", { origin });
    }
  };
  const a = new OnlineLink(), b = new OnlineLink();
  t.after(async () => {
    a.close(); b.close();
    globalThis.WebSocket = original;
    delete globalThis.apexRelay;
    await relay.close();
  });
  const open = link => new Promise((resolve, reject) => { link.onOpen = resolve; link.onClose = reject; });
  const both = Promise.all([open(a), open(b)]);
  a.relay(host); b.relay(guest);
  assert.deepEqual(await both, [0, 1]);
  const received = new Promise(resolve => { b.onMessage = resolve; });
  assert.equal(a.send(["race", 17]), true);
  assert.deepEqual(await received, ["race", 17]);
});

test("different invitations stay separate even when their seats arrive interleaved", async t => {
  const dir = setup(t, 2), relay = await serve(dir, 0);
  t.after(() => relay.close());
  const one = tickets(dir), two = tickets(dir);
  const [host1, host2, guest1, guest2] = await Promise.all(Array.from({ length: 4 }, () => client(t, relay)));
  const ready = Promise.all([host1, host2, guest1, guest2].map(ws => wait(ws, "message")));
  host1.send(hello(one.host)); guest2.send(hello(two.guest));
  host2.send(hello(two.host)); guest1.send(hello(one.guest));
  await ready;
  const messages = Promise.all([wait(guest1, "message"), wait(guest2, "message")]);
  host1.send("[1]"); host2.send("[2]");
  assert.deepEqual((await messages).map(([value]) => value.toString()), ["[1]", "[2]"]);
});

test("rejects wrong origin, query credentials, incorrect or expired first messages", async t => {
  const dir = setup(t, 2);
  const expired = tickets(dir, Date.now() - 181_000);
  const relay = await serve(dir, 0);
  t.after(() => relay.close());
  for (const [path, from] of [["/duel?ticket=no", origin], ["/duel", "https://other.example"], ["/", origin]]) {
    const ws = connect(relay, path, from);
    await assert.rejects(wait(ws, "open"));
  }
  for (const frame of ["[]", "APEX-RELAY-1 invalid", hello(expired.guest), hello("a".repeat(43))]) {
    const ws = await client(t, relay);
    ws.send(frame);
    await wait(ws, "close");
  }
  const waiting = await client(t, relay);
  waiting.send(hello(tickets(dir).host));
  waiting.send("[1]");
  await wait(waiting, "close");
});

test("binary, non-array, oversized, and excessive messages close both seats", async t => {
  const dir = setup(t, 4), relay = await serve(dir, 0);
  t.after(() => relay.close());
  for (const send of [
    ws => ws.send(Buffer.from("[]")), ws => ws.send("{}"), ws => ws.send(JSON.stringify(["é".repeat(511)])),
    ws => { for (let i = 0; i < 300; ++i) ws.send("[0]"); },
  ]) {
    const [a, b] = await pair(t, relay, tickets(dir));
    const closed = Promise.all([wait(a, "close"), wait(b, "close")]);
    send(a);
    await closed;
  }
});

test("both directions debit the same non-refundable allowance including framing", () => {
  const room = { left: ROOM_BYTES };
  assert.equal(debit(room, 1024, 64 * 1024), false);
  assert.equal(debit(room, 1025, 0), false);
  assert.equal(room.left, ROOM_BYTES);
  assert.equal(debit(room, 7, 0), true);
  assert.equal(debit(room, 7, 0), true);
  assert.equal(room.left, ROOM_BYTES - 18);
  const frames = Math.floor(room.left / 1028);
  for (let i = 0; i < frames; i++) assert.equal(debit(room, 1024, 0), true);
  const left = ROOM_BYTES - 18 - frames * 1028;
  assert.equal(debit(room, 1024, 0), false);
  assert.equal(room.left, left);
});
