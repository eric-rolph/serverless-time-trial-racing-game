#!/usr/bin/env node
// Can this circuit go live? Drives a full lap in the referee kernel with the
// real world objects and the game's own guide controller, replays it the way
// the referee does, and checks that the race-day world fits around the road.
//
//   node tools/track_gate.mjs <track.bin> [--wasm sim.wasm] [--json]
//
// Exit 0: every requirement holds (one-line summary; warnings on stderr).
// Exit 1: rejected, with one reason per line. Exit 2: the gate could not run.
//
// Only repo files and Node are needed: no npm install, no browser, no network.

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeCircuitDrsZones } from "../worker/public/js/ai-race.js";
import { CAR } from "../worker/public/js/car-data.js";
import { guideLap } from "../worker/public/js/guide-lap.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";
import { parseSurfaceMap } from "../worker/public/js/surface-map.js";
import {
  COLLIDER_KIND, MAX_WORLD_COLLIDERS, WORLD_COLLIDER_STRIDE, buildWorldLayout, fnv1a64, packWorldColliders, parseTrackBytes,
} from "../worker/public/js/world-colliders.js";

const LAP_SECONDS = [55, 135];      // guide lap; the referee cuts every lap at 180 s
const REFEREE_TICKS = 72_000;       // worker/src/protocol.ts MAX_TICKS
const CAR_WEIGHT_N = CAR.weightN;
const MIN_TYRE_LOAD = 0.45;         // summed over four tyres, as a share of car weight
const SETTLE_TICKS = TICK_RATE;     // the car drops onto its springs in the first second
const QUICK = { lateral: 9.6, braking: 11 }; // the hardest pace this controller holds without mistakes
const QUICK_LIGHT = 0.35;           // warn below this load on the quick lap
const MIN_PIT_BOXES = 7;
const MIN_MAIN_STAND_M = 60;
const MIN_RV_CAMPS = 3;
const MIN_FAN_ZONES = 1;
const MIN_JUMBOTRONS = 1;
const MIN_DRS_ZONES = 2;
const OVERHEAD_M = 4.5;             // higher than this above the road is a gantry, not an obstacle
const PIT_LANE_CLEAR_M = 1.05;      // same clearance as worker/test/race-day-and-pits.test.ts
const KINK = { deg: 26, radius: 40 }; // sharper than the radius but turning less than this is a crease, not a corner
const ZONE_CORNER_DEG = 45;         // nobody passes into a corner that turns less
const RADIUS_REACH = 2;             // samples each way: a listed radius has to hold over 12.5 m of road
const RADIUS_SLACK = 1.6;
const CAR_PATH_M = 1.9;             // the car's body, physics/src/vehicle.c half_extent_x
const FRONT_STEP_M = 0.2;
const VALLEY_OVER_LAND_M = 0.1;

const kindName = kind =>
  Object.keys(COLLIDER_KIND).find(k => COLLIDER_KIND[k] === kind)?.toLowerCase().replaceAll("_", " ") ?? `kind ${kind}`;
const round = (v, digits = 2) => (Number.isFinite(v) ? +v.toFixed(digits) : null);

