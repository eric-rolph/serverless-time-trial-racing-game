#!/usr/bin/env node
// node tools/dynamics-benchmark.mjs [--guide] [baseline.wasm [candidate.wasm ...]]
// Quantized, unassisted kernel inputs only. No HID output. This measures
// simulated rim torque, not USB latency, base gain or physical wheel torque.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { Sim, STATUS, TICK_RATE, DT_MS } from "../worker/public/js/sim.js";
import { buildRecording } from "../worker/public/js/replay-job.js";
import { parseTrack } from "../worker/public/js/track.js";
import { CAR } from "../worker/public/js/car-data.js";

const asset = path => fileURLToPath(new URL("../assets/" + path, import.meta.url));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const circuit = name => parseTrack(Uint8Array.from(readFileSync(asset("tracks/" + name + "/track.bin"))).buffer);
const track = circuit("week-902651");
const gp = circuit("gp");
const degrees = 180 / Math.PI;
const toTicks = ms => Math.round(ms / DT_MS);
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const rms = values => Math.sqrt(mean(values.map(x => x * x)));
const maxAbs = values => Math.max(...values.map(Math.abs));
const finalHash = sim => sim.stateHash().toString(16).padStart(16, "0");

// The grid runs along +X. Check both the road and wheel centers so a longer
// launch or stop cannot silently become a grass or first-corner measurement.
function checkStraight(road, meters) {
  assert.equal(road.spawnIndex, 0);
  for (let n = -1; n <= meters / 2.5; n++) {
    const i = n < 0 ? road.S - 1 : n;
    const [x, , z] = road.center[i];
    assert(Math.abs(x - 2.5 * n) < .1 && Math.abs(z) < .01 && road.width[i] >= 10,
      "Expected the original grid straight");
  }
}
checkStraight(track, 150);
checkStraight(gp, 425);

async function launch(module, wet, longRun = false) {
  const sim = await Sim.instantiate(module);
  sim.loadTrack(longRun ? gp.bytes : track.bytes, wet);
  assert.equal(sim.e.sim_state_size(), 200, "Expected SimStateV1");
  for (const name of ["sim_ffb_torque", "sim_tire_load", "sim_tire_fx", "sim_tire_fy", "sim_tire_temp"]) {
    assert.equal(typeof sim.e[name], "function", "Missing " + name);
  }
  let tick = 0;
  function step(roadDegrees, throttle, brake, shift = false) {
    const status = sim.step(Math.round(roadDegrees * 32767 / 30),
      Math.round(throttle * 65535), Math.round(brake * 65535), shift ? 2 : 0);
    assert.equal(status, STATUS.RUNNING, "Invalid session status at tick " + (tick + 1));
    const s = sim.state();
    assert.equal(s.tick, ++tick);
    assert.equal(sim.damage(0), 0, "Chassis damage");
    assert(Number.isFinite(s.speed) && Number.isFinite(sim.ffbTorque()), "Bad speed or torque");
    for (const wheel of s.wheels) {
      const [x, , z] = wheel.pos;
      assert(x > -2.5 && x < (longRun ? 425 : 150) && Math.abs(z) < 4.75, "Wheel left benchmark corridor");
      assert(Number.isFinite(wheel.slipRatio) && Number.isFinite(wheel.slipAngle), "Bad tire slip");
    }
    return s; // Sim.state() alternates two buffers. Save only scalars beyond this tick.
  }
  let s;
  for (let i = 0; i < TICK_RATE; i++) s = step(0, 0, 1);
  const startX = s.pos[0];
  let shiftGear = 0, peakRearSlip = 0;
  const path = [];
  // The 0.8 s speed average lags a quick car by more than 10 km/h.
  while (s.speed * 3.6 < (longRun ? 185 : 80) && s.pos[0] - startX < 405) {
    assert(tick < TICK_RATE * 20, "Could not reach launch target");
    const shift = sim.gear() > shiftGear && sim.gear() < 8 && sim.rpm() >= CAR.shiftUpRpm;
    if (shift) shiftGear = sim.gear();
    s = step(0, 1, 0, shift);
    if (longRun && tick % toTicks(50) === 0) path.push([...s.pos]);
    if (s.speed * 3.6 >= 10) peakRearSlip = Math.max(peakRearSlip, s.wheels[2].slipRatio, s.wheels[3].slipRatio);
  }
  return { sim, step, path, start: {
    elapsedMs: (tick - TICK_RATE) * DT_MS, distanceM: s.pos[0] - startX, kmh: s.speed * 3.6,
    gear: sim.gear(), peakRearSlip, rackNm: sim.ffbTorque(), hash: finalHash(sim),
  }};
}

