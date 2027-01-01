// Run with node tools/pit-traffic.mjs [--all | --prior-grid] [--preview-left] [--wet] [--json]. --self-test loads
// only the geometry checks. No browser, recording, account or network.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { periodOf } from "./archive_circuit.mjs";

const args = process.argv.slice(2), json = args.includes("--json");
const priorGrid = args.includes("--prior-grid");
const previewLeft = args.includes("--preview-left");
const wet = args.includes("--wet");
if (priorGrid && args.includes("--all")) throw Error("Choose the current or previous grid");
if (args.some(a => !["--all", "--prior-grid", "--preview-left", "--wet", "--json", "--self-test"].includes(a))) throw Error("Unknown pit check option");
const hz = 400, halfL = 2.20, halfW = 0.95, radius = Math.hypot(halfL, halfW);
const round = v => Math.round(v * 1000) / 1000;
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));
const apart = (a, b, range) => (a > range && b > range) || (a < -range && b < -range);

// Continuous test between samples, linear centres and shortest-angle yaw.
// On any fixed separating axis a corner can move by at most the relative
// translation plus radius times angular travel. Reject a whole interval
// only with that clearance. Treat unresolved sub-micron gaps as contact.
function swept(a, b, c, d) {
  const x = a.x - c.x, z = a.z - c.z, y = a.y - c.y;
  if (apart(x, b.x - d.x, 2 * radius) || apart(z, b.z - d.z, 2 * radius) || apart(y, b.y - d.y, 1.1)) return false;
  const dx = b.x - d.x - x, dy = b.y - d.y - y, dz = b.z - d.z - z;
  const da = angle(b.yaw - a.yaw), dc = angle(d.yaw - c.yaw);
  const travel = Math.hypot(dx, dy, dz) + radius * (Math.abs(da) + Math.abs(dc));
  function visit(t, half) {
    const first = a.yaw + t * da, second = c.yaw + t * dc;
    const ax = Math.sin(first), az = Math.cos(first), bx = Math.sin(second), bz = Math.cos(second);
    const rx = x + t * dx, rz = z + t * dz;
    const co = Math.abs(ax * bx + az * bz), si = Math.abs(ax * bz - az * bx);
    const length = halfL * (1 + co) + halfW * si, width = halfW * (1 + co) + halfL * si;
    const gap = Math.max(Math.abs(y + t * dy) - 1.1,
      Math.abs(rx * ax + rz * az) - length, Math.abs(rx * az - rz * ax) - width,
      Math.abs(rx * bx + rz * bz) - length, Math.abs(rx * bz - rz * bx) - width);
    if (gap <= 0) return true;
    if (gap > travel * half) return false;
    if (travel * half < 1e-6) return true;
    half *= 0.5;
    return visit(t - half, half) || visit(t + half, half);
  }
  return visit(0.5, 0.5);
}

function selfTest() {
  const pose = (x, z = 0, yaw = 0, y = 0) => ({ x, z, yaw, y });
  const origin = pose(0);
  assert.ok(swept(origin, origin, pose(-3), pose(13))); // endpoints and midpoint clear
  assert.ok(swept(origin, origin, pose(2.5), pose(2.5, 0, Math.PI)));
  assert.ok(!swept(origin, origin, pose(2.5, 0, Math.PI - 0.1), pose(2.5, 0, -Math.PI + 0.1)));
  assert.ok(!swept(origin, origin, pose(1.91, -6), pose(1.91, 6)));
  assert.ok(!swept(origin, origin, pose(-3, 0, 0, 1.2), pose(3, 0, 0, 1.2)));
}

// The starts that exposed lane overlaps, a missed turn-in or a merge.
// "scheduled" forces the old dry calls but keeps the current driving code.
const pinned = [
  ["club", 67, "scheduled"], ["club", 67, "auto"], ["gp", 67, "scheduled"],
  ["club", 3, "scheduled"], ["gp", 3, "scheduled"],
  ["club", 17, "scheduled"], ["club", 17, "auto"],
];
const grids = {
  67: "alvarez sato brenner lindqvist fraser moreau bellandi",
  3: "alvarez brenner lindqvist sato fraser moreau bellandi",
  17: "brenner fraser lindqvist sato bellandi alvarez moreau",
};
const phases = { track: "entering", entering: "pitting", pitting: "exiting", exiting: "track" };

