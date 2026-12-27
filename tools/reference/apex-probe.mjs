// Local, deterministic, open-loop manoeuvres in the production Apex WASM.
// No driver aids, device, display, network, writes or commercial telemetry.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CAR, KERNEL } from "../../worker/public/js/car-data.js";
import { STOCK } from "../../worker/public/js/car-setup.js";
import { COMPOUND, FLAG, Sim, STATUS, TICK_RATE as HZ } from "../../worker/public/js/sim.js";
import { flatOval } from "../car_table.mjs";
import { checkApproach } from "./library.mjs";
import { brakeWindow, observe } from "./windows.mjs";

const G = 9.81, DEG = 180 / Math.PI, LOCK = CAR.steeringLockDeg, RATIO = 11.4;
const PRE = HZ / 5, HALF = HZ / 2, MAX_TICKS = 70 * HZ;
const CORNERS = [1, 0, 3, 2]; // SimStateV1 FR FL RR RL -> FL FR RL RR
const compiledHashes = new WeakMap();
const sha = data => createHash("sha256").update(data).digest("hex");
const stateHash = sim => sim.stateHash().toString(16).padStart(16, "0");
const clamp = x => Math.max(0, Math.min(1, x));
// Centre first to preserve the exact value of a constant wheel-angle trace.
const mean = a => a[0] + a.reduce((sum, x) => sum + (x - a[0]), 0) / a.length;
const span = a => Math.max(...a) - Math.min(...a);
const absMax = a => Math.max(...a.map(Math.abs));
const bounded = (x, lo, hi, name) => {
  assert(Number.isFinite(x) && x >= lo && x <= hi, name + " must be in [" + lo + ", " + hi + "]");
  return x;
};

export const DEFAULT_SCENARIOS = Object.freeze([
  ...[100, 150].flatMap(entryKmh => [1, -1].map(sign => ({
    id: "steer-" + entryKmh + (sign > 0 ? "-left" : "-right"), kind: "steer",
    entryKmh, roadWheelDeg: 2 * sign, rampS: .1, durationS: 1.5, throttle01: 0,
  }))),
  ...[.4, .7].map(brake01 => ({
    id: brake01 === .4 ? "brake-180-80-040" : "brake-180-80-070", kind: "brake",
    entryKmh: 180, exitKmh: 80, brake01, rampS: .1,
  })),
  { id: "bump-100-20mm", kind: "bump", entryKmh: 100 },
].map(Object.freeze));

const UNITS = {
  entryKmh: "km/h", endKmh: "km/h", durationS: "s", roadWheelMeanDeg: "deg",
  roadWheelMinDeg: "deg", roadWheelMaxDeg: "deg", yawMeanDegS: "deg/s",
  leftMeanG: "g", leftPeak200msG: "g", ffbMeanNm: "Nm", ffbPeakAbsNm: "Nm",
  verticalPeakAbsG: "g", verticalP2pG: "g", compressionRiseMm: "mm", compressionP2pMm: "mm",
  distanceM: "m", timeS: "s", decelMeanG: "g", decelPeak200msG: "g",
  compressionResidual500msMm: "mm", verticalRms500msG: "g", positiveLoadImpulseNs: "N s",
};

