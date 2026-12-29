#!/usr/bin/env node
// From the repository root: node tools/aero-loads.mjs new-report.json
// Reports public chassis and tyre telemetry. Force-point work is not in this ABI.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { CAR_HALF_L, carContact } from "../worker/public/js/rival-dynamics.js";
import { COMPOUND, FLAG, PART_FLAG, Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { straightOval } from "./straight-oval.mjs";

const digest = b => createHash("sha256").update(b).digest("hex");
const length = 4500, summit = -450, grade = .114;
const degrees = x => Math.asin(Math.max(-1, Math.min(1, x))) * 180 / Math.PI;

// Change only the first straight of the TRK1 v2 test oval. Cosine height
// and its slope give a continuous tangent at both ends. Equal maximum
// grades can hide very different vertical curvature and axle loads.
export function crestRoad(span) {
  assert([0, 35, 100, 400].includes(span));
  const bytes = straightOval(length);
  if (!span) return bytes;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < length / 2.5; ++i) {
    const row = 28 + 40 * i, z = v.getFloat32(row + 8, true) - summit;
    if (Math.abs(z) > span) continue;
    const a = Math.PI * z / span, slope = -grade * Math.sin(a), scale = 1 / Math.hypot(1, slope);
    v.setFloat32(row + 4, grade * span * (1 + Math.cos(a)) / Math.PI, true);
    v.setFloat32(row + 16, scale, true);          // up Y
    v.setFloat32(row + 20, -slope * scale, true); // up Z
    v.setFloat32(row + 28, slope * scale, true);  // forward Y
    v.setFloat32(row + 32, scale, true);          // forward Z
  }
  return bytes;
}

// Relative to the body, in still air. Positive as air sees the underside.
// A car climbing a uniform slope with its nose on that slope reads zero.
export function incidenceDeg({ quat: [x, y, z, w], linVel: [vx, vy, vz] }) {
  const speed = Math.hypot(vx, vy, vz);
  if (!(speed > 0)) return null;
  return degrees(-(2 * (x*y - z*w) * vx + (1 - 2 * (x*x + z*z)) * vy + 2 * (y*z + x*w) * vz) / speed);
}

// Record one straight standing start per surface, then use the same
// quantized pedals and shifts independently of subsequent speed or damage.
async function controls(make, wet) {
  const sim = await make();
  load(sim, crestRoad(0), wet);
  const tape = [];
  let at, wait = 0, gas = .2, state = sim.state();
  while (state.pos[2] < summit + 380) {
    assert(tape.length < 65 * HZ, "Insufficient progress on the flat control");
    if (state.pos[2] > summit - 800) at ??= tape.length;
    let flags = 0;
    if (--wait <= 0) {
      if (sim.rpm() > 6950 && sim.gear() < 8) { flags = FLAG.SHIFT_UP; wait = 60; }
      else if (sim.rpm() < 4300 && sim.gear() > 1) { flags = FLAG.SHIFT_DOWN; wait = 70; }
    }
    const spin = Math.max(state.wheels[2].slipRatio, state.wheels[3].slipRatio);
    gas = state.speed > 40 ? 1 : Math.max(.2, Math.min(1, gas + (spin > .1 ? -.02 : .006)));
    const pedal = Math.round(gas * 65535);
    tape.push([pedal, flags]);
    sim.step(0, pedal, 0, flags);
    state = sim.state();
  }
  assert(at > 0 && at + 6 * HZ < tape.length);
  return { wet, tape, at, final: stamp(sim) };
}

const stamp = sim => sim.stateHash().toString(16).padStart(16, "0");
function load(sim, bytes, wet) {
  sim.loadTrack(bytes, wet);
  sim.setSetup(STOCK);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(0);
}

// Stage a single closing contact. The rival has the player's heading
// and a small lateral offset. Use the race manifold to get the actual
// point of application and impulse, then let the driver continue alone.
function contact(sim, state, hit, offset) {
  const [x, y, z] = state.pos, [a, b, c, d] = state.quat;
  const yaw = Math.atan2(2 * (a*c + d*b), 1 - 2 * (a*a + b*b));
  const u = Math.sin(yaw), v = Math.cos(yaw), sign = hit === "nose" ? 1 : -1;
  const gap = sign * (2 * CAR_HALF_L - .005), speed = 7 * sign;
  const player = { pos: [x, y - .45, z], vel: state.linVel, yaw, yawRate: state.angVel[1] };
  const rival = { yaw, yawRate: 0, pos: [x + u*gap + v*offset, y - .45, z + v*gap - u*offset],
    vel: [state.linVel[0] - u*speed, 0, state.linVel[2] - v*speed] };
  const h = {};
  assert(carContact(player, rival, h));
  sim.applyCarContact(h.x, y, h.z, h.jx / h.impulse, 0, h.jz / h.impulse, h.approach, h.impulse, 1);
  return { hitX: sim.impacts()[0].localPos[0], approach: h.approach, impulse: h.impulse,
    toeRad: sim.damage(hit === "nose" ? 2 : 3), wheelDamage: [0, 1, 2, 3].map(i => sim.wheelDamage(i)) };
}

