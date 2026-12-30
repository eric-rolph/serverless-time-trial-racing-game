// CPU check of people-near.js, independent of any rig target.
// The sleeve fit blends the elbow into the torso up to arm=1.55.
// Start at that boundary so the test includes the cuff, hand and all
// fingers and can skin them exactly with the two supplied arm frames.
const saturate = a => Math.max(0, Math.min(1, a));
const ease = a => a * a * (3 - 2 * a);

export function handPoints(mesh, body, right = true, level = 0) {
  const range = mesh.ranges[body * 3 + level], hand = right ? 6 : 4;
  const part = mesh.idx.subarray(range.start, range.start + range.count);
  const base = body * (mesh.frames.length / mesh.bodies.length) + hand * 12;
  const pts = [];
  for (const v of new Set(part)) {
    const j = v * 4, arm = mesh.ex[j + 1] / 80;
    if (mesh.ex[j] !== 0 || mesh.bone[j] !== hand || arm < 1.55) continue;
    const q = [0, 1, 2].map(k => 2 * mesh.pos[j + k] / 32767);
    const bind = off => [0, 1, 2].map(k => {
      const i = off + 4 * k;
      return mesh.frames[i] * q[0] + mesh.frames[i + 1] * q[1] + mesh.frames[i + 2] * q[2] + mesh.frames[i + 3];
    });
    // nearVertex rejects weights below 0.004 before normalising.
    const xyz = bind(base), blend = mesh.wt[j + 1] > 1 ? mesh.wt[j + 1] / 255 : 0;
    if (blend && (mesh.bone[j + 1] !== hand - 1 || mesh.wt[j] + mesh.wt[j + 1] !== 255)) throw Error("Unexpected hand weights");
    pts.push({
      vertex: v, x: xyz[0], y: xyz[1], z: xyz[2], blend, upper: blend ? bind(base - 12) : null,
      curl: ease(saturate((arm - 2.2) / 0.74)), turn: ease(saturate((arm - 1.27) / 0.86)),
      cuff: ease(saturate((arm - 1.91) / 0.29)),
    });
  }
  const included = new Set(pts.map(p => p.vertex)), edges = [];
  for (let i = 0; i < part.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = part[i + k], b = part[i + (k + 1) % 3];
      if (included.has(a) && included.has(b)) edges.push([a, b]);
    }
  }
  return { body: mesh.bodies[body], level, range, right, pts, edges };
}

// Bending around the cylinder and opposing the thumb for a drink.
function grip(p, body, dir, scale, curl, turn) {
  const y = p.y + (body === "heavy" ? 0.045 : body === "dress" ? 0.010 : 0);
  const x = dir * p.x + (body === "dress" ? 0.022 : body === "jacket" ? 0.010 : 0);
  const slope = x + 0.62 * p.z - 0.84 * Math.max(0, -y - 0.366);
  const thumb = ease(saturate((p.z - 0.007) / 0.007)) * ease(saturate((slope - 0.042) / 0.006));
  const open = 1 - ease(saturate((curl - 0.15) / 0.69));
  const turnAt = Math.max(-0.45, (-y - 0.305) * 13.7);
  const angle = (turnAt - 0.33 * Math.max(0, turnAt - 1.03)) * (1 - 0.35 * open);
  const radius = 0.042 + (0.041 - x) * 0.56;
  const u = x - 0.020, v = y + 0.299;
  const tx = -0.0615 - 0.014 * open + 0.20 * u - 0.692 * v, ty = 0.031 + 0.692 * u + 0.20 * v;
  const w = thumb * ease(saturate((-y - 0.3) / 0.07));
  const palm = body === "heavy" ? 0.277 : 0.290;
  const root = ease(saturate((p.z - 0.004) / 0.019))
    * ease(saturate((-y - palm) / (0.325 - palm))) * (1 - ease(saturate((-y - 0.332) / 0.043)));
  const curve = body === "woman" ? 0.68 : body === "dress" ? 0.64 : 0.57;
  const theta = (1 - w) * angle + w * Math.atan2(-ty, -tx) - root * (curve - 0.25 * w);
  const r = (1 - w) * radius + w * Math.hypot(tx, ty) + 0.008 * root;
  const dx = -Math.cos(theta), dy = -Math.sin(theta);
  const pad = r + 0.66 * Math.max(0, 0.039 - r);
  const lift = 0.042 + 0.004 * ease(saturate((p.z - 0.007) / 0.024));
  const press = (pad + 0.62 * Math.max(0, lift - pad) * (0.7 + 0.3 * thumb) + 0.0016 * thumb + 0.014 * open) / scale;
  const amount = ease(saturate((-p.y - 0.247) / 0.061)) * Math.max(1 - open, ease(saturate(turn / 0.18)));
  return { x: dir * (0.0775 * (0.58 / scale + 0.42) + dx * press), y: -0.331 + dy * press, thumb, amount };
}

