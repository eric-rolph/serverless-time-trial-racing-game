#!/usr/bin/env node
// Measures the car in the built physics kernel and writes the result to
// worker/public/js/car-data.js and trackgen/ar01-dry.json, keeping the
// race, driver aids, engine sound and circuit scoring on the same car.
//
//   node tools/car_table.mjs [--wasm physics/out/sim.wasm] [--check]
//
// --check writes nothing: it measures again and exits 1 when the published
// table is more than 2 % off or the circuit and game tables disagree.
// Run without --check after every kernel change.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FLAG, Sim } from "../worker/public/js/sim.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "worker/public/js/car-data.js");
const TRACK_CAR = resolve(ROOT, "trackgen/ar01-dry.json");
const G = 9.81, HZ = 400, STEP = 5; // the tables have one entry every 5 m/s
const LOCK_DEG = 30;                // steering lock at the wheels
const SHIFT_UP_RPM = 6950, SHIFT_DOWN_RPM = 4300;

/** A flat oval, wide enough to hold any speed: straights of `length`, dry or wet. */
export function flatOval(length = 9000, radius = 500, halfWidth = 1600) {
  const ds = 2.5, straight = Math.round(length / ds), arc = Math.round(Math.PI * radius / ds), points = [];
  for (let i = 0; i < straight; i++) points.push([0, i * ds - length / 2, 0, 1]);
  for (let i = 0; i < arc; i++) {
    const a = Math.PI * i / arc;
    points.push([radius - radius * Math.cos(a), length / 2 + radius * Math.sin(a), Math.sin(a), Math.cos(a)]);
  }
  for (let i = 0; i < straight; i++) points.push([2 * radius, length / 2 - i * ds, 0, -1]);
  for (let i = 0; i < arc; i++) {
    const a = Math.PI * i / arc;
    points.push([radius + radius * Math.cos(a), -length / 2 - radius * Math.sin(a), -Math.sin(a), -Math.cos(a)]);
  }
  const gates = 3, land = length + 4 * radius;
  const bytes = new DataView(new ArrayBuffer(28 + 40 * points.length + 4 * gates + 12 * 4 + 12 * 2 + 16));
  let o = 0;
  const u32 = v => { bytes.setUint32(o, v, true); o += 4; };
  const u16 = v => { bytes.setUint16(o, v, true); o += 2; };
  const f32 = (...list) => { for (const v of list) { bytes.setFloat32(o, v, true); o += 4; } };
  u32(0x4b525453); u16(2); u16(gates); u32(1); u32(0); u32(points.length); u32(4); u32(2);
  for (const [x, z, tx, tz] of points) f32(x, 0, z, 0, 1, 0, tx, 0, tz, halfWidth);
  for (let c = 1; c <= gates; c++) u32(Math.floor(c * points.length / (gates + 1)));
  for (const [x, z] of [[-land, -land], [-land, land], [land, land], [land, -land]]) f32(x, -1.35, z);
  for (const i of [0, 1, 2, 0, 2, 3]) u32(i);
  u32(10); f32(0, 0); u32(0);
  return new Uint8Array(bytes.buffer);
}

/** The pad as track version 3 with these feature bits: the header of the surface chunk alone, asphalt everywhere. */
export function asVersion3(v2, features) {
  const v3 = new Uint8Array(v2.length + 16), d = new DataView(v3.buffer);
  v3.set(v2);
  d.setUint16(4, 3, true);
  [0x31465253, 8, 1, features].forEach((v, i) => d.setUint32(v2.length + 4 * i, v, true));
  return v3;
}

/** Feature bits of the car of 2026: controls on the wheel, car, tyre. */
export const CAR_2026 = 1 | 4 | 8;
const OVAL = flatOval(), OVAL_2026 = asVersion3(OVAL, CAR_2026);
let pad = OVAL; // the car that is being measured
const axis = v => Math.round(Math.max(0, Math.min(1, v)) * 65535);
const slip = (s, a, b) => [s.wheels[a].slipRatio, s.wheels[b].slipRatio];

