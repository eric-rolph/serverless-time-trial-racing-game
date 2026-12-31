#!/usr/bin/env node
// What a step costs on a circuit with a surface map (docs/DRIVING-NEXT.md §13, package 1).
//
//   node tools/surface-cost.mjs [--wasm physics/out/sim.wasm] [--against <older kernel>] [--circuit rot-916939] [--repeat 9] [--car2] [--tyre2] [--life] [--relief]
//
// A version 3 circuit cannot be driven by an older kernel, and the stored laps of tools/golden-laps.mjs leave the
// road when the road under them changes. So this tool drives its own laps on the stored version 3 twin of a circuit
// (tools/v3-twin.mjs): the guide's lap dry, the guide's lap wet, and a lap with the guide told of a wider road, which
// runs over kerbs, turf, soil and gravel. Then it replays each the way the referee does, with one sim_replay call,
// and prints microseconds per step beside the same three stored laps of the version 2 file, in this kernel and in
// the older one. Each figure is the best of the repeats. Measure with the PC to itself (q.py run --alone).
// With --car2 the twin also carries the live controls and the car of package 2 (heave element, energy rule, brake
// migration), and the guide leaves the battery to the kernel. --tyre2 adds the tyre of package 3, --life the life
// of that tyre (package 7) at real rates, --relief the living road of package 4 as the stored map lays it.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DIR, kernel, run, unpack } from "./golden-laps.mjs";
import { FEATURE_CAR2, FEATURE_CONTROLS, FEATURE_SURFACE, storedTwin, version2 } from "./v3-twin.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const ROOT = resolve(DIR, "../../..");
const wasmA = resolve(ROOT, opt("wasm", "physics/out/sim.wasm")), wasmB = opt("against") ? resolve(ROOT, opt("against")) : null;
const circuit = opt("circuit", "rot-916939"), repeat = Number(opt("repeat", 9));

const { guideLap } = await import("../worker/public/js/guide-lap.js");
const { MATERIALS } = await import("../worker/public/js/materials.js");
const { Sim, STATUS } = await import("../worker/public/js/sim.js");
const { parseTrack } = await import("../worker/public/js/track.js");
const { buildWorldColliders, packWorldColliders } = await import("../worker/public/js/world-colliders.js");

const module = new WebAssembly.Module(readFileSync(wasmA));
const life = args.includes("--life"), tyre2 = life || args.includes("--tyre2"), car2 = tyre2 || args.includes("--car2");
const v3 = storedTwin(circuit, FEATURE_SURFACE | (car2 ? FEATURE_CONTROLS | FEATURE_CAR2 : 0) | (tyre2 ? 8 : 0) | (life ? 64 : 0) | (args.includes("--relief") ? 16 : 0));
const track = { ...parseTrack(v3.buffer.slice(v3.byteOffset, v3.byteOffset + v3.byteLength)), bytes: v3 };
const colliders = buildWorldColliders(track), packed = packWorldColliders(colliders);

/** The guide's own lap as raw tick records; it drives on through the track limits. */
async function guide(told, o) {
  const sim = await Sim.instantiate(module), step = sim.step, kept = [];
  sim.step = (s, t, b, f) => {
    kept.push(s, t, b, f);
    return (step.call(sim, s, t, b, f) & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0;
  };
  let done = true;
  try { await guideLap(sim, told, { background: true, colliders, ...o }); } catch { done = false; }
  const out = new Uint8Array(kept.length * 2), dv = new DataView(out.buffer);
  for (let i = 0; i < kept.length; i += 4) {
    dv.setInt16(2 * i, kept[i], true); dv.setUint16(2 * i + 2, kept[i + 1], true);
    dv.setUint16(2 * i + 4, kept[i + 2], true); dv.setUint16(2 * i + 6, kept[i + 3], true);
  }
  return { inputs: out.subarray(0, Math.min(out.length, 8 * 72000)), done };
}

/** Share of the ticks with at least one tyre on each material. Not timed. */
function materials(e, r, inputs) {
  const dv = new DataView(inputs.buffer, inputs.byteOffset, inputs.byteLength), n = inputs.length / 8, seen = new Map();
  run(e, v3, packed, r, inputs.subarray(0, 0));
  for (let i = 0; i < n; i++) {
    const o = 8 * i, here = new Set();
    e.sim_step(dv.getInt16(o, true), dv.getUint16(o + 2, true), dv.getUint16(o + 4, true), dv.getUint16(o + 6, true));
    for (let w = 0; w < 4; w++) here.add(e.sim_tire_material(w) & 255);
    for (const m of here) seen.set(m, (seen.get(m) ?? 0) + 1);
  }
  return [...seen].filter(([m]) => m > 2).sort((a, b) => b[1] - a[1]).map(([m, k]) => `${MATERIALS.materials[m].name} ${(100 * k / n).toFixed(k / n < 0.1 ? 1 : 0)} %`).join(", ");
}

const best = (e, bytes, r, inputs) => {
  let ms = Infinity, hash = "";
  for (let i = 0; i < repeat; i++) { const got = run(e, bytes, packed, r, inputs, { replay: true }); ms = Math.min(ms, got.ms); hash = got.hash; }
  return { us: 1000 * ms / (inputs.length / 8), hash };
};

const wide = { ...track, width: Array.from(track.width, w => 2 * ((w / 2 - 0.3) / 0.55 + 1.55)) };
const laps = [
  ["dry", false, await guide(track, {})],
  ["wet", true, await guide(track, { wet: true })],
  ["kerbs", false, await guide(wide, {})],
];
console.log(`${circuit}${life ? ", with the car of package 2, the tyre of package 3 and its life" : tyre2 ? ", with the car of package 2 and the tyre of package 3" : car2 ? ", with the car of package 2" : ""}, best of ${repeat}, microseconds per step`);
console.log(`lap     this kernel, version 3 with its map | this kernel, version 2 | ${wasmB ? "older kernel, version 2 | map against older" : ""}`);
for (const [name, wet, lap] of laps) {
  const r = { wet }, stored = JSON.parse(readFileSync(join(DIR, `${circuit}-${name}.json`), "utf8"));
  const v2 = new Uint8Array(readFileSync(version2(circuit)));
  const t2 = parseTrack(v2.buffer.slice(v2.byteOffset, v2.byteOffset + v2.byteLength));
  const packed2 = packWorldColliders(buildWorldColliders(t2)), old = unpack(stored.inputs);
  const time2 = (wasm) => {
    const e = kernel(wasm); let ms = Infinity;
    for (let i = 0; i < repeat; i++) ms = Math.min(ms, run(e, v2, packed2, stored, old, { replay: true }).ms);
    return 1000 * ms / stored.ticks;
  };
  const a = best(kernel(wasmA), v3, r, lap.inputs), same = best(kernel(wasmA), v3, r, lap.inputs).hash === a.hash;
  const here2 = time2(wasmA), there2 = wasmB ? time2(wasmB) : null;
  console.log(`${name.padEnd(6)}  ${a.us.toFixed(2)}  (${lap.inputs.length / 8} ticks${lap.done ? "" : ", lap not finished"}${same ? "" : ", NOT the same state twice"})`.padEnd(46) +
    `| ${here2.toFixed(2)}`.padEnd(25) + (wasmB ? `| ${there2.toFixed(2)}`.padEnd(26) + `| ${a.us >= there2 ? "+" : ""}${(100 * (a.us / there2 - 1)).toFixed(1)} %` : ""));
  console.log(`        beside asphalt: ${materials(kernel(wasmA), r, lap.inputs) || "nothing"}`);
}
