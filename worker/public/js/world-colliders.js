// Pure-JS deterministic world-layout and collider generator seeded from TRK1 bytes.
// Zero Three.js, DOM, or WebGL dependencies — runs identically in the browser,
// Web Workers (replay-worker.js), Cloudflare Workers (replay.ts), and Node (validate_pending.mjs).

export const COLLIDER_KIND = Object.freeze({
  TIRE_STACK: 0,
  ARMCO_RAIL: 1,
  CONCRETE_WALL: 2,
  TREE_TRUNK: 3,
  BOULDER: 4,
  FOAM_BOARD: 5,
  FLEX_BOLLARD: 6,
  BREAKABLE_POST: 7,
  FLOODLIGHT_MAST: 8,
  TERRAIN: 0xFFFF,
});

export const COLLIDER_MAT = Object.freeze({
  RUBBER: 0,
  STEEL: 1,
  CONCRETE: 2,
  WOOD: 3,
  ROCK: 4,
  FOAM: 5,
  PLASTIC: 6,
});

export const MAX_WORLD_COLLIDERS = 3900; // cleanly below SIM_MAX_WORLD_COLLIDERS (4096)
export const WORLD_COLLIDER_STRIDE = 48;

const KERB_KAPPA = 0.022;
const KERB_SMOOTH = 15;
const APRON_COS = Math.cos((20 * Math.PI) / 180);
const BOULDER_COS = Math.cos((25 * Math.PI) / 180);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep01 = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function groveRandom(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

export function fnv1a64(bytes) {
  let lo = 0x84222325;
  let hi = 0xcbf29ce4;
  for (let i = 0; i < bytes.length; i++) {
    lo ^= bytes[i];
    const p0 = (lo & 0xffff) * 0x1b3;
    const p1 = ((lo >>> 16) * 0x1b3) + (p0 >>> 16);
    hi = (Math.imul(hi, 0x1b3) + (lo << 8) + (p1 >>> 16)) >>> 0;
    lo = ((p0 & 0xffff) | (p1 << 16)) >>> 0;
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

export function inferCircuitBiome(track, hash = null) {
  const h = hash ?? (track?.bytes ? fnv1a64(track.bytes) : 0n);
  if (h === 0x1af3d34e95b4c727n) return "eifel";
  if (h === 0xa536a86bb2ea2e20n) return "moab";
  if (h === 0x5cfd08055b56a1e8n) return "alpine";
  // Rotate newly generated 3-day procedural circuits across all 3 GIS mountain biomes
  // deterministically by track hash while keeping synthetic test tracks (< 600 samples) alpine.
  if (h !== 0n && (track?.S ?? 0) >= 600) {
    const biomes = ["alpine", "eifel", "moab"];
    return biomes[Number((h >> 16n) % 3n)];
  }
  return "alpine";
}

/** Parse TRK1 v1/v2 binary without Three.js. Returns null if not a valid TRK1 blob. */
export function parseTrackBytes(bufOrView) {
  if (!bufOrView) return null;
  let bytes;
  let buf;
  let byteOffset = 0;
  if (bufOrView instanceof ArrayBuffer) {
    buf = bufOrView;
    bytes = new Uint8Array(buf);
  } else if (ArrayBuffer.isView(bufOrView)) {
    bytes = new Uint8Array(bufOrView.buffer, bufOrView.byteOffset, bufOrView.byteLength);
    if ((bufOrView.byteOffset & 3) === 0) {
      buf = bufOrView.buffer;
      byteOffset = bufOrView.byteOffset;
    } else {
      buf = bytes.slice().buffer;
      byteOffset = 0;
    }
  } else {
    return null;
  }
  if (bytes.byteLength < 28) return null;
  const dv = new DataView(buf, byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x4b525453) return null;
  const version = dv.getUint16(4, true);
  if (version !== 1 && version !== 2) return null;
  const checkpointCount = dv.getUint16(6, true);
  const S = dv.getUint32(16, true);
  const V = dv.getUint32(20, true);
  const T = dv.getUint32(24, true);
  if (
    S < 8 || S > 1_000_000 ||
    V < 3 || V > 4_000_000 ||
    T < 1 || T > 8_000_000 ||
    checkpointCount < 1 || checkpointCount > 32
  ) {
    return null;
  }
  let need = 28 + 40 * S + 4 * checkpointCount + 12 * V + 12 * T + 12;
  let propCount = 0;
  if (version === 2) {
    if (bytes.byteLength < need + 4) return null;
    propCount = dv.getUint32(need, true);
    if (propCount > 4096) return null;
    need += 4 + 36 * propCount;
  }
  if (bytes.byteLength < need) return null;

  const center = new Array(S);
  const up = new Array(S);
  const tangent = new Array(S);
  const width = new Array(S);
  for (let i = 0; i < S; i++) {
    const o = 28 + 40 * i;
    center[i] = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)];
    up[i] = [dv.getFloat32(o + 12, true), dv.getFloat32(o + 16, true), dv.getFloat32(o + 20, true)];
    tangent[i] = [dv.getFloat32(o + 24, true), dv.getFloat32(o + 28, true), dv.getFloat32(o + 32, true)];
    width[i] = dv.getFloat32(o + 36, true);
  }
  let o = 28 + 40 * S;
  const checkpoints = new Array(checkpointCount);
  for (let c = 0; c < checkpointCount; c++) {
    checkpoints[c] = dv.getUint32(o + 4 * c, true);
    if (checkpoints[c] >= S) return null;
  }
  o += 4 * checkpointCount;
  const verts = new Float32Array(buf, byteOffset + o, V * 3);
  o += 12 * V;
  const tris = new Uint32Array(buf, byteOffset + o, T * 3);
  o += 12 * T;
  const spawnIndex = dv.getUint32(o, true);
  if (spawnIndex >= S) return null;
  o += 12;

  const props = [];
  if (version === 2) {
    o += 4;
    for (let p = 0; p < propCount; p++) {
      props.push({
        type: dv.getUint16(o, true),
        pos: [dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true), dv.getFloat32(o + 12, true)],
        yaw: dv.getFloat32(o + 16, true),
        half: [dv.getFloat32(o + 20, true), dv.getFloat32(o + 24, true), dv.getFloat32(o + 28, true)],
      });
      o += 36;
    }
  }

  return { bytes, center, up, tangent, width, checkpoints, verts, tris, spawnIndex, S, props };
}

function smoothedCurvatureRaw(track, smooth = KERB_SMOOTH) {
  const n = track.S;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = track.tangent[i];
    const t2 = track.tangent[(i + 1) % n];
    const a = track.center[i], b = track.center[(i + 1) % n];
    const spacing = Math.max(0.001, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    raw[i] = (t[0] * t2[2] - t[2] * t2[0]) / spacing;
  }
  const kappa = new Float32Array(n);
  const half = (smooth / 2) | 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -half; k <= half; k++) sum += raw[(i + k + n) % n];
    kappa[i] = sum / smooth;
  }
  return kappa;
}

function circuitGuideRaw(track, kappa = smoothedCurvatureRaw(track)) {
  const n = track.S;
  const distance = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n];
    distance[i + 1] = distance[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const length = distance[n];
  const turns = [], boards = [];
  const brake = new Float32Array(n);
  const lineOff = new Float32Array(n);
  const side = Float32Array.from(kappa, (k) => -Math.max(-1, Math.min(1, k / 0.02)));
  const bend = (k) => (Math.abs(k) >= 0.006 ? Math.sign(k) : 0);
  for (let start = 0; start < n; start++) {
    const direction = bend(kappa[start]);
    if (!direction || bend(kappa[(start + n - 1) % n]) === direction) continue;
    let angle = 0, peak = 0, peakIdx = start, count = 0;
    while (count < n) {
      const i = (start + count) % n;
      if (bend(kappa[i]) !== direction) break;
      const curvature = Math.abs(kappa[i]);
      if (curvature > peak) { peak = curvature; peakIdx = i; }
      angle += curvature * (distance[i + 1] - distance[i]);
      count++;
    }
    if (peak < 0.007 || angle < 0.30) continue;
    turns.push({ start, end: Math.min(n, start + count), peak, peakIdx, direction });
    if (peak < 0.01) continue;
    const severity = Math.min(1, peak / 0.026);
    const approach = 52 + 88 * severity;
    let back = 0, nextBoard = 50;
    for (let step = 1; step < n && back < 150; step++) {
      const i = (start - step + n) % n;
      if (bend(kappa[i])) break;
      const ds = distance[i + 1] - distance[i];
      back += ds;
      if (back >= nextBoard && ds > 0) {
        boards.push({ start, direction, index: i, fraction: (back - nextBoard) / ds, meters: nextBoard });
        nextBoard += 50;
      }
      if (back > approach) continue;
      const phase = back / approach;
      side[i] += direction * severity * 0.82 * Math.sin(Math.PI * phase);
      const bCurve = severity * Math.sin(Math.PI * (0.22 + phase * 0.78)) ** 2;
      if (bCurve > brake[i]) brake[i] = bCurve;
    }
    const toPeak = (peakIdx - start + n) % n;
    for (let j = 0; j < toPeak; j++) {
      brake[(start + j) % n] = severity * 0.5 * (1 - j / toPeak);
    }
    for (let j = 0; j < 24; j++) {
      const i = (start + count + j) % n;
      if (bend(kappa[i])) break;
      side[i] += direction * severity * 0.45 * Math.sin((Math.PI * j) / 24);
    }
  }
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = -8; j <= 8; j++) sum += (9 - Math.abs(j)) * side[(i + j + n) % n];
    lineOff[i] = Math.max(-1, Math.min(1, sum / 81)) * Math.max(0, track.width[i] / 2 - 1.55);
  }
  return { length, distance, turns, boards, brake, lineOff };
}

// Pure-JS mirror of presentation.js broadcastPlan(track)
function broadcastPlanRaw(track) {
  const { center, tangent, width, up, S } = track;
  const shots = [];
  for (let first = 0; first < S;) {
    let end = first, length = 0, bend = 0, signed = 0;
    do {
      const j = (end + 1) % S, t = tangent[end], next = tangent[j];
      const change = t[0] * next[2] - t[2] * next[0];
      signed += change;
      bend += Math.abs(change);
      const a = center[end], b = center[j];
      length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      end++;
    } while (end < S && (length < 34 || (length < 84 && bend < 0.78)));
    if (S - end < 7) end = S;
    const shot = shots.length;
    const fraction = [0.82, 0.28, 0.66, 0.88, 0.48, 0.72][shot % 6];
    const anchor = Math.min(end - 1, Math.floor(first + (end - first) * fraction));
    const lane = Math.abs(signed) < 0.06 ? (shot % 2 ? -1 : 1) : Math.sign(signed);
    const nx = up[anchor][0], ny = up[anchor][1], nz = up[anchor][2];
    const tx = tangent[anchor][0], ty = tangent[anchor][1], tz = tangent[anchor][2];
    let sx = ty * nz - tz * ny;
    let sy = tz * nx - tx * nz;
    let sz = tx * ny - ty * nx;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    sx /= sLen; sy /= sLen; sz /= sLen;
    const lat = lane * (width[anchor] / 2 + 1.12);
    const height = [1.62, 3.9, 1.3, 2.05, 5.9, 2.35][shot % 6];
    const pos = [
      center[anchor][0] + sx * lat + nx * height,
      center[anchor][1] + sy * lat + ny * height,
      center[anchor][2] + sz * lat + nz * height,
    ];
    for (const edge of [first, end - 1]) {
      const span = Math.abs(edge - anchor);
      for (let j = 1; j < span; ++j) {
        const i = anchor + Math.sign(edge - anchor) * j, u = j / span;
        const ry = pos[1] + (center[edge][1] - pos[1]) * u;
        const clearance = ry + 0.48 * u - center[i][1];
        if (clearance < 0.26) pos[1] += (0.26 - clearance) / (1 - u);
      }
    }
    shots.push({ pos, first, end });
    first = end;
  }
  return shots;
}

// Pure-JS exact replica of Three.js r170 Box3.intersectsTriangle SAT
function satForAxes(axes, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez) {
  for (let s = 0, a = axes.length - 3; s <= a; s += 3) {
    const ax = axes[s], ay = axes[s + 1], az = axes[s + 2];
    const r = ex * Math.abs(ax) + ey * Math.abs(ay) + ez * Math.abs(az);
    const p0 = v0x * ax + v0y * ay + v0z * az;
    const p1 = v1x * ax + v1y * ay + v1z * az;
    const p2 = v2x * ax + v2y * ay + v2z * az;
    if (Math.max(-Math.max(p0, p1, p2), Math.min(p0, p1, p2)) > r) return false;
  }
  return true;
}

function boxIntersectsTriangle(bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ, tri) {
  const cx = (bMinX + bMaxX) * 0.5;
  const cy = (bMinY + bMaxY) * 0.5;
  const cz = (bMinZ + bMaxZ) * 0.5;
  const ex = bMaxX - cx;
  const ey = bMaxY - cy;
  const ez = bMaxZ - cz;

  const v0x = tri[0] - cx, v0y = tri[1] - cy, v0z = tri[2] - cz;
  const v1x = tri[3] - cx, v1y = tri[4] - cy, v1z = tri[5] - cz;
  const v2x = tri[6] - cx, v2y = tri[7] - cy, v2z = tri[8] - cz;

  const f0x = v1x - v0x, f0y = v1y - v0y, f0z = v1z - v0z;
  const f1x = v2x - v1x, f1y = v2y - v1y, f1z = v2z - v1z;
  const f2x = v0x - v2x, f2y = v0y - v2y, f2z = v0z - v2z;

  const edgeAxes = [
    0, -f0z, f0y, 0, -f1z, f1y, 0, -f2z, f2y,
    f0z, 0, -f0x, f1z, 0, -f1x, f2z, 0, -f2x,
    -f0y, f0x, 0, -f1y, f1x, 0, -f2y, f2x, 0,
  ];
  if (!satForAxes(edgeAxes, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez)) return false;
  const boxAxes = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (!satForAxes(boxAxes, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez)) return false;
  const triN = [
    f0y * f1z - f0z * f1y,
    f0z * f1x - f0x * f1z,
    f0x * f1y - f0y * f1x,
  ];
  return satForAxes(triN, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez);
}

function broadcastClearanceRaw(track) {
  const views = broadcastPlanRaw(track).map(({ pos, first, end }) => {
    const spans = [];
    let minX = pos[0], minY = pos[1], minZ = pos[2];
    let maxX = pos[0], maxY = pos[1], maxZ = pos[2];
    for (let i = first; i <= end; i++) {
      const base = 12 * (i % track.S);
      const lx = track.verts[base + 3], ly = track.verts[base + 4] + 0.4, lz = track.verts[base + 5];
      const rx = track.verts[base + 6], ry = track.verts[base + 7] + 0.4, rz = track.verts[base + 8];
      if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly; if (ly > maxY) maxY = ly;
      if (lz < minZ) minZ = lz; if (lz > maxZ) maxZ = lz;
      if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
      if (rz < minZ) minZ = rz; if (rz > maxZ) maxZ = rz;
      spans.push([pos[0], pos[1], pos[2], lx, ly, lz, rx, ry, rz]);
    }
    return { spans, minX, minY, minZ, maxX, maxY, maxZ };
  });
  return (p, width, height) => {
    const radius = width / 2 + 0.2;
    const bMinX = p[0] - radius, bMinY = p[1] - 0.15, bMinZ = p[2] - radius;
    const bMaxX = p[0] + radius, bMaxY = p[1] + height * 2.24 + 0.15, bMaxZ = p[2] + radius;
    for (let vi = 0; vi < views.length; vi++) {
      const view = views[vi];
      if (
        view.maxX < bMinX || view.minX > bMaxX ||
        view.maxY < bMinY || view.minY > bMaxY ||
        view.maxZ < bMinZ || view.minZ > bMaxZ
      ) continue;
      const spans = view.spans;
      for (let si = 0; si < spans.length; si++) {
        if (boxIntersectsTriangle(bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ, spans[si])) {
          return false;
        }
      }
    }
    return true;
  };
}