/** Drives one car on the oval: automatic gears, warm tyres, standing start. */
export class TestDriver {
  static async create(module, { wet = false, compound = 1 } = {}) {
    const d = new TestDriver();
    d.sim = await Sim.instantiate(module);
    d.sim.loadTrack(pad, wet);
    d.sim.setCompound(compound);
    for (let i = 0; i < HZ; i++) d.sim.step(0, 0, 65535, 0);
    d.sim.pitRepair();
    d.s = d.sim.state(); d.ticks = 0; d.wait = 0; d.pedal = 0.4; d.locked = 0; d.wet = wet;
    return d;
  }

  step(steer, throttle, brake, flags = 0) {
    if (--this.wait <= 0) {
      const rpm = this.sim.rpm(), gear = this.sim.gear();
      if (rpm > SHIFT_UP_RPM && gear < 8) { flags |= FLAG.SHIFT_UP; this.wait = 60; }
      else if (rpm < SHIFT_DOWN_RPM && gear > 1) { flags |= FLAG.SHIFT_DOWN; this.wait = 70; }
    }
    this.sim.step(Math.round(Math.max(-1, Math.min(1, steer)) * 32767), axis(throttle), axis(brake), flags);
    this.s = this.sim.state();
    this.ticks++;
    return this.s;
  }

  /** Up to `speed` in m/s, easing off when the rear wheels spin. */
  reach(speed) {
    let gas = 1;
    for (let i = 0; i < 90 * HZ && this.s.speed < speed; i++) {
      gas = Math.max(0.2, Math.min(1, gas + (Math.max(...slip(this.s, 2, 3)) > 0.1 ? -0.02 : 0.006)));
      this.step(0, gas, 0);
    }
    return this.s.speed >= speed;
  }

  /** One tick of the best braking a careful foot manages. */
  brakeHard() {
    const locked = Math.min(...slip(this.s, 0, 1), ...slip(this.s, 2, 3));
    // The foot follows the slip at which the tyres stop best, and gives way early
    // when it grows: a wet tyre lets go sooner.
    const move = (locked + (this.wet ? 0.075 : 0.11)) * 0.1 + (locked - this.locked) * 1.5;
    this.locked = locked;
    this.pedal = Math.max(0.05, Math.min(1, this.pedal + Math.max(-0.03, Math.min(0.012, move))));
    return this.step(0, 0, this.pedal);
  }
}

/** Change of speed per second around every multiple of STEP, from a run that `drive` steps.
 *  `pedal`, when given, collects the mean brake pedal of the same steps. */
function curve(driver, drive, from, to, pedal = null) {
  const up = to > from, at = [], crossed = new Map(), sum = [], count = [];
  let last = driver.s.speed;
  for (let i = 0; i < 90 * HZ; i++) {
    drive(driver);
    const v = driver.s.speed, bin = Math.round(v / STEP);
    sum[bin] = (sum[bin] ?? 0) + driver.pedal;
    count[bin] = (count[bin] ?? 0) + 1;
    for (let edge = STEP / 2; edge < 100; edge += STEP) {
      if (!crossed.has(edge) && (up ? last < edge && v >= edge : last > edge && v <= edge)) {
        crossed.set(edge, driver.ticks - (v - edge) / (v - last));
      }
    }
    last = v;
    if (up ? v >= to : v <= to) break;
  }
  for (let v = STEP; v < 100; v += STEP) {
    const a = crossed.get(v - STEP / 2), b = crossed.get(v + STEP / 2);
    if (a !== undefined && b !== undefined) {
      at[v / STEP] = STEP * HZ / Math.abs(b - a);
      if (pedal) pedal[v / STEP] = sum[v / STEP] / count[v / STEP];
    }
  }
  return at;
}