// ------------------------------------------------------------------ driving
/** One guide lap, measured from outside: the controller itself is untouched. */
async function drive(module, track, colliders, { lateral, braking, forgiving = false } = {}) {
  const sim = await Sim.instantiate(module);
  const m = {
    complete: false, ticks: 0, seconds: 0, maxSpeed: 0, registered: 0, log: null, error: null,
    offTicks: 0, offAt: null, impacts: 0, impactAt: null, impactKind: null,
    minLoad: Infinity, minLoadAt: null, minLoadSpeed: 0, airTicks: 0, airAt: null,
  };
  const { step, state, registerColliders } = sim;
  let now = null, sinceOff = Infinity;
  const metres = () => Math.round((now?.lapProgress ?? 0) * track.S * 2.5);
  sim.registerColliders = list => (m.registered = registerColliders.call(sim, list));
  sim.state = () => (now = state.call(sim));
  sim.step = (steer, throttle, brake, flags) => {
    if (m.ticks >= REFEREE_TICKS) throw new Error(`no finish within the referee's ${REFEREE_TICKS / TICK_RATE} s`);
    const status = step.call(sim, steer, throttle, brake, flags);
    ++m.ticks;
    if (now.speed > m.maxSpeed) m.maxSpeed = now.speed;
    const hits = sim.impacts();
    if (hits.length) {
      m.impactAt ??= metres();
      m.impactKind ??= kindName(hits[0].colliderKind);
      m.impacts += hits.length;
    }
    if (status & STATUS.OFF_TRACK) { ++m.offTicks; m.offAt ??= metres(); sinceOff = 0; } else ++sinceOff;
    // Load after a crash or on grass says nothing about the road, so only a car
    // that has hit nothing and stayed on the road for the last second counts.
    if (m.ticks > SETTLE_TICKS && sinceOff > TICK_RATE && !m.impacts) {
      const load = (sim.tireLoad(0) + sim.tireLoad(1) + sim.tireLoad(2) + sim.tireLoad(3)) / CAR_WEIGHT_N;
      if (load < m.minLoad) { m.minLoad = load; m.minLoadAt = metres(); m.minLoadSpeed = now.speed; }
      if (load < 0.02) { ++m.airTicks; m.airAt ??= metres(); }
    }
    return forgiving ? (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0 : status;
  };
  try {
    m.log = await guideLap(sim, track, { background: true, colliders, lateral, braking });
    m.complete = true;
  } catch (error) {
    m.error = error.message;
  }
  m.seconds = m.ticks / TICK_RATE;
  m.stoppedAt = metres();
  return m;
}

/** The referee's path (worker/src/replay.ts): raw bytes, packed colliders, sim_replay. */
function refereeReplay(module, trackBytes, packed, log) {
  const imports = {};
  for (const im of WebAssembly.Module.imports(module)) {
    if (im.kind === "function") (imports[im.module] ??= {})[im.name] = () => 0;
  }
  const sim = new WebAssembly.Instance(module, imports).exports;
  const put = bytes => {
    const ptr = sim.sim_alloc(bytes.length);
    if (!ptr) throw new Error("sim_alloc failed");
    new Uint8Array(sim.memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  };
  const claim = new DataView(log.buffer, log.byteOffset, log.byteLength);
  const count = claim.getUint32(16, true);
  const trackPtr = put(trackBytes), logPtr = put(log.subarray(20, 20 + 8 * count));
  if (sim.sim_load_track(trackPtr, trackBytes.length) !== 0) throw new Error("the referee cannot load the track");
  if (packed.length && sim.sim_register_colliders(put(packed), packed.length / WORLD_COLLIDER_STRIDE) < 0) {
    throw new Error("the referee rejects the colliders");
  }
  sim.sim_reset();
  const status = sim.sim_replay(logPtr, count) >>> 0;
  const hash = (BigInt(sim.sim_state_hash_hi() >>> 0) << 32n) | BigInt(sim.sim_state_hash_lo() >>> 0);
  return {
    finished: Boolean(status & STATUS.LAP_COMPLETE) && !(status & (STATUS.LAP_INVALID | STATUS.LIMITS)),
    hash,
    same: hash === claim.getBigUint64(20 + 8 * count, true) &&
      sim.sim_lap_time_ticks() === claim.getUint32(28 + 8 * count, true),
  };
}

// ----------------------------------------------------------------- geometry
const boxCorners = ({ pos, yaw, half }) => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => {
    const x = a * half[0], z = b * half[2];
    return [pos[0] + x * c + z * s, pos[2] - x * s + z * c];
  });
};

function pointToSegment([px, pz], [ax, az], [bx, bz]) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}

