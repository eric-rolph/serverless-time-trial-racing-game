// Offline stock AR-01. Queue node tools/tyre-history.mjs NEW.json.
// Vary wear during one lock and recovery, then turn at matched speed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildTrackKinematics } from "../worker/public/js/ai-race.js";
import { KERNEL } from "../worker/public/js/car-data.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { Input } from "../worker/public/js/input.js";
import { PedalGuard } from "../worker/public/js/pedal-guard.js";
import { raceWearRate } from "../worker/public/js/rival-pace.js";
import { COMPOUND, Sim, STATUS, TICK_RATE as HZ } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout, packWorldColliders } from "../worker/public/js/world-colliders.js";
import { corpus, verifyTrack } from "./stock-ar01.mjs";
import { straightOval } from "./straight-oval.mjs";

const sha = b => createHash("sha256").update(b).digest("hex");
const read = file => readFileSync(new URL(file, import.meta.url));
const car = read("../assets/practice/ar01.wasm"), road = straightOval();
assert.equal(sha(car), KERNEL);
assert.equal(KERNEL, corpus.kernelSha256);
assert.equal(HZ, 400);
const kernel = new WebAssembly.Module(car);
const corners = ["FR", "FL", "RR", "RL"]; // native wheel slots
const speed = s => Math.hypot(s.linVel[0], s.linVel[2]) * 3.6;

const courses = new Map();
function circuit(name) {
  if (!courses.has(name)) {
    assert(["club", "gp", "rot-916937"].includes(name));
    const bytes = read("../assets/tracks/" + name + "/track.bin"), ref = corpus.layouts[name];
    verifyTrack(bytes, ref);
    const track = parseTrack(Uint8Array.from(bytes).buffer), geom = buildTrackKinematics(track);
    const colliders = buildWorldLayout(track).worldColliders;
    assert.equal(sha(packWorldColliders(colliders)), ref.colliderSha256);
    const rates = { hash: ref.trackSha256, colliders: ref.colliderSha256,
      three: raceWearRate(geom, 3), five: raceWearRate(geom, 5), ten: raceWearRate(geom, 10) };
    courses.set(name, { bytes, colliders, rates });
  }
  return courses.get(name);
}

export const rates = name => circuit(name).rates;

// The kernel puts the flat at spin zero. Keep four whole revolutions,
// cutting at the opposite edge and discarding both partial turns.
function observeRoll(bin, wheel, load) {
  if (wheel.spin < bin.last - Math.PI) {
    if (bin.open) {
      bin.turns.push(bin.open);
      if (bin.turns.length > 4) bin.turns.shift();
    }
    bin.open = { minN: load, maxN: load, troughRad: wheel.spin, ticks: 0 };
  }
  bin.last = wheel.spin;
  const t = bin.open;
  if (!t) return;
  t.ticks++;
  t.maxN = Math.max(t.maxN, load);
  if (load < t.minN) { t.minN = load; t.troughRad = wheel.spin; }
}

