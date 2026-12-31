// The single things of a living road, drawn and heard where the kernel lays them (docs/ROAD-SURFACE.md §8).
//
// The generator writes them into the surface map (trackgen/surface_relief.py), the kernel builds the road's height from
// them (physics/src/surface_relief.c), and this file reads the same list (surface-map.js, parseSurfaceMap().single): a
// joint is a line of tar, a patch a darker or paler field with a sealed border, a trench two lines with a darker fill, a
// drain cover a dark plate in a pale frame, a slab joint a thin line. Humps and bumps have no edge to draw; they get the
// scuffed, polished tone that a road has where every car touches down. Rumble kerbs get their ribs and sausages their
// hump, because the kerb mesh of track.js knows only the flat and the toothed kind.
//
// roadThings() needs nothing but arrays, so that Node can test it; roadThingsMesh() makes the picture.

import { thingCovers } from "./surface-map.js";

const CROWN = 0.025, LIFT = 0.012; // the road's crown (kerb-profile.js, roadH) and how far a mark lies above the road
const SLAB = 0.028, SLAB_FALL = 0.0735; // the painted slab of a flat kerb (surface_relief.c)
const TEETH_BACK = 0.012; // where the back of a kerb with teeth stands above the road's plane (road.c: lip and mean tooth)

/** Metres along the centreline at each station, n + 1 values. */
export function stationDistances(track) {
  const n = track.S, out = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n];
    out[i + 1] = out[i] + Math.max(0.001, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  return out;
}

/** A function (s, lateral, lift, out) -> out = [x, y, z] on the road surface, `s` metres along and `lateral` to the left. */
export function roadPoint(track, distance = stationDistances(track)) {
  const n = track.S, total = distance[n];
  let at = 0;
  return (s, lateral, lift, out = [0, 0, 0], deck = null) => {
    s = ((s % total) + total) % total;
    if (distance[at] > s) at = 0;
    while (at + 1 < n && distance[at + 1] <= s) at++;
    const j = (at + 1) % n, u = (s - distance[at]) / (distance[at + 1] - distance[at]);
    const c0 = track.center[at], c1 = track.center[j], t0 = track.tangent[at], t1 = track.tangent[j], u0 = track.up[at], u1 = track.up[j];
    const up = [u0[0] + (u1[0] - u0[0]) * u, u0[1] + (u1[1] - u0[1]) * u, u0[2] + (u1[2] - u0[2]) * u];
    const tan = [t0[0] + (t1[0] - t0[0]) * u, t0[1] + (t1[1] - t0[1]) * u, t0[2] + (t1[2] - t0[2]) * u];
    // side = up x tangent: the road's left (road.c)
    const side = [up[1] * tan[2] - up[2] * tan[1], up[2] * tan[0] - up[0] * tan[2], up[0] * tan[1] - up[1] * tan[0]];
    const len = Math.hypot(side[0], side[1], side[2]) || 1, half = ((1 - u) * track.width[at] + u * track.width[j]) / 2;
    const over = Math.abs(lateral) - half, f = Math.min(1, Math.abs(lateral) / half);
    const h = (deck ?? (over <= 0 ? -CROWN * f * f : -CROWN - SLAB_FALL * over * over + SLAB * Math.min(1, over / 0.07))) + lift;
    for (let k = 0; k < 3; k++) out[k] = c0[k] + (c1[k] - c0[k]) * u + (side[k] / len) * lateral + up[k] * h;
    out.half = half;
    return out;
  };
}

// Tone of each mark as [red, green, blue, cover]: laid over the asphalt, so black with little cover darkens it and a pale
// grey with little cover bleaches it.
const TAR = [0.035, 0.035, 0.04, 0.82], SEAL = [0.04, 0.04, 0.045, 0.6], NEW = [0.05, 0.05, 0.055, 0.30], OLD = [0.62, 0.61, 0.58, 0.16];
const IRON = [0.11, 0.105, 0.1, 0.95], FRAME = [0.5, 0.5, 0.48, 0.55], SCUFF = [0.02, 0.02, 0.02, 0.22], RIB = [0.03, 0.03, 0.03, 0.55], SAUSAGE = [0.93, 0.66, 0.06, 1];