async function run(make, { wet, tape, at }, { span = 0, hit, offset, service, tow, drs }) {
  const road = crestRoad(span), sim = await make();
  load(sim, road, wet);
  // Limit damage pairs to six seconds. There is no steering correction.
  const ticks = hit ? at + 6 * HZ : tape.length;
  const row = { wet, ticks, at, road: digest(road), span, curvature: span && Math.PI * grade / span,
    lowLoadTicks: 0, noContactTicks: 0, rearOnlyTicks: 0, longestLowLoad: 0,
    minTotalN: null, maxPitchDeg: null, maxIncidenceDeg: null, highRear: null,
    meanFrontN: 0, meanRearN: 0, firstInvalid: null, firstImpact: null };
  const inputs = createHash("sha256"), bytes = Buffer.alloc(8);
  let free = 0, state = sim.state();
  for (let i = 0; i < ticks; ++i) {
    if (i === at) {
      row.before = stamp(sim);
      if (hit) {
        if (offset !== undefined) row.contact = contact(sim, state, hit, offset);
        else {
          const [x, y, z] = state.pos, nose = hit === "nose", speed = nose ? 16.5 : 13;
          sim.applyCarContact(x, y, z + (nose ? 2 : -2), 0, 0, nose ? -1 : 1, speed, speed * 400, 1);
        }
        row.strikeMask = sim.partFlags();
        if (service) sim.pitRepair();
      }
      if (tow) sim.setDraftFactor(.86, .86);
    }
    const [pedal, shift] = tape[i], flags = shift | (drs && i >= at ? FLAG.DRS : 0);
    bytes.writeUInt16LE(pedal, 2);
    bytes.writeUInt16LE(flags, 6);
    inputs.update(bytes);
    const status = sim.step(0, pedal, 0, flags);
    assert(!(status & STATUS.ERROR));
    if (status & (STATUS.LAP_INVALID | STATUS.LIMITS | STATUS.OFF_TRACK)) row.firstInvalid ??= i + 1;
    if (sim.impacts().length) row.firstImpact ??= i + 1;
    const f = sim.tireLoad(0) + sim.tireLoad(1), r = sim.tireLoad(2) + sim.tireLoad(3);
    assert(Number.isFinite(f + r) && f >= 0 && r >= 0);
    if (i >= at + 5 * HZ && i < at + 6 * HZ) {
      row.meanFrontN += f / HZ;
      row.meanRearN += r / HZ;
    }
    // Forces use the incoming pose. Loads are the last tyre substep.
    if (state.speed >= 20) {
      const [x, y, z, w] = state.quat;
      const flow = incidenceDeg(state), pitch = degrees(2 * (y*z - x*w));
      assert(Number.isFinite(flow) && Number.isFinite(pitch));
      row.maxPitchDeg = Math.max(row.maxPitchDeg ?? -90, pitch);
      row.maxIncidenceDeg = Math.max(row.maxIncidenceDeg ?? -90, flow);
      row.minTotalN = Math.min(row.minTotalN ?? Infinity, f + r);
      if (state.pos[2] >= summit) row.crossing ??= { tick: i + 1, speed: state.speed, f, r };
      if (f <= 60 && r <= 60) {
        row.lowLoadTicks++;
        row.longestLowLoad = Math.max(row.longestLowLoad, ++free);
      } else free = 0;
      if (!(sim.wheelContact(0) || sim.wheelContact(1) || sim.wheelContact(2) || sim.wheelContact(3))) row.noContactTicks++;
      if (f <= 60 && r > 60) {
        row.rearOnlyTicks++;
        if (!row.highRear || flow > row.highRear.flow)
          row.highRear = { tick: i + 1, flow, pitch, speed: state.speed, f, r };
      }
    }
    state = sim.state();
    if (hit && i + 1 === at + HZ) row.x1 = state.pos[0];
    if (hit && i + 1 === at + 2 * HZ) row.x2 = state.pos[0];
    if (i + 1 === at + 6 * HZ) row.six = { speed: state.speed, x: state.pos[0], drs: sim.drsOpen() };
  }
  return { ...row, inputs: inputs.digest("hex"), parts: sim.partFlags(), final: stamp(sim) };
}

