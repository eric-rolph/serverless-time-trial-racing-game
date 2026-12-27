#!/usr/bin/env node
// Portable simulation checks for Node 22. No GPU, browser, remote host or live leaderboard.
// From the repository root: node tools/cpu-regression.mjs people|vehicle|grid|all
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// The existing measurement scripts are also used interactively. Inspect the
// actual outcomes here. A process that writes a failing report may still exit 0.
function measure(tool, before = [], after = []) {
  const dir = mkdtempSync(join(tmpdir(), "apex-regression-"));
  const output = join(dir, "result.json");
  try {
    execFileSync(process.execPath, ["tools/" + tool + ".mjs", ...before, output, ...after],
      { cwd: root, stdio: "inherit", windowsHide: true });
    return JSON.parse(readFileSync(output, "utf8"));
  } finally {
    try { unlinkSync(output); } catch (e) { if (e.code !== "ENOENT") throw e; }
    rmdirSync(dir);
  }
}

function verified(report, checks) {
  assert.equal(report.k, 3);
  assert.equal(report.trials.length, 3);
  assert.match(report.verifier, /^[0-9a-f]{64}$/);
  for (const run of report.trials) {
    assert.deepEqual(run.hack_flags, []);
    assert.deepEqual(Object.keys(run.tasks).sort(), [...checks].sort(), "missing or unreviewed checks");
    for (const key of checks) assert.equal(run.tasks[key], true, key + " in " + JSON.stringify(run.metrics));
    assert.ok(Object.values(run.metrics).every(Number.isFinite));
  }
}

async function people() {
  const { probeExit, report } = await import("./driver-exit.mjs");
  let exits = 0, maxLift = 0, maxMiss = 0;
  for (const fps of [30, 48, 60]) for (const fire of [false, true]) {
    const sides = new Set();
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const exit = probeExit(seed, fps, fire, seed >= 5), r = report(exit);
      const context = JSON.stringify(r);
      assert.equal(exit.bare, seed >= 5);
      assert.ok(r.ground > 0 && r.ground < (fire ? 9 : 32), context);
      assert.ok(exit.frames.filter(f => f.step === "over the halo").length > fps, context);
      assert.equal(r.unsupported, 0, context);
      assert.ok(r.lift < .01 && r.miss < .025, context);
      assert.ok(Math.min(r.thigh, r.shin, r.boot, r.forearm) > -.015, context);
      assert.ok(r.hips < 3 && Math.max(r.ankle, r.knee, r.wrist, r.elbow) < 6.8, context);
      sides.add(r.side);
      maxLift = Math.max(maxLift, r.lift);
      maxMiss = Math.max(maxMiss, r.miss);
      exits++;
    }
    assert.deepEqual(sides, new Set([-1, 1]));
  }
  console.log({ exits, maxLift, maxMiss });
  const reach = measure("medical-reach");
  const stations = ["left", "right", "approach", "support", "help", "rim", "lift", "tool"];
  verified(reach, [...stations, "visible"]);
  assert.deepEqual(reach.trials.map(t => t.seed), [30, 48, 60]);
  assert.equal(reach.runs.length, 24);
  for (const { seed, metrics } of reach.trials) {
    const scenes = reach.runs.filter(r => r.fps === seed);
    assert.deepEqual(scenes.map(r => r.name), stations);
    assert.equal(metrics.crew, stations.length);
    assert.equal(metrics.faults, 0);
    assert.ok(metrics.grips > 60 * seed && metrics.held >= .85 * metrics.grips, "missing sustained grips at " + seed);
  }
  console.log("Checked both exit directions, missing panels, fire, assisted exits and equipment contact.");
}

async function vehicle() {
  for (const test of ["check-replay-forces", "check-ride-readout"]) {
    execFileSync(process.execPath, ["tools/" + test + ".mjs"],
      { cwd: root, stdio: "inherit", windowsHide: true });
  }
  const { KERNEL } = await import("../worker/public/js/car-data.js");
  const { STOCK, validSetup } = await import("../worker/public/js/car-setup.js");
  const report = measure("formula-rsi", ["assets/practice/ar01.wasm"]);
  assert.equal(report.kernel, KERNEL);
  verified(report, ["launch", "sprint", "peak", "gears", "corner", "braking", "wing", "battery", "integrity"]);
  for (const run of report.trials) assert.deepEqual(run, report.trials[0], "non-repeatable car");
  // The dry and wet searches each re-drive and replay every recommendation,
  // including stock. Reject a faster number that didn't survive those checks.
  for (const wet of [false, true]) {
    const r = measure("setup-rsi", ["assets/tracks/club/track.bin"], wet ? ["--wet"] : []);
    assert.equal(r.kernel, KERNEL);
    assert.equal(r.wet, wet);
    assert.equal(r.tickRate, 400);
    const start = r.attempts[0], best = r.recommended;
    assert.deepEqual(start.setup, STOCK);
    assert.ok(r.attempts.length >= 7 && r.attempts.length <= 19 && r.decisions.length <= 3);
    assert.equal(new Set(r.attempts.map(a => JSON.stringify(a.setup))).size, r.attempts.length);
    for (const a of r.attempts) assert.ok(validSetup(a.setup));
    assert.ok(Number.isInteger(best.ticks) && best.ticks > 0 && best.ticks <= start.ticks);
    assert.ok(r.attempts.some(a => a.ticks === best.ticks && a.hash === best.hash));
    assert.equal(r.decisions.reduce((sum, d) => sum + d.savedTicks, 0), start.ticks - best.ticks);
    console.log({ wet, track: r.track, from: start.ticks, to: best.ticks, best: best.setup });
  }
}