/** Distance between two convex polygons in plan, negative when they overlap. */
function polygonGap(a, b) {
  let depth = Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x0, z0] = poly[i], [x1, z1] = poly[(i + 1) % poly.length];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 1e-6) continue;
      const nx = (z1 - z0) / len, nz = (x0 - x1) / len;
      let aLo = Infinity, aHi = -Infinity, bLo = Infinity, bHi = -Infinity;
      for (const [x, z] of a) { const d = x * nx + z * nz; aLo = Math.min(aLo, d); aHi = Math.max(aHi, d); }
      for (const [x, z] of b) { const d = x * nx + z * nz; bLo = Math.min(bLo, d); bHi = Math.max(bHi, d); }
      depth = Math.min(depth, aHi - bLo, bHi - aLo);
    }
  }
  if (depth > 0) return -depth;
  let gap = Infinity;
  for (const [p, q] of [[a, b], [b, a]]) {
    for (const point of p) for (let i = 0; i < q.length; i++) {
      gap = Math.min(gap, pointToSegment(point, q[i], q[(i + 1) % q.length]));
    }
  }
  return gap;
}

/** The painted road as one quad per 2.5 m sample, from the same edge line the kernel uses. */
function roadQuads(track) {
  const edge = track.center.map(([x, y, z], i) => {
    const [ux, uy, uz] = track.up[i], [tx, ty, tz] = track.tangent[i];
    let sx = uy * tz - uz * ty, sz = ux * ty - uy * tx;
    const sy = uz * tx - ux * tz, k = track.width[i] / 2 / (Math.hypot(sx, sy, sz) || 1);
    sx *= k; sz *= k;
    return { left: [x + sx, z + sz], right: [x - sx, z - sz], y };
  });
  return edge.map((a, i) => {
    const b = edge[(i + 1) % edge.length];
    const quad = [a.left, b.left, b.right, a.right];
    const x = quad.reduce((sum, p) => sum + p[0], 0) / 4, z = quad.reduce((sum, p) => sum + p[1], 0) / 4;
    return { quad, x, z, y: Math.max(a.y, b.y), r: Math.max(...quad.map(p => Math.hypot(p[0] - x, p[1] - z))) };
  });
}

function roadClearance(track, boxes) {
  const road = roadQuads(track), overlaps = [];
  let nearest = Infinity;
  for (const box of boxes) {
    const reach = Math.hypot(box.half[0], box.half[2]);
    let worst = Infinity, at = 0, corners = null;
    for (let i = 0; i < road.length; i++) {
      const q = road[i], dx = q.x - box.pos[0], dz = q.z - box.pos[2], near = q.r + reach + 1;
      if (dx * dx + dz * dz > near * near || box.pos[1] - box.half[1] > q.y + OVERHEAD_M) continue;
      const gap = polygonGap(corners ??= boxCorners(box), q.quad);
      if (gap < worst) { worst = gap; at = i; }
    }
    if (worst < nearest) nearest = worst;
    if (worst < 0) overlaps.push({ what: box.what ?? kindName(box.kind), metres: Math.round(at * 2.5), depth: round(-worst) });
  }
  return { nearest, overlaps };
}

function pitLaneBlockers(pitLane, boxes) {
  const hit = [];
  for (const c of boxes) {
    const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
    // Test whole segments against the expanded rotated box. A thin rail
    // can pass between two clear samples. The three axes are the box's
    // two local axes and the normal to the segment.
    const hx = c.half[0] + PIT_LANE_CLEAR_M, hz = c.half[2] + PIT_LANE_CLEAR_M;
    if (pitLane.waypoints.some(([x, y, z], i, path) => {
      if (!i) return false;
      const a = path[i - 1];
      if (c.pos[1] - c.half[1] > Math.max(y, a[1]) + OVERHEAD_M) return false;
      const dx = (x + a[0]) / 2 - c.pos[0], dz = (z + a[2]) / 2 - c.pos[2];
      const sx = (x - a[0]) / 2, sz = (z - a[2]) / 2;
      const u = dx * cy - dz * sy, v = dx * sy + dz * cy;
      const du = sx * cy - sz * sy, dv = sx * sy + sz * cy;
      return Math.abs(u) < hx + Math.abs(du) && Math.abs(v) < hz + Math.abs(dv) &&
        Math.abs(u * dv - v * du) < hx * Math.abs(dv) + hz * Math.abs(du);
    })) hit.push(c.what ?? kindName(c.kind));
  }
  return hit;
}

