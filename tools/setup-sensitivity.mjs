#!/usr/bin/env node
// Offline only. Through the shared PC queue:
// node tools/setup-sensitivity.mjs fresh.json [--practice] [--match|--exits] [label=local-test-kernel.wasm ...]
// See docs/SETUP-SENSITIVITY.md for fixtures, interpretation and limitations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CAR, KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { COMPOUND, Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { straightOval } from "./straight-oval.mjs";
import { lateralG, launch } from "./handling-check.mjs";
import { checkTurn } from "./steady-corner.mjs";

const track = straightOval(), degrees = 180 / Math.PI;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const stateHash = sim => sim.stateHash().toString(16).padStart(16, "0");
const clamp = x => Math.max(0, Math.min(1, x));
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const wheels = [0, 1, 2, 3];
const steerQ = deg => Math.round(deg / CAR.steeringLockDeg * 32767);
const gasQ = v => Math.round(clamp(v) * 65535);
const trim = (gas, target, speed, prior) => clamp(gas + .002 * (target / 3.6 - speed) - 1.2 * (speed - prior));
const practiceSettings = new WeakMap();

export async function kernels(args = [], practiceAxis = null) {
  const stock = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
  assert.equal(digest(stock), KERNEL, "Regenerate the car table before using this fixture");
  // Worker assets are local build products, absent on a clean checkout.
  for (const file of ["sim.wasm", "sim_wasm.bin"]) {
    const asset = new URL("../worker/assets/" + file, import.meta.url);
    if (existsSync(asset)) assert.equal(digest(readFileSync(asset)), KERNEL, "Stock mismatch in " + file);
  }
  const bytes = new Map([["stock", stock]]);
  const selected = new Map();
  if (practiceAxis) {
    assert(["roll", "coast"].includes(practiceAxis));
    const file = new URL("../worker/public/setup-test/balance.wasm", import.meta.url);
    assert(existsSync(file), "Build the optional worker/public/setup-test/balance.wasm first");
    const practice = readFileSync(file);
    for (const sign of [-1, 1]) {
      const roll = practiceAxis === "roll" ? sign : 0, coast = practiceAxis === "coast" ? sign : 0;
      const front = 36 + 4 * roll, rear = 18 - 4 * roll, lock = 22 + 10 * coast;
      const name = roll ? "arb" + front : "coast" + lock;
      bytes.set(name, practice);
      selected.set(name, { roll, coast, frontKNPerM: front, rearKNPerM: rear, coastPercent: lock });
    }
  }
  for (const arg of args) {
    const split = arg.indexOf("="), name = arg.slice(0, split);
    assert(split > 0 && /^[a-zA-Z0-9_-]+$/.test(name) && !bytes.has(name), "Expected unique label=path.wasm");
    bytes.set(name, readFileSync(arg.slice(split + 1)));
  }
  const result = [];
  for (const [name, wasm] of bytes) {
    const sim = await Sim.instantiate(new WebAssembly.Module(wasm));
    for (const channel of ["tire_load", "tire_fx", "tire_temp", "tire_core", "tire_wear", "tire_utilization",
      "ffb_torque", "rpm", "gear", "set_compound", "set_wear"]) {
      assert.equal(typeof sim.e["sim_" + channel], "function", name + " lacks " + channel);
    }
    const detents = selected.get(name);
    if (detents) {
      assert.equal(sim.e.sim_set_practice_balance?.length, 2, "Missing two-detent practice selector");
      practiceSettings.set(sim, detents);
    }
    result.push({ name, sha256: digest(wasm), sim, detents });
  }
  return result;
}

// An audit digest, local to this tool. Signed steering followed by unsigned
// throttle, brake and flags, each 16 bits little-endian. No game log is written.
function commandHash(commands) {
  const bytes = Buffer.alloc(commands.length * 8);
  for (let i = 0; i < commands.length; ++i) {
    const [steer, gas, brake, flags] = commands[i];
    bytes.writeInt16LE(steer, i * 8);
    bytes.writeUInt16LE(gas, i * 8 + 2);
    bytes.writeUInt16LE(brake, i * 8 + 4);
    bytes.writeUInt16LE(flags, i * 8 + 6);
  }
  return digest(bytes);
}

function snapshot(sim, s) {
  return {
    hash: stateHash(sim), tick: s.tick, kmh: s.speed * 3.6, gear: sim.gear(), rpm: sim.rpm(),
    yawDegSec: s.angVel[1] * degrees, pos: s.pos.slice(),
    surfaceC: wheels.map(i => sim.tireTemp(i)), coreC: wheels.map(i => sim.tireCore(i)),
    loadsN: wheels.map(i => sim.tireLoad(i)), wear: wheels.map(i => sim.tireWear(i)),
  };
}