function scenario(raw) {
  assert(raw && typeof raw === "object" && !Array.isArray(raw), "Expected a scenario");
  const { id, kind, entryKmh } = raw;
  assert(typeof id === "string" && /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(id), "Invalid case id");
  assert(["steer", "brake", "bump"].includes(kind), "Unknown manoeuvre");
  const allowed = ["id", "kind", "entryKmh"];
  if (kind === "steer") allowed.push("roadWheelDeg", "throttle01", "durationS", "rampS");
  if (kind === "brake") allowed.push("brake01", "exitKmh", "rampS", "approach");
  checkApproach(raw);
  for (const key of Object.keys(raw)) assert(allowed.includes(key), "Unsupported input " + key + " for " + kind);
  const input = { id, kind, entryKmh };
  if (kind === "bump") {
    bounded(entryKmh, 70, 150, "entryKmh");
    return input;
  }
  bounded(entryKmh, 50, 220, "entryKmh");
  input.rampS = bounded(raw.rampS ?? .1, 0, 1, "rampS");
  if (kind === "steer") {
    input.roadWheelDeg = bounded(raw.roadWheelDeg, -6, 6, "roadWheelDeg");
    input.throttle01 = bounded(raw.throttle01 ?? 0, 0, 1, "throttle01");
    input.durationS = bounded(raw.durationS ?? 1.5, .75, 3, "durationS");
    assert(input.durationS >= input.rampS + .5, "Need at least 0.5 s after the steering ramp");
  } else {
    input.exitKmh = bounded(raw.exitKmh ?? 80, 30, entryKmh - 25, "exitKmh");
    input.brake01 = bounded(raw.brake01, .1, 1, "brake01");
    if (raw.approach) input.approach = raw.approach;
  }
  return input;
}

// The TRK1 v2 corridor is level and very wide. It retains production road
// texture, the shallow crown, and five-point tyre contact. The optional v1
// proxy is smoother but also uses the older single-point contact path.
function fixture(surface, raised) {
  const bytes = flatOval(3000, 500, 1600);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(dv.getUint16(4, true), 2);
  assert.equal(dv.getUint32(bytes.length - 4, true), 0, "Fixture cannot have props");
  const spawn = dv.getUint32(bytes.length - 16, true), peak = spawn + 120; // 300 m later
  const at = i => 28 + 40 * i;
  const peakZ = dv.getFloat32(at(peak) + 8, true);
  if (raised) {
    // One control point above the same straight, with centred finite-difference
    // tangent/up frames. Height extends 5 m either side, frame tilt 7.5 m.
    // An axle-wide 20 mm displacement proxy, distinct from a measured kerb.
    dv.setFloat32(at(peak) + 4, .020, true);
    for (const sign of [-1, 1]) {
      const o = at(peak + sign), slope = -sign * .020 / 5, scale = 1 / Math.hypot(1, slope);
      dv.setFloat32(o + 16, scale, true);
      dv.setFloat32(o + 20, -slope * scale, true);
      dv.setFloat32(o + 28, slope * scale, true);
      dv.setFloat32(o + 32, scale, true);
    }
  }
  if (surface === "smooth-v1") dv.setUint16(4, 1, true);
  const data = surface === "smooth-v1" ? bytes.subarray(0, -4) : bytes;
  return { data, peakZ, hash: sha(data) };
}

// Project world velocity differences onto the current chassis axes. No
// gravity term or display clamp. Positive yaw rotates the nose to the left.
function point(sim, a, b, command) {
  const [x, y, z, w] = b.quat;
  const left = [1 - 2 * (y*y + z*z), 2 * (x*y + z*w), 2 * (x*z - y*w)];
  const up = [2 * (x*y - z*w), 1 - 2 * (x*x + z*z), 2 * (y*z + x*w)];
  const fwd = [2 * (x*z + y*w), 2 * (y*z - x*w), 1 - 2 * (x*x + y*y)];
  const dot = (u, v) => u[0]*v[0] + u[1]*v[1] + u[2]*v[2];
  const acc = b.linVel.map((v, i) => (v - a.linVel[i]) * HZ / G);
  const front = b.wheels;
  return {
    speedKmh: speed(b), forwardMps: dot(b.linVel, fwd), leftMps: dot(b.linVel, left),
    forwardG: dot(acc, fwd), leftG: dot(acc, left), verticalG: dot(acc, up),
    yawDegS: dot(b.angVel, up) * DEG, ffbNm: sim.ffbTorque(),
    roadWheelDeg: (front[0].steer + front[1].steer) * .5 * DEG,
    flSteerDeg: front[1].steer * DEG, frSteerDeg: front[0].steer * DEG,
    compressionMm: CORNERS.map(i => front[i].compression * 1000),
    loadN: CORNERS.map(i => sim.tireLoad(i)),
    rearZ: Math.min(front[2].pos[2], front[3].pos[2]),
    commandRoadWheelDeg: command.steer / 32767 * LOCK,
    throttle01: command.gas / 65535, brake01: command.brake / 65535,
  };
}
const speed = s => Math.hypot(s.linVel[0], s.linVel[2]) * 3.6;