// ------------------------------------------------------ what the file promises
const DEG = 180 / Math.PI;

/** Does the road really turn where the chunk lists corners and overtaking zones? */
function cornerProblems(track) {
  const { S } = track, corners = track.ext?.corners ?? [], zones = track.ext?.zones ?? [];
  const wrap = i => ((i % S) + S) % S, metres = i => Math.round(i * 2.5);
  const heading = track.tangent.map(([x, , z]) => Math.atan2(x, z));
  // Heading change (positive toward the side vector, like `dir`) and distance to the next sample.
  const turn = heading.map((h, i) => {
    const d = heading[(i + 1) % S] - h;
    return d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
  });
  const step = track.center.map(([x, , z], i) => Math.hypot(track.center[(i + 1) % S][0] - x, track.center[(i + 1) % S][2] - z));
  const real = corners.map(c => {
    const m = wrap(c.i1 - c.i0);
    let sum = 0, bend = 0;
    for (let q = 0; q < m; q++) sum += turn[wrap(c.i0 + q)];
    for (let q = 0; q <= m; q++) {
      let angle = 0, length = 0;
      for (let k = -RADIUS_REACH; k <= RADIUS_REACH; k++) { angle += turn[wrap(c.i0 + q + k)]; length += step[wrap(c.i0 + q + k)]; }
      bend = Math.max(bend, Math.abs(angle) / length);
    }
    return { deg: sum * DEG, radius: 1 / Math.max(bend, 1e-6) };
  });

  const wrong = [];
  corners.forEach((c, k) => {
    const { deg, radius } = real[k], size = Math.abs(deg), name = `corner ${k + 1} (${c.type}, ${metres(c.apex)} m)`;
    if (c.type !== "bend" && size < KINK.deg && c.r < KINK.radius) {
      wrong.push(`${name} is only a kink: it turns ${size.toFixed(0)} degrees at a listed radius of ${c.r} m`);
    } else if (Math.abs(size - c.deg) > Math.max(6, 0.12 * c.deg) || Math.sign(deg) !== c.dir) {
      wrong.push(`${name} is listed as ${c.deg} degrees to side ${c.dir}, the road turns ${size.toFixed(0)} to side ${Math.sign(deg)}`);
    } else if (c.type !== "bend" && radius > RADIUS_SLACK * c.r) {
      wrong.push(`${name} is listed with a radius of ${c.r} m, the road has ${radius.toFixed(0)} m`);
    }
  });

  zones.forEach((zone, z) => {
    // The corners the braking ends at: not yet past the apex, or about to begin.
    let most = -1;
    corners.forEach((c, k) => {
      if (c.type === "bend" || wrap(zone.i1 - c.i0 + 8) > wrap(c.i1 - c.i0) + 16 || wrap(c.apex - zone.i1 + 6) > S / 2) return;
      let size = Math.abs(real[k].deg);
      const next = (k + 1) % corners.length, after = corners[next]; // a chicane is one obstacle with two turns
      if (c.type === "chicane" && after.type === "chicane" && after.dir !== c.dir && wrap(after.i0 - c.i1) < 18) {
        size += Math.abs(real[next].deg);
      }
      most = Math.max(most, size);
    });
    if (most < ZONE_CORNER_DEG) {
      wrong.push(`overtaking zone ${z + 1} (${metres(zone.i0)} m) ends at ` +
        (most < 0 ? "no corner" : `a corner of only ${most.toFixed(0)} degrees, needs ${ZONE_CORNER_DEG}`));
    }
  });
  return wrong;
}

/**
 * Places where a car can leave the road and drive straight into spectators: from the nearest road
 * edge to every metre of the crowd's front line, a path as wide as a car has to meet a tyre stack,
 * a rail or a wall. The circuit's own barriers and the game's perimeter fence both count.
 */
