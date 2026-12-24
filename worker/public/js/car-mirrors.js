// The two door mirrors: one closed housing with the glass sunk into its back, held by two stays that end inside the bodywork.
// The feet are found on the finished body with rays, so they stay buried whatever shape a team's sides have.
import * as THREE from "../vendor/three.module.js";

/** Pose of the left mirror. Its own axes: u outward along the glass, v up, w ahead, out of the back of the glass. */
export const MIRROR = Object.freeze({ x: 0.560, y: 0.515, z: 0.630, turn: 0.349, glass: 0.100, tall: 0.026 });
const COS = Math.cos(MIRROR.turn), SIN = Math.sin(MIRROR.turn);

// Housing from the nose to the edge round the glass: w, half width, half height, squareness.
const SKIN = [
  [0.0855, 0.022, 0.0050, 2.2], [0.0840, 0.044, 0.0100, 2.2], [0.0800, 0.064, 0.0160, 2.3], [0.0725, 0.080, 0.0222, 2.4], [0.0600, 0.0925, 0.0286, 2.6],
  [0.0420, 0.1005, 0.0335, 2.8], [0.0200, 0.1045, 0.0362, 3.0], [-0.0040, 0.1055, 0.0366, 3.2], [-0.0110, 0.1055, 0.0364, 3.3],
];
// The edge turns in and runs down to the glass, 5 mm deeper.
const EDGE = [[-0.0110, 0.1055, 0.0364, 3.3], [-0.0130, 0.1046, 0.0354, 3.3], [-0.0132, 0.1032, 0.0334, 3.4], [-0.0105, 0.1008, 0.0286, 3.8], [-0.0050, 0.1003, 0.0263, 4.0]];

/** A point of the left mirror in the car. The top rises a little outward, the outer end hangs back. */
function place(u, v, w, s, out, i) {
  const lift = v + 0.045 * u, back = w - 0.75 * Math.max(0, u + 0.02) ** 2 * Math.max(0, w) / 0.085 * 1.4;
  out[i] = s * (MIRROR.x + u * COS + back * SIN);
  out[i + 1] = MIRROR.y + lift;
  out[i + 2] = MIRROR.z - u * SIN + back * COS;
}

const power = (c, n) => Math.sign(c) * Math.abs(c) ** (2 / n);