export async function history({ wet, service, rate, side = 1, brakeTicks = 200,
  continuous = false, layout = null, liftKmh = 160 }) {
  const venue = layout === null ? null : circuit(layout);
  if (venue) assert(continuous && side === 1 && brakeTicks === 200 && [120, 145].includes(liftKmh));
  else assert.equal(liftKmh, 160);
  assert(typeof wet === "boolean" && typeof service === "boolean" && typeof continuous === "boolean");
  assert([1, -1].includes(side) && [100, 200].includes(brakeTicks));
  assert(Number.isFinite(rate) && rate >= 0 && rate <= 20);
  const sim = await Sim.instantiate(kernel);
  assert.equal(sim.e.sim_state_size(), 200);
  for (const channel of ["tire_core", "tire_temp", "tire_fx", "tire_fy", "tire_grip", "tire_wear", "tire_flat",
    "tire_load", "tire_surface", "wheel_damage", "wheel_omega", "wheel_contact", "brake_temp", "brake_pressure"])
    assert.equal(typeof sim.e["sim_" + channel], "function", channel);
  sim.loadTrack(venue ? venue.bytes : road, wet);
  sim.setSetup(STOCK);
  const compound = continuous && !wet ? COMPOUND.SOFT : COMPOUND.MEDIUM;
  sim.setCompound(compound);
  sim.setWear(continuous ? rate : 0);
  if (service) sim.pitRepair();
  if (venue) assert.equal(sim.registerColliders(venue.colliders), venue.colliders.length);

  const box = Object.assign(Object.create(Input.prototype), {
    sim: () => sim, gearAuto: true, autoCooldown: 0, autoPulseT: 0, autoPulseBits: 0,
  });
  const reader = new PedalGuard(), tel = {};
  const hash = createHash("sha256"), frame = new Float64Array(8 + 11 * 4);
  const wheels = corners.map(id => ({ id, lockTicks: 0, stoppedTicks: 0, saturatedAt: null,
    peakC: 0, minN: Infinity, wear: 0, flat: 0 }));
  let s = sim.state(), tick = 0, brakeAt = Infinity;
  const x = s.pos[0], raw = new Uint8Array(sim.e.memory.buffer, sim.e.sim_state_ptr(), 200);
  function sample() {
    return { tick, kmh: speed(s), gear: sim.gear(), pressure: sim.brakePressure(), yawRadS: s.angVel[1],
      state: sim.stateHash().toString(16), tyres: corners.map((id, i) => ({
        id, treadC: sim.tireTemp(i), coreC: sim.tireCore(i), discC: sim.brakeTemp(i),
        thermal: sim.tireGrip(i), wear: sim.tireWear(i), flat: sim.tireFlat(i), steer: s.wheels[i].steer,
        slip: s.wheels[i].slipRatio, omega: sim.wheelOmega(i), loadN: sim.tireLoad(i),
      })) };
  }
  function step(gas, brake, steer = 0, measure = false) {
    // Only the launch uses automatic upshifts. No acceleration or brake aids.
    let flags = 0;
    if (gas) {
      reader.read(sim, s, tel);
      flags = box.autoShiftBits(1 / HZ, 0, tel.rearLon, tel.speed);
    }
    const status = sim.step(steer, gas, brake, flags);
    s = sim.state();
    tick++;
    assert(tick <= 30 * HZ && tick === s.tick && (status & STATUS.RUNNING), "incomplete run");
    assert(!(status & (STATUS.ERROR | STATUS.OFF_TRACK | STATUS.LIMITS | STATUS.LAP_INVALID | STATUS.LAP_COMPLETE)));
    if (!venue) assert(Math.abs(s.pos[0] - x) < .25);
    assert(!sim.partFlags() && sim.damage(0) === 0 && sim.gear() > 0);
    const kmh = speed(s);
    frame.set([tick, steer, gas, brake, flags, kmh, sim.gear(), sim.brakePressure()]);
    for (let i = 0; i < 4; i++) {
      const w = wheels[i], load = sim.tireLoad(i), slip = s.wheels[i].slipRatio, omega = sim.wheelOmega(i);
      const flat = sim.tireFlat(i), wear = sim.tireWear(i), tread = sim.tireTemp(i), fy = sim.tireFy(i);
      frame.set([load, slip, omega, flat, wear, tread, sim.tireCore(i), sim.brakeTemp(i),
        sim.tireGrip(i), sim.tireFx(i), fy], 8 + 11 * i);
      assert(sim.tireSurface(i) === 0 && sim.wheelDamage(i) === 0);
      assert(wear >= w.wear && wear <= 1 && flat >= w.flat && flat <= 1);
      w.flat = flat;
      w.wear = wear;
      w.peakC = Math.max(w.peakC, tread);
      if (kmh > 18) {
        assert(sim.wheelContact(i) && load > 250, "unloaded " + w.id);
        w.minN = Math.min(w.minN, load);
        if (tick > brakeAt && slip <= -.99) {
          w.lockTicks++;
          if (omega === 0) w.stoppedTicks++;
        }
      }
      if (flat === 1) w.saturatedAt ??= tick - brakeAt;
      if (measure) { w.fy = (w.fy ?? 0) + side * fy / 16; w.fz = (w.fz ?? 0) + load / 16; }
    }
    assert(frame.every(Number.isFinite));
    assert.equal(raw.byteLength, 200);
    hash.update(frame).update(raw);
  }
  const grid = sample();
  while (speed(s) < liftKmh) step(65535, 0);
  for (let j = 0; j < 40; j++) step(0, 0);
  const entry = sample(), approach = hash.copy().digest("hex");
  assert(Math.abs(entry.kmh - liftKmh) < 1 && entry.pressure === 0);
  assert(entry.tyres.every(w => w.flat === 0));
  brakeAt = tick;
  sim.setWear(rate);
  for (let j = 0; j < brakeTicks; j++) step(0, 65535);
  const release = sample();
  assert(release.pressure > .999);
  for (let j = 0; j < 120; j++) step(0, 0);
  const recovery = sample();
  // Only the flat straight has room for a matched-speed steering step.
  const result = { compound, grid, entry, release, recovery, wheels, approach };
  if (!venue) {
    assert(recovery.kmh > 110);
    if (!continuous) sim.setWear(0); // freeze new wear, retain the damage
    const rolling = corners.map(() => ({ turns: [], last: 0 }));
    while (speed(s) > 110) {
      step(0, 0);
      for (let i = 0; i < 4; i++) observeRoll(rolling[i], s.wheels[i], sim.tireLoad(i));
    }
    for (const [i, { turns }] of rolling.entries()) {
      assert(turns.length === 4 && turns.every(t => t.ticks >= 20), "Missing full rotations");
      wheels[i].turns = turns;
      wheels[i].swingN = turns.reduce((sum, t) => sum + t.maxN - t.minN, 0) / turns.length;
    }
    const turn = sample();
    assert(turn.kmh > 109.95 && turn.pressure < 1e-6 && turn.gear === entry.gear);
    assert(turn.tyres.every(t => t.omega > 0 && Math.abs(t.slip) < .04), "Still sliding at steering onset");
    for (let j = 0; j < 40; j++) step(0, 0, side * 32767, j >= 24);
    const end = sample(), front = (wheels[0].fy + wheels[1].fy) / (wheels[0].fz + wheels[1].fz);
    assert(Number.isFinite(front) && front > 0 && side * end.yawRadS > 0);
    Object.assign(result, { turn, end, front });
  }
  sim.pitRepair(); // separate reset check outside the measured run
  for (let i = 0; i < 4; i++) {
    const w = wheels[i], r = recovery.tyres[i];
    if (!continuous) assert(w.flat === r.flat && w.wear === r.wear);
    assert(sim.tireWear(i) === 0 && sim.tireFlat(i) === 0);
    assert(sim.tireTemp(i) === 85 && sim.tireCore(i) === 82 && sim.brakeTemp(i) === 250);
  }
  return { ...result, trace: hash.digest("hex") };
}

