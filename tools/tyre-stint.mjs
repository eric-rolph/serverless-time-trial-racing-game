#!/usr/bin/env node
// Tyre temperatures and pressures over a run on a circuit with the tyre of track version 3
// (docs/DRIVING-NEXT.md §8 and §14, package 3).
//
//   node tools/tyre-stint.mjs [--wasm physics/out/sim.wasm] [--circuit gp] [--laps 2] [--compound medium]
//                             [--front 0] [--rear 0] [--lateral 10.4] [--old] [--quiet]
//
// The guide drives the stored version 3 twin of the circuit (tools/v3-twin.mjs) with the surface map, the car and
// the tyre of version 3, lap after lap without a stop: tyres, store and brakes carry over. It is told how hard the
// new tyre corners (--lateral, m/s² at low speed; the guide's own figure of 8.2 belongs to the tyre of version 2)
// but brakes as it always did, because its brake pedal comes from the car table of the old tyre. --front and
// --rear are the pressure steps of the setup (0.05 bar each, -6 to 6). --old drives the same circuit without the
// tyre bit, for comparison.
//
// Per lap: the time; at the line the three zones, bulk, carcass and gas of a front and a rear tyre and their
// pressures; over the lap the hottest zone, the least thermal grip, the mean thermal grip, and the mean of thermal
// grip times the pressure term and the compound's grip: what heat, pressure and compound together make of the
// medium tyre's friction at nominal pressure inside its window.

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
/** Grip of each compound against the medium (physics/src/compounds.inc). */
const GRIP = [1.014, 1.000, 0.984];

/** Laps of the guide without a stop. Returns one record per lap. */
export async function stint({ wasm, circuit = "gp", laps = 2, compound = 1, front = 0, rear = 0, lateral = 10.4, old = false }) {
  const module = new WebAssembly.Module(readFileSync(wasm));
  const features = FEATURE_SURFACE | FEATURE_CONTROLS | FEATURE_CAR2 | (old ? 0 : FEATURE_TYRE2);
  const bytes = storedTwin(circuit, features);
  const parsed = { ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes };
  const sim = await Sim.instantiate(module), step = sim.step, load = sim.loadTrack, e = sim.e;
  const setup = { ...STOCK3, pressureFront: front, pressureRear: rear };
  const out = [];
  const fresh = () => ({ ticks: 0, hot: 0, least: 1, grip: 0, both: 0, top: 0 });
  // The pressure term of the grip (physics/src/tyre2.c): stiffness 0.78 + 0.22 p/p0, grip to the power -0.30,
  // and the loss of an under-inflated tyre below 97 % of nominal.
  const term = (bar, nominal) => { const d = 0.22 * (bar / nominal - 1), under = Math.max(0, 0.97 - bar / nominal); return (1 - 0.30 * d + 0.195 * d * d) * (1 - 3 * under * under); };
  let lap = fresh(), loaded = false, done = false;
  sim.loadTrack = (...a) => { if (loaded) return; loaded = true; load.apply(sim, a); sim.setCompound(compound); };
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
      lap.both += g * (old ? 1 : GRIP[compound] * term(e.sim_tire_pressure(w), w < 2 ? 1.5 : 1.4)) / 4;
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
  return { out, why, last: lap, at: sim.state().lapProgress };
}

const fix = (list, d = 0) => list.map(x => x.toFixed(d)).join(" ");
export function show(name, { out, why, last, at }, quiet = false) {
  console.log(name);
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
  show("", await stint({ wasm, circuit, laps, compound, front, rear, lateral, old }), args.includes("--quiet"));
}
