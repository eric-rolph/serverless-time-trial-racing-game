#!/usr/bin/env node
// Can the game furnish this circuit? The venue (boards, marshal posts, fences, stands, cameras) is laid out by
// world-colliders.js from the track file, and on one circuit in five it puts two of its own things into each other. This
// asks the same questions as "Venue layout rules" in worker/test/race-day-and-pits.test.ts about overlaps, distance to
// the road, the pit lane and the cameras of a town, in under a second, so that the generator can go on to its next
// candidate (generate_track.py --check "node tools/venue-check.mjs"). The test stays the judge.
//
//   node tools/venue-check.mjs <track.bin>...      one line for each fault; exit 1: there are some
import { readFileSync } from "node:fs";
import { parseTrack } from "../worker/public/js/track.js";
import { broadcastCameras, buildWorldLayout, MAX_WORLD_COLLIDERS, TOWN_WALL_AT } from "../worker/public/js/world-colliders.js";

const ROADSIDE = new Set(["marshal_post", "flag_pole", "foam_board", "flex_bollard", "windsock", "pit_bollard", "floodlight"]);
const boxOf = (c) => ({
  x: c.pos[0], z: c.pos[2], ax: Math.cos(c.yaw), az: -Math.sin(c.yaw), hx: c.half[0], hz: c.half[2],
  rad: Math.hypot(c.half[0], c.half[2]), y0: c.pos[1] - c.half[1], y1: c.pos[1] + c.half[1],
});
/** Free distance between two boxes seen from above; negative when they overlap. */
const boxGap = (a, b) => {
  const dx = b.x - a.x, dz = b.z - a.z;
  let gap = -Infinity;
  for (const [ux, uz] of [[a.ax, a.az], [-a.az, a.ax], [b.ax, b.az], [-b.az, b.ax]]) {
    const reach = (q) => Math.abs(q.ax * ux + q.az * uz) * q.hx + Math.abs(q.ax * uz - q.az * ux) * q.hz;
    gap = Math.max(gap, Math.abs(dx * ux + dz * uz) - reach(a) - reach(b));
  }
  return gap;
};
const pointGap = (q, x, z) => {
  const dx = x - q.x, dz = z - q.z;
  return Math.hypot(Math.max(0, Math.abs(dx * q.ax + dz * q.az) - q.hx), Math.max(0, Math.abs(dz * q.ax - dx * q.az) - q.hz));
};

function faults(bytes) {
  const found = new Set(), layout = buildWorldLayout(bytes);
  const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const colliders = layout.worldColliders, boxes = colliders.map(boxOf), own = (c) => Boolean(c.tag || c.owner);
  if (colliders.length > MAX_WORLD_COLLIDERS) found.add(`${colliders.length} colliders`);
  colliders.forEach((c, i) => {
    if (!own(c)) return;
    const a = boxes[i];
    colliders.forEach((o, k) => {
      const b = boxes[k];
      if (k === i || (k < i && own(o)) || Math.hypot(a.x - b.x, a.z - b.z) > a.rad + b.rad || a.y0 > b.y1 || b.y0 > a.y1) return;
      if (boxGap(a, b) < -0.02) found.add(`${c.tag ?? c.owner} overlaps ${o.tag ?? `kind ${o.kind}`}`);
    });
    const clear = ROADSIDE.has(c.tag ?? "") ? 0.3 : 9;
    if (track.center.some((p, s) => pointGap(a, p[0], p[2]) < track.width[s] / 2 + clear)) found.add(`${c.tag ?? c.owner} is too close to the road`);
  });
  for (const wp of layout.pitLane?.waypoints ?? []) {
    boxes.forEach((q, i) => { if (pointGap(q, wp[0], wp[2]) < 1.05) found.add(`${colliders[i].tag ?? colliders[i].kind} blocks the pit lane`); });
  }
  for (const c of broadcastCameras(track, { wallAt: TOWN_WALL_AT })) {
    const past = Math.min(...track.center.map((p, s) => Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]) - track.width[s] / 2));
    if (c.archetype !== "helicopter" && past >= TOWN_WALL_AT - 0.2) found.add(`a camera stands ${past.toFixed(2)} m from the road`);
  }
  return [...found];
}

let bad = 0;
for (const file of process.argv.slice(2)) for (const line of faults(new Uint8Array(readFileSync(file)))) { bad = 1; console.log(line); }
process.exit(bad);
