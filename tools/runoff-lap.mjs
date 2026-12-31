#!/usr/bin/env node
// Is run-off the quick way? (docs/DRIVING-NEXT.md §6 and §14, package 1.)
//
//   node tools/runoff-lap.mjs [--wasm assets/practice/ar01.wasm] [--circuit rot-916939] [--beyond 1.0] [--lateral 12] [--braking 13]
//
// The guide drives the stored version 3 twin of a circuit and its lap times are compared. It drives harder than it
// does for a reference lap (--lateral, --braking in m/s2), because at its usual 0.84 g it never asks the ground for
// grip and every ground looks the same.
//
//   edge       told a road on which its line takes the outer wheels to the edge of the asphalt
//   control    told a road --beyond metres wider on each side, on a copy of the map whose verges are asphalt: what
//              the width alone is worth
//   paved      the same line with paved run-off there
//   abrasive   the same with the abrasive strip
//   as laid    the same on the map as the generator laid it: kerbs, turf, soil, gravel
//
// Track limits are not obeyed, and each lap says whether the kernel voided it. Exit 1 when paved run-off or the
// abrasive strip is quicker than asphalt would be in its place: the ground itself must never pay.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { guideLap } from "../worker/public/js/guide-lap.js";
import { MATERIALS } from "../worker/public/js/materials.js";
import { Sim, STATUS } from "../worker/public/js/sim.js";
import { MATERIAL_ID, SRF1_MAGIC, chunkOffset } from "../worker/public/js/surface-map.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders } from "../worker/public/js/world-colliders.js";
import { storedTwin } from "./v3-twin.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const module = new WebAssembly.Module(readFileSync(resolve(opt("wasm", "assets/practice/ar01.wasm"))));
const circuit = opt("circuit", "rot-916939"), beyond = Number(opt("beyond", 1.0));
const pace = { lateral: Number(opt("lateral", 12)), braking: Number(opt("braking", 13)) };

/** A copy of the file with every band beyond the edge of the road turned into `name` (kerbs stay). */
function withVerge(bytes, track, name) {
  const out = bytes.slice(), dv = new DataView(out.buffer), id = MATERIAL_ID[name];
  let o = chunkOffset(out, SRF1_MAGIC) + 8 + 8 + 32;
  for (let i = 0; i < track.S; i++) {
    const half = track.width[i] / 2, k = out[o];
    let left = dv.getInt16(o + 2, true) / 100;
    o += 12;
    for (let j = 0; j < k; j++, o += 4) {
      const right = dv.getInt16(o, true) / 100, mid = Math.abs((left + right) / 2);
      if (mid > half && out[o + 2] !== MATERIAL_ID.kerb) out[o + 2] = id;
      left = right;
    }
  }
  return out;
}

async function lap(bytes, track, told) {
  const sim = await Sim.instantiate(module), step = sim.step, seen = new Map();
  let ticks = 0, lapTicks = 0, voided = false;
  sim.step = (s, t, b, f) => {
    const status = step.call(sim, s, t, b, f);
    ticks++;
    const here = new Set();
    for (let w = 0; w < 4; w++) here.add(sim.tireMaterial(w) & 255);
    for (const m of here) seen.set(m, (seen.get(m) ?? 0) + 1);
    if (status & STATUS.LAP_COMPLETE) lapTicks = sim.lapTimeTicks();
    if (status & STATUS.LIMITS) voided = true;
    return (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0;
  };
  let done = true;
  try { await guideLap(sim, { ...told, bytes }, { background: true, colliders: buildWorldColliders({ ...track, bytes }), ...pace }); } catch { done = false; }
  const beside = [...seen].filter(([m]) => m > 2 && m !== MATERIAL_ID.paint).sort((a, b) => b[1] - a[1])
    .map(([m, n]) => `${MATERIALS.materials[m].name} ${(100 * n / ticks).toFixed(1)} %`).join(", ");
  return { seconds: lapTicks / 400, done: done && lapTicks > 0, beside, voided };
}

const plain = storedTwin(circuit);
const track = parseTrack(plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength));
// The guide keeps its line (half - 1.55) * 0.55 from the centre at most: tell it a road on which that is half + x.
const told = (x) => ({ ...track, width: Array.from(track.width, w => 2 * ((w / 2 + x) / 0.55 + 1.55)) });
const edge = told(-0.8), wide = told(beyond);
const runs = [
  ["edge", plain, edge],
  ["control", withVerge(plain, track, "asphalt"), wide],
  ["paved", withVerge(plain, track, "run-off"), wide],
  ["abrasive", withVerge(plain, track, "run-off-abrasive"), wide],
  ["as laid", plain, wide],
];
console.log(`${circuit}: the guide at ${pace.lateral} m/s2 in corners and ${pace.braking} m/s2 on the brakes; beyond the edge its line runs ${beyond} m out`);
const got = {};
for (const [name, bytes, road] of runs) {
  const r = got[name] = await lap(bytes, track, road);
  const gap = r.seconds - got.edge.seconds;
  console.log(`  ${name.padEnd(9)} ${r.done ? r.seconds.toFixed(3) + " s" : "no lap   "}${name === "edge" || !r.done ? "         " : `  ${gap >= 0 ? "+" : ""}${gap.toFixed(3)} s`}  ${r.voided ? "void" : "counts"}   beside the asphalt: ${r.beside || "never"}`);
}
const pays = ["paved", "abrasive"].filter((k) => got[k].done && got.control.done && got[k].seconds < got.control.seconds - 0.0005);
const legal = ["control", "paved", "abrasive", "as laid"].filter((k) => got[k].done && !got[k].voided && got[k].seconds < got.edge.seconds);
console.log(pays.length ? `FAIL: quicker than asphalt in its place: ${pays.join(", ")}` : "ok: neither run-off is quicker than asphalt would be in its place");
console.log(legal.length ? `FAIL: quicker than the lap to the edge and not voided: ${legal.join(", ")}` : "ok: every lap that is quicker than the lap to the edge is void by the track limit");
process.exit(pays.length || legal.length || !got.edge.done ? 1 : 0);
