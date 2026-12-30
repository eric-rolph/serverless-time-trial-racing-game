#!/usr/bin/env node
// Tyre temperatures and pressures over a run on a circuit with the tyre of track version 3
// (docs/DRIVING-NEXT.md §8 and §14, package 3).
//
//   node tools/tyre-stint.mjs [--wasm physics/out/sim.wasm] [--circuit gp] [--laps 2] [--compound medium]
//                             [--front 0] [--rear 0] [--lateral 10.4] [--tyres 2,3,4,172,165] [--air 25] [--road 30] [--old] [--quiet]
//
// The guide drives the stored version 3 twin of the circuit (tools/v3-twin.mjs) with the surface map, the car and
// the tyre of version 3, lap after lap without a stop: tyres, store and brakes carry over. It is told how hard the
// new tyre corners (--lateral, m/s² at low speed; the guide's own figure of 8.2 belongs to the tyre of version 2)
// but brakes as it always did, because its brake pedal comes from the car table of the old tyre. --front and
// --rear are the pressure steps of the setup (0.05 bar each, 0 to 8 above the circuit's minimum). --tyres names the
// circuit's hard, medium and soft compound (1 to 5 for C1 to C5) and its minimum pressures front and rear in
// hundredths of a bar, as a TYR1 chunk behind the surface map (docs/CONTRACTS.md section 8); without it the
// kernel takes C2, C3, C4 at 1.72 and 1.65 bar. --air and --road set the temperatures of the session in the surface
// map (deg C; the stored maps have 25 and 30). --old drives the same circuit without the tyre bit, for comparison.
//
// Per lap: the time; at the line the three zones, bulk, carcass and gas of a front and a rear tyre and their
// pressures; over the lap the hottest zone, the least thermal grip, the mean thermal grip, and the mean of thermal
// grip times the pressure term and the compound's grip: what heat, pressure and compound together make of the
// friction of C3 at the reference pressure inside its window.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DIR } from "./golden-laps.mjs";
import { FEATURE_CAR2, FEATURE_CONTROLS, FEATURE_SURFACE, storedTwin } from "./v3-twin.mjs";

export const FEATURE_TYRE2 = 8;
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const ROOT = resolve(DIR, "../../..");

const { guideLap } = await import("../worker/public/js/guide-lap.js");
const { Sim, STATUS, TICK_RATE } = await import("../worker/public/js/sim.js");
const { parseTrack } = await import("../worker/public/js/track.js");
const { buildWorldColliders } = await import("../worker/public/js/world-colliders.js");
const { STOCK3 } = await import("../worker/public/js/car-setup.js");

const COMPOUNDS = ["soft", "medium", "hard"];
/** Grip of C1 to C5 against C3 (physics/src/compounds.inc). */
const GRIP = [0.984, 0.992, 1.000, 1.008, 1.026];
/** The reference pressures of physics/src/tyre2.c (bar at 70 deg C). */
const REFERENCE = [1.72, 1.65];

/** A TYR1 chunk: hard, medium, soft (1..5), minimum front and rear (0.01 bar). */
export function tyreChunk([hard, medium, soft, front = 172, rear = 165]) {
  const out = new Uint8Array(16), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x31525954, true); dv.setUint32(4, 8, true); dv.setUint16(8, 1, true);
  out.set([hard, medium, soft, front, rear, 0], 10);
  return out;
}

