// The corners of the car: links of the suspension, drums with their ducts and the face of the wheels.
// Shapes only, in metres; car.js gives them their materials and moves them.
import * as THREE from "../vendor/three.module.js";
import { FW_DROP, HUB_F, HUB_R, TAILPIPE, TAIL_LAMP } from "./car-size.js";

/** Service hardware on the near body. These pieces are batched with their
 * host parts before deformation. The wing leaves with its pivots and the
 * exhaust stays mounted to the tail. Dimensions follow ar01_hero.py. */
export function serviceHardware(hinge) {
  const body = [], wing = [], surround = [];
  const [, y, z] = TAILPIPE;
  // Rolled welds either side of the V-band. The bridge spans the clamping ears.
  for (const d of [.036, .056, .146]) {
    body.push(new THREE.TorusGeometry(.0557, d < .1 ? .0028 : .0016, 5, 32).translate(0, y, z + d));
  }
  body.push(new THREE.CylinderGeometry(.058, .058, .018, 32, 1, true)
    .rotateX(Math.PI / 2).translate(0, y, z + .046));
  for (const s of [-1, 1]) {
    body.push(new THREE.BoxGeometry(.007, .014, .018).translate(s * .012, y + .061, z + .046));
  }
  body.push(new THREE.CylinderGeometry(.0035, .0035, .044, 6).rotateZ(Math.PI / 2)
    .translate(0, y + .064, z + .046));
  const [, ly, lz] = TAIL_LAMP;
  // Recess the 3 x 5 rain light in a bolted carbon frame.
  for (const s of [-1, 1]) {
    surround.push(new THREE.BoxGeometry(.014, .114, .011).translate(s * .043, ly, lz + .003));
    surround.push(new THREE.BoxGeometry(.098, .006, .011).translate(0, ly + s * .058, lz + .003));
    for (const h of [-1, 1]) body.push(new THREE.CylinderGeometry(.004, .004, .004, 6)
      .rotateX(Math.PI / 2).translate(.043 * s, ly + h * .042, lz - .002));
    // The outer bearing sits on the extension of the wing's pivot axis.
    const [hy, hz] = hinge;
    wing.push(new THREE.TorusGeometry(.0102, .0023, 5, 16).rotateY(Math.PI / 2)
      .translate(.573 * s, hy, hz));
    wing.push(new THREE.CylinderGeometry(.007, .007, .021, 8).rotateZ(Math.PI / 2)
      .translate(.568 * s, hy, hz));
    for (const d of [.26, .40, .66]) wing.push(new THREE.CylinderGeometry(.0046, .0046, .015, 6)
      .rotateZ(Math.PI / 2).translate(s * .569, .577, HUB_R - d));
    // Front endplate bolts at the roots of the three wing elements.
    for (const [d, h] of [[.635, -.038], [.724, .012], [.918, -.058]]) {
      const back = (1.060 - d) / .530;
      const x = .602 + .060 * back ** 1.6 + .9 * Math.max(0, h + .04) ** 2;
      body.push(new THREE.CylinderGeometry(.0048, .0048, .017, 8)
        .rotateZ(Math.PI / 2).translate(x * s, h - FW_DROP, HUB_F + d));
    }
  }
  return { body, wing, surround };
}

/**
 * The painted geometry in a front corner contains two complete foils and
 * the fixed endplate. Find the upper foil from its trailing edge. The
 * export splits vertices at hard normals, so join equal positions first.
 * One relative morph keeps the substrate, decals, shadow and dents together.
 */
