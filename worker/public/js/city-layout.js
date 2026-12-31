// Where the town around a street circuit stands. Plain JS without three.js: the Worker runs it on every lap check.
//
// The town follows the lap. Everything is placed by its distance from the road edge, so on every circuit
// the first house front runs along the pavement, a back street runs round behind it, and so on outward:
//   10.2 pavement | 15.8 fronts, 28 backs | 31.5 backs, 43 fronts | back street | 55 fronts, 67 backs | ...
// Because the bands are distances to the NEAREST road, houses of different bands can never meet.

const PAVE_IN = 10.2;     // paving starts behind the perimeter rail
const CLAIM_IN = 11.2;    // trees and tufts keep out from here; photographers stand in front of it
const BANDS = [
  { front: 15.8, back: 28, toRoad: true, clear: 15 },
  { front: 43, back: 31.5, toRoad: false, clear: 30.4 },
  { front: 55, back: 67, toRoad: true, clear: 54 },
  { front: 84, back: 72.5, toRoad: false, clear: 71.4 },
  { front: 96, back: 107, toRoad: true, clear: 95 },
];
const STREETS = [
  { lat: 49, half: 3.3, clear: 45, a: 1, b: 2 },
  { lat: 90, half: 3.1, clear: 86, a: 3, b: 4 },
];
const SIDE_HALF = 3.1;    // carriageway of a side street
const SIDE_ROOM = 5.4;    // the same with its pavements
const KERB_ROOM = 4.7;    // no house stands nearer to the middle of a side street
const EAVES_ROOM = 1.7;   // m between two houses that share no wall: both roofs stand out over it
const REACH = 60;         // m from the road a car can get to: every house up to there is solid
const MAX_SOLIDS = 1500;  // walls come first (up to 1000 round 5 km); in a very large town the last gardens get no tree
const MAX_STEP = 1.2;     // m from the pavement up to a door in the first row
const LAMP_STEP = 34;
const WASTE = 1.35;       // how much larger than its parts a joined claim may be
const FOOT = [[0, 0]], CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]];

const NARROWER = [[0.7, -0.15], [0.7, 0.15], [0.48, -0.26], [0.48, 0.26]]; // share of the width, shift along the row

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (a, b) => Math.sqrt(a * a + b * b);

/** Metres along the normal of sample i, on both sides, until another part of the lap is nearer. */
function nearer(X, Z, n, i, nx, nz, own) {
  const x = X[i], z = Z[i];
  let a = 1e3, b = 1e3;
  for (let j = (i >> 1) & 3; j < n; j += 4) {
    const dx = X[j] - x, dz = Z[j] - z, d = dx * dx + dz * dz, h = 2 * (dx * nx + dz * nz);
    if (h > 0) { if (d < a * h) a = d / h; } else if (d < -b * h) b = -d / h;
  }
  own[0][i] = a; own[1][i] = b;
}
function ownGround(X, Z, NX, NZ, n) {
  const own = [new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i += 2) nearer(X, Z, n, i, NX[i], NZ[i], own);
  for (const o of own) for (let i = 1; i < n; i += 2) o[i] = Math.min(o[i - 1], o[(i + 1) % n]);
  return own;
}

/** The rectangle round both, along the sides of a; null when it would be much larger than the two. */
function around(a, b, makeRect) {
  const dx = b.cx - a.cx, dz = b.cz - a.cz, reach = a.rad + b.rad;
  if (dx * dx + dz * dz > reach * reach) return null;
  const u = dx * a.rx + dz * a.rz, v = -dx * a.rz + dz * a.rx, c = Math.abs(a.rx * b.rx + a.rz * b.rz), d = Math.abs(a.rx * b.rz - a.rz * b.rx);
  const w = b.hx * c + b.hz * d, h = b.hx * d + b.hz * c;
  const u0 = Math.min(-a.hx, u - w), u1 = Math.max(a.hx, u + w), v0 = Math.min(-a.hz, v - h), v1 = Math.max(a.hz, v + h);
  if ((u1 - u0) * (v1 - v0) > 4 * WASTE * (a.hx * a.hz + b.hx * b.hz) || u1 - u0 > 150 || v1 - v0 > 150) return null;
  const m = (u0 + u1) / 2, k = (v0 + v1) / 2;
  return makeRect(a.cx + a.rx * m - a.rz * k, a.cz + a.rz * m + a.rx * k, a.rx, a.rz, (u1 - u0) / 2, (v1 - v0) / 2, "town", "city");
}
/** Joins neighbours in place, largest first, and leaves null where one was taken in. */
function joinPieces(pieces, makeRect, allowed) {
  pieces.sort((a, b) => b.hx * b.hz - a.hx * a.hz || a.cx - b.cx || a.cz - b.cz);
  // only those whose middles lie in neighbouring squares are compared
  const SQUARE = 64, squares = new Map(), key = (gx, gz) => gx * 4096 + gz, of = (v) => Math.floor(v / SQUARE);
  pieces.forEach((q, k) => {
    const id = key(of(q.cx), of(q.cz)), list = squares.get(id);
    if (list) list.push(k); else squares.set(id, [k]);
  });
  for (let i = 0; i < pieces.length; i++) {
    if (!pieces[i]) continue;
    for (let again = 0; again < 3; again++) { // a larger one may reach others
      const gx = of(pieces[i].cx), gz = of(pieces[i].cz);
      let grown = false;
      for (let u = gx - 1; u <= gx + 1; u++) {
        for (let v = gz - 1; v <= gz + 1; v++) {
          const list = squares.get(key(u, v));
          if (!list) continue;
          for (let m = 0; m < list.length; m++) {
            const j = list[m];
            if (j <= i || !pieces[j]) continue;
            const q = around(pieces[i], pieces[j], makeRect);
            if (!q || !allowed(q)) continue;
            pieces[i] = q; pieces[j] = null; grown = true;
          }
        }
      }
      if (!grown) break;
    }
  }
}

