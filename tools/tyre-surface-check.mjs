#!/usr/bin/env node
// Queue: node tools/tyre-surface-check.mjs new-report.json
// See docs/TYRE-SURFACE-CHECKS.md. Stock, unmodified WASM. This measures
// response to a fixed steering step, not peak friction or a stopping distance.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { parseTrack, smoothedCurvature, surfaceGuide } from "../worker/public/js/track.js";
import { TirePickup } from "../worker/public/js/surface-geometry.js";
import { roadContact, travelSlip } from "../worker/public/js/wheel-contact.js";
import { straightOval } from "./straight-oval.mjs";
import { launch } from "./handling-check.mjs";

const SPEED = 30, HOLD = 4.5 * HZ, RETURN = 7 * HZ;
const WHEELS = ["FR", "FL", "RR", "RL"];
const cases = [
  ["groove", 0], ["outer", 4.5], ["margin", 5.98], ["verge", 7.6],
  ["fromOuter", 4.5, true], ["fromVerge", 7.1, true],
];
const clamp = x => Math.min(1, Math.max(0, x));
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const read = file => readFileSync(new URL(file, import.meta.url));
const stamp = sim => sim.stateHash().toString(16).padStart(16, "0");

// Retain the handling fixture's long straight and launch station. Narrow only
// the TRK1 v2 width field, in metres across both halves of the road.
function fixture() {
  const bytes = straightOval(3000), v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < v.getUint32(16, true); ++i) v.setFloat32(28 + 40 * i + 36, 12, true);
  const track = parseTrack(bytes.buffer), kappa = smoothedCurvature(track);
  assert.equal(track.width[0], 12);
  return { bytes, track, road: { kappa, lineOff: surfaceGuide(track, kappa).lineOff } };
}

// As in Effects.update, the pickup observer sees measured wheel loads and
// contact positions. It never supplies a physics input. Fixed 50 Hz draw clock.
function observe(marks, state, sim, wet) {
  marks.begin(state, 8 / HZ, +wet, false);
  for (let i = 0; i < 4; ++i) {
    const w = state.wheels[i], loaded = roadContact(w, i, sim.tireLoad(i), sim.partFlags());
    const surface = loaded && (marks.coverage?.[i] || marks.map.off[i]) ? sim.tireSurface(i) : null;
    marks.contact(i, loaded, Math.hypot(w.slipAngle * 1.15, travelSlip(state, w)), surface);
  }
}

