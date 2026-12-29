#!/usr/bin/env node
// Offline site comparison. No ranking, track writes, replay or browser settings.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PIT_APPROACHES } from "../worker/public/js/pit-route.js";
import { addPitEntryPaint } from "../worker/public/js/race-day-world.js";
import { buildTrackKinematics } from "../worker/public/js/ai-race.js";
import { racingLine } from "../worker/public/js/rival-pace.js";
import {
  buildWorldLayout, fnv1a64, packWorldColliders, parseTrackBytes, previewPitSide, WORLD_LAYOUT_VERSION,
} from "../worker/public/js/world-colliders.js";

const round = x => Math.round(x * 1000) / 1000;
const sideName = s => s === 1 ? "left" : "right";

// Sweep a 5.6 x 2 m rectangle over the entire straight chord. Its union is
// one longer rectangle, not just circles at the endpoints. Return a lower
// bound on plan-view clearance from the best of the four separating axes.
function sweep(a, b, length, obstacles, closest, parked) {
  const x = parked ? parked[0] : (b[0] - a[0]) / length, z = parked ? parked[2] : (b[2] - a[2]) / length;
  const half = length / 2 + 2.8, radius = Math.hypot(half, 1);
  for (const c of obstacles) {
    const dx = (a[0] + b[0]) / 2 - c.pos[0], dz = (a[2] + b[2]) / 2 - c.pos[2];
    // At least one of the two orthogonal car axes sees d / sqrt(2).
    if (Math.hypot(dx, dz) > Math.SQRT2 * (radius + c.radius + Math.max(0, closest.gap))) continue;
    const u = c.cos, v = c.sin;
    const gap = (i, j) => Math.abs(dx * i + dz * j)
      - Math.abs(i * x + j * z) * half - Math.abs(j * x - i * z)
      - Math.abs(i * u + j * v) * c.half[0] - Math.abs(j * u - i * v) * c.half[2];
    const d = Math.max(gap(x, z), gap(-z, x), gap(u, v), gap(-v, u));
    if (d < closest.gap) { closest.gap = d; closest.object = c.name; }
  }
}

function features(track, world, key, geom) {
  const route = world.pitLane[key], { lineOff, distance } = world.guide;
  const entry = key === "entry", dir = entry ? -1 : 1;
  const clearance = offsets => {
    let room = Infinity;
    for (let i = route.trackIdx; i >= 0 && i < track.S; i += dir) {
      if (Math.abs(distance[i] - distance[route.trackIdx]) > 50) break;
      room = Math.min(room, track.width[i] / 2 - world.pitLane.sideOut * offsets[i]);
    }
    return room;
  };
  const choice = Number((world.circuit >> (entry ? 8n : 10n)) & 3n);
  return { requested: world.pitPreview?.[key] ?? PIT_APPROACHES[choice].name, actual: route.name,
    distanceM: round(route.distance), guideToEdgeM: clearance(lineOff),
    dryToEdgeM: clearance(racingLine(track, geom).off), wetToEdgeM: clearance(racingLine(track, geom, true).off) };
}

export function inspectSite(track, world, requested, geom = buildTrackKinematics(track)) {
  const lane = world?.pitLane;
  if (!lane) return { side: null, flags: ["no lane"], review: [] };
  const flags = new Set(), review = [], segments = {};
  if (lane.sideOut !== requested) flags.add("side fallback");
  if (world.standDefs.find(s => s.isMain)?.out !== -lane.sideOut) flags.add("opposing stand missing");
  const obstacles = [...world.worldColliders, ...track.props].map((c, i) => ({
    ...c, cos: Math.cos(c.yaw), sin: -Math.sin(c.yaw), radius: Math.hypot(c.half[0], c.half[2]),
    name: c.id ? "world:" + c.id : "prop:" + (i - world.worldColliders.length),
  }));
  const path = lane.waypoints;
  // Include the joins at both apron mouths in the turn check.
  for (const key of ["entry", "apron", "exit"]) {
    const first = lane.entryPts.length - 1, last = path.length - lane.exitPts.length;
    const lo = key === "entry" ? 0 : key === "apron" ? first : last;
    const hi = key === "entry" ? first : key === "apron" ? last : path.length - 1;
    let grade = 0, lateral = 0;
    const closest = { gap: Infinity };
    for (let i = lo; i < hi; i++) {
      const a = path[i], b = path[i + 1], dx = b[0] - a[0], dz = b[2] - a[2];
      const length = Math.hypot(dx, dz);
      if (!(dx * lane.th0[0] + dz * lane.th0[2] > 0)) { flags.add(key + " folded"); continue; }
      sweep(a, b, length, obstacles, closest);
      grade = Math.max(grade, Math.abs(b[1] - a[1]) / length);
      if (i > 0) {
        const p = path[i - 1], x = a[0] - p[0], z = a[2] - p[2];
        const curvature = 2 * Math.abs(x * dz - z * dx) / (Math.hypot(x, z) * length * Math.hypot(x + dx, z + dz));
        lateral = Math.max(lateral, lane.speedLimitMps ** 2 * curvature);
      }
    }
    if (![grade, lateral, closest.gap].every(Number.isFinite)) flags.add(key + " incomplete");
    if (grade > .12) flags.add(key + " grade");
    if (lateral > 16) flags.add(key + " turn");
    if (closest.gap < .20) flags.add(key + " obstruction");
    segments[key] = { gradePct: round(100 * grade), lateralMps2: round(lateral),
      clearanceM: round(closest.gap), nearest: closest.object };
    if (key !== "apron") {
      const f = features(track, world, key, geom);
      if (world.pitPreview && f.requested !== f.actual) flags.add(key + " fallback");
      for (const line of ["guide", "dry", "wet"]) {
        const metric = line + "ToEdgeM";
        if (!Number.isFinite(f[metric])) flags.add(key + " incomplete");
        else if (f[metric] < 3.6) review.push(key + " near " + line + " line");
        f[metric] = round(f[metric]);
      }
      Object.assign(segments[key], f);
    }
  }
  if (world.pitPreview) segments.service = checkFit(track, world, obstacles, flags);
  return { side: sideName(lane.sideOut), flags: [...flags], review, ...segments };
}