export function computePerimeterFencingLayout(spans, groundHit = null) {
  if (!spans.length) {
    return { runs: [], railSpans: [], taperBays: [], terminals: [], fullCount: 0, postCount: 0 };
  }
  const MESH_BASE_Y = 1.08;
  const MESH_FULL_H = 2.24;
  const runs = [];
  let curRun = [];
  for (let idx = 0; idx < spans.length; idx++) {
    const sp = spans[idx];
    if (curRun.length && curRun[curRun.length - 1][1] !== sp[0]) {
      runs.push(curRun);
      curRun = [];
    }
    curRun.push(sp);
  }
  if (curRun.length) runs.push(curRun);

  const postHeightFromMeters = (dEndMeters) => {
    if (dEndMeters <= 0.05) return 0.0;
    if (dEndMeters >= 9.6) return MESH_FULL_H;
    const t = dEndMeters / 9.6;
    return MESH_FULL_H * (t * t * (3 - 2 * t));
  };

  const posts = [];
  const railSpans = [];
  const taperBays = [];
  const rawTerminals = [];
  const fullFlags = [];
  let fullCount = 0;

  for (const run of runs) {
    const m = run.length;
    const cumLen = new Float32Array(m + 1);
    for (let k = 0; k < m; k++) {
      const a = run[k][0], b = run[k][1];
      cumLen[k + 1] = cumLen[k] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const totalLen = cumLen[m];
    for (let k = 0; k < m; k++) {
      const [a, b] = run[k];
      const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
      // edge x up (0,1,0) = (-ez, 0, ex)
      let nx = -ez, nz = ex;
      const nLen = Math.hypot(nx, nz) || 1;
      nx /= nLen; nz /= nLen;
      const normal = [nx, 0, nz];
      railSpans.push([a, b]);

      const hA = postHeightFromMeters(Math.min(cumLen[k], totalLen - cumLen[k]));
      const hB = postHeightFromMeters(Math.min(cumLen[k + 1], totalLen - cumLen[k + 1]));
      posts.push({ pt: a, extraH: hA });
      if (k === m - 1) posts.push({ pt: b, extraH: hB });

      const isFull = hA >= MESH_FULL_H - 0.01 && hB >= MESH_FULL_H - 0.01;
      fullFlags.push(isFull);
      if (isFull) fullCount++;
      else if (hA > 0.01 || hB > 0.01) {
        taperBays.push({ a, b, hA, hB, normal });
      }
      if (k === 0) {
        const dx = a[0] - b[0], dz = a[2] - b[2];
        const dLen = Math.hypot(dx, dz) || 1;
        rawTerminals.push({ anchor: a, dir: [dx / dLen, 0, dz / dLen] });
      }
      if (k === m - 1) {
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const dLen = Math.hypot(dx, dz) || 1;
        rawTerminals.push({ anchor: b, dir: [dx / dLen, 0, dz / dLen] });
      }
    }
  }

  const terminals = [];
  if (rawTerminals.length) {
    const termLen = 3.2, termH = 0.44, termW = 0.105, tipHScale = 0.46;
    for (const { anchor, dir } of rawTerminals) {
      const anchorCenter = [anchor[0], anchor[1] + 0.60, anchor[2]];
      const tipX = anchor[0] + dir[0] * termLen;
      const tipZ = anchor[2] + dir[2] * termLen;
      let minTipTerrY = Infinity;
      if (groundHit) {
        const nx = -dir[2] * termW * 0.65;
        const nz = dir[0] * termW * 0.65;
        for (const sOff of [0, -1, 1]) {
          const h = groundHit(tipX + nx * sOff, tipZ + nz * sOff);
          if (h && h.point.y < minTipTerrY) minTipTerrY = h.point.y;
        }
      }
      const tipY = Math.min(
        anchorCenter[1] - 0.72,
        minTipTerrY < Infinity ? minTipTerrY - termH * tipHScale - 0.12 : anchorCenter[1] - 0.72,
      );
      const drop = anchorCenter[1] - tipY;
      const mid = [
        anchor[0] + dir[0] * (termLen * 0.52),
        anchorCenter[1] - drop * 0.36,
        anchor[2] + dir[2] * (termLen * 0.52),
      ];
      const tip = [tipX, tipY, tipZ];
      terminals.push({ anchor: anchorCenter, mid, tip, dir, len: termLen, h: termH, w: termW });
    }
  }

  return { runs, posts, railSpans, fullFlags, fullCount, taperBays, terminals, postCount: posts.length };
}

export function computeGuardrailLayout(props, groundHit = null) {
  const sections = props.map(({ pos, yaw, half }) => {
    const alongZ = half[2] > half[0];
    const angle = yaw - (alongZ ? Math.PI / 2 : 0);
    const dir = [Math.cos(angle), 0, -Math.sin(angle)];
    const length = Math.max(half[0], half[2]);
    const p = [pos[0], pos[1], pos[2]];
    return {
      p,
      dir,
      angle,
      h: half[1],
      w: Math.min(half[0], half[2]),
      a: [p[0] - dir[0] * length, p[1], p[2] - dir[2] * length],
      b: [p[0] + dir[0] * length, p[1], p[2] + dir[2] * length],
    };
  });
  const connected = (a, b) =>
    a && b &&
    (a.dir[0] * b.dir[0] + a.dir[2] * b.dir[2]) > 0.94 &&
    Math.hypot(a.b[0] - b.a[0], a.b[2] - b.a[2]) < 0.45 &&
    Math.abs(a.b[1] - b.a[1]) < 0.8;

  const terminalPts = (anchor, section, dirSign) => {
    const termLen = 2.2;
    const tipX = anchor[0] + section.dir[0] * dirSign * termLen;
    const tipZ = anchor[2] + section.dir[2] * dirSign * termLen;
    const tipHit = groundHit ? groundHit(tipX, tipZ) : null;
    let minTipTerrY = tipHit ? tipHit.point.y : Infinity;
    if (groundHit && tipHit) {
      const nx = -section.dir[2] * section.w * 0.65;
      const nz = section.dir[0] * section.w * 0.65;
      const hL = groundHit(tipX + nx, tipZ + nz);
      const hR = groundHit(tipX - nx, tipZ - nz);
      if (hL && hL.point.y < minTipTerrY) minTipTerrY = hL.point.y;
      if (hR && hR.point.y < minTipTerrY) minTipTerrY = hR.point.y;
    }
    const tipY = Math.min(
      anchor[1] - 0.68,
      minTipTerrY < Infinity ? minTipTerrY - section.h * 0.55 - 0.08 : anchor[1] - 0.68,
    );
    const drop = anchor[1] - tipY;
    const mid = [
      anchor[0] + section.dir[0] * dirSign * (termLen * 0.5),
      anchor[1] - drop * 0.32,
      anchor[2] + section.dir[2] * dirSign * (termLen * 0.5),
    ];
    return { mid, tip: [tipX, tipY, tipZ] };
  };

  const smoothDirs = sections.map((section, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const hasPrev = connected(prev, section);
    const hasNext = connected(section, next);
    let dx = 0, dz = 0;
    if (hasPrev && hasNext) {
      dx = next.p[0] - prev.p[0];
      dz = next.p[2] - prev.p[2];
    } else if (hasNext) {
      const vx = next.p[0] - section.p[0], vz = next.p[2] - section.p[2];
      const vLen = Math.hypot(vx, vz) || 1;
      dx = vx / vLen + section.dir[0];
      dz = vz / vLen + section.dir[2];
    } else if (hasPrev) {
      const vx = section.p[0] - prev.p[0], vz = section.p[2] - prev.p[2];
      const vLen = Math.hypot(vx, vz) || 1;
      dx = vx / vLen + section.dir[0];
      dz = vz / vLen + section.dir[2];
    } else {
      return [section.dir[0], 0, section.dir[2]];
    }
    const lenSq = dx * dx + dz * dz;
    if (lenSq > 1e-6) {
      const inv = 1 / Math.sqrt(lenSq);
      return [dx * inv, 0, dz * inv];
    }
    return [section.dir[0], 0, section.dir[2]];
  });

  const terminals = [];
  sections.forEach((section, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const hasPrev = connected(prev, section);
    const hasNext = connected(section, next);
    section.hasPrev = hasPrev;
    section.hasNext = hasNext;
    const { p, a, b } = section;
    if (!hasPrev) {
      if (hasNext) {
        const dPA = Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
        const dPN = Math.hypot(p[0] - next.p[0], p[1] - next.p[1], p[2] - next.p[2]);
        a[1] += ((p[1] - next.p[1]) * dPA) / dPN;
      }
      const { mid, tip } = terminalPts(a, section, -1);
      const term = {
        anchor: [a[0], a[1], a[2]],
        mid,
        tip,
        dir: [-section.dir[0], 0, -section.dir[2]],
        w: section.w,
        h: section.h,
        len: 2.2,
      };
      section.startTerm = term;
      terminals.push(term);
    }
    if (!hasNext) {
      if (hasPrev) {
        const dPB = Math.hypot(p[0] - b[0], p[1] - b[1], p[2] - b[2]);
        const dPP = Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1], p[2] - prev.p[2]);
        b[1] += ((p[1] - prev.p[1]) * dPB) / dPP;
      }
      const { mid, tip } = terminalPts(b, section, 1);
      const term = {
        anchor: [b[0], b[1], b[2]],
        mid,
        tip,
        dir: [section.dir[0], 0, section.dir[2]],
        w: section.w,
        h: section.h,
        len: 2.2,
      };
      section.endTerm = term;
      terminals.push(term);
    }
  });

  return { sections, smoothDirs, terminals };
}

