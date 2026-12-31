#!/usr/bin/env node
// What one step of the kernel costs (docs/DRIVING-NEXT.md §13). Replays stored
// runs of tools/golden-laps.mjs the way the referee does, with one sim_replay
// call, and reports microseconds per step: a dry lap, a wet lap and a lap that
// rides the kerbs, on the circuit the plan's budget was measured on.
//
//   node tools/step-cost.mjs [--wasm physics/out/sim.wasm] [--against assets/practice/ar01.wasm]
//        [--runs rot-916939-dry,rot-916939-wet,rot-916939-kerbs] [--repeat 9] [--limit 1.02] [--as-v3 1]
//
// With --against the two kernels take turns and the ratio is printed; with
// --limit the exit code is 1 when any run is slower than that ratio.
// With --as-v3 the first kernel drives each circuit as version 3 with these
// feature bits (1 = live controls): what the new code paths cost. Its end
// state then carries the features' part of the hash and differs by design.
// Each figure is the best of the repeats: the least disturbed run. Measure
// with the PC to itself (q.py run --alone); a busy PC moves the figures by more
// than the limits they are held against.
//
// Also printed, once per run: on what share of the ticks at least one tyre was
// on a kerb or on grass, because that is where the footprint code runs in full.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DIR, kernel, run, unpack } from "./golden-laps.mjs";
import { version2 } from "./v3-twin.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const ROOT = resolve(DIR, "../../..");
const wasmA = resolve(ROOT, opt("wasm", "physics/out/sim.wasm"));
const wasmB = opt("against") ? resolve(ROOT, opt("against")) : null;
const names = opt("runs", "rot-916939-dry,rot-916939-wet,rot-916939-kerbs").split(",");
const repeat = Number(opt("repeat", 9)), limit = opt("limit") ? Number(opt("limit")) : null;
const asV3 = opt("as-v3") === null ? null : Number(opt("as-v3"));

/** The same circuit as TRK1 version 3 with an SRF1 chunk (docs/CONTRACTS.md section 8). */
function version3(v2, features) {
  const out = new Uint8Array(v2.length + 16), dv = new DataView(out.buffer);
  out.set(v2);
  dv.setUint16(4, 3, true);
  dv.setUint32(v2.length, 0x31465253, true);
  dv.setUint32(v2.length + 4, 8, true);
  dv.setUint16(v2.length + 8, 1, true);
  dv.setUint32(v2.length + 12, features, true);
  return out;
}
for (const w of [wasmA, wasmB]) if (w && !existsSync(w)) { console.error(`no kernel at ${w}`); process.exit(2); }

const { parseTrack } = await import("../worker/public/js/track.js");
const { buildWorldColliders, packWorldColliders } = await import("../worker/public/js/world-colliders.js");

/** Share of ticks with a tyre on a kerb, and on grass. Not timed. */
function surfaces(e, trackBytes, packed, r, inputs) {
  const dv = new DataView(inputs.buffer, inputs.byteOffset, inputs.byteLength), n = inputs.length / 8;
  run(e, trackBytes, packed, r, inputs.subarray(0, 0));
  let kerb = 0, grass = 0;
  for (let i = 0; i < n; i++) {
    const o = 8 * i;
    e.sim_step(dv.getInt16(o, true), dv.getUint16(o + 2, true), dv.getUint16(o + 4, true), dv.getUint16(o + 6, true));
    let k = 0, g = 0;
    for (let w = 0; w < 4; w++) { const s = e.sim_tire_surface(w); k |= s === 1; g |= s === 2; }
    kerb += k; grass += g;
  }
  return { kerb: kerb / n, grass: grass / n };
}

let slow = false;
console.log(`best of ${repeat}, microseconds per step` + (wasmB ? `: ${opt("wasm", "physics/out/sim.wasm")} against ${opt("against")}` : ""));
for (const name of names) {
  const r = JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8"));
  const trackBytes = new Uint8Array(readFileSync(version2(r.track.split("/").at(-2))));
  const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
  const packed = packWorldColliders(buildWorldColliders(track));
  const inputs = unpack(r.inputs);
  // A new instance per kernel and run: each sim_alloc stays for the life of the module.
  const a = kernel(wasmA), b = wasmB ? kernel(wasmB) : null;
  const share = surfaces(kernel(wasmA), trackBytes, packed, r, inputs);
  const bytesA = asV3 === null ? trackBytes : version3(trackBytes, asV3);
  let bestA = Infinity, bestB = Infinity, hashA = "", hashB = "";
  for (let i = 0; i < repeat; i++) {
    const ra = run(a, bytesA, packed, r, inputs, { replay: true });
    bestA = Math.min(bestA, ra.ms); hashA = ra.hash;
    if (b) { const rb = run(b, trackBytes, packed, r, inputs, { replay: true }); bestB = Math.min(bestB, rb.ms); hashB = rb.hash; }
  }
  const us = ms => (1000 * ms / r.ticks).toFixed(2);
  const where = `kerb ${(100 * share.kerb).toFixed(0)} %, grass ${(100 * share.grass).toFixed(0)} % of ticks`;
  if (!b) { console.log(`${name.padEnd(22)} ${us(bestA)}   (${r.ticks} ticks, ${where})`); continue; }
  const ratio = bestA / bestB;
  if (limit && ratio > limit) slow = true;
  console.log(`${name.padEnd(22)} ${us(bestA)} against ${us(bestB)}  ${ratio >= 1 ? "+" : ""}${(100 * (ratio - 1)).toFixed(1)} %` +
    `  ${hashA === hashB ? "same end state" : asV3 ? "end state with the features' hash" : "DIFFERENT end state"}   (${r.ticks} ticks, ${where})`);
}
if (limit) console.log(slow ? `slower than the limit of +${(100 * (limit - 1)).toFixed(0)} %` : `within +${(100 * (limit - 1)).toFixed(0)} %`);
process.exit(slow ? 1 : 0);
