// node --test tools/duel/test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Duel } from "./race.mjs";
import { club, privateAddress, serve } from "../duel.mjs";
import { STATUS } from "../../worker/public/js/sim.js";
import { steeringAt } from "../../worker/public/js/car-data.js";

class Stub {
  constructor(finishAt = Infinity) { this.finishAt = finishAt; }
  reset() { this.ticks = 0; this.bits = 0; }
  state() { return { speed: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1], wheels: Array(4).fill({ slipRatio: 0 }) }; }
  step(steer, gas, brake) {
    this.last = { steer, gas, brake };
    return ++this.ticks === this.finishAt ? STATUS.LAP_COMPLETE : this.bits;
  }
  lapTimeTicks() { return this.ticks; }
  rpm() { return 0; }
  gear() { return 1; }
  energy() { return 1; }
}
function send(d, i, ms, action = 0, steer = 0, gas = 1, brake = 0) {
  assert.equal(d.input(i, [d.round, d.cars[i].seq + 1, action, steer, gas, brake, 0], ms), 200);
}
function launch(d) {
  for (const i of [0, 1]) send(d, i, 0, 1);
  for (const ms of [1000, 2000, 2999]) for (const i of [0, 1]) send(d, i, ms);
  assert.equal(d.tick, 0);
  assert.equal(d.phase, "lights");
  d.advance(3000);
  assert.equal(d.phase, "live");
}

test("host ticks only, rejects extra fields, spoofed state, stale rounds and reordered frames", () => {
  const d = new Duel([new Stub(401), new Stub(401)]);
  launch(d);
  const valid = [d.round, d.cars[0].seq + 1, 0, 0, 1, 0, 0];
  for (const payload of [null, {}, { time: 0, lap: 1 }, [...valid, 3], valid.with(3, 1.1),
    valid.with(4, -1), valid.with(2, "ready"), valid.with(3, null), valid.with(3, .1), valid.with(6, 2)]) {
    assert.equal(d.input(0, payload, 3000), 400);
  }
  for (const payload of [valid.with(0, 1), valid.with(1, 900)]) assert.equal(d.input(0, payload, 3000), 409);
  assert.equal(d.input(0, valid, 3000), 200);
  assert.equal(d.input(0, valid, 3000), 409);
  for (let n = 0; n < 100; n++) send(d, 0, 3000);
  assert.equal(d.tick, 0);
  d.advance(4000);
  assert.equal(d.tick, 400);
  assert.ok(d.cars[1].sim.last.brake > 0);
  d.advance(4003);
  assert.deepEqual(d.winners, [0, 1]);
  assert.equal(d.phase, "done");
  send(d, 0, 4100, 1);
  assert.equal(d.phase, "done");
  send(d, 1, 4200, 1);
  assert.equal(d.phase, "lights");
  assert.equal(d.tick, 0);
  assert.equal(d.cars[0].sim.ticks, 0);
});

test("invalid laps, disconnects, host sleep and retirements cannot win", () => {
  const d = new Duel([new Stub(), new Stub(2)]);
  launch(d);
  d.cars[0].sim.bits = STATUS.LIMITS | STATUS.LAP_COMPLETE;
  d.advance(3020);
  assert.equal(d.cars[0].reason, "Track limits");
  assert.deepEqual(d.winners, [1]);
  const e = new Duel([new Stub(), new Stub()]);
  launch(e);
  for (let ms = 4000; ms <= 9000; ms += 1000) send(e, 0, ms);
  assert.equal(e.cars[1].reason, "Disconnected");
  send(e, 0, 9100, 2);
  assert.equal(e.phase, "done");
  assert.deepEqual(e.winners, []);
  const f = new Duel([new Stub(), new Stub()]);
  launch(f);
  f.advance(4050);
  assert.equal(f.phase, "done");
  assert.deepEqual(f.winners, []);
});

test("private interface, same-origin tickets, bounded payloads and per-seat rate", async t => {
  for (const ip of ["0.0.0.0", "::", "127.0.0.1:80", "172.32.0.1", "1.2.3.4"]) assert.ok(!privateAddress(ip));
  for (const ip of ["10.0.0.1", "127.0.0.1", "172.31.1.1", "192.168.1.7"]) assert.ok(privateAddress(ip));
  const { server, urls } = await serve({ duel: new Duel([new Stub(), new Stub()]), route: [] }, "127.0.0.1", 0);
  t.after(() => server.close());
  const [a, b] = urls.map(url => new URL(url));
  assert.notEqual(a.hash, b.hash);
  const post = (seat, body, origin = a.origin) => fetch(a.origin + "/drive", {
    method: "POST", headers: { origin, authorization: "Bearer " + seat.hash.slice(1), "content-type": "application/json" },
    body,
  });
  assert.equal((await fetch(a.origin + "/duel.mjs")).status, 404);
  assert.equal((await post({ hash: "" }, "null")).status, 401);
  assert.equal((await post(a, "null", "http://example.invalid")).status, 403);
  assert.equal((await post(a, "a".repeat(129))).status, 413);
  assert.equal((await post(a, "{")).status, 400);
  assert.equal((await post(a, "{}")).status, 400);
  const joined = await (await post(a, "null")).json();
  assert.equal(joined.seat, 0);
  const body = JSON.stringify([1, 1, 1, 0, 0, 0, 0]);
  assert.equal((await post(a, body)).status, 200);
  assert.equal((await post(a, body)).status, 409);
  let limited = false;
  for (let i = 0; i < 32 && !limited; i++) limited = (await post(a, "null")).status === 429;
  assert.ok(limited, "burst must be rejected on seat 1");
  assert.equal((await post(b, body)).status, 200);
  assert.equal((await (await post(b, "null")).json()).phase, "lights");
});

test("Club completes on the pinned WASM from legal input packets alone", async () => {
  const { duel: d, route } = await club();
  launch(d);
  for (let ms = 3000; ms <= 183000 && d.phase === "live"; ms += 25) {
    d.advance(ms);
    if (d.phase !== "live") break;
    const car = d.frame(0, ms).cars[0];
    const speed = car.kmh / 3.6;
    const at = Math.round(car.progress * route.length);
    const [x, z] = route[(at + Math.max(4, Math.round((5 + .45 * speed) / 2.5))) % route.length];
    const angle = Math.atan2(x - car.x, z - car.z) - car.yaw;
    const steer = Math.atan2(Math.sin(angle), Math.cos(angle)) / (.5236 * steeringAt(speed));
    const target = Math.min(85, route[(at + 4) % route.length][3] * .83);
    // Keyboard-style inputs only, from the same observations a browser gets.
    const direction = Math.abs(steer) > .09 ? Math.sign(steer) : 0;
    send(d, 0, ms, 0, direction, Number(car.kmh < target), Number(car.kmh > target + 3));
    send(d, 1, ms, 0, 0, 0);
    assert.equal(d.cars[0].reason, "", "at " + car.progress);
  }
  assert.deepEqual(d.winners, [0]);
  assert.equal(d.cars[0].sim.lapTimeTicks(), d.tick);
  assert.equal(d.cars[0].sim.state().tick, d.cars[1].sim.state().tick);
});