export function frontFlap(geometry, paintIndex) {
  const { position: p, normal: n } = geometry.attributes;
  const ix = geometry.index.array;
  const group = geometry.groups.find(g => g.materialIndex === paintIndex);
  if (!group) return false;
  const parent = new Int32Array(p.count).fill(-1), seen = new Map();
  const root = i => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const end = group.start + group.count;
  let seed = -1;
  for (let j = group.start; j < end; j++) {
    const i = ix[j];
    if (parent[i] < 0) {
      const x = Math.abs(p.getX(i)), y = p.getY(i), z = p.getZ(i);
      const key = ((Math.round(x * 1e5) * 1e5 + Math.round(y * 1e5)) * 1e6 + Math.round(z * 1e5));
      parent[i] = seen.get(key) ?? i;
      seen.set(key, i);
      if (x < .555 && y > .05 - FW_DROP && z < 1.96) seed = i;
    }
    if (j > group.start && (j - group.start) % 3) parent[root(i)] = root(ix[j - 1]);
  }
  if (seed < 0) return false;
  const flap = root(seed), dp = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
  const dn = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
  const smooth = THREE.MathUtils.smoothstep;
  for (let i = 0; i < p.count; i++) {
    if (parent[i] < 0 || root(i) !== flap) continue;
    const x = Math.abs(p.getX(i));
    // Leave the mounts at the tub and the two tips fixed. The swept
    // leading edge follows front_wing_station in ar01_hero.py.
    const angle = -.235 * smooth(x, .17, .255) * (1 - smooth(x, .555, .62));
    if (!angle) continue;
    const y = p.getY(i) - (-.053 - FW_DROP + .069 * smooth(x, .12, .54));
    const z = p.getZ(i) - (2.077 - .132 * (x / .56) ** 1.9);
    const c = Math.cos(angle) - 1, s = Math.sin(angle);
    dp.setXYZ(i, 0, y * c - z * s, z * c + y * s);
    dn.setXYZ(i, 0, n.getY(i) * c - n.getZ(i) * s, n.getZ(i) * c + n.getY(i) * s);
  }
  dp.name = dn.name = "straight";
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [dp];
  geometry.morphAttributes.normal = [dn];
  return true;
}

/** Where the links of a front wheel begin inside the nose, left side. FRONT_LINKS in tools/blender/ar01_hero.py has the same numbers. */
export const FRONT_ROOTS = Object.freeze({
  uF: [0.146, 0.222, HUB_F + 0.120], uR: [0.230, 0.152, HUB_F - 0.160],
  lF: [0.158, 0.080, HUB_F + 0.112], lR: [0.236, 0.048, HUB_F - 0.215],
  pr: [0.176, 0.250, HUB_F - 0.070],
  rack: [0.158, 0.136, HUB_F + 0.156],
});
/** How far inside the middle of the front wheel the arms end: 10 mm behind the inner face of the drum, at any steering angle. */
export const FRONT_JOINT = 0.140;
/** End of the track rod, seen from the middle of the wheel (x towards the car). It turns with the wheel. */
export const STEER_ARM = Object.freeze([0.105, 0.075, 0.097]);

/**
 * One faired link from z = -0.5 to z = 0.5: a wing-like section, round ahead and thin behind, with closed ends.
 * Local x points back along the car, so the blunt side is at -x.
 */
export function buildLinkGeometry(chord, thick, segs = 16) {
  const pos = [], uvs = [], idx = [], ring = [];
  for (let k = 0; k <= segs; k++) {
    const w = (k / segs) * Math.PI * 2, c = Math.cos(w);
    ring.push([-c * chord * 0.5, Math.sin(w) * thick * 0.5 * (0.66 + 0.44 * c)]);
  }
  for (const z of [-0.5, 0.5]) ring.forEach(([x, y], k) => { pos.push(x, y, z); uvs.push(k / segs, z + 0.5); });
  const cols = segs + 1;
  for (let k = 0; k < segs; k++) idx.push(k, cols + k, cols + k + 1, k, cols + k + 1, k + 1);
  for (const z of [-0.5, 0.5]) {
    const first = pos.length / 3;
    for (let k = 0; k < segs; k++) { pos.push(ring[k][0], ring[k][1], z); uvs.push(0.5, 0.5); }
    for (let k = 1; k < segs - 1; k++) idx.push(first, ...(z < 0 ? [first + k, first + k + 1] : [first + k + 1, first + k]));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const n = geo.attributes.normal; // the first and the last point of a ring are one point
  for (const a of [0, cols]) {
    const b = a + segs, x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), l = Math.hypot(x, y) || 1;
    n.setXYZ(a, x / l, y / l, 0);
    n.setXYZ(b, x / l, y / l, 0);
  }
  return geo;
}

/**
 * A body turned round the x axis from [x, r] points. The points run so that the outside lies to the left of the way
 * (r up, x to the right). Edges sharper than 40 degrees stay sharp. `to` ends the ring early, for a strip of the outline.
 */
