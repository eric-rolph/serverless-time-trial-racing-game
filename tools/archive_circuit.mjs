#!/usr/bin/env node
// Keeps the circuit that is about to end: the track, its times and medals, the house laps and the three fastest laps.
// Run it before the next circuit is deployed. It only reads from the live site, never writes to it.
//
//   node tools/archive_circuit.mjs [--site https://...] [--next new-track.bin] [--out worker/public/archive]
//
// Exit 0: archived, or nothing to do because --next is the circuit that is live. Exit 1: failed. Nothing is left
// half-written then, and the rotation goes on without.
//
// Names and keys of players are left out on purpose: a board is public for three days, an archive for ever.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { medalFor } from "../worker/public/js/house-laps.js";
import { replayMatchesTime } from "../worker/public/js/lap.js";
import { packLog } from "../worker/public/js/lap-store.js";
import { circuitGuide, fnv1a64, inferCircuitBiome, parseTrack } from "../worker/public/js/track.js";

export const KEEP_DRIVABLE = 40;
const REPLAYS = 3, OUTLINE_POINTS = 72, TRIES = 3, TIMEOUT_MS = 20_000;
const PERIOD_MS = 3 * 86_400_000, SEED_OFFSET = 910_000; // worker/src/integrity.ts currentRotationInfo()
const SITE = "https://sttr-referee.ericrolph.workers.dev";

const hex = (n) => n.toString(16).padStart(16, "0");

/** The seed of the period a circuit was live in: its own, but for a guest that stood in for that period's circuit. */
export function periodOf(seed, guests = readFileSync(new URL("../assets/guest-circuits.txt", import.meta.url), "utf8")) {
  const line = guests.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).find((l) => l[1] === seed);
  return line ? line[0] : seed;
}

async function get(url, { missing = false } = {}) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (r.ok) return r;
      await r.body?.cancel();
      if (r.status === 404 && missing) return null;
      throw new Error(`${new URL(url).pathname} answered ${r.status}`);
    } catch (error) {
      if (i >= TRIES) throw error;
      await new Promise((next) => setTimeout(next, 1000 * i));
    }
  }
}

/** The circuit from above, north up, in a box of 100 by 100: enough for a small map. */
export function outlineOf(track) {
  const step = Math.max(1, track.S / OUTLINE_POINTS), points = [];
  for (let s = 0; s < track.S; s += step) { const c = track.center[Math.floor(s)]; points.push([c[0], c[2]]); }
  const low = [0, 1].map((k) => Math.min(...points.map((p) => p[k]))), high = [0, 1].map((k) => Math.max(...points.map((p) => p[k])));
  const scale = 100 / Math.max(high[0] - low[0], high[1] - low[1], 1);
  return points.map((p) => p.map((v, k) => Math.round(((v - (low[k] + high[k]) / 2) * scale + 50) * 10) / 10));
}