const trayFit = { man: -0.010, woman: -0.004, child: -0.008, heavy: -0.010, elder: -0.004, jacket: 0.001, dress: 0.019 };
const cupFit = { dress: 0.013, man: -0.007 };

// Forearm has 12 numbers (three basis columns followed by the elbow).
// For a palm frame at crowd-life's hand, use fromElbow = 0.29.
// Visit points relative to base (the prop centre by default).
export function skinHand(hand, {
  forearm, fromElbow = 0, elbow, base, curl = 0, roll = 0, bend = 0, girth = 0, palmUp = false,
}, visit) {
  const { body, right, pts } = hand, side = right ? -1 : 1;
  const fit = palmUp ? trayFit[body] : (cupFit[body] ?? -0.003) * ease(saturate(Math.hypot(roll, bend) / 0.12));
  const knuckleX = -0.018 * side, knuckleY = body === "heavy" ? -0.362 : -0.317;
  const width = 1 + girth * 0.30, f = forearm;
  const scale = Math.hypot(f[0], f[1], f[2]);
  const ce = Math.cos(elbow), se = Math.sin(elbow);
  for (const p of pts) {
    const sn = side * curl * p.curl, cs = Math.sqrt(Math.max(0, 1 - sn * sn));
    let px = p.x * width - knuckleX, py = p.y - knuckleY;
    if (curl > 0.88 && !roll && !bend && !palmUp) {
      const jx = -0.010 * side, jy = -0.058;
      const fold = side * 1.50 * ease(saturate((curl - 0.88) / 0.095)) * ease(saturate((jy - py + 0.014) / 0.037));
      const x = px - jx, y = py - jy, c = Math.cos(fold), s = Math.sin(fold);
      px = jx + c * x + s * y;
      py = jy - s * x + c * y;
    }
    let x = knuckleX + cs * px + sn * py - side * fit * p.cuff;
    let y = knuckleY - sn * px + cs * py + 0.241;
    let thumb = 0;
    if (!palmUp && p.cuff && (roll || bend)) {
      const q = grip(p, body, -side, scale, curl, Math.hypot(roll, bend));
      x += q.amount * (q.x - x);
      y += q.amount * (q.y + 0.241 - y);
      thumb = q.thumb;
    }
    const z = p.z * width, a = roll * p.turn, b = bend * p.cuff;
    const x1 = palmUp ? x * Math.cos(b) - y * Math.sin(b) : x;
    const v = y * Math.cos(b) + (palmUp ? x : -z) * Math.sin(b) - 0.241 + fromElbow;
    const z1 = palmUp ? z : y * Math.sin(b) + z * Math.cos(b);
    let u = x1 * Math.cos(a) + z1 * Math.sin(a), w = z1 * Math.cos(a) - x1 * Math.sin(a), t = v;
    if (p.blend) {
      // Inverse elbow rotation takes the bind point on the upper arm
      // back into the forearm frame. The upper arm is 280 mm long.
      const [ax, ay, az] = p.upper;
      u += p.blend * (ax * width - u);
      t += p.blend * ((ay + 0.28) * ce - az * width * se + fromElbow - v);
      w += p.blend * ((ay + 0.28) * se + az * width * ce - w);
    }
    const dx = f[9] + f[0] * u + f[3] * t + f[6] * w - base[0];
    const dy = f[10] + f[1] * u + f[4] * t + f[7] * w - base[1];
    const dz = f[11] + f[2] * u + f[5] * t + f[8] * w - base[2];
    visit(dx, dy, dz, p, thumb);
  }
}

