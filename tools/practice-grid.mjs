#!/usr/bin/env node
// Offline stock kernels, no browser, network, driver aids or lap submissions.
// Run through the shared queue. Split by circuit or distance for shorter jobs.
// node tools/practice-grid.mjs [report.json|-] [club|gp|all] [1|3|all]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { practiceDriver } from "../worker/public/js/grid-practice.js";
import { RACE_REVISION, THREE_LAP_REVISION } from "../worker/public/js/online-format.js";
import { onlineGridSlot } from "../worker/public/js/online-grid-layout.js";
import { OnlineTape, readReviewFile, replayReview } from "../worker/public/js/online-review.js";
import { OnlineWorld } from "../worker/public/js/online-world.js";
import { RaceDistance } from "../worker/public/js/race-distance.js";
import { CAR_HALF_L } from "../worker/public/js/rival-dynamics.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { buildWorldColliders, parseTrackBytes } from "../worker/public/js/world-colliders.js";
import { park, pilot } from "../worker/test/online-club.js";

const [file = "-", circuit = "all", distance = "all", ...rest] = process.argv.slice(2);
assert.ok(!rest.length && ["all", "club", "gp"].includes(circuit) && ["all", "1", "3"].includes(distance),
  "usage: node tools/practice-grid.mjs [report.json|-] [club|gp|all] [1|3|all]");
const read = p => readFileSync(new URL(p, import.meta.url));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const bytes = read("../assets/practice/ar01.wasm"), wasm = new WebAssembly.Module(bytes);
const fleet = await Promise.all(Array.from({ length: 8 }, () => Sim.instantiate(wasm)));
const group = TICK_RATE / 40, reaction = TICK_RATE / 4;
const round = n => Math.round(n * 100) / 100;
const report = {
  kernel: sha(bytes), driver: sha(read("../worker/public/js/club-driver.js")),
  practice: sha(read("../worker/public/js/grid-practice.js")), test: sha(read("./practice-grid.mjs")),
  tickRate: TICK_RATE, movingPilotDelayTicks: reaction, tracks: {}, runs: [],
};

function grid({ track, colliders }, count, revision, offset) {
  const sims = fleet.slice(offset, offset + count);
  for (const sim of sims) {
    sim.loadTrack(track.bytes, false);
    sim.registerColliders(colliders);
  }
  return new OnlineWorld(sims, track, revision);
}

// Compare position along the road across the timing line, including lapped
// cars. Centre separation is a physical distance, not bumper clearance.
function gaps(world, route, rivals) {
  const { states, out, completedLaps, tick } = world;
  if (out[1]) return;
  const me = states[1], here = route.at(me, completedLaps[1]);
  for (const r of rivals) {
    if (out[r.seat]) continue;
    const other = states[r.seat], a = me.pos, b = other.pos;
    const sep = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    if (sep < r.minCentreM) { r.minCentreM = sep; r.closestTick = tick; }
    const lead = here - route.at(other, completedLaps[r.seat]);
    if (tick === 5 * TICK_RATE) r.leadAt5sM = round(lead);
    if (world.result) r.finishLeadM = round(lead);
    if (tick < 4 * TICK_RATE || Math.min(me.speed, other.speed) < 5) continue;
    if (Math.abs(lead) <= 15) ++r.within15mTicks;
    if (Math.abs(lead) < 2 * CAR_HALF_L) ++r.overlapTicks;
  }
}