function brakeTest({ sim, step }, pedal) {
  let s = sim.state();
  const x0 = s.pos[0], speed0 = s.speed, tick0 = s.tick;
  const surface0 = sim.tireTemp(0);
  let frontLockTicks = 0, rearLockTicks = 0, firstLockMs = null;
  const rack = [], slip = [], forceRatios = [];
  while (s.speed * 3.6 > 1) {
    assert(s.tick - tick0 < TICK_RATE * 10, "Failed to stop");
    s = step(0, 0, pedal);
    if (s.speed * 3.6 < 10) continue;
    rack.push(sim.ffbTorque());
    const [fr, fl, rr, rl] = s.wheels.map(wheel => wheel.slipRatio);
    const front = Math.min(fr, fl) <= -.99, rear = Math.min(rr, rl) <= -.99;
    if (front || rear) firstLockMs ??= (s.tick - tick0) * DT_MS;
    if (front) frontLockTicks++;
    if (rear) rearLockTicks++;
    slip.push((fr + fl) / 2);
    forceRatios.push(-(sim.tireFx(0) + sim.tireFx(1)) / (sim.tireLoad(0) + sim.tireLoad(1)));
  }
  const elapsedMs = (s.tick - tick0) * DT_MS;
  return {
    pedal, elapsedMs, distanceM: s.pos[0] - x0, meanDecelG: (speed0 - s.speed) / (elapsedMs * .00981),
    firstLockMs, frontLockMs: frontLockTicks * DT_MS, rearLockMs: rearLockTicks * DT_MS,
    meanFrontSlip: mean(slip), meanFrontBrakingForcePerLoad: mean(forceRatios),
    rackRmsNm: rms(rack), peakAbsRackNm: maxAbs(rack),
    frontRightTemperatureRiseC: sim.tireTemp(0) - surface0, hash: finalHash(sim),
  };
}

function response({ sim, step, start }, commandDeg, brake = 0) {
  // Step on one side for 300 ms, then immediately reverse the command for
  // 300 ms. Positive road steer is left. Positive kernel rack torque is
  // the demand before the browser applies the wheel's restoring polarity.
  const sign = Math.sign(commandDeg);
  const rack = [], fy = [], fx = [], loads = [], angles = [], slips = [], yaw = [];
  for (let i = 0; i < toTicks(600); i++) {
    const s = step(i < toTicks(300) ? commandDeg : -commandDeg, 0, brake);
    rack.push(sim.ffbTorque());
    fy.push(sim.tireFy(0) + sim.tireFy(1));
    fx.push(sim.tireFx(0) + sim.tireFx(1));
    loads.push(sim.tireLoad(0) + sim.tireLoad(1));
    angles.push(.5 * degrees * (s.wheels[0].slipAngle + s.wheels[1].slipAngle));
    slips.push(.5 * (s.wheels[0].slipRatio + s.wheels[1].slipRatio));
    // World Y angular velocity is at offset 48 in SimStateV1.
    const state = new DataView(sim.e.memory.buffer, sim.e.sim_state_ptr(), 200);
    yaw.push(degrees * state.getFloat32(48, true));
  }
  const hold = a => a.slice(toTicks(100), toTicks(300));
  const first = rack.slice(0, toTicks(300));
  const reversed = rack.slice(toTicks(300));
  const peak = Math.max(...first.map(v => sign * (v - start.rackNm)));
  // Measure to the end of each 400 Hz sample. Signed half-rise relative
  // to the initial bias and first-pulse peak, never to a fixed Nm cutoff.
  const delay = (a, test) => {
    const i = a.findIndex(test);
    return i < 0 ? null : (i + 1) * DT_MS;
  };
  const heldRack = hold(rack);
  // Second differences remove linear drift and emphasize tick-scale ripple.
  // This is a signal smoothness metric. A physical wheel loop is absent.
  const ripple = heldRack.slice(2).map((v, i) => v - 2 * heldRack[i + 1] + heldRack[i]);
  return {
    commandDeg, brake,
    signedPeakRackNm: first.reduce((a, b) => Math.abs(a) > Math.abs(b) ? a : b),
    rackHalfRiseMs: peak > 0 ? delay(first, v => sign * (v - start.rackNm) >= .5 * peak) : null,
    rackReversalMs: delay(reversed, v => sign * v < 0),
    heldRackNm: mean(heldRack), heldRackRippleRmsNm: rms(ripple),
    heldYawDegPerS: mean(hold(yaw)), heldFrontSlipDeg: mean(hold(angles)),
    heldFrontSlipRatio: mean(hold(slips)), heldFrontFyN: mean(hold(fy)),
    heldFrontFxN: mean(hold(fx)), heldFrontLoadN: mean(hold(loads)),
    heldFrontLateralForcePerLoad: mean(hold(fy)) / mean(hold(loads)),
    hash: finalHash(sim),
  };
}