export function planCity(ctx) {
  const {
    track, n, biome, kappa, claims, views, items, standDefs, banks, raceDaySites, solidRects,
    makeRect, rectGap, rectDistance, rectPoint, rectClearOf, rectClearOfProps, rectClearOfRoad, claim, at,
    sampleGroundHeight, KIND, MAT,
  } = ctx;
  const state = new Uint32Array([ctx.seed ^ 0x3c17a9d5]);
  const rand = () => {
    state[0] = Math.imul(state[0], 1664525) + 1013904223;
    return state[0] / 4294967296;
  };
  const pick = (list) => list[Math.floor(rand() * list.length) % list.length];
  const between = (a, b) => a + rand() * (b - a);
  const seedOf = () => Math.floor(rand() * 1e9);

  // ------------------------------------------- The two sides of the lap as offset lines
  const SIDES = [1, -1];
  const slot = (out) => (out > 0 ? 0 : 1);
  let cx = 0, cz = 0, maxR = 0;
  for (let i = 0; i < n; i++) { cx += track.center[i][0] / n; cz += track.center[i][2] / n; }
  for (let i = 0; i < n; i++) maxR = Math.max(maxR, dist(track.center[i][0] - cx, track.center[i][2] - cz));
  const landR = (track.ext?.terrain?.r0 ?? maxR + 60) + 12;
  const X = new Float64Array(n), Z = new Float64Array(n), NX = new Float64Array(n), NZ = new Float64Array(n), HW = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = track.center[i], t = track.tangent[i], l = dist(t[0], t[2]) || 1;
    X[i] = c[0]; Z[i] = c[2]; NX[i] = t[2] / l; NZ[i] = -t[0] / l; HW[i] = track.width[i] * 0.5;
  }
  /** Point `lat` m beyond the road edge on side `out`, at a fractional sample. */
  const beside = (f, out, lat) => {
    const i = Math.floor(f), u = f - i, a = at(i), b = at(i + 1);
    const d = HW[a] + lat;
    let nx = NX[a] + (NX[b] - NX[a]) * u, nz = NZ[a] + (NZ[b] - NZ[a]) * u;
    const l = dist(nx, nz) || 1;
    nx = (nx / l) * out; nz = (nz / l) * out;
    return { x: X[a] + (X[b] - X[a]) * u + nx * d, z: Z[a] + (Z[b] - Z[a]) * u + nz * d, nx, nz };
  };
  const onLand = (x, z, r = 0) => dist(x - cx, z - cz) + r < landR;
  // How far out a sample's own ground reaches before another part of the lap is nearer (from the centre line)
  const own = ownGround(X, Z, NX, NZ, n);
  /** Does q, which lies within `half` samples of i and ends at `lat`, keep `margin` m from the road? */
  const offRoad = (q, i, out, lat, half, margin) => {
    const o = own[out > 0 ? 0 : 1];
    for (let k = -half; k <= half; k++) if (HW[at(i + k)] + lat + 2 >= o[at(i + k)]) return rectClearOfRoad(q, margin);
    // no other part of the lap comes near it: only the road beside it counts
    for (let k = -half - 3; k <= half + 3; k++) { const j = at(i + k); if (rectDistance(q, X[j], Z[j]) < HW[j] + margin) return false; }
    return true;
  };

  // Everything that stands, sorted into squares so that a test looks only at its neighbours
  const CELL = 26, GN = Math.ceil((2 * (landR + 60)) / CELL), gx0 = cx - landR - 60, gz0 = cz - landR - 60;
  const cellOf = (v, lo) => clamp(Math.floor((v - lo) / CELL), 0, GN - 1);
  const makeGrid = (list) => {
    const cells = new Array(GN * GN).fill(null);
    const add = (q) => {
      const x1 = cellOf(q.cx + q.rad, gx0), z0 = cellOf(q.cz - q.rad, gz0), z1 = cellOf(q.cz + q.rad, gz0);
      for (let gx = cellOf(q.cx - q.rad, gx0); gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) (cells[gx * GN + gz] ??= []).push(q);
    };
    for (const q of list) add(q);
    const clear = (q, gap, but = null) => { // but = houses that do not count
      const r = q.rad + Math.max(0, gap), x1 = cellOf(q.cx + r, gx0), z0 = cellOf(q.cz - r, gz0), z1 = cellOf(q.cz + r, gz0);
      for (let gx = cellOf(q.cx - r, gx0); gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const cell = cells[gx * GN + gz];
          if (cell && !rectClearOf(but ? cell.filter((o) => !but.includes(o.b)) : cell, q, gap)) return false;
        }
      }
      return true;
    };
    /** What this point lies in, or null */
    const holds = (x, z) => {
      const cell = cells[cellOf(x, gx0) * GN + cellOf(z, gz0)];
      if (cell) {
        for (let k = 0; k < cell.length; k++) {
          const o = cell[k], dx = x - o.cx, dz = z - o.cz;
          if (Math.abs(dx * o.rx + dz * o.rz) <= o.hx && Math.abs(dz * o.rx - dx * o.rz) <= o.hz) return o;
        }
      }
      return null;
    };
    return { add, clear, holds };
  };
  const taken = makeGrid(claims), sight = makeGrid(views), solids = makeGrid(solidRects), houses = makeGrid([]);

  // ------------------------------------------- What kind of town
  // The old centre lies near one bend of the lap, not at the pits; houses get lower with distance from it.
  const centreAt = Math.floor(n * between(0.28, 0.72));
  const coreX = X[centreAt], coreZ = Z[centreAt];
  /** 0 in the old centre .. 1 at the edge of town */
  const edgeOf = (x, z) => clamp((dist(x - coreX, z - coreZ) - 110) / Math.max(260, maxR * 0.95), 0, 1);

  const buildings = [], streets = [], paved = [], lamps = [], zebras = [], props = [], colliders = [], squares = [], gardens = [];

  // ------------------------------------------- Which part of each band is free
  const free = BANDS.map(() => [new Uint8Array(n), new Uint8Array(n)]);
  const thin = (i, out, lat0, lat1, wide = 1) => {
    const mid = (lat0 + lat1) / 2, d0 = HW[i] + lat0, d1 = HW[i] + lat1, dm = HW[i] + mid;
    // spacing of the samples out there; a fold on the inside of a corner makes it negative
    const j = at(i + 1), k = at(i - 1), tx = -NZ[i], tz = NX[i];
    const along = ((X[j] - X[k]) * tx + (Z[j] - Z[k]) * tz) / 2, turn = (out * ((NX[j] - NX[k]) * tx + (NZ[j] - NZ[k]) * tz)) / 2;
    const s0 = along + turn * d0, s1 = along + turn * d1;
    if (s0 < 0.5 || s1 < 0.25) return null;
    const nx = NX[i] * out, nz = NZ[i] * out;
    return makeRect(X[i] + nx * dm, Z[i] + nz * dm, nz, -nx, Math.max(s0, s1) * 0.5 * wide + 0.06, (lat1 - lat0) / 2, "slice", "");
  };
  const sliceFree = (i, out, lat0, lat1, clear, gap, wide = 1) => {
    const q = thin(i, out, lat0, lat1, wide);
    return q !== null && onLand(q.cx, q.cz, q.hz) && (HW[i] + lat1 + 1 < own[slot(out)][i] || rectClearOfRoad(q, clear))
      && taken.clear(q, gap) && (lat0 > 40 || sight.clear(q, 0));
  };
  for (const out of SIDES) {
    for (let b = 0; b < BANDS.length; b++) {
      const B = BANDS[b], lo = Math.min(B.front, B.back), hi = Math.max(B.front, B.back), F = free[b][slot(out)];
      if (b === 0) {
        for (let i = 0; i < n; i++) if (sliceFree(i, out, lo, hi, B.clear, 0.7)) F[i] = 1;
      } else if (b === 1) {
        for (let i = 0; i < n; i += 2) if (sliceFree(i, out, lo, hi, B.clear, 1.5, 2)) F[i] = F[at(i + 1)] = 1;
      } else { // the outer rows in steps of three samples
        for (let i = 1; i < n + 1; i += 3) if (sliceFree(at(i), out, lo, hi, B.clear, 1.5, 3)) F[at(i - 1)] = F[at(i)] = F[at(i + 1)] = 1;
      }
    }
  }
  const isFree = (b, out, i0, i1) => {
    const F = free[b][slot(out)];
    for (let i = i0; i <= i1; i++) if (!F[at(i)]) return false;
    return true;
  };
  const take = (b, out, i0, i1) => { const F = free[b][slot(out)]; for (let i = i0; i <= i1; i++) F[at(i)] = 0; };

  // ------------------------------------------- Side streets
  // Real streets cross the lap, so both sides try the same place first.
  const sideAt = [[], []];
  const openTo = (i, out) => {
    // how far out the street can run before it meets something
    let lat = 0;
    for (let l = 14.5; l <= 104; l += 9) {
      const p = beside(i, out, l);
      const q = makeRect(p.x, p.z, p.nz, -p.nx, 3.4, 4.5, "slice", "");
      if (!onLand(p.x, p.z, 8) || !taken.clear(q, 0.6) || !rectClearOfRoad(q, l - 8)) break;
      lat = l + 4.5;
    }
    return lat;
  };
  {
    const straightEnough = (i) => Math.abs(kappa[at(i)]) < 0.02;
    for (let i = Math.floor(between(24, 34)); i < n - 20;) {
      let far = 0;
      for (const out of SIDES) {
        for (const d of [0, 3, -3, 6, -6, 9]) {
          const j = i + d;
          if (!straightEnough(j)) continue;
          const lat = openTo(j, out);
          if (lat < 43) continue;
          sideAt[slot(out)].push({ i: at(j), lat, out });
          far = Math.max(far, d);
          break;
        }
      }
      i += Math.floor(between(26, 40)) + far;
    }
  }
  for (const list of sideAt) {
    list.sort((a, b) => a.i - b.i);
    for (let k = list.length - 1; k > 0; k--) if (list[k].i - list[k - 1].i < 16) list.splice(k, 1);
    for (const s of list) {
      const out = s.out;
      for (let b = 0; b < BANDS.length; b++) {
        if (BANDS[b].clear > s.lat) continue;
        // the opening has the same width in every band
        const F = free[b][slot(out)];
        for (let k = -8; k <= 8; k++) {
          const p = beside(s.i + k, out, BANDS[b].front), o = beside(s.i, out, BANDS[b].front);
          if (dist(p.x - o.x, p.z - o.z) < SIDE_ROOM + 1.2) F[at(s.i + k)] = 0;
        }
      }
    }
  }

  // Side streets keep their ground: whatever is built later is tested against these
  const ways = makeGrid([]);
  /** Where it ends: in the next back street, or behind the first houses. */
  const sideEnd = (s) => (s.lat >= 87 ? 90 : s.lat >= 46 ? 49 : 30);
  for (const list of sideAt) {
    for (const s of list) {
      const end = sideEnd(s) + 2, p = beside(s.i, s.out, (PAVE_IN + end) / 2);
      ways.add(makeRect(p.x, p.z, p.nx, p.nz, (end - PAVE_IN) / 2, KERB_ROOM, "way", ""));
    }
  }

  // ------------------------------------------- Putting one building down
  const footprint = (f, out, front, w, d, toRoad) => {
    const p = beside(f, out, toRoad ? front + d / 2 : front - d / 2), s = toRoad ? 1 : -1;
    // long side r, back side v = (-rz, rx)
    const q = makeRect(p.x, p.z, p.nz * s, -p.nx * s, w / 2, d / 2, "house", "city");
    q.i = at(Math.round(f)); q.out = out;
    return q;
  };
  /** Ground under the corners and the middle of each side: highest in front and behind, lowest in front and of all. */
  const groundUnder = (q, corners = false) => {
    let front = -Infinity, back = -Infinity, door = Infinity, lo = Infinity;
    const ground = (u, v) => {
      const p = rectPoint(q, q.hx * u, q.hz * v), h = sampleGroundHeight(p[0], p[1]);
      if (v > 0) back = Math.max(back, h); else { front = Math.max(front, h); door = Math.min(door, h); }
      if (h < lo) lo = h;
    };
    ground(-1, -1); ground(1, -1); ground(1, 1); ground(-1, 1);
    if (!corners && q.hx > 8) { ground(0, -1); ground(0, 1); }
    return { front, back, door, lo };
  };
  let steep = false; // the last house found no place because its front would hang in the air
  const put = (band, q, kind, floors, more = {}, beside = null) => { // beside: the house before it in the row
    steep = false;
    if (!ways.clear(q, 0) || !houses.clear(q, -0.06) || !houses.clear(q, EAVES_ROOM, [beside])) return null;
    const g = groundUnder(q, band > 1);
    // a hill behind the house is dug into, up to the ceiling of the ground floor, rather than lifting the front off the street
    const y = Math.max(g.front + 0.14, Math.min(g.back - 1.1, g.front + 0.7));
    if (y - g.lo > 3.6 || g.back - y > 2.4 || (band < 2 && y - g.door > MAX_STEP)) { steep = true; return null; }
    houses.add(q);
    const edge = edgeOf(q.cx, q.cz);
    const b = {
      id: buildings.length, kind, band, x: q.cx, z: q.cz, y, low: g.lo - 0.35, rx: q.rx, rz: q.rz, hx: q.hx, hz: q.hz,
      yaw: Math.atan2(-q.rz, q.rx), i: q.i, out: q.out, floors, edge, seed: seedOf(), left: 0, right: 0, shop: false, roof: "gable", ...more,
    };
    buildings.push(b);
    q.b = b;
    return b;
  };
  const LOW = biome === "moab";
  /** Storeys for a house of this band and place in town. */
  const storeys = (band, edge) => {
    const core = 1 - edge;
    if (LOW) return clamp(Math.round(1 + core * 1.5 + rand() * 1.1), 1, 4);
    const base = band === 0 ? 2.5 + core * 1.9 : 2.1 + core * 2.0;
    return clamp(Math.round(base + rand() * 1.5 - 0.35), 2, 6);
  };

  // ------------------------------------------- Landmarks first: each needs a wide place
  /** Tries stations near `from`, nearest first, until make(i, out) says yes. */
  const seek = (from, reach, step, make) => {
    for (let d = 0; d <= reach; d += step) {
      for (const s of d ? [1, -1] : [1]) {
        for (const out of rand() < 0.5 ? SIDES : [-1, 1]) if (make(at(from + s * d), out)) return true;
      }
    }
    return false;
  };
  const flat = (i, reach) => {
    for (let k = -reach; k <= reach; k += 2) if (Math.abs(kappa[at(i + k)]) > 0.004) return false;
    return true;
  };
  const span = (w) => Math.ceil((w / 2 + 0.6) / 2.5);

  // A square with the church or the town hall at its back
  const square = (i, out, kind) => {
    const r = span(44);
    if (!flat(i, r) || !isFree(0, out, i - r, i + r) || !isFree(1, out, i - span(34), i + span(34))) return false;
    const church = kind === "church";
    const q = footprint(i, out, 31.2, church ? 27 : 25, 11.6, true);
    const b = put(1, q, kind, church ? 2 : LOW ? 2 : 4, { square: true, roof: church ? "nave" : "hip" });
    if (!b) return false;
    take(0, out, i - r, i + r);
    take(1, out, i - span(34), i + span(34));
    const mid = beside(i, out, (PAVE_IN + 31) / 2);
    const s = { x: mid.x, z: mid.z, rx: mid.nz, rz: -mid.nx, hx: 21.5, hz: (31 - PAVE_IN) / 2, i, out, kind: "square" };
    squares.push(s); paved.push(s);
    return true;
  };
  seek(centreAt, 150, 6, (i, out) => square(i, out, LOW ? "church" : rand() < 0.62 ? "church" : "hall"));
  seek(at(centreAt + Math.floor(n * 0.33)), 160, 8, (i, out) => square(i, out, "hall"));

  // The hotel for the teams, as near to the start as there is room
  seek(0, 220, 5, (i, out) => {
    const w = LOW ? 30 : 27, r = span(w);
    if (Math.min(i, n - i) < 12 || !flat(i, r) || !isFree(0, out, i - r, i + r)) return false;
    if (!put(0, footprint(i, out, 15.8, w, 12.2, true), "hotel", LOW ? 4 : 7 + Math.floor(rand() * 3), { roof: "flat", shop: true })) return false;
    take(0, out, i - r, i + r);
    return true;
  });

  // Deep plots that take the first two bands: a multi-storey car park, and halls at the edge of town
  const deep = (i, out, w, kind, floors, more) => {
    const r = span(w);
    if (!flat(i, r) || !isFree(0, out, i - r, i + r) || !isFree(1, out, i - r, i + r)) return false;
    const q = footprint(i, out, 16.4, w, 26, true);
    if (!taken.clear(q, 0.7) || !put(0, q, kind, floors, more)) return false;
    take(0, out, i - r, i + r);
    take(1, out, i - r, i + r);
    return true;
  };
  seek(at(Math.floor(n * between(0.1, 0.24))), 200, 7, (i, out) => deep(i, out, 38, "garage", LOW ? 3 : 5, { roof: "flat" }));
  // Every town has a church, a town hall or a multi-storey car park. Where the searches above found no place for one,
  // every station of the lap is tried, and if even that fails the largest house of the rows becomes the town hall (below).
  const landmark = () => buildings.some((b) => b.kind === "church" || b.kind === "hall" || b.kind === "garage");
  if (!landmark() && !seek(centreAt, n >> 1, 1, (i, out) => square(i, out, "church"))) seek(centreAt, n >> 1, 1, (i, out) => deep(i, out, 38, "garage", LOW ? 3 : 5, { roof: "flat" }));
  {
    const far = [];
    for (let i = 0; i < n; i += 24) far.push({ i, e: dist(X[i] - coreX, Z[i] - coreZ) });
    far.sort((a, b) => b.e - a.e || a.i - b.i);
    let halls = 0;
    for (const { i, e } of far) {
      if (halls >= 4 || e < 0.6 * far[0].e) break;
      for (const out of SIDES) {
        if (halls < 4 && deep(i, out, between(30, 42), "shed", 1, { roof: "shed" })) { halls++; break; }
      }
    }
  }

  // Open car parks in the first band
  const parks = [];
  for (let tries = 0; tries < 24 && parks.length < 4; tries++) {
    const i = Math.floor(rand() * n), out = pick(SIDES), r = span(31);
    if (!flat(i, r) || !isFree(0, out, i - r, i + r)) continue;
    const p = beside(i, out, 21.4);
    const q = makeRect(p.x, p.z, p.nz, -p.nx, 15, 7.6, "lot", "city");
    const g = groundUnder(q);
    if (Math.max(g.front, g.back) - g.lo > 1.4 || !ways.clear(q, 0)) continue;
    take(0, out, i - r, i + r);
    const s = { x: p.x, z: p.z, rx: p.nz, rz: -p.nx, hx: 15, hz: 7.6, i, out, kind: "lot" };
    parks.push(s); paved.push(s);
  }

  // ------------------------------------------- Rows of houses
  /** Fills samples i0..i1 of a band with houses that share walls or stand in gardens. */
  const fillRun = (band, out, i0, i1) => {
    const B = BANDS[band], px = [], pz = [], cum = [0];
    for (let i = i0; i <= i1; i++) {
      const j = at(i), d = (HW[j] + B.front) * out, x = X[j] + NX[j] * d, z = Z[j] + NZ[j] * d, k = i - i0;
      px.push(x); pz.push(z);
      if (k > 0) cum.push(cum[k - 1] + Math.sqrt((x - px[k - 1]) * (x - px[k - 1]) + (z - pz[k - 1]) * (z - pz[k - 1])));
    }
    const length = cum[cum.length - 1];
    if (length < 7) return;
    const mid = Math.floor((px.length - 1) / 2);
    const edge = edgeOf(px[mid], pz[mid]);
    const stationAt = (s) => {
      let k = 0;
      while (k < cum.length - 2 && cum[k + 1] < s) k++;
      return i0 + k + clamp((s - cum[k]) / Math.max(1e-6, cum[k + 1] - cum[k]), 0, 1);
    };
    // Terraces in town, single houses with gardens further out
    const single = band >= 3 || (band === 2 && edge > 0.35) || (band === 1 && edge > 0.72) || (band === 0 && edge > 0.86);
    const gap = single ? between(5, 8.5) : 0;
    const wide = band === 0 ? [8.5, 15.5] : single ? [10.5, 14.5] : [9, 17];
    // a row has one back line with small steps: it is solid as one wall
    const deepest = between(10.8, Math.abs(B.back - B.front));
    const widths = [];
    let sum = 0;
    while (sum < length) {
      let w = between(wide[0], wide[1]);
      if (!single && band <= 2 && rand() < 0.16) w = between(18, 25); // offices and flats
      widths.push(w);
      sum += w + gap;
    }
    // the last house fits exactly: squeeze the row a little or leave one out
    if (widths.length > 1 && sum - length > (widths[widths.length - 1] + gap) * 0.5) sum -= widths.pop() + gap;
    const k = length / sum;
    if (widths.length === 1 && widths[0] * k < 6.5) return;
    let s = 0, last = null, lastQ = null;
    widths.forEach((w0) => {
      const room = (w0 + gap) * k;
      const f = stationAt(s + room / 2);
      s += room;
      const bend = kappa[at(Math.round(f))];
      let w = room - gap;
      const d = single ? between(8.5, 10.5) : deepest - (rand() < 0.35 ? 0.6 : 0);
      const p = beside(f, out, B.front);
      if (rand() < (band >= 3 ? 0.25 + 0.3 * edge : band === 2 ? 0.05 + 0.2 * edge : 0.02)) { // a garden with a tree
        const g = beside(f, out, (B.front + B.back) / 2 + between(-2.5, 2.5));
        gardens.push({ x: g.x, z: g.z, near: band < 3, scale: between(0.85, 1.35), seed: seedOf() });
        last = null;
        return;
      }
      const e = edgeOf(p.x, p.z);
      let kind = "house", floors = storeys(band, e), more = {};
      if (single) kind = "villa";
      else if (w > 17) {
        kind = rand() < 0.45 ? "office" : "flats";
        floors = LOW ? clamp(floors + 1, 2, 3) : clamp(floors + 1, 3, 6);
        more.roof = LOW || kind === "office" ? "flat" : rand() < 0.5 ? "flat" : "hip";
      }
      if (!LOW && band >= 2 && !single && e < 0.55 && w > 12 && rand() < (biome === "eifel" ? 0.14 : 0.1)) { kind = "flats"; floors = 8 + Math.floor(rand() * 5); more.roof = "flat"; }
      if (single && floors > 3) floors = 3;
      if (LOW && !more.roof) more.roof = "flat";
      more.shop = !single && (band === 0 ? rand() < 0.86 - 0.4 * e : band <= 2 && rand() < 0.25);
      // Inside a bend the backs come together: give each house less front, never overlap the next one
      const tight = Math.abs(bend) * (w + gap) * Math.abs(B.back - B.front);
      const inside = (bend * out > 0) === ctxInside;
      if (inside === B.toRoad) w -= Math.min(w * 0.4, tight * 1.02);
      const place = (mid, wide) => {
        steep = false;
        const q = footprint(stationAt(mid), out, B.front, wide, d, B.toRoad);
        if (!taken.clear(q, 0.35) || (band === 0 && !rectClearOfProps(q, 1.4)) || !offRoad(q, q.i, out, Math.max(B.front, B.back), 3, B.clear - 0.8)) return false;
        const b = put(band, q, kind, floors, more, last);
        if (!b) return false;
        if (last && rectGap(q, lastQ) < 0.35) {
          // they share a wall as high as the lower of the two; "right" is +r, which runs along the lap on one side only
          const along = (b.x - last.x) * last.rx + (b.z - last.z) * last.rz > 0;
          if (along) { last.right = b.id + 1; b.left = last.id + 1; } else { last.left = b.id + 1; b.right = last.id + 1; }
        }
        last = b; lastQ = q;
        return true;
      };
      const mid = s - room / 2;
      if (w >= 5.5 && place(mid, w)) return;
      // Down a steep street two narrow houses step where one wide one would hang in the air;
      // next to a side street a narrower one may still fit.
      if (band < 3 && steep && w >= 12) {
        if (!place(mid - w / 4, w / 2)) last = null;
        if (!place(mid + w / 4, w / 2)) last = null;
        return;
      }
      if (band < 3) for (const [part, shift] of NARROWER) if (w * part >= 6 && place(mid + shift * w, w * part)) return;
      last = null;
    });
  };
  // Which sign of curvature turns toward side +1: found from the offset line itself.
  let ctxInside = true;
  {
    let best = 0, w = 0;
    for (let i = 0; i < n; i++) if (Math.abs(kappa[i]) > w) { w = Math.abs(kappa[i]); best = i; }
    const j = at(best + 1), k = at(best - 1);
    const spread = (NX[j] - NX[k]) * -NZ[best] + (NZ[j] - NZ[k]) * NX[best]; // < 0: side +1 is the inside
    ctxInside = spread < 0 ? kappa[best] > 0 : kappa[best] < 0;
  }
  for (const out of SIDES) {
    for (let b = 0; b < BANDS.length; b++) {
      const F = free[b][slot(out)];
      let start = 0;
      while (start < n && F[start]) start++; // begin at an opening, so that no row is cut at sample 0
      if (start === n) start = 0;
      for (let k = 0; k < n;) {
        if (!F[at(start + k)]) { k++; continue; }
        let e = k;
        while (e + 1 < n && F[at(start + e + 1)] && e - k < 44) e++;
        fillRun(b, out, start + k, start + e);
        k = e + 1;
      }
    }
  }

  if (!landmark()) {
    const count = (kind) => buildings.filter((b) => b.kind === kind).length, many = { office: count("office") > 1, flats: count("flats") > 1, house: true };
    let best = null;
    for (const b of buildings) if (many[b.kind] && b.floors < 7 && (!best || b.band < best.band || (b.band === best.band && b.hx > best.hx))) best = b;
    if (best) Object.assign(best, { kind: "hall", floors: LOW ? 2 : 4, roof: "hip", shop: false });
  }

  // ------------------------------------------- Streets: only where houses stand along them
  const housesNear = new Uint8Array(GN * GN);
  for (const b of buildings) {
    if (b.band === 0) continue;
    const gx = cellOf(b.x, gx0), gz = cellOf(b.z, gz0);
    for (let u = Math.max(0, gx - 1); u <= Math.min(GN - 1, gx + 1); u++) for (let v = Math.max(0, gz - 1); v <= Math.min(GN - 1, gz + 1); v++) housesNear[u * GN + v] = 1;
  }
  for (const S of STREETS) {
    for (const out of SIDES) {
      const ok = new Uint8Array(n);
      for (let i = 0; i < n; i += 2) {
        const p = beside(i, out, S.lat);
        if (housesNear[cellOf(p.x, gx0) * GN + cellOf(p.z, gz0)] && sliceFree(i, out, S.lat - S.half - 0.6, S.lat + S.half + 0.6, S.clear, 0.3)) ok[i] = 1;
      }
      let line = [];
      const flush = () => { if (line.length > 5) streets.push({ kind: "back", half: S.half, pts: line, out, lat: S.lat }); line = []; };
      for (let i = 0; i < n + (ok[0] ? 0 : 2); i += 2) {
        if (i >= n || !ok[i]) { flush(); continue; }
        const p = beside(i, out, S.lat);
        line.push([p.x, p.z, i]);
      }
      if (ok[0] && line.length) { const p = beside(0, out, S.lat); line.push([p.x, p.z, 0]); }
      flush();
    }
  }
  const sideStreets = [];
  for (const list of sideAt) {
    for (const s of list) {
      const lat = sideEnd(s);
      const a = beside(s.i, s.out, PAVE_IN), b = beside(s.i, s.out, lat);
      const st = { kind: "side", half: SIDE_HALF, pts: [[a.x, a.z, s.i], [b.x, b.z, s.i]], out: s.out, lat };
      streets.push(st); sideStreets.push({ ...s, end: lat, st });
      const m = beside(s.i, s.out, 13.4);
      zebras.push({ x: m.x, z: m.z, rx: m.nz, rz: -m.nx, half: SIDE_HALF, len: 2.6 });
    }
  }

  // ---- Every street leads somewhere: loose ends run on to the next street or end in a turning place
  const turns = [], crossings = [];
  {
    const boxes = new Map(); // street -> what it covers, so that far ones are passed over at once
    const measure = (st) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const [x, z] of st.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      boxes.set(st, [x0, x1, z0, z1]);
    };
    streets.forEach(measure);
    /** The nearest place on another street whose edge is less than `most` m away. */
    const nextStreet = (x, z, self, most) => {
      let best = null;
      for (const st of streets) {
        const [x0, x1, z0, z1] = boxes.get(st), far = most + st.half;
        if (st === self || x < x0 - far || x > x1 + far || z < z0 - far || z > z1 + far) continue;
        for (let k = 1; k < st.pts.length; k++) {
          const a = st.pts[k - 1], b = st.pts[k], ux = b[0] - a[0], uz = b[1] - a[1];
          const f = clamp(((x - a[0]) * ux + (z - a[1]) * uz) / (ux * ux + uz * uz || 1), 0, 1), px = a[0] + ux * f, pz = a[1] + uz * f;
          const d = dist(x - px, z - pz) - st.half;
          if (d < most) { most = d; best = { d, x: px, z: pz, st }; }
        }
      }
      return best;
    };
    const open = (q) => houses.clear(q, 0.02) && taken.clear(q, 0.3) && rectClearOfRoad(q, 12) && onLand(q.cx, q.cz, q.rad);
    const joined = new Set(), loose = [];
    for (const st of [...sideStreets.map((s) => s.st), ...streets.filter((s) => s.kind === "back")]) {
      for (const last of st.kind === "side" ? [true] : [false, true]) {
        const p = last ? st.pts[st.pts.length - 1] : st.pts[0], hit = nextStreet(p[0], p[1], st, 28);
        if (hit && hit.d < 1) { joined.add(st); joined.add(hit.st); continue; }
        if (hit) {
          const l = dist(hit.x - p[0], hit.z - p[1]), ux = (hit.x - p[0]) / l, uz = (hit.z - p[1]) / l;
          if (open(makeRect((p[0] + hit.x) / 2, (p[1] + hit.z) / 2, ux, uz, l / 2, SIDE_HALF + 0.9, "way", ""))) {
            const lane = { kind: "lane", half: SIDE_HALF, pts: [[p[0], p[1], p[2]], [hit.x, hit.z, p[2]]], out: st.out, lat: st.lat };
            streets.push(lane); measure(lane);
            joined.add(st); joined.add(hit.st);
            crossings.push([p[0], p[1]], [hit.x, hit.z]);
            continue;
          }
        }
        loose.push([st, last]);
      }
    }
    // A back street that nothing joins is left out: its houses stand in gardens
    for (let k = streets.length - 1; k >= 0; k--) if (streets[k].kind === "back" && !joined.has(streets[k])) streets.splice(k, 1);
    for (const [st, last] of loose) {
      if (st.kind === "back" && !joined.has(st)) continue;
      const P = last ? st.pts : [...st.pts].reverse(), side = st.kind === "side";
      for (let cut = 0; cut < 4 && (side || P.length - cut > 2); cut++) { // a little shorter where it finds no room
        const e = side ? 1 : P.length - 1 - cut, o = P[e - 1], l = dist(P[e][0] - o[0], P[e][1] - o[1]) || 1;
        const ux = (P[e][0] - o[0]) / l, uz = (P[e][1] - o[1]) / l, x = P[e][0] - (side ? ux * 5 * cut : 0), z = P[e][1] - (side ? uz * 5 * cut : 0);
        const found = [[3, 6.2], [0, 5], [-1, 3.8]].find(([on, rad]) => open(makeRect(x + ux * on, z + uz * on, ux, uz, rad + 0.8, rad + 0.8, "way", "")));
        if (!found) continue;
        if (cut && side) st.pts[1] = [x, z, P[1][2]];
        else if (cut) st.pts.splice(last ? st.pts.length - cut : 0, cut);
        const t = { x: x + ux * found[0], z: z + uz * found[0], r: found[1] };
        turns.push(t); crossings.push([t.x, t.z]);
        break;
      }
    }
    for (const s of sideStreets) if (s.end >= 49) { const p = beside(s.i, s.out, 49); crossings.push([p.x, p.z]); }
    for (const st of streets) {
      if (st.kind === "side") continue;
      for (let k = 1; k < st.pts.length; k++) {
        const a = st.pts[k - 1], b = st.pts[k], l = dist(b[0] - a[0], b[1] - a[1]) || 1;
        ways.add(makeRect((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (b[0] - a[0]) / l, (b[1] - a[1]) / l, l / 2, st.half + 1.2, "way", ""));
      }
    }
    for (const t of turns) ways.add(makeRect(t.x, t.z, 1, 0, t.r + 1, t.r + 1, "way", ""));
  }

  // ------------------------------------------- What a car can hit: whole rows as one wall where they stand in line
  const walls = [];
  {
    const placed = makeGrid([]);
    const rectOf = (w) => makeRect(w.x, w.z, w.rx, w.rz, w.hx - 0.1, w.hz, "solid", "city");
    const wallOf = (b) => ({ band: b.band, x: b.x, z: b.z, rx: b.rx, rz: b.rz, hx: b.hx, hz: b.hz, low: b.low, top: b.y + topOf(b, biome), of: [b] });
    let w = null;
    const flush = () => {
      if (!w) return;
      // a long wall is as deep as its deepest house: in a bend it must not reach into the next row
      const q = rectOf(w), whole = w.of.length === 1 || (houses.clear(q, -0.02, w.of) && placed.clear(q, -0.02));
      for (const part of whole ? [w] : w.of.map(wallOf)) { walls.push(part); placed.add(rectOf(part)); }
      w = null;
    };
    for (const b of buildings) {
      if (BANDS[b.band].front >= REACH) continue;
      if (w && w.band === b.band && w.rx * b.rx + w.rz * b.rz > 0.99994) {
        const dx = b.x - w.x, dz = b.z - w.z;
        const u = dx * w.rx + dz * w.rz, v = -dx * w.rz + dz * w.rx; // along the row, behind its front
        const front = v - b.hz, lo = Math.min(-w.hx, u - b.hx), hi = Math.max(w.hx, u + b.hx);
        if (Math.abs(front + w.hz) < 0.12 && Math.abs(v + b.hz - w.hz) < 0.8 && Math.abs(u) - w.hx - b.hx < 0.4 && hi - lo < 62) {
          const mid = (lo + hi) / 2, back = Math.max(w.hz, v + b.hz), hz = (back + w.hz) / 2, shift = back - hz;
          w.x += w.rx * mid - w.rz * shift; w.z += w.rz * mid + w.rx * shift;
          w.hx = (hi - lo) / 2; w.hz = hz;
          w.low = Math.min(w.low, b.low); w.top = Math.max(w.top, b.y + topOf(b, biome));
          w.of.push(b);
          continue;
        }
      }
      flush();
      w = wallOf(b);
    }
    flush();
  }

  // ------------------------------------------- Loose things and posts
  const loose = [];
  const solid = (tag, x, z, yaw, half, kind, material, mass, breakSpeed, deformMax, opt = {}) => {
    if (colliders.length + walls.length >= MAX_SOLIDS || taken.holds(x, z) || houses.holds(x, z)) return null;
    const q = makeRect(x, z, Math.cos(yaw), -Math.sin(yaw), half[0], half[2], "solid", "city");
    if (!taken.clear(q, 0.15) || !houses.clear(q, 0.1) || !solids.clear(q, 0.12) || (!opt.way && !ways.clear(q, -0.9))) return null;
    if (!rectClearOfRoad(q, opt.road ?? 9.9) || !rectClearOfProps(q, 0.6)) return null;
    let foot = -Infinity, low = Infinity;
    for (const [u, v] of half[0] < 0.25 ? FOOT : CORNERS) {
      const p = rectPoint(q, half[0] * u, half[2] * v), h = sampleGroundHeight(p[0], p[1]);
      if (h > foot) foot = h;
      if (h < low) low = h;
    }
    if (foot - low > 0.45) return null;
    const y = kind === KIND.MOVABLE ? foot + 0.02 : low;
    const prop = { tag, x, y, z, yaw, half, seed: seedOf(), collider: colliders.length, ...opt.data };
    colliders.push({ kind, material, pos: [x, y + half[1], z], yaw, half, mass, breakSpeed, deformMax, tag, owner: "city" });
    solidRects.push(q); solids.add(q); loose.push(q);
    props.push(prop);
    return prop;
  };
  /** Yaw of something whose back is toward (nx, nz): local +Z = that direction. */
  const yawOf = (nx, nz) => Math.atan2(nx, nz);
  const M = KIND.MOVABLE, P = KIND.BREAKABLE_POST;

  // Side streets are shut with concrete blocks or steel fences, with a traffic light on the corner
  for (const s of sideStreets) {
    const a = beside(s.i, s.out, 11.5), yaw = yawOf(a.nx, a.nz), rx = a.nz, rz = -a.nx;
    const steel = rand() < 0.5;
    for (const u of [-1.72, 1.72]) {
      if (steel) solid("crowd_fence", a.x + rx * u, a.z + rz * u, yaw, [1.62, 0.55, 0.2], M, MAT.STEEL, 60, 3, 0.1, { way: true });
      else solid("road_block", a.x + rx * u, a.z + rz * u, yaw, [1.62, 0.42, 0.3], M, MAT.CONCRETE, 1500, 5, 0.05, { way: true });
    }
    const c = beside(s.i, s.out, 14.6);
    solid("traffic_light", c.x + rx * 4.3, c.z + rz * 4.3, yaw, [0.09, 1.9, 0.09], P, MAT.STEEL, 80, 8, 0, { road: 12, way: true });
  }
  // Lamps along the front pavement, on both sides of the road in turn
  const lampAt = (x, z, nx, nz) => {
    const l = solid("street_lamp", x, z, yawOf(nx, nz), [0.09, 2.7, 0.09], P, MAT.STEEL, 95, 8, 0, { road: 12.5 });
    if (l) lamps.push({ x, y: l.y, z, prop: props.length - 1, nx, nz });
    return Boolean(l);
  };
  for (const out of SIDES) {
    let s = LAMP_STEP * (out > 0 ? 0.3 : 0.8);
    for (let i = 0; i < n; i += 2) {
      s += 5;
      if (s < LAMP_STEP) continue;
      const p = beside(i, out, LOW ? 13.1 : 14.35);
      if (taken.holds(p.x, p.z)) continue;
      const near = !houses.clear(makeRect(p.x, p.z, 1, 0, 0.2, 0.2, "", ""), 6)
        || paved.some((q) => Math.abs((p.x - q.x) * q.rx + (p.z - q.z) * q.rz) < q.hx && Math.abs((p.z - q.z) * q.rx - (p.x - q.x) * q.rz) < q.hz + 3);
      if (near && lampAt(p.x, p.z, -p.nx, -p.nz)) s = 0;
    }
  }
  // Squares: trees in tubs, benches, a few lamps, cafe tables
  for (const q of squares) {
    const o = (u, v) => [q.x + q.rx * u - q.rz * v, q.z + q.rz * u + q.rx * v];
    const yaw = Math.atan2(-q.rz, q.rx);
    for (const u of [-16.5, -6, 6, 16.5]) {
      const [x, z] = o(u, 2.2);
      solid("tree_tub", x, z, yaw, [0.95, 0.42, 0.95], M, MAT.CONCRETE, 1500, 5, 0.05);
    }
    for (const u of [-11.2, 11.2]) {
      const [x, z] = o(u, 2.2);
      solid("bench", x, z, yaw, [0.9, 0.42, 0.32], M, MAT.WOOD, 75, 1.8, 0.1);
      const [lx, lz] = o(u, 5.8);
      lampAt(lx, lz, q.rz, -q.rx);
    }
  }
  // Along the pavement: benches, tubs, bins and two or three bus shelters, backs to the houses
  {
    let shelters = 0;
    for (const out of SIDES) {
      for (let i = Math.floor(between(6, 14)); i < n; i += Math.floor(between(11, 19))) {
        const p = beside(i, out, LOW ? 13.3 : 14.75), yaw = yawOf(p.nx, p.nz);
        if (taken.holds(p.x, p.z)) continue;
        if (houses.clear(makeRect(p.x, p.z, 1, 0, 0.2, 0.2, "", ""), 4)) continue; // porches need the room in the desert
        const h = houses.holds(p.x + p.nx * 2.2, p.z + p.nz * 2.2)?.b, r = rand();
        if (h && h.y - sampleGroundHeight(p.x, p.z) > 0.32) continue; // steps lead up to that door
        if (shelters < 3 && r < 0.2 && (LOW || (h && !h.shop)) && solid("bus_shelter", p.x, p.z, yaw, [1.95, 1.22, 0.62], M, MAT.STEEL, 420, 4.5, 0.3, { road: 12.6 })) shelters++;
        else if (r < 0.62) solid("tree_tub", p.x, p.z, yaw, [0.62, 0.36, 0.62], M, MAT.CONCRETE, 620, 4, 0.05, { road: 12.5, data: { small: true } });
        else if (r < 0.86) solid("bench", p.x, p.z, yaw, [0.9, 0.42, 0.32], M, MAT.WOOD, 75, 1.8, 0.1, { road: 12.5 });
        else solid("street_bin", p.x, p.z, yaw, [0.24, 0.45, 0.24], M, MAT.PLASTIC, 26, 1.2, 0.1, { road: 12.5 });
      }
    }
  }

  for (const g of gardens) {
    if (g.near) solid("town_tree", g.x, g.z, 0, [0.3, 3, 0.3], KIND.TREE_TRUNK, MAT.WOOD, 0, 0, 0);
  }

  // Parked cars: drawn and wrecked by race-day-world.js like every other car, one group per part of town.
  let cars = 0;
  const parkCar = (x, z, yaw, cluster) => {
    if (cars >= 84 || taken.holds(x, z) || houses.holds(x, z)) return;
    const half = [0.92, 0.72, 2.25];
    const q = makeRect(x, z, Math.cos(yaw), -Math.sin(yaw), half[0], half[2], "solid", "city");
    if (!solids.clear(q, 0.3) || !taken.clear(q, 0.3) || !houses.clear(q, 0.25) || !rectClearOfRoad(q, 13)) return;
    const y = sampleGroundHeight(x, z);
    for (const v of [-1, 1]) {
      const p = rectPoint(q, 0, half[2] * v);
      if (Math.abs(sampleGroundHeight(p[0], p[1]) - y) > 0.4) return;
    }
    const seed = seedOf();
    items.push({ index: items.length, tag: "parked_car", owner: "city:" + cluster, colliderId: 0, pos: [x, y, z], yaw, half, seed, variant: seed % 6 });
    solidRects.push(q); solids.add(q); loose.push(q);
    cars++;
  };
  const clusterOf = (x, z) => (x < cx ? 0 : 1) + (z < cz ? 0 : 2);
  for (const q of parks) {
    for (const v of [-4.6, 4.6]) {
      for (let k = 0; k < 11; k++) {
        if (rand() < 0.25) continue;
        const u = -13.2 + k * 2.64;
        parkCar(q.x + q.rx * u - q.rz * v, q.z + q.rz * u + q.rx * v, Math.atan2(-q.rz, q.rx) + (rand() < 0.5 ? Math.PI : 0), clusterOf(q.x, q.z));
      }
    }
  }
  for (const s of sideStreets) {
    for (const side of [-1, 1]) {
      for (let lat = 19; lat < s.end - 8 && lat < 60; lat += 5.8) {
        if (rand() < 0.62 || Math.abs(lat - 49) < 8) continue;
        const p = beside(s.i, s.out, lat);
        parkCar(p.x + p.nz * side * 2.1, p.z - p.nx * side * 2.1, yawOf(p.nx, p.nz) + (side > 0 ? Math.PI : 0), clusterOf(p.x, p.z));
      }
    }
  }
  for (const st of streets) {
    if (st.kind !== "back" || st.lat > 60) continue;
    for (let k = 2; k < st.pts.length - 2; k += 3) {
      if (rand() < 0.72) continue;
      const a = st.pts[k], b = st.pts[k + 1], l = dist(b[0] - a[0], b[1] - a[1]) || 1;
      if (crossings.some((c) => dist(c[0] - a[0], c[1] - a[1]) < 12)) continue;
      const tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l, side = rand() < 0.5 ? 1 : -1;
      parkCar(a[0] + tz * side * 2.25, a[1] - tx * side * 2.25, Math.atan2(tx * side, tz * side), clusterOf(a[0], a[1]));
    }
  }

  for (const w of walls) {
    colliders.push({
      kind: KIND.CONCRETE_WALL, material: MAT.CONCRETE, pos: [w.x, (w.low + w.top) / 2, w.z], yaw: Math.atan2(-w.rz, w.rx),
      half: [w.hx - 0.1, (w.top - w.low) / 2, w.hz], mass: 0, breakSpeed: 0, deformMax: 0, tag: "building", owner: "city",
    });
    solidRects.push(makeRect(w.x, w.z, w.rx, w.rz, w.hx - 0.1, w.hz, "solid", "city")); // next door's wall touches, it does not overlap
  }

  // ------------------------------------------- Keep trees, bushes and later things out of town
  {
    const town = makeGrid([]), pieces = [];
    const reach = [new Float64Array(n), new Float64Array(n)], from = [new Float64Array(n).fill(1e3), new Float64Array(n).fill(1e3)];
    const mark = (i, out, lat0, lat1, w) => {
      const r = Math.ceil(w / 2.5) + 1, s = slot(out);
      for (let k = -r; k <= r; k++) {
        const j = at(i + k);
        reach[s][j] = Math.max(reach[s][j], lat1);
        from[s][j] = Math.min(from[s][j], lat0);
      }
    };
    for (const b of buildings) {
      const B = BANDS[b.band];
      mark(b.i, b.out, Math.min(B.front, B.back) - 1, (B.toRoad ? B.front + 2 * b.hz : B.front) + 2, b.hx);
    }
    for (const s of sideStreets) mark(s.i, s.out, CLAIM_IN, s.end + 3, SIDE_ROOM);
    for (const q of paved) mark(q.i, q.out, CLAIM_IN, 31, q.hx);
    for (const out of SIDES) {
      const R = reach[slot(out)], F = from[slot(out)];
      // long pieces on straights, short ones in bends
      let next = 0;
      for (let from0 = 0; from0 < n; from0 = next) {
        let half = 10;
        while (half > 4 && Math.abs(NX[at(from0)] * NX[at(from0 + 2 * half)] + NZ[at(from0)] * NZ[at(from0 + 2 * half)]) < 0.992) half -= 2;
        next = from0 + 2 * half;
        const i = from0 + half;
        let far = 0, near = 1e3;
        for (let k = -half; k < half; k++) { far = Math.max(far, R[at(i + k)]); near = Math.min(near, F[at(i + k)]); }
        if (!far) continue;
        near = near < 16 ? CLAIM_IN : near;
        for (let tries = 0; tries < 4 && far - near > 3; tries++, far = near + (far - near) * 0.6) {
          const p = beside(i, out, (near + far) / 2), a = beside(i - half, out, far), b = beside(i + half, out, far), c = beside(i - half, out, near), d = beside(i + half, out, near);
          const len = clamp(Math.max(dist(a.x - b.x, a.z - b.z), dist(c.x - d.x, c.z - d.z)), 8, 5.4 * half + 8);
          const q = makeRect(p.x, p.z, p.nz, -p.nx, len / 2 + 0.4, (far - near) / 2, "town", "city");
          if (!offRoad(q, i, out, far, half + 1, 10.4)) continue;
          pieces.push(q); town.add(q);
          break;
        }
      }
    }
    const bare = (x, z) => !town.holds(x, z);
    const hold = (q) => { if (rectClearOfRoad(q, 10.4)) { pieces.push(q); town.add(q); return true; } return false; };
    // No tree stands in a street: pieces as long as the street is straight
    for (const st of streets) {
      const w = st.half + 2.6, P = st.pts;
      for (let k = 0; k < P.length - 1;) {
        let e = k + 1;
        for (let t = e + 1; t < P.length; t++) {
          const dx = P[t][0] - P[k][0], dz = P[t][1] - P[k][1], l = dist(dx, dz) || 1;
          let off = 0;
          for (let m = k + 1; m < t; m++) off = Math.max(off, Math.abs((P[m][0] - P[k][0]) * dz - (P[m][1] - P[k][1]) * dx) / l);
          if (off > 1.2 || l > 90) break;
          e = t;
        }
        const a = P[k], b = P[e], l = dist(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l;
        // only the part that is still open
        let lo = -1, hi = -1;
        const steps = Math.ceil(l / 5);
        for (let m = 0; m <= steps; m++) {
          const u = (l * m) / steps, x = a[0] + tx * u, z = a[1] + tz * u;
          if (bare(x, z) || bare(x - tz * (w - 1), z + tx * (w - 1)) || bare(x + tz * (w - 1), z - tx * (w - 1))) { if (lo < 0) lo = u; hi = u; }
        }
        k = e;
        if (lo < 0) continue;
        lo = Math.max(st.kind === "side" ? 2 : 0, lo - 5); hi = Math.min(l, hi + 5);
        const piece = (u0, u1) => makeRect(a[0] + tx * (u0 + u1) / 2, a[1] + tz * (u0 + u1) / 2, tx, tz, (u1 - u0) / 2 + 0.6, w, "town", "city");
        if (hold(piece(lo, hi)) || hi - lo < 12) continue;
        const parts = Math.ceil((hi - lo) / 12);
        for (let m = 0; m < parts; m++) hold(piece(lo + ((hi - lo) * m) / parts, lo + ((hi - lo) * (m + 1)) / parts));
      }
    }
    // Where a long piece found no room, the houses still keep their own ground and the pavement before them
    let row = null, inRow = [];
    const close = () => {
      if (row && !hold(row)) for (const b of inRow) hold(makeRect(b.x, b.z, b.rx, b.rz, b.hx + 0.4, b.hz + 0.4, "town", "city"));
      row = null; inRow = [];
    };
    for (const b of buildings) {
      const s = b.band === 0 ? 4.4 : 0.6, q = makeRect(b.x + b.rz * s / 2, b.z - b.rx * s / 2, b.rx, b.rz, b.hx + 0.4, b.hz + s / 2, "town", "city");
      let open = false;
      for (const u of [-1, 1]) for (const v of [-1, 1]) if (!open) { const p = rectPoint(q, u * (b.hx - 0.2), v * (q.hz - 0.2)); open = bare(p[0], p[1]); }
      if (!open) continue;
      if (row && row.rx * b.rx + row.rz * b.rz > 0.9995) {
        const dx = q.cx - row.cx, dz = q.cz - row.cz, u = dx * row.rx + dz * row.rz, v = -dx * row.rz + dz * row.rx;
        const lo = Math.min(-row.hx, u - q.hx), hi = Math.max(row.hx, u + q.hx), v0 = Math.min(-row.hz, v - q.hz), v1 = Math.max(row.hz, v + q.hz);
        if (hi - lo < 80 && hi - lo < 2 * (row.hx + q.hx) + 6 && v1 - v0 < 2 * Math.max(row.hz, q.hz) + 3) {
          const m = (lo + hi) / 2, c = (v0 + v1) / 2;
          const next = makeRect(row.cx + row.rx * m - row.rz * c, row.cz + row.rz * m + row.rx * c, row.rx, row.rz, (hi - lo) / 2, (v1 - v0) / 2, "town", "city");
          if (rectClearOfRoad(next, 10.4)) { row = next; inRow.push(b); continue; }
        }
      }
      close();
      row = q; inRow.push(b);
    }
    close();
    for (const t of turns) hold(makeRect(t.x, t.z, 1, 0, t.r + 1.4, t.r + 1.4, "town", "city"));
    // Lamps, benches and parked cars in odd corners
    for (const q of loose) if (bare(q.cx, q.cz)) hold(makeRect(q.cx, q.cz, q.rx, q.rz, q.hx + 0.3, q.hz + 0.3, "town", "city"));
    // Neighbours become one piece where that wastes little: every later test looks at each claim in turn
    joinPieces(pieces, makeRect, (q) => rectClearOfRoad(q, 10.4));
    for (const q of pieces) if (q) claim(q);
  }

  return {
    biome, seed: (ctx.seed ^ 0x5bd1e995) >>> 0, centre: [coreX, coreZ], paveIn: PAVE_IN, front: BANDS[0].front,
    buildings, streets, turns, paved, zebras, lamps, props, colliders, squares,
    gardens: gardens.filter((g) => g.near || !ways.holds(g.x, g.z)),
    // grass that stays: banks and camps; hard ground under the other venues
    green: claims.filter((q) => q.kind === "bank" || q.kind === "camp").map(plain),
    hard: claims.filter((q) => q.kind === "fan" || q.kind === "parking" || q.kind === "stand" || q.kind === "medical" || q.kind === "jumbotron").map(plain),
  };
}