export function revolve(points, segs, from = 0, to = points.length - 1) {
  const pos = [], nrm = [], uvs = [], idx = [], dirs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1][0] - points[i][0], dr = points[i + 1][1] - points[i][1], l = Math.hypot(dx, dr) || 1;
    dirs.push([-dr / l, dx / l]);
  }
  const shut = Math.hypot(points[0][0] - points.at(-1)[0], points[0][1] - points.at(-1)[1]) < 1e-6;
  const at = (i, seg) => { // normal at point i as seen from segment seg
    const other = i === seg ? (seg > 0 ? seg - 1 : shut ? dirs.length - 1 : -1) : (seg < dirs.length - 1 ? seg + 1 : shut ? 0 : -1);
    const a = dirs[seg], b = dirs[other];
    if (!b || a[0] * b[0] + a[1] * b[1] < 0.766) return a;
    const l = Math.hypot(a[0] + b[0], a[1] + b[1]);
    return [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
  };
  for (let s = from; s < to; s++) {
    const first = pos.length / 3, ends = [[points[s], at(s, s)], [points[s + 1], at(s + 1, s)]];
    for (const [[x, r], [nx, nr]] of ends) {
      for (let j = 0; j <= segs; j++) {
        const a = (j / segs) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
        pos.push(x, c * r, sn * r);
        nrm.push(nx, c * nr, sn * nr);
        uvs.push(0.5 + (c * r) / 0.4, 0.5 + (sn * r) / 0.4);
      }
    }
    for (let j = 0; j < segs; j++) {
      const a = first + j, b = a + segs + 1;
      if (points[s][1] > 0) idx.push(a, a + 1, b + 1);
      if (points[s + 1][1] > 0) idx.push(a, b + 1, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

/** Turn a body that was made for the left side over to the right side. */
function forSide(geo, side) {
  if (side > 0) return geo;
  const p = geo.attributes.position, n = geo.attributes.normal, index = geo.index.array;
  for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); n.setX(i, -n.getX(i)); }
  for (let i = 0; i < index.length; i += 3) { const k = index[i + 1]; index[i + 1] = index[i + 2]; index[i + 2] = k; }
  return geo;
}

const HUB_FACE = { front: 0.078, rear: 0.088 };

/** The closed drum in the wheel and the axle that carries it, up to the nut. It steers, but does not spin. */
export function buildDrumGeometry(side, front, far = false) {
  const face = front ? HUB_FACE.front : HUB_FACE.rear, end = front ? 0.050 : 0.062;
  const inner = front
    ? [[-0.150, 0.150], [-0.1485, 0.172], [-0.1470, 0.196], [-0.1435, 0.200], [-0.1400, 0.196], [-0.1390, 0.184]]
    : [[-0.176, 0.150], [-0.1715, 0.176], [-0.1640, 0.184]];
  const outline = [[inner[0][0], 0], ...inner, [end - 0.006, 0.184], [end, 0.178], [end, 0.037], [face + 0.003, 0.037], [face + 0.003, 0]];
  return forSide(revolve(outline, far ? 24 : 48), side);
}

/** Rings of [x, y] points at rising or falling z, joined to a closed skin. Every ring has the same number of points. */
function skin(rings) {
  const n = rings[0].points.length, pos = [], uvs = [], idx = [];
  rings.forEach(({ z, points }, i) => { for (let k = 0; k <= n; k++) { const [x, y] = points[k % n]; pos.push(x, y, z); uvs.push(k / n, i / rings.length); } });
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < n; k++) { const a = i * (n + 1) + k, b = a + n + 1; idx.push(a, a + 1, b + 1, a, b + 1, b); }
  for (const i of [0, rings.length - 1]) {
    const first = pos.length / 3;
    for (const [x, y] of rings[i].points) { pos.push(x, y, rings[i].z); uvs.push(0.5, 0.5); }
    for (let k = 1; k < n - 1; k++) idx.push(first, ...(i ? [first + k, first + k + 1] : [first + k + 1, first + k]));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** What stands on the inner face of a front drum: the scoop ahead of the arms and one fin behind them. A list of closed bodies. */
export function buildFrontDuctParts(side, far = false) {
  const segs = far ? 12 : 20;
  // A mouth that follows the round of the drum. `x` is its middle, `w` and `h` its half sizes.
  const ring = (z, x, w, h, low = 0) => ({ z, points: Array.from({ length: segs }, (_, k) => {
    const a = (k / segs) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), q = 0.5;
    return [x + Math.sign(c) * Math.abs(c) ** q * w, -0.012 + low + Math.sign(s) * Math.abs(s) ** q * h];
  }) });
  const scoop = skin([
    ring(0.020, -0.146, 0.006, 0.030), ring(0.070, -0.152, 0.014, 0.050), ring(0.120, -0.166, 0.026, 0.060), ring(0.172, -0.1735, 0.0285, 0.066),
    ring(0.190, -0.1740, 0.0290, 0.068), ring(0.194, -0.1740, 0.0270, 0.066), ring(0.191, -0.1740, 0.0250, 0.064), ring(0.176, -0.1735, 0.0238, 0.061), ring(0.112, -0.1650, 0.0170, 0.050),
  ]);
  const blade = (z, x, w, low, high) => ({ z, points: [[x - w, low], [x + w, low], [x + w, (low + high) / 2], [x + w, high], [x - w, high], [x - w, (low + high) / 2]] });
  const fin = skin([
    blade(-0.192, -0.186, 0.0014, -0.030, 0.046), blade(-0.186, -0.183, 0.0026, -0.046, 0.066), blade(-0.150, -0.164, 0.0036, -0.064, 0.082), blade(-0.118, -0.146, 0.0040, -0.070, 0.088),
  ]);
  return [scoop, fin].map((g) => forSide(g, side));
}

/**
 * The face of a wheel, on its +x side: a cover that closes the outer third, ten short spokes in a deep dish and
 * one nut in the middle. `spoke` makes one spoke from two points. Lists of bodies, for the caller to join and paint.
 */
export function buildWheelFace(half, isRear, far, spoke) {
  const hub = isRear ? HUB_FACE.rear : HUB_FACE.front, dish = isRear ? 0.074 : 0.062, segs = far ? 30 : 64;
  const outline = [
    [half - 0.0160, 0.2000], [half - 0.0060, 0.2016], [half - 0.0078, 0.1960], [half - 0.0120, 0.1560], [half - 0.0150, 0.1500], [half - 0.0220, 0.1478],
    [dish + 0.0120, 0.1460], [dish + 0.0020, 0.1390], [dish, 0.1000], [dish + 0.0030, 0.0600], [hub - 0.0060, 0.0480], [hub + 0.0020, 0.0445], [hub + 0.0020, 0.0340],
    [dish - 0.0060, 0.0340], [dish - 0.0060, 0.1400], [dish + 0.0060, 0.1515], [half - 0.0240, 0.1545], [half - 0.0220, 0.1900], [half - 0.0160, 0.2000],
  ], strip = (a, b) => revolve(outline, segs, a, b);
  const spokes = [];
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2;
    spokes.push(spoke(new THREE.Vector3(hub - 0.0080, 0, 0.0440), new THREE.Vector3(half - 0.0225, 0, 0.1495), 0.0130, 0.0082, 0.0160, 0.0120, 1).rotateX(a));
  }
  // The spokes at speed: a disc through their outer faces, cut out of the middle of the picture of a whole wheel.
  const rings = [[hub + 0.0040, 0.054], [hub + (half - hub) * 0.32, 0.084], [half - 0.0150, 0.1475]], around = far ? 32 : 48;
  const pos = [], uvs = [], idx = [];
  rings.forEach(([x, r], i) => {
    const q = ((0.054 + ((r - 0.054) / 0.0935) * 0.137) / 0.192) * 0.495;
    for (let j = 0; j <= around; j++) {
      const a = (j / around) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      pos.push(x, c * r, s * r);
      uvs.push(0.5 + c * q, 0.5 + s * q);
      if (i && j < around) { const m = i * (around + 1) + j, l = m - around - 1; idx.push(l, m, m + 1, l, m + 1, l + 1); }
    }
  });
  const blur = new THREE.BufferGeometry();
  blur.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  blur.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  blur.setIndex(idx);
  blur.computeVertexNormals();
  const tube = (r, w, x) => new THREE.CylinderGeometry(r[1], r[0], w, r[2]).rotateZ(-Math.PI / 2).translate(x, 0, 0);
  const nut = [tube([0.0440, 0.0400, far ? 14 : 28], 0.010, hub + 0.0050), tube([0.0370, 0.0320, 6], 0.024, hub + 0.0170)];
  const clip = far ? [] : [
    new THREE.TorusGeometry(0.0265, 0.0032, 8, 24).rotateY(Math.PI / 2).translate(hub + 0.0290, 0, 0),
    new THREE.BoxGeometry(0.006, 0.050, 0.0060).translate(hub + 0.0305, 0, 0),
  ];
  if (!far) nut.push(tube([0.0230, 0.0190, 12], 0.010, hub + 0.0320));
  return {
    cover: [strip(0, 5), strip(12, 18)], dish: [strip(5, 9)], bell: [strip(9, 12)], spokes, blur, nut, clip,
    stripe: revolve([[half - 0.0100, 0.1885], [half - 0.0062, 0.1890], [half - 0.0058, 0.1945], [half - 0.0100, 0.1950], [half - 0.0100, 0.1885]].reverse(), segs),
  };
}
