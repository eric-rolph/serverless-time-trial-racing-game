import { replaceHead } from "./driver-heads.js";

// Section loft for the bare champion head. Dimensions are in the two
// orthographic views in driver-champion.webp, 4 px per mm. Origin in the
// front projection is between the eyes. The centreline and jaw also
// follow the side projection, including the underside of the chin.
const sections = [
  // row, half-width, front without nose, widest depth, back, ridge height, ridge half-width
  [-38, 1, 1195, 1196, 1197],
  [-12, 130, 1020, 1205, 1440],
  [40, 226, 945, 1224, 1535],
  [130, 296, 891, 1246, 1610],
  [215, 322, 863, 1248, 1636],
  [278, 311, 906, 1252, 1641],
  [330, 291, 900, 1255, 1639],
  [380, 273, 880, 1261, 1637],
  [414, 267, 877, 1265, 1633, 4, 49],
  [439, 272, 903, 1268, 1628, 21, 47],
  [470, 270, 930, 1273, 1621, 35, 44],
  [490, 267, 935, 1276, 1614, 54, 43],
  [526, 269, 932, 1281, 1603, 79, 44],
  [568, 262, 929, 1292, 1583, 100, 53],
  [586, 258, 923, 1293, 1567, 108, 53],
  [602, 254, 919, 1294, 1555, 104, 55],
  [623, 250, 908, 1295, 1534, 75, 44],
  [638, 248, 895, 1293, 1513, 36, 24],
  [653, 246, 878, 1289, 1497],
  [690, 242, 871, 1281, 1444],
  [707, 241, 896, 1277, 1422],
  [720, 240, 896, 1270, 1401],
  [738, 238, 902, 1258, 1370],
  [762, 235, 884, 1235, 1338],
  [799, 218, 899, 1175, 1296],
  [837, 175, 888, 1101, 1231],
  [878, 119, 876, 993, 1164],
  [906, 84, 891, 957, 1080],
  [923, 45, 922, 951, 995],
  [927, 1, 943, 944, 945],
];
const bell = x => Math.exp(-x * x);
function fade(a, b, x) {
  const f = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return f * f * (3 - 2 * f);
}

function section(y) {
  const i = Math.max(1, sections.findIndex(row => row[0] >= y));
  const a = sections[i - 1], b = sections[i], p = sections[Math.max(0, i - 2)], n = sections[Math.min(i + 1, sections.length - 1)];
  const h = b[0] - a[0], t = (y - a[0]) / h;
  const read = (k, d = 0) => {
    const lo = a[k] ?? d, hi = b[k] ?? d;
    const m = (hi - (p[k] ?? d)) * h / (b[0] - p[0]);
    const l = ((n[k] ?? d) - lo) * h / (n[0] - a[0]);
    return lo + t * (m + t * (3 * (hi - lo) - 2 * m - l + t * (m + l - 2 * (hi - lo))));
  };
  return { width: read(1), front: read(2), mid: read(3), back: read(4), ridge: read(5), radius: read(6, 45) };
}

// x and y in the front view, return horizontal coordinate in profile.
// Sculpt the zygomatic arch, orbital rim and lids independently from the
// bridge and alae. The silhouette comes from the loft, not a face plane.
function profile(s, x, y, rear) {
  const u = Math.min(1, Math.abs(x) / s.width);
  if (rear) return s.mid + (s.back - s.mid) * Math.sqrt(1 - u * u);
  const a = Math.abs(x), dx = a - 120, eye = bell(dx / 66);
  const mask = 1 - fade(.75, .99, u);
  const relief = -s.ridge * bell(a / s.radius)
    - 37 * bell((a - 53) / 26) * bell((y - 602) / 26)
    + 13 * bell((a - 45) / 18) * bell((y - 620) / 8)
    + 17 * eye * bell((y - 459) / 36)
    - 12 * eye * bell((y - 406) / 24)
    - 12 * bell(dx / 45) * bell((y - 463) / 21)
    - 5 * eye * bell((y - 478) / 7)
    - 37 * bell((a - 150) / 86) * bell((y - 555) / 70)
    + 13 * bell((a - 185) / 34) * bell((y - 687) / 68)
    + 18 * bell((a - 130) / 36) * bell((y - 703) / 43)
    + 6 * bell((a - 94 - (y - 620) * .78) / 12) * bell((y - 657) / 49);
  const roundness = 2 + .44 * fade(247, 393, y) * (1 - fade(737, 893, y));
  return s.mid - (s.mid - s.front) * Math.sqrt(1 - u ** roundness) + mask * relief;
}