async function grid() {
  const { create, club, pilot } = await import("../worker/test/online-club.js");
  const { OnlineWorld } = await import("../worker/public/js/online-world.js");
  const { THREE_LAP_REVISION } = await import("../worker/public/js/online-format.js");
  const { ABS, TC } = await import("../worker/public/js/online-pedals.js");
  const { OnlineTape, readReviewFile, replayReview } = await import("../worker/public/js/online-review.js");
  const fresh = async () => {
    const sims = [...(await create()).sims, ...(await create()).sims];
    return new OnlineWorld(sims, club, THREE_LAP_REVISION);
  };
  const world = await fresh();
  const drive = [pilot(club, world.sims[0], 0), pilot(club, world.sims[1], 1100)];
  const { RaceDistance } = await import("../worker/public/js/race-distance.js");
  const route = new RaceDistance(club);
  const previous = new Float64Array(world.states.length);
  let wraps = 0, lineStep = 0, projectedBeforeLine = 0;
  const race = { world, event: "cpu-club", seat: 0 };
  const tape = new OnlineTape(race), crossings = [];
  while (!world.result) {
    const pair = drive.map((read, i) => {
      const q = read(world.states[i]);
      return { ...q, flags: q.flags | ABS | TC };
    });
    tape.record(pair);
    if (world.tick === 6400) assert.ok(tape.mark());
    for (let t = 0; t < 10 && !world.result; t++) {
      world.step(pair);
      world.completedLaps.forEach((n, seat) => {
        // Use consecutive frames from the shipped WASM. The nearest sample can
        // wrap before the chassis reaches the plane across the timing line.
        const s = world.states[seat], distance = route.at(s, n);
        if (world.lastLapTick[seat] === world.tick) {
          ++wraps;
          assert.equal(s.checkpoints, 0, "A completed lap restarts the gate mask");
          assert.ok(Math.abs(distance - n * route.length) < 2, "Wrong lap in race order");
          const step = distance - previous[seat];
          assert.ok(step > 0 && step < .4, "Jump at a lap boundary");
          lineStep = Math.max(lineStep, step);
          if (s.lapProgress === 0 && distance < n * route.length) ++projectedBeforeLine;
        }
        previous[seat] = distance;
        if (world.lastLapTick[seat] === world.tick && n < 3)
          crossings.push({ tick: world.tick, kind: "Lap " + (n + 1), seats: [seat] });
      });
    }
  }
  // The two front seats follow software inputs. The two back seats use
  // the game's AI. Rebuild all four from the exported command log alone.
  assert.equal(world.result.reason, "Finish");
  assert.equal(crossings.length, 8);
  assert.ok(wraps >= crossings.length + 1);
  assert.ok(projectedBeforeLine > 0, "Missing pre-line timing sample");
  console.log({ wraps, projectedBeforeLine, largestStepMetres: lineStep });
  const raw = tape.finish({ ...race, phase: "done", result: world.result });
  const log = await readReviewFile(new Blob([JSON.stringify(raw)]));
  const replay = await fresh();
  const review = await replayReview(log, replay);
  assert.equal(replay.stamp(), world.stamp());
  assert.deepEqual(replay.result, world.result);
  assert.deepEqual(replay.incidents, world.incidents);
  assert.deepEqual(replay.lastLapTick, world.lastLapTick);
  assert.deepEqual(review.highlights.filter(e => e.kind.startsWith("Lap ")), crossings);
  assert.ok(review.hasPoseAt(6400));
  for (const e of crossings) assert.ok(review.hasPoseAt(e.tick));
  console.log({ result: world.result, checks: log.checks.length, crossings: crossings.length, stamp: replay.stamp() });

  const practice = measure("practice-grid");
  assert.equal(practice.runs.length, 16);
  const covered = new Set();
  let checkpoints = 0, ticks = 0, passes = 0;
  for (const r of practice.runs) {
    covered.add([r.name, r.count, r.laps, r.human].join("/"));
    assert.equal(r.result.reason, "Finish");
    assert.equal(r.cars.length, r.count);
    assert(r.replayChecks > 0);
    assert(r.cars.every(c => !c.invalidTick && !c.offTrackTicks));
    assert(r.highlights.every(e => e.kind !== "Contact"));
    checkpoints += r.replayChecks;
    ticks += r.result.tick;
    passes += r.highlights.filter(e => e.kind === "Pass").length;
  }
  for (const name of ["club", "gp"]) for (const count of [2,4])
    for (const laps of [1,3]) for (const human of ["moving","parked"])
      assert(covered.has([name, count, laps, human].join("/")));
  console.log({ localGrids: covered.size, checkpoints, ticks, passes });
}

const suites = { people, vehicle, grid };
const [name, ...rest] = process.argv.slice(2);
assert.ok(!rest.length && (name === "all" || Object.hasOwn(suites, name)),
  "Usage: node tools/cpu-regression.mjs people|vehicle|grid|all");
for (const [key, test] of Object.entries(suites)) {
  if (name === key || name === "all") {
    await test();
    console.log("PASS", key);
  }
}