function crowdOpenings(track, layout, boxes) {
  const { S } = track, openings = [];
  const barriers = boxes.map(box => ({ quad: boxCorners(box), x: box.pos[0], z: box.pos[2], r: Math.hypot(box.half[0], box.half[2]) }));
  const front = (what, s, [x, z], [ux, uz], length) => ({ what: `${what} ${s.id}`, idx: s.idx, x, z, ux, uz, length });
  const lines = [
    ...(layout.banks ?? []).map(b => front("bank", b, [b.base[0], b.base[2]], [b.th[0], b.th[2]], b.L)),
    ...(layout.railCrowds ?? []).map(c => front("rail crowd", c, [c.base[0], c.base[2]], [c.th[0], c.th[2]], c.L)),
    ...(layout.raceDaySites?.rvCamps ?? []).filter(c => c.stations?.rope).map(c => {
      const { a, b } = c.stations.rope, length = Math.hypot(b[0] - a[0], b[2] - a[2]);
      return front("camp", c, [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2], [(b[0] - a[0]) / length, (b[2] - a[2]) / length], length);
    }),
  ];
  for (const line of lines) {
    const reach = line.length / 2 + 45;
    const near = barriers.filter(b => Math.hypot(b.x - line.x, b.z - line.z) < reach + b.r);
    const steps = Math.max(2, Math.ceil(line.length / FRONT_STEP_M)), pace = line.length / steps;
    let open = 0, at = 0;
    const close = () => {
      if (open) openings.push({ what: line.what, metres: Math.round(at * 2.5), width: round(CAR_PATH_M + (open - 1) * pace, 1) });
      open = 0;
    };
    for (let k = 0; k <= steps; k++) {
      const along = k * pace - line.length / 2, x = line.x + line.ux * along, z = line.z + line.uz * along;
      let road = null, best = Infinity;
      for (let q = -32; q < 32; q++) {
        const i = ((line.idx + q) % S + S) % S, [ax, , az] = track.center[i], [bx, , bz] = track.center[(i + 1) % S];
        const dx = bx - ax, dz = bz - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(x - px, z - pz);
        if (d < best) { best = d; road = { px, pz, i, half: track.width[i] / 2 }; }
      }
      const ex = (x - road.px) / best, ez = (z - road.pz) / best, w = CAR_PATH_M / 2;
      const ax = road.px + ex * road.half, az = road.pz + ez * road.half;
      const path = [[ax - ez * w, az + ex * w], [x - ez * w, z + ex * w], [x + ez * w, z - ex * w], [ax + ez * w, az - ex * w]];
      const mx = (ax + x) / 2, mz = (az + z) / 2, r = Math.hypot(best - road.half, CAR_PATH_M) / 2;
      const stopped = near.some(b => (b.x - mx) ** 2 + (b.z - mz) ** 2 < (b.r + r) ** 2 && polygonGap(path, b.quad) < 0);
      if (stopped) close(); else { ++open; at = road.i; }
    }
    close();
  }
  return openings.sort((a, b) => b.width - a.width);
}

/** How much of the circuit's own land the client's valley floor would cover, and how deep. */
function buriedLand(track, layout) {
  const count = track.ext?.terrain?.verts ?? 0, total = track.verts.length / 3;
  let points = 0, buried = 0, deepest = 0;
  for (let v = total - 4 - count; count && v < total - 4; v++) {
    const x = track.verts[v * 3], y = track.verts[v * 3 + 1], z = track.verts[v * 3 + 2];
    if (Math.hypot(x - layout.cx, z - layout.cz) > track.ext.terrain.r1) continue;
    const over = (layout.biome === "moab" ? layout.moabValleySurfaceY(x, z) : layout.groundY) - y;
    ++points;
    if (over > VALLEY_OVER_LAND_M) { ++buried; deepest = Math.max(deepest, over); }
  }
  return { points, buried, deepest: round(deepest) };
}

