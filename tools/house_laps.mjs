#!/usr/bin/env node
// Drives the laps every circuit starts with: a ghost, a target and medals before anybody else has been there.
//
//   node tools/house_laps.mjs <track.bin> [--wasm sim.wasm] [--out worker/public/house]
//
// Writes <track hash>-<kernel hash>.json and four packed logs beside it. The kernel is part of the name because a lap
// is a list of inputs: another kernel would drive it somewhere else.
//
// Exit 0: written. Exit 1: not even one lap could be finished; the game then does without. Exit 2: could not run.
//
// Only repo files and Node 22.18 or later are needed: no npm install, no browser, no network.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeLapFingerprint } from "../worker/src/fingerprint.ts";
import { buildLocalFallbackGrid } from "../worker/public/js/ai-race.js";
import { guideLap, guidePace } from "../worker/public/js/guide-lap.js";
import { MEDALS, medalTimes } from "../worker/public/js/house-laps.js";
import { packLog } from "../worker/public/js/lap-store.js";
import { PaceBook } from "../worker/public/js/pace.js";
import { cornerSplits } from "../worker/public/js/replay.js";
import { Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { circuitGuide, fnv1a64, parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders, WORLD_LAYOUT_VERSION } from "../worker/public/js/world-colliders.js";

const LATERAL = [0.87, 1, 1.13, 1.27, 1.45], BRAKING = [1, 1.3, 1.6]; // times the pace the guide shows learners
const CLIMB = [[1.07, 1.12], [1.025, 1.04]], CLIMBS = 12; // from the best lap on, first in big steps, then in small ones
const HALVINGS = 5; // tries to come close under a medal time
const CLIMB_UNTIL_S = 150, SEARCH_UNTIL_S = 240; // on a slow machine: fewer tries instead of a rotation that waits
const MAX_SECONDS = 175; // the referee counts no lap over 180
const NAMES = 4;
const TRACK_LIMITS = 0x10; // status bit of a lap the referee refuses

const hex = (n) => n.toString(16).padStart(16, "0");

/**
 * Everything for one circuit: { house, laps: Map(medal -> packed log) }, or null when the guide cannot finish it.
 * `quick` tries fewer settings, for tests.
 */
export async function driveHouseLaps(trackBytes, wasm, say = () => {}, { quick = false } = {}) {
  const bytes = Uint8Array.from(trackBytes), track = parseTrack(bytes.buffer), module = await WebAssembly.compile(wasm);
  const colliders = buildWorldColliders(track), pace = guidePace(false), driven = new Map();

  const drive = async (lateral, braking) => {
    const name = `${lateral.toFixed(3)}/${braking.toFixed(3)}`;
    if (driven.has(name)) return driven.get(name);
    let lap = null;
    try {
      const sim = await Sim.instantiate(module), step = sim.step.bind(sim);
      let clean = true;
      sim.step = (...inputs) => {
        const status = step(...inputs);
        if (status & TRACK_LIMITS) clean = false;
        return status;
      };
      const log = await guideLap(sim, track, { background: true, colliders, lateral, braking });
      const ticks = (log.length - 32) / 8;
      if (clean && ticks <= MAX_SECONDS * TICK_RATE) lap = { log, ticks, lateral, braking };
    } catch { /* too fast for this circuit */ }
    driven.set(name, lap);
    say(`  ${name.padStart(14)}  ${lap ? (lap.ticks / TICK_RATE).toFixed(3) : "no valid lap"}`);
    return lap;
  };
  const started = performance.now(), later = (s) => performance.now() - started > s * 1000;
  const best = () => [...driven.values()].filter(Boolean).sort((a, b) => a.ticks - b.ticks)[0];

  for (const l of quick ? LATERAL.slice(0, 2) : LATERAL) for (const b of quick ? [1.3] : BRAKING) await drive(pace.lateral * l, pace.braking * b);
  let tries = quick ? 0 : CLIMBS;
  for (const [l, b] of CLIMB) {
    for (let from = best(), faster = true; from && faster;) {
      faster = false;
      for (const [lateral, braking] of [[from.lateral * l, from.braking], [from.lateral, from.braking * b]]) {
        if (tries-- > 0 && !later(CLIMB_UNTIL_S)) await drive(lateral, braking);
      }
      if (best() !== from) { from = best(); faster = true; }
    }
  }
  const author = best();
  if (!author) return null;

  // Slower laps to race against, each as close under its medal as a few tries bring it
  const referenceMs = Math.round(author.ticks * 1000 / TICK_RATE), times = medalTimes(referenceMs);
  const under = (ms) => [...driven.values()].filter((d) => d && d.ticks * 1000 / TICK_RATE <= ms).sort((a, b) => b.ticks - a.ticks)[0];
  for (const medal of MEDALS) {
    let slow = 1.2, fast = author.lateral;
    for (let i = 0; i < (quick ? 2 : HALVINGS) && !later(SEARCH_UNTIL_S); i++) {
      const middle = (slow + fast) / 2, lap = await drive(middle, pace.braking * 0.8);
      if (lap && lap.ticks * 1000 / TICK_RATE <= times[medal]) fast = middle; else slow = middle;
    }
  }

  const hash = fnv1a64(bytes), guide = circuitGuide(track), book = new PaceBook("", bytes.buffer), laps = new Map();
  const names = houseDrivers(hash), rows = [];
  for (const [i, medal] of ["author", ...MEDALS].entries()) {
    const lap = medal === "author" ? author : under(times[medal]);
    // Driven once more, exactly as the game and the referee do it: what is published has been checked
    const traced = await book.replay(lap.log, hash, { module, background: true, tape: false });
    if (traced.limits) throw new Error(`The ${medal} lap leaves the track`);
    laps.set(medal, await packLog(lap.log));
    rows.push({
      medal, ...names[i], ms: Math.round(lap.ticks * 1000 / TICK_RATE), ticks: lap.ticks,
      corners: cornerSplits(traced.graph, null, guide).map((c) => Math.round(c.time * 1000)),
    });
  }
  const guard = [...driven.values()].filter(Boolean).map(({ log, ticks }) => {
    const view = new DataView(log.buffer, log.byteOffset + 20, ticks * 8);
    const steer = new Int16Array(ticks), throttle = new Uint16Array(ticks), brake = new Uint16Array(ticks);
    for (let t = 0; t < ticks; t++) {
      steer[t] = view.getInt16(8 * t, true); throttle[t] = view.getUint16(8 * t + 2, true); brake[t] = view.getUint16(8 * t + 4, true);
    }
    return { sha256: createHash("sha256").update(log).digest("hex"), fp: computeLapFingerprint(steer, throttle, brake) };
  });
  return {
    house: {
      v: 1, track: hex(hash), sim: hex(fnv1a64(new Uint8Array(wasm))), layout: WORLD_LAYOUT_VERSION,
      referenceMs, ...times, laps: rows, guard,
    },
    laps, tried: driven.size,
  };
}

/** Four of the game's own drivers, others on the next circuit. */
function houseDrivers(hash) {
  const all = buildLocalFallbackGrid({}).rivals.map(({ name, code, team }) => ({ name, code, team }));
  return Array.from({ length: NAMES }, (_, i) => all[(Number(hash % BigInt(all.length)) + i) % all.length]);
}

export function writeHouseLaps({ house, laps }, folder) {
  const base = `${house.track}-${house.sim}`;
  mkdirSync(folder, { recursive: true });
  // The logs first: the game asks for them only after it has read the list
  for (const [medal, pack] of laps) writeFileSync(join(folder, `${base}-${medal}.lap`), pack);
  writeFileSync(join(folder, `${base}.json`), JSON.stringify(house) + "\n");
  return base;
}

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), option = (name, or) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : or);
  const wasm = option("--wasm", join(repo, "assets/practice/ar01.wasm")), out = option("--out", join(repo, "worker/public/house"));
  if (args.length !== 1) {
    console.error("usage: node tools/house_laps.mjs <track.bin> [--wasm sim.wasm] [--out folder]");
    process.exit(2);
  }
  try {
    const started = performance.now(), made = await driveHouseLaps(readFileSync(args[0]), readFileSync(wasm), (line) => console.error(line));
    if (!made) {
      console.error("The guide finished no lap on this circuit: no house laps.");
      process.exit(1);
    }
    const { house } = made, s = (ms) => (ms / 1000).toFixed(1);
    writeHouseLaps(made, out);
    console.log(`House laps ${house.track}-${house.sim}: author ${(house.referenceMs / 1000).toFixed(3)}, gold ${s(house.gold)}, silver ${s(house.silver)}, bronze ${s(house.bronze)}; ` +
      `ghosts ${house.laps.map((l) => (l.ms / 1000).toFixed(1)).join(" ")}; ${house.guard.length} of ${made.tried} laps finished in ${Math.round((performance.now() - started) / 1000)} s`);
  } catch (error) {
    console.error(error);
    process.exit(2);
  }
}