// The first 200 ms moving mean with the largest absolute magnitude.
function peak200(series) {
  assert(series.length >= PRE, "Need a complete 200 ms window");
  let best = 0, sum = 0;
  for (let i = 0; i < series.length; i++) {
    sum += series[i];
    if (i >= PRE) sum -= series[i - PRE];
    if (i + 1 >= PRE && Math.abs(sum) > Math.abs(best)) best = sum;
  }
  return best / PRE;
}

// Interpolate downward crossings within ticks and integrate horizontal speed
// piecewise linearly. The crossing-to-crossing result excludes pedal-on lead.
function braking(input, entry, samples) {
  let prev = entry.speedKmh, distance = 0, from, to;
  for (let i = 0; i < samples.length; i++) {
    const next = samples[i].speedKmh;
    const step = u => u * (prev + (next - prev) * u / 2) / (3.6 * HZ);
    const at = kmh => {
      const u = (prev - kmh) / (prev - next);
      return { tick: i + u, distance: distance + step(u) };
    };
    if (!from && prev >= input.entryKmh && next <= input.entryKmh && next < prev) from = at(input.entryKmh);
    if (prev > input.exitKmh && next <= input.exitKmh) to = at(input.exitKmh);
    distance += step(1);
    prev = next;
  }
  assert(from && to && to.tick > from.tick, "Speed crossings missing");
  const timeS = (to.tick - from.tick) / HZ;
  return {
    window: brakeWindow(entry, samples, from.tick, to.tick, HZ),
    distanceM: to.distance - from.distance, timeS,
    decelMeanG: (input.entryKmh - input.exitKmh) / (3.6 * G * timeS),
    decelPeak200msG: peak200(samples.slice(Math.ceil(from.tick), Math.floor(to.tick)).map(p => -p.forwardG)),
  };
}

function summary(input, baseline, samples, road) {
  const entry = baseline.at(-1), end = samples.at(-1);
  const final = samples.slice(-HALF);
  const vertical = samples.map(p => p.verticalG), wheel = samples.map(p => p.roadWheelDeg);
  const comp0 = CORNERS.map((_, i) => mean(baseline.map(p => p.compressionMm[i])));
  const comp = CORNERS.map((_, i) => samples.map(p => p.compressionMm[i] - comp0[i]));
  const metrics = {
    entryKmh: entry.speedKmh, endKmh: end.speedKmh, durationS: samples.length / HZ,
    roadWheelMeanDeg: mean(final.map(p => p.roadWheelDeg)), roadWheelMinDeg: Math.min(...wheel),
    roadWheelMaxDeg: Math.max(...wheel), yawMeanDegS: mean(final.map(p => p.yawDegS)),
    leftMeanG: mean(final.map(p => p.leftG)), leftPeak200msG: peak200(samples.map(p => p.leftG)),
    ffbMeanNm: mean(final.map(p => p.ffbNm)), ffbPeakAbsNm: absMax(samples.map(p => p.ffbNm)),
    verticalPeakAbsG: absMax(vertical), verticalP2pG: span(vertical),
    compressionRiseMm: Math.max(...comp.map(c => Math.max(...c))), compressionP2pMm: Math.max(...comp.map(span)),
  };
  const observation = observe(input, baseline, samples, HZ);
  if (input.kind === "brake") {
    const { window, ...stop } = braking(input, entry, samples);
    Object.assign(metrics, stop);
    Object.assign(observation, window);
  }
  if (input.kind === "bump") {
    // A 100 ms window centred 0.5 s after both rear wheel centres clear
    // the support and the 95 mm longitudinal contact half-length.
    const clear = samples.findIndex(p => p.rearZ >= road.peakZ + 7.595);
    const a = clear + HALF - HZ / 20, b = clear + HALF + HZ / 20;
    assert(clear > 0 && b <= samples.length, "Bump recovery window incomplete");
    metrics.compressionResidual500msMm = absMax(comp.map(c => mean(c.slice(a, b))));
    metrics.verticalRms500msG = Math.sqrt(mean(vertical.slice(a, b).map(g => g*g)));
    // vehicle.c exports only the final substep's tyre spring force. This
    // 400 Hz rectangle sum is an excess contact-load proxy, not crash data.
    const sumLoad = p => p.loadN.reduce((total, f) => total + f, 0);
    const nominal = mean(baseline.map(sumLoad));
    metrics.positiveLoadImpulseNs = samples.slice(0, clear + 1)
      .reduce((total, p) => total + Math.max(0, sumLoad(p) - nominal), 0) / HZ;
  }
  for (const [k, v] of Object.entries(metrics)) assert(Number.isFinite(v) && UNITS[k], "Invalid measurement " + k);
  return { metrics, observation };
}

