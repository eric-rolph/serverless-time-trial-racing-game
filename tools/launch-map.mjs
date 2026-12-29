#!/usr/bin/env node
// Reproduce the partial-pedal start that exposed the dry/wet timing difference.
// Keep the car in first with direct commands, independent of a controller.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { corpus, verifyTrack } from "./stock-ar01.mjs";
import { straightOval } from "./straight-oval.mjs";
import { STOCK } from "../worker/public/js/car-setup.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders } from "../worker/public/js/world-colliders.js";

const read = file => readFileSync(new URL("../assets/" + file, import.meta.url));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const kernel = read("practice/ar01.wasm"), club = read("tracks/club/track.bin");
verifyTrack(club, corpus.layouts.club);
assert.equal(sha(kernel), corpus.kernelSha256);
assert.equal(TICK_RATE, 400);
const track = parseTrack(Uint8Array.from(club).buffer), oval = straightOval(3000);
const module = new WebAssembly.Module(kernel), colliders = buildWorldColliders(track);
const pedals = [6554,13107,19661,22282,23986,24903,25559,26214,26500,26869,29491,32768,39321,49151,65535];

async function launch(where, wet, setup, throttle) {
  const sim = await Sim.instantiate(module);
  sim.loadTrack(where === "club" ? track.bytes : oval, wet);
  if (where === "club") assert.equal(sim.registerColliders(colliders), colliders.length);
  sim.setSetup(setup);
  const result = { where, wet, setup, throttle, to18Ms: null, readings: [] };
  for (let tick = 1; tick <= 1200; tick++) {
    // Club uses the small steering correction from the non-stock retry test.
    const status = sim.step(where === "club" && tick > 850 ? 320 : 0, throttle, 0, 0);
    assert.equal(status & (STATUS.ERROR | STATUS.OFF_TRACK | STATUS.LIMITS | STATUS.LAP_INVALID), 0);
    const s = sim.state();
    if (s.speed >= 5) result.to18Ms ??= tick * 2.5;
    if (tick === 400 || tick === 940 || tick === 1200) {
      assert.equal(sim.gear(), 1);
      const values = { ms: tick * 2.5, kmh: s.speed * 3.6, rpm: sim.rpm(),
        leftN: sim.tireFx(3), rightN: sim.tireFx(2), leftSlip: s.wheels[3].slipRatio, rightSlip: s.wheels[2].slipRatio };
      assert(Object.values(values).every(Number.isFinite));
      result.readings.push(values);
    }
  }
  return { ...result, hash: sim.stateHash().toString(16) };
}

const rows = [];
for (const where of ["club", "neutral"]) for (const wet of [false, true]) for (const gearing of [1, 0, -3, 3]) {
  const setup = gearing === 1 ? { wing: -1, bias: 2, gearing } : { ...STOCK, gearing };
  for (const pedal of pedals) {
    const first = await launch(where, wet, setup, pedal);
    assert.deepEqual(await launch(where, wet, setup, pedal), first);
    rows.push(first);
    if (where === "club" && gearing === 1 && pedal === 26500)
      console.log(wet ? "Wet" : "Dry", first.to18Ms, "ms to 18 km/h", first.readings[1].kmh, "km/h at 2.35 s");
  }
}
const report = { kernel: sha(kernel), club: sha(club), neutral: sha(oval), repeats: 2, rows };
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(rows.length, "matched starts, each repeated once");