/** Build the complete deterministic world layout & 48-byte-compatible collider list from a TRK1 track or bytes. */
export function buildWorldLayout(trackOrBytes, hash = null) {
  const track = (
    trackOrBytes instanceof ArrayBuffer || ArrayBuffer.isView(trackOrBytes)
  ) ? parseTrackBytes(trackOrBytes) : trackOrBytes;

  if (!track || !track.S || track.S < 8 || !track.center || !track.verts || !track.tris) {
    return null;
  }

  const n = track.S;
  const props = track.props && track.props.length ? track.props : null;

  const CK_TIRE = COLLIDER_KIND.TIRE_STACK;
  const CK_ARMCO = COLLIDER_KIND.ARMCO_RAIL;
  const CK_CONCRETE = COLLIDER_KIND.CONCRETE_WALL;
  const CK_TREE = COLLIDER_KIND.TREE_TRUNK;
  const CK_BOULDER = COLLIDER_KIND.BOULDER;
  const CK_FOAM_BOARD = COLLIDER_KIND.FOAM_BOARD;
  const CK_FLEX_BOLLARD = COLLIDER_KIND.FLEX_BOLLARD;
  const CK_BREAKABLE_POST = COLLIDER_KIND.BREAKABLE_POST;
  const CK_FLOODLIGHT = COLLIDER_KIND.FLOODLIGHT_MAST;

  const CM_RUBBER = COLLIDER_MAT.RUBBER;
  const CM_STEEL = COLLIDER_MAT.STEEL;
  const CM_CONCRETE = COLLIDER_MAT.CONCRETE;
  const CM_WOOD = COLLIDER_MAT.WOOD;
  const CM_ROCK = COLLIDER_MAT.ROCK;
  const CM_FOAM = COLLIDER_MAT.FOAM;
  const CM_PLASTIC = COLLIDER_MAT.PLASTIC;

  const worldColliders = [];
  const addWorldCollider = ({ kind, material, pos, yaw = 0, half, mass = 0, breakSpeed = 0, deformMax = 0 }) => {
    if (worldColliders.length >= MAX_WORLD_COLLIDERS) return 0;
    const px = Number(pos[0]), py = Number(pos[1]), pz = Number(pos[2]);
    const hx = Math.max(0.05, Math.abs(Number(half[0])));
    const hy = Math.max(0.05, Math.abs(Number(half[1])));
    const hz = Math.max(0.05, Math.abs(Number(half[2])));
    const yw = Number.isFinite(yaw) ? yaw : 0;
    if (
      !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) ||
      !Number.isFinite(hx) || !Number.isFinite(hy) || !Number.isFinite(hz)
    ) {
      return 0;
    }
    const id = worldColliders.length + 1;
    worldColliders.push({
      id,
      kind,
      material,
      pos: [px, py, pz],
      yaw: yw,
      half: [hx, hy, hz],
      mass,
      breakSpeed,
      deformMax,
    });
    return id;
  };

  const circuit = hash ?? (track.bytes ? fnv1a64(track.bytes) : 0n);
  const club = circuit === 0x1af3d34e95b4c727n;
  const ridge = circuit === 0xa536a86bb2ea2e20n;
  const biome = inferCircuitBiome(track, circuit);
  let seed = (Number(circuit & 0xffffffffn) >>> 0) || 1;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

  const norm3 = (x, y, z) => {
    const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    return [x * inv, y * inv, z * inv];
  };

  const frame = (i) => {
    const c = track.center[i];
    const u0 = track.up[i], t0 = track.tangent[i];
    const [ux, uy, uz] = norm3(u0[0], u0[1], u0[2]);
    const [tx, ty, tz] = norm3(t0[0], t0[1], t0[2]);
    const [sx, sy, sz] = norm3(uy * tz - uz * ty, uz * tx - ux * tz, ux * ty - uy * tx);
    return {
      c: [c[0], c[1], c[2]],
      u: [ux, uy, uz],
      t: [tx, ty, tz],
      side: [sx, sy, sz],
    };
  };

  const insideSign = (i) => {
    const f = frame(i);
    const t2 = track.tangent[(i + 1) % n];
    const dx = t2[0] - f.t[0], dy = t2[1] - f.t[1], dz = t2[2] - f.t[2];
    return Math.sign(dx * f.side[0] + dy * f.side[1] + dz * f.side[2]) || 1;
  };

  const buildingBasis = (th, sh, out) => {
    const fx = sh[0] * out, fy = sh[1] * out, fz = sh[2] * out;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    const fwdOut = [fx / fLen, fy / fLen, fz / fLen];
    // upY (0,1,0) x fwdOut = (fwdOut.z, 0, -fwdOut.x)
    const rx = fwdOut[2], rz = -fwdOut[0];
    const rLen = Math.hypot(rx, rz) || 1;
    const rightAlong = [rx / rLen, 0, rz / rLen];
    return { rightAlong, fwdOut };
  };

  const localToWorldBasis = (rightAlong, fwdOut, base, lx, ly, lz) => [
    base[0] + rightAlong[0] * lx + fwdOut[0] * lz,
    base[1] + ly,
    base[2] + rightAlong[2] * lx + fwdOut[2] * lz,
  ];

  let minY = Infinity, maxCY = -Infinity, cx = 0, cz = 0, maxR = 0;
  for (let i = 0; i < n; i++) {
    const c = track.center[i];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxCY) maxCY = c[1];
    cx += c[0] / n;
    cz += c[2] / n;
  }
  for (let i = 0; i < n; i++) {
    const c = track.center[i];
    maxR = Math.max(maxR, Math.hypot(c[0] - cx, c[2] - cz));
  }
  const groundY = minY - 1.35;

  const trackHalfN = Math.ceil(n / 2);
  const trackFlatX = new Float32Array(trackHalfN);
  const trackFlatZ = new Float32Array(trackHalfN);
  const trackFlatHW = new Float32Array(trackHalfN);
  for (let k = 0; k < trackHalfN; k++) {
    const i = k * 2;
    const c = track.center[i];
    trackFlatX[k] = c[0];
    trackFlatZ[k] = c[2];
    trackFlatHW[k] = track.width[i] * 0.5;
  }
  const distToTrackXZ = (px, pz) => {
    let bestD2 = Infinity;
    for (let k = 0; k < trackHalfN; k += 2) {
      const dx = px - trackFlatX[k], dz = pz - trackFlatZ[k];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) bestD2 = d2;
    }
    return Math.sqrt(bestD2);
  };

  // Fixed per-biome GIS inner offset matching worker/public/textures/gis/*_dem.bin
  // so Moab canyon benches/mesas never drift between headless referee and browser.
  const gisRInOffset = biome === "moab" || club ? 155 : 165;
  const moabFoothillStart = maxR + Math.max(36, gisRInOffset - 90);
  const moabFoothillEnd = maxR + gisRInOffset + 45;
  const moabValleySample = (wx, wz) => {
    const dTrack = distToTrackXZ(wx, wz);
    const corridorFade = smoothstep01(16, 46, dTrack);
    if (corridorFade <= 0.0001) {
      return { yOff: 0, washMask: 1, corridorFade: 0, terraced: 0, foothillT: 0, dTrack };
    }
    const rFromC = Math.hypot(wx - cx, wz - cz);
    const outerTaper = 1 - smoothstep01(moabFoothillEnd + 95, moabFoothillEnd + 215, rFromC);
    const foothillT = smoothstep01(moabFoothillStart, moabFoothillEnd, rFromC) * outerTaper;
    const nx = wx * 0.0068, nz = wz * 0.0068;
    const arroyo = Math.abs(Math.sin(nx * 1.45 + Math.cos(nz * 1.15) * 1.65 + 0.4));
    const washMask = smoothstep01(0.14, 0.58, arroyo);
    const swell1 = 0.5 + 0.5 * Math.sin(nx * 2.1 - nz * 1.3 + 0.8) * Math.cos(nz * 1.7 + nx * 0.9);
    const swell2 = 0.5 + 0.5 * Math.sin(wx * 0.017 + wz * 0.013 + 1.4) * Math.cos(wx * 0.011 - wz * 0.019);
    const floorRipple = 0.16 + 0.34 * swell2 + 0.18 * (0.5 + 0.5 * Math.sin(wx * 0.041 - wz * 0.037 + 0.6));
    const rawH = (swell1 * 5.8 + swell2 * 2.6) * (washMask * (1 - foothillT * 0.45) + foothillT * 0.45);
    const stepSize = 2.15;
    const st = rawH / stepSize;
    const stFloor = Math.floor(st);
    const terraced = (stFloor + smoothstep01(0.28, 0.72, st - stFloor)) * stepSize;
    const foothillRise = foothillT * (2.4 + swell1 * 4.8 + swell2 * 2.4);
    const yOff = ((terraced + floorRipple) * outerTaper + foothillRise) * corridorFade;
    return { yOff, washMask, corridorFade, terraced, foothillT, dTrack };
  };
  const moabValleySurfaceY = (wx, wz) => groundY - 0.02 + moabValleySample(wx, wz).yOff;

  // Match ambience.js's 8 landscapeSeed RNG draws so tree PRNG sequence stays clean
  const landscapeSeeds = Array.from({ length: 8 }, () => Math.floor(rand() * 4294967296));
  const baseSeed = seed;

  const { groundHit, sampleGroundHeight } = (() => {
    const verts = track.verts, tris = track.tris;
    const hasMesh = Boolean(verts && verts.length >= 9 && tris && tris.length >= 3);
    if (!hasMesh) {
      return {
        groundHit: () => null,
        sampleGroundHeight: (x, z) => (
          biome === "moab" && Number.isFinite(x) && Number.isFinite(z) ? moabValleySurfaceY(x, z) : groundY
        ),
      };
    }
    const triCount = tris.length / 3;
    const vcount = verts.length / 3;
    const hasApron = vcount >= n * 12 + 4;
    const physKerbStart = hasApron ? n * 12 : n * 4;
    const physKerbEnd = hasApron ? vcount - 4 : vcount;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < verts.length; i += 3) {
      const vx = verts[i], vz = verts[i + 2];
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    const GRID = 32;
    const invSpanX = GRID / Math.max(1e-3, maxX - minX);
    const invSpanZ = GRID / Math.max(1e-3, maxZ - minZ);
    const cells = Array.from({ length: GRID * GRID }, () => []);
    for (let t = 0; t < triCount; t++) {
      const v0 = tris[t * 3], v1 = tris[t * 3 + 1], v2 = tris[t * 3 + 2];
      if (
        (v0 >= physKerbStart && v0 < physKerbEnd) ||
        (v1 >= physKerbStart && v1 < physKerbEnd) ||
        (v2 >= physKerbStart && v2 < physKerbEnd)
      ) continue;
      const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3;
      const ax = verts[i0], az = verts[i0 + 2];
      const bx = verts[i1], bz = verts[i1 + 2];
      const cx2 = verts[i2], cz2 = verts[i2 + 2];
      const x0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(ax, bx, cx2) - minX) * invSpanX)));
      const x1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(ax, bx, cx2) - minX) * invSpanX)));
      const z0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(az, bz, cz2) - minZ) * invSpanZ)));
      const z1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(az, bz, cz2) - minZ) * invSpanZ)));
      for (let gz = z0; gz <= z1; gz++) {
        const row = gz * GRID;
        for (let gx = x0; gx <= x1; gx++) cells[row + gx].push(t);
      }
    }
    const sampleYOnly = (x, z) => {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return groundY;
      const gx = Math.floor((x - minX) * invSpanX);
      const gz = Math.floor((z - minZ) * invSpanZ);
      if (gx >= 0 && gx < GRID && gz >= 0 && gz < GRID) {
        const list = cells[gz * GRID + gx];
        let bestY = -Infinity;
        for (let k = 0; k < list.length; k++) {
          const t = list[k];
          const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
          const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
          const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
          const cx2 = verts[i2], cy2 = verts[i2 + 1], cz2 = verts[i2 + 2];
          const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
          const e2x = cx2 - ax, e2y = cy2 - ay, e2z = cz2 - az;
          const det = e1x * e2z - e1z * e2x;
          if (Math.abs(det) < 1e-9) continue;
          const dx = x - ax, dz = z - az;
          const u = (dx * e2z - dz * e2x) / det;
          if (u < -1e-6 || u > 1 + 1e-6) continue;
          const v = (e1x * dz - e1z * dx) / det;
          if (v < -1e-6 || u + v > 1 + 1e-6) continue;
          const y = ay + u * e1y + v * e2y;
          if (y > bestY) bestY = y;
        }
        if (bestY > -Infinity) return bestY;
      }
      return biome === "moab" ? moabValleySurfaceY(x, z) : groundY;
    };
    const hitFn = !props
      ? () => null
      : (x, z) => {
          const gx = Math.floor((x - minX) * invSpanX);
          const gz = Math.floor((z - minZ) * invSpanZ);
          if (gx < 0 || gx >= GRID || gz < 0 || gz >= GRID) return null;
          const list = cells[gz * GRID + gx];
          let bestY = -Infinity, bestNy = 1, slopeX = 0, slopeZ = 0;
          for (let k = 0; k < list.length; k++) {
            const t = list[k];
            const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
            const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
            const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
            const cx2 = verts[i2], cy2 = verts[i2 + 1], cz2 = verts[i2 + 2];
            const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            const e2x = cx2 - ax, e2y = cy2 - ay, e2z = cz2 - az;
            const det = e1x * e2z - e1z * e2x;
            if (Math.abs(det) < 1e-9) continue;
            const dx = x - ax, dz = z - az;
            const u = (dx * e2z - dz * e2x) / det;
            if (u < -1e-6 || u > 1 + 1e-6) continue;
            const v = (e1x * dz - e1z * dx) / det;
            if (v < -1e-6 || u + v > 1 + 1e-6) continue;
            const y = ay + u * e1y + v * e2y;
            if (y > bestY) {
              bestY = y;
              const nx = e1y * e2z - e1z * e2y;
              const ny = e1z * e2x - e1x * e2z;
              const nz = e1x * e2y - e1y * e2x;
              bestNy = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
              slopeX = -nx / ny;
              slopeZ = -nz / ny;
            }
          }
          return bestY > -Infinity ? { point: { y: bestY }, face: { normal: { y: bestNy } }, slopeX, slopeZ } : null;
        };
    return { groundHit: hitFn, sampleGroundHeight: sampleYOnly };
  })();

  const kappa = smoothedCurvatureRaw(track);
  const guide = circuitGuideRaw(track, kappa);
  const zones = (() => {
    let a = 0;
    while (a < n && Math.abs(kappa[a]) > KERB_KAPPA) a++;
    if (a >= n) return [];
    const out = [];
    let runStart = -1;
    for (let s = 1; s <= n; s++) {
      const inz = s < n && Math.abs(kappa[(a + s) % n]) > KERB_KAPPA;
      if (inz && runStart < 0) runStart = s;
      else if (!inz && runStart >= 0) {
        let peak = 0, peakIdx = (a + runStart) % n;
        for (let k = runStart; k < s; k++) {
          const ii = (a + k) % n;
          if (Math.abs(kappa[ii]) > peak) { peak = Math.abs(kappa[ii]); peakIdx = ii; }
        }
        out.push({ start: (a + runStart) % n, len: s - runStart, peak, peakIdx });
        runStart = -1;
      }
    }
    out.sort((p, q) => q.peak - p.peak);
    return out;
  })();

  const clearOfTrack = (px, pz, extraMargin = 7.0) => {
    for (let k = 0; k < trackHalfN; k++) {
      const dx = px - trackFlatX[k], dz = pz - trackFlatZ[k];
      const r = trackFlatHW[k] + extraMargin;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  };

  const clearOfProps = (px, pz, margin = 2.0) => {
    if (!props) return true;
    for (let i = 0; i < props.length; i++) {
      const pr = props[i];
      const dx = px - pr.pos[0], dz = pz - pr.pos[2];
      const r = Math.hypot(pr.half[0], pr.half[2]) + margin;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  };

  const buildingFootprints = [];
  const clearOfBuildings = (px, pz, margin = 0) => {
    for (let i = 0; i < buildingFootprints.length; i++) {
      const fp = buildingFootprints[i];
      const dx = px - fp.x, dz = pz - fp.z;
      const rr = fp.r + margin;
      if (dx * dx + dz * dz < rr * rr) return false;
    }
    return true;
  };

  const flagSites = [];
  const FLAG_PALETTE = [
    0xdc2824, 0xf2f5f8, 0x1e58b8, 0xf4a81e, 0x16a85a, 0xe85a1c, 0x18a4b8, 0xd42244,
  ];
  let mainStandOut = 1;
  let mainStraightLen = 40;
  const standDefs = [];

  // ------------------------------------------- 1. Grandstands
  {
    const STEP_H = 0.49, STEP_D = 1.06;
    const tryStand = (i0, out, L, tiers, dist, isMain = false) => {
      const f = frame(i0);
      const tLenH = Math.hypot(f.t[0], f.t[2]) || 1;
      const th = [f.t[0] / tLenH, 0, f.t[2] / tLenH];
      // upY (0,1,0) x th = (th.z, 0, -th.x)
      const sLenH = Math.hypot(th[2], -th[0]) || 1;
      const sh = [th[2] / sLenH, 0, -th[0] / sLenH];
      const base = [
        f.c[0] + sh[0] * out * dist,
        groundY,
        f.c[2] + sh[2] * out * dist,
      ];
      const depth = tiers * STEP_D + 3.2;
      for (const [dl, dd] of [
        [0, 0], [-L / 2, 0], [L / 2, 0],
        [-L / 2, depth], [L / 2, depth], [0, depth],
      ]) {
        const px = base[0] + th[0] * dl + sh[0] * out * dd;
        const pz = base[2] + th[2] * dl + sh[2] * out * dd;
        if (!clearOfTrack(px, pz, 7.2)) return false;
      }
      const hit = groundHit(base[0], base[2]);
      if (hit) {
        if (Math.abs(hit.face.normal.y) < APRON_COS) return false;
        base[1] = hit.point.y;
      }
      if (isMain) base[1] = Math.max(base[1], f.c[1] - 0.73);
      standDefs.push({ base, th, sh, out, L, tiers, isMain });
      buildingFootprints.push({
        x: base[0] + sh[0] * out * depth * 0.5,
        z: base[2] + sh[2] * out * depth * 0.5,
        r: Math.hypot(L * 0.5, depth * 0.5) + 2.8,
      });
      return true;
    };

    let run = 1;
    while (run < 16 && Math.abs(kappa[run % n]) < 0.008 && Math.abs(kappa[(n - run) % n]) < 0.008) run++;
    mainStraightLen = Math.max(32, Math.min(72, run * 2 * 2.5 * 0.8));
    const d0 = track.width[0] * 0.5 + 11.5;
    if (tryStand(0, 1, mainStraightLen, 8, d0, true)) {
      mainStandOut = 1;
    } else if (tryStand(0, -1, mainStraightLen, 8, d0, true)) {
      mainStandOut = -1;
    }
    let small = 0;
    for (const z of zones) {
      if (small >= 3) break;
      if (z.len < 4) continue;
      if (tryStand(z.peakIdx, -insideSign(z.peakIdx), 18, 4, track.width[z.peakIdx] * 0.5 + 15.5, false)) {
        small++;
      }
    }

    for (const sd of standDefs) {
      const { base, th, sh, out, L, tiers, isMain } = sd;
      const { rightAlong: stRight, fwdOut: stOut } = buildingBasis(th, sh, out);
      const depth = tiers * STEP_D;
      const topTierY = tiers * STEP_H;
      const roofH = topTierY + 3.55;
      const bays = Math.max(2, Math.round(L / 10));
      const mastTopY = roofH + 3.4;
      const mastZ = depth + 0.95;

      let minFootY = base[1];
      for (const [dl, dd] of [
        [-L * 0.5, 0], [0, 0], [L * 0.5, 0],
        [-L * 0.5, depth + 1.0], [0, depth + 1.0], [L * 0.5, depth + 1.0],
      ]) {
        const fx = base[0] + stRight[0] * dl + stOut[0] * dd;
        const fz = base[2] + stRight[2] * dl + stOut[2] * dd;
        const fh = groundHit(fx, fz);
        const fy = fh ? fh.point.y : (biome === "moab" ? moabValleySurfaceY(fx, fz) : groundY);
        if (fy < minFootY) minFootY = fy;
      }
      const skirtDepth = Math.min(14.0, Math.max(3.6, base[1] - minFootY + 1.5));
      sd.skirtDepth = skirtDepth;

      const flagStep = isMain ? 1 : Math.max(1, Math.floor(bays / 2));
      for (let b = 0; b <= bays; b += flagStep) {
        const mx = -L * 0.5 + (b / bays) * L;
        flagSites.push({
          p: [
            base[0] + stRight[0] * mx + stOut[0] * mastZ,
            base[1] + mastTopY - 0.15,
            base[2] + stRight[2] * mx + stOut[2] * mastZ,
          ],
          poleH: 2.85,
          scale: isMain ? 1.12 : 0.92,
          colorHex: FLAG_PALETTE[(flagSites.length + (isMain ? 0 : 2)) % FLAG_PALETTE.length],
          isGround: false,
        });
      }

      const standYaw = Math.atan2(stOut[0], stOut[2]);
      const plinthBotY = 0.04 - skirtDepth;
      const frontTopY = 1.75;
      const frontCy = (frontTopY + plinthBotY) * 0.5;
      const frontHy = (frontTopY - plinthBotY) * 0.5;
      const frontC = localToWorldBasis(stRight, stOut, base, 0, frontCy, -0.19);
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: frontC,
        yaw: standYaw,
        half: [L * 0.5 + 0.15, frontHy, 0.19],
      });
      const standTopY = Math.max(5.2, topTierY + 2.2);
      const standCy = (standTopY + plinthBotY) * 0.5;
      const standHy = (standTopY - plinthBotY) * 0.5;
      const standSpanZ = depth + 1.05;
      const standC = localToWorldBasis(stRight, stOut, base, 0, standCy, standSpanZ * 0.5);
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: standC,
        yaw: standYaw,
        half: [L * 0.5 + 0.40, standHy, standSpanZ * 0.5],
      });
    }
  }

  // ------------------------------------------- 2. Pit complex & timing tower
  let pitPlacement = null;
  let pitWindsockSite = null;
  {
    const pitOut = -mainStandOut;
    const f0 = frame(0);
    const tLen0 = Math.hypot(f0.t[0], f0.t[2]) || 1;
    const th0 = [f0.t[0] / tLen0, 0, f0.t[2] / tLen0];
    const sLen0 = Math.hypot(th0[2], -th0[0]) || 1;
    const sh0 = [th0[2] / sLen0, 0, -th0[0] / sLen0];
    const pitL = Math.max(30, Math.min(62, mainStraightLen * 0.92));
    const pitDepth = 12.5;
    const pitDist = track.width[0] * 0.5 + 12.2;

    const tryPit = (sideOut) => {
      const base = [
        f0.c[0] + sh0[0] * sideOut * pitDist,
        groundY,
        f0.c[2] + sh0[2] * sideOut * pitDist,
      ];
      for (const [dl, dd] of [
        [0, 0], [-pitL / 2, 0], [pitL / 2, 0],
        [-pitL / 2, pitDepth], [pitL / 2, pitDepth], [0, pitDepth],
      ]) {
        const px = base[0] + th0[0] * dl + sh0[0] * sideOut * dd;
        const pz = base[2] + th0[2] * dl + sh0[2] * sideOut * dd;
        if (!clearOfTrack(px, pz, 7.2) || !clearOfBuildings(px, pz, 2.0)) return null;
      }
      const hit = groundHit(base[0], base[2]);
      if (hit) {
        if (Math.abs(hit.face.normal.y) < APRON_COS) return null;
        base[1] = hit.point.y;
      }
      base[1] = Math.max(base[1], f0.c[1] - 0.38);
      return { base, sideOut };
    };

    const placed = tryPit(pitOut) || tryPit(-pitOut);
    if (placed) {
      const { base, sideOut } = placed;
      const { rightAlong, fwdOut } = buildingBasis(th0, sh0, sideOut);
      buildingFootprints.push({
        x: base[0] + sh0[0] * sideOut * pitDepth * 0.5,
        z: base[2] + sh0[2] * sideOut * pitDepth * 0.5,
        r: Math.hypot(pitL * 0.5, pitDepth * 0.5) + 4.5,
      });

      const garageH = 4.2, hospH = 3.6, totalH = garageH + hospH;
      const canopyY = totalH + 0.82;
      const roofFlags = Math.max(5, Math.min(9, Math.round(pitL / 7.5)));
      for (let fIdx = 0; fIdx < roofFlags; fIdx++) {
        const rx = -pitL * 0.45 + (fIdx / Math.max(1, roofFlags - 1)) * pitL * 0.90;
        flagSites.push({
          p: [
            base[0] + rightAlong[0] * rx + fwdOut[0] * (-3.1),
            base[1] + canopyY + 0.14,
            base[2] + rightAlong[2] * rx + fwdOut[2] * (-3.1),
          ],
          poleH: 2.55,
          scale: 0.98,
          colorHex: FLAG_PALETTE[(fIdx + 1) % FLAG_PALETTE.length],
          isGround: false,
        });
      }
      for (const wsLat of [1.8, 4.2]) {
        const wx = base[0] + th0[0] * (pitL * 0.5 + 3.2) + sh0[0] * sideOut * wsLat;
        const wz = base[2] + th0[2] * (pitL * 0.5 + 3.2) + sh0[2] * sideOut * wsLat;
        if (!clearOfTrack(wx, wz, 5.2)) continue;
        const hit = groundHit(wx, wz);
        const wy = hit ? hit.point.y : base[1];
        pitWindsockSite = { p: [wx, wy, wz], yaw: Math.atan2(th0[0], th0[2]), colliderId: 0 };
        break;
      }

      let towerX = pitL * 0.5 + 3.0;
      let towerZ = 1.6;
      const twAx = base[0] + rightAlong[0] * towerX + fwdOut[0] * towerZ;
      const twAz = base[2] + rightAlong[2] * towerX + fwdOut[2] * towerZ;
      if (!clearOfTrack(twAx, twAz, 7.2)) {
        const altX = -pitL * 0.5 - 3.0;
        const twBx = base[0] + rightAlong[0] * altX + fwdOut[0] * towerZ;
        const twBz = base[2] + rightAlong[2] * altX + fwdOut[2] * towerZ;
        if (clearOfTrack(twBx, twBz, 7.2)) {
          towerX = altX;
        } else {
          towerX = pitL * 0.32;
          towerZ = pitDepth + 2.1;
        }
      }
      buildingFootprints.push({
        x: base[0] + rightAlong[0] * towerX + fwdOut[0] * towerZ,
        z: base[2] + rightAlong[2] * towerX + fwdOut[2] * towerZ,
        r: 3.4,
      });

      const towerH = 16.4;
      const pitYaw = Math.atan2(fwdOut[0], fwdOut[2]);
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: localToWorldBasis(rightAlong, fwdOut, base, 0, 0.58, -6.10),
        yaw: pitYaw,
        half: [(pitL + 1.6) * 0.5, 0.65, 0.28],
      });
      for (const ex of [pitL * 0.31, -pitL * 0.185]) {
        addWorldCollider({
          kind: CK_CONCRETE,
          material: CM_STEEL,
          pos: localToWorldBasis(rightAlong, fwdOut, base, ex, 1.25, -5.34),
          yaw: pitYaw,
          half: [2.40, 1.28, 0.88],
        });
      }
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: localToWorldBasis(rightAlong, fwdOut, base, 0, totalH * 0.5, pitDepth * 0.5),
        yaw: pitYaw,
        half: [pitL * 0.5 + 0.35, totalH * 0.5 + 0.4, pitDepth * 0.5],
      });
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: localToWorldBasis(rightAlong, fwdOut, base, towerX, towerH * 0.5 + 0.2, towerZ),
        yaw: pitYaw,
        half: [1.65, towerH * 0.5 + 0.5, 1.45],
      });

      pitPlacement = {
        base, sideOut, th0, sh0, pitL, pitDepth, towerX, towerZ, towerH, totalH, canopyY, rightAlong, fwdOut,
      };
    }
  }

  // Compute driveable iRacing-style Pit Lane geometry (entry spline, speed-limit zone, Box #27, exit spline)
  // and reserve throat clearances in buildingFootprints so no masts/trees/signs block pit entry or exit.
  let pitLane = null;
  if (pitPlacement) {
    const { base, sideOut, th0, pitL, fwdOut } = pitPlacement;
    const laneZ = -2.65; // Working fast-lane center (between engineer stands z=-4.46 and garage front z=0)
    const boxZ = -2.15;  // Pit-box stop pocket alongside garages (generous 1.21 m wall clearance)
    const limitInAlong = -pitL * 0.5 + 0.5;
    const limitOutAlong = pitL * 0.5 - 0.5;
    const mouthInAlong = -pitL * 0.5 - 3.2;
    const mouthOutAlong = pitL * 0.5 + 3.2;

    const toWorldPit = (along, zOff) => {
      const wx = base[0] + th0[0] * along + fwdOut[0] * zOff;
      const wz = base[2] + th0[2] * along + fwdOut[2] * zOff;
      return [wx, sampleGroundHeight(wx, wz), wz];
    };

    const walkTrackIdx = (dir, targetMeters) => {
      let acc = 0;
      let idx = 0;
      const maxSteps = Math.min(34, Math.floor(n * 0.14));
      for (let s = 0; s < maxSteps; s++) {
        const nextIdx = (idx + dir + n) % n;
        const a = track.center[idx], b = track.center[nextIdx];
        acc += Math.hypot(b[0] - a[0], b[2] - a[2]);
        idx = nextIdx;
        if (acc >= targetMeters) break;
      }
      return idx;
    };

    const throatTargetM = pitL * 0.5 + 34.0;
    const entryTrackIdx = walkTrackIdx(-1, throatTargetM);
    const exitTrackIdx = walkTrackIdx(1, throatTargetM);
    const fEntry = frame(entryTrackIdx);
    const fExit = frame(exitTrackIdx);

    // Anchor entry/exit throats right onto the track asphalt outer edge on sideOut
    const entryEdgeOff = Math.max(2.2, track.width[entryTrackIdx] * 0.5 - 0.35);
    const exitEdgeOff = Math.max(2.2, track.width[exitTrackIdx] * 0.5 - 0.35);
    const entryStart = [
      fEntry.c[0] + fEntry.side[0] * sideOut * entryEdgeOff,
      fEntry.c[1],
      fEntry.c[2] + fEntry.side[2] * sideOut * entryEdgeOff,
    ];
    const exitEnd = [
      fExit.c[0] + fExit.side[0] * sideOut * exitEdgeOff,
      fExit.c[1],
      fExit.c[2] + fExit.side[2] * sideOut * exitEdgeOff,
    ];
    const mouthIn = toWorldPit(mouthInAlong, laneZ);
    const mouthOut = toWorldPit(mouthOutAlong, laneZ);

    const hermitePt = (p0, t0, p1, t1, u) => {
      const u2 = u * u, u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = -2 * u3 + 3 * u2;
      const h11 = u3 - u2;
      const x = h00 * p0[0] + h10 * t0[0] + h01 * p1[0] + h11 * t1[0];
      const z = h00 * p0[2] + h10 * t0[2] + h01 * p1[2] + h11 * t1[2];
      const gy = sampleGroundHeight(x, z);
      const yLin = p0[1] * (1 - u) + p1[1] * u;
      // Blend smoothly to exact track edge elevation near u=0 or u=1
      const y = gy * 0.85 + yLin * 0.15;
      return [x, y, z];
    };

    const entrySpan = Math.max(12, Math.hypot(mouthIn[0] - entryStart[0], mouthIn[2] - entryStart[2]));
    const exitSpan = Math.max(12, Math.hypot(exitEnd[0] - mouthOut[0], exitEnd[2] - mouthOut[2]));
    const fETLen = Math.hypot(fEntry.t[0], fEntry.t[2]) || 1;
    const fXTLen = Math.hypot(fExit.t[0], fExit.t[2]) || 1;
    const entryT0 = [(fEntry.t[0] / fETLen) * entrySpan * 0.72, 0, (fEntry.t[2] / fETLen) * entrySpan * 0.72];
    const entryT1 = [th0[0] * entrySpan * 0.72, 0, th0[2] * entrySpan * 0.72];
    const exitT0 = [th0[0] * exitSpan * 0.72, 0, th0[2] * exitSpan * 0.72];
    const exitT1 = [(fExit.t[0] / fXTLen) * exitSpan * 0.72, 0, (fExit.t[2] / fXTLen) * exitSpan * 0.72];

    const entryPts = [];
    const ENTRY_STEPS = 12;
    for (let k = 0; k <= ENTRY_STEPS; k++) {
      const u = k / ENTRY_STEPS;
      const pt = hermitePt(entryStart, entryT0, mouthIn, entryT1, u);
      if (k === 0) pt[1] = entryStart[1];
      entryPts.push(pt);
    }

    const straightPts = [];
    const STRAIGHT_STEPS = 12;
    for (let k = 1; k < STRAIGHT_STEPS; k++) {
      const u = k / STRAIGHT_STEPS;
      straightPts.push(toWorldPit(mouthInAlong + (mouthOutAlong - mouthInAlong) * u, laneZ));
    }

    const exitPts = [];
    const EXIT_STEPS = 12;
    for (let k = 0; k <= EXIT_STEPS; k++) {
      const u = k / EXIT_STEPS;
      const pt = hermitePt(mouthOut, exitT0, exitEnd, exitT1, u);
      if (k === EXIT_STEPS) pt[1] = exitEnd[1];
      exitPts.push(pt);
    }

    // Reserve pit entry & exit throat clearance circles so masts/trees/signs never obstruct pit access
    for (const pt of [entryPts[3], entryPts[6], entryPts[9], entryPts[11], exitPts[1], exitPts[3], exitPts[6], exitPts[9]]) {
      buildingFootprints.push({ x: pt[0], z: pt[2], r: 5.6 });
    }

    // Team pit boxes spaced cleanly along garages (center box is Player Box #27 APEX)
    const boxCount = Math.max(4, Math.min(8, Math.floor((pitL - 6.0) / 7.2)));
    const playerBoxIdx = Math.floor(boxCount * 0.5);
    const pitBoxes = [];
    const boxSpan = Math.max(8, pitL - 10.0);
    for (let b = 0; b < boxCount; b++) {
      const frac = boxCount > 1 ? b / (boxCount - 1) - 0.5 : 0;
      const along = frac * boxSpan;
      const isPlayer = b === playerBoxIdx;
      pitBoxes.push({
        index: b,
        number: isPlayer ? 27 : [4, 7, 11, 14, 22, 33, 44, 55][b % 8],
        isPlayer,
        along,
        zOff: boxZ,
        pos: toWorldPit(along, boxZ),
      });
    }
    const playerBox = pitBoxes[playerBoxIdx];

    pitLane = {
      base: [base[0], base[1], base[2]],
      th0: [th0[0], 0, th0[2]],
      fwdOut: [fwdOut[0], 0, fwdOut[2]],
      sideOut,
      pitL,
      laneZ,
      boxZ,
      laneHalfWidth: 2.35,
      limitInAlong,
      limitOutAlong,
      mouthInAlong,
      mouthOutAlong,
      entryTrackIdx,
      exitTrackIdx,
      speedLimitKmh: 80,
      speedLimitMps: 80 / 3.6,
      playerBox,
      boxes: pitBoxes,
      entryPts,
      exitPts,
      waypoints: [...entryPts, ...straightPts, ...exitPts],
      yaw: Math.atan2(th0[0], th0[2]),
    };
  }

  // ------------------------------------------- 3. Floodlight masts
  const mastSites = [];
  {
    const mastCount = Math.max(16, Math.round(n / 24));
    for (let k = 0; k < mastCount; k++) {
      const idx = Math.floor((n * (k + 0.25)) / mastCount) % n;
      const f = frame(idx);
      const prefSide = k % 2 === 0 ? -insideSign(idx) : insideSign(idx);
      let placed = null;
      for (const sgn of [prefSide, -prefSide]) {
        for (const extra of [12.5, 16.5]) {
          const dist = track.width[idx] * 0.5 + extra;
          const px = f.c[0] + f.side[0] * sgn * dist;
          let py = groundY;
          const pz = f.c[2] + f.side[2] * sgn * dist;
          if (!clearOfTrack(px, pz, 8.2) || !clearOfBuildings(px, pz, 3.0) || !clearOfProps(px, pz, 2.2)) continue;
          const hit = groundHit(px, pz);
          if (hit) {
            if (Math.abs(hit.face.normal.y) < APRON_COS) continue;
            py = hit.point.y;
          }
          const ttx = f.c[0] - px, ttz = f.c[2] - pz;
          const ttLen = Math.hypot(ttx, ttz) || 1;
          const toTrack = [ttx / ttLen, 0, ttz / ttLen];
          const yaw = Math.atan2(toTrack[0], toTrack[2]);
          placed = { p: [px, py, pz], toTrack, yaw, colliderId: 0 };
          break;
        }
        if (placed) break;
      }
      if (placed) {
        mastSites.push(placed);
        buildingFootprints.push({ x: placed.p[0], z: placed.p[2], r: 2.6 });
      }
    }
    for (let k = 0; k < mastSites.length; k++) {
      const st = mastSites[k];
      st.colliderId = addWorldCollider({
        kind: CK_FLOODLIGHT,
        material: CM_STEEL,
        pos: [st.p[0], st.p[1] + 4.5, st.p[2]],
        yaw: st.yaw,
        half: [0.62, 4.5, 0.62],
        mass: 420.0,
        breakSpeed: 26.0,
      });
    }
  }

  // ------------------------------------------- 4. Marshal posts, ground flagpoles & windsock
  const marshalSites = [];
  {
    const panelIndices = [];
    for (const z of zones) {
      if (panelIndices.length >= 6) break;
      const idx = (z.start - 5 + n) % n;
      const far = panelIndices.every((pi) => {
        const d = Math.abs(idx - pi);
        return Math.min(d, n - d) > 36;
      });
      if (far) panelIndices.push(idx);
    }
    for (const fallback of [Math.floor(n * 0.12), Math.floor(n * 0.52), Math.floor(n * 0.78)]) {
      if (panelIndices.length >= 8) break;
      if (panelIndices.every((pi) => Math.min(Math.abs(fallback - pi), n - Math.abs(fallback - pi)) > 36)) {
        panelIndices.push(fallback);
      }
    }

    let count = 0;
    for (let pi = 0; pi < panelIndices.length; pi++) {
      const idx = panelIndices[pi];
      const f = frame(idx);
      const out = -insideSign(idx);
      const dist = track.width[idx] * 0.5 + 3.2;
      const px = f.c[0] + f.side[0] * out * dist;
      let py = f.c[1] + f.side[1] * out * dist;
      const pz = f.c[2] + f.side[2] * out * dist;
      if (!clearOfProps(px, pz, 1.2)) continue;
      const hit = groundHit(px, pz);
      if (props && (!hit || Math.abs(hit.face.normal.y) < APRON_COS)) continue;
      if (hit) py = hit.point.y;

      const tLenH = Math.hypot(f.t[0], f.t[2]) || 1;
      const tx0 = f.t[0] / tLenH, tz0 = f.t[2] / tLenH;
      const ang = out * 0.18;
      const cosA = Math.cos(ang), sinA = Math.sin(ang);
      // applyAxisAngle(upY, ang): x' = x*cos + z*sin, z' = -x*sin + z*cos
      const ax = tx0 * cosA + tz0 * sinA;
      const az = -tx0 * sinA + tz0 * cosA;
      const ahead = [ax, 0, az];
      const across = [az, 0, -ax];
      const mYaw = Math.atan2(ax, az);
      const mCid = addWorldCollider({
        kind: CK_BREAKABLE_POST,
        material: CM_STEEL,
        pos: [px, py + 1.45, pz],
        yaw: mYaw,
        half: [0.52, 1.45, 0.22],
        mass: 65.0,
        breakSpeed: 9.0,
      });
      marshalSites.push({
        index: count,
        p: [px, py, pz],
        ahead,
        across,
        yaw: mYaw,
        colliderId: mCid,
      });
      count++;

      const fpDist = track.width[idx] * 0.5 + 4.8;
      const fpx = f.c[0] + f.side[0] * out * fpDist;
      const fpz = f.c[2] + f.side[2] * out * fpDist;
      const fHit = groundHit(fpx, fpz);
      if (clearOfTrack(fpx, fpz, 2.5) && clearOfProps(fpx, fpz, 0.9) && (!props || (fHit && Math.abs(fHit.face.normal.y) >= APRON_COS))) {
        const fpy = fHit ? fHit.point.y : py;
        flagSites.push({
          p: [fpx, fpy, fpz],
          poleH: 4.35,
          scale: 0.95,
          colorHex: FLAG_PALETTE[(count + 3) % FLAG_PALETTE.length],
          isGround: true,
          colliderId: 0,
        });
      }
    }
  }

  // Ground flagpole colliders (matching ambience.js order right after marshal posts)
  const windYaw = 0.62;
  for (let i = 0; i < flagSites.length; i++) {
    const site = flagSites[i];
    if (site.isGround) {
      site.colliderId = addWorldCollider({
        kind: CK_BREAKABLE_POST,
        material: CM_STEEL,
        pos: [site.p[0], site.p[1] + site.poleH * 0.45, site.p[2]],
        yaw: windYaw,
        half: [0.16, site.poleH * 0.45, 0.16],
        mass: 45.0,
        breakSpeed: 7.0,
      });
    }
  }

  if (pitWindsockSite) {
    pitWindsockSite.colliderId = addWorldCollider({
      kind: CK_BREAKABLE_POST,
      material: CM_STEEL,
      pos: [pitWindsockSite.p[0], pitWindsockSite.p[1] + 2.8, pitWindsockSite.p[2]],
      yaw: 0.62,
      half: [0.18, 2.8, 0.18],
      mass: 45.0,
      breakSpeed: 7.0,
    });
  }

  // ------------------------------------------- 4b. Race-day trackside venues (Fan Zone Plaza, RV Campgrounds, Jumbotrons, Medical Bay)
  // Placed before forest placement using its own deterministic PRNG so trees/boulders never change seed or clip into venues.
  const raceDaySites = {
    fanZones: [],
    rvCamps: [],
    jumbotrons: [],
    medicalBay: null,
  };
  {
    const rdRand = groveRandom((baseSeed ^ 0x51a7c0de) >>> 0);
    const tryFlatSite = (px, pz, trackClr, bldgClr, propClr, slopeMin = APRON_COS) => {
      if (!clearOfTrack(px, pz, trackClr)) return null;
      if (!clearOfBuildings(px, pz, bldgClr)) return null;
      if (!clearOfProps(px, pz, propClr)) return null;
      const hit = groundHit(px, pz);
      if (props && (!hit || Math.abs(hit.face.normal.y) < slopeMin)) return null;
      const py = hit ? hit.point.y : sampleGroundHeight(px, pz);
      if (!Number.isFinite(py)) return null;
      return [px, py, pz];
    };

    // (a) Fan Zone Concession & Merch Plazas (flanking & behind Main Grandstand + corner stand support)
    const mainStand = standDefs.find((sd) => sd.isMain) || standDefs[0] || null;
    if (mainStand) {
      const { base, th, sh, out, L, tiers } = mainStand;
      const { rightAlong: stRight, fwdOut: stOut } = buildingBasis(th, sh, out);
      const depth = tiers * 1.06;
      const plazaCandidates = [
        { dl: L * 0.5 + 15.5, dd: 4.5, kind: "primary", faceTrack: true },
        { dl: -(L * 0.5 + 15.5), dd: 4.5, kind: "primary", faceTrack: true },
        { dl: 0, dd: depth + 12.0, kind: "paddock", faceTrack: false },
      ];
      for (const cand of plazaCandidates) {
        if (raceDaySites.fanZones.length >= 2) break;
        const px = base[0] + stRight[0] * cand.dl + stOut[0] * cand.dd;
        const pz = base[2] + stRight[2] * cand.dl + stOut[2] * cand.dd;
        const p = tryFlatSite(px, pz, 11.2, 2.0, 2.5);
        if (!p) continue;
        // Verify 4 plaza corners stay off track & on walkable slope
        let ok = true;
        for (const [cxOff, czOff] of [[-8.5, -4.0], [8.5, -4.0], [-8.5, 5.5], [8.5, 5.5]]) {
          const qx = px + stRight[0] * cxOff + stOut[0] * czOff;
          const qz = pz + stRight[2] * cxOff + stOut[2] * czOff;
          if (!clearOfTrack(qx, qz, 9.8) || !clearOfBuildings(qx, qz, 1.0)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const yaw = Math.atan2(stOut[0], stOut[2]);
        raceDaySites.fanZones.push({
          pos: p,
          right: [stRight[0], 0, stRight[2]],
          fwdOut: [stOut[0], 0, stOut[2]],
          yaw,
          kind: raceDaySites.fanZones.length === 0 ? "primary" : "secondary",
          hasBroadcastTruck: raceDaySites.fanZones.length === 0,
          seed: Math.floor(rdRand() * 1e9),
        });
        buildingFootprints.push({ x: px, z: pz, r: 13.0 });
        // Compact static colliders for main concession pavilion & food truck / broadcast van
        addWorldCollider({
          kind: CK_CONCRETE,
          material: CM_STEEL,
          pos: localToWorldBasis(stRight, stOut, p, -5.2, 1.65, 2.6),
          yaw,
          half: [3.2, 1.65, 1.5],
        });
        addWorldCollider({
          kind: CK_CONCRETE,
          material: CM_STEEL,
          pos: localToWorldBasis(stRight, stOut, p, 5.2, 1.65, 2.6),
          yaw,
          half: [3.2, 1.65, 1.5],
        });
      }
    }
    // Fallback Fan Zone scanner for any circuit whose main grandstand sits near tight curves
    if (raceDaySites.fanZones.length === 0) {
      for (let k = 0; k < 12; k++) {
        const idx = Math.floor((n * (0.04 + k * 0.08)) % n);
        const f = frame(idx);
        const out = -insideSign(idx);
        const dist = track.width[idx] * 0.5 + 19.5;
        const px = f.c[0] + f.side[0] * out * dist;
        const pz = f.c[2] + f.side[2] * out * dist;
        const p = tryFlatSite(px, pz, 12.5, 4.0, 3.0);
        if (!p) continue;
        const { rightAlong: stRight, fwdOut: stOut } = buildingBasis(f.t, f.side, out);
        const yaw = Math.atan2(stOut[0], stOut[2]);
        raceDaySites.fanZones.push({
          pos: p,
          right: [stRight[0], 0, stRight[2]],
          fwdOut: [stOut[0], 0, stOut[2]],
          yaw,
          kind: "primary",
          hasBroadcastTruck: true,
          seed: Math.floor(rdRand() * 1e9),
        });
        buildingFootprints.push({ x: px, z: pz, r: 13.0 });
        addWorldCollider({
          kind: CK_CONCRETE,
          material: CM_STEEL,
          pos: localToWorldBasis(stRight, stOut, p, 0, 1.65, 2.4),
          yaw,
          half: [4.2, 1.65, 1.6],
        });
        break;
      }
    }

    // (b) RV & Hillside Camping Areas (3-4 spectator campgrounds with motorhomes, trailers, awnings, decks, flags & BBQ)
    const campFracs = [0.16, 0.34, 0.54, 0.72, 0.86, 0.24, 0.64];
    for (const frac of campFracs) {
      if (raceDaySites.rvCamps.length >= 4) break;
      const baseIdx = Math.floor(frac * n) % n;
      let camp = null;
      for (const sgn of [-insideSign(baseIdx), insideSign(baseIdx)]) {
        for (const extra of [20.0, 26.0, 32.0]) {
          const f = frame(baseIdx);
          const dist = track.width[baseIdx] * 0.5 + extra;
          const ox = f.c[0] + f.side[0] * sgn * dist;
          const oz = f.c[2] + f.side[2] * sgn * dist;
          const origin = tryFlatSite(ox, oz, 14.5, 6.0, 3.5);
          if (!origin) continue;
          const toTrackX = f.c[0] - ox, toTrackZ = f.c[2] - oz;
          const ttLen = Math.hypot(toTrackX, toTrackZ) || 1;
          const toTrack = [toTrackX / ttLen, 0, toTrackZ / ttLen];
          const campRight = [-toTrack[2], 0, toTrack[0]];
          const campYaw = Math.atan2(toTrack[0], toTrack[2]);

          const coaches = [];
          const slots = [
            { dx: -10.5, dz: -1.4, yawOff: 0.14, style: 0 },
            { dx: -2.2, dz: -3.2, yawOff: -0.05, style: 1 },
            { dx: 6.4, dz: -2.6, yawOff: 0.08, style: 2 },
            { dx: 13.8, dz: 0.6, yawOff: -0.18, style: 3 },
          ];
          for (const sl of slots) {
            const cxp = ox + campRight[0] * sl.dx - toTrack[0] * sl.dz;
            const czp = oz + campRight[2] * sl.dx - toTrack[2] * sl.dz;
            const cp = tryFlatSite(cxp, czp, 13.2, 2.2, 2.8);
            if (!cp) continue;
            const cyaw = campYaw + sl.yawOff + (rdRand() - 0.5) * 0.12;
            const isClassA = (sl.style % 2 === 0);
            coaches.push({
              pos: cp,
              yaw: cyaw,
              isClassA,
              hasRoofDeck: isClassA && coaches.length < 2,
              hasTruck: !isClassA || rdRand() < 0.45,
              paletteIdx: Math.floor(rdRand() * 6),
              seed: Math.floor(rdRand() * 1e9),
            });
          }
          if (coaches.length >= 2) {
            camp = {
              pos: origin,
              yaw: campYaw,
              toTrack,
              right: campRight,
              coaches,
              seed: Math.floor(rdRand() * 1e9),
            };
            break;
          }
        }
        if (camp) break;
      }
      if (camp) {
        raceDaySites.rvCamps.push(camp);
        buildingFootprints.push({ x: camp.pos[0], z: camp.pos[2], r: 16.5 });
        for (const c of camp.coaches) {
          buildingFootprints.push({ x: c.pos[0], z: c.pos[2], r: 5.5 });
          addWorldCollider({
            kind: CK_CONCRETE,
            material: CM_STEEL,
            pos: [c.pos[0], c.pos[1] + 1.65, c.pos[2]],
            yaw: c.yaw,
            half: [c.isClassA ? 4.35 : 3.45, 1.65, 1.32],
          });
        }
      }
    }

    // (c) Giant Trackside LED Jumbotrons (1 near Main Straight/Pit Wall viewing corridor + 1 at top spectator corner)
    const jumboCandidates = [];
    if (pitPlacement) {
      const { base, th0, fwdOut, pitL } = pitPlacement;
      jumboCandidates.push({
        px: base[0] + th0[0] * (pitL * 0.5 + 24.5) + fwdOut[0] * 5.8,
        pz: base[2] + th0[2] * (pitL * 0.5 + 24.5) + fwdOut[2] * 5.8,
        faceX: -fwdOut[0] - th0[0] * 0.45,
        faceZ: -fwdOut[2] - th0[2] * 0.45,
      });
    }
    for (const z of zones.slice(0, 4)) {
      const f = frame(z.peakIdx);
      const sgn = insideSign(z.peakIdx);
      const dist = track.width[z.peakIdx] * 0.5 + 14.5;
      jumboCandidates.push({
        px: f.c[0] + f.side[0] * sgn * dist,
        pz: f.c[2] + f.side[2] * sgn * dist,
        faceX: -f.side[0] * sgn,
        faceZ: -f.side[2] * sgn,
      });
    }
    const outGantryX = pitLane
      ? (pitLane.base[0] + pitLane.th0[0] * (pitLane.limitOutAlong + 2.2) + pitLane.fwdOut[0] * -2.9)
      : null;
    const outGantryZ = pitLane
      ? (pitLane.base[2] + pitLane.th0[2] * (pitLane.limitOutAlong + 2.2) + pitLane.fwdOut[2] * -2.9)
      : null;
    for (const jc of jumboCandidates) {
      if (raceDaySites.jumbotrons.length >= 2) break;
      const p = tryFlatSite(jc.px, jc.pz, 10.5, 2.2, 2.2);
      if (!p) continue;
      // Keep pit-exit Jumbotron cleanly clear of the "PIT EXIT · END 80" gantry in cockpit view
      let jx = p[0], jz = p[2];
      if (pitLane && outGantryX !== null && Math.hypot(jx - outGantryX, jz - outGantryZ) < 38.0) {
        jx += pitLane.fwdOut[0] * 3.8 + pitLane.th0[0] * 8.5;
        jz += pitLane.fwdOut[2] * 3.8 + pitLane.th0[2] * 8.5;
      }
      const jy = sampleGroundHeight(jx, jz);
      const jp = [jx, jy, jz];
      const fLen = Math.hypot(jc.faceX, jc.faceZ) || 1;
      const fx = jc.faceX / fLen, fz = jc.faceZ / fLen;
      const rx = fz, rz = -fx;
      const yaw = Math.atan2(fx, fz);
      raceDaySites.jumbotrons.push({ pos: jp, yaw, seed: Math.floor(rdRand() * 1e9) });
      // Reserve clear structural footprint + tree-free spectator viewing corridor in front of screen!
      buildingFootprints.push({ x: jx, z: jz, r: 9.2 });
      buildingFootprints.push({ x: jx + fx * 9.0, z: jz + fz * 9.0, r: 9.5 });
      buildingFootprints.push({ x: jx + fx * 17.0, z: jz + fz * 17.0, r: 9.0 });
      buildingFootprints.push({ x: jx + fx * 8.0 - rx * 5.0, z: jz + fz * 8.0 - rz * 5.0, r: 6.5 });
      buildingFootprints.push({ x: jx + fx * 8.0 + rx * 5.0, z: jz + fz * 8.0 + rz * 5.0, r: 6.5 });
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_STEEL,
        pos: [jx, jy + 2.4, jz],
        yaw,
        half: [4.6, 2.4, 1.3],
      });
    }

    // (d) FIA Safety / Medical Car & Ambulance Bay (safely parked beside Pit Exit, clear of blend lane)
    if (pitPlacement) {
      const { base, th0, fwdOut, pitL } = pitPlacement;
      for (const alongOff of [pitL * 0.5 + 12.5, -(pitL * 0.5 + 14.5)]) {
        for (const zOff of [4.8, 7.2]) {
          const mx = base[0] + th0[0] * alongOff + fwdOut[0] * zOff;
          const mz = base[2] + th0[2] * alongOff + fwdOut[2] * zOff;
          const p = tryFlatSite(mx, mz, 10.5, 1.8, 2.0);
          if (!p) continue;
          const yaw = Math.atan2(th0[0], th0[2]);
          raceDaySites.medicalBay = {
            pos: p,
            th0: [th0[0], 0, th0[2]],
            fwdOut: [fwdOut[0], 0, fwdOut[2]],
            yaw,
          };
          buildingFootprints.push({ x: p[0], z: p[2], r: 6.5 });
          break;
        }
        if (raceDaySites.medicalBay) break;
      }
    }
  }

  // ------------------------------------------- 5. Trees & Moab boulders/mesas placement
  const conifers = [], broads = [], woodland = [], woodlandBroad = [];
  const moabValleySage = [];
  const tryTree = (px, pz, scaleMin, scaleSpan, distant = false) => {
    let py = groundY;
    if (!clearOfTrack(px, pz, distant ? 20 : 11.8)) return;
    if (!clearOfBuildings(px, pz, 1.5)) return;
    if (!clearOfProps(px, pz, 2.2)) return;
    const hit = groundHit(px, pz);
    if (hit) {
      if (Math.abs(hit.face.normal.y) < APRON_COS) return;
      py = hit.point.y;
    }
    const baseScale = scaleMin + rand() * scaleSpan;
    const isDesert = biome === "moab" || ridge;
    const entry = isDesert
      ? {
          p: [px, py, pz],
          slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
          scale: baseScale * (0.46 + rand() * 0.32),
          stretchY: 0.52 + rand() * 0.20,
          rot: rand() * Math.PI * 2,
          leanX: (rand() - 0.5) * 0.18,
          leanZ: (rand() - 0.5) * 0.18,
        }
      : {
          p: [px, py, pz],
          slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
          scale: baseScale,
          stretchY: 0.92 + rand() * 0.28,
          rot: rand() * Math.PI * 2,
          leanX: (rand() - 0.5) * 0.08,
          leanZ: (rand() - 0.5) * 0.08,
        };
    if (isDesert) {
      const isJuniper = rand() < 0.85;
      if (distant) (isJuniper ? woodlandBroad : woodland).push(entry);
      else (isJuniper ? broads : conifers).push(entry);
    } else if (distant) {
      woodland.push(entry);
    } else {
      (rand() < (club ? 0.46 : 0.74) ? conifers : broads).push(entry);
    }
  };

  const nearStepMax = club ? 2 : 3;
  const nearStepBase = club ? 1 : 2;
  for (let i = 0; i < n; i += nearStepBase + ((rand() * nearStepMax) | 0)) {
    for (const s of [-1, 1]) {
      if (rand() < (club ? 0.06 : 0.12)) continue;
      if ((biome === "moab" || ridge) && rand() < 0.50) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + 11.5 + rand() * 19;
      const along = (rand() - 0.5) * 5.0;
      tryTree(
        f.c[0] + f.side[0] * s * lat + f.t[0] * along,
        f.c[2] + f.side[2] * s * lat + f.t[2] * along,
        0.84,
        0.97,
      );
    }
  }
  const deepStep = club ? 2 : 3;
  const deepClump = club ? 8 : 4;
  for (let i = 0; i < n; i += deepStep) {
    for (const s of [-1, 1]) {
      if (rand() < (club ? 0.05 : 0.14)) continue;
      if ((biome === "moab" || ridge) && rand() < 0.50) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + (club ? 22 + rand() * 68 : 32 + rand() * 32);
      for (let k = 0; k < deepClump; k++) {
        if ((biome === "moab" || ridge) && rand() < 0.50) continue;
        const along = (rand() - 0.5) * 24;
        tryTree(
          f.c[0] + f.side[0] * s * (lat + k * 4.8) + f.t[0] * along,
          f.c[2] + f.side[2] * s * (lat + k * 4.8) + f.t[2] * along,
          1.08,
          1.65,
          true,
        );
      }
    }
  }
  const forestSeed = seed;

  let desertBouldersAll = [];
  let desertMesasAll = [];
  const boulders = [];
  const outerCorridorRocks = [];
  let mesas = [];
  let talusBoulders = [];
  if (biome === "moab" || ridge) {
    const rockRand = groveRandom((seed ^ 0x9e3779b9) >>> 0);
    const tryBoulder = (px, pz, minClear, scaleMin, scaleSpan, yAspect) => {
      const scXZ = scaleMin + rockRand() * scaleSpan;
      const scY = scXZ * (yAspect + rockRand() * 0.26);
      const sx = scXZ * (0.85 + rockRand() * 0.35);
      const sz = scXZ * (0.85 + rockRand() * 0.35);
      const rMax = Math.max(sx, sz);
      if (!clearOfTrack(px, pz, minClear + rMax)) return;
      if (!clearOfBuildings(px, pz, 3.0 + rMax)) return;
      if (!clearOfProps(px, pz, 2.2 + rMax)) return;
      const hit = groundHit(px, pz);
      if (!hit) {
        if (outerCorridorRocks.length < 120) {
          const cY = moabValleySurfaceY(px, pz);
          const minPerimY = Math.min(
            cY,
            moabValleySurfaceY(px + sx * 0.85, pz),
            moabValleySurfaceY(px - sx * 0.85, pz),
            moabValleySurfaceY(px, pz + sz * 0.85),
            moabValleySurfaceY(px, pz - sz * 0.85),
          );
          const py = Math.min(cY - scY * 0.26, minPerimY - scY * 0.12);
          outerCorridorRocks.push({
            p: [px, py, pz],
            rot: rockRand() * Math.PI * 2,
            tiltX: (rockRand() - 0.5) * 0.10,
            tiltZ: (rockRand() - 0.5) * 0.10,
            sx,
            sy: scY,
            sz,
            hue: rockRand(),
          });
        }
        return;
      }
      if (Math.abs(hit.face.normal.y) < BOULDER_COS) return;
      const centerY = hit.point.y;
      let minTerrY = centerY;
      const probes = [
        [px + sx * 0.85, pz],
        [px - sx * 0.85, pz],
        [px, pz + sz * 0.85],
        [px, pz - sz * 0.85],
        [px + rMax * 0.65, pz + rMax * 0.65],
        [px - rMax * 0.65, pz + rMax * 0.65],
        [px + rMax * 0.65, pz - rMax * 0.65],
        [px - rMax * 0.65, pz - rMax * 0.65],
      ];
      for (let pi = 0; pi < probes.length; pi++) {
        const ph = groundHit(probes[pi][0], probes[pi][1]);
        if (!ph) return;
        if (ph.point.y < minTerrY) minTerrY = ph.point.y;
      }
      if (centerY - minTerrY > scY * 0.62) return;
      const py = Math.min(centerY - scY * 0.28, minTerrY - scY * 0.14);
      boulders.push({
        p: [px, py, pz],
        rot: rockRand() * Math.PI * 2,
        tiltX: clamp(-hit.slopeZ * 0.38, -0.16, 0.16) + (rockRand() - 0.5) * 0.05,
        tiltZ: clamp(hit.slopeX * 0.38, -0.16, 0.16) + (rockRand() - 0.5) * 0.05,
        sx,
        sy: scY,
        sz,
        hue: rockRand(),
      });
    };
    for (let i = 0; i < n; i += 2) {
      for (const s of [-1, 1]) {
        if (rockRand() < 0.38) continue;
        const f = frame(i);
        const lat = track.width[i] * 0.5 + 10.2 + rockRand() * 44;
        const along = (rockRand() - 0.5) * 9.0;
        const bx = f.c[0] + f.side[0] * s * lat + f.t[0] * along;
        const bz = f.c[2] + f.side[2] * s * lat + f.t[2] * along;
        tryBoulder(bx, bz, 9.6, 0.95, 2.05, 0.56);
        const companions = 1 + ((rockRand() * 2) | 0);
        for (let c = 0; c < companions; c++) {
          const ang = rockRand() * Math.PI * 2;
          const dist = 1.4 + rockRand() * 3.8;
          tryBoulder(bx + Math.cos(ang) * dist, bz + Math.sin(ang) * dist, 9.4, 0.55, 1.15, 0.52);
        }
        if (rockRand() < 0.28) {
          const hLat = track.width[i] * 0.5 + 24 + rockRand() * 54;
          const hAlong = (rockRand() - 0.5) * 16.0;
          tryBoulder(
            f.c[0] + f.side[0] * s * hLat + f.t[0] * hAlong,
            f.c[2] + f.side[2] * s * hLat + f.t[2] * hAlong,
            14.5, 2.4, 3.0, 0.58,
          );
        }
      }
    }

    {
      const vergeStations = [
        22, 42, 64, 88, 114, 138, 162, 184, 206, 232, 258,
        340, 460, 580, 700, 820, 940, 1060, 1180, 1300, 1420, 1520, 1590, 1635,
      ];
      let placedClusters = 0;
      for (let vi = 0; vi < vergeStations.length && placedClusters < 25; vi++) {
        const stIdx = vergeStations[vi] % n;
        const f = frame(stIdx);
        const prefSide = vi % 2 === 0 ? -1 : 1;
        let clusterPlaced = false;
        for (const sgn of [prefSide, -prefSide]) {
          for (const extraLat of [5.4, 7.2, 10.6]) {
            const beforeCount = boulders.length;
            const lat = track.width[stIdx] * 0.5 + extraLat + rockRand() * 1.4;
            const along = (rockRand() - 0.5) * 4.5;
            const bpx = f.c[0] + f.side[0] * sgn * lat + f.t[0] * along;
            const bpz = f.c[2] + f.side[2] * sgn * lat + f.t[2] * along;
            tryBoulder(bpx, bpz, 3.8, 0.78, 0.72, 0.54);
            if (boulders.length > beforeCount) {
              const compCount = 2 + (vi % 2);
              for (let c = 0; c < compCount; c++) {
                const ang = (c / compCount) * Math.PI * 2 + rockRand() * 1.1;
                const dist = 0.85 + rockRand() * 1.35;
                tryBoulder(
                  bpx + Math.cos(ang) * dist,
                  bpz + Math.sin(ang) * dist,
                  3.5, 0.38, 0.46, 0.50,
                );
              }
              placedClusters++;
              clusterPlaced = true;
              break;
            }
          }
          if (clusterPlaced) break;
        }
      }
    }

    const valleyRand = groveRandom((seed ^ 0x7f4a7c15) >>> 0);
    const sampleMoabGround = (px, pz) => {
      const vY = moabValleySurfaceY(px, pz);
      const h = groundHit(px, pz);
      return h ? Math.min(h.point.y, vY) : vY;
    };
    const mesaMinR = 44, mesaMaxR = Math.max(380, maxR + gisRInOffset + 25);
    mesas = [];
    for (let attempt = 0; attempt < 1350 && mesas.length < 78; attempt++) {
      const ang = valleyRand() * Math.PI * 2;
      const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
      const px = cx + Math.cos(ang) * rad;
      const pz = cz + Math.sin(ang) * rad;
      const scXZ = 6.0 + valleyRand() * 11.5;
      const scY = 3.5 + valleyRand() * 8.2;
      const sx = scXZ * (0.82 + valleyRand() * 0.36);
      const sz = scXZ * (0.82 + valleyRand() * 0.36);
      const rMax = Math.max(sx, sz);
      if (!clearOfTrack(px, pz, 20 + rMax)) continue;
      if (!clearOfBuildings(px, pz, 6 + rMax)) continue;
      if (!clearOfProps(px, pz, 4 + rMax)) continue;
      let overlap = false;
      for (let mi = 0; mi < mesas.length; mi++) {
        const om = mesas[mi];
        const minSep = (rMax + om.rMax) * 0.85;
        const dx = px - om.p[0], dz = pz - om.p[2];
        if (dx * dx + dz * dz < minSep * minSep) { overlap = true; break; }
      }
      if (overlap) continue;
      const cY = sampleMoabGround(px, pz);
      const minPerimY = Math.min(
        cY,
        sampleMoabGround(px + sx * 0.85, pz),
        sampleMoabGround(px - sx * 0.85, pz),
        sampleMoabGround(px, pz + sz * 0.85),
        sampleMoabGround(px, pz - sz * 0.85),
      );
      const py = Math.min(cY - scY * 0.20, minPerimY - scY * 0.10);
      mesas.push({
        p: [px, py, pz],
        rMax,
        rot: valleyRand() * Math.PI * 2,
        tiltX: (valleyRand() - 0.5) * 0.05,
        tiltZ: (valleyRand() - 0.5) * 0.05,
        sx,
        sy: scY,
        sz,
        hue: valleyRand(),
      });
    }

    talusBoulders = outerCorridorRocks;
    for (let attempt = 0; attempt < 1100 && talusBoulders.length < 280; attempt++) {
      let px, pz;
      if (mesas.length && valleyRand() < 0.66) {
        const host = mesas[Math.floor(valleyRand() * mesas.length)];
        const ang = valleyRand() * Math.PI * 2;
        const dist = host.rMax * (0.95 + valleyRand() * 1.35) + 1.5;
        px = host.p[0] + Math.cos(ang) * dist;
        pz = host.p[2] + Math.sin(ang) * dist;
      } else {
        const ang = valleyRand() * Math.PI * 2;
        const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
        px = cx + Math.cos(ang) * rad;
        pz = cz + Math.sin(ang) * rad;
      }
      const scXZ = 1.4 + valleyRand() * 3.4;
      const scY = 0.85 + valleyRand() * 1.95;
      const sx = scXZ * (0.82 + valleyRand() * 0.36);
      const sz = scXZ * (0.82 + valleyRand() * 0.36);
      const rMax = Math.max(sx, sz);
      if (!clearOfTrack(px, pz, 16 + rMax)) continue;
      if (!clearOfBuildings(px, pz, 4 + rMax)) continue;
      if (!clearOfProps(px, pz, 3 + rMax)) continue;
      const cY = sampleMoabGround(px, pz);
      const minPerimY = Math.min(
        cY,
        sampleMoabGround(px + sx * 0.85, pz),
        sampleMoabGround(px - sx * 0.85, pz),
        sampleMoabGround(px, pz + sz * 0.85),
        sampleMoabGround(px, pz - sz * 0.85),
      );
      const py = Math.min(cY - scY * 0.26, minPerimY - scY * 0.12);
      talusBoulders.push({
        p: [px, py, pz],
        rot: valleyRand() * Math.PI * 2,
        tiltX: (valleyRand() - 0.5) * 0.10,
        tiltZ: (valleyRand() - 0.5) * 0.10,
        sx,
        sy: scY,
        sz,
        hue: valleyRand(),
        isTalus: true,
      });
    }

    desertMesasAll = mesas;
    desertBouldersAll = boulders.concat(talusBoulders);

    for (let attempt = 0; attempt < 720 && moabValleySage.length < 240; attempt++) {
      let px, pz;
      if (mesas.length && valleyRand() < 0.62) {
        const host = mesas[Math.floor(valleyRand() * mesas.length)];
        const ang = valleyRand() * Math.PI * 2;
        const dist = host.rMax * (1.02 + valleyRand() * 1.55) + 1.8;
        px = host.p[0] + Math.cos(ang) * dist;
        pz = host.p[2] + Math.sin(ang) * dist;
      } else {
        const ang = valleyRand() * Math.PI * 2;
        const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
        px = cx + Math.cos(ang) * rad;
        pz = cz + Math.sin(ang) * rad;
      }
      if (!clearOfTrack(px, pz, 18) || !clearOfBuildings(px, pz, 4) || !clearOfProps(px, pz, 3)) continue;
      const hSurf = groundHit(px, pz);
      const surfY = hSurf ? Math.max(hSurf.point.y, moabValleySurfaceY(px, pz)) : moabValleySurfaceY(px, pz);
      if (valleyRand() < 0.44) {
        woodlandBroad.push({
          p: [px, surfY - 0.18, pz],
          slopeX: 0,
          slopeZ: 0,
          scale: 0.58 + valleyRand() * 0.52,
          stretchY: 0.52 + valleyRand() * 0.24,
          rot: valleyRand() * Math.PI * 2,
          leanX: (valleyRand() - 0.5) * 0.16,
          leanZ: (valleyRand() - 0.5) * 0.16,
        });
      } else {
        moabValleySage.push({
          p: [px, surfY - 0.12, pz],
          rot: valleyRand() * Math.PI * 2,
          scaleXZ: 1.05 + valleyRand() * 1.35,
          scaleY: 0.72 + valleyRand() * 0.95,
          tiltX: (valleyRand() - 0.5) * 0.10,
          tiltZ: (valleyRand() - 0.5) * 0.10,
          tintSeed: valleyRand(),
        });
      }
    }
  }

  // ------------------------------------------- 6. v1 Tire wall fallback (!props)
  const v1TireStacks = [];
  if (!props) {
    for (let i = 0; i < n; i += 2) {
      if (Math.abs(kappa[i]) <= KERB_KAPPA) continue;
      const f = frame(i);
      const extra = 2.4 + rand() * 0.8;
      const lat = track.width[i] * 0.5 + extra;
      const sgn = -insideSign(i);
      const along = (rand() - 0.5) * 1.2;
      const px = f.c[0] + f.side[0] * sgn * lat + f.t[0] * along;
      let py = f.c[1] + f.side[1] * sgn * lat + f.t[1] * along;
      const pz = f.c[2] + f.side[2] * sgn * lat + f.t[2] * along;
      py -= (1.2 * extra) / 8;
      v1TireStacks.push({ p: [px, py, pz], u: f.u });
    }
    for (let k = 0; k < v1TireStacks.length; k++) {
      const st = v1TireStacks[k];
      addWorldCollider({
        kind: CK_TIRE,
        material: CM_RUBBER,
        pos: [
          st.p[0] + st.u[0] * 0.56,
          st.p[1] + st.u[1] * 0.56,
          st.p[2] + st.u[2] * 0.56,
        ],
        yaw: 0,
        half: [0.60, 0.56, 0.60],
        deformMax: 0.35,
      });
    }
  }

  // ------------------------------------------- 7. Apex bollards placement (registered at step 11)
  const apexBollardPos = [];
  for (const z of zones) {
    if (z.len < 3) continue;
    const sampleIdxs = z.peak > 0.032 && z.len >= 6
      ? [(z.peakIdx - 2 + n) % n, z.peakIdx, (z.peakIdx + 2) % n]
      : [z.peakIdx];
    for (const idx of sampleIdxs) {
      const f = frame(idx);
      const inSgn = insideSign(idx);
      const lat = inSgn * (track.width[idx] * 0.5 + 1.24);
      const bx = f.c[0] + f.side[0] * lat;
      let by = f.c[1] + f.side[1] * lat;
      const bz = f.c[2] + f.side[2] * lat;
      if (!clearOfTrack(bx, bz, 0.85) || !clearOfProps(bx, bz, 0.55)) continue;
      const hit = groundHit(bx, bz);
      if (props && (!hit || Math.abs(hit.face.normal.y) < APRON_COS)) continue;
      const surfaceY = hit ? hit.point.y : by;
      by = surfaceY - 0.04;
      apexBollardPos.push([bx, by, bz]);
    }
  }

  // ------------------------------------------- 8. Barriers, Perimeter Armco & Catch-Fences
  let perimeterLayout = null;
  let guardrailLayout = null;
  const v1ArmcoUse = [];
  if (props) {
    const spans = [];
    for (const sign of [-1, 1]) {
      let run = [];
      const flush = () => {
        if (run.length) {
          const firstPt = run[0], lastPt = run[run.length - 1];
          const d = Math.hypot(firstPt[0] - lastPt[0], firstPt[1] - lastPt[1], firstPt[2] - lastPt[2]);
          if (d >= 44) {
            for (let pass = 0; pass < 2; pass++) {
              const nextPts = run.map((pt) => [pt[0], pt[1], pt[2]]);
              for (let j = 1; j < run.length - 1; j++) {
                const sx = 0.25 * run[j - 1][0] + 0.50 * run[j][0] + 0.25 * run[j + 1][0];
                const sz = 0.25 * run[j - 1][2] + 0.50 * run[j][2] + 0.25 * run[j + 1][2];
                const hit = groundHit(sx, sz);
                if (
                  hit && hit.face.normal.y >= APRON_COS &&
                  clearOfTrack(sx, sz, 7.9) && clearOfProps(sx, sz, 2.0) && clearOfBuildings(sx, sz, 0.5)
                ) {
                  nextPts[j] = [sx, hit.point.y, sz];
                }
              }
              run = nextPts;
            }
            for (let j = 1; j < run.length; j++) spans.push([run[j - 1], run[j]]);
          }
        }
        run = [];
      };
      const pitSkipIdx = pitLane ? Math.max(10, Math.ceil((pitPlacement.pitL * 0.5 + 42.0) / 2.5)) : 10;
      for (let i = 0; i < n; i += (Math.abs(kappa[i]) > 0.002 ? 1 : 2)) {
        const sfIdxDist = Math.min(i, n - i);
        if (
          Math.abs(kappa[i]) > 0.013 ||
          sfIdxDist < 10 ||
          (pitLane && sign === pitPlacement.sideOut && sfIdxDist < pitSkipIdx)
        ) {
          flush();
          continue;
        }
        const f = frame(i);
        const dist = sign * (track.width[i] / 2 + 8.85);
        const px = f.c[0] + f.side[0] * dist;
        const pz = f.c[2] + f.side[2] * dist;
        const hit = groundHit(px, pz);
        if (
          !hit || hit.face.normal.y < APRON_COS ||
          !clearOfTrack(px, pz, 8.1) || !clearOfProps(px, pz, 2.2) || !clearOfBuildings(px, pz, 0.6)
        ) {
          flush();
          continue;
        }
        const p = [px, hit.point.y, pz];
        const prev = run.length ? run[run.length - 1] : null;
        if (prev) {
          const mx = prev[0] + (p[0] - prev[0]) * 0.5;
          const my = prev[1] + (p[1] - prev[1]) * 0.5;
          const mz = prev[2] + (p[2] - prev[2]) * 0.5;
          const ground = groundHit(mx, mz);
          if (
            !ground || Math.abs(ground.point.y - my) > 0.14 ||
            Math.abs(p[1] - prev[1]) > 0.85 || !clearOfTrack(mx, mz, 8.1)
          ) {
            flush();
          }
        }
        run.push(p);
      }
      flush();
    }

    perimeterLayout = computePerimeterFencingLayout(spans, groundHit);
    if (perimeterLayout.railSpans.length) {
      let segStart = null, segEnd = null, segDirX = 0, segDirZ = 0, segLen = 0;
      const flushFenceCollider = () => {
        if (!segStart || !segEnd) return;
        const dx = segEnd[0] - segStart[0], dy = segEnd[1] - segStart[1], dz = segEnd[2] - segStart[2];
        const lenXZ = Math.hypot(dx, dz);
        if (lenXZ >= 0.25) {
          addWorldCollider({
            kind: CK_ARMCO,
            material: CM_STEEL,
            pos: [
              (segStart[0] + segEnd[0]) * 0.5,
              (segStart[1] + segEnd[1]) * 0.5 + 0.62,
              (segStart[2] + segEnd[2]) * 0.5,
            ],
            yaw: Math.atan2(-dz / lenXZ, dx / lenXZ),
            half: [lenXZ * 0.5 + 0.08, 0.62 + Math.abs(dy) * 0.35, 0.20],
            deformMax: 0.42,
          });
        }
        segStart = segEnd = null;
        segLen = 0;
      };
      for (let si = 0; si < perimeterLayout.railSpans.length; si++) {
        const [a, b] = perimeterLayout.railSpans[si];
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const lenXZ = Math.hypot(dx, dz);
        if (lenXZ < 0.15) continue;
        const ux = dx / lenXZ, uz = dz / lenXZ;
        if (segEnd) {
          const gap = Math.hypot(a[0] - segEnd[0], a[2] - segEnd[2]);
          const dot = ux * segDirX + uz * segDirZ;
          const dY = Math.abs(b[1] - segStart[1]);
          if (gap > 0.25 || dot < 0.994 || segLen + lenXZ > 16.0 || dY > 0.65) {
            flushFenceCollider();
          }
        }
        if (!segStart) {
          segStart = a;
          segEnd = b;
          segDirX = ux;
          segDirZ = uz;
          segLen = lenXZ;
        } else {
          segEnd = b;
          segLen += lenXZ;
          const totalDx = segEnd[0] - segStart[0], totalDz = segEnd[2] - segStart[2];
          const tLen = Math.hypot(totalDx, totalDz) || 1;
          segDirX = totalDx / tLen;
          segDirZ = totalDz / tLen;
        }
      }
      flushFenceCollider();
      for (let ti = 0; ti < perimeterLayout.terminals.length; ti++) {
        const tm = perimeterLayout.terminals[ti];
        const topY = tm.mid[1] + tm.h * 0.85;
        const botY = Math.min(tm.tip[1], tm.mid[1] - 0.35);
        addWorldCollider({
          kind: CK_ARMCO,
          material: CM_STEEL,
          pos: [
            (tm.anchor[0] + tm.tip[0]) * 0.5,
            (topY + botY) * 0.5,
            (tm.anchor[2] + tm.tip[2]) * 0.5,
          ],
          yaw: Math.atan2(-tm.dir[2], tm.dir[0]),
          half: [tm.len * 0.5, Math.max(0.24, (topY - botY) * 0.5), 0.18],
          deformMax: 0.30,
        });
      }
    }

    const armco = props.filter((p) => p.type === 1);
    if (armco.length) {
      guardrailLayout = computeGuardrailLayout(armco, groundHit);
      for (let ti = 0; ti < guardrailLayout.terminals.length; ti++) {
        const tm = guardrailLayout.terminals[ti];
        const topY = tm.mid[1] + tm.h * 0.85;
        const botY = Math.min(tm.tip[1], tm.mid[1] - 0.35);
        addWorldCollider({
          kind: CK_ARMCO,
          material: CM_STEEL,
          pos: [
            (tm.anchor[0] + tm.tip[0]) * 0.5,
            (topY + botY) * 0.5,
            (tm.anchor[2] + tm.tip[2]) * 0.5,
          ],
          yaw: Math.atan2(-tm.dir[2], tm.dir[0]),
          half: [tm.len * 0.5, Math.max(0.22, (topY - botY) * 0.5), Math.max(0.16, tm.w)],
          deformMax: 0.30,
        });
      }
    }

    const walls = props.filter((p) => p.type === 2);
    if (walls.length) {
      const CATCH_FENCE_H = 2.55;
      const CATCH_FENCE_HALF_THIN = 0.08;
      let cfStartX = 0, cfStartY = 0, cfStartZ = 0;
      let cfEndX = 0, cfEndY = 0, cfEndZ = 0;
      let cfDirX = 0, cfDirZ = 0, cfLen = 0, cfActive = false;
      const flushCatchFenceCollider = () => {
        if (!cfActive) return;
        const dx = cfEndX - cfStartX, dy = cfEndY - cfStartY, dz = cfEndZ - cfStartZ;
        const lenXZ = Math.hypot(dx, dz);
        if (lenXZ >= 0.25) {
          addWorldCollider({
            kind: CK_ARMCO,
            material: CM_STEEL,
            pos: [
              (cfStartX + cfEndX) * 0.5,
              (cfStartY + cfEndY) * 0.5 + CATCH_FENCE_H * 0.5,
              (cfStartZ + cfEndZ) * 0.5,
            ],
            yaw: Math.atan2(-dz / lenXZ, dx / lenXZ),
            half: [lenXZ * 0.5 + 0.06, CATCH_FENCE_H * 0.5 + Math.abs(dy) * 0.35, CATCH_FENCE_HALF_THIN],
          });
        }
        cfActive = false;
        cfLen = 0;
      };
      for (let k = 0; k < walls.length; k++) {
        const pr = walls[k];
        const alongX = pr.half[0] >= pr.half[2];
        const halfLen = alongX ? pr.half[0] : pr.half[2];
        const topY = pr.pos[1] + pr.half[1];
        const cy = Math.cos(pr.yaw), sy = Math.sin(pr.yaw);
        const bx0 = alongX ? 1 : 0, bz0 = alongX ? 0 : 1;
        const dwx = bx0 * cy + bz0 * sy;
        const dwz = -bx0 * sy + bz0 * cy;
        const segLen = halfLen * 2;
        if (segLen >= 0.25) {
          let ax = pr.pos[0] - dwx * halfLen;
          let az = pr.pos[2] - dwz * halfLen;
          let bx = pr.pos[0] + dwx * halfLen;
          let bz = pr.pos[2] + dwz * halfLen;
          if (cfActive) {
            const dA = Math.hypot(ax - cfEndX, az - cfEndZ);
            const dB = Math.hypot(bx - cfEndX, bz - cfEndZ);
            const gap = Math.min(dA, dB);
            if (gap > 0.35) {
              flushCatchFenceCollider();
            } else {
              if (dB < dA) {
                const tx = ax, tz = az;
                ax = bx; az = bz;
                bx = tx; bz = tz;
              }
              const ux = (bx - ax) / segLen;
              const uz = (bz - az) / segLen;
              const dot = ux * cfDirX + uz * cfDirZ;
              const dY = Math.abs(topY - cfStartY);
              if (dot < 0.994 || cfLen + segLen > 20.0 || dY > 0.45) {
                flushCatchFenceCollider();
              }
            }
          }
          if (!cfActive) {
            cfStartX = ax; cfStartY = topY; cfStartZ = az;
            cfEndX = bx; cfEndY = topY; cfEndZ = bz;
            cfDirX = (bx - ax) / segLen;
            cfDirZ = (bz - az) / segLen;
            cfLen = segLen;
            cfActive = true;
          } else {
            cfEndX = bx; cfEndY = topY; cfEndZ = bz;
            cfLen += segLen;
          }
        }
      }
      flushCatchFenceCollider();
    }
  } else {
    const MED_LO = 0.011;
    const med = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const ak = Math.abs(kappa[i]);
      med[i] = ak > MED_LO && ak <= KERB_KAPPA ? 1 : 0;
    }
    const clearOfOtherLoop = (px, pz, i) => {
      for (let k = 0; k < n; k += 2) {
        const raw = Math.abs(k - i);
        if (Math.min(raw, n - raw) <= 14) continue;
        const c = track.center[k];
        const dx = px - c[0], dz = pz - c[2];
        const r = track.width[k] * 0.5 + 5;
        if (dx * dx + dz * dz < r * r) return false;
      }
      return true;
    };
    const rails = [];
    for (let i = 0; i < n; i++) {
      if (!med[i]) continue;
      let runLen = 1;
      for (let d = 1; d < 6 && med[(i + d) % n]; d++) runLen++;
      for (let d = 1; d < 6 && med[(i - d + n) % n]; d++) runLen++;
      if (runLen < 5) continue;
      const out = -insideSign(i);
      const half = track.width[i] * 0.5;
      const d = Math.min(14, Math.max(10, half + 4.5));
      const f = frame(i);
      const px = f.c[0] + f.side[0] * out * d;
      let py = f.c[1] + f.side[1] * out * d;
      const pz = f.c[2] + f.side[2] * out * d;
      py -= 1.2 * Math.min(1, Math.max(0, (d - half) / 8));
      if (!clearOfOtherLoop(px, pz, i)) continue;
      rails.push({ p: [px, py, pz], t: f.t, u: f.u, out });
    }
    if (rails.length) {
      const stride = Math.max(1, Math.ceil(rails.length / 380));
      const use = stride > 1 ? rails.filter((_, k) => k % stride === 0) : rails;
      for (let k = 0; k < use.length; k++) {
        v1ArmcoUse.push(use[k]);
        const st = use[k];
        const tx = -st.out * st.t[0], tz = -st.out * st.t[2];
        const tLen = Math.hypot(tx, tz) || 1;
        addWorldCollider({
          kind: CK_ARMCO,
          material: CM_STEEL,
          pos: [st.p[0], st.p[1] + 0.65, st.p[2]],
          yaw: Math.atan2(-tz / tLen, tx / tLen),
          half: [1.3, 0.65, 0.16],
          deformMax: 0.42,
        });
      }
    }
  }

  // ------------------------------------------- 9. Start gantry concrete plinth columns
  {
    const f = frame(0);
    const postX = track.width[0] * 0.5 + 1.85;
    const colBotY = -2.475;
    const colTopY = 7.20;
    const colCy = (colTopY + colBotY) * 0.5;
    const colHy = (colTopY - colBotY) * 0.5;
    const yaw = Math.atan2(f.t[0], f.t[2]);
    for (const s of [-1, 1]) {
      const cxP = s * postX;
      // Gantry basis: X = f.side, Y = f.u, Z = f.t
      const colWorld = [
        f.c[0] + f.side[0] * cxP + f.u[0] * colCy,
        f.c[1] + f.side[1] * cxP + f.u[1] * colCy,
        f.c[2] + f.side[2] * cxP + f.u[2] * colCy,
      ];
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: colWorld,
        yaw,
        half: [0.68, colHy, 0.70],
      });
    }
  }

  // ------------------------------------------- 10. Circuit marker foam boards
  const signPlacements = [];
  {
    const clearOfCameras = broadcastClearanceRaw(track);
    const place = (index, fraction, direction, label, meters = 0, sector = false) => {
      const f = frame(index), next = (index + 1) % n;
      const nc = track.center[next], nt = track.tangent[next], nu = track.up[next];
      const c = [
        f.c[0] + (nc[0] - f.c[0]) * fraction,
        f.c[1] + (nc[1] - f.c[1]) * fraction,
        f.c[2] + (nc[2] - f.c[2]) * fraction,
      ];
      let tx = f.t[0] + (nt[0] - f.t[0]) * fraction;
      let ty = f.t[1] + (nt[1] - f.t[1]) * fraction;
      let tz = f.t[2] + (nt[2] - f.t[2]) * fraction;
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen; ty /= tLen; tz /= tLen;

      let ux = f.u[0] + (nu[0] - f.u[0]) * fraction;
      let uy = f.u[1] + (nu[1] - f.u[1]) * fraction;
      let uz = f.u[2] + (nu[2] - f.u[2]) * fraction;
      const uLen = Math.hypot(ux, uy, uz) || 1;
      ux /= uLen; uy /= uLen; uz /= uLen;

      let sx = uy * tz - uz * ty;
      let sy = uz * tx - ux * tz;
      let sz = ux * ty - uy * tx;
      const sLen = Math.hypot(sx, sy, sz) || 1;
      sx /= sLen; sy /= sLen; sz /= sLen;

      const half = (track.width[index] + (track.width[next] - track.width[index]) * fraction) / 2;
      const width = meters ? 2.38 : sector ? 1.96 : 2.91;
      const height = meters ? 1.23 : sector ? 1.02 : 1.19;
      const offsets = meters ? [2.9, 4.2, 5.5, 6.5] : sector ? [3.5, 5.5, 6.5] : [4.1, 5.5, 6.5];

      for (const extra of offsets) {
        const px = c[0] + sx * direction * (half + extra);
        let py = c[1] + sy * direction * (half + extra);
        const pz = c[2] + sz * direction * (half + extra);
        if (!clearOfTrack(px, pz, 1.6) || !clearOfProps(px, pz, width / 2)) continue;
        if (sector && signPlacements.some((other) => {
          const dx = px - other.p[0], dy = py - other.p[1], dz = pz - other.p[2];
          return dx * dx + dy * dy + dz * dz < 16;
        })) continue;
        const hit = groundHit(px, pz);
        if (props && (!hit || hit.face.normal.y < APRON_COS)) continue;
        py = hit ? hit.point.y : py - (extra * 1.2) / 8;
        const p = [px, py, pz];
        if (!clearOfCameras(p, width, height)) continue;

        const tiltScale = -direction * (meters || sector ? 0.19 : 0.71);
        let nx = -tx + sx * tiltScale;
        let nz = -tz + sz * tiltScale;
        const nLen = Math.hypot(nx, nz) || 1;
        nx /= nLen; nz /= nLen;
        const normal = [nx, 0, nz];
        // upY (0,1,0) x normal = (nz, 0, -nx)
        const right = [nz, 0, -nx];
        // boardCenter = local (0, 1.35, 0) * scale(width, height, 1) + p
        const boardCenter = [p[0], p[1] + 1.35 * height, p[2]];
        const yaw = Math.atan2(normal[0], normal[2]);
        const bCid = addWorldCollider({
          kind: CK_FOAM_BOARD,
          material: CM_FOAM,
          pos: [boardCenter[0], p[1] + height * 0.95, boardCenter[2]],
          yaw,
          half: [width * 0.5, height * 0.95, 0.16],
          mass: 4.0,
          breakSpeed: 2.0,
        });
        signPlacements.push({
          p,
          right,
          normal,
          label,
          direction,
          meters,
          sector,
          width,
          height,
          boardCenter,
          yaw,
          colliderId: bCid,
        });
        return true;
      }
      return false;
    };

    for (const b of guide.boards) place(b.index, b.fraction, b.direction, String(b.meters), b.meters);
    guide.turns.forEach((turn, i) => place(turn.peakIdx, 0, turn.direction, "T" + (i + 1)));
    track.checkpoints.forEach((cp, i) => {
      const label = "S" + (i + 2);
      if (!place(cp, 0, 1, label, 0, true)) place(cp, 0, -1, label, 0, true);
    });
  }

  // ------------------------------------------- 11. Flexible apex bollards
  const apexBollardSites = [];
  for (let i = 0; i < apexBollardPos.length; i++) {
    const bp = apexBollardPos[i];
    const blCid = addWorldCollider({
      kind: CK_FLEX_BOLLARD,
      material: CM_PLASTIC,
      pos: [bp[0], bp[1] + 0.28, bp[2]],
      yaw: 0,
      half: [0.12, 0.28, 0.12],
      mass: 8.0,
      breakSpeed: 3.0,
    });
    apexBollardSites.push({ p: bp, index: i, colliderId: blCid });
  }

  // ------------------------------------------- 12. Near/Mid Trees & Moab Sandstone Boulders/Mesas
  {
    const treeCands = [];
    const pushTreeCands = (arr, isBroad) => {
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        const d = distToTrackXZ(t.p[0], t.p[2]);
        if (d <= 85.0) treeCands.push({ t, isBroad, d });
      }
    };
    pushTreeCands(conifers, false);
    pushTreeCands(broads, true);
    pushTreeCands(woodland, false);
    pushTreeCands(woodlandBroad, true);
    treeCands.sort((a, b) => a.d - b.d);

    const boulderCands = [];
    let priorityBoulderCount = 0;
    for (let i = 0; i < desertBouldersAll.length; i++) {
      const b = desertBouldersAll[i];
      const d = distToTrackXZ(b.p[0], b.p[2]);
      const tier = b.isTalus || d <= 40.0 ? 1 : 2;
      if (tier <= 1) priorityBoulderCount++;
      const sortKey = tier === 2 ? d - Math.max(b.sx, b.sz) * 3.0 : d;
      boulderCands.push({ b, d, tier, sortKey, isMesa: false });
    }
    for (let i = 0; i < desertMesasAll.length; i++) {
      const b = desertMesasAll[i];
      const d = distToTrackXZ(b.p[0], b.p[2]);
      priorityBoulderCount++;
      boulderCands.push({ b, d, tier: 0, sortKey: d, isMesa: true });
    }
    boulderCands.sort((a, b) => (a.tier - b.tier) || (a.sortKey - b.sortKey));

    const availSlots = Math.max(0, MAX_WORLD_COLLIDERS - worldColliders.length);
    const reserveBoulders = Math.min(
      availSlots,
      Math.max(Math.min(boulderCands.length, 1400), Math.min(priorityBoulderCount, Math.floor(availSlots * 0.60))),
    );
    const maxTrees = Math.max(0, MAX_WORLD_COLLIDERS - worldColliders.length - reserveBoulders);
    for (let i = 0; i < treeCands.length && i < maxTrees; i++) {
      const { t, isBroad } = treeCands[i];
      const trunkR = clamp((isBroad ? 0.52 : 0.45) * t.scale, 0.40, 0.82);
      addWorldCollider({
        kind: CK_TREE,
        material: CM_WOOD,
        pos: [t.p[0], t.p[1] + 4.0, t.p[2]],
        yaw: t.rot,
        half: [trunkR, 4.0, trunkR],
      });
    }
    const maxBoulders = Math.max(0, MAX_WORLD_COLLIDERS - worldColliders.length);
    for (let i = 0; i < boulderCands.length && i < maxBoulders; i++) {
      const { b, isMesa } = boulderCands[i];
      const scaleXZ = isMesa ? 0.84 : 0.78;
      const scaleY = isMesa ? 0.56 : 0.58;
      addWorldCollider({
        kind: CK_BOULDER,
        material: CM_ROCK,
        pos: [b.p[0], b.p[1] + b.sy * 0.20, b.p[2]],
        yaw: b.rot,
        half: [Math.max(0.28, b.sx * scaleXZ), Math.max(0.35, b.sy * scaleY), Math.max(0.28, b.sz * scaleXZ)],
      });
    }
  }

  return {
    circuit,
    club,
    ridge,
    biome,
    seed,
    baseSeed,
    forestSeed,
    gisRInOffset,
    minY,
    maxCY,
    cx,
    cz,
    maxR,
    groundY,
    landscapeSeeds,
    moabFoothillStart,
    moabFoothillEnd,
    moabValleySample,
    moabValleySurfaceY,
    groundHit,
    sampleGroundHeight,
    kappa,
    guide,
    zones,
    distToTrackXZ,
    clearOfTrack,
    clearOfProps,
    clearOfBuildings,
    buildingFootprints,
    mainStandOut,
    mainStraightLen,
    standDefs,
    pitPlacement,
    pitLane,
    raceDaySites,
    pitWindsockSite,
    mastSites,
    marshalSites,
    flagSites,
    conifers,
    broads,
    woodland,
    woodlandBroad,
    moabValleySage,
    boulders,
    mesas,
    talusBoulders,
    v1TireStacks,
    v1ArmcoUse,
    perimeterLayout,
    guardrailLayout,
    signPlacements,
    apexBollardPos,
    apexBollardSites,
    worldColliders,
  };
}