function check(race, track, name, seed, policy) {
  const cars = race.cars, path = race._pitPath, lane = race.pitLane;
  const issues = [], seen = new Set();
  // Keep the dry qualifying order and seeded stop schedule for both sides.
  // Auto uses the live crossover decision, including the rush for wets.
  const rainTick = policy === "scheduled" ? 0 : Math.round(0.5 * race.refLapSec * hz);
  let weatherCalls = 0, wetStops = 0;
  let tick = 0, visits = 0, exits = 0, overlaps = 0, longest = 0, maxServiceSpeed = 0;
  function fail(reason, car, other) {
    const key = reason + "/" + car + "/" + other;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ reason, car, other, second: round(tick / hz) });
  }
  // Seed 3 is separated by a millisecond. The tie moved from Club to GP
  // with the new dry car table. All other grid checks remain identical.
  const tie = seed === 3 && name === (priorGrid ? "club" : "gp");
  const grid = tie ? "alvarez brenner sato lindqvist fraser moreau bellandi" : grids[seed];
  const order = cars.map(c => c.id).join(" ");
  if (order !== grid) fail("grid changed", order, grid);
  if (policy === "scheduled") {
    if (wet) {
      for (const c of cars) c.compound = "W";
      race.setWet(true);
    }
    const booked = new Uint8Array(11);
    race._pitReason = c => {
      if (c.damage > 0.30) return "damage";
      if (!c.plannedPitLap || c.pitStops || booked[c.lap] >= 2 || c.lap < c.plannedPitLap) return "";
      booked[c.lap]++;
      return "strategy";
    };
  }
  const state = { pos: [...track.center[0]], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
  const wear = { tireWear: () => 0.01 };
  race.goGreen();
  race._alone = true;
  race._stepMistake = () => 0;
  const visitsAt = cars.map(() => ({}));
  let previous = cars.map(() => ({})), current = cars.map(() => ({}));
  function sample(c, out) {
    out.x = c.pos[0]; out.y = c.pos[1]; out.z = c.pos[2]; out.yaw = c.yaw;
    out.phase = c.pitPhase;
    // Include the transition ticks and the track edge before and after
    // the constrained path. Both cars can be back on the road at impact.
    out.zone = c.pitPhase !== "track" || (!!c.pitComing && Math.abs(c.s - path.sIn) < 20)
      || (c.rejoin > 0 && Math.abs(c.s - path.sOut) < 25);
    out.at = c.pitAt;
    out.laps = c.lapsDone;
  }
  cars.forEach((c, i) => sample(c, previous[i]));
  const deadline = Math.ceil(20 * race.refLapSec * hz);
  for (tick = 1; tick <= deadline; tick++) {
    if (wet && tick === rainTick) race.setWet(true);
    race.stepPhysics(1 / hz, wear, state, false, 0);
    let checkPairs = false, done = true;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], old = previous[i], now = current[i], visit = visitsAt[i];
      sample(c, now);
      if (!c.finished && !c.retired) done = false;
      if (c.retired) fail("retired", i);
      if (!now.zone && !old.zone) continue;
      checkPairs = true;
      const phase = now.phase;
      if (!Number.isFinite(now.x + now.y + now.z + now.yaw + c.v + now.at) || c.v < 0) fail("invalid pose", i);
      if (now.at < old.at && old.phase !== "track") fail("reversed", i);
      if (phase !== "track" && c.pitPrevAlong >= lane.limitInAlong && c.pitPrevAlong <= lane.limitOutAlong
          && c.v > lane.speedLimitMps + 1e-4) fail("speed limit", i);
      if (phase === "pitting") {
        if (c.v || c.throttle || c.vel.some(v => v !== 0)) fail("moving during service", i);
        if (old.phase === phase && (now.x !== old.x || now.z !== old.z || now.yaw !== old.yaw))
          fail("drift in stall", i);
      }
      if (phase === old.phase) continue;
      if (phases[old.phase] !== phase) fail("bad phase", i);
      if (phase === "entering") {
        visits++;
        if (wet) {
          if (!race.wet || !c.planWet || c.plan !== c.planWet.plan) fail("missing wet approach", i);
          if (policy === "auto" && c.pitReason === "weather" && c.compound !== "W") weatherCalls++;
          if (policy === "scheduled" && c.compound !== "W") fail("wrong starting tyres", i);
        }
        visit.start = tick; visit.laps = old.laps; visit.count = c.pitStops;
      } else if (phase === "pitting") {
        visit.service = tick;
        maxServiceSpeed = Math.max(maxServiceSpeed, c.v);
        if (c.v !== 0 || c.pitTimer !== 3) fail("service start", i);
      } else if (phase === "exiting") {
        if (wet && c.compound === "W") wetStops++;
        const hold = tick - visit.service;
        if (!(hold >= 3 * hz && hold <= 11 * hz) || c.pitStops !== visit.count + 1) fail("service timing", i);
      } else if (phase === "track") {
        exits++;
        const duration = (tick - visit.start) / hz;
        longest = Math.max(longest, duration);
        if (!(duration >= 3 + path.len / 40 && duration <= 30)) fail("visit timing", i);
        if (now.laps !== visit.laps + 1 || c.pitStops !== visit.count + 1) fail("visit counts", i);
      }
    }
    if (checkPairs) for (let i = 0; i < cars.length; i++) {
      for (let j = i + 1; j < cars.length; j++) {
        if (!(previous[i].zone || current[i].zone || previous[j].zone || current[j].zone)) continue;
        if (swept(previous[i], current[i], previous[j], current[j])) {
          overlaps++;
          fail("swept contact", i, j);
        }
      }
    }
    if (done) break;
    const swap = previous; previous = current; current = swap;
  }
  if (visits < 5 || exits !== visits || cars.reduce((n, c) => n + c.pitStops, 0) !== visits) fail("incomplete visits");
  const finishers = cars.filter(c => c.finished && c.lapsDone === 10 && c.pitPhase === "track"
    && c.finishTimeMs > 0 && c.finishTimeMs <= (1000 * deadline / hz)).length;
  if (finishers !== 7 || tick > deadline) fail("finish timing");
  if (wet) {
    if (wetStops !== visits || cars.some(c => c.compound !== "W")) fail("missing wet tyres");
    if (policy === "auto" && weatherCalls !== cars.length) fail("missed weather call");
  }
  return { name, seed, policy, finishers, visits, overlaps, longestSec: round(longest), maxServiceMps: round(maxServiceSpeed),
    ...(wet ? { rainTick, weatherCalls, wetStops } : {}), issues };
}