function entryChecks(reference, entry) {
  const reasons = [];
  const distance = key => Math.max(...entry[key].map((v, i) => Math.abs(v - reference[key][i])));
  if (entry.tick !== reference.tick || entry.gear !== reference.gear ||
    Math.abs(entry.kmh - reference.kmh) > .01 || Math.abs(entry.rpm - reference.rpm) > 1 ||
    Math.abs(entry.yawDegSec - reference.yawDegSec) > .01 || distance("pos") > .1) reasons.push("approach");
  if (distance("surfaceC") > .02 || distance("coreC") > .02 || distance("loadsN") > 10 ||
    entry.wear.some(v => v !== 0)) reasons.push("tyre state");
  return reasons;
}

// Record the stock launch once. Every car gets this exact approach, including
// shifts and two seconds of straight-line speed regulation, from rest.
export function approach(sim, wet, kmh) {
  const commands = [];
  const recorder = {
    loadTrack: (...args) => sim.loadTrack(...args), setSetup: setup => sim.setSetup(setup),
    setCompound: c => sim.setCompound(c), rpm: () => sim.rpm(), gear: () => sim.gear(),
    state: () => sim.state(), step(...q) { commands.push(q); return sim.step(...q); },
  };
  let { s, step } = launch(recorder, track, wet, kmh);
  let gas = .3, prior = s.speed;
  for (let t = 0; t < 2 * HZ; ++t) {
    gas = trim(gas, kmh, s.speed, prior);
    prior = s.speed;
    s = step(0, gas, 0);
  }
  return { wet, kmh, commands, gas, entry: snapshot(sim, s) };
}

function reset(sim, wet, checkNeutral = false) {
  if (checkNeutral) sim.reset();
  else sim.loadTrack(track, wet);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(0);
  sim.setSetup(STOCK);
  const choice = practiceSettings.get(sim);
  if (choice && !checkNeutral) {
    assert.equal(sim.e.sim_set_practice_balance(choice.roll, choice.coast), 1, "Practice selection rejected");
  }
}

function step(sim, q) {
  const status = sim.step(...q);
  assert(!(status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.LIMITS | STATUS.OFF_TRACK)),
    "Invalid sample on flat fixture");
  return sim.state();
}

function sensors(sim, s, sign, g) {
  const fo = sign > 0 ? 0 : 1, fi = 1 - fo, ro = fo + 2, ri = fi + 2;
  const [x, y, z, w] = s.quat;
  // Project world up into body coordinates. Horizontal heading cancels out.
  const rollDeg = sign * degrees * Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z));
  const fz = 1 - 2 * (x * x + y * y), fx = 2 * (x * z + y * w);
  const [vx, , vz] = s.linVel;
  return {
    g, kmh: Math.hypot(vx, vz) * 3.6, yawDegSec: sign * degrees * s.angVel[1], rollDeg,
    sideslipDeg: sign * degrees * Math.atan2(fz * vx - fx * vz, fz * vz + fx * vx),
    frontDiffN: sim.tireLoad(fo) - sim.tireLoad(fi), rearDiffN: sim.tireLoad(ro) - sim.tireLoad(ri),
    innerFrontN: sim.tireLoad(fi), innerRearN: sim.tireLoad(ri),
    frontUtil: sim.tireUtilization(fo), rearUtil: sim.tireUtilization(ro),
    frontSlipDeg: Math.abs(s.wheels[fo].slipAngle) * degrees,
    rearSlipDeg: Math.abs(s.wheels[ro].slipAngle) * degrees,
    insideRearSlip: s.wheels[ri].slipRatio, outsideRearSlip: s.wheels[ro].slipRatio,
    rearFxDiffN: sim.tireFx(ro) - sim.tireFx(ri), rackNm: sign * sim.ffbTorque(),
    outerFrontC: sim.tireTemp(fo), outerRearC: sim.tireTemp(ro), rpm: sim.rpm(),
  };
}

function summary(samples) {
  const result = {};
  for (const key of Object.keys(samples[0])) result[key] = mean(samples.map(v => v[key]));
  result.minInsideN = Math.min(...samples.map(v => Math.min(v.innerFrontN, v.innerRearN)));
  result.unloadedTicks = samples.filter(v => Math.min(v.innerFrontN, v.innerRearN) <= 0).length;
  result.peakRearSlip = Math.max(...samples.map(v => Math.max(Math.abs(v.insideRearSlip), Math.abs(v.outsideRearSlip))));
  result.peakAbsSideslipDeg = Math.max(...samples.map(v => Math.abs(v.sideslipDeg)));
  result.peakRpm = Math.max(...samples.map(v => v.rpm));
  assert(Object.values(result).every(Number.isFinite), "Non-finite telemetry");
  return result;
}

