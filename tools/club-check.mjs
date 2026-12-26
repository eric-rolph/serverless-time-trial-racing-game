#!/usr/bin/env node
// Four real WASM cars, stock setup, same controls and rules as a private race.
// Run through the shared queue. One trial for each starting pattern, each on
// four circuits. No network, renderer or wall-clock performance measurements.
// node tools/club-check.mjs report.json [--extended]
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { OnlineWorld } from "../worker/public/js/online-world.js";
import { FLAG, Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { buildWorldColliders, parseTrackBytes } from "../worker/public/js/world-colliders.js";
import { pilot, park } from "../worker/test/online-club.js";

const read = p => readFileSync(new URL(p, import.meta.url));
const id = p => createHash("sha256").update(read(p)).digest("hex");
const wasm = new WebAssembly.Module(read("../assets/practice/ar01.wasm"));
const tracks = ["club", "gp", "rot-916936", "rot-916937"];
const groups = [
  { seed: 101, name: "park", delays: [Infinity, Infinity] },
  { seed: 102, name: "host", delays: [0, 1100] },
  { seed: 103, name: "guest", delays: [1100, 0] },
];
if (process.argv.includes("--extended")) {
  groups.push({ seed: 104, name: "level", delays: [0, 0] },
    { seed: 105, name: "brake", delays: [0, 800], brake: true },
    { seed: 106, name: "slow", delays: [280, 1800] });
}
const circuits = tracks.map(name => {
  const track = parseTrackBytes(read("../assets/tracks/" + name + "/track.bin"));
  return { name, track, colliders: buildWorldColliders(track) };
});
const fleet = await Promise.all(Array.from({ length: 8 }, () => Sim.instantiate(wasm)));
function grid(circuit, start) {
  const sims = fleet.slice(start, start + 4);
  for (const sim of sims) {
    sim.loadTrack(circuit.track.bytes, false);
    sim.registerColliders(circuit.colliders);
  }
  return new OnlineWorld(sims, circuit.track);
}

function test(circuit, group) {
  const a = grid(circuit, 0), b = grid(circuit, 4);
  assert.equal(a.stamp(), b.stamp());
  assert.ok(a.stamp().length <= 200);
  const pilots = group.delays.map((wait, i) => pilot(circuit.track, a.sims[i], wait));
  const bot = [2, 3].map(() => ({
    boost: 0, wing: 0, unsafe: 0, overtake: 0, peakKmh: 0, lineSamples: 0, onLine: 0,
    passes: 0, locks: 0, spinning: 0, conflict: 0, gear: 0,
  }));
  const max = group.brake ? 12 * TICK_RATE : 180 * TICK_RATE;
  let pair;
  const seen = Array.from({ length: 4 }, () => ({ behind: false, clear: 0, passed: false }));
  while (!a.result && a.tick < max) {
    if (a.tick % 10 === 0) {
      pair = pilots.map((fn, i) => group.brake && i === 0 && a.tick >= 3 * TICK_RATE ? park : fn(a.states[i]));
    }
    a.step(pair);
    b.step(pair);
    if (a.tick % TICK_RATE === 0) assert.equal(a.stamp(), b.stamp());
    if (a.tick % 10 !== 1) continue;
    for (const i of [2, 3]) {
      if (a.out[i]) continue;
      const sim = a.sims[i], s = a.states[i], q = a.inputs[i], r = bot[i - 2];
      assert.ok(Math.abs(q.steer) <= 32767 && q.throttle >= 0 && q.throttle <= 65535 && q.brake >= 0 && q.brake <= 65535);
      assert.ok(Number.isInteger(q.flags) && !(q.flags & ~31));
      if (q.flags & (FLAG.DRS | FLAG.BOOST)) {
        if (q.brake > .02 * 65535 || q.throttle < .8 * 65535) r.unsafe++;
        if (q.flags & (FLAG.SHIFT_UP | FLAG.SHIFT_DOWN)) r.overtake++;
      }
      if (sim.boost() > .05) r.boost++;
      if (sim.drsOpen() > .5) r.wing++;
      if (s.speed > 5 && Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio) < -.98) r.locks++;
      if (s.speed > 5 && Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio) > .25) r.spinning++;
      r.peakKmh = Math.max(r.peakKmh, Math.round(s.speed * 3.6));
      r.gear = Math.max(r.gear, sim.gear());
      if (s.lapProgress > .1 && s.lapProgress < .9) {
        r.lineSamples++;
        if (Math.abs(a.bots[i - 2].lane) >= 35) r.onLine++;
      }
      // Count sustained order changes between moving cars, not grid launches.
      for (let j = 0; j < 2; ++j) {
        const o = a.states[j];
        if (a.out[j] || a.tick < 4 * TICK_RATE || o.speed < 5 || s.speed < 5) continue;
        const p = seen[2 * (i - 2) + j], gap = (s.lapProgress - o.lapProgress) * circuit.track.S;
        if (gap < -2) p.behind = true;
        if (Math.abs(gap) < 2) ++r.conflict;
        p.clear = gap > 2 ? p.clear + 1 : 0;
        if (p.behind && !p.passed && p.clear >= 20) { r.passes++; p.passed = true; }
      }
    }
  }
  assert.equal(a.stamp(), b.stamp());
  assert.deepEqual(a.incidents, b.incidents);
  assert.deepEqual(a.result, b.result);
  assert.ok(JSON.stringify([a.stamp(), a.result?.winner ?? -1, a.result?.reason ?? "Void"]).length <= 240);
  const incidents = a.incidents.filter(e => e.seats.some(i => i >= 2));
  const contacts = incidents.filter(e => e.kind === "Contact");
  return { track: circuit.name, bot, seconds: a.tick / TICK_RATE, winner: a.result?.winner ?? -1,
    reason: a.result?.reason ?? "partial", botOut: a.out.slice(2).filter(Boolean).length,
    contacts: contacts.length, withHuman: contacts.filter(e => e.seats[0] < 2).length,
    off: incidents.filter(e => e.kind !== "Contact").length, firstIncidents: incidents.slice(0, 5),
    zones: a.sims[2].drsZones().length, stamp: a.stamp() };
}

