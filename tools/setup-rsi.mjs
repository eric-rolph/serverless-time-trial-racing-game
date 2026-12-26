#!/usr/bin/env node
// Bounded coordinate search through the same legal setup grid as a driver.
// Usage: node tools/setup-rsi.mjs track.bin report.json [--wet]
// A report contains settings and measurements only. No input log is exported.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { STOCK, validSetup } from "../worker/public/js/car-setup.js";
import { KERNEL } from "../worker/public/js/car-data.js";
import { guideLap, guidePace } from "../worker/public/js/guide-lap.js";
import { PaceBook } from "../worker/public/js/pace.js";
import { Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { fnv1a64, parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders, WORLD_LAYOUT_VERSION } from "../worker/public/js/world-colliders.js";

const key = s => [s.wing, s.bias, s.gearing].join("/");
const errorText = e => e instanceof Error ? e.message : String(e);

// Each new neighbourhood starts at the winner of the previous one.
// Stop after three rounds, if no improvement is found, or on a failed replay.
export async function improve(evaluate, verify) {
  const seen = new Map(), decisions = [];
  async function measure(setup) {
    const id = key(setup);
    if (!seen.has(id)) seen.set(id, { setup, ...await evaluate(setup) });
    return seen.get(id);
  }
  let current = await measure(STOCK);
  if (!Number.isSafeInteger(current.ticks) || current.ticks < 1) throw Error(current.error || "No valid stock lap");
  await verify(current);
  for (let i = 0; i < 3; ++i) {
    let best = current;
    for (const field of Object.keys(STOCK)) {
      for (const step of [-1, 1]) {
        const setup = { ...current.setup, [field]: current.setup[field] + step };
        if (!validSetup(setup)) continue;
        const run = await measure(setup);
        if (Number.isSafeInteger(run.ticks) && run.ticks > 0 && run.ticks < best.ticks) best = run;
      }
    }
    if (best === current) break;
    await verify(best);
    decisions.push({ from: current.setup, to: best.setup, savedTicks: current.ticks - best.ticks });
    current = best;
  }
  return { recommended: current, decisions, attempts: [...seen.values()] };
}

async function tune(file, out, wet) {
  if (!file || !out) throw Error("Expected track.bin and a new report.json path");
  const bytes = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== KERNEL) throw Error("Rebuild the response table first");
  const module = await WebAssembly.compile(bytes);
  const track = parseTrack(Uint8Array.from(readFileSync(file)).buffer);
  const hash = fnv1a64(track.bytes), colliders = buildWorldColliders(track);
  const book = new PaceBook("", track.bytes.buffer, true, wet);
  const drive = async setup => {
    const sim = await Sim.instantiate(module);
    const log = await guideLap(sim, track, { setup, wet, background: true, colliders });
    if (sim.limits().count || sim.damage(0) > 0) throw Error("Track limit or contact");
    return { ticks: sim.lapTimeTicks(), hash: sim.stateHash().toString(16), log };
  };
  const result = await improve(async setup => {
    try {
      const { ticks, hash } = await drive(setup);
      return { ticks, hash };
    } catch (e) {
      if (!/Guide lap unavailable|Track limit or contact/.test(errorText(e))) throw e;
      return { error: errorText(e) };
    }
  }, async best => {
    // Three independent simulations: candidate, fresh controller run, input-only ghost.
    const check = await drive(best.setup);
    const replay = await book.replay(check.log, hash, { module, background: true, tape: false });
    if (check.ticks !== best.ticks || check.hash !== best.hash || replay.limits ||
        replay.lapTicks !== best.ticks || replay.finalHash.toString(16) !== best.hash)
      throw Error("Setup did not reproduce");
  });
  const report = {
    kernel: KERNEL, track: hash.toString(16).padStart(16, "0"), layout: WORLD_LAYOUT_VERSION,
    wet, driver: guidePace(wet), tickRate: TICK_RATE, ...result,
  };
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(report.track, result.attempts.length, "setups", result.attempts[0].ticks / TICK_RATE,
    "to", result.recommended.ticks / TICK_RATE, "seconds", result.recommended.setup);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await tune(process.argv[2], process.argv[3], process.argv.includes("--wet"));