// Check the fitted world, including the physical wall and sign colliders in
// the path sweep above. A parked car points down the row at each service box.
function checkFit(track, world, obstacles, flags) {
  const lane = world.pitLane, closest = { gap: Infinity }, paint = [];
  const ground = ([x, y, z]) => Math.abs(y - world.sampleGroundHeight(x, z)) <= .001;
  if (!lane.waypoints.every(ground)) flags.add("path height");
  for (const { pos } of lane.boxes) {
    if (!ground(pos)) flags.add("box height");
    sweep(pos, pos, 0, obstacles, closest, lane.th0);
  }
  if (!Number.isFinite(closest.gap) || closest.gap < .20) flags.add("box clearance");
  addPitEntryPaint(paint, track, world);
  if (!paint.length || !paint.every(Number.isFinite)) flags.add("no approach mark");
  return { boxes: lane.boxes.length, clearanceM: round(closest.gap), nearest: closest.object };
}

const routeDigest = world => createHash("sha256").update(JSON.stringify(world.pitLane)).digest("hex");
const digest = world => createHash("sha256").update(packWorldColliders(world.worldColliders)).digest("hex");

export function compareSites(bytes) {
  const track = parseTrackBytes(bytes);
  if (!track) throw Error("Invalid TRK1");
  const official = buildWorldLayout(track), geom = buildTrackKinematics(track);
  const candidate = previewPitSide(track, 1);
  return {
    worldVersion: WORLD_LAYOUT_VERSION,
    track: fnv1a64(bytes).toString(16).padStart(16, "0"),
    official: official.pitLane ? sideName(official.pitLane.sideOut) : null,
    officialColliders: digest(official),
    previewColliders: digest(candidate),
    right: inspectSite(track, official, -1, geom),
    left: inspectSite(track, candidate, 1, geom),
  };
}

// Offline only. Never change a public layout or silently count a shorter
// fitted route as the requested profile. Retain every failed combination.
export function compareProfiles(bytes) {
  const track = parseTrackBytes(bytes);
  if (!track) throw Error("Invalid TRK1");
  const geom = buildTrackKinematics(track), original = buildWorldLayout(track);
  const lane = original.pitLane, official = lane && {
    sideOut: lane.sideOut, entry: lane.entry.name, exit: lane.exit.name,
  };
  const choices = [];
  for (const sideOut of [-1, 1]) for (const { name: entry } of PIT_APPROACHES) {
    for (const { name: exit } of PIT_APPROACHES) {
      const request = { sideOut, entry, exit };
      const world = previewPitSide(track, sideOut, request);
      const site = inspectSite(track, world, sideOut, geom);
      const minEdgeM = site.side && Math.min(...[site.entry, site.exit].flatMap(end =>
        [end.guideToEdgeM, end.dryToEdgeM, end.wetToEdgeM]));
      choices.push({ request, ...site, minEdgeM, colliders: digest(world), route: routeDigest(world) });
    }
  }
  const changes = ({ request }) => ["sideOut", "entry", "exit"].filter(k => request[k] !== official?.[k]).length;
  const clear = choices.filter(c => !c.flags.length && !c.review.length);
  clear.sort((a, b) => b.minEdgeM - a.minEdgeM || changes(a) - changes(b));
  // Short sweeps often leave the most room. Keep the best entry for
  // each exit on each side so a designer can also try the longer routes.
  const shortlist = [];
  for (const { request } of clear) {
    if (!shortlist.some(r => r.sideOut === request.sideOut && r.exit === request.exit)) shortlist.push(request);
  }
  const officialColliders = digest(original), officialRoute = routeDigest(original);
  const keep = clear.some(c => c.colliders === officialColliders && c.route === officialRoute);
  return {
    worldVersion: WORLD_LAYOUT_VERSION, track: fnv1a64(bytes).toString(16).padStart(16, "0"),
    official, officialColliders, officialRoute, shortlist,
    decision: keep ? "retain" : clear.length ? "preview" : "hold",
    selected: keep || !clear.length ? official : clear[0].request,
    choices,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = fileURLToPath(new URL("../assets/tracks/", import.meta.url));
  const files = process.argv.slice(2);
  const profiles = files[0] === "--profiles";
  if (profiles) files.shift();
  if (!files.length) {
    const dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
    for (const name of dirs.map(d => d.name).sort()) files.push(join(root, name, "track.bin"));
  }
  const seen = new Set();
  for (const file of files) {
    const bytes = readFileSync(file), hash = fnv1a64(bytes);
    if (seen.has(hash)) continue;
    seen.add(hash);
    console.log(JSON.stringify({ file: relative(process.cwd(), file), ...(profiles ? compareProfiles(bytes) : compareSites(bytes)) }));
  }
}
