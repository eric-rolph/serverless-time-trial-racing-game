#!/usr/bin/env node
// How long a set of tyres lasts on a circuit, in the kernel and by the figure its file carries (docs/DRIVING-NEXT.md,
// question 60).
//
//   node tools/tyre-laps.mjs [--wasm physics/out/sim.wasm] [--pace 12] [--race 10] <track.bin or the name of a stored circuit>...
//
// The guide drives the circuit's medium to three quarters of its tread at the life factor of a race of that many laps.
// --pace is how hard it corners (m/s² at low speed; 12 is the steady pace of the races, 10.4 a gentle one). "file" is
// the LIF1 chunk of trackgen/surface_map.py, "rival" what the game's rivals would do without it. All in laps at real
// life. A stored circuit that is version 2 is driven as its version 3 twin and has no figure.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildTrackKinematics } from "../worker/public/js/ai-race.js";
import { lapLoadOf, LIFE_TYRES } from "../worker/public/js/rival-pace.js";
import { mediumLaps } from "../worker/public/js/surface-map.js";
import { raceLifeFactor } from "../worker/public/js/tyre-life.js";
import { parseTrack } from "../worker/public/js/track.js";

const args = process.argv.slice(2), opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wasm = resolve(ROOT, opt("wasm", "physics/out/sim.wasm")), lateral = Number(opt("pace", 12)), race = Number(opt("race", 10)), names = args.splice(0);
const { lasts, stint } = await import("./tyre-stint.mjs");
const { storedTwin } = await import("./v3-twin.mjs");

for (const name of names) {
  const file = existsSync(name) ? new Uint8Array(readFileSync(name)) : storedTwin(name, 127);
  const geom = buildTrackKinematics(parseTrack(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)));
  const factor = raceLifeFactor(race * geom.totalLen), run = await stint({ wasm, file, laps: Math.ceil(60 / factor), compound: 1, life: factor, lateral });
  const real = lasts(run).cliff, worst = run.out.length ? Math.max(...run.out.at(-1).life.flatMap(w => w.slice(0, 3))) : 0;
  const said = mediumLaps(file), rival = 0.75 / (lapLoadOf(geom) * LIFE_TYRES.M.wear);
  console.log(`${name}: C${run.name}, ${(geom.totalLen / 1000).toFixed(2)} km, factor ${factor.toFixed(2)}: the kernel's medium ` +
    (real ? `${(real * factor).toFixed(1)} laps` : `${(100 * worst).toFixed(0)} % worn after ${run.out.length} laps${worst ? `, about ${(0.75 * run.out.length * factor / worst).toFixed(0)}` : ` (${run.why})`}`) +
    `, file ${said ? `${said.toFixed(1)}${real ? ` (${(said / real / factor).toFixed(2)})` : ""}` : "none"}, rival without it ${rival.toFixed(1)}${real ? ` (${(rival / real / factor).toFixed(2)})` : ""}`);
}