// --------------------------------------------------------------------- gate
export async function gateTrack(trackBytes, wasmBytes) {
  const failures = [], warnings = [];
  const need = (ok, reason) => { if (!ok) failures.push(reason); };
  // An own, exactly sized copy: parseTrack takes an ArrayBuffer and Node pools small reads.
  const bytes = Uint8Array.from(trackBytes);
  const track = parseTrack(bytes.buffer);
  const module = await WebAssembly.compile(wasmBytes);

  const tail = 28 + 40 * track.S + 4 * track.checkpoints.length + 4 * (track.verts.length + track.tris.length) + 12 +
    (new DataView(bytes.buffer).getUint16(4, true) >= 2 ? 4 + 36 * (track.props?.length ?? 0) : 0);
  if (track.version === 3) {
    // Version 3: a list of chunks to the end of the file. The kernel walks it when it loads the track below; here
    // the map must be one the game can read, made for the materials this game has.
    let map = null;
    try { map = parseSurfaceMap(bytes); } catch (err) { need(false, `surface map: ${err.message}`); }
    need(!map || !map.stations || map.stations.length === track.S, "the surface map is for another number of stations");
  } else {
    need(bytes.length === tail || track.ext, `${bytes.length - tail} bytes after the track are not a readable TRX1 chunk`);
  }

  // The client builds the world from its parsed track, the referee from raw bytes.
  const layout = buildWorldLayout(track);
  if (!layout) throw new Error("buildWorldLayout returned nothing for this track");
  const colliders = layout.worldColliders;
  const packed = packWorldColliders(colliders);
  const refereePacked = packWorldColliders(buildWorldLayout(parseTrackBytes(bytes)).worldColliders);
  need(Buffer.compare(packed, refereePacked) === 0, "client and referee build different world colliders");
  need(colliders.length <= MAX_WORLD_COLLIDERS, `${colliders.length} world colliders, the cap is ${MAX_WORLD_COLLIDERS}`);

  // World around the road.
  const mainStand = layout.standDefs?.find(stand => stand.isMain);
  const sites = layout.raceDaySites ?? {};
  const world = {
    pitBoxes: layout.pitLane?.boxes?.length ?? 0,
    mainStandM: round(mainStand?.L ?? 0, 1),
    stands: layout.standDefs?.length ?? 0,
    rvCamps: sites.rvCamps?.length ?? 0,
    fanZones: sites.fanZones?.length ?? 0,
    jumbotrons: sites.jumbotrons?.length ?? 0,
    medicalBay: Boolean(sites.medicalBay),
    drsZones: computeCircuitDrsZones(track).map(zone => zone.length),
    colliders: colliders.length,
  };
  need(layout.pitLane, "no room for a pit lane beside the start straight");
  need(!layout.pitLane || world.pitBoxes >= MIN_PIT_BOXES, `pit lane has ${world.pitBoxes} boxes, needs ${MIN_PIT_BOXES}`);
  need(mainStand, "no room for a main stand at the line");
  need(!mainStand || mainStand.L >= MIN_MAIN_STAND_M, `main stand is ${world.mainStandM} m long, needs ${MIN_MAIN_STAND_M} m`);
  need(world.rvCamps >= MIN_RV_CAMPS, `${world.rvCamps} RV camps, needs ${MIN_RV_CAMPS}`);
  need(world.fanZones >= MIN_FAN_ZONES, `${world.fanZones} fan zones, needs ${MIN_FAN_ZONES}`);
  need(world.jumbotrons >= MIN_JUMBOTRONS, `${world.jumbotrons} jumbotrons, needs ${MIN_JUMBOTRONS}`);
  need(world.medicalBay, "no room for the medical bay");
  need(world.drsZones.length >= MIN_DRS_ZONES, `${world.drsZones.length} drag-reduction zones, needs ${MIN_DRS_ZONES} (two straights of 180 m)`);

  const props = (track.props ?? []).map(prop => ({ ...prop, what: "track prop" }));
  const { nearest, overlaps } = roadClearance(track, [...colliders, ...props]);
  world.nearestM = round(nearest);
  need(!overlaps.length, `${overlaps.length} world objects stand on the road: ` +
    overlaps.slice(0, 4).map(o => `${o.what} at ${o.metres} m (${o.depth} m in)`).join(", "));
  const barriers = [...colliders.filter(c => c.kind <= COLLIDER_KIND.CONCRETE_WALL), ...props];
  const openings = crowdOpenings(track, layout, barriers);
  world.crowdOpenings = openings.length;
  need(!openings.length, `the barriers leave ${openings.length} car-wide openings to the crowd: ` +
    openings.slice(0, 4).map(o => `${o.what} at ${o.metres} m (${o.width} m wide)`).join(", "));
  for (const text of cornerProblems(track)) need(false, text);
  const land = buriedLand(track, layout);
  world.buriedLandShare = round(land.buried / Math.max(1, land.points), 3);
  need(!land.buried, `the client's ${layout.biome} valley floor rises up to ${land.deepest} m above the circuit's own land ` +
    `(${Math.round(100 * world.buriedLandShare)}% of it): world-colliders.js has to keep it down inside ext.terrain.r1`);
  if (layout.pitLane) for (const end of ["entry", "exit"]) {
    const route = layout.pitLane[end];
    let grade = 0, bend = 0;
    for (let i = 1; i < route.points.length; ++i) {
      const a = route.points[i - 1], b = route.points[i], c = route.points[i + 1];
      const d = Math.hypot(b[2] - a[2], b[0] - a[0]);
      grade = Math.max(grade, Math.abs(b[1] - a[1]) / d);
      if (c) {
        const next = Math.hypot(c[2] - b[2], c[0] - b[0]);
        const t = Math.atan2(b[2] - a[2], b[0] - a[0]), s = Math.atan2(c[2] - b[2], c[0] - b[0]);
        bend = Math.max(bend, 2 * Math.abs(Math.atan2(Math.sin(s - t), Math.cos(s - t))) / (d + next));
      }
    }
    world[end] = { profile: route.name, metres: round(route.distance), maxGrade: round(grade, 3), maxCurvature: round(bend, 4) };
    need(grade <= .14, `pit ${end} grade ${round(100 * grade)}% is too steep`);
    need(bend <= .045, `pit ${end} has a tight kink (curvature ${round(bend, 4)})`);
  }
  const blockers = layout.pitLane?.waypoints ? pitLaneBlockers(layout.pitLane, [...colliders, ...props]) : [];
  need(!blockers.length, `${blockers.length} world objects block the pit lane: ${[...new Set(blockers)].join(", ")}`);

  // The lap that decides.
  const lap = await drive(module, track, colliders);
  need(lap.registered === colliders.length, `the kernel took ${lap.registered} of ${colliders.length} colliders`);
  need(!lap.offTicks, `guide car leaves the road at ${lap.offAt} m`);
  need(!lap.impacts, `guide car hits something (${lap.impactKind}) at ${lap.impactAt} m`);
  need(lap.complete || lap.offTicks, `lap not completed, stopped at ${lap.stoppedAt} m: ${lap.error}`);
  need(!lap.complete || (lap.seconds >= LAP_SECONDS[0] && lap.seconds <= LAP_SECONDS[1]),
    `guide lap takes ${lap.seconds.toFixed(1)} s, must be ${LAP_SECONDS.join("-")} s`);
  need(lap.minLoad >= MIN_TYRE_LOAD,
    `car goes light at ${lap.minLoadAt} m: ${Math.round(100 * lap.minLoad)}% of its weight on the tyres at ` +
    `${lap.minLoadSpeed.toFixed(0)} m/s, needs ${100 * MIN_TYRE_LOAD}%`);
  let replay = null;
  if (lap.log) {
    replay = refereeReplay(module, bytes, refereePacked, lap.log);
    need(replay.finished && replay.same, "the referee's replay of the same inputs ends in a different state");
  }

  // The same lap driven harder: about 5 s quicker, braking later, so it meets the
  // crests before the corners at more speed. It stayed clean on all 37 circuits
  // it was tuned on; if it does run wide, that lap proves nothing about crests.
  const quick = await drive(module, track, colliders, { ...QUICK, forgiving: true });
  const clean = quick.complete && !quick.offTicks && !quick.impacts;
  const air = `a quick driver takes off at ${quick.airAt} m (${(quick.airTicks / TICK_RATE).toFixed(2)} s in the air)`;
  if (quick.airTicks) (clean ? failures : warnings).push(air);
  else if (quick.minLoad < QUICK_LIGHT) {
    warnings.push(`a quick driver goes light at ${quick.minLoadAt} m: ${Math.round(100 * quick.minLoad)}% of the car's weight ` +
      `on the tyres at ${quick.minLoadSpeed.toFixed(0)} m/s`);
  }
  if (!clean) {
    warnings.push(quick.offTicks ? `the quick lap runs wide at ${quick.offAt} m`
      : quick.impacts ? `the quick lap hits something (${quick.impactKind}) at ${quick.impactAt} m`
        : `the quick lap was not completed: ${quick.error}`);
  }

  const summary = m => ({
    complete: m.complete, seconds: round(m.seconds), maxSpeed: round(m.maxSpeed, 1), offTicks: m.offTicks, offAt: m.offAt,
    impacts: m.impacts, impactAt: m.impactAt, minLoad: round(m.minLoad), minLoadAt: m.minLoadAt,
    minLoadSpeed: round(m.minLoadSpeed, 1), airSeconds: round(m.airTicks / TICK_RATE), airAt: m.airAt, error: m.error,
  });
  return {
    ok: !failures.length,
    track: fnv1a64(bytes).toString(16).padStart(16, "0"),
    name: track.ext?.name ?? null,
    lengthM: Math.round(track.center.reduce((sum, a, i) => {
      const b = track.center[(i + 1) % track.S];
      return sum + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }, 0)),
    failures, warnings, world, lap: summary(lap), quick: summary(quick),
    replay: replay && { same: replay.same, hash: replay.hash.toString(16).padStart(16, "0") },
  };
}

