#!/usr/bin/env node
// Rebuild or read exact stock AR-01 command logs, then replay them in a fresh practice kernel.
// See docs/STOCK-AR01.md for the street recipe, assumptions and the separate C8 rendering check.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { STOCK } from "../worker/public/js/car-setup.js";
import { guideLap, speedPlan } from "../worker/public/js/guide-lap.js";
import { buildLapLog, LapInputs } from "../worker/public/js/lap.js";
import { COMPOUND, FLAG, Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { driverWheelIndices } from "../worker/public/js/telemetry.js";
import { StandingStart } from "../worker/public/js/standing-start.js";
import { fnv1a64, parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout, packWorldColliders, WORLD_LAYOUT_VERSION } from "../worker/public/js/world-colliders.js";

const file = name => new URL(name, import.meta.url);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const hex = value => value.toString(16).padStart(16, "0");
const INVALID = STATUS.LAP_INVALID | STATUS.LIMITS | STATUS.ERROR;
export const corpus = JSON.parse(readFileSync(file("./fixtures/stock-ar01-v4.json"), "utf8"));

export function selectLaps(ids = Object.keys(corpus.cases)) {
  assert(ids.length, "At least one case required");
  const laps = new Set();
  for (const id of ids) {
    assert(Object.hasOwn(corpus.cases, id), "Unknown case " + id);
    const { primary, controls } = corpus.cases[id];
    for (const key of [primary, ...controls]) {
      assert(Object.hasOwn(corpus.laps, key), "Unknown lap " + key);
      laps.add(key);
    }
  }
  return [...laps];
}

export function verifyTrack(data, layout) {
  assert.equal(sha(data), layout.trackSha256, "Wrong track bytes. Use the pinned layout and generator version");
  assert.equal(data.readBigUInt64LE(8), BigInt(layout.seed), "Wrong track seed");
  assert.equal(hex(fnv1a64(data)), layout.layoutHash, "Wrong layout hash");
}

export function readCommands(log, ref, layoutHash) {
  assert.equal(log.length, 36 + ref.ticks * 8, "Wrong log length");
  assert.equal(log.toString("latin1", 0, 4), "STLG", "Expected STLG");
  assert.equal(log.readUInt16LE(4), 2, "Wrong STLG version");
  assert.equal(log.readUInt16LE(6), TICK_RATE, "Wrong tick rate");
  assert.equal(hex(log.readBigUInt64LE(8)), layoutHash, "Wrong track hash");
  assert.equal(log.readUInt32LE(16), ref.ticks, "Wrong tick count");
  const tail = 20 + ref.ticks * 8;
  const commands = log.subarray(20, tail);
  assert.equal(sha(commands), ref.commandsSha256, "Reference commands changed");
  assert.equal(log.readUInt32LE(tail), 0, "Expected stock setup");
  assert.equal(hex(log.readBigUInt64LE(tail + 4)), ref.finalHash, "Wrong log final hash");
  assert.equal(log.readUInt32LE(tail + 12), ref.ticks, "Wrong lap ticks");
  return commands;
}

function start(sim, track, colliders, wet) {
  sim.loadTrack(track.bytes, wet);
  sim.setSetup(STOCK);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(0);
  assert.equal(sim.registerColliders(colliders), colliders.length, "Missing collision geometry");
}

// C6 uses stock inputs and road geometry. Its short left excursion is intentional.
// Keep the command hash fixed. Small control changes can select different contact patches.
function mixedLap(sim, track, colliders) {
  start(sim, track, colliders, false);
  const { from, to, edge, approach, speedMps } = corpus.mixedPlan;
  const clamp = (x, low = 0, high = 1) => Math.max(low, Math.min(high, x));
  const ease = x => clamp(x) ** 2 * (3 - 2 * clamp(x));
  const wrap = i => (i % track.S + track.S) % track.S;
  const speeds = speedPlan(track);
  const inputs = new LapInputs(72_000);
  let state = sim.state(), steer = 0, throttle = 0, brake = 0, shiftDelay = 0;
  for (let tick = 0; tick < 72_000; ++tick) {
    // Target a point a few stations ahead. Stations are roughly 2.5 m apart.
    const index = Math.round(state.lapProgress * track.S);
    const center = track.center[wrap(index)], tangent = track.tangent[wrap(index)];
    const along = (state.pos[0] - center[0]) * tangent[0] + (state.pos[2] - center[2]) * tangent[2];
    const station = index + along / 2.5;
    const preview = station + Math.max(3, (4 + .26 * state.speed) / 2.5);
    const a = Math.floor(preview), f = preview - a;
    const lerp = (x, y) => x + (y - x) * f;
    const sample = (values, k) => lerp(values[wrap(a)][k], values[wrap(a + 1)][k]);
    const halfWidth = .5 * lerp(track.width[wrap(a)], track.width[wrap(a + 1)]);
    const offset = (halfWidth + edge) * ease((preview - from + approach) / approach) * ease((to + approach - preview) / approach);
    const dx = sample(track.center, 0) + sample(track.tangent, 2) * offset - state.pos[0];
    const dz = sample(track.center, 2) - sample(track.tangent, 0) * offset - state.pos[2];
    const [x, y, z, w] = state.quat;
    const left = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
    const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
    const demand = Math.atan2(left, Math.max(1, forward)) / (Math.PI / 6);
    steer = clamp(steer + clamp((demand - steer) * .16, -.006, .006), -1, 1);

    const slip = state.wheels.map(wheel => wheel.slipRatio);
    const enter = ease((station - from + approach * .93) / (approach * .93));
    const exit = ease((station - (from * .23 + to * .77)) / (Math.min(to - from, 20) * .85));
    const target = Math.min(speedMps + (1 - enter) * 1.5 - enter * .65 + exit * 2.7, speeds[wrap(index + 2)] * .90);
    throttle += (clamp(.09 + .18 * (target - state.speed), 0, Math.max(slip[2], slip[3]) > .11 ? .32 : 1) - throttle) * .04;
    brake += (clamp(.13 * (state.speed - target), 0, Math.min(slip[0], slip[1]) < -.135 ? .13 : .38) - brake) * .065;
    let flags = 0;
    if (--shiftDelay <= 0) {
      if (sim.rpm() > 6500 && sim.gear() < 8) flags = FLAG.SHIFT_UP;
      else if (sim.rpm() < 4150 && sim.gear() > 1) flags = FLAG.SHIFT_DOWN;
      if (flags) shiftDelay = 110;
    }
    const input = { steer: Math.round(32767 * steer), throttle: Math.round(65535 * throttle), brake: Math.round(65535 * brake), flags };
    inputs.push(input);
    const status = sim.step(input.steer, input.throttle, input.brake, flags);
    state = sim.state();
    assert(!(status & INVALID), "C6 left the legal route");
    if (status & STATUS.LAP_COMPLETE) return buildLapLog(track.bytes, inputs, sim.stateHash(), inputs.length, STOCK);
  }
  throw Error("C6 did not finish");
}

// CSV rows are sampled after stepping. Keep the order of the pinned ABI and raw slip ratios.
const columns = ["tick", "progress", "x", "y", "z", "speedMps", "gear", "rpm", "steerQ", "throttleQ", "brakeQ",
  "flags", "rackNm", "linePressure", ...["FR", "FL", "RR", "RL"].flatMap(w =>
    ["loadN", "contact", "surface", "rawSlipRatio", "slipAngle", "compression", "tempC"].map(k => w + "_" + k))];

// Independent 400 Hz counts from the unchanged C6 command streams.
// Green to 30, green to 100, time spinning per rear and either rear (ms).
const clubStarts = {
  "club-dry": [962.5, 2567.5, 142.5],
  "club-wet": [1667.5, 4957.5, 165],
  "club-mixed": [962.5, null, 125],
};

function replay(sim, track, colliders, ref, commands, mixed, expectedStart) {
  const launch = expectedStart && new StandingStart();
  start(sim, track, colliders, ref.wet);
  let off = 0, finish = 0, grass = 0, kerb = 0, recovered = 0;
  let grassRun = 0, kerbRun = 0;
  const speed = new Float64Array(ref.ticks + 1);
  const rows = [columns.join(",")];
  for (let tick = 1; tick <= ref.ticks; tick++) {
    const pos = (tick - 1) * 8;
    const steer = commands.readInt16LE(pos), gas = commands.readUInt16LE(pos + 2);
    const brake = commands.readUInt16LE(pos + 4), flags = commands.readUInt16LE(pos + 6);
    const status = sim.step(steer, gas, brake, flags);
    if (status & INVALID || sim.impacts().length) throw Error("Invalid state or impact at tick " + tick);
    if (status & STATUS.LAP_COMPLETE) finish = tick;
    if (status & STATUS.OFF_TRACK) off++;
    const s = sim.state();
    assert.equal(s.tick, tick);
    if (launch && !launch.done) launch.step(sim, s, { throttle: gas, brake, flags });
    if (tick === TICK_RATE) assert.deepEqual(driverWheelIndices(s), [1, 0, 3, 2], "Wheel order changed");
    speed[tick] = s.speed * 3.6;
    const emit = tick === 1 || tick % 20 === 0 || tick === ref.ticks || (mixed && s.lapProgress > .062 && s.lapProgress < .176);
    const row = emit ? [tick, s.lapProgress, ...s.pos, s.speed, sim.gear(), sim.rpm(),
      steer, gas, brake, flags, sim.ffbTorque(), sim.brakePressure()] : null;
    let support = 0, surfaces = "";
    for (let i = 0; i < 4; i++) {
      const wheel = s.wheels[i], load = sim.tireLoad(i), contact = sim.wheelContact(i), surface = sim.tireSurface(i);
      support += load;
      if (mixed) surfaces += contact && load >= 60 ? "RKG"[surface] ?? "?" : "-";
      if (row) row.push(load, contact, surface, wheel.slipRatio, wheel.slipAngle, wheel.compression, sim.tireTemp(i));
    }
    if (tick > TICK_RATE && !(support > 0)) throw Error("All tyres unsupported at tick " + tick);
    if (mixed && tick > TICK_RATE) {
      if (!/[RK]/.test(surfaces) || /[KG]/.test(surfaces[0] + surfaces[2])) throw Error("Wrong verge at tick " + tick);
      grassRun = surfaces === "RGRG" ? grassRun + 1 : 0;
      kerbRun = surfaces === "RKRK" ? kerbRun + 1 : 0;
      grass = Math.max(grass, grassRun);
      kerb = Math.max(kerb, kerbRun);
      recovered = surfaces === "RRRR" ? recovered + 1 : 0;
    }
    if (row) rows.push(row.join(","));
  }
  assert.equal(finish, ref.ticks, "Incomplete lap");
  assert.equal(sim.lapTimeTicks(), ref.ticks, "Lap duration changed");
  assert.equal(hex(sim.stateHash()), ref.finalHash, "Replay state changed");
  if (mixed) {
    assert(off > 0 && off <= 400 && !sim.limits().count, "Wrong extent of the C6 excursion");
    assert(grass >= 40 && kerb >= 40 && recovered >= 400, "C6 requires sustained left grass, kerb and recovery");
  } else assert.equal(off, 0, "Unexpected course departure");
  const csv = rows.join("\n") + "\n";
  assert.equal(sha(csv), ref.traceSha256, "Sampled telemetry changed");
  const splits = launch?.report();
  if (expectedStart) {
    const [greenTo30Ms, greenTo100Ms, spin] = expectedStart;
    assert.deepEqual(splits, { greenTo30Ms, greenTo100Ms, observedMs: greenTo100Ms ?? 10000,
      poweredSpinMs: { RL: spin, RR: spin, either: spin } }, "C6 standing start changed");
  }
  return { csv, speed, off, grass, kerb, recovered, splits };
}

// These thresholds select useful repeatable maneuvers. They do not validate real tyre or car behavior.
function landmarks(id, track, world, commands, result) {
  const { speed, grass, kerb, recovered } = result;
  if (id === "C1" || id === "C2") {
    const fast = id === "C1", windows = [];
    let start = 0;
    for (let i = 1; i <= speed.length; i++) {
      const inside = fast ? speed[i] >= 200 : i > 10 * TICK_RATE && speed[i] <= 90;
      if (inside && !start) start = i;
      if (!inside && start) {
        if (i - start >= (fast ? TICK_RATE : .2 * TICK_RATE)) windows.push([start, i - 1]);
        start = 0;
      }
    }
    assert(windows.length >= (fast ? 1 : 4), "Missing speed windows");
    return { windows };
  }
  if (id === "C3") {
    const height = track.center.map(p => p[1]);
    const reliefM = Math.max(...height) - Math.min(...height);
    const grade = Math.max(...track.tangent.map(([x, y, z]) => Math.abs(y) / Math.hypot(x, z)));
    assert(reliefM >= 25 && grade >= .05, "Insufficient elevation change");
    return { reliefM, grade };
  }
  if (id === "C4") {
    assert(track.ext?.character === "street" && world.city?.colliders.length, "Missing city");
    return { cityColliders: world.city.colliders.length };
  }
  if (id === "C5") {
    const [from, to] = corpus.cases.C5.brakeTicks;
    for (let i = from; i <= to; ++i) assert(commands.readUInt16LE(8 * (i - 1) + 4) >= .05 * 65535, "Brake released");
    const dropKmh = speed[from] - speed[to];
    assert(dropKmh >= 80, "Insufficient speed reduction");
    return { from, to, dropKmh };
  }
  if (id === "C6") return { leftGrassTicks: grass, leftKerbTicks: kerb, recoveredTicks: recovered };
  return {};
}

async function run({ street, from, out }, cases) {
  const keys = selectLaps(cases);
  if (!street && keys.some(k => corpus.layouts[corpus.laps[k].layout].external)) {
    throw Error("C4 and C8 need --street <track.bin>. See docs/STOCK-AR01.md");
  }
  const kernel = readFileSync(file("../assets/practice/ar01.wasm"));
  assert.equal(sha(kernel), corpus.kernelSha256, "Wrong practice kernel");
  assert.equal(TICK_RATE, corpus.tickHz);
  assert.equal(WORLD_LAYOUT_VERSION, corpus.worldVersion);
  assert.deepEqual(STOCK, corpus.setup);
  assert.equal(COMPOUND.MEDIUM, corpus.compound);
  assert.equal(corpus.wear, 0);
  const module = await WebAssembly.compile(kernel);
  const report = { corpus: corpus.id, node: process.version, cases, source: from ? "existing logs" : "reconstructed logs",
    scope: "Solo CPU replay only. No rendered frames or race inputs.", laps: {} };
  if (out) mkdirSync(out);
  for (const key of keys) {
    const ref = corpus.laps[key], layout = corpus.layouts[ref.layout];
    const bytes = readFileSync(layout.external ? street : file(`../assets/tracks/${ref.layout}/track.bin`));
    verifyTrack(bytes, layout);
    const track = parseTrack(Uint8Array.from(bytes).buffer);
    const world = buildWorldLayout(track), colliders = world.worldColliders;
    assert.equal(sha(packWorldColliders(colliders)), layout.colliderSha256, "Wrong world geometry");
    const mixed = key === corpus.cases.C6.primary;
    let log;
    if (from) log = readFileSync(join(from, key + ".stlg"));
    else {
      const pilot = await Sim.instantiate(module);
      log = Buffer.from(mixed ? mixedLap(pilot, track, colliders) :
        await guideLap(pilot, track, { setup: STOCK, wet: ref.wet, colliders, background: true }));
    }
    const commands = readCommands(log, ref, layout.layoutHash);
    const result = replay(await Sim.instantiate(module), track, colliders, ref, commands, mixed, clubStarts[key]);
    const id = cases.find(k => corpus.cases[k].primary === key);
    const evidence = landmarks(id, track, world, commands, result);
    report.laps[key] = { ...ref, track: layout.layoutHash, logSha256: sha(log), offTicks: result.off, start: result.splits, ...evidence };
    if (out) {
      writeFileSync(join(out, key + ".stlg"), log, { flag: "wx" });
      writeFileSync(join(out, key + ".csv"), result.csv, { flag: "wx" });
    }
    console.log(key, ref.ticks, ref.finalHash, "verified");
  }
  if (cases.includes("C7")) {
    const { primary, controls } = corpus.cases.C7;
    const wet = report.laps[primary], dry = report.laps[controls[0]];
    assert(wet.wet && !dry.wet && wet.track === dry.track && wet.ticks > dry.ticks, "Wrong wet and dry pair");
  }
  if (out) writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(report.scope);
  if (cases.includes("C8")) console.log("C8 maximum rendering load remains unverified.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      street: { type: "string" }, out: { type: "string" }, from: { type: "string" },
    } });
    await run(values, positionals.length ? positionals : Object.keys(corpus.cases));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