const plain = (q) => ({ x: q.cx, z: q.cz, rx: q.rx, rz: q.rz, hx: q.hx, hz: q.hz });

/** Heights every drawing and collider agrees on: ground floor, upper floor, top of the walls above the floor. */
export function heightsOf(b, biome) {
  const low = biome === "moab";
  if (b.kind === "shed") return { ground: 7.6, floor: 0, wall: 7.6 };
  if (b.kind === "garage") return { ground: 3.1, floor: 3.0, wall: 3.1 + 3.0 * (b.floors - 1) + 1.1 };
  if (b.kind === "church") return { ground: low ? 6.2 : 9.2, floor: 0, wall: low ? 6.2 : 9.2 };
  const ground = b.kind === "villa" ? 2.9 : b.kind === "hotel" || b.kind === "hall" ? 4.4 : b.shop ? 3.7 : 3.2;
  const floor = b.kind === "office" ? 3.4 : b.kind === "hall" ? 3.6 : b.kind === "villa" ? 2.75 : 2.95;
  return { ground, floor, wall: ground + floor * (b.floors - 1) };
}

/** Top of the solid part of a building above its floor: the walls and a little of the roof. */
function topOf(b, biome) {
  return heightsOf(b, biome).wall + (b.roof === "flat" ? 0.6 : 1.2);
}