/**
 * Everything to draw as flat quads on the road: { quads: [[sA, sB, latA, latB, skew, tone, lift], ...] } with sA..sB
 * metres along and latA..latB metres to the left. `map` is parseSurfaceMap()'s answer, `distance` stationDistances().
 */
export function roadThings(track, map, distance = stationDistances(track)) {
  const quads = [], total = distance[track.S];
  if (!map?.stations) return { quads };
  const halfAt = (s) => {
    let i = 0;
    while (i + 1 < track.S && distance[i + 1] <= s) i++;
    return track.width[i] / 2;
  };
  for (const t of map.single ?? []) {
    const half = halfAt(t.at), wide = t.width ?? 2 * half - 0.3, a = t.lateral - wide / 2, b = t.lateral + wide / 2, k = t.skew, s = t.at, long = t.length;
    const strip = (from, to, tone, l0 = a, l1 = b, lift = LIFT) => quads.push([from, to, l0, l1, k, tone, lift]);
    if (t.kind === "joint") strip(s - 0.06, s + 0.06, TAR);
    else if (t.kind === "slab-joint") strip(s - 0.035, s + 0.035, TAR);
    else if (t.kind === "patch") {
      const tone = t.height > 0 ? NEW : OLD, e = 0.07;
      strip(s - long / 2, s + long / 2, tone);
      strip(s - long / 2, s - long / 2 + e, SEAL, a, b, LIFT + 0.001); strip(s + long / 2 - e, s + long / 2, SEAL, a, b, LIFT + 0.001);
      strip(s - long / 2, s + long / 2, SEAL, a, a + e, LIFT + 0.001); strip(s - long / 2, s + long / 2, SEAL, b - e, b, LIFT + 0.001);
    } else if (t.kind === "trench") {
      strip(s - long * 0.3, s + long * 0.3, NEW);
      strip(s - long * 0.3 - 0.05, s - long * 0.3 + 0.05, TAR, a, b, LIFT + 0.001); strip(s + long * 0.3 - 0.05, s + long * 0.3 + 0.05, TAR, a, b, LIFT + 0.001);
    } else if (t.kind === "cover") {
      strip(s - long / 2 - 0.09, s + long / 2 + 0.09, FRAME, a - 0.09, b + 0.09);
      strip(s - long / 2, s + long / 2, IRON, a, b, LIFT + 0.001);
    } else if (t.kind === "hump" || t.kind === "bump") strip(s - long * 0.35, s + long * 0.35, SCUFF);
  }
  // Kerbs: ribs across a rumble strip every 0.30 m, as the kernel lays them (phase from the start line), and the sausage.
  const kindOf = (st, left) => {
    for (let b = 0; b < st.materials.length; b++) if (st.materials[b] === 6 && (st.edges[b] >= 0) === left) return st.params[b];
    return -1;
  };
  for (let i = 0; i < track.S; i++) for (const left of [true, false]) {
    const kind = kindOf(map.stations[i], left), half = track.width[i] / 2, sign = left ? 1 : -1;
    if (kind === 2) {
      for (let r = Math.ceil(distance[i] / 0.30); r * 0.30 < distance[i + 1]; r++) {
        const at = (r + 0.5) * 0.30; // the groove lies half a period on (surface_relief.c: deepest where the cosine is -1)
        if (at < total) quads.push([at - 0.06, at + 0.06, sign * (half + 0.14), sign * (half + 0.94), 0, RIB, LIFT]);
      }
    } else if (kind === 3) quads.push([distance[i], distance[i + 1], sign * (half + 0.66), sign * (half + 1.06), 0, SAUSAGE, 0.052]);
  }
  return { quads };
}