function steady(samples, path, kmh) {
  const stats = summary(samples);
  const blocks = [];
  for (let i = 0; i < samples.length; i += HZ / 4) {
    blocks.push(mean(samples.slice(i, i + HZ / 4).map(s => s.g)));
  }
  const shape = checkTurn(samples.map(s => s.kmh / 3.6), path, blocks, samples.map(s => s.yawDegSec / degrees));
  // checkTurn's speed test is specific to 250 km/h. Use the same tolerance at this target.
  const reasons = shape.reasons.filter(r => r !== "speed");
  if (samples.some(s => Math.abs(s.kmh - kmh) > 2)) reasons.push("speed");
  if (stats.unloadedTicks) reasons.push("wheel lift");
  const transfer = stats.frontDiffN + stats.rearDiffN;
  if (transfer <= 0) reasons.push("load transfer");
  return {
    ...stats, reasons, frontTransferPct: transfer > 0 ? 100 * stats.frontDiffN / transfer : null,
    minKmh: shape.minKmh, maxKmh: shape.maxKmh, blocks, spreadG: shape.spreadG,
    radiusM: shape.radiusM, radialErrorM: shape.errorM, geometryG: shape.geometryG,
  };
}

// At fixed steering, replay the reference inputs exactly OR use the same speed
// controller on this car. Keep the approach gear throughout. Power and coast
// are independent one-second branches from the end of the hold.
export function trace(sim, run, angle, phase = "hold", forced = null) {
  const { wet, kmh, commands } = run, sign = Math.sign(angle);
  assert(sign && Math.abs(angle) <= CAR.steeringLockDeg && ["hold", "power", "coast"].includes(phase));
  const duration = (phase === "hold" ? 5 : 6) * HZ;
  if (forced) assert.equal(forced.length, duration);
  reset(sim, wet);
  let s = sim.state(), prior, gas = run.gas;
  for (const q of commands) {
    prior = s.speed;
    s = step(sim, q);
  }
  const entry = snapshot(sim, s), turn = [], opening = [], samples = [], path = [], response = [];
  let heldEnd, startGas;
  for (let i = 0; i < duration; ++i) {
    const [x, , z] = s.linVel;
    if (i === 3 * HZ) path.push([s.pos[0], s.pos[2]]);
    if (i < 5 * HZ) gas = trim(gas, kmh, s.speed, prior);
    else gas = phase === "coast" ? 0 : startGas + (1 - startGas) * clamp((i + 1 - 5 * HZ) / (.25 * HZ));
    const steer = steerQ(angle * clamp((i + 1) / (.5 * HZ)));
    const q = forced ? forced[i] : [steer, gasQ(gas), 0, 0];
    assert.equal(q[0], steer, "Steering trace mismatch");
    turn.push(q);
    prior = s.speed;
    s = step(sim, q);
    if (i + 1 === 5 * HZ) {
      heldEnd = snapshot(sim, s);
      startGas = q[1] / 65535;
    }
    if (i >= HZ && i < 3 * HZ) continue;
    const g = sign * lateralG(x, z, s.linVel[0], s.linVel[2]);
    const values = sensors(sim, s, sign, g);
    if (i < HZ) opening.push(values);
    else if (i < 5 * HZ) {
      samples.push(values);
      path.push([s.pos[0], s.pos[2]]);
    } else response.push(values);
  }
  const result = {
    inputSha256: commandHash(commands.concat(turn)), entry,
    firstSecond: summary(opening), yawAt500msDegSec: opening[HZ / 2 - 1].yawDegSec,
    held: steady(samples, path, kmh), heldEnd,
    heldThrottle: mean(turn.slice(3 * HZ, 5 * HZ).map(q => q[1] / 65535)),
    response: response.length ? summary(response) : null, end: snapshot(sim, s),
  };
  result.held.reasons.push(...entryChecks(run.entry, entry));
  return { turn, result };
}