/** Take one circuit from `site` into `out`. Resolves with its line in the index, or null when `next` is the same one. */
export async function archiveCircuit({ site, out, next = null, now = Date.now(), say = () => {} }) {
  const response = await get(`${site}/api/track/current`), bytes = new Uint8Array(await response.arrayBuffer());
  const id = hex(fnv1a64(bytes));
  if (next && hex(fnv1a64(Uint8Array.from(next))) === id) return null;

  const track = parseTrack(bytes.buffer), board = await (await get(`${site}/api/leaderboard?track=${id}`)).json();
  if (board.track !== id || !Array.isArray(board.entries) || !/^[0-9a-f]{16}$/.test(board.sim)) throw new Error("The standings are not those of this circuit");
  const sim = board.sim, seed = periodOf(track.ext?.seed), rotates = Number.isInteger(seed) && seed >= SEED_OFFSET;
  // This checkout can already describe the next layout. Only the departing
  // referee can identify the solids used by the standings and their ghosts.
  const event = response.headers.get("x-event-hash");
  const layout = Number(/-w([1-9]\d*)$/.exec(event)?.[1]);
  if (!Number.isSafeInteger(layout) || event !== `${id}-${sim}-w${layout}` || board.event !== event) {
    throw new Error("The track and standings do not identify the same event.");
  }
  const folder = join(out, id), part = `${folder}.part`, saved = join(folder, "meta.json");
  if (existsSync(saved)) {
    const old = JSON.parse(readFileSync(saved, "utf8"));
    if (old.sim !== sim || old.layout !== layout) throw new Error("This circuit already holds a different event in the archive.");
  }
  const houseText = await get(`${site}/house/${id}-${sim}.json`, { missing: true }).then((r) => r?.text());
  let house = null;
  try { house = houseText ? JSON.parse(houseText) : null; } catch { say("The house laps cannot be read and are left out."); }
  if (house && (house.track !== id || house.sim !== sim || (house.layout != null && house.layout !== layout))) {
    say("The house laps belong to another event and are left out.");
    house = null;
  }

  // Do not leave a publishable partial folder if a deployment changes mid-read.
  const files = [["track.bin", bytes]];
  if (house) {
    files.push([`${id}-${sim}.json`, houseText]);
    for (const lap of house.laps) {
      const name = `${id}-${sim}-${lap.medal}.lap`;
      files.push([name, new Uint8Array(await (await get(`${site}/house/${name}`)).arrayBuffer())]);
    }
  }
  const times = house && { author: house.referenceMs, gold: house.gold, silver: house.silver, bronze: house.bronze };
  const ranked = [...board.entries].filter((e) => Number.isInteger(e.ms) && e.ms > 0).sort((a, b) => a.ms - b.ms);
  const standings = ranked.map((e, i) => ({ rank: i + 1, ms: e.ms, medal: medalFor(e.ms, times) }));
  const replays = [];
  let legacyReplay = false;
  for (const [i, e] of ranked.slice(0, REPLAYS).entries()) {
    try {
      const r = await get(`${site}/api/replay?track=${id}&player=${String(e.pubkey).slice(0, 16)}&event=${event}`, { missing: true });
      if (!r) continue;
      const source = r.headers.get("x-event-hash");
      if (source === null) legacyReplay = true;
      else if (source !== event) {
        await r.body?.cancel();
        throw new Error("Replay belongs to another event.");
      }
      const log = new Uint8Array(await r.arrayBuffer());
      if (!replayMatchesTime(log, e.ms)) throw new Error("Replay time differs from the standings.");
      const file = `p${i + 1}.lap`;
      files.push([file, await packLog(log)]);
      replays.push({ rank: i + 1, ms: e.ms, file });
    } catch (error) { say(`Replay ${i + 1} is left out: ${error.message}`); }
  }
  if (legacyReplay) {
    // Older Workers do not tag replay responses. Check the deployment again.
    const check = await get(`${site}/api/track/current`);
    await check.body?.cancel();
    if (check.headers.get("x-event-hash") !== event) throw new Error("The live event changed during the archive.");
  }
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  for (const [name, data] of files) writeFileSync(join(part, name), data);
  writeFileSync(join(part, "meta.json"), JSON.stringify({ v: 1, id, sim, layout, times, standings, replays }) + "\n");

  const startsAt = rotates ? (seed - SEED_OFFSET) * PERIOD_MS : null;
  const line = {
    id, sim, name: track.ext?.name || "Unnamed circuit", character: track.ext?.character ?? "", venue: inferCircuitBiome(track, fnv1a64(bytes)),
    startsAt: startsAt && new Date(startsAt).toISOString(), endsAt: new Date(startsAt ? Math.min(now, startsAt + PERIOD_MS) : now).toISOString(),
    lengthM: Math.round(track.length ?? lengthOf(track)), turns: circuitGuide(track).turns.length, outline: outlineOf(track),
    laps: standings.length, bestMs: standings[0]?.ms ?? null, drivable: true,
  };

  // Everything is here: now put it in place, the index last
  rmSync(folder, { recursive: true, force: true });
  renameSync(part, folder);
  const file = join(out, "index.json"), before = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).circuits : [];
  const circuits = [line, ...before.filter((c) => c.id !== id)].sort((a, b) => b.endsAt.localeCompare(a.endsAt));
  for (const [i, c] of circuits.entries()) {
    if (i < KEEP_DRIVABLE || !c.drivable) continue;
    c.drivable = false; // the outline and the times stay
    for (const name of readdirSync(join(out, c.id))) if (name !== "meta.json") rmSync(join(out, c.id, name));
  }
  writeFileSync(`${file}.part`, JSON.stringify({ v: 1, circuits }) + "\n");
  renameSync(`${file}.part`, file);
  return line;
}

function lengthOf(track) {
  let sum = 0;
  for (let i = 0; i < track.S; i++) {
    const a = track.center[i], b = track.center[(i + 1) % track.S];
    sum += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  return sum;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), option = (name, or) => (args.includes(name) ? args[args.indexOf(name) + 1] : or);
  const repo = dirname(dirname(fileURLToPath(import.meta.url))), next = option("--next", "");
  try {
    const line = await archiveCircuit({
      site: option("--site", process.env.WORKER_URL || SITE).replace(/\/$/, ""), out: option("--out", join(repo, "worker/public/archive")),
      next: next ? readFileSync(next) : null, say: (text) => console.error(text),
    });
    console.log(line ? `Archived ${line.name} (${line.id}): ${line.laps} times, best ${line.bestMs ?? "none"} ms` : "The live circuit stays: nothing to archive.");
  } catch (error) {
    console.error(`The archive step failed: ${error.message}`);
    process.exit(1);
  }
}