export async function standingStart(module, flags = 0) {
  const d = await TestDriver.create(module), times = {};
  const table = curve(d, x => {
    x.step(0, 1, 0, flags);
    for (const kmh of [100, 200, 250]) if (x.s.speed * 3.6 >= kmh) times[kmh] ??= x.ticks;
  }, 0, 200);
  return { table, topSpeed: d.s.speed, times };
}

export async function stopFrom(module, speed, wet = false) {
  const d = await TestDriver.create(module, { wet });
  if (!d.reach(speed)) return null;
  const z = d.s.pos[2], pedal = [], table = curve(d, x => x.brakeHard(), speed, 0.5, pedal);
  return { table, pedal, metres: d.s.pos[2] - z };
}

async function coastDown(module, speed) {
  const d = await TestDriver.create(module);
  d.reach(speed);
  return curve(d, x => x.step(0, 0, 0), speed, 6);
}

/** Turns the wheel slowly at a held speed until the grip peaks. */
export async function cornerAt(module, speed, wet = false, compound = 1) {
  const d = await TestDriver.create(module, { wet, compound });
  d.reach(speed);
  const heading = [];
  let steer = 0, gas = 0.3, before = d.s.speed, best = { lateral: 0, steer: 0, speed };
  for (let i = 0; i < 14 * HZ; i++) {
    steer += 1.5 / LOCK_DEG / HZ;
    const v = d.s.speed;
    gas = Math.max(0, Math.min(1, gas + (speed - v) * 0.002 - (v - before) * 1.2));
    before = v;
    d.step(steer, gas, 0);
    heading.push(Math.atan2(d.s.linVel[0], d.s.linVel[2]));
    if (heading.length <= 80) continue;
    const turn = heading.at(-1) - heading.at(-81);
    const lateral = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 5 * d.s.speed;
    if (lateral > best.lateral * 1.001) best = { lateral, steer, speed: d.s.speed };
    if (steer > best.steer + 0.12) break;
  }
  return best;
}

const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const fixed = (list, digits = 2) => list.map(v => +(v ?? 0).toFixed(digits));

/** Values at 0, 5, 10 ... m/s from measurements at other speeds; outside them the nearest one holds. */
function onGrid(samples, count) {
  return Array.from({ length: count }, (_, i) => {
    const v = i * STEP, b = samples.findIndex(s => s[0] >= v);
    if (b < 0) return samples.at(-1)[1];
    if (b === 0) return samples[0][1];
    const [x0, y0] = samples[b - 1], [x1, y1] = samples[b];
    return y0 + (v - x0) / (x1 - x0) * (y1 - y0);
  });
}