async function test(course, count, laps, moving) {
  const revision = laps === 3 ? THREE_LAP_REVISION : RACE_REVISION;
  const { track, name, route } = course;
  const world = grid(course, count, revision, 0);
  const race = { world, seat: 0, event: "practice-" + name };
  const tape = new OnlineTape(race), initial = world.stamp();
  // Seat zero is a reproducible centreline input fixture, not a recorded
  // human. It ignores opponents, unlike the traffic-aware Club drivers.
  const human = moving ? pilot(track, world.sims[0], reaction) : () => park;
  const bot = practiceDriver(track, count), gridLaneCm = bot.lane;
  assert.equal(bot.seat, 1);
  assert.equal(gridLaneCm, Math.round(100 * onlineGridSlot(track, 1, count).lat));
  const cars = world.states.map((_, seat) => ({
    seat, gasAtMs: null, rollingAtMs: null, peakKmh: 0, lapTicks: [], offTrackTicks: 0, invalidTick: null,
  }));
  const rivals = cars.filter(c => c.seat !== 1).map(({ seat }) => ({
    seat, minCentreM: Infinity, closestTick: null, within15mTicks: 0, overlapTicks: 0,
  }));
  const requests = [], last = new Uint32Array(count);
  let pair;
  while (!world.result) {
    if (world.tick % group === 0) {
      if (!world.out[1]) bot.decide(world);
      const { steer, throttle, brake, flags } = world.out[1] ? park : bot;
      const q = { steer, throttle, brake, flags };
      assert.ok(Object.values(q).every(Number.isInteger) && Math.abs(steer) <= 32767 &&
        throttle >= 0 && throttle <= 65535 && brake >= 0 && brake <= 65535 && !(flags & ~31));
      requests.push(q);
      pair = [world.out[0] ? park : human(world.states[0]), q];
      tape.record(pair);
      if (throttle && cars[1].gasAtMs === null) assert.ok(tape.mark());
    }
    world.step(pair);
    for (const c of cars) {
      const i = c.seat, state = world.states[i], status = world.status[i];
      if (state.tick !== world.tick) continue; // already eliminated
      if (world.inputs[i].throttle && c.gasAtMs === null) c.gasAtMs = (world.tick - 1) * 1000 / TICK_RATE;
      if (state.speed >= 5 && c.rollingAtMs === null) c.rollingAtMs = world.tick * 1000 / TICK_RATE;
      c.peakKmh = Math.max(c.peakKmh, state.speed * 3.6);
      if (status & STATUS.OFF_TRACK) ++c.offTrackTicks;
      if (world.out[i]) c.invalidTick = world.tick;
      if (world.lastLapTick[i] === world.tick) {
        c.lapTicks.push(world.tick - last[i]);
        last[i] = world.tick;
      }
    }
    gaps(world, route, rivals);
  }
  for (const c of cars) {
    c.peakKmh = round(c.peakKmh);
    assert.equal(c.lapTicks.length, world.completedLaps[c.seat]);
  }
  for (const r of rivals) r.minCentreM = round(r.minCentreM);

  // Exercise the actual export, import, checks at every second, incident
  // reconstruction and end stamp. Replay knows nothing about practiceDriver.
  const raw = tape.finish({ ...race, phase: "done", result: world.result });
  const log = await readReviewFile(new Blob([JSON.stringify(raw)]));
  const fresh = grid(course, count, revision, 4);
  assert.equal(fresh.stamp(), initial);
  const review = await replayReview(log, fresh);
  assert.deepEqual(fresh.incidents, world.incidents);
  assert.deepEqual(fresh.result, world.result);
  assert.deepEqual(fresh.completedLaps, world.completedLaps);
  assert.deepEqual(fresh.lastLapTick, world.lastLapTick);
  assert.equal(fresh.stamp(), world.stamp());
  for (let i = 0; i < requests.length; ++i) assert.deepEqual(review.inputsAt(i * group + 1)[1], requests[i]);
  for (const e of review.highlights) assert.ok(review.hasPoseAt(e.tick));
  return {
    name, count, laps, human: moving ? "moving" : "parked", gridLaneCm, cars, rivals,
    result: world.result, highlights: review.highlights, inputChecksum: log.checksum,
    replayChecks: log.checks.length, endStamp: log.stamp,
  };
}

for (const name of circuit === "all" ? ["club", "gp"] : [circuit]) {
  const data = read("../assets/tracks/" + name + "/track.bin"), track = parseTrackBytes(data);
  const course = { name, track, route: new RaceDistance(track), colliders: buildWorldColliders(track) };
  report.tracks[name] = { sha256: sha(data), lengthM: round(course.route.length) };
  for (const laps of distance === "all" ? [1, 3] : [Number(distance)]) {
    for (const count of [2, 4]) for (const moving of [false, true]) {
      report.runs.push(await test(course, count, laps, moving));
    }
  }
}
const json = JSON.stringify(report, null, 2) + "\n";
if (file === "-") process.stdout.write(json);
else writeFileSync(file, json, { flag: "wx" });
// Retain the incident evidence even when the scenario fails its check.
if (report.runs.some(r => r.result.reason !== "Finish" ||
    r.cars.some(c => c.invalidTick || c.offTrackTicks || (c.seat && !c.rollingAtMs)) ||
    r.highlights.some(e => e.kind === "Contact"))) process.exitCode = 1;
