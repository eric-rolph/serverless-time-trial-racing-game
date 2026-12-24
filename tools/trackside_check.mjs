#!/usr/bin/env node
// Looks at the trackside like the inspector of a circuit: what can a car that leaves the road run straight into?
//
//   node tools/trackside_check.mjs [--list] <track.bin>...
//
// Cars leave the road at every place, on both sides, at the speed of that place and at every angle grip allows, and
// slide straight on. The first solid thing in the way counts. Prints for each circuit:
//   bare    hard things on their own (masts, posts, rocks, trees, vehicles, houses) that such a car reaches
//   open    masts, posts, panels and vehicles near the road with no barrier between them and it, however slow the place
//   ends    ends of rails and walls that point at traffic
//   walls   metres of concrete met at more than 25 degrees and more than 25 m/s with no tyres before it
//   rails   metres of rail met at more than 35 degrees and more than 34 m/s with no tyres before it
//
// Only repo files and Node 22.18 or later are needed.

import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COLLIDER_KIND, buildWorldLayout, parseTrackBytes, roadSpeeds } from "../worker/public/js/world-colliders.js";

const CAR = 0.9; // m from the middle of a car to its side
const GRIP = 14, SLIDE = 5; // m/s2 a car turns with on the road, and loses beside it
const SLOW = 10; // m/s: below that a hit is no accident to protect from
const FAR = 110; // m that are looked at
const deg = Math.PI / 180;
/** What a car goes through as if it was not there. */
const gives = (c) => c.kind === COLLIDER_KIND.FOAM_BOARD || c.kind === COLLIDER_KIND.FLEX_BOLLARD || c.kind === COLLIDER_KIND.TERRAIN
  || (c.kind === COLLIDER_KIND.MOVABLE && c.mass < 300);
const NAMES = ["tyres", "rail", "wall", "tree", "rock", "foam", "bollard", "post", "mast", "car", "loose"];

/** Everything solid beside the road: the world's own things and the barriers in the track file. */
export function trackSolids(track, layout) {
  const own = layout.worldColliders.map((c) => ({ kind: c.kind, tag: c.tag ?? null, owner: c.owner ?? null, mass: c.mass, pos: c.pos, yaw: c.yaw, half: c.half }));
  return own.concat((track.props ?? []).map((p) => ({ kind: p.type, tag: "prop", owner: null, mass: 0, pos: p.pos, yaw: p.yaw, half: p.half })));
}