export async function measure(wasmPath, year = 0) {
  pad = year === 2026 ? OVAL_2026 : OVAL;
  const module = new WebAssembly.Module(readFileSync(wasmPath));
  const rest = await TestDriver.create(module);
  let load = 0;
  for (let i = 0; i < HZ; i++) {
    rest.step(0, 0, 1);
    for (let w = 0; w < 4; w++) load += rest.sim.tireLoad(w) / HZ;
  }

  // Engine turns against wheel turns, past the clutch and well after the last change.
  const gears = [], gearRun = await TestDriver.create(module);
  let turned = 0, engine = 0, last = [0, 0], held = 0;
  for (let i = 0; i < 60 * HZ && gears.length < 8; i++) {
    gearRun.step(0, 1, 0);
    const now = [gearRun.s.wheels[2].spin, gearRun.s.wheels[3].spin];
    if (gearRun.sim.gear() !== gears.length + 1 || gearRun.sim.rpm() < 5000) held = 0;
    else if (++held <= 80) turned = engine = 0;
    else {
      for (const w of [0, 1]) {
        const a = now[w] - last[w];
        turned += Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) / 2;
      }
      engine += gearRun.sim.rpm() * Math.PI / 30 / HZ;
      if (held === 110) { gears.push(engine / turned); held = 0; }
    }
    last = now;
  }

  const start = await standingStart(module);
  const boosted = await standingStart(module, FLAG.BOOST);
  const open = await standingStart(module, FLAG.DRS);
  const top = start.topSpeed, count = Math.floor(top / STEP) + 2;
  // From rest to the first full step.
  start.table[0] = start.table[1];
  // The top speed itself is where the pull ends.
  const pull = table => {
    const samples = [];
    for (let i = 0; i < count; i++) if (table[i] !== undefined) samples.push([i * STEP, table[i]]);
    return samples;
  };
  const accel = pull(start.table);
  accel.push([top, 0]);

  const braking = {}, pedal = {}, lateral = {}, steering = {};
  for (const wet of [false, true]) {
    const name = wet ? "wet" : "dry", grid = [];
    // Several stops, because the foot hunts around the point of locking. The
    // first entry of each holds the time the foot needs to go down.
    const runs = [];
    const feet = [], travel = [];
    for (const from of [79, 78.2, 77.4, 76.6]) {
      const stop = await stopFrom(module, from, wet);
      runs.push(stop.table.slice(0, 15));
      feet.push(stop.pedal);
    }
    for (let i = 1; i < 15; i++) {
      grid.push([i * STEP, runs.length / runs.reduce((sum, t) => sum + 1 / t[i], 0)]);
      travel.push([i * STEP, feet.reduce((sum, t) => sum + t[i], 0) / feet.length]);
    }
    braking[name] = onGrid(grid, count);
    pedal[name] = onGrid(travel, count);
    const corner = [];
    for (let v = 10; v <= 75; v += STEP) corner.push(await cornerAt(module, v, wet));
    lateral[name] = onGrid(corner.map(c => [c.speed, c.lateral]), count);
    // A little before the peak, and never more lock at a higher speed.
    let least = 1;
    steering[name] = onGrid(corner.map(c => [c.speed, c.steer]), count).map((v, i) => (least = Math.min(least, i < 2 ? 1 : v)));
  }
  const coast = await coastDown(module, 78);

  const compounds = [];
  for (const id of [0, 1, 2]) compounds.push((await cornerAt(module, 20, false, id)).lateral);

  return {
    kernel: sha(wasmPath),
    massKg: Math.round(load / G / 5) * 5,
    gears: fixed(gears), topSpeed: +top.toFixed(1),
    zeroTo100: +(start.times[100] / HZ).toFixed(2), zeroTo200: +(start.times[200] / HZ).toFixed(2),
    stop100: +(await stopFrom(module, 100 / 3.6)).metres.toFixed(1), stop200: +(await stopFrom(module, 200 / 3.6)).metres.toFixed(1),
    accel: fixed(onGrid(accel, count).map(v => Math.max(0, v))),
    accelBoost: fixed(onGrid(pull(boosted.table), count).map(v => Math.max(0, v))),
    accelDrs: fixed(onGrid(pull(open.table), count).map(v => Math.max(0, v))),
    coast: fixed(onGrid(pull(coast), count)),
    braking: { dry: fixed(braking.dry), wet: fixed(braking.wet) },
    pedal: { dry: fixed(pedal.dry), wet: fixed(pedal.wet) },
    lateral: { dry: fixed(lateral.dry), wet: fixed(lateral.wet) },
    steering: { dry: fixed(steering.dry, 3), wet: fixed(steering.wet, 3) },
    compounds: compounds.map(v => +(v / compounds[1]).toFixed(3)),
  };
}

// Circuit selection uses the dry, unassisted car of 2026. Keep the generator
// usable with Python alone, without parsing JavaScript at runtime.
function trackSource(kernel, step, vmax, accel, brake, lateral) {
  return JSON.stringify({ kernel, step, vmax, accel, brake, lateral }, null, 2) + "\n";
}