function* cases(club, gp, rotation) {
  for (const wet of [false, true]) for (const service of [false, true]) {
    const scope = { wet, service };
    const pulse = { off: 0, short: club.three, club: club.ten, gp: gp.ten };
    const race = { short: club.three, club: club.ten, rotation: rotation.ten };
    for (const continuous of [false, true]) {
      for (const [label, rate] of Object.entries(continuous ? race : pulse)) {
        for (const brakeTicks of continuous ? [200] : [100, 200]) {
          for (const side of [1, -1]) yield { ...scope, label, continuous, rate, brakeTicks, side };
        }
      }
    }
    for (const layout of ["club", "gp"]) for (const liftKmh of [120, 145]) {
      for (const label of ["three", "five", "ten"]) {
        yield { ...scope, layout, liftKmh, label, continuous: true, rate: rates(layout)[label] };
      }
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const out = process.argv[2];
  assert(process.argv.length === 3 && out && !existsSync(out), "Supply a new JSON path");
  const club = rates("club"), gp = rates("gp"), rotation = rates("rot-916937");
  const trials = [], rejects = [], approaches = new Map();
  for (const options of cases(club, gp, rotation)) {
    const { wet, service, continuous, layout, side, label } = options;
    try {
      const row = await history(options);
      assert.deepEqual(await history(options), row);
      if (!continuous) {
        const key = [wet, service].join();
        if (!approaches.has(key)) approaches.set(key, row.approach);
        assert.equal(row.approach, approaches.get(key), "Unmatched approach");
      }
      const prior = trials.at(-1);
      if (side === -1) {
        assert.equal(prior.side, 1);
        assert.deepEqual(row.turn, prior.turn);
        assert(Math.abs(row.front - prior.front) < .01, "Inspect mirrored response");
      }
      if (layout && label === "ten") {
        assert.equal(prior.label, "five");
        assert.equal(row.trace, prior.trace, "Race-length controls diverged");
      }
      trials.push({ ...options, ...row });
    } catch (error) {
      rejects.push({ ...options, reason: error.message.slice(0, 400) });
    }
  }
  writeFileSync(out, JSON.stringify({ kernel: KERNEL, road: sha(road), tool: sha(readFileSync(new URL(import.meta.url))),
    hz: HZ, club, gp, rotation, trials, rejects }) + "\n", { flag: "wx" });
  console.log(trials.length, "repeated pairs,", rejects.length, "rejected");
  assert.equal(rejects.length, 0, "Inspect rejected rows");
}
