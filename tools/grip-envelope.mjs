#!/usr/bin/env node
// Queue: node tools/grip-envelope.mjs new-report.json
// A held turn differs from a steering ramp. A car that cannot hold the
// requested speed establishes a lower bound only, even if it is sliding.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { CAR, steeringAt } from "../worker/public/js/car-data.js";
import { Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { straightOval } from "./straight-oval.mjs";
import { measureTurn } from "./steady-corner.mjs";

const ANGLES = [1, 1.5, 1.8, 2, 2.1, 2.2, 2.25, 2.3, 2.35, 2.375, 2.4, 2.5, 2.6, 2.75, 2.8, 2.9,
  3, 3.25, 3.5, 3.75, 4, 4.25, 4.5, 4.75, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 10, 12, 15, 18];
const mean = (a, b) => (a + b) / 2;
const avg = values => values.reduce((sum, v) => sum + v, 0) / values.length;
const MIRROR_G = .01;

export function pairedTurn(left, right) {
  assert(left.angle > 0 && left.angle === -right.angle);
  assert(left.wet === right.wet && left.boost === right.boost && left.targetKmh === right.targetKmh);
  const reasons = new Set([...left.reasons, ...right.reasons]);
  if (!(left.minLoadN > 250 && right.minLoadN > 250)) reasons.add("load");
  const g = mean(left.g, right.g), delta = Math.abs(left.g - right.g);
  if (!(g > 0 && delta <= MIRROR_G)) reasons.add("mirror");
  for (const run of [left, right]) {
    assert([run.g, run.minLoadN, run.meanRackNm, run.signedRackNm, run.frontSlipDeg, run.rearSlipDeg].every(Number.isFinite)
      && run.blocks?.length === 8 && run.blocks.every(Number.isFinite), "Missing paired turn data");
  }
  // Sign relative to the turn. A reversed signal would pass a comparison
  // of mean absolute magnitudes. Torque can fall or reverse past the limit.
  const rackDeltaNm = Math.abs(left.signedRackNm - right.signedRackNm);
  if (rackDeltaNm > .05 || Math.abs(left.frontSlipDeg - right.frontSlipDeg) > .05 ||
      Math.abs(left.rearSlipDeg - right.rearSlipDeg) > .05) reasons.add("asymmetric feedback");
  const blocks = left.blocks.map((v, i) => mean(v, right.blocks[i]));
  return { angle: left.angle, g, delta, reasons: [...reasons], rackDeltaNm,
    signedRackNm: mean(left.signedRackNm, right.signedRackNm),
    firstG: avg(blocks.slice(0, 4)), lastG: avg(blocks.slice(4)),
    lowG: Math.min(...blocks), highG: Math.max(...blocks),
    rackNm: mean(left.meanRackNm, right.meanRackNm),
    fronts: mean(left.frontSlipDeg, right.frontSlipDeg),
    rears: mean(left.rearSlipDeg, right.rearSlipDeg) };
}

export function classifySweep(pairs) {
  assert(pairs.every((p, i) => Number.isFinite(p.angle) && p.angle > (pairs[i - 1]?.angle ?? 0)),
    "Expected increasing positive angles");
  const eligible = pairs.filter(p => !p.reasons.length);
  if (!eligible.length) return { accepted: 0, best: null, fall: null, band: [], first: null, last: null };
  const leader = key => eligible.reduce((a, b) => a[key] >= b[key] ? a : b);
  const best = leader("g");
  // No confidence interval from repeatable, deterministic samples. Retain
  // each actual angle whose block range overlaps the strongest lower bound
  // within the mirror tolerance. Never interpolate across missing angles.
  const floor = leader("lowG").lowG;
  const band = eligible.filter(p => p.highG + MIRROR_G >= floor).map(p => p.angle);
  const first = leader("firstG").angle, last = leader("lastG").angle;
  const i = pairs.indexOf(best);
  let fall = null;
  // Show a rise AND a fall greater than the allowed within-run g spread.
  // Never bridge a rejected point. An end-of-range maximum stays unbracketed.
  let rise = false;
  for (let k = i - 1; k >= 0 && !pairs[k].reasons.length; k--) {
    if (best.g - pairs[k].g > .08) { rise = true; break; }
  }
  if (rise) for (const p of pairs.slice(i + 1)) {
    if (p.reasons.length) break;
    if (best.g - p.g > .08) { fall = p; break; }
  }
  return { accepted: eligible.length, best, fall, band, first, last };
}

function sweep(sim, oval, targetKmh, wet, boost) {
  const guide = steeringAt(targetKmh / 3.6, wet) * CAR.steeringLockDeg;
  const angles = [...new Set([...ANGLES, +guide.toFixed(5)])].sort((a, b) => a - b);
  const pairs = [], runs = [];
  for (const angle of angles) {
    const turn = a => measureTurn(sim, oval, wet, a, boost, targetKmh);
    const left = turn(angle), right = turn(-angle);
    // Repeat in reverse order to catch state leaking through the reset.
    assert.deepEqual(turn(-angle), right);
    assert.deepEqual(turn(angle), left);
    runs.push(left, right);
    pairs.push(pairedTurn(left, right));
  }
  const summary = classifySweep(pairs);
  const peak = summary.best;
  console.log(targetKmh, wet ? "wet" : "dry", boost ? "boost" : "no boost", summary.accepted, "/", angles.length,
    peak?.g.toFixed(3), "g, overlapping angles", summary.band.join(","), "half leaders", summary.first, summary.last,
    summary.fall ? "fall at " + summary.fall.angle : "unbracketed");
  return { targetKmh, wet, boost, guide, ...summary, pairs, runs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.argv[2], "Supply a new report filename");
  const files = ["../assets/practice/ar01.wasm", "../worker/public/js/car-data.js", "../worker/public/js/sim.js",
    "../worker/public/js/car-setup.js", "../worker/public/js/telemetry.js", "handling-check.mjs", "steady-corner.mjs", "straight-oval.mjs", "grip-envelope.mjs"];
  const read = f => readFileSync(new URL(f, import.meta.url));
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const inputs = Object.fromEntries(files.map(f => [f, hash(read(f))]));
  const sim = await Sim.instantiate(new WebAssembly.Module(read(files[0])));
  const oval = straightOval(), groups = [];
  for (const kmh of [80, 120, 160, 200, 250]) for (const wet of [false, true]) {
    groups.push(sweep(sim, oval, kmh, wet, false));
    if (kmh === 250) groups.push(sweep(sim, oval, kmh, wet, true));
  }
  assert(files.every(f => hash(read(f)) === inputs[f]), "Input changed while measuring");
  const data = { hz: TICK_RATE, inputs, oval: hash(oval), repeats: 2, groups };
  writeFileSync(process.argv[2], JSON.stringify(data) + "\n", { flag: "wx" });
}