async function drive(module, road, input, onSample) {
  const sim = await Sim.instantiate(module);
  for (const channel of ["ffb_torque", "tire_load", "tire_temp", "tire_core", "rpm", "gear", "set_compound", "set_wear"]) {
    assert.equal(typeof sim.e["sim_" + channel], "function", "Probe requires sim_" + channel);
  }
  sim.loadTrack(road.data, false);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(false);
  sim.setSetup(STOCK);
  const log = Buffer.alloc(MAX_TICKS * 8), states = createHash("sha256");
  const car = sim.e.sim_state_ptr();
  const third = input.approach === "third-115";
  let s = sim.state(), cooldown = 0;
  function step(steerDeg, throttle, brake, preparation = false) {
    const before = s;
    assert(s.tick < MAX_TICKS, "Timed out during " + input.id);
    const at = s.tick * 8;
    let flags = 0;
    if (preparation && --cooldown <= 0 && sim.gear() < (third ? 3 : 8) &&
        (sim.rpm() > CAR.shiftUpRpm || (third && sim.gear() === 2 && speed(s) > 103))) {
      flags = FLAG.SHIFT_UP;
      cooldown = 60;
    }
    const steer = Math.sign(steerDeg) * Math.round(Math.abs(steerDeg) * 32767 / LOCK);
    const gas = Math.round(throttle * 65535), pedal = Math.round(brake * 65535);
    log.writeInt16LE(steer, at);
    log.writeUInt16LE(gas, at + 2);
    log.writeUInt16LE(pedal, at + 4);
    log.writeUInt16LE(flags, at + 6);
    const status = sim.step(steer, gas, pedal, flags);
    assert(!(status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.LAP_COMPLETE | STATUS.OFF_TRACK | STATUS.LIMITS)),
      "Invalid road sample in " + input.id + " at tick " + before.tick);
    s = sim.state();
    assert(s.tick === before.tick + 1 && Number.isFinite(s.speed));
    states.update(new Uint8Array(sim.e.memory.buffer, car, 200));
    return point(sim, before, s, { steer, gas, brake: pedal });
  }

  // Preparation is closed-loop. The small brake-case margin guarantees a
  // downward crossing of the chosen threshold within the 0.25 km/h band.
  const target = input.entryKmh + (third ? .08 : input.kind === "brake" ? .12 : 0);
  const tolerance = third ? .004 : .08;
  let gas = .4;
  while (speed(s) < target) {
    const slip = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    gas = Math.max(.2, clamp(gas + (slip > .10 ? -.02 : .006)));
    step(0, gas, 0, true);
  }
  let last = speed(s), i = 0;
  const baseline = [];
  gas = .3;
  for (;;) {
    const now = speed(s);
    gas = clamp(gas + (.002 * (target - now) - 1.2 * (now - last)) / 3.6);
    last = now;
    baseline.push(step(0, gas, 0, true));
    if (baseline.length > PRE) baseline.shift();
    i++;
    if (input.kind === "bump") {
      const frontZ = Math.max(s.wheels[0].pos[2], s.wheels[1].pos[2]);
      if (frontZ + 2 * s.speed / HZ >= road.peakZ - 7.595) break;
    } else if (i >= 2 * HZ && Math.abs(speed(s) - target) <= tolerance &&
      baseline.every(p => Math.abs(p.speedKmh - input.entryKmh) <= .25)) break;
    assert(i <= 30 * HZ, "Cannot settle " + input.id + " at " + target + " km/h");
  }
  assert(baseline.length === PRE && baseline.every(p => Math.abs(p.speedKmh - input.entryKmh) <= .25),
    "Unmatched 200 ms entry in " + input.id);
  if (third) assert.equal(sim.gear(), 3, "Failed to settle in third gear");
  const entry = {
    tick: s.tick, stateHash: stateHash(sim), commandSha256: sha(log.subarray(0, s.tick * 8)),
    gear: sim.gear(), rpm: sim.rpm(), throttle01: baseline.at(-1).throttle01,
    speedRangeKmh: [Math.min(...baseline.map(p => p.speedKmh)), Math.max(...baseline.map(p => p.speedKmh))],
    meanForwardG: mean(baseline.map(p => p.forwardG)), meanLeftG: mean(baseline.map(p => p.leftG)),
    compressionMm: CORNERS.map((_, i) => mean(baseline.map(p => p.compressionMm[i]))),
    surfaceC: CORNERS.map(i => sim.tireTemp(i)), coreC: CORNERS.map(i => sim.tireCore(i)),
  };

  // From here the controller never reads speed to choose pedals or steering.
  // No shifts, assistance, boost or DRS. The brake run ends at the exit crossing.
  const samples = [];
  const count = input.kind === "brake" ? 30 * HZ : Math.round((input.durationS ?? 2) * HZ);
  for (let tick = 1; tick <= count; tick++) {
    const ramp = input.rampS ? Math.min(1, tick / (HZ * input.rampS)) : 1;
    const p = step((input.roadWheelDeg ?? 0) * ramp, input.throttle01 ?? 0, (input.brake01 ?? 0) * ramp);
    samples.push(p);
    assert.equal(sim.gear(), entry.gear, "Gear changed during " + input.id);
    if (input.kind === "brake" && p.speedKmh <= input.exitKmh) break;
  }
  const { metrics, observation } = summary(input, baseline, samples, road);
  const lastCommand = samples.at(-1);
  const applied = {
    roadWheelDeg: lastCommand.commandRoadWheelDeg, throttle01: lastCommand.throttle01,
    brake01: lastCommand.brake01, durationS: samples.length / HZ,
  };
  const proof = {
    trackSha256: road.hash, ticks: s.tick, finalHash: stateHash(sim),
    commandSha256: sha(log.subarray(0, s.tick * 8)), statesSha256: states.digest("hex"),
  };
  if (onSample) {
    // Only first repeat, after measurement. Give consumers their own arrays.
    const send = (p, tick) => onSample({ ...p, id: input.id, tick, timeS: tick / HZ,
      compressionMm: p.compressionMm.slice(), loadN: p.loadN.slice() });
    baseline.forEach((p, j) => send(p, j + 1 - PRE));
    samples.forEach((p, j) => send(p, j + 1));
  }
  return { entry, applied, metrics, proof, observation };
}