/** One car as it stands in car-data.js. */
const carSource = m => {
  const list = v => `[${v.join(", ")}]`, both = t => `{\n      dry: ${list(t.dry)},\n      wet: ${list(t.wet)},\n    }`;
  return `{
    car: { massKg: ${m.massKg}, weightN: ${Math.round(m.massKg * G)}, wheelRadius: 0.33, gears: ${list(m.gears)}, redlineRpm: 7500, shiftUpRpm: ${SHIFT_UP_RPM}, shiftDownRpm: ${SHIFT_DOWN_RPM},
      topSpeed: ${m.topSpeed}, steeringLockDeg: ${LOCK_DEG}, zeroTo100: ${m.zeroTo100}, zeroTo200: ${m.zeroTo200}, stop100: ${m.stop100}, stop200: ${m.stop200} },
    accel: ${list(m.accel)},
    accelBoost: ${list(m.accelBoost)},
    accelDrs: ${list(m.accelDrs)},
    coast: ${list(m.coast)},
    braking: ${both(m.braking)},
    pedal: ${both(m.pedal)},
    lateral: ${both(m.lateral)},
    steering: ${both(m.steering)},
    compounds: ${list(m.compounds)},
  }`;
};

function source(m, next) {
  return `// Generated by tools/car_table.mjs from the physics kernel: never edit it by hand,
// run \`node tools/car_table.mjs\` after every kernel change.
//
// Every table has one entry per ${STEP} m/s from standstill, in m/s\u00b2 on a flat road with
// warm new tyres. Read them through the functions at the end (no allocation).
//
// There are two cars: the one of circuits in the older formats, and the car of 2026 on circuits of version 3 that
// carry its tyre. sim.js picks one whenever it loads a circuit; everything below then speaks of that car.

/** SHA-256 of the kernel these numbers were measured in. */
export const KERNEL = "${m.kernel}";
export const SPEED_STEP = ${STEP};

const CARS = {
  0: ${carSource(m)},
  2026: ${carSource(next)},
};

/** Gear ratios are engine turns per wheel turn, 1st to 8th; shiftUpRpm and shiftDownRpm the best automatic changes;
 *  stop100 and stop200 the shortest stops in metres from 100 and 200 km/h. */
export const CAR = {};
/** Full throttle with automatic gears; with the battery; with the wing open. */
export let ACCEL, ACCEL_BOOST, ACCEL_DRS;
/** Slowing down with no pedal pressed. */
export let COAST;
/** Straight-line braking with a careful foot, wheels just short of locking. */
export let BRAKING;
/** The brake pedal (0..1) of those stops: with more the front wheels lock. It falls with the speed, because the downforce goes. */
export let BRAKE_PEDAL;
/** Highest cornering acceleration at a held speed. */
export let LATERAL;
/** Share of the steering lock at which the front tyres grip most. */
export let STEERING;
/** Index = value of Sim.setCompound(). \`grip\` new, relative to medium; \`life\`
 *  relative to medium. Medium loses about 6 % of its grip over 12 laps. */
export const COMPOUNDS = [{ id: 0, name: "Soft", life: 0.7 }, { id: 1, name: "Medium", life: 1 }, { id: 2, name: "Hard", life: 1.55 }];

/** Hybrid battery and movable wing (physics/src/vehicle.c). The motor gives full
 *  power up to fadeFrom, tapering to zero at fadeTo (m/s). */
export const HYBRID = Object.freeze({ capacityJ: 4e6, powerW: 350e3, minSpeed: 50 / 3.6, fadeFrom: 290 / 3.6, fadeTo: 345 / 3.6, fadeShare: 0 });
export const DRS = Object.freeze({ drag: 0.68, frontDownforce: 0.66, rearDownforce: 0.62, minThrottle: 0.2 });

let year = null;
const watchers = [];
/** Which car a circuit with these feature bits (sim_features) puts on the road. */
export const carYear = features => (features & 8 ? 2026 : 0);
/** \`fn\` works out numbers from the tables: it runs now and whenever the car changes. */
export function onCar(fn) { watchers.push(fn); fn(); }
export function useCar(next) {
  if (next === year) return;
  const c = CARS[next];
  if (!c) throw new Error("No such car: " + next);
  year = next;
  Object.assign(CAR, c.car);
  ACCEL = c.accel; ACCEL_BOOST = c.accelBoost; ACCEL_DRS = c.accelDrs; COAST = c.coast;
  BRAKING = c.braking; BRAKE_PEDAL = c.pedal; LATERAL = c.lateral; STEERING = c.steering;
  COMPOUNDS.forEach((t, i) => { t.grip = c.compounds[i]; });
  for (const fn of watchers) fn();
}
useCar(0);

function at(table, speed) {
  const x = Math.max(0, Math.min(table.length - 1.0001, speed / SPEED_STEP)), i = x | 0;
  return table[i] + (x - i) * (table[i + 1] - table[i]);
}

/** m/s\u00b2 at \`speed\` m/s. */
export const accelAt = speed => at(ACCEL, speed);
export const boostAccelAt = speed => at(ACCEL_BOOST, speed);
export const drsAccelAt = speed => at(ACCEL_DRS, speed);
export const coastAt = speed => at(COAST, speed);
export const brakingAt = (speed, wet = false) => at(wet ? BRAKING.wet : BRAKING.dry, speed);
/** 0..1: the pedal at which the tyres stop best. */
export const brakePedalAt = (speed, wet = false) => at(wet ? BRAKE_PEDAL.wet : BRAKE_PEDAL.dry, speed);
export const lateralAt = (speed, wet = false) => at(wet ? LATERAL.wet : LATERAL.dry, speed);
/** 0..1 of the lock: more only scrubs the front tyres. */
export const steeringAt = (speed, wet = false) => at(wet ? STEERING.wet : STEERING.dry, speed);
`;
}