function defaultWasm() {
  for (const path of ["../worker/assets/sim.wasm", "../physics/out/sim.wasm"]) {
    const file = fileURLToPath(new URL(path, import.meta.url));
    if (existsSync(file)) return file;
  }
  throw new Error("no sim.wasm in worker/assets or physics/out; build it or pass --wasm");
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  const wasmAt = argv.indexOf("--wasm");
  const wasm = wasmAt >= 0 ? argv[wasmAt + 1] : null;
  const file = argv.find((a, i) => !a.startsWith("--") && (wasmAt < 0 || i !== wasmAt + 1));
  try {
    if (!file || (wasmAt >= 0 && !wasm)) throw new Error("usage: node tools/track_gate.mjs <track.bin> [--wasm sim.wasm] [--json]");
    const started = performance.now();
    const result = await gateTrack(readFileSync(file), readFileSync(wasm ?? defaultWasm()));
    result.gateSeconds = round((performance.now() - started) / 1000);
    const label = `${result.name ?? basename(dirname(file))} ${result.track}`;
    if (json) console.log(JSON.stringify({ file, ...result }));
    else {
      for (const text of result.warnings) console.error(`warning: ${text}`);
      if (result.ok) {
        const { lap, world } = result;
        console.log(`TRACK GATE PASS ${label}: ${result.lengthM} m, guide lap ${lap.seconds.toFixed(1)} s, top ${lap.maxSpeed} m/s, ` +
          `min tyre load ${lap.minLoad}, ${world.pitBoxes} pit boxes, ${world.stands} stands (main ${world.mainStandM} m), ` +
          `${world.rvCamps} camps, ${world.drsZones.length} DRS, ${world.colliders} colliders, nearest ${world.nearestM} m`);
      } else {
        console.error(`TRACK GATE FAIL ${label}:`);
        for (const text of result.failures) console.error(`  - ${text}`);
      }
    }
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ file, ok: false, failures: [`gate error: ${error.message}`] }));
    console.error(`track gate could not run: ${error.message}`);
    process.exitCode = 2;
  }
}