// Append just the new head to a copy of the dressed body. It shares the
// suit's skinning pass, shadows, motion, depth and atmosphere. The original
// geometry remains available immediately for the hood or for a rescue.
export function championGeometry(kit, bones) {
  const { THREE } = kit;
  const pos = [], uv = [], look = [], weights = [], indices = [], joints = [];
  const vertex = (x, y, side, blend, part = 11, ao = 1, head = 1) => {
    pos.push(x * .00025, 1.675 - (y - 462) * .00025, (1230 - side) * .00025);
    uv.push(blend, y);
    look.push(part, ao);
    joints.push(bones.head, bones.neck, 0, 0);
    weights.push(head, 1 - head, 0, 0);
  };
  const ring = (count, first, reverse = false) => {
    if (first) return;
    const k = pos.length / 3 - count;
    for (let i = 0; i < count; i++) {
      const a = k + i, b = k + (i + 1) % count;
      if (reverse) indices.push(a - count, b - count, a, a, b - count, b);
      else indices.push(a - count, a, b - count, a, b, b - count);
    }
  };
  const rows = [-38];
  for (let y = -32; y < 927; y += y >= 408 && y <= 800 ? 6 : 11) rows.push(y);
  rows.push(927);
  for (const y of rows) {
    const s = section(y);
    for (let i = 0; i < 128; i++) {
      const t = (i < 96 ? i / 96 : 1 + (i - 96) / 32) * Math.PI - Math.PI / 2;
      const x = s.width * Math.sin(t), z = profile(s, x, y, i >= 96);
      const side = fade(.72, .96, Math.abs(x / s.width));
      vertex(x, y, z, i >= 96 ? 1 : side);
    }
    ring(128, y === -38);
  }
  // The lower neck follows the neck joint down smoothly into the suit collar.
  for (let j = 0; j <= 22; j++) {
    const y = 590 + j * 31.5, k = fade(710, 960, y), r = 191 + 20 * k + 34 * fade(1010, 1280, y);
    for (let i = 0; i < 48; i++) {
      const t = Math.PI * i / 24;
      vertex(Math.sin(t) * r, y, 1313 - Math.cos(t) * (209 + 25 * k + 18 * fade(1030, 1280, y)), 1, 12, .88 - .36 * fade(980, 1260, y), 1 - fade(765, 1140, y));
    }
    ring(48, j === 0);
  }
  // An inclined helix, concha and lobe on each side, tucked under the hair.
  for (const sign of [-1, 1]) {
    for (let j = 0; j <= 23; j++) {
      const t = (j / 23 - .5) * 3.13, y = 547 + 106 * Math.sin(t), r = Math.cos(t);
      for (let i = 0; i < 28; i++) {
        const a = i / 28 * 2 * Math.PI;
        const d = r * Math.sin(a), z = 1383 + 73 * d - (y - 547) * .15;
        const helix = 1 - .54 * bell(d / .52) * bell((y - 535) / 60);
        vertex(sign * (271 + 27 * d + 42 * Math.cos(a) * r * helix - (y - 547) * .08), y, z, .82, 13, .93);
      }
      ring(28, j === 0, sign < 0);
    }
  }
  // Tufts rise from the hairline and curl over the temple, plus layered crown,
  // temple, occipital and nape locks so the silhouette holds from all 360 degrees.
  let seed = 42;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  const addTuft = (p0, p1, p2, p3, width, steps = 10) => {
    const curve = new THREE.CubicBezierCurve3(
      new THREE.Vector3(...p0), new THREE.Vector3(...p1),
      new THREE.Vector3(...p2), new THREE.Vector3(...p3),
    );
    const frames = curve.computeFrenetFrames(steps, false);
    for (let j = 0; j <= steps; j++) {
      const p = curve.getPointAt(j / steps), radius = width * (.08 + .92 * Math.sin(Math.PI * (j / steps) ** .88));
      for (let i = 0; i < 5; i++) {
        const t = Math.PI * i * .4;
        const q = p.clone().addScaledVector(frames.normals[j], radius * Math.sin(t) * .48).addScaledVector(frames.binormals[j], radius * Math.cos(t));
        vertex(q.x, q.y, q.z, random() * .15, 14, .88 + .12 * Math.cos(t));
      }
      ring(5, j === 0);
    }
  };
  // Front & top signature windswept locks
  for (let n = 0; n < 92; n++) {
    const f = random() * 2 - 1, x = f * 283, y = 144 + f * f * 79 + random() * 32;
    const lock = n < 38, width = lock ? 7 + random() * 18 : 2.0 + random() * 3.0;
    const ny = (lock ? 143 : 94) + random() * 65, sweep = 81 + random() * 112;
    const flip = f > .46 ? -1 : 1;
    const start = profile(section(y), x, y, false);
    addTuft(
      [x, y, start + 70],
      [x - flip * sweep * .56, y + 134 * random() - 43, start - 117],
      [x + flip * sweep * .57, y - ny - 132, 890 + 118 * f * f],
      [x + flip * sweep, y - ny * .63, 1224],
      width, 11
    );
  }
  // Full rear, occipital, side and tapered nape coverage so rear/3-4 views look lush and seamless
  for (let n = 0; n < 78; n++) {
    const u = (random() * 2 - 1) * 0.94;
    const rowT = random();
    const yStart = 20 + rowT * 390; // crown down to mid-occipital
    const yEnd = Math.min(725, yStart + 180 + random() * 170);
    const s0 = section(Math.max(-10, yStart));
    const s1 = section(Math.min(900, yEnd));
    const x0 = u * s0.width * 0.95;
    const x1 = (u * 0.86 + (random() - 0.5) * 0.14) * s1.width * 0.90;
    const z0 = profile(s0, x0, Math.max(-10, yStart), true);
    const z1 = profile(s1, x1, Math.min(900, yEnd), true);
    const loft = 24 + random() * 32;
    const width = 16 + random() * 20;
    addTuft(
      [x0, yStart, z0 - 8],
      [x0 + (x1 - x0) * 0.3, yStart + (yEnd - yStart) * 0.32, Math.max(z0, z1) + loft],
      [x0 + (x1 - x0) * 0.72, yStart + (yEnd - yStart) * 0.68, Math.max(z0, z1) + loft * 0.65],
      [x1, yEnd, z1 + 4],
      width, 8
    );
  }
  return replaceHead(kit, { pos, indices, uv, look, weights, joints });
}
