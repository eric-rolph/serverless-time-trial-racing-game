#!/usr/bin/env node
// Does a native build of the kernel drive a surface track like the wasm kernel? (docs/DRIVING-NEXT.md §14, package 1.)
//
//   node tools/native-agree.mjs <harness_replay executable> [--wasm assets/practice/ar01.wasm] [--scratch dir] [--car2] [--tyre2] [--road]
//
// Drives the stored version 3 twins of club and rot-916939 with the stored rough runs of tools/golden-laps.mjs (they
// wander over kerbs, verges and grass), dry and wet, in the wasm kernel under Node and in the native program
// physics/tests/harness_replay.c, and compares the state hash every 400 ticks. No world objects on either side.
// It is a check of two compilers and two machines of arithmetic, not of a browser.
// With --car2 the twins also carry the live controls and the car of package 2, with --tyre2 the tyre of package 3 as well,
// with --road every feature this kernel has: also the living road, the tyre's life and the road that changes (packages 4, 7, 6).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DIR, kernel, run, unpack } from "./golden-laps.mjs";
import { FEATURE_CAR2, FEATURE_CONTROLS, FEATURE_SURFACE, storedTwin } from "./v3-twin.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const wasm = resolve(opt("wasm", "assets/practice/ar01.wasm")), scratch = resolve(opt("scratch", "native-agree"));
const road = args.includes("--road");
if (road) args.splice(args.indexOf("--road"), 1);
const tyre2 = road || args.includes("--tyre2");
if (args.includes("--tyre2")) args.splice(args.indexOf("--tyre2"), 1);
const car2 = tyre2 || args.includes("--car2");
if (args.includes("--car2")) args.splice(args.indexOf("--car2"), 1);
const exe = args[0];
if (!exe) { console.error("usage: node tools/native-agree.mjs <harness_replay executable> [--wasm file] [--scratch dir]"); process.exit(2); }
mkdirSync(scratch, { recursive: true });

let bad = 0, ticks = 0;
for (const [circuit, wet] of [["club", false], ["club", true], ["rot-916939", false], ["rot-916939", true]]) {
  const stored = JSON.parse(readFileSync(join(DIR, `${circuit}-rough.json`), "utf8")), inputs = unpack(stored.inputs);
  const track = storedTwin(circuit, FEATURE_SURFACE | (car2 ? FEATURE_CONTROLS | FEATURE_CAR2 : 0) | (tyre2 ? 8 : 0) | (road ? 16 + 32 + 64 : 0)), trackFile = join(scratch, `${circuit}.bin`), inFile = join(scratch, `${circuit}.in`);
  writeFileSync(trackFile, track); writeFileSync(inFile, inputs);
  const here = run(kernel(wasm), track, new Uint8Array(0), { wet }, inputs).hashes;
  const there = execFileSync(resolve(exe), [trackFile, inFile, ...(wet ? ["wet"] : [])], { encoding: "utf8" }).trim().split(/\s+/);
  let first = -1;
  for (let i = 0; i < Math.max(here.length, there.length) && first < 0; i++) if (here[i] !== there[i]) first = i;
  ticks += inputs.length / 8;
  if (first >= 0) bad++;
  console.log(`${circuit} ${wet ? "wet" : "dry"}: ${inputs.length / 8} ticks, ${first < 0 ? `the same ${here.length} hashes, ending ${here.at(-1)}` : `DIFFERENT from tick ${400 * first} on`}`);
}
console.log(bad ? `FAIL: ${bad} of 4 runs differ` : `ok: native and wasm agree on a surface track${tyre2 ? " with the car of package 2 and the tyre of package 3" : car2 ? " with the car of package 2" : ""} every 400 ticks (${ticks} ticks)`);
process.exit(bad ? 1 : 0);