/** Build only the deterministic worldColliders array (returns [] for non-TRK1 / invalid tracks). */
export function buildWorldColliders(trackOrBytes, hash = null) {
  const layout = buildWorldLayout(trackOrBytes, hash);
  return layout ? layout.worldColliders : [];
}

/** Pack worldColliders into 48-byte little-endian SimWorldCollider records (CONTRACTS / ABI 1.6). */
export function packWorldColliders(list) {
  if (!list || list.length === 0) return new Uint8Array(0);
  const count = Math.min(list.length, 4096);
  const buf = new Uint8Array(count * WORLD_COLLIDER_STRIDE);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < count; i++) {
    const c = list[i];
    const o = i * WORLD_COLLIDER_STRIDE;
    const pos = c.pos;
    const half = c.half;
    dv.setUint32(o + 0, (c.id ?? i) >>> 0, true);
    dv.setUint16(o + 4, (c.kind ?? 0) & 0xFFFF, true);
    dv.setUint16(o + 6, (c.material ?? 0) & 0xFFFF, true);
    dv.setFloat32(o + 8, pos[0], true);
    dv.setFloat32(o + 12, pos[1], true);
    dv.setFloat32(o + 16, pos[2], true);
    dv.setFloat32(o + 20, c.yaw ?? 0, true);
    dv.setFloat32(o + 24, half[0], true);
    dv.setFloat32(o + 28, half[1], true);
    dv.setFloat32(o + 32, half[2], true);
    dv.setFloat32(o + 36, c.mass ?? 0, true);
    dv.setFloat32(o + 40, c.break_speed ?? c.breakSpeed ?? 0, true);
    dv.setFloat32(o + 44, c.deform_max ?? c.deformMax ?? 0, true);
  }
  return buf;
}