// Check replay *within* each binary. Recompiling suspension or driveline
// constants can change even the straight-ahead state hash on the same inputs.
export function verify(sim, run, { turn, result }, checkNeutral = false) {
  assert.equal(commandHash(run.commands.concat(turn)), result.inputSha256, "Replay inputs changed");
  reset(sim, run.wet, checkNeutral);
  for (const q of run.commands) step(sim, q);
  assert.deepEqual(snapshot(sim, sim.state()), result.entry, "Approach did not replay");
  for (let i = 0; i < turn.length; ++i) {
    step(sim, turn[i]);
    if (i + 1 === 5 * HZ) assert.deepEqual(snapshot(sim, sim.state()), result.heldEnd, "Hold did not replay");
  }
  assert.deepEqual(snapshot(sim, sim.state()), result.end, "End state did not replay");
}

// Seek the same steady lateral acceleration as the reference on the locally
// rising angle curve. Probe real quantized commands, never extrapolate past a
// peak. Report the residual and rejected trials alongside the selected command.
export function matchSteering(sim, run, angle, target, initial) {
  const sign = Math.sign(angle), base = Math.abs(steerQ(angle));
  const roadDeg = q => q * CAR.steeringLockDeg / 32767;
  const trials = [];
  let best;
  function sample(q, trial = trace(sim, run, sign * roadDeg(q))) {
    const { g, kmh, reasons } = trial.result.held;
    const point = { q, g, kmh, reasons };
    trials.push(point);
    if (!reasons.length && (!best || Math.abs(g - target.g) < Math.abs(best.g - target.g))) {
      best = { q, g, kmh, trial };
    }
    return point;
  }
  const center = sample(base, initial);
  if (!target.reasons.length && !center.reasons.length && Math.abs(center.g - target.g) > .002) {
    const raise = center.g < target.g;
    for (const radius of [.125, .25]) {
      const edge = sample(Math.min(32767, Math.max(1, Math.round(base * (1 + (raise ? radius : -radius))))));
      if (edge.reasons.length) break;
      let low = raise ? center : edge, high = raise ? edge : center;
      if (!(low.g <= target.g && target.g <= high.g)) continue;
      for (let i = 0; i < 10 && high.q - low.q > 1 && Math.abs(best.g - target.g) > .002; ++i) {
        const p = sample(Math.round((low.q + high.q) / 2));
        if (p.reasons.length) break;
        if (p.g < target.g) low = p;
        else high = p;
      }
      break;
    }
  }
  const accepted = !target.reasons.length && !!best && Math.abs(best.g - target.g) <= .003 &&
    Math.abs(best.kmh - target.kmh) <= .05;
  if (accepted) verify(sim, run, best.trial);
  return {
    accepted, targetG: target.g, trials,
    deltaRoadDeg: accepted ? roadDeg(best.q - base) : null,
    residualG: accepted ? best.g - target.g : null, kmh: accepted ? best.kmh : null,
    steerQ: accepted ? sign * best.q : null, inputSha256: accepted ? best.trial.result.inputSha256 : null,
  };
}

// Targets are on the rising part of the stock angle sweep. Reserve intermediate
// speeds for a check away from the three speeds used to choose the angles.
export const cases = [
  [100, 4, 3.5], [160, 2.5, 2], [220, 2, 1.5],
  [130, 3, 2.5], [190, 2.25, 1.75],
];

export function paired(cars, run, angle, phase, match = false) {
  const rows = [];
  const ref = trace(cars[0].sim, run, angle, phase);
  assert.deepEqual(ref.result.entry, run.entry, "Stock launch changed");
  for (const { name, sim, detents } of cars) {
    const fixed = name === "stock" ? ref : trace(sim, run, angle, phase, ref.turn);
    assert.equal(fixed.result.inputSha256, ref.result.inputSha256);
    verify(sim, run, fixed);
    rows.push({ name, mode: "fixed", ...fixed.result });
    if (name === "stock") continue;
    const trimmed = trace(sim, run, angle, phase);
    assert.deepEqual(trimmed.result.entry, fixed.result.entry);
    verify(sim, run, trimmed);
    const steering = match ? matchSteering(sim, run, angle, ref.result.held, trimmed) : undefined;
    if (detents) {
      assert.equal(sim.e.sim_set_practice_balance(0, 0), 0, "Practice selector accepted a mid-run change");
      // Reset the just-driven instance without applying any detents. It must
      // replay the original car's inputs and match all three stock snapshots.
      verify(sim, run, ref, true);
    }
    rows.push({ name, mode: "trimmed", ...trimmed.result, steering });
  }
  return { wet: run.wet, kmh: run.kmh, angle, steerQ: steerQ(angle), phase, rows };
}