// The cup begins at base. Its axis has unit length toward the lid.
export function cupContact(hand, transform) {
  const { axis, wrap = false } = transform;
  let gap = Infinity, thumbGap = Infinity, contact = 0, pierced = 0, opposition = 0;
  const thumb = [], fingers = [];
  const points = new Map();
  const measure = (dx, dy, dz, bind, weight) => {
    const h = axis[0] * dx + axis[1] * dy + axis[2] * dz;
    // The folded sleeve covers 90–120 mm. Include its flared lip.
    const sleeve = h < 0.09 ? 0.030 + 0.011 * saturate(h / 0.102) : h < 0.12 ? 0.044 : 0.043;
    const radius = wrap ? sleeve : h >= 0.128 ? 0.044 : 0.033 + 0.009 * saturate(h / 0.13);
    const radial = Math.hypot(dx - axis[0] * h, dy - axis[1] * h, dz - axis[2] * h);
    const distance = Math.max(-h, h - (wrap ? 0.17 : 0.14), radial - radius);
    if (!bind) return distance;
    points.set(bind.vertex, [dx, dy, dz, weight]);
    gap = Math.min(gap, distance);
    if (weight > 0.9) thumbGap = Math.min(thumbGap, distance);
    if (Math.abs(distance) < 0.010) {
      contact++;
      const cluster = weight > 0.9 ? thumb : bind.curl > 0.84 ? fingers : null;
      if (cluster) cluster.push([(dx - axis[0] * h) / radial, (dy - axis[1] * h) / radial, (dz - axis[2] * h) / radial]);
    }
    if (distance < -0.007) pierced++;
  };
  skinHand(hand, transform, measure);
  // A web edge can bridge the paper rim even when both end points
  // stay clear. Sample the edge after skinning both endpoints.
  let webGap = Infinity;
  for (const [a, b] of hand.edges) {
    const p = points.get(a), q = points.get(b);
    if (p[3] + q[3] < 0.9) continue;
    for (let t = 0.25; t <= 0.75; t += 0.25) {
      const d = measure(p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2]));
      webGap = Math.min(webGap, d);
    }
  }
  for (const a of thumb) for (const b of fingers) {
    const cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    opposition = Math.max(opposition, Math.acos(Math.max(-1, Math.min(1, cos))));
  }
  return { gap, thumbGap, webGap, contact, pierced, opposition, vertices: hand.pts.length };
}

// In each 256 by 336 face, the lips lie around pixel (128,252).
// The shader flips face v then unpacks the middle half of UV.w.
// Find the triangle at the corresponding spot on the head and use its
// barycentric coordinates for the actual surface in the head frame.
export function lipPoint(mesh, body, level = 0) {
  const { start, count } = mesh.ranges[body * 3 + level];
  const base = body * (mesh.frames.length / mesh.bodies.length) + 24;
  for (let i = start; i < start + count; i += 3) {
    const ids = [0, 1, 2].map(j => mesh.idx[i + j] * 4);
    if (ids.some(j => mesh.ex[j] !== 0 || mesh.bone[j] !== 2)) continue;
    const [a, b, c] = ids.map(j => [mesh.uv[j + 2] / 65535 - 0.5, mesh.uv[j + 3] / 65535 - 0.375]);
    const cross = (p, q) => p[0] * q[1] - p[1] * q[0];
    const w = [cross(b, c), cross(c, a), cross(a, b)], t = w[0] + w[1] + w[2];
    if (!t || w.some(x => x / t < 0)) continue;
    const p = [0, 1, 2].map(k => ids.reduce((s, j, n) => s + 2 * mesh.pos[j + k] / 32767 * w[n] / t, 0));
    const pos = [0, 1, 2].map(k => {
      const i = base + 4 * k;
      return mesh.frames[i] * p[0] + mesh.frames[i + 1] * p[1] + mesh.frames[i + 2] * p[2] + mesh.frames[i + 3];
    });
    if (pos[2] > 0.05) return pos;
  }
}