export function inspectTrackside(track, layout, { every = 2 } = {}) {
  const n = track.S, v = roadSpeeds(track), solids = trackSolids(track, layout).filter((c) => !gives(c));
  const CELL = 8, cells = new Map(), key = (a, b) => a * 65536 + b;
  solids.forEach((c, k) => {
    c.c = Math.cos(c.yaw); c.s = Math.sin(c.yaw);
    const ex = Math.abs(c.half[0] * c.c) + Math.abs(c.half[2] * c.s) + CAR, ez = Math.abs(c.half[0] * c.s) + Math.abs(c.half[2] * c.c) + CAR;
    for (let a = Math.floor((c.pos[0] - ex) / CELL); a <= Math.floor((c.pos[0] + ex) / CELL); a++) {
      for (let b = Math.floor((c.pos[2] - ez) / CELL); b <= Math.floor((c.pos[2] + ez) / CELL); b++) {
        const q = cells.get(key(a, b));
        if (q) q.push(k); else cells.set(key(a, b), [k]);
      }
    }
  });
  const road = new Map();
  for (let i = 0; i < n; i++) {
    const q = key(Math.floor(track.center[i][0] / CELL), Math.floor(track.center[i][2] / CELL));
    if (road.has(q)) road.get(q).push(i); else road.set(q, [i]);
  }
  const onRoad = (x, z) => {
    const a = Math.floor(x / CELL), b = Math.floor(z / CELL);
    for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
      for (const i of road.get(key(a + da, b + db)) ?? []) if (Math.hypot(track.center[i][0] - x, track.center[i][2] - z) < track.width[i] / 2 - 0.5) return true;
    }
    return false;
  };
  /** Metres to a box with the car's width around it, and the face that is met: [t, along x?]. */
  const enter = (c, x, z, dx, dz) => {
    const rx = x - c.pos[0], rz = z - c.pos[2], u = rx * c.c - rz * c.s, w = rx * c.s + rz * c.c, du = dx * c.c - dz * c.s, dw = dx * c.s + dz * c.c;
    let t0 = -Infinity, t1 = Infinity, endOn = false;
    for (const [p, d, h, x1] of [[u, du, c.half[0], true], [w, dw, c.half[2], false]]) {
      if (Math.abs(d) < 1e-9) { if (Math.abs(p) > h + CAR) return null; continue; }
      const a = (-Math.sign(d) * (h + CAR) - p) / d, b = (Math.sign(d) * (h + CAR) - p) / d;
      if (a > t0) { t0 = a; endOn = x1; }
      if (b < t1) t1 = b;
    }
    return t1 < t0 || t1 < 0 ? null : [Math.max(0, t0), endOn, u, w, du, dw];
  };
  const barrier = (c) => c.kind <= COLLIDER_KIND.CONCRETE_WALL;
  const long = (c) => Math.max(c.half[0], c.half[2]) > 3 * Math.min(c.half[0], c.half[2]);
  const linked = new Map();
  /** Does a barrier go on at this end of the box, so that the end cannot be met? One that passes a step behind it does not count. */
  const goesOn = (k, sign) => {
    const id = k * 2 + (sign > 0 ? 1 : 0);
    if (linked.has(id)) return linked.get(id);
    const c = solids[k], alongX = c.half[0] >= c.half[2], h = (alongX ? c.half[0] : c.half[2]) * sign;
    const ux = alongX ? c.c : c.s, uz = alongX ? -c.s : c.c, thin = alongX ? c.half[2] : c.half[0];
    const found = [-1, 0, 1].filter((q) => {
      const x = c.pos[0] + ux * (h + 0.5 * sign) + uz * thin * q, z = c.pos[2] + uz * (h + 0.5 * sign) - ux * thin * q;
      return (cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []).some((j) => {
        const o = solids[j], rx = x - o.pos[0], rz = z - o.pos[2];
        return j !== k && barrier(o) && o.pos[1] - o.half[1] < c.pos[1] + c.half[1] - 0.3 // not the fence on top of a wall
          && Math.abs(rx * o.c - rz * o.s) < o.half[0] + 0.3 && Math.abs(rx * o.s + rz * o.c) < o.half[2] + 0.3;
      });
    }).length > 1;
    linked.set(id, found);
    return found;
  };
  const bare = new Map(), ends = new Map(), walls = new Map(), rails = new Map(), ground = new Map();
  const heightAt = (c) => ground.get(c) ?? ground.set(c, layout.sampleGroundHeight(c.pos[0], c.pos[2])).get(c);
  let slides = 0;
  for (let i = 0; i < n; i += every) {
    const c0 = track.center[i], t = track.tangent[i], l = Math.hypot(t[0], t[2]) || 1, tx = t[0] / l, tz = t[2] / l, half = track.width[i] / 2;
    const most = Math.min(45, Math.asin(Math.min(0.72, Math.sqrt(2 * GRIP * half * 2) / v[i])) / deg);
    for (const side of [-1, 1]) for (let a = 2; a <= most; a += 3) {
      // side 1 is where the road's own side vector points: (tz, -tx)
      const co = Math.cos(a * deg), si = Math.sin(a * deg) * side, dx = tx * co + tz * si, dz = tz * co - tx * si;
      const x = c0[0] + tz * side * half, z = c0[2] - tx * side * half;
      slides++;
      let first = null, at = FAR, seen = -1;
      for (let d = 0; d < FAR && d < at + CELL; d += CELL / 4) {
        const cell = key(Math.floor((x + dx * d) / CELL), Math.floor((z + dz * d) / CELL));
        if (cell === seen) continue;
        seen = cell;
        for (const k of cells.get(cell) ?? []) {
          const hit = enter(solids[k], x, z, dx, dz);
          if (!hit || hit[0] >= at) continue;
          const q = solids[k], y = heightAt(q);
          if (q.pos[1] - q.half[1] > y + 1.4 || q.pos[1] + q.half[1] < y + 0.25) continue; // over the car or under it
          at = hit[0]; first = [k, hit];
        }
      }
      if (!first) continue;
      const fast = Math.sqrt(Math.max(0, v[i] * v[i] - 2 * SLIDE * at));
      if (fast < SLOW) continue;
      let back = false; // across the road again: that place has slides of its own
      for (let d = 6; d < at && !back; d += 3) back = onRoad(x + dx * d, z + dz * d);
      if (back) continue;
      const [k, hit] = first, q = solids[k], note = (list, id, extra) => {
        const old = list.get(id);
        if (!old || old.v < fast) list.set(id, { ...extra, k, v: fast, m: at, station: i, angle: a, side });
      };
      if (!barrier(q)) { note(bare, k, { what: q.tag && q.tag !== "prop" ? q.tag : NAMES[q.kind] ?? "solid" }); continue; }
      if (q.kind === COLLIDER_KIND.TIRE_STACK) continue;
      const [, endOn, u, w, du, dw] = hit, alongX = q.half[0] >= q.half[2], tip = long(q) && endOn === alongX;
      const across = Math.abs(alongX ? dw : du), along = alongX ? u + du * at : w + dw * at;
      if (tip) { const sign = Math.sign(alongX ? u : w) || 1; if (!goesOn(k, sign)) note(ends, k * 2 + (sign > 0 ? 1 : 0), { what: NAMES[q.kind] }); continue; }
      const angle = Math.asin(Math.min(1, across)) / deg, place = k * 1024 + Math.round(along / 2);
      if (q.kind === COLLIDER_KIND.CONCRETE_WALL && angle > 25 && fast > 25) note(walls, place, { what: q.tag && q.tag !== "prop" ? q.tag : "wall", steep: angle });
      else if (q.kind === COLLIDER_KIND.ARMCO_RAIL && angle > 35 && fast > 34) note(rails, place, { what: "rail", steep: angle });
    }
  }
  // The same things as somebody on the road sees them: does a barrier stand in the line from the road, with no gap a car fits through?
  const crossed = (x0, z0, x1, z1, self) => {
    const l = Math.hypot(x1 - x0, z1 - z0) || 1, dx = (x1 - x0) / l, dz = (z1 - z0) / l;
    for (let d = 0, seen = -1; d <= l; d += CELL / 4) {
      const cell = key(Math.floor((x0 + dx * d) / CELL), Math.floor((z0 + dz * d) / CELL));
      if (cell === seen) continue;
      seen = cell;
      for (const k of cells.get(cell) ?? []) {
        const c = solids[k];
        if (c === self || !barrier(c)) continue;
        let t0 = 0, t1 = l;
        const rx = x0 - c.pos[0], rz = z0 - c.pos[2], u = rx * c.c - rz * c.s, w = rx * c.s + rz * c.c, du = dx * c.c - dz * c.s, dw = dx * c.s + dz * c.c;
        for (const [p, q, h] of [[u, du, c.half[0] + CAR], [w, dw, c.half[2] + CAR]]) {
          if (Math.abs(q) < 1e-9) { if (Math.abs(p) > h) t1 = -1; continue; }
          t0 = Math.max(t0, (-Math.sign(q) * h - p) / q); t1 = Math.min(t1, (Math.sign(q) * h - p) / q);
        }
        if (t0 <= t1) return true;
      }
    }
    return false;
  };
  const open = [];
  for (const [k, c] of solids.entries()) {
    if (barrier(c) || c.kind === COLLIDER_KIND.TREE_TRUNK || c.kind === COLLIDER_KIND.BOULDER) continue;
    let near = 1e9, best = -1, seen = 0, free = 0, nearest = false;
    const lines = [];
    for (let i = 0; i < n; i++) {
      const dx = c.pos[0] - track.center[i][0], dz = c.pos[2] - track.center[i][2], d = Math.hypot(dx, dz) - track.width[i] / 2;
      if (d < 45) lines.push([i, d, dx, dz]);
      if (d < near) { near = d; best = i; }
    }
    if (near > 28 || layout.pitLane?.waypoints.some((p) => Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]) < 14)) continue;
    for (const [i, d, dx, dz] of lines) {
      if (d > near + 12) continue;
      const l = Math.hypot(dx, dz) || 1, h = track.width[i] / 2, x = track.center[i][0] + (dx / l) * h, z = track.center[i][2] + (dz / l) * h, is = !crossed(x, z, c.pos[0], c.pos[2], c);
      seen++; if (is) free++;
      if (i === best) nearest = is;
    }
    if (nearest || free > seen * 0.34) open.push({ k, what: c.tag ?? NAMES[c.kind], station: best, m: near, share: free / Math.max(1, seen), v: v[best], angle: 0, side: 0 });
  }
  return { slides, open, solids, bare: [...bare.values()], ends: [...ends.values()], walls: [...walls.values()], rails: [...rails.values()] };
}

