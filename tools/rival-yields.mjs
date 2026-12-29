#!/usr/bin/env node
// 400 Hz closed races. Run in the shared queue from a checkout root.
// node tools/rival-yields.mjs <new.json> [study|hold|confirm|rear]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The script is also usable against the checkout preceding a change.
const js = name => import(pathToFileURL(resolve("worker/public/js", name + ".js")));
const { AIRaceManager, buildLocalFallbackGrid } = await js("ai-race");
const { buildWorldLayout } = await js("world-colliders");
const { parseTrack } = await js("track");
const { seeded } = await js("rival-pace");
const groups = new Map([
  ["study", [["gp", "club", "rot-916938"], 21, ["club", "pro"]]],
  ["hold", [["week-902651", "dev4", "rot-916937", "week-902636"], 141, ["rookie", "alien"]]],
  ["confirm", [["gp", "club", "rot-916938"], 361, ["pro", "club"]]],
]);
const [dest, which] = process.argv.slice(2);
assert.ok(dest && (!which || groups.has(which) || which === "rear"), "Supply a new result file and optionally a group");

function measure(name, seed, wet, level) {
  Math.random = seeded(seed * 104729 + 11);
  const bytes = readFileSync(resolve("assets/tracks", name, "track.bin"));
  const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const { pitLane, worldColliders } = buildWorldLayout(track);
  const race = new AIRaceManager(track, { pitLane });
  const settings = { gridSize: 8, laps: 2, skillMode: level, placementMode: "choose", chosenSlot: 8, seed };
  race.setWet(wet);
  race.setWorldColliders(worldColliders);
  race.setupRace(buildLocalFallbackGrid({ ...settings, wet }), settings, { wet });
  race.goGreen();
  // The seven drivers compete with one another. Keep the player off course.
  const { geom, cars } = race;
  const i = race.playerHintIdx = geom.S >> 1;
  const [x, y, z] = track.center[i];
  const away = { pos: [x + geom.sideX[i] * 300, y, z + geom.sideZ[i] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  const result = { name, seed, wet, level, hash: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
    nearTicks: 0, rapid: 0, rapidSide: 0, early: 0, swaps: 0, off: 0, brakeSwitch: 0 };
  const digest = createHash("sha256"), order = new Map();
  const samples = cars.map(() => ({ tick: -1, when: -Infinity, lastBrake: -Infinity }));
  // Sample right of way when the driver actually makes the decision,
  // before steering and acceleration change either car's overlap.
  const attack = race._attack;
  let tick = 0;
  race._attack = function (car, env, ...args) {
    const obs = this._obsScratch, data = samples[car.idx];
    data.tick = tick;
    data.near = env.cornerNear && (obs.sideBlockedL || obs.sideBlockedR || obs.hasSqueeze);
    data.ax = car.ax;
    data.brake = car.brake;
    return attack.call(this, car, env, ...args);
  };
  for (; tick < 520 * 400 && cars.some(c => !c.finished && !c.retired); tick++) {
    race.stepPhysics(1 / 400, null, away, false, 0);
    assert.ok(race._ghostPlayer);
    for (const c of cars) {
      const d = samples[c.idx];
      if (c.retired || c.finished || c.spinTimer > 0 || c.pitPhase !== "track") continue;
      if (c.offRoad) result.off++;
      if (d.tick !== tick) continue;
      if (c.brake > .22 && d.brake <= .22) {
        if (tick - d.lastBrake < 140) result.brakeSwitch++;
        d.lastBrake = tick;
      }
      if (c.v <= 10) continue;
      if (d.near) result.nearTicks++;
      const delta = c.ax - d.ax;
      if (Math.abs(delta) < 6) continue;
      if (tick - d.when < 40 && delta * d.delta < 0) {
        result.rapid++;
        if (d.near) result.rapidSide++;
        if (c.lap === 1 && c.totalDist < 700) result.early++;
      }
      d.when = tick;
      d.delta = delta;
    }
    if (tick % 20) continue;
    for (const c of cars) {
      assert.ok(Number.isFinite(c.s + c.v + c.lat + c.ay + c.energy + c.vLat));
      digest.update([c.s, c.v, c.lat, c.atkOn, c.energy].join(","));
    }
    for (let a = 0; a < cars.length; a++) for (let b = a + 1; b < cars.length; b++) {
      const left = cars[a], right = cars[b];
      if (left.finished || right.finished || left.retired || right.retired ||
          left.pitPhase !== "track" || right.pitPhase !== "track") continue;
      const gap = left.totalDist - right.totalDist;
      if (Math.abs(gap) <= 4) continue;
      const key = a * cars.length + b, sign = Math.sign(gap);
      if (order.get(key) === -sign) result.swaps++;
      order.set(key, sign);
    }
  }
  return { ...result, touch: race.rivalContacts, wall: race.rivalBarrierHits,
    passes: race.story.events.filter(e => e.type === "pass").length,
    finish: cars.filter(c => c.finished).length, ticks: tick, digest: digest.digest("hex").slice(0, 17) };
}

const rows = [];
function pair(group, name, seed, level) {
  for (const wet of [false, true]) rows.push({ group, ...measure(name, seed, wet, level) });
}
// Opt in to both rear-clearance cases without changing the original suite.
if (which === "rear") {
  pair(which, "week-902633", 1589, "pro");
  pair(which, "week-902633", 7462, "club");
}
for (const [group, [names, seed, levels]] of groups) {
  if (which && group !== which) continue;
  for (const [i, name] of names.entries()) for (const [j, level] of levels.entries()) {
    pair(group, name, seed + 10 * i + j, level);
  }
}
writeFileSync(dest, JSON.stringify(rows, null, 2) + "\n", { flag: "wx" });
const sum = key => rows.reduce((n, row) => n + row[key], 0);
console.log(rows.length, "races", sum("finish"), "finishers", sum("rapidSide"), "rapid reversals near corners",
  sum("touch"), "contacts", sum("passes"), "recorded passes", sum("swaps"), "clear swaps");
assert.equal(sum("finish"), 7 * rows.length);
assert.equal(sum("wall") + sum("off"), 0);