export async function measureLoads(make) {
  const dry = await controls(make, false), wet = await controls(make, true);
  const rows = {};
  const cases = {
    flat: {}, tow: { tow: true }, drs: { drs: true }, combined: { tow: true, drs: true },
    hill: { span: 400 }, hillTow: { span: 400, tow: true, drs: true },
    nose: { hit: "nose" }, noseService: { hit: "nose", service: true },
    rear: { hit: "rear" }, rearService: { hit: "rear", service: true },
    noseLeft: { hit: "nose", offset: .0002 }, noseRight: { hit: "nose", offset: -.0002 },
    rearLeft: { hit: "rear", offset: .0002 }, rearRight: { hit: "rear", offset: -.0002 },
    wetFlat: {}, wetHill: { span: 400 }, wetRequest: { span: 400, tow: true, drs: true },
    stress35: { span: 35 }, stress100: { span: 100 }, stress100Tow: { span: 100, tow: true, drs: true },
  };
  for (const [key, options] of Object.entries(cases)) {
    const control = key.startsWith("wet") ? wet : dry;
    rows[key] = { ...options, ...await run(make, control, options) };
  }
  assert.equal(rows.flat.final, dry.final);
  assert.equal(rows.wetFlat.final, wet.final);
  return rows;
}

export function validateLoads(rows) {
  for (const [key, r] of Object.entries(rows)) {
    // Deliberately out-of-envelope profiles are observations. Do not
    // require a future solver to reproduce today's jump or rollover.
    if (key.startsWith("stress")) continue;
    assert.equal(r.firstImpact, null, key);
    assert.equal(r.firstInvalid, null, key);
    if (r.hit) continue;
    assert(r.crossing && r.crossing.speed > 70 && r.minTotalN > 0, key);
    assert.equal(r.lowLoadTicks, 0, key);
    assert.equal(r.noContactTicks, 0, key);
    assert.equal(r.parts, 0, key);
    assert.equal(r.six.drs, r.drs && !r.wet ? 1 : 0, key);
  }
  for (const [level, hill] of [[rows.flat, rows.hill], [rows.wetFlat, rows.wetHill], [rows.combined, rows.hillTow]]) {
    assert.equal(level.inputs, hill.inputs);
    assert(hill.maxPitchDeg > 5 && hill.maxIncidenceDeg < 4);
    assert(hill.crossing.f + hill.crossing.r < level.crossing.f + level.crossing.r);
  }
  assert.equal(rows.flat.inputs, rows.tow.inputs);
  assert.equal(rows.drs.inputs, rows.combined.inputs);
  assert(rows.tow.six.speed > rows.flat.six.speed);
  assert(rows.combined.six.speed > rows.drs.six.speed);
  assert(rows.drs.six.speed > rows.flat.six.speed);
  for (const [hit, load, mask] of [["nose", "meanFrontN", PART_FLAG.FRONT_WING_L | PART_FLAG.FRONT_WING_R],
    ["rear", "meanRearN", PART_FLAG.REAR_WING]]) {
    const lost = rows[hit], fixed = rows[hit + "Service"];
    assert.equal(lost.before, fixed.before);
    assert.equal(lost.inputs, fixed.inputs);
    assert.equal(lost.strikeMask, fixed.strikeMask);
    assert.equal(lost.parts & mask, mask);
    assert.equal(fixed.parts, 0);
    assert(lost[load] < fixed[load]);
    const left = rows[hit + "Left"], right = rows[hit + "Right"];
    assert.equal(left.before, right.before);
    assert.equal(left.inputs, right.inputs);
    assert(Math.abs(left.contact.impulse - right.contact.impulse) < .01);
    assert.deepEqual(left.contact.wheelDamage, right.contact.wheelDamage);
    for (const r of [left, right]) {
      assert.equal(r.parts, 0);
      const [fr, fl, rr, rl] = r.contact.wheelDamage;
      // A centred nose strike can damage both fronts equally. The
      // rear control isolates axle toe with all four wheels undamaged.
      assert.equal(fr, fl);
      assert.equal(rr, 0);
      assert.equal(rl, 0);
      if (hit === "rear") assert.equal(fr, 0);
      assert(Math.abs(r.contact.approach - 7) < .001);
      assert(Math.abs(r.contact.hitX - r.offset / 2) < .00005);
      assert(Number.isFinite(r.x1) && Number.isFinite(r.x2));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  assert(file && process.argv.length === 3, "Expected a new JSON output file");
  const bytes = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
  assert.equal(digest(bytes), KERNEL);
  const module = await WebAssembly.compile(bytes);
  const rows = await measureLoads(() => Sim.instantiate(module));
  writeFileSync(file, JSON.stringify({ kernel: KERNEL, hz: HZ, grade, rows }, null, 2) + "\n", { flag: "wx" });
  validateLoads(rows);
  for (const key of ["nose", "rear"]) {
    const left = rows[key + "Left"], right = rows[key + "Right"];
    console.log(key, "trajectory separation (m) at 1 s and 2 s", Math.abs(left.x1 - right.x1), Math.abs(left.x2 - right.x2));
  }
  console.log("Control checks passed. Review near-centre contacts and synthetic stress cases separately in", file);
}
