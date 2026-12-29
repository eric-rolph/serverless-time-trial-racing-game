#!/usr/bin/env node
// A full, input-only Club race in all eight seats. Use the shared virtual
// clock so the result doesn't depend on the test machine's throughput.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { club, create, pilot } from "../worker/test/online-club.js";
import { ABS, TC } from "../worker/public/js/online-pedals.js";
import { MULTI_REVISION } from "../worker/public/js/online-format.js";
import { buildWorldLayout } from "../worker/public/js/world-colliders.js";
import { OnlineWorld } from "../worker/public/js/online-world.js";
import { OnlineStandings } from "../worker/public/js/online-field.js";
import { OnlineMultiRace, roomClassification } from "../worker/public/js/online-multi.js";
import { createRoomCore, encodeClientInput } from "../worker/public/js/online-room-protocol.js";

const pit = buildWorldLayout(club.bytes).pitLane;
const peers = [], desyncs = [];
let time = 0;
const core = createRoomCore({ code: "R44M22", now: () => time,
  sendText: (i, m) => peers[i].receiveText(m), sendBinary: (i, buf) => peers[i].receiveBinary(buf),
  onDesync: e => desyncs.push(e.tick) });
for (let i = 0; i < 8; ++i) {
  const cars = (await Promise.all(Array.from({ length: 4 }, () => create()))).flatMap(w => w.sims);
  const r = new OnlineMultiRace({ now: () => time, event: "club", name: "Racer " + i,
    sendText: m => core.handleText(i,JSON.stringify(m)), change() {} });
  r.world = new OnlineWorld(cars,club,MULTI_REVISION,pit);
  peers.push(r);
  r.open(i === 0);
  if (i) peers[0].admit(peers[0].requests[0].id, true);
}
for (const r of peers) r.ready(r.world);
const world = peers[0].world;
const drivers = world.sims.map((car, i) => pilot(club, car, i * 1050));
for (let g = 0; !world.result && g < 7200; ++g) {
  for (const [seat, drive] of drivers.entries()) {
    const cmd = { ...drive(peers[seat].world.states[seat]) };
    cmd.flags |= ABS | TC;
    core.handleBinary(seat,encodeClientInput(g,cmd));
  }
  time = core.zeroMs + g*25;
  core.tick();
  for (const r of peers) {
    if (r.phase === "lights") { r.phase = "live"; r.change(r); }
    for (let k = 0; k < 10 && r.phase === "live"; ++k) assert.ok(r.step());
    r.sealed.delete(g);
  }
  if (!(g % 600)) console.log(g,world.states.map(s => s.lapProgress.toFixed(3)),world.out);
}
const rows = roomClassification(peers[0]);
const order = rows.map(r => r.seat);
const board = new OnlineStandings(world,0,club,false,true);
const summary = { result: world.result, order, tower: board.update().map(r => r.i),
  positions: rows.map(r => r.place), progress: rows.map(r => r.progress), out: world.out,
  stamps: new Set(peers.map(r => r.world.stamp())).size, desyncs, incidents: world.incidents };
console.log(JSON.stringify(summary));
if (process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(summary,null,2));
assert.equal(core.phase,"done");
assert.equal(summary.result?.reason,"Finish");
assert.deepEqual(desyncs,[]);
assert.equal(summary.stamps,1);
assert.deepEqual(summary.tower,order);
assert.deepEqual(summary.positions,[1,2,3,4,5,6,7,8]);
assert.ok(!world.out.some(Boolean));
for (const r of peers) assert.deepEqual(roomClassification(r).map(x => x.seat),order);
console.log("PASS full race and identical classifications");