/** Rings of the same length become a closed skin. `turned` tells that the rings run the other way round. */
function skin(rings, turned, caps = [false, false]) {
  const n = rings[0].length / 3, pos = [], idx = [];
  for (const r of rings) pos.push(...r);
  const face = (a, b, c) => (turned ? idx.push(a, c, b) : idx.push(a, b, c));
  for (let r = 1; r < rings.length; r++) for (let k = 0; k < n; k++) {
    const a = (r - 1) * n + k, b = (r - 1) * n + (k + 1) % n, c = r * n + k, d = r * n + (k + 1) % n;
    face(a, c, d); face(a, d, b);
  }
  for (const end of [0, 1]) {
    if (!caps[end]) continue;
    const r = end ? rings.length - 1 : 0, at = pos.length / 3, mid = [0, 0, 0];
    for (let k = 0; k < n; k++) for (let i = 0; i < 3; i++) mid[i] += rings[r][k * 3 + i] / n;
    pos.push(...mid);
    for (let k = 0; k < n; k++) { const a = r * n + k, b = r * n + (k + 1) % n; if (end) face(at, b, a); else face(at, a, b); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const uv = new Float32Array(pos.length / 3 * 2); // the weave runs on in metres
  for (let i = 0; i < uv.length / 2; i++) { uv[i * 2] = pos[i * 3] * 8; uv[i * 2 + 1] = (pos[i * 3 + 2] + pos[i * 3 + 1]) * 8; }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geo;
}

function rings(rows, s, segs, from = 0, to = 1, lift = 0) {
  return rows.map(([w, a, b, n]) => {
    const out = [], open = to - from < 1;
    for (let k = 0; k < segs; k++) {
      const t = (from + (to - from) * k / (open ? segs - 1 : segs)) * Math.PI * 2;
      place(power(Math.cos(t), n) * (a + lift), power(Math.sin(t), n) * (b + lift), w, s, out, k * 3);
    }
    return out;
  });
}

/** Where a ray meets the body first: distance, or Infinity. `sides` holds corners, three by three. */
function firstHit(sides, o, d) {
  let best = Infinity;
  for (let i = 0; i < sides.length; i += 9) {
    const ax = sides[i], ay = sides[i + 1], az = sides[i + 2];
    const ux = sides[i + 3] - ax, uy = sides[i + 4] - ay, uz = sides[i + 5] - az, vx = sides[i + 6] - ax, vy = sides[i + 7] - ay, vz = sides[i + 8] - az;
    const px = d[1] * vz - d[2] * vy, py = d[2] * vx - d[0] * vz, pz = d[0] * vy - d[1] * vx, det = ux * px + uy * py + uz * pz;
    if (Math.abs(det) < 1e-12) continue;
    const tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az, a = (tx * px + ty * py + tz * pz) / det;
    if (a < 0 || a > 1) continue;
    const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux, b = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
    if (b < 0 || a + b > 1) continue;
    const t = (vx * qx + vy * qy + vz * qz) / det;
    if (t > 0 && t < best) best = t;
  }
  return best;
}

/** The painted triangles near the left mirror's feet, as plain corners. */
export function mirrorGround(geometries) {
  const out = [];
  for (const geo of geometries) {
    const p = geo.attributes.position, index = geo.index, n = index ? index.count : p.count;
    for (let i = 0; i < n; i += 3) {
      const at = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
      const xs = at.map((k) => p.getX(k)), zs = at.map((k) => p.getZ(k));
      if (Math.max(...xs) < 0.15 || Math.min(...xs) > 0.80 || Math.max(...zs) < 0.30 || Math.min(...zs) > 0.90) continue;
      for (const k of at) out.push(p.getX(k), p.getY(k), p.getZ(k));
    }
  }
  return out;
}

const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], plus = (a, b, t) => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A stay with a drop-shaped section. It leaves the body with a soft foot and ends inside the housing.
 *  `from` and `aim` give the ray that finds the skin, `rest` the way on to the housing, `chord` and `thick` the size at both ends. */
function stay(ground, { from, aim, rest, chord, thick, foot }, s, steps, segs) {
  const d = unit(minus(aim, from)), t = firstHit(ground, from, d);
  const skinAt = t < Infinity ? plus(from, d, t) : aim;
  const path = [plus(skinAt, d, 0.014), skinAt, ...rest], curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)), false, "centripetal");
  const long = curve.getLength(), buried = 0.014, out = [];
  for (let i = 0; i <= steps; i++) {
    // Short steps in the foot, long ones along the stay
    const q = i / steps, len = long * (0.42 * q + 0.58 * q * q), f = len / long;
    const c = curve.getPointAt(f), along = curve.getTangentAt(f), T = [along.x, along.y, along.z];
    const ahead = unit(plus([0, 0, 1], T, -T[2])), side = cross(T, ahead);
    const flare = Math.max(0, 1 - Math.max(0, len - buried) / foot) ** 2.4, l = chord[0] + (chord[1] - chord[0]) * f + flare * foot * 1.5, h = thick[0] + (thick[1] - thick[0]) * f + flare * foot * 1.7;
    const ring = [];
    for (let k = 0; k < segs; k++) {
      const a = k / segs * Math.PI * 2, x = Math.cos(a), y = Math.sin(a) * (0.62 + 0.38 * x) * 0.60 * h; // round in front, thin behind
      const p = plus(plus([c.x, c.y, c.z], ahead, x * l / 2), side, y);
      ring.push(s * p[0], p[1], p[2]);
    }
    out.push(ring);
  }
  return skin(out, s > 0, [true, true]);
}

/** Ways to hold a mirror. "wing": a wide blade from the tub and a slim strut from the side box; "arch": the blade bends up from
 *  the shoulder further back; "twin": two slim blades one above the other instead of the strut. */
const STAYS = {
  wing: [
    { from: [0.43, 0.470, 0.655], aim: [0.30, 0.392, 0.650], rest: [[0.405, 0.4745, 0.672], [0.450, 0.4915, 0.686], [0.506, 0.5020, 0.686]], chord: [0.078, 0.042], thick: [0.0125, 0.0085], foot: 0.013 },
    { from: [0.606, 0.45, 0.508], aim: [0.612, 0.30, 0.492], rest: [[0.602, 0.400, 0.562], [0.600, 0.450, 0.616], [0.600, 0.480, 0.6465], [0.600, 0.502, 0.657]], chord: [0.080, 0.040], thick: [0.0080, 0.0070], foot: 0.011 },
  ],
  arch: [
    { from: [0.43, 0.500, 0.600], aim: [0.31, 0.380, 0.590], rest: [[0.392, 0.485, 0.650], [0.440, 0.5080, 0.690], [0.506, 0.5140, 0.687]], chord: [0.086, 0.042], thick: [0.0125, 0.0085], foot: 0.014 },
    { from: [0.636, 0.45, 0.508], aim: [0.640, 0.30, 0.492], rest: [[0.632, 0.400, 0.556], [0.624, 0.450, 0.608], [0.616, 0.480, 0.6430], [0.614, 0.502, 0.653]], chord: [0.080, 0.040], thick: [0.0080, 0.0070], foot: 0.011 },
  ],
  twin: [
    { from: [0.43, 0.500, 0.640], aim: [0.30, 0.392, 0.636], rest: [[0.400, 0.4970, 0.674], [0.450, 0.5140, 0.694], [0.506, 0.5190, 0.686]], chord: [0.066, 0.040], thick: [0.0105, 0.0080], foot: 0.011 },
    { from: [0.606, 0.45, 0.508], aim: [0.612, 0.30, 0.492], rest: [[0.590, 0.396, 0.568], [0.576, 0.450, 0.632], [0.571, 0.480, 0.6625], [0.570, 0.502, 0.670]], chord: [0.092, 0.042], thick: [0.0085, 0.0070], foot: 0.012 },
  ],
};
export const MIRROR_STAYS = Object.freeze(Object.keys(STAYS));