/** The same as positions, colours and indices: four corners per quad, bent along the road where it is longer than 1.5 m. */
export function roadThingsGeometry(track, map, distance = stationDistances(track)) {
  const { quads } = roadThings(track, map, distance), point = roadPoint(track, distance), pos = [], col = [], idx = [], p = [0, 0, 0];
  quads.sort((x, y) => x[0] - y[0]);
  for (const [sA, sB, lA, lB, skew, tone, lift] of quads) {
    const steps = Math.max(1, Math.ceil((sB - sA) / 1.5)), base = pos.length / 3, mid = (lA + lB) / 2, sausage = tone === SAUSAGE;
    for (let q = 0; q <= steps; q++) {
      const s = sA + ((sB - sA) * q) / steps;
      for (const l of sausage ? [lA, mid, lB] : [lA, lB]) {
        point(s + skew * (l - mid), l, sausage && l !== mid ? 0.004 : lift, p, sausage ? TEETH_BACK : null); // a sausage stands on the back of a kerb with teeth
        pos.push(p[0], p[1], p[2]); col.push(tone[0], tone[1], tone[2], tone[3]);
      }
    }
    const w = sausage ? 3 : 2;
    for (let q = 0; q < steps; q++) for (let c = 0; c < w - 1; c++) {
      const a = base + q * w + c, b = a + w;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { position: new Float32Array(pos), color: new Float32Array(col), index: idx, count: quads.length };
}

/** The picture: one mesh, one draw call. THREE is passed in so that this file loads without it. */
export function roadThingsMesh(THREE, track, map) {
  const g = roadThingsGeometry(track, map);
  if (!g.count) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(g.position, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(g.color, 4));
  geo.setIndex(g.index);
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "road-things";
  mesh.renderOrder = 2;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Which things a wheel has just reached: for the sound and for a tick in the hand. Call once per physics tick with the
 * wheel's place (metres along, metres to the left) and what crossed() returned last time for the same wheel.
 */
export class ThingWatch {
  constructor(map, total) {
    this.things = (map?.single ?? []).slice().sort((a, b) => a.at - b.at);
    this.total = total;
    this.on = [new Set(), new Set(), new Set(), new Set()];
    this.from = 0;
  }
  /** Things wheel `w` has come onto since the last call, as the list's own objects. */
  crossed(w, s, lateral, half, out = []) {
    out.length = 0;
    const list = this.things, on = this.on[w];
    if (!list.length) return out;
    while (this.from > 0 && list[this.from - 1].at > s - 30) this.from--;
    while (this.from < list.length && list[this.from].at < s - 30) this.from++;
    for (let i = this.from; i < list.length && list[i].at < s + 30; i++) {
      const hit = thingCovers(list[i], s, lateral, half);
      if (hit && !on.has(i)) { on.add(i); out.push(list[i]); } else if (!hit && on.has(i)) on.delete(i);
    }
    return out;
  }
}

/**
 * The road under each wheel of a car, tick by tick: where it is along and across the road, and what it has just come
 * onto. One per car that should be heard. `onThing(thing, wheel, left, speed)` is called once when a loaded wheel reaches
 * a single thing; wheels are in the kernel's order (FR, FL, RR, RL).
 */
export class RoadWatch {
  constructor(track, map, distance = stationDistances(track)) {
    this.track = track; this.distance = distance;
    this.watch = new ThingWatch(map, distance[track.S]);
    this.list = [];
  }
  /** Metres along the centreline and to its left of a point of the world near station `i`: [s, lateral, half width]. */
  locate(pos, i, out = [0, 0, 0]) {
    const t = this.track, n = t.S;
    i = ((i % n) + n) % n;
    const c = t.center[i], tan = t.tangent[i], up = t.up[i];
    const dx = pos[0] - c[0], dy = pos[1] - c[1], dz = pos[2] - c[2];
    const sx = up[1] * tan[2] - up[2] * tan[1], sy = up[2] * tan[0] - up[0] * tan[2], sz = up[0] * tan[1] - up[1] * tan[0];
    out[0] = this.distance[i] + dx * tan[0] + dy * tan[1] + dz * tan[2];
    out[1] = (dx * sx + dy * sy + dz * sz) / (Math.hypot(sx, sy, sz) || 1);
    out[2] = t.width[i] / 2;
    return out;
  }
  tick(state, loads, onThing) {
    if (!this.watch.things.length || !(state.speed > 1)) return;
    const station = Math.floor((Number.isFinite(state.lapProgress) ? state.lapProgress : 0) * this.track.S), at = this._at ??= [0, 0, 0];
    for (let w = 0; w < 4; w++) {
      const pos = state.wheels?.[w]?.pos;
      if (!pos || !(loads?.[w] > 150)) continue;
      this.locate(pos, station, at);
      for (const thing of this.watch.crossed(w, at[0], at[1], at[2], this.list)) onThing(thing, w, w % 2 === 1, state.speed);
    }
  }
}