async function surface(module, wet) {
  let initial;
  async function measure(fn, ...args) {
    const session = await launch(module, wet);
    initial ??= session.start;
    assert.deepEqual(session.start, initial, "Unmatched launch conditions");
    return fn(session, ...args);
  }
  const braking = [];
  for (const pedal of [.55, 1]) braking.push(await measure(brakeTest, pedal));
  const steering = [];
  for (const [angle, pedal] of [[2, 0], [6, 0], [-6, 0], [14, 0], [6, .4]]) {
    steering.push(await measure(response, angle, pedal));
  }
  for (const sample of steering.filter(s => Math.abs(s.commandDeg) === 6 && !s.brake)) {
    assert(sample.heldRackNm * sample.commandDeg > 0, "Unexpected rack polarity");
    assert(sample.heldYawDegPerS * sample.commandDeg > 0, "Yaw opposed steering");
    assert(sample.rackReversalMs != null, "Rack failed to change sign");
  }
  const gp100To160Seconds = acceleration(await launch(module, wet, true));
  return { launch: initial, gp100To160Seconds, braking, steering };
}

// Same path-derived estimator for the full-throttle run and guide lap.
// 20 Hz samples. +/-8 positions give a centered 0.8 s speed estimate.
function pathSpeeds(path) {
  let length = 0;
  const distance = path.map(([x, y, z], i) => {
    if (i) {
      const prior = path[i - 1];
      length += Math.hypot(x - prior[0], y - prior[1], z - prior[2]);
    }
    return length;
  });
  return distance.slice(16).map((d, i) => (d - distance[i]) / .8);
}

function acceleration({ path }) {
  const kmh = pathSpeeds(path).map(v => 3.6 * v);
  const crossing = target => {
    const i = kmh.findIndex(v => v >= target);
    assert(i > 0, "Missing upward speed crossing at " + target + " km/h");
    return .05 * (i - 1 + (target - kmh[i - 1]) / (kmh[i] - kmh[i - 1]));
  };
  return crossing(160) - crossing(100);
}