selfTest();
if (args.includes("--self-test")) {
  console.log(json ? '{"ok":true,"geometry":5}' : "PASS  5 swept geometry checks");
} else {
  const { AIRaceManager, buildLocalFallbackGrid, CAR_HALF_L, CAR_HALF_W } = await import("../worker/public/js/ai-race.js");
  const { parseTrack } = await import("../worker/public/js/track.js");
  const { buildWorldLayout, previewPitSide } = await import("../worker/public/js/world-colliders.js");
  if (previewLeft && !json) console.log("Offline left-side design preview");
  if (wet && !json) console.log("Wet scheduled stops and dry-to-wet automatic stops");
  assert.equal(CAR_HALF_L, halfL);
  assert.equal(CAR_HALF_W, halfW);
  const routes = new Map(), results = [];
  // Keep all three original circuits and add the most recent committed
  // rotation. The same revision must test the same track on a later date.
  const circuits = ["club", "gp", "rot-916937"];
  if (args.includes("--all")) {
    // By the days a circuit was on: a guest has a higher number than every circuit after it.
    const turn = name => periodOf(Number(name.slice(4)));
    const latest = readdirSync(new URL("../assets/tracks/", import.meta.url), { withFileTypes: true })
      .filter(d => d.isDirectory() && /^rot-\d{6}$/.test(d.name))
      .map(d => d.name).sort((a, b) => turn(a) - turn(b)).at(-1);
    assert.ok(turn(latest) > turn(circuits.at(-1)), "Missing new circuit for the pit checks");
    circuits.push(latest);
  }
  const cases = priorGrid ? ["club", "gp"].flatMap(name =>
    ["scheduled", "auto"].map(policy => [name, 3, policy])) : args.includes("--all") ? [67, 3, 17].flatMap(seed => circuits.flatMap(name =>
    ["scheduled", "auto"].map(policy => [name, seed, policy]))) : pinned;
  for (const [name, seed, policy] of cases) {
    if (!routes.has(name)) {
      const bytes = readFileSync(new URL("../assets/tracks/" + name + "/track.bin", import.meta.url));
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const { pitLane } = previewLeft ? previewPitSide(bytes, 1) : buildWorldLayout(new Uint8Array(bytes));
      if (previewLeft) assert.equal(pitLane?.sideOut, 1, name + " could not fit left pits");
      routes.set(name, { track, pitLane });
    }
    const { track, pitLane } = routes.get(name);
    const race = new AIRaceManager(track, { pitLane });
    const opts = { seed, laps: 10, gridSize: 8, level: 45, skillMode: "club", placementMode: "choose",
      chosenSlot: 8, failures: false, stewards: "off" };
    if (priorGrid) {
      // Replay the two previous qualifying decisions from 909118c.
      // Preserve every race setting, car model and random draw.
      const field = race._field.bind(race);
      race._field = (...args) => {
        const rivals = field(...args);
        const times = name === "club" ? { sato: 59633, lindqvist: 59633 } : { sato: 88146, lindqvist: 88145 };
        for (const c of rivals) if (Object.hasOwn(times, c.id)) c.qualiMs = times[c.id];
        return rivals;
      };
    }
    race.setupRace(buildLocalFallbackGrid(opts), opts);
    const r = check(race, track, name, seed, policy);
    results.push(r);
    if (!json) console.log(r.issues.length ? "FAIL" : "PASS", name, seed, policy, r.finishers + "/7",
      r.visits + " stops", r.overlaps + " contact samples", r.longestSec + "s max", r.issues.length ? JSON.stringify(r.issues) : "");
  }
  const ok = results.every(r => !r.issues.length);
  if (json) console.log(JSON.stringify({ ok, hz, priorGrid, previewLeft: previewLeft || undefined, wet: wet || undefined, results }));
  if (!ok) process.exitCode = 1;
}
