#!/usr/bin/env node
// Does the surface map say what the game draws? (docs/DRIVING-NEXT.md §5 and §14, package 1.)
//
//   node tools/surface-agree.mjs [circuit ...] [--depth 30] [--limit 0.99]
//
// Circuits are names of tools/fixtures/surface (default: the four rotation circuits). For each:
//
//  1. Folds. A band measured sideways from the centreline describes ground only as far as that ground is nearer to
//     its own piece of road than to any other. The tool lays bands of 8, 15 and --depth metres beyond the edge and
//     reports how much of them is unambiguous. This decided the depth of the bands in the file format.
//
//  2. Agreement. Every 5 cm across the road and its verges, at every station, the material of the map (the generator's
//     bytes, read by worker/public/js/surface-map.js) is compared with what the game draws there. "What the game draws"
//     is worked out here from the game's own functions wherever the picture is decided by one that can be called
//     (smoothedCurvature, circuitGuide, paintedKerbs, rimRule, roadSurfaces, the braking zones of buildWorldLayout),
//     and from numbers read by hand out of its shaders and mesh builders where it is not (the white line and the soil of
//     trackside-edge.js, the gravel beds of ambience.js, the turf of track.js). It is no comparison of pixels.
//     The pit entry, lane and exit are asphalt the game lays by the hash of the circuit's file (PitLaneManager.project
//     says where). The generator cannot know that hash, so the map has grass or soil there: counted as a difference.
//
// Exit 1 when a circuit agrees on less than --limit of the area, or when a station differs inside the white lines by
// more than two of the 5 cm steps. Band edges are whole centimetres in the file and two lane borders lie in there, so
// a single step may fall on the other side of a border; a lane of another asphalt would be metres.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MATERIALS } from "../worker/public/js/materials.js";
import { parseSurfaceMap, surfaceAt, groundAt } from "../worker/public/js/surface-map.js";
import { roadSurfaces, BOOK } from "../worker/public/js/surface-looks.js";
import { KERB_KAPPA, circuitGuide, parseTrack, smoothedCurvature } from "../worker/public/js/track.js";
import { paintedKerbs, rimRule } from "../worker/public/js/trackside-edge.js";
import { buildWorldLayout, inferCircuitBiome } from "../worker/public/js/world-colliders.js";
import { PitLaneManager } from "../worker/public/js/pit-lane.js";
import { storedTwin } from "./v3-twin.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : Number(args.splice(i, 2)[1]); };
const DEPTH = opt("depth", 30), LIMIT = opt("limit", 0.99);
const names = args.length ? args : ["rot-916936", "rot-916937", "rot-916938", "rot-916939"];
const NAME = MATERIALS.materials.map((m) => m.name);
const SHOULDER = 8, STEP = 0.05;

function frame(track) {
  const n = track.S, side = new Array(n);
  for (let i = 0; i < n; i++) {
    const u = track.up[i], t = track.tangent[i];
    const x = u[1] * t[2] - u[2] * t[1], y = u[2] * t[0] - u[0] * t[2], z = u[0] * t[1] - u[1] * t[0], l = Math.hypot(x, y, z) || 1;
    side[i] = [x / l, y / l, z / l];
  }
  return side;
}

/** Share of bands `depth` m deep that is nearer to its own station than to any road more than three stations away. */
function folds(track, side, depth) {
  const n = track.S, c = track.center;
  let whole = 0, clear = 0, total = 0, shallow = depth;
  for (let i = 0; i < n; i++) for (const sign of [-1, 1]) {
    let reach = depth;
    for (let d = 0.5; d <= depth + 1e-9; d += 0.5) {
      const lat = track.width[i] / 2 + d, px = c[i][0] + side[i][0] * sign * lat, pz = c[i][2] + side[i][2] * sign * lat;
      let folded = false;
      for (let j = 0; j < n && !folded; j++) {
        const gap = Math.abs(j - i);
        if (Math.min(gap, n - gap) > 3 && (c[j][0] - px) ** 2 + (c[j][2] - pz) ** 2 < lat * lat * (1 - 1e-5) - 1e-3) folded = true;
      }
      if (folded) { reach = d - 0.5; break; }
    }
    whole += reach >= depth; clear += reach; total += depth; shallow = Math.min(shallow, reach);
  }
  return { whole: whole / (2 * n), clear: clear / total, shallow };
}