// Optional context for lap-trajectory comparisons. The controller aims for
// clean demonstration laps, not maximum pace. Recompute speed from the
// path so the same finite differences apply to logs without speed channels.
async function guideContext(module, wet) {
  const { tape, lapTicks, finalHash } = await buildRecording({
    source: "guide", module, trackBuffer: track.bytes.buffer, practice: true, wet,
  }, () => {}, undefined, true);
  const rack = [], tread = [], path = [];
  for (let tick = 0; tick < lapTicks; tick += toTicks(50)) {
    tape.seek(tick);
    tape.advance(0);
    path.push([...tape.prev.pos]);
    rack.push(Math.abs(tape.ffbTorque()));
    tread.push(Math.max(...[0, 1, 2, 3].map(i => tape.tireTemp(i))));
  }
  const speed = pathSpeeds(path);
  const accel = speed.slice(20).map((v, i) => (v - speed[i]) / 9.81);
  // Resolve the change in horizontal velocity perpendicular to the
  // mid-interval heading. This includes curvature, not banking or gravity.
  const velocity = path.slice(16).map(([x, , z], i) =>
    [(x - path[i][0]) / .8, (z - path[i][2]) / .8]);
  const lateral = [];
  for (let i = 0; i + 20 < velocity.length; i++) {
    const [vx, vz] = velocity[i + 10];
    const dx = velocity[i + 20][0] - velocity[i][0], dz = velocity[i + 20][1] - velocity[i][1];
    if (Math.hypot(vx, vz) > 0) lateral.push(Math.abs(dx * vz - dz * vx) / Math.hypot(vx, vz) / 9.81);
  }
  const percentile = (array, q) => array.sort((a, b) => a - b)[Math.round(q * (array.length - 1))];
  return {
    lapTicks, lapSeconds: lapTicks / TICK_RATE, hash: finalHash.toString(16).padStart(16, "0"),
    maxPathKmh: Math.max(...speed) * 3.6,
    longitudinalP05G: percentile(accel, .05), longitudinalP95G: percentile(accel, .95),
    absLateralP95G: percentile(lateral, .95),
    absRackP95Nm: percentile(rack, .95), maxAbsRackNm: Math.max(...rack),
    maxSurfaceC: Math.max(...tread),
  };
}

const guide = process.argv.includes("--guide");
const paths = process.argv.slice(2).filter(path => path !== "--guide");
if (!paths.length) paths.push(asset("practice/ar01.wasm"));
const builds = [];
for (const path of paths) {
  const bytes = readFileSync(path);
  const module = new WebAssembly.Module(bytes);
  const build = { file: basename(path), sha256: sha256(bytes) };
  for (const wet of [false, true]) {
    const result = await surface(module, wet);
    assert.deepEqual(await surface(module, wet), result, "Repeated dynamics test diverged");
    if (guide) result.guide = await guideContext(module, wet);
    build[wet ? "wet" : "dry"] = result;
  }
  const fullBrake = result => result.braking.find(b => b.pedal === 1).distanceM;
  assert(fullBrake(build.wet) > fullBrake(build.dry), "Expected longer full-brake stop on wet asphalt");
  builds.push(build);
}

console.log(JSON.stringify({
  track: "week-902651", trackSha256: sha256(track.bytes), gpTrackSha256: sha256(gp.bytes),
  tickHz: TICK_RATE, straightRepeats: 2,
  protocol: {
    launch: `1 s brake hold, full throttle to 80 km/h, upshift at ${CAR.shiftUpRpm} rpm. Rear slip peak above 10 km/h.`,
    gp100To160Seconds: "Copper Ridge straight, same launch to 185 km/h or 405 m. Linear crossing times from 20 Hz 3D path speeds averaged over 0.8 s.",
    braking: "Step brake to <= 1 km/h. Horizontal distance. Lock is either tire on axle <= -0.99 slip. Slip, force, rack and lock sampled at >= 10 km/h.",
    steering: "300 ms road-angle step then opposite for 300 ms. Held values average 100–300 ms of first pulse. Brake maintained across both pulses.",
    guide: guide ? "Verified demonstration lap, 20 Hz. 3D path speed over 0.8 s. Acceleration from 1 s speed change and horizontal velocity projected across the mid-interval heading. Nearest-sample quantiles." : undefined,
    rack: "Kernel Nm before device mapping. Half-rise to 50% of first-pulse peak change. Reversal to first opposite sign. Ripple is RMS second difference at 400 Hz.",
  },
  builds,
}, (key, value) => {
  if (typeof value !== "number") return value;
  assert(Number.isFinite(value), "Non-finite metric " + key);
  return Number(value.toFixed(6));
}, 2));