/** Largest relative difference between the published tables and a fresh run. */
export function worstError(m, data) {
  let worst = 0;
  const compare = (a, b) => a.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - b[i]) / Math.max(1, Math.abs(v))); });
  compare(m.accel, data.ACCEL); compare(m.accelBoost, data.ACCEL_BOOST); compare(m.accelDrs, data.ACCEL_DRS);
  compare(m.coast, data.COAST); compare(m.gears, data.CAR.gears);
  for (const k of ["dry", "wet"]) { compare(m.braking[k], data.BRAKING[k]); compare(m.lateral[k], data.LATERAL[k]); }
  compare([m.massKg, m.topSpeed, m.zeroTo100, m.zeroTo200], [data.CAR.massKg, data.CAR.topSpeed, data.CAR.zeroTo100, data.CAR.zeroTo200]);
  return worst;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), at = args.indexOf("--wasm");
  const wasm = at >= 0 ? resolve(args[at + 1]) : resolve(ROOT, "physics/out/sim.wasm");
  const m = await measure(wasm), next = await measure(wasm, 2026);
  if (args.includes("--check")) {
    const data = await import(pathToFileURL(OUT)), worst = Math.max((data.useCar(0), worstError(m, data)), (data.useCar(2026), worstError(next, data)));
    console.log(`${data.KERNEL === m.kernel ? "same kernel" : "ANOTHER KERNEL"}, largest difference ${(100 * worst).toFixed(2)} %`);
    const dry = trackSource(data.KERNEL, data.SPEED_STEP, data.CAR.topSpeed, data.ACCEL, data.BRAKING.dry, data.LATERAL.dry);
    const inSync = readFileSync(TRACK_CAR, "utf8").replaceAll("\r\n", "\n") === dry;
    if (!inSync) console.error("Circuit scoring uses a different car. Regenerate both tables with tools/car_table.mjs.");
    process.exit(data.KERNEL === m.kernel && worst <= 0.02 && inSync ? 0 : 1);
  }
  writeFileSync(OUT, source(m, next), "utf8");
  writeFileSync(TRACK_CAR, trackSource(next.kernel, STEP, next.topSpeed, next.accel, next.braking.dry, next.lateral.dry), "utf8");
  console.log(source(m, next));
}