/** What the game draws: f(station, lateral) -> material name. */
function picture(track) {
  const n = track.S, kappa = smoothedCurvature(track), guide = circuitGuide(track, kappa), distance = guide.distance;
  // A circuit without a TRX1 chunk gets its landscape from the hash of its file, which the generator cannot know.
  const city = track.ext?.character === "street", desert = inferCircuitBiome(track) === "moab", ground = desert ? "dirt" : "grass";
  const raised = (s) => Math.abs(kappa[s]) > KERB_KAPPA;
  const painted = new Uint8Array(n * 2);
  for (const r of paintedKerbs({ n, distance, kappa, turns: guide.turns, raised, clear: (s) => distance[s] < 90 || distance[n] - distance[s] < 90 })) {
    for (let j = 0; j < r.len; j++) painted[((r.start + j) % n) * 2 + (r.sign > 0 ? 0 : 1)] = 1;
  }
  const paintedAt = (s, sign) => painted[s * 2 + (sign > 0 ? 0 : 1)] === 1;
  const rim = rimRule({ n, distance, city, kerbAt: (s, sign) => raised(s) || paintedAt(s, sign) });
  const lanes = roadSurfaces({ length: distance[n], seed: n });
  const layout = buildWorldLayout(track), pit = layout.pitLane ? new PitLaneManager(layout.pitLane) : null;
  // ambience.js: gravel outside the four hardest braking zones, rounded at both ends
  const beds = new Map(), side = frame(track);
  if (!city) {
    let step = 0;
    for (let i = 0; i < n; i++) { const a = track.center[i], b = track.center[(i + 1) % n]; step += Math.hypot(b[0] - a[0], b[2] - a[2]) / n; }
    for (const z of layout.zones.slice(0, 4)) {
      const p = z.peakIdx, t = track.tangent[p], t2 = track.tangent[(p + 1) % n];
      const inside = Math.sign((t2[0] - t[0]) * side[p][0] + (t2[1] - t[1]) * side[p][1] + (t2[2] - t[2]) * side[p][2]) || 1;
      const i0 = (z.start - 3 + n) % n, len = Math.min(n, z.len + 6);
      for (let s = 0; s < len; s++) {
        const i = (i0 + s) % n;
        let near = false;
        for (let dk = -2; dk <= 2; dk++) near ||= raised((i + dk + n) % n);
        const dIn = Math.min(SHOULDER * 0.45, near ? 2.08 : 0.50), dOut = Math.max(dIn + 1.2, SHOULDER * 0.94);
        const toEnd = Math.min(s, len - 1 - s) * step - 1.5, half = Math.max(0.3, (dOut - dIn) * 0.5), middle = (dIn + dOut) * 0.5;
        const round = toEnd <= 0 ? 0 : Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, toEnd / (half + 7))) ** 2));
        const reach = half * round - (toEnd < 0 ? -toEnd : 0) + 0.14; // the stones cover half the ground there
        if (reach >= 0.15) beds.set(i, { sign: -inside, from: middle - reach, to: middle + reach });
      }
    }
  }
  return (s, lat) => {
    const sign = lat >= 0 ? 1 : -1, half = track.width[s] / 2, out = Math.abs(lat) - half;
    if (out > 0.30 && pit?.project([track.center[s][0] + side[s][0] * lat, 0, track.center[s][2] + side[s][2] * lat]).onPitAsphalt) return "pit asphalt";
    if (out < -0.345) {
      const cell = Math.min(BOOK.cells - 1, Math.floor((distance[s] / distance[n]) * BOOK.cells));
      const name = lanes(((cell + 0.5) / BOOK.cells) * distance[n], Math.max(0, Math.min(2, Math.floor(3 * (lat / half + 1) / 2)))).name;
      return name === "patch" ? "asphalt-new" : name === "asphalt-old" ? "asphalt" : name;
    }
    if (out < -0.135) return "paint";
    if (out < 0) return "asphalt";
    const bed = beds.get(s);
    const gravel = bed && bed.sign === sign && out >= bed.from && out < bed.to;
    if (raised(s) || paintedAt(s, sign)) {
      if (out < 1.1) return "kerb";
      if (!gravel && out < 1.1 + (raised(s) ? 1.0 : 0.92) && (raised(s) || !city)) return "turf";
    } else if (!gravel || out < bed.from) {
      if (out < 0.30) return rim(s, sign) ? "concrete" : "asphalt";
      if (out < 1.30) return city ? "cobbles" : "dirt";
    }
    return gravel ? "gravel" : city ? "cobbles" : ground;
  };
}