async function trial(module, road, wet, side, [name, lane, rejoin], clear) {
  const sim = await Sim.instantiate(module);
  let { s } = launch(sim, road.bytes, wet, SPEED * 3.6);
  sim.setWear(1);
  const marks = new TirePickup(road.track, road.road), startTick = s.tick, start = stamp(sim);
  const at = rejoin ? RETURN : HOLD, inputs = new Uint16Array((at + 40) * 2);
  const outer = side > 0 ? 1 : 0;
  let gas = .3, prior = s.speed, flags = 0, grassTicks = 0;
  function step(tick, steer) {
    const command = Math.round(steer * 32767), throttle = Math.round(gas * 65535);
    inputs[2 * tick] = command;
    inputs[2 * tick + 1] = throttle;
    const status = sim.step(command, throttle, 0, 0);
    assert(!(status & STATUS.ERROR), "Simulation error");
    flags |= status;
    s = sim.state();
    assert(Number.isFinite(s.speed) && s.tick === startTick + tick + 1);
    if ((tick + 1) % 8 === 0) observe(marks, s, sim, wet);
  }
  for (let j = 0; j < at; ++j) {
    const t = j / HZ, target = side * lane * smooth((t - 1) / 2) * (1 - smooth((t - 4.5) / 1.8));
    gas = clamp(gas + (SPEED - s.speed) * .002 - (s.speed - prior) * 1.2);
    prior = s.speed;
    const steer = .1 * (target - s.pos[0]) - .04 * s.linVel[0] - .11 * s.angVel[1];
    step(j, Math.min(.18, Math.max(-.18, steer)));
    if (sim.tireSurface(outer) === 2) ++grassTicks;
  }
  // The control removes only the displayed marks at the steering step.
  // Do not pit, teleport, change compound or reset thermal and wear history.
  if (clear) marks.reset();
  const visual = { dirt: [...marks.dirt], rubber: [...marks.tread] };
  const entry = { hash: stamp(sim), speed: s.speed, x: s.pos[0], vx: s.linVel[0],
    yawRate: s.angVel[1], gear: sim.gear(), gas };
  const wheels = WHEELS.map((id, i) => ({
    id, x: s.wheels[i].pos[0], surface: sim.tireSurface(i), treadC: sim.tireTemp(i), coreC: sim.tireCore(i),
    thermal: sim.tireGrip(i), wear: sim.tireWear(i), flat: sim.tireFlat(i),
    minN: Infinity, fx: 0, fy: 0, load: 0, slip: 0, utilization: 0,
  }));
  // Hold the last throttle. Observe the final 40 ms of a 100 ms inward
  // step, before substantial lane travel. Keep each hub and each sign.
  const response = new Float64Array(40 * 4 * 3);
  let maxError = Math.abs(s.speed - SPEED), changed = false;
  for (let j = 0; j < 40; ++j) {
    step(at + j, -.3 * side);
    maxError = Math.max(maxError, Math.abs(s.speed - SPEED));
    for (let i = 0; i < 4; ++i) {
      const w = wheels[i], index = 3 * (4 * j + i);
      const fx = response[index] = sim.tireFx(i), fy = response[index + 1] = sim.tireFy(i);
      const load = response[index + 2] = sim.tireLoad(i);
      if (sim.tireSurface(i) !== w.surface) changed = true;
      w.minN = Math.min(w.minN, load);
      if (j < 24) continue;
      w.fx += fx / 16;
      w.fy += fy / 16;
      w.load += load / 16;
      w.slip += s.wheels[i].slipAngle / 16;
      w.utilization += sim.tireUtilization(i) / 16;
    }
  }
  const front = wheels[outer], ratio = -side * front.fy / front.load;
  const reasons = [];
  const visitsGrass = name === "verge" || name === "fromVerge";
  if (maxError > 1 / 3.6) reasons.push("speed");
  if (changed) reasons.push("surface change");
  if (wheels.some(w => w.minN < 250)) reasons.push("light wheel");
  if (flags & (STATUS.LIMITS | STATUS.LAP_INVALID)) reasons.push("invalid lap");
  if ((flags & STATUS.OFF_TRACK) && !visitsGrass && name !== "margin") reasons.push("unexpected excursion");
  if ((grassTicks > 0) !== visitsGrass) reasons.push("unexpected grass history");
  if (wheels.some((w, i) => w.surface !== (name === "verge" && i % 2 === outer ? 2 : 0))) {
    reasons.push("unexpected surface");
  }
  if (Math.abs(entry.x - (rejoin ? 0 : side * lane)) > .4) reasons.push("lane");
  if (Math.abs(entry.vx) > .5) reasons.push("lateral drift");
  for (const { id, ...signals } of wheels) assert(Object.values(signals).every(Number.isFinite), id + " missing data");
  assert(Number.isFinite(ratio) && response.every(Number.isFinite), "Invalid response");
  const after = { dirt: [...marks.dirt], rubber: [...marks.tread] };
  return { visual, after, physical: { startTick, start, entry, flags, grassTicks, maxError, reasons, ratio, wheels,
    inputHash: hash(inputs), forceHash: hash(response), end: stamp(sim) } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.argv[2], "Supply a new report filename");
  assert.equal(HZ, 400, "Step windows require 400 Hz");
  const files = ["../assets/practice/ar01.wasm", "tyre-surface-check.mjs", "car_table.mjs",
    "handling-check.mjs", "straight-oval.mjs", ...["sim", "track", "surface-geometry", "wheel-contact",
      "acoustics", "car-setup", "car-data", "car-size"].map(f => "../worker/public/js/" + f + ".js")];
  const sources = Object.fromEntries(files.map(f => [f, hash(read(f))]));
  const module = new WebAssembly.Module(read(files[0])), road = fixture(), rows = [];
  const api = new Set(WebAssembly.Module.exports(module).map(e => e.name));
  for (const name of ["sim_set_wear", "sim_set_compound", "sim_tire_wear", "sim_tire_flat", "sim_tire_surface"]) {
    assert(api.has(name), "Missing WASM export " + name);
  }
  for (const wet of [false, true]) for (const spec of cases) for (const side of [-1, 1]) {
    const run = clear => trial(module, road, wet, side, spec, clear);
    const live = await run(false), cleared = await run(true);
    assert.equal(Math.max(...cleared.visual.dirt, ...cleared.visual.rubber), 0, "Pickup control did not clear");
    assert.deepEqual(live.physical, cleared.physical, "Visual control changed the physics");
    const { ratio, reasons } = live.physical;
    const { dirt, rubber } = live.visual, outer = side > 0 ? 1 : 0;
    const expectDirt = ["margin", "verge", "fromVerge"].includes(spec[0]);
    if ((dirt[outer] > 0) !== expectDirt) reasons.push("unexpected dirt");
    if (!wet && ["outer", "fromOuter"].includes(spec[0]) && !rubber[outer]) reasons.push("missing marbles");
    if ((wet || spec[0] === "groove") && rubber.some(Boolean)) reasons.push("unexpected marbles");
    console.log(wet ? "wet" : "dry", spec[0], side, ratio.toFixed(4), reasons.join(",") || "ok");
    rows.push({ wet, name: spec[0], side, ...live.physical, visual: live.visual,
      after: live.after, afterClear: cleared.after });
  }
  assert(files.every(f => hash(read(f)) === sources[f]), "Inputs changed during the check");
  const report = { hz: HZ, drawHz: HZ / 8, targetMps: SPEED, setup: STOCK, compound: "medium",
    wearAfterLaunch: 1, track: hash(road.bytes), sources, cases, repeats: 2, rows };
  writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  if (rows.some(r => r.reasons.length)) process.exitCode = 1;
}