const trials = [], runs = [];
for (const group of groups) {
  const rows = circuits.map(c => test(c, group));
  runs.push({ pattern: group.name, rows });
  const all = rows.flatMap(r => r.bot);
  const sum = (rows, field) => rows.reduce((n, r) => n + r[field], 0);
  const duration = sum(rows, "seconds");
  const tasks = {
    identicalWorlds: true,
    finish: rows.every(r => group.brake ? r.reason === "partial" : r.reason === "Finish"),
    legal: rows.every(r => !r.botOut && !r.off),
    noHumanContact: rows.every(r => !r.withHuman),
    noBotContact: rows.every(r => r.contacts === r.withHuman),
    noBrakingDeploy: all.every(r => !r.unsafe),
    hybrid: all.every(r => r.boost > 0),
    moveableWing: rows.every(r => !r.zones || group.brake || r.bot.some(b => b.wing)),
    racingLine: rows.every(r => group.brake || r.bot.every(b => b.lineSamples && b.onLine / b.lineSamples >= .1)),
  };
  const metrics = { duration, contacts: sum(rows, "contacts"), human: sum(rows, "withHuman"),
    off: sum(rows, "off"), lockGroups: sum(all, "locks"), spinGroups: sum(all, "spinning"),
    boostGroups: sum(all, "boost"), wingGroups: sum(all, "wing"), passes: sum(all, "passes") };
  trials.push({ seed: group.seed, tasks, metrics, hack_flags: [] });
  console.log(group.name, JSON.stringify(metrics), Object.keys(tasks).filter(k => !tasks[k]).join(","));
}
const report = { verifier: id("./club-check.mjs"), candidate: id("../worker/public/js/club-driver.js"),
  kernel: id("../assets/practice/ar01.wasm"), k: trials.length, trials, runs };
writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
