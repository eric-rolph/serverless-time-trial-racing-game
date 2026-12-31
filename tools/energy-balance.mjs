#!/usr/bin/env node
// Where the battery goes over three laps on a circuit with the car of track version 3
// (docs/DRIVING-NEXT.md §11 and §14, package 2).
//
//   node tools/energy-balance.mjs [--wasm physics/out/sim.wasm] [--circuit gp] [--laps 3] [--wide]
//
// The guide drives the stored version 3 twin of the circuit (tools/v3-twin.mjs) with the feature bit of the car,
// without the button: the kernel spends the store by its own map. The lap counter is kept from the guide, so it
// drives on; every tick the tool reads the store, the motor and the pedals. Per lap it prints the time, the store
// at the end and at its lowest, what the motor gave, what was harvested, and the share of the map the car received:
// the energy the motor gave over the energy it would have given had the store never been low (the map fades from
// 60 % of the store down to 30 %). Beside it: the same guide on the same circuit without the car bit, holding the
// button by its own rule as it does on today's circuits.
//
// --wide tells the guide of a wider road, so that it runs over the kerbs: the largest tyre load and the time a
// wheel spends in the air, with and without the heave element.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DIR } from "./golden-laps.mjs";
import { FEATURE_CAR2, FEATURE_CONTROLS, FEATURE_SURFACE, storedTwin } from "./v3-twin.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const ROOT = resolve(DIR, "../../..");
const wasm = resolve(ROOT, opt("wasm", "physics/out/sim.wasm")), circuit = opt("circuit", "gp"), laps = Number(opt("laps", 3));
const wideLine = args.includes("--wide");

const { guideLap } = await import("../worker/public/js/guide-lap.js");
const { Sim, STATUS, TICK_RATE } = await import("../worker/public/js/sim.js");
const { parseTrack } = await import("../worker/public/js/track.js");
const { buildWorldColliders } = await import("../worker/public/js/world-colliders.js");

const module = new WebAssembly.Module(readFileSync(wasm));
const STORE = 4.0e6, POWER = 350000, DT = 1 / TICK_RATE;

/** Share of the map that the store lets through (physics/src/car2.c). */
const fade = store => Math.max(0, Math.min(1, (store - 0.30) / 0.30));

async function drive(features) {
  const bytes = storedTwin(circuit, features);
  const parsed = { ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes };
  const told = wideLine ? { ...parsed, width: Array.from(parsed.width, w => 2 * ((w / 2 - 0.3) / 0.55 + 1.55)) } : parsed;
  const sim = await Sim.instantiate(module), step = sim.step, e = sim.e;
  const out = [];
  let lap = { ticks: 0, given: 0, whole: 0, low: 1, full: 0, button: 0, peakLoad: 0, air: 0, top: 0 }, harvested0 = 0, lastHarvest = 0;
  sim.step = (s, t, b, f) => {
    let status = step.call(sim, s, t, b, f);
    const store = e.sim_energy(), watts = e.sim_boost() * POWER, kmh = 3.6 * sim.state().speed;
    lap.ticks++;
    lap.given += watts * DT;
    lap.whole += fade(store) > 0 ? watts * DT / fade(store) : 0;
    lap.low = Math.min(lap.low, store);
    lap.full += t > 64000 ? 1 : 0;
    lap.button += f & 16 ? 1 : 0;
    lap.top = Math.max(lap.top, kmh);
    let air = false;
    for (let w = 0; w < 4; w++) { const load = e.sim_tire_load(w); lap.peakLoad = Math.max(lap.peakLoad, load); air ||= load <= 0; }
    lap.air += air && kmh > 20 ? 1 : 0;
    // sim_harvested starts again with each lap.
    const h = e.sim_harvested();
    if (h < lastHarvest) harvested0 += lastHarvest;
    lastHarvest = h;
    if (status & STATUS.LAP_COMPLETE) {
      out.push({ ...lap, store, harvested: harvested0 + h - out.reduce((a, l) => a + l.harvested, 0) });
      lap = { ticks: 0, given: 0, whole: 0, low: 1, full: 0, button: 0, peakLoad: 0, air: 0, top: 0 };
      if (out.length < laps) status &= ~STATUS.LAP_COMPLETE;
    }
    return (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0;
  };
  let why = "";
  try { await guideLap(sim, told, { background: true, colliders: buildWorldColliders(parsed) }); } catch (err) { why = String(err.message ?? err); }
  return { out, why, last: lap };
}

const show = (name, { out, why, last }) => {
  console.log(`${name}`);
  out.forEach((l, i) => console.log(
    `  lap ${i + 1}: ${(l.ticks * DT).toFixed(2)} s, store ${(100 * l.store).toFixed(1)} % at the end, lowest ${(100 * l.low).toFixed(1)} %, ` +
    `motor gave ${(l.given / 1e6).toFixed(2)} MJ (${l.whole > 0 ? (100 * l.given / l.whole).toFixed(0) : "-"} % of the map), harvested ${(l.harvested / 1e6).toFixed(2)} MJ, ` +
    `full throttle ${(100 * l.full / l.ticks).toFixed(0)} % of the lap, button ${(100 * l.button / l.ticks).toFixed(0)} %, top ${l.top.toFixed(0)} km/h` +
    (wideLine ? `, largest tyre load ${l.peakLoad.toFixed(0)} N, a wheel in the air for ${(l.air * DT).toFixed(2)} s` : "")));
  if (out.length < laps) console.log(`  stopped in lap ${out.length + 1} after ${(last.ticks * DT).toFixed(1)} s${why ? ": " + why : ""}`);
};

console.log(`${circuit}${wideLine ? ", guide told of a wider road" : ""}, ${laps} laps from a standing start and a full store`);
const car = await drive(FEATURE_SURFACE | FEATURE_CONTROLS | FEATURE_CAR2);
show("car of version 3, no button", car);
show("the same circuit without the car bit, the guide holding the button by its rule", await drive(FEATURE_SURFACE | FEATURE_CONTROLS));
if (car.out.length >= 3) {
  const drift = Math.abs(car.out[2].store - car.out[1].store), low = Math.min(...car.out.map(l => l.low));
  console.log(`check: end of lap 3 against end of lap 2: ${(100 * drift).toFixed(1)} % of the store (limit 2 %) ${drift <= 0.02 ? "ok" : "FAIL"}`);
  console.log(`check: lowest store ${(100 * low).toFixed(1)} % (limit 5 %) ${low >= 0.05 ? "ok" : "FAIL"}`);
}
if (car.out.length >= 1) {
  const share = car.out[0].given / car.out[0].whole;
  console.log(`check: lap 1 receives ${(100 * share).toFixed(0)} % of the map (limit 85 %) ${share >= 0.85 ? "ok" : "FAIL"}`);
}