/**
 * Run with a fresh WASM instance on every repeat. By default the checked-in
 * car must match the generated table. For version comparisons supply local
 * kernelPath or wasmBytes. moduleCache may be a Map shared between calls.
 * onSample receives pre-roll and manoeuvre points from the first run only.
 */
export async function runApexProbe(scenarios = DEFAULT_SCENARIOS, options = {}) {
  const { repeats = 3, kernelPath, wasmBytes, moduleCache, onSample, surface = "stock-v2" } = options;
  assert(Number.isInteger(repeats) && repeats >= 1 && repeats <= 10, "repeats must be 1..10");
  assert(Array.isArray(scenarios) && scenarios.length > 0 && scenarios.length <= 64, "Expected 1..64 cases");
  const cases = scenarios.map(scenario);
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length, "Duplicate case id");
  assert(["stock-v2", "smooth-v1"].includes(surface), "Unknown road surface");
  assert(onSample === undefined || typeof onSample === "function", "Expected onSample function");
  assert(!(wasmBytes && kernelPath), "Supply one kernel source");
  const bytes = wasmBytes ?? readFileSync(kernelPath ?? new URL("../../assets/practice/ar01.wasm", import.meta.url));
  assert(bytes instanceof Uint8Array, "Expected WASM bytes as Uint8Array");
  const kernelSha256 = sha(bytes), published = kernelSha256 === KERNEL;
  if (!kernelPath && !wasmBytes) assert(published, "Published kernel differs from car-data.js");
  if (options.expectedSha256 !== undefined) assert.equal(kernelSha256, options.expectedSha256);
  // A reused cache must never cause a different kernel to inherit this hash.
  let module = moduleCache?.get(kernelSha256);
  if (!module || compiledHashes.get(module) !== kernelSha256) {
    module = new WebAssembly.Module(bytes);
    compiledHashes.set(module, kernelSha256);
    moduleCache?.set(kernelSha256, module);
  }
  const straight = fixture(surface, false);
  const rows = [];
  for (const input of cases) {
    const bump = input.kind === "bump";
    const road = bump ? fixture(surface, true) : straight;
    const result = await drive(module, road, input, onSample);
    const control = bump ? await drive(module, straight, input) : null;
    if (control) {
      assert.equal(control.proof.commandSha256, result.proof.commandSha256, "Bump/control inputs differ");
      assert.equal(control.entry.stateHash, result.entry.stateHash, "Bump/control entry states differ");
    }
    for (let k = 1; k < repeats; k++) {
      assert.deepEqual(await drive(module, road, input), result, input.id + " repeat mismatch");
      if (control) assert.deepEqual(await drive(module, straight, input), control, input.id + " control mismatch");
    }
    const units = Object.fromEntries(Object.keys(result.metrics).map(key => [key, UNITS[key]]));
    const limits = [];
    if (bump) limits.push("Full-width synthetic rise. Excess load is a 400 Hz proxy above the initial mean.");
    if (input.kind === "brake") limits.push("Pedal fraction only. Rear brake torque is capped by the kernel.");
    if (input.kind === "steer") limits.push("Coast or fixed throttle after entry. Final means are transient responses.");
    // The stock central angle × 11.4 is the nominal rim command in docs/FFB.md.
    // This does not infer rim rotation on a different kernel or a different sim.
    if (input.kind === "steer" && published) result.applied.nominalRimDeg = result.applied.roadWheelDeg * RATIO;
    rows.push({
      id: input.id, kind: input.kind, input, ...result, units, limits,
      ...(control ? { flatControl: control } : {}),
    });
  }
  return {
    kernelSha256, trackSha256: straight.hash, hz: HZ, repeats,
    setup: { ...STOCK, compound: "medium", wear: false, wet: false, surface, boost: false, drs: false,
      nominalRoadWheelLockDeg: LOCK, nominalRackRatio: published ? RATIO : null },
    axes: { forward: "+Z", left: "+X", up: "+Y", yaw: "positive left about body up",
      corners: ["FL", "FR", "RL", "RR"], ffb: "signed sim_ffb_torque in Nm before device processing" },
    scenarios: rows,
  };
}