const count = (list) => {
  const kinds = {};
  for (const { what } of list) kinds[what] = (kinds[what] ?? 0) + 1;
  return Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, m]) => `${k} ${m}`).join(", ") || "none";
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), list = args.includes("--list"), town = args.includes("--town"), files = args.filter((a) => !a.startsWith("--"));
  if (!files.length) { console.error("usage: node tools/trackside_check.mjs [--list] <track.bin>..."); process.exit(2); }
  const sum = { open: 0, bare: 0, ends: 0, walls: 0, rails: 0 };
  for (const file of files) {
    const track = parseTrackBytes(readFileSync(file));
    if (town) track.ext = { ...track.ext, v: 1, character: "street", biome: "alpine" };
    const t0 = performance.now(), layout = buildWorldLayout(track), ms = performance.now() - t0, r = inspectTrackside(track, layout);
    for (const k of Object.keys(sum)) sum[k] += r[k].length;
    console.log(`${basename(dirname(resolve(file)))}${town ? " as a town" : ""}: open ${r.open.length} (${count(r.open)}); bare ${r.bare.length} (${count(r.bare)}); ends ${r.ends.length} (${count(r.ends)}); `
      + `walls ${r.walls.length * 2} m; rails ${r.rails.length * 2} m; ${layout.worldColliders.length} solids, ${layout.mastSites.length} masts, ${Math.round(ms)} ms`);
    if (list) for (const [name, rows] of Object.entries({ open: r.open, bare: r.bare, end: r.ends, wall: r.walls, rail: r.rails })) {
      for (const h of rows.sort((a, b) => b.v - a.v)) {
        const p = r.solids[h.k];
        console.log(`  ${name} ${h.what} at ${p.pos[0].toFixed(1)}, ${p.pos[2].toFixed(1)} (${p.tag ?? ""} ${p.owner ?? ""}): from ${h.station}/${track.S}, side ${h.side}, ${h.angle} deg, ${h.m.toFixed(0)} m, ${h.v.toFixed(0)} m/s`);
      }
    }
  }
  console.log(`all: open ${sum.open}, bare ${sum.bare}, ends ${sum.ends}, walls ${sum.walls * 2} m, rails ${sum.rails * 2} m`);
}