let failed = false;
for (const name of names) {
  const bytes = storedTwin(name), track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  track.bytes = bytes;
  const map = parseSurfaceMap(bytes), side = frame(track), n = track.S;
  console.log(`\n${name}: ${n} stations, ${track.ext?.character ?? "no character"}, ${track.ext?.biome ?? `no biome in the file, drawn as ${inferCircuitBiome(track)}`}`);
  for (const depth of [SHOULDER, 15, DEPTH]) {
    const f = folds(track, side, depth);
    console.log(`  bands ${String(depth).padStart(2)} m deep: ${(100 * f.whole).toFixed(1)} % of the station sides whole, ${(100 * f.clear).toFixed(1)} % of the area unambiguous, shallowest ${f.shallow.toFixed(1)} m`);
  }
  const drawn = picture(track), guide = circuitGuide(track);
  let same = 0, all = 0, insideWrong = 0, insideAll = 0, insideWorst = 0, pitArea = 0;
  const wrong = new Map();
  for (let s = 0; s < n; s++) {
    const half = track.width[s] / 2, long = guide.distance[s + 1] - guide.distance[s];
    let insideHere = 0;
    for (let lat = -(half + SHOULDER) + STEP / 2; lat < half + SHOULDER; lat += STEP) {
      const at = surfaceAt(map, s, lat);
      const mapped = NAME[at ? at.material : groundAt(map, track.center[s][0] + side[s][0] * lat, track.center[s][2] + side[s][2] * lat)];
      const seen = drawn(s, lat), area = STEP * long, inside = Math.abs(lat) < half - 0.345;
      all += area; insideAll += inside ? area : 0;
      if (seen === "pit asphalt") pitArea += area;
      if (mapped === seen) same += area;
      else {
        insideWrong += inside ? area : 0;
        const key = `the map says ${mapped}, the game draws ${seen}`;
        if (inside) insideHere += STEP;
        wrong.set(key, (wrong.get(key) ?? 0) + area);
      }
    }
    insideWorst = Math.max(insideWorst, insideHere);
  }
  console.log(`  agreement: ${(100 * same / all).toFixed(2)} % of ${all.toFixed(0)} m2 (road and 8 m beside it); inside the white lines ${(100 * (1 - insideWrong / insideAll)).toFixed(2)} %`);
  for (const [key, area] of [...wrong].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`    ${area.toFixed(0).padStart(6)} m2  ${key}`);
  console.log(`  widest difference inside the white lines at one station: ${(100 * insideWorst).toFixed(0)} cm`);
  console.log(`  pit asphalt within 8 m of the road, which the map does not hold: ${pitArea.toFixed(0)} m2 (without it the agreement would be ${(100 * same / (all - pitArea)).toFixed(2)} %)`);
  if (same / all < LIMIT || insideWorst > 2.5 * STEP) failed = true;
}
console.log(failed ? "\nFAIL: below the limit, or a difference inside the white lines" : `\nok: every circuit agrees on at least ${100 * LIMIT} % of the area, and inside the white lines but for the rounding of a band edge`);
process.exit(failed ? 1 : 0);