/** Laps of the guide without a stop. Returns one record per lap. */
export async function stint({ wasm, circuit = "gp", laps = 2, compound = 1, front = 0, rear = 0, lateral = 10.4, old = false, tyres = null, air = null, road = null }) {
  const module = new WebAssembly.Module(readFileSync(wasm));
  const features = FEATURE_SURFACE | FEATURE_CONTROLS | FEATURE_CAR2 | (old ? 0 : FEATURE_TYRE2);
  const twin = storedTwin(circuit, features);
  const bytes = tyres ? new Uint8Array([...twin, ...tyreChunk(tyres)]) : twin;
  if (air != null || road != null) {
    // The session stands behind the 16 bytes of the SRF1 chunk's two headers: air and road in tenths of a degree.
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 0;
    for (o = bytes.length - 16; o > 0 && dv.getUint32(o, true) !== 0x31465253; o--);
    if (!o) throw new Error("no surface chunk");
    if (air != null) dv.setInt16(o + 16, Math.round(10 * air), true);
    if (road != null) dv.setInt16(o + 18, Math.round(10 * road), true);
  }
  const parsed = { ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes };
  const sim = await Sim.instantiate(module), step = sim.step, load = sim.loadTrack, e = sim.e;
  const setup = { ...STOCK3, pressureFront: front, pressureRear: rear };
  const out = [];
  const fresh = () => ({ ticks: 0, hot: 0, least: 1, grip: 0, both: 0, top: 0 });
  // The pressure term of the grip (physics/src/tyre2.c): stiffness 0.78 + 0.22 p/p0, grip to the power -0.30,
  // and what a tyre loses from a quarter below the reference pressure down.
  const term = (bar, reference) => { const ratio = bar / reference, d = 0.22 * (ratio - 1); return (1 - 0.30 * d + 0.195 * d * d) * (1 - 0.55 * Math.max(0, 0.75 - ratio) / 0.75); };
  let name = 3;
  let lap = fresh(), loaded = false, done = false;
  sim.loadTrack = (...a) => { if (loaded) return; loaded = true; load.apply(sim, a); sim.setCompound(compound); name = sim.compoundName(compound) || 3; };
  const set = sim.setSetup;
  sim.setSetup = s => { if (sim.state().tick === 0) set.call(sim, s); };
  const layers = w => [0, 1, 2, 3, 4, 5].map(l => e.sim_tire_layer?.(w, l) ?? 0);
  sim.step = (s, t, b, f) => {
    const status = step.call(sim, s, t, b, f);
    lap.ticks++;
    lap.top = Math.max(lap.top, 3.6 * sim.state().speed);
    for (let w = 0; w < 4; w++) {
      const g = e.sim_tire_grip(w);
      lap.least = Math.min(lap.least, g);
      lap.grip += g / 4;
      lap.both += g * (old ? 1 : GRIP[name - 1] * term(e.sim_tire_pressure(w), REFERENCE[w < 2 ? 0 : 1])) / 4;
      if (!old) for (let z = 0; z < 3; z++) lap.hot = Math.max(lap.hot, e.sim_tire_layer(w, z));
      else lap.hot = Math.max(lap.hot, e.sim_tire_temp(w));
    }
    if (status & STATUS.LAP_COMPLETE) {
      out.push({ ...lap, seconds: lap.ticks / TICK_RATE, grip: lap.grip / lap.ticks, both: lap.both / lap.ticks,
        frontLayers: old ? [e.sim_tire_temp(1), e.sim_tire_core(1)] : layers(1), rearLayers: old ? [e.sim_tire_temp(3), e.sim_tire_core(3)] : layers(3),
        frontBar: e.sim_tire_pressure?.(1) ?? 0, rearBar: e.sim_tire_pressure?.(3) ?? 0, store: e.sim_energy() });
      lap = fresh();
      done = true;
    }
    return (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0;
  };
  let why = "";
  const colliders = buildWorldColliders(parsed);
  while (out.length < laps) {
    done = false;
    try { await guideLap(sim, parsed, { background: true, colliders, lateral, setup }); } catch (err) { if (!done) { why = String(err.message ?? err); break; } }
    if (!done) { why ||= "the guide stopped"; break; }
  }
  return { out, why, last: lap, at: sim.state().lapProgress, name, set: [e.sim_tire_set_pressure?.(1) ?? 0, e.sim_tire_set_pressure?.(3) ?? 0] };
}

const fix = (list, d = 0) => list.map(x => x.toFixed(d)).join(" ");
export function show(name, { out, why, last, at, name: compound, set }, quiet = false) {
  console.log(name || `  C${compound}, set to ${set[0].toFixed(2)} / ${set[1].toFixed(2)} bar at 70 C`);
  if (!quiet) out.forEach((l, i) => console.log(
    `  lap ${String(i + 1).padStart(2)}: ${l.seconds.toFixed(2)} s  front ${fix(l.frontLayers)} C ${l.frontBar.toFixed(3)} bar  rear ${fix(l.rearLayers)} C ${l.rearBar.toFixed(3)} bar  ` +
    `hottest zone ${l.hot.toFixed(0)} C, thermal grip least ${l.least.toFixed(3)} mean ${l.grip.toFixed(4)}, with pressure and compound ${l.both.toFixed(4)}, top ${l.top.toFixed(0)} km/h`));
  if (why) console.log(`  stopped in lap ${out.length + 1} after ${(last.ticks / TICK_RATE).toFixed(1)} s at ${(100 * at).toFixed(0)} % of the lap: ${why}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(DIR, "../../tyre-stint.mjs")) {
  const wasm = resolve(ROOT, opt("wasm", "physics/out/sim.wasm")), circuit = opt("circuit", "gp"), laps = Number(opt("laps", 2));
  const compound = Math.max(0, COMPOUNDS.indexOf(opt("compound", "medium"))), old = args.includes("--old");
  const front = Number(opt("front", 0)), rear = Number(opt("rear", 0)), lateral = Number(opt("lateral", old ? 8.2 : 10.4));
  console.log(`${circuit}, ${laps} laps without a stop, ${COMPOUNDS[compound]}, pressure steps ${front} / ${rear}, guide told ${lateral} m/s²${old ? ", tyre of version 2" : ""}`);
  console.log("  layers: inner, middle, outer zone, bulk, carcass, gas" + (old ? " (version 2: tread, core)" : ""));
  const tyres = opt("tyres") ? opt("tyres").split(",").map(Number) : null;
  const air = opt("air") == null ? null : Number(opt("air")), road = opt("road") == null ? null : Number(opt("road"));
  show("", await stint({ wasm, circuit, laps, compound, front, rear, lateral, old, tyres, air, road }), args.includes("--quiet"));
}