// The same input tape must replay on each detent and again on stock
// after a reset. paired() performs those comparisons on actual WASM.
// Use trimmed speed for a held turn and the fixed tape on lift-off.
export function checkBalance(report, exits) {
  const { kernel, tests, neutralReplays } = report;
  const phases = exits ? ["power", "coast"] : ["hold"];
  const names = exits ? ["coast12", "coast32"] : ["arb32", "arb40"];
  assert.equal(report.hz, 400);
  assert.deepEqual(kernel.map(k => k.name), ["stock", ...names]);
  assert.equal(kernel[1].sha256, kernel[2].sha256);
  assert.notEqual(kernel[0].sha256, kernel[1].sha256);
  const pending = new Set();
  for (const [kmh, dry, rain] of cases) for (const wet of [false, true]) {
    for (const phase of phases) for (const sign of [-1, 1]) {
      pending.add([kmh, wet, phase, sign * (wet ? rain : dry)].join("/"));
    }
  }
  assert.equal(tests.length, 20 * phases.length);
  assert.equal(neutralReplays, 2 * tests.length);
  for (const { kmh, wet, phase, angle, rows } of tests) {
    const id = [kmh, wet, phase, angle].join("/");
    assert(pending.delete(id), "Unexpected or duplicate fixture " + id);
    assert.equal(rows.length, 5, id);
    const [base] = rows;
    assert.equal(base.name, "stock", id);
    for (const row of rows) {
      assert.deepEqual(row.held.reasons, [], id + " " + row.name);
      if (row.mode === "fixed") assert.equal(row.inputSha256, base.inputSha256, id);
    }
    for (const [i, name] of names.entries()) {
      const fixed = rows.find(r => r.name === name && r.mode === "fixed");
      const trimmed = rows.find(r => r.name === name && r.mode === "trimmed");
      assert(fixed && trimmed, id + " " + name);
      if (phase === "power") continue;
      const delta = exits ? fixed.response.yawDegSec - base.response.yawDegSec : trimmed.held.g - base.held.g;
      assert(Number.isFinite(delta) && (i ? delta < 0 : delta > 0), id + " " + name + " response reversed or absent");
      if (exits) continue;
      const s = trimmed.steering;
      assert(s?.accepted && Number.isFinite(s.residualG) && Math.abs(s.residualG) <= .003 &&
        Math.abs(s.kmh - base.held.kmh) <= .05, id + " " + name + " failed to match speed and load");
    }
  }
  assert.equal(pending.size, 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, ...args] = process.argv.slice(2);
  assert(out && out.endsWith(".json"), "Choose a fresh .json report path");
  const practice = args.includes("--practice"), match = args.includes("--match"), extended = args.includes("--exits");
  assert(!(extended && match), "Choose either --match or --exits");
  const inputs = args.filter(arg => !["--match", "--exits", "--practice"].includes(arg));
  const cars = await kernels(inputs, practice ? (extended ? "coast" : "roll") : null), tests = [];
  for (const [kmh, dry, rain] of cases) for (const wet of [false, true]) {
    const run = approach(cars[0].sim, wet, kmh);
    for (const sign of [1, -1]) for (const phase of extended ? ["power", "coast"] : ["hold"]) {
      tests.push(paired(cars, run, sign * (wet ? rain : dry), phase, match));
    }
  }
  const report = {
    hz: HZ, kernel: cars.map(({ name, sha256, detents }) => ({ name, sha256, detents })),
    neutralReplays: practice ? tests.length * 2 : undefined,
    fixture: digest(track), harness: digest(readFileSync(new URL(import.meta.url))), tests,
  };
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  if (practice && !inputs.length && (match || extended)) checkBalance(report, extended);
  const rows = tests.flatMap(t => t.rows);
  console.log(tests.length, "tests,", rows.length, "verified replays,",
    rows.filter(r => r.held.reasons.length).length, "holds outside tolerance");
  if (match) console.log(rows.filter(r => r.steering?.accepted).length, "verified steering matches of",
    rows.filter(r => r.steering).length, "candidates");
  for (const { name, detents } of cars) if (detents) {
    const deltas = tests.filter(t => t.phase !== "power").map(t => {
      const ref = t.rows[0], row = t.rows.find(r => r.name === name && r.mode === (extended ? "fixed" : "trimmed"));
      return extended ? row.response.yawDegSec - ref.response.yawDegSec : row.held.g - ref.held.g;
    });
    const count = deltas.filter(v => v * (detents.roll || detents.coast) < 0).length;
    console.log(name, "mean change", mean(deltas).toFixed(4), extended ? "deg/s on lift" : "g held",
      count + "/" + deltas.length, "in the expected direction");
  }
}