/** Geometry of one mirror, all in the car's own frame. `s` is 1 for the left one. `fine` is for the player's own car.
 *  shell: painted skin; mount: both stays, the edge round the glass and the plate behind it; glass: carries its place in the
 *  shared picture (u from 0.505 to 0.995 on the left, 0.005 to 0.495 on the right) and in the pane (aMirrorUv). */
export function buildMirror(ground, s, { fine = true, style = "wing" } = {}) {
  const segs = fine ? 36 : 16, rows = fine ? SKIN : SKIN.filter((_, i) => i % 2 === 0), turned = s < 0;
  const shell = skin(rings(rows, s, segs), turned, [true, false]);
  const edge = fine ? EDGE : [EDGE[0], EDGE[2], EDGE[4]];
  const mount = [skin(rings([...edge, [-0.0020, edge.at(-1)[1], edge.at(-1)[2], 4]], s, segs), turned, [false, true])];
  for (const plan of STAYS[style] ?? STAYS.wing) mount.push(stay(ground, plan, s, fine ? 16 : 6, fine ? 14 : 8));

  // The glass bulges 3 mm towards the driver
  const nr = fine ? 5 : 2, around = fine ? 36 : 16, pos = [], uv = [], pane = [], idx = [], p = [0, 0, 0];
  const put = (u, v) => {
    const r = (u / MIRROR.glass) ** 2 * 0.8 + (v / MIRROR.tall) ** 2 * 0.2;
    place(u, v, -0.0062 - 0.0030 * (1 - r), s, p, 0);
    pos.push(...p);
    uv.push((s > 0 ? 0.75 : 0.25) + s * u / MIRROR.glass * 0.245, 0.5 + v * 10.4);
    pane.push(s * u / MIRROR.glass, v / MIRROR.tall);
  };
  put(0, 0);
  for (let r = 1; r <= nr; r++) for (let k = 0; k < around; k++) {
    const t = k / around * Math.PI * 2;
    put(power(Math.cos(t), 4) * MIRROR.glass * r / nr, power(Math.sin(t), 4) * MIRROR.tall * r / nr);
  }
  const face = (a, b, c) => (s < 0 ? idx.push(a, b, c) : idx.push(a, c, b));
  for (let k = 0; k < around; k++) {
    const n = (k + 1) % around;
    face(0, 1 + k, 1 + n);
    for (let r = 1; r < nr; r++) { const a = 1 + (r - 1) * around, b = a + around; face(a + k, b + k, b + n); face(a + k, b + n, a + n); }
  }
  const glass = new THREE.BufferGeometry();
  glass.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  glass.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  glass.setAttribute("aMirrorUv", new THREE.Float32BufferAttribute(pane, 2));
  glass.setIndex(idx);
  glass.computeVertexNormals();
  return { shell, mount, glass, lamp: fine ? lamp(s) : null };
}

/** The amber side lamp: a narrow strip round the outer end, half a millimetre proud of the skin. */
function lamp(s) {
  const rows = [[0.0300, 0.10360, 0.0352, 2.9], [0.0200, 0.1045, 0.0362, 3.0], [0.0100, 0.1050, 0.0364, 3.1]], a = rings(rows, s, 9, -0.030, 0.030, 0.0006), n = 9, pos = a.flat(), idx = [];
  for (let r = 1; r < a.length; r++) for (let k = 1; k < n; k++) {
    const q = [(r - 1) * n + k - 1, r * n + k - 1, r * n + k, (r - 1) * n + k];
    if (s < 0) idx.push(q[0], q[2], q[1], q[0], q[3], q[2]); else idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** A small thing on the edge beside the glass: `u` along it, `v` up, in the car's frame, turned with the mirror. */
export function onMirrorEdge(s, u, v, w = -0.0135) {
  const at = [0, 0, 0];
  place(u, v, w, s, at, 0);
  return new THREE.Matrix4().makeRotationY(s * MIRROR.turn).setPosition(...at);
}
