// Work places of the people who run a race: marshal platforms, camera towers, generators, closed gates.
// All of it stands behind the fence, where no car can come, so nothing here has a body for the physics.
import * as THREE from "../vendor/three.module.js";

const ZINC = { metal: 1 }, PAINT = { metal: 0 };
const STEEL = 0xf2f3f2, PLATE = 0xcfd2d1, WHITE = 0xffffff, BLACK = 0x24272a;
const ORANGE = 0xd9611c, NAVY = 0x2a3442;
const hash = (a, b = 0) => { const x = Math.sin(a * 91.17 + b * 37.71 + 2.3) * 24634.6345; return x - Math.floor(x); };

/** Cells of the plate picture: 8 across, 4 down. Turns 1-20, then posts 1-8, then the four of `EXTRA`. */
export const PLATE_CELLS = { cols: 8, rows: 4, turns: 20, posts: 8 };
const EXTRA = ["TV", "EXIT", "GATE", "SOS"];

/** Draws the plates: numbers on enamelled sheet, with bolts and a little rust under them. */
export function paintPlates(g, w, h) {
  const { cols, rows, turns, posts } = PLATE_CELLS, cw = w / cols, ch = h / rows;
  for (let i = 0; i < cols * rows; i++) {
    const x = (i % cols) * cw, y = Math.floor(i / cols) * ch, turn = i < turns, post = !turn && i < turns + posts;
    g.fillStyle = turn ? "#f2f1ec" : post ? "#e8b21a" : "#1f6b45"; g.fillRect(x, y, cw, ch);
    g.fillStyle = turn ? "#1b1d20" : post ? "#1b1d20" : "#f2f1ec";
    if (turn) { g.fillRect(x + cw * 0.05, y + ch * 0.05, cw * 0.90, ch * 0.90); g.fillStyle = "#f2f1ec"; }
    const text = turn ? String(i + 1) : post ? `P${i - turns + 1}` : EXTRA[i - turns - posts];
    g.font = `800 ${Math.round(ch * (text.length > 2 ? 0.36 : 0.62))}px Arial, sans-serif`;
    g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.fillText(text, x + cw * 0.5, y + ch * (text.length > 2 ? 0.63 : 0.72));
    for (const [bx, by] of [[0.1, 0.12], [0.9, 0.12], [0.1, 0.88], [0.9, 0.88]]) {
      const run = g.createLinearGradient(0, y + by * ch, 0, y + by * ch + ch * 0.2);
      run.addColorStop(0, "rgba(96,52,24,0.5)"); run.addColorStop(1, "rgba(96,52,24,0)");
      g.fillStyle = run; g.fillRect(x + bx * cw - cw * 0.014, y + by * ch, cw * 0.028, ch * 0.2);
      g.fillStyle = "#8b8f90"; g.beginPath(); g.arc(x + bx * cw, y + by * ch, cw * 0.025, 0, 7); g.fill();
    }
  }
}
/** Corner uv of one plate. */
export function plateUv(i) {
  const { cols, rows } = PLATE_CELLS, c = i % cols, r = Math.floor(i / cols), e = 0.004;
  return [c / cols + e, 1 - (r + 1) / rows + e, (c + 1) / cols - e, 1 - r / rows - e];
}

/** A plate that faces the road, on two posts. */
function plateSign(vb, fr, x, y, z, size, cell) {
  const h = size * 0.5;
  vb.quad("plate", fr, [x + h, y - h, z], [x - h, y - h, z], [x - h, y + h, z], [x + h, y + h, z], WHITE, { rect: plateUv(cell) });
  vb.box("fine", fr, x, y, z + 0.025, size, size, 0.03, 0x9a9e9f, { faces: "xXyYz", ...ZINC });
}

/** Somebody at work. pose: 0 arms down, 1 both hands at chest height in front, 2 one arm up. Looks along `look` (radians, 0 = to the road). */
function person(vb, fr, x, y, z, look, pose, { top = ORANGE, legs = top, cap = 0xe9e7e0, sit = false } = {}) {
  const fx = -Math.sin(look), fz = -Math.cos(look), sx = -fz, sz = fx;
  const at = (side, up, ahead) => [x + sx * side + fx * ahead, y + up, z + sz * side + fz * ahead];
  const limb = (a, b, r, hex) => vb.bar("fine", fr, ...a, ...b, r, hex, { sides: 6, ...PAINT });
  const body = (rings, hex, sides = 8) => vb.tube("fine", fr, rings.map(([side, up, ahead, rx, rz]) => [...at(side, up, ahead), rx, rz]), hex, { sides, yaw: look });
  const hip = sit ? 0.50 : 0.92;
  for (const s of [-1, 1]) {
    if (sit) { limb(at(s * 0.10, hip, 0.02), at(s * 0.13, hip + 0.02, 0.42), 0.08, legs); limb(at(s * 0.13, hip + 0.02, 0.42), at(s * 0.13, 0.06, 0.46), 0.06, legs); }
    else { const put = s * (0.09 + 0.05 * hash(x, s)); body([[put, 0.05, 0.02, 0.062, 0.066], [put, 0.45, 0.03, 0.064, 0.074], [s * 0.095, hip + 0.02, 0, 0.092, 0.10]], legs, 6); }
    const fx0 = sit ? 0.44 : 0.05;
    vb.box("fine", fr, ...at(s * 0.12, 0.045, fx0 + 0.04), 0.10, 0.09, 0.27, 0x1f2124, { yaw: look, ...PAINT });
  }
  body([[0, hip - 0.04, 0, 0.165, 0.12], [0, hip + 0.12, 0, 0.155, 0.115], [0, hip + 0.36, 0.01, 0.185, 0.125], [0, hip + 0.52, 0, 0.175, 0.10], [0, hip + 0.59, 0, 0.07, 0.06]], top);
  for (const h of [0.16, 0.30]) body([[0, hip + h, 0.003, 0.172 + (h - 0.16) * 0.12, 0.124], [0, hip + h + 0.05, 0.003, 0.176 + (h - 0.16) * 0.12, 0.128]], 0xd4d8d6);
  for (const s of [-1, 1]) {
    const shoulder = at(s * 0.19, hip + 0.50, 0), up = pose === 2 && s > 0, front = pose === 1 || up;
    const elbow = at(s * 0.27, hip + (up ? 0.60 : 0.24), front ? 0.16 : -0.02), hand = at(s * (pose === 1 ? 0.09 : 0.27), hip + (up ? 0.93 : pose === 1 ? 0.38 : 0.0), front ? 0.40 : 0.06);
    limb(shoulder, elbow, 0.052, top); limb(elbow, hand, 0.042, top);
    vb.tube("fine", fr, [[hand[0], hand[1] - 0.05, hand[2], 0.028, 0.03], [hand[0], hand[1] + 0.05, hand[2], 0.036, 0.036]], 0xc79a7b, { sides: 5 });
  }
  body([[0, hip + 0.55, -0.005, 0.052, 0.054], [0, hip + 0.63, 0.005, 0.050, 0.054], [0, hip + 0.645, 0.03, 0.046, 0.066], [0, hip + 0.72, 0.022, 0.071, 0.092], [0, hip + 0.80, 0.01, 0.073, 0.093]], 0xc99a7c);
  body([[0, hip + 0.785, 0, 0.082, 0.104], [0, hip + 0.85, 0, 0.076, 0.096], [0, hip + 0.89, 0, 0.034, 0.044]], cap);
  vb.box("fine", fr, ...at(0, hip + 0.795, 0.13), 0.14, 0.016, 0.10, cap, { yaw: look, ...PAINT });
}

/** Smooth round body through rings [x, y, z, rx, rz], closed at both ends. */
function loft(rings, sides = 9) {
  const pos = [], nor = [], idx = [], last = rings.length - 1;
  rings.forEach(([x, y, z, rx, rz], k) => {
    const a = rings[Math.max(0, k - 1)], b = rings[Math.min(last, k + 1)], l = Math.hypot(b[1] - a[1], a[3] - b[3]) || 1, ny = (a[3] - b[3]) / l, side = Math.abs(b[1] - a[1]) / l;
    for (let i = 0; i < sides; i++) {
      const t = (i / sides) * Math.PI * 2, u = Math.cos(t), v = Math.sin(t), m = Math.hypot(u * rz, v * rx) || 1;
      pos.push(x + u * rx, y, z + v * rz); nor.push(((u * rz) / m) * side, ny, ((v * rx) / m) * side);
    }
  });
  for (let k = 0; k < last; k++) for (let i = 0; i < sides; i++) { const j = (i + 1) % sides, p = k * sides, q = p + sides; idx.push(p + i, q + i, p + j, p + j, q + i, q + j); }
  for (let i = 1; i < sides - 1; i++) idx.push(0, i, i + 1, last * sides, last * sides + i + 1, last * sides + i);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}
/**
 * The marshal with the flag, looking along -z, the waving arm at x < 0. Calls part(geometry, colour, role) for every
 * piece: role 0 = legs, 1 = body, 2 = what turns about the right shoulder at (-0.22, 1.42, 0). 1.80 m tall.
 */
export function flagMarshal(part) {
  const suit = 0xd9571c, fold = 0xc64e18, silver = 0xccd1cf, skin = 0xc99a7c, glove = 0x2a2c2e, boots = 0x1f2021;
  const sleeve = (a, b, r0, r1, hex, role) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d), g = loft([[0, 0, 0, r0 * 0.7, r0 * 0.7], [0, 0.03, 0, r0, r0], [0, l * 0.55, 0, (r0 + r1) * 0.51, (r0 + r1) * 0.51], [0, l - 0.02, 0, r1, r1], [0, l, 0, r1 * 0.75, r1 * 0.75]], 7);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...d).divideScalar(l))).translate(...a);
    part(g, hex, role);
  };
  for (const s of [-1, 1]) {
    part(loft([[s * 0.132, 0.010, -0.060, 0.050, 0.128], [s * 0.132, 0.050, -0.060, 0.053, 0.130], [s * 0.127, 0.10, -0.02, 0.054, 0.085], [s * 0.122, 0.17, 0.005, 0.058, 0.066]], 9), boots, 0);
    part(loft([[s * 0.123, 0.085, 0.006, 0.076, 0.086], [s * 0.122, 0.12, 0.004, 0.084, 0.094], [s * 0.120, 0.30, 0.010, 0.077, 0.090], [s * 0.115, 0.50, -0.008, 0.083, 0.092], [s * 0.106, 0.72, -0.004, 0.101, 0.112], [s * 0.094, 0.93, 0.004, 0.108, 0.128]], 9), fold, 0);
    part(loft([[s * 0.1205, 0.27, 0.009, 0.083, 0.095], [s * 0.1195, 0.32, 0.008, 0.082, 0.095]], 9), silver, 0);
  }
  part(loft([[0, 0.84, 0.004, 0.150, 0.112], [0, 0.91, 0.004, 0.202, 0.142], [0, 0.99, 0, 0.194, 0.138]], 12), fold, 0);
  part(loft([[0, 0.95, 0, 0.204, 0.146], [0, 1.00, 0, 0.194, 0.138], [0, 1.16, -0.006, 0.200, 0.140], [0, 1.31, -0.006, 0.216, 0.146], [0, 1.405, -0.002, 0.214, 0.130], [0, 1.455, 0.002, 0.172, 0.104], [0, 1.490, 0.004, 0.104, 0.082], [0, 1.530, 0.004, 0.074, 0.074]], 13), suit, 1);
  for (const [y, w] of [[1.09, 0.200], [1.26, 0.214]]) part(loft([[0, y, -0.005, w, 0.146], [0, y + 0.05, -0.005, w + 0.003, 0.149]], 13), silver, 1);
  // The other arm holds the radio at the belt
  sleeve([0.175, 1.415, 0], [0.285, 1.17, 0.01], 0.074, 0.060, suit, 1);
  sleeve([0.283, 1.19, 0.01], [0.205, 1.02, -0.19], 0.060, 0.048, suit, 1);
  part(loft([[0.200, 0.965, -0.215, 0.030, 0.036], [0.200, 1.02, -0.220, 0.042, 0.046], [0.202, 1.065, -0.212, 0.030, 0.034]], 7), glove, 1);
  part(new THREE.BoxGeometry(0.058, 0.13, 0.034).translate(0.200, 1.085, -0.240), 0x191a1c, 1);
  part(new THREE.CylinderGeometry(0.004, 0.006, 0.10, 5).translate(0.218, 1.195, -0.240), 0x191a1c, 1);
  part(loft([[0, 1.49, 0, 0.056, 0.060], [0, 1.57, -0.006, 0.054, 0.058]], 8), skin, 1);
  part(loft([[0, 1.548, -0.040, 0.030, 0.036], [0, 1.562, -0.036, 0.052, 0.062], [0, 1.590, -0.026, 0.066, 0.082], [0, 1.640, -0.016, 0.075, 0.094], [0, 1.690, -0.010, 0.077, 0.097], [0, 1.72, -0.008, 0.076, 0.096]], 12), skin, 1);
  part(loft([[0, 1.612, -0.116, 0.011, 0.010], [0, 1.634, -0.115, 0.013, 0.014], [0, 1.668, -0.105, 0.007, 0.006]], 5), skin, 1);
  part(loft([[0, 1.690, -0.006, 0.084, 0.106], [0, 1.725, -0.004, 0.085, 0.107], [0, 1.758, 0, 0.072, 0.092], [0, 1.778, 0.002, 0.040, 0.054]], 12), 0xdedbd2, 1);
  part(loft([[0, 1.682, -0.128, 0.064, 0.056], [0, 1.690, -0.120, 0.074, 0.070], [0, 1.702, -0.108, 0.070, 0.066]], 9), 0xdedbd2, 1);
  for (const s of [-1, 1]) part(new THREE.CylinderGeometry(0.034, 0.040, 0.036, 9).rotateZ(-s * Math.PI / 2).translate(s * 0.092, 1.640, 0.004), 0xb5342a, 1);
  part(new THREE.TorusGeometry(0.094, 0.007, 4, 12, Math.PI).translate(0, 1.692, 0.004), 0x26282a, 1);
  // The arm with the flag
  sleeve([-0.175, 1.405, 0], [-0.335, 1.585, -0.15], 0.074, 0.060, suit, 2);
  sleeve([-0.326, 1.572, -0.142], [-0.38, 1.80, -0.258], 0.060, 0.048, suit, 2);
  part(loft([[-0.38, 1.79, -0.262, 0.032, 0.034], [-0.38, 1.835, -0.270, 0.042, 0.046], [-0.38, 1.88, -0.270, 0.032, 0.034]], 7), glove, 2);
  // The grip ends inside the glove, clear of the forearm as it rises.
  part(new THREE.CylinderGeometry(0.012, 0.015, 1.14, 7).translate(-0.38, 2.39, -0.27), 0xd8d2c0, 2);
}

/** Railing between corner points at deck height. */
function railing(vb, fr, pts, y, h = 1.05, kind = "fine") {
  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    vb.bar(kind, fr, x, y, z, x, y + h, z, 0.024, STEEL, { sides: 4, ...ZINC });
    if (!i) continue;
    const [xa, za] = pts[i - 1];
    for (const k of [1, 0.52, 0.1]) vb.bar(kind, fr, xa, y + h * k, za, x, y + h * k, z, k === 1 ? 0.024 : 0.018, STEEL, { sides: 4, ...ZINC });
  }
}

/** Raised platform of a marshal post: checker plate on bolted angle, flags in a rack, radio, chair, extinguishers. */
export function marshalPlatform(vb, fr, ground, n) {
  const w = 2.9, d = 1.9, hi = Math.max(ground(fr, -w / 2, -d / 2), ground(fr, w / 2, -d / 2), ground(fr, 0, 0)), y = hi + 0.95, flip = hash(n) < 0.5 ? 1 : -1;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * (w / 2 - 0.08), z = sz * (d / 2 - 0.08), g = ground(fr, x, z);
    vb.box("steel", fr, x, (g + y) / 2 - 0.05, z, 0.08, y - g - 0.05, 0.08, STEEL, { faces: "xXzZ", ...ZINC });
    vb.box("concrete", fr, x, g + 0.02, z, 0.42, 0.28, 0.42, WHITE, { faces: "xXyzZ" });
    vb.bar("fine", fr, x, g + 0.2, z, x - sx * 1.1, y - 0.1, z, 0.02, STEEL, { sides: 4, ...ZINC });
  }
  for (const z of [-d / 2 + 0.05, d / 2 - 0.05]) vb.box("steel", fr, 0, y - 0.1, z, w, 0.13, 0.05, STEEL, ZINC);
  for (const x of [-w / 2 + 0.03, 0, w / 2 - 0.03]) vb.box("fine", fr, x, y - 0.1, 0, 0.05, 0.12, d, STEEL, { faces: "xXY", ...ZINC });
  vb.box("steel", fr, 0, y - 0.02, 0, w + 0.04, 0.035, d + 0.04, PLATE, { faces: "xXyYzZ", ...ZINC });
  const e = w / 2 - 0.03, f = d / 2 - 0.03, gate = flip * e;
  railing(vb, fr, [[gate, -f], [0, -f], [-gate, -f], [-gate, f], [0, f], [gate, f]], y);
  // Steps on the open side
  const g0 = ground(fr, gate + flip * 1.0, 0.1), steps = Math.max(3, Math.round((y - g0) / 0.24));
  for (const z of [-0.42, 0.52]) vb.bar("fine", fr, gate, y - 0.06, z, gate + flip * 1.0, g0, z, 0.035, STEEL, { sides: 4, ...ZINC });
  for (let i = 1; i < steps; i++) vb.box("fine", fr, gate + flip * (i / steps), y - ((y - g0) * i) / steps, 0.05, 0.24, 0.03, 0.92, PLATE, ZINC);
  // Flags: their poles lean in a rack along the front, the cloth hangs
  const rx = -flip * 0.55, colours = [0xe2b714, 0x2c8a4d, 0xc22a26, 0xeeeeea, 0x2f5fae, 0xe2b714];
  vb.box("fine", fr, rx, y + 0.18, -f + 0.16, 1.2, 0.36, 0.22, 0x5b6064, PAINT);
  colours.forEach((hex, i) => {
    const x = rx - 0.48 + i * 0.19, lean = (hash(n, i) - 0.5) * 0.16, tz = -f + 0.30 + hash(i, n) * 0.08, top = y + 1.52 + hash(n, i + 7) * 0.12;
    vb.bar("fine", fr, x, y + 0.06, -f + 0.16, x + lean, top, tz, 0.013, 0xe6e2d6, { sides: 4, ...PAINT });
    // A square of cloth gathered on its pole: three folds
    for (let k = 0; k < 3; k++) {
      const u0 = k * 0.055, u1 = u0 + 0.075, s = k % 2 ? 1 : -1;
      vb.quad("fine", fr, [x + lean + u0, top - 0.66 - k * 0.03, tz + s * 0.03], [x + lean + u1, top - 0.70 - k * 0.03, tz - s * 0.03], [x + lean + u1 * 0.6, top - 0.03, tz - s * 0.012], [x + lean + u0 * 0.6, top - 0.03, tz + s * 0.012], hex, { both: true, shade: 0.82 + 0.1 * k });
    }
  });
  // Folding chair, equipment case, radio on a stool, broom, extinguishers
  const cx = flip * 0.75;
  vb.box("fine", fr, cx, y + 0.44, 0.45, 0.46, 0.03, 0.42, 0x2f5a8a, PAINT);
  vb.box("fine", fr, cx, y + 0.72, 0.68, 0.46, 0.42, 0.03, 0x2f5a8a, { tilt: 0.2, ...PAINT });
  for (const sx of [-0.21, 0.21]) for (const [za, zb] of [[0.26, 0.64], [0.64, 0.26]]) vb.bar("fine", fr, cx + sx, y, za, cx + sx, y + 0.45, zb, 0.012, STEEL, { sides: 4, ...ZINC });
  vb.box("fine", fr, -flip * 1.0, y + 0.2, 0.55, 0.72, 0.38, 0.44, 0x33383c, { yaw: 0.1, ao: [0.7, 1], ...PAINT });
  vb.box("fine", fr, -flip * 1.0, y + 0.41, 0.55, 0.74, 0.05, 0.46, 0xc9a227, { yaw: 0.1, ...PAINT });
  vb.box("fine", fr, -flip * 0.15, y + 0.25, 0.65, 0.3, 0.5, 0.3, 0x7d6a4e, PAINT);
  vb.box("fine", fr, -flip * 0.15, y + 0.58, 0.65, 0.2, 0.16, 0.12, BLACK, PAINT);
  vb.bar("fine", fr, -flip * 0.08, y + 0.62, 0.65, -flip * 0.08, y + 0.98, 0.67, 0.006, BLACK, { sides: 3, ...PAINT });
  const bx = -gate + flip * -0.12;
  vb.bar("fine", fr, bx, ground(fr, bx, 0.4) + 0.05, 0.75, bx + flip * 0.1, y + 0.8, 0.35, 0.014, 0xb89a68, { sides: 4, ...PAINT });
  for (let i = 0; i < 3; i++) {
    const x = -flip * (0.2 + i * 0.26), z = d / 2 + 0.26, g = ground(fr, x, z);
    vb.bar("fine", fr, x, g, z, x, g + 0.52, z, 0.085, 0xb5261f, { sides: 7, ...PAINT });
    vb.box("fine", fr, x, g + 0.58, z, 0.05, 0.12, 0.12, BLACK, PAINT);
  }
  // A sheet against rain on two of three
  if (hash(n, 3) < 0.66) {
    for (const x of [-e, e]) { vb.bar("steel", fr, x, y, f, x, y + 2.3, f, 0.026, STEEL, { sides: 4, ...ZINC }); vb.bar("steel", fr, x, y + 1, -f, x, y + 2.52, -f, 0.026, STEEL, { sides: 4, ...ZINC }); }
    vb.box("steel", fr, 0, y + 2.45, 0, w + 0.5, 0.04, d + 0.6, 0xe7e6df, { tilt: -0.12, ribs: true, ao: [0.8, 1], ...PAINT });
  }
  plateSign(vb, fr, -flip * 0.9, y + 0.55, -f - 0.05, 0.62, PLATE_CELLS.turns + (n % PLATE_CELLS.posts));
  person(vb, fr, flip * 0.35, y, -0.35, (hash(n, 5) - 0.5) * 1.2, 1);
  if (hash(n, 9) < 0.6) person(vb, fr, cx, y, 0.42, (hash(n, 6) - 0.5) * 0.8, 1, { sit: true });
}

/** Scaffold tower with a camera on a pan head, its operator, a sun shade and the cable down to a box. */
export function cameraTower(vb, fr, ground, n, turn) {
  const w = 2.07, d = 2.07, lift = 2.0, tall = 1 + Math.floor(hash(n, 1) * 2.4), g = (x, z) => ground(fr, x, z);
  const base = Math.max(g(-w / 2, -d / 2), g(w / 2, -d / 2), g(-w / 2, d / 2), g(w / 2, d / 2)), y = base + tall * lift + 0.25;
  const P = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
  P.forEach(([x, z], i) => {
    vb.bar("steel", fr, x, g(x, z), z, x, y + 1.05, z, 0.026, STEEL, { sides: 5, ...ZINC });
    vb.box("fine", fr, x, g(x, z) + 0.02, z, 0.3, 0.06, 0.3, 0x8f7857, PAINT);
    const [x2, z2] = P[(i + 1) % 4];
    for (let k = 0; k <= tall; k++) {
      const h = base + 0.25 + k * lift;
      vb.bar("steel", fr, x, h, z, x2, h, z2, 0.022, STEEL, { sides: 4, ...ZINC });
      if (k < tall) vb.bar("fine", fr, k % 2 ? x2 : x, h, k % 2 ? z2 : z, k % 2 ? x : x2, h + lift, k % 2 ? z : z2, 0.022, STEEL, { sides: 4, ...ZINC });
    }
    // Outriggers
    const l = Math.hypot(x, z), ox = x + (x / l) * 0.9, oz = z + (z / l) * 0.9;
    vb.bar("fine", fr, x, base + 1.6, z, ox, g(ox, oz), oz, 0.022, STEEL, { sides: 4, ...ZINC });
  });
  vb.box("steel", fr, 0, y - 0.02, 0, w, 0.05, d, 0xa08a66, { ao: [0.8, 0.95], ...PAINT });
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0]]) {
    const [xa, za] = P[a], [xb, zb] = P[b];
    for (const h of [1.03, 0.52]) vb.bar("fine", fr, xa, y + h, za, xb, y + h, zb, 0.022, STEEL, { sides: 4, ...ZINC });
    vb.quad("fine", fr, [xa, y, za], [xb, y, zb], [xb, y + 0.17, zb], [xa, y + 0.17, za], 0xd9b23c, { both: true });
  }
  if (hash(n, 4) < 0.7) { // printed cloth tied round the parapet
    for (const [a, b] of [[0, 1], [1, 2], [3, 0]]) { const [xa, za] = P[a], [xb, zb] = P[b], k = 1.03; vb.quad("steel", fr, [xb * k, y + 0.12, zb * k], [xa * k, y + 0.12, za * k], [xa * k, y + 1.0, za * k], [xb * k, y + 1.0, zb * k], turn % 2 ? 0x31506b : 0x4a5054, { both: true }); }
  }
  for (let h = base + 0.3; h < y; h += 0.3) vb.bar("fine", fr, w / 2 + 0.05, h, 0.35, w / 2 + 0.05, h, 0.75, 0.016, STEEL, { sides: 4, ...ZINC });
  for (const z of [0.35, 0.75]) vb.bar("fine", fr, w / 2 + 0.05, base, z, w / 2 + 0.05, y + 1.0, z, 0.02, STEEL, { sides: 4, ...ZINC });
  // Camera: tripod, head, body with a long lens and its hood
  const cz = -0.45;
  for (let i = 0; i < 3; i++) { const a = i * 2.094 + 0.5; vb.bar("fine", fr, Math.sin(a) * 0.42, y, cz + Math.cos(a) * 0.42, 0, y + 1.12, cz, 0.024, BLACK, { sides: 4, ...PAINT }); }
  const look = (hash(n, 2) - 0.5) * 1.3, fx = -Math.sin(look), fz = -Math.cos(look), at = (a, u) => [fx * a, y + u, cz + fz * a];
  vb.box("fine", fr, ...at(0, 1.2), 0.2, 0.16, 0.24, 0x3a3f43, { yaw: look, ...PAINT });
  vb.box("fine", fr, ...at(-0.08, 1.45), 0.26, 0.32, 0.48, 0x45494d, { yaw: look, ...PAINT });
  vb.box("fine", fr, ...at(0.48, 1.45), 0.25, 0.25, 0.68, 0xd9dad7, { yaw: look, ...PAINT });
  vb.box("fine", fr, ...at(0.9, 1.45), 0.31, 0.27, 0.18, BLACK, { yaw: look, ...PAINT });
  vb.box("fine", fr, ...at(-0.30, 1.68), 0.24, 0.16, 0.10, BLACK, { yaw: look, ...PAINT });
  for (const s of [-0.2, 0.2]) vb.bar("fine", fr, ...at(-0.2, 1.2), fx * -0.62 + fz * s, y + 1.12, cz + fz * -0.62 - fx * s, 0.014, BLACK, { sides: 4, ...PAINT });
  person(vb, fr, fx * -0.95, y, cz + fz * -0.95, look, 1, { top: NAVY, legs: 0x2c2f33, cap: 0x2c2f33 });
  if (hash(n, 5) < 0.55) { // parasol
    vb.bar("fine", fr, 0.85, y, 0.75, 0.6, y + 2.35, 0.3, 0.02, STEEL, { sides: 4, ...ZINC });
    for (let i = 0; i < 8; i++) { const a = i * 0.7854, b = a + 0.7854, r = 1.15, c = [0.58, y + 2.45, 0.26]; vb.quad("fine", fr, c, [c[0] + Math.cos(b) * r, c[1] - 0.32, c[2] + Math.sin(b) * r], [c[0] + Math.cos(a) * r, c[1] - 0.32, c[2] + Math.sin(a) * r], c, i % 2 ? 0xe6e4dc : 0x3f7394, { both: true }); }
  }
  plateSign(vb, fr, 0, y + 0.55, -d / 2 - 0.06, 0.7, PLATE_CELLS.turns + PLATE_CELLS.posts);
  // Cable down the ladder side to a cabinet, then along the ground to the generator
  const bx = w / 2 + 1.0, bg = g(bx, 0.6);
  vb.bar("fine", fr, w / 2, y + 0.1, 0.9, w / 2 + 0.05, base + 0.1, 0.92, 0.03, BLACK, { sides: 4, ...PAINT });
  vb.box("fine", fr, bx, bg + 0.55, 1.0, 0.7, 1.1, 0.5, 0xb9bdbb, { ao: [0.7, 1], ...PAINT });
  vb.box("fine", fr, bx, bg + 1.12, 1.0, 0.78, 0.05, 0.58, 0x9da1a0, PAINT);
  return { w: 3.4, d: 3.4, cable: [w / 2 + 0.05, 0.92] };
}

/** Silenced generator on its skid, with a drip tray, a fuel can and an earthing spike. */
export function generator(vb, fr, ground, n) {
  const y = Math.min(ground(fr, -1, 0), ground(fr, 1, 0)), hex = [0xd8a51c, 0xe3e4e0, 0x4f7a52][Math.floor(hash(n, 8) * 3)];
  vb.box("steel", fr, 0, y + 0.1, 0, 2.3, 0.22, 1.02, BLACK, PAINT);
  vb.box("steel", fr, 0, y + 0.78, 0, 2.2, 1.14, 0.98, hex, { ao: [0.72, 1], ...PAINT });
  for (const z of [-0.5, 0.5]) for (let i = 0; i < 7; i++) vb.box("fine", fr, -0.72 + i * 0.09, y + 0.78, z, 0.05, 0.72, 0.03, 0x3a3e41, PAINT);
  vb.box("fine", fr, 0.62, y + 0.92, -0.5, 0.5, 0.42, 0.03, 0x4a4f53, PAINT);
  vb.bar("fine", fr, 0.8, y + 1.3, 0.1, 0.8, y + 1.62, 0.1, 0.045, 0x5a5552, { sides: 6, ...PAINT });
  for (const x of [-0.6, 0.6]) vb.box("fine", fr, x, y + 1.38, 0, 0.08, 0.1, 0.3, 0x5a5f62, PAINT);
  const g = ground(fr, 1.55, 0.2);
  vb.box("fine", fr, 1.55, g + 0.2, 0.2, 0.3, 0.38, 0.18, 0xb3261e, { yaw: 0.4, ...PAINT });
  vb.box("fine", fr, 1.55, g + 0.42, 0.2, 0.08, 0.06, 0.05, 0x202326, PAINT);
}

/** Cable on the ground between two points, under a yellow ramp where people cross it. */
export function cableRun(vb, fr, ground, x0, z0, x1, z1, ramp = true) {
  const n = Math.max(2, Math.round(Math.hypot(x1 - x0, z1 - z0) / 1.4));
  let px = x0, pz = z0;
  for (let i = 1; i <= n; i++) {
    const t = i / n, s = Math.sin(t * 7.3 + x0) * 0.16 * Math.sin(t * Math.PI), x = x0 + (x1 - x0) * t + s, z = z0 + (z1 - z0) * t - s;
    for (const o of [0, 0.07]) vb.bar("fine", fr, px + o, ground(fr, px, pz) + 0.02, pz + o, x + o, ground(fr, x, z) + 0.02, z + o, 0.022, BLACK, { sides: 3, ...PAINT });
    if (ramp && i === (n >> 1)) {
      const a = Math.atan2(-(z - pz), x - px), g = ground(fr, (x + px) / 2, (z + pz) / 2);
      for (let k = -1; k <= 1; k++) { const cx = (x + px) / 2 + Math.sin(a) * k * 0.92, cz = (z + pz) / 2 + Math.cos(a) * k * 0.92; vb.box("fine", fr, cx, g + 0.03, cz, 0.62, 0.06, 0.9, BLACK, { yaw: a, ...PAINT }); vb.box("fine", fr, cx, g + 0.065, cz, 0.24, 0.02, 0.9, 0xd9ab16, { yaw: a, ...PAINT }); }
    }
    px = x; pz = z;
  }
}

/** Water filled barriers in a row, red and white in turn, a cone at each end. */
export function waterBarriers(vb, fr, ground, n) {
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 1.55, y = ground(fr, x, 0), hex = i % 2 ? 0xe9e8e3 : 0xc4342b, yaw = Math.sin(i * 2.7) * 0.05;
    vb.box("steel", fr, x, y + 0.13, 0, 1.5, 0.26, 0.42, hex, { yaw, ao: [0.6, 0.9], ...PAINT });
    vb.box("steel", fr, x, y + 0.40, 0, 1.46, 0.30, 0.26, hex, { yaw, ...PAINT });
    vb.box("steel", fr, x, y + 0.68, 0, 1.5, 0.28, 0.17, hex, { yaw, ...PAINT });
    for (const o of [-0.45, 0.45]) vb.box("fine", fr, x + o, y + 0.55, 0, 0.3, 0.16, 0.3, 0x5a2420, { faces: "zZ", yaw, ...PAINT });
  }
  for (const s of [-1, 1]) cone(vb, fr, ground, s * (n * 0.78 + 0.5), -0.4);
}
export function cone(vb, fr, ground, x, z) {
  const y = ground(fr, x, z);
  vb.box("fine", fr, x, y + 0.02, z, 0.38, 0.04, 0.38, 0x2a2c2e, PAINT);
  for (const [a, b, r, hex] of [[0.04, 0.24, 0.115, 0xdd5b1b], [0.24, 0.4, 0.085, 0xeeeeea], [0.4, 0.54, 0.055, 0xdd5b1b], [0.54, 0.7, 0.03, 0xdd5b1b]]) vb.bar("fine", fr, x, y + a, z, x, y + b, z, r, hex, { sides: 6, ...PAINT });
}

/** Free places along the outside of the fence, taken in the order they are asked for. */
export function spotFinder(track, layout) {
  const { center, S, width } = track, taken = [], spans = layout.perimeterLayout?.railSpans ?? [], cell = 12, grid = new Map();
  for (const [a, b] of spans) { const x = (a[0] + b[0]) / 2, z = (a[2] + b[2]) / 2, k = `${Math.floor(x / cell)}:${Math.floor(z / cell)}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([x, z]); }
  const fenceNear = (x, z, r) => {
    let best = r;
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of grid.get(`${cx + i}:${cz + j}`) ?? []) best = Math.min(best, Math.hypot(q[0] - x, q[1] - z));
    return best;
  };
  const trees = [];
  for (const list of [layout.conifers, layout.broads, layout.woodland, layout.woodlandBroad]) for (const t of list ?? []) trees.push(t.p ?? t);
  const solid = layout.worldColliders ?? [];
  /** A place for a thing of radius r beside track point i, on side s, `back` metres behind the fence. */
  return (i, s, r, back, reach = 26) => {
    for (let k = 0; k <= reach; k++) {
      const j = (((i + (k % 2 ? -1 : 1) * ((k + 1) >> 1) * 2) % S) + S) % S, c = center[j], n = center[(j + 1) % S], l = Math.hypot(n[0] - c[0], n[2] - c[2]) || 1;
      const ox = (-(n[2] - c[2]) / l) * s, oz = ((n[0] - c[0]) / l) * s; // away from the road
      let gap = 0;
      for (let q = width[j] * 0.5 + 2; q < width[j] * 0.5 + 14; q += 0.5) if (fenceNear(c[0] + ox * q, c[2] + oz * q, 2.7) < 2.7 && layout.distToTrackXZ(c[0] + ox * q, c[2] + oz * q) > q - 0.6) gap = q;
      if (!gap) continue;
      const x = c[0] + ox * (gap + back - 1.6), z = c[2] + oz * (gap + back - 1.6);
      if (layout.distToTrackXZ(x, z) < gap + back - 2.4 || fenceNear(x, z, r + 0.2) < r + 0.2) continue;
      if (!layout.clearOfBuildings(x, z, r) || !layout.clearOfProps(x, z, r)) continue;
      if (taken.some((t) => Math.hypot(t[0] - x, t[1] - z) < t[2] + r + 0.4) || trees.some((t) => Math.hypot(t[0] - x, t[2] - z) < r + 1.2)) continue;
      if (solid.some((q) => Math.hypot(q.pos[0] - x, q.pos[2] - z) < r + Math.min(3.5, Math.hypot(q.half[0], q.half[2])))) continue;
      const y = layout.sampleGroundHeight(x, z);
      if (!Number.isFinite(y) || Math.abs(layout.sampleGroundHeight(x + ox * r, z + oz * r) - layout.sampleGroundHeight(x - ox * r, z - oz * r)) > r * 0.9) continue;
      taken.push([x, z, r]);
      return { i: j, side: s, x, y, z, fr: { o: [x, y, z], r: [oz, -ox], f: [ox, oz] } };
    }
    return null;
  };
}

/** Decides what stands where along a circuit: [{ kind, at, n, ... }]. Needed twice, for the ground and for the things themselves. */
export function planThings(track, layout) {
  const spot = spotFinder(track, layout), plan = [], S = track.S;
  const nearest = (x, z) => { let best = 1e9, k = 0; for (let i = 0; i < S; i++) { const c = track.center[i], d = (c[0] - x) ** 2 + (c[2] - z) ** 2; if (d < best) { best = d; k = i; } } return k; };
  const sideOf = (i, x, z) => { const c = track.center[i], n = track.center[(i + 1) % S]; return -(n[2] - c[2]) * (x - c[0]) + (n[0] - c[0]) * (z - c[2]) > 0 ? 1 : -1; };
  layout.marshalSites.forEach((site, n) => {
    const i = nearest(site.p[0], site.p[2]), at = spot(i, sideOf(i, site.p[0], site.p[2]), 1.9, 3.1);
    if (at) plan.push({ kind: "post", at, n, r: 2.4 });
  });
  const turns = layout.guide?.turns ?? [];
  turns.forEach((turn, t) => {
    // Outside of the bend, a little past its middle, where the cars come towards the lens
    const out = turn.direction > 0 ? -1 : 1;
    if (t < PLATE_CELLS.turns) { const at = spot((turn.start + S) % S, out, 0.55, 1.75, 16); if (at) plan.push({ kind: "number", at, n: t, r: 0 }); }
    if (t % 3 === 2 && turns.length > 7) return;
    const at = spot(turn.peakIdx + 6, out, 1.75, 3.4) ?? spot(turn.peakIdx + 6, -out, 1.75, 3.4);
    if (!at) return;
    const tower = { kind: "tower", at, n: t, r: 2.2, cable: null };
    plan.push(tower);
    const gen = spot(at.i + 3, at.side, 1.5, 4.2, 6);
    if (!gen || Math.hypot(gen.x - at.x, gen.z - at.z) > 16) return;
    const dx = gen.x - at.x, dz = gen.z - at.z, f = at.fr;
    tower.cable = [dx * f.r[0] + dz * f.r[1], dx * f.f[0] + dz * f.f[1]];
    plan.push({ kind: "generator", at: gen, n: t, r: 1.8 });
  });
  // Rows of water barriers left standing where a service road reaches the fence
  turns.forEach((turn, t) => {
    if (t % 3 !== 1) return;
    const at = spot((turn.start - 24 + S) % S, turn.direction > 0 ? 1 : -1, 3.0, 4.4, 18);
    if (at) plan.push({ kind: "barrier", at, n: 3 + (t % 2), r: 0 });
  });
  return plan;
}

export function placeThings(vb, plan, ground) {
  for (const { kind, at, n, cable } of plan) {
    const fr = at.fr;
    if (kind === "post") marshalPlatform(vb, fr, ground, n);
    else if (kind === "generator") generator(vb, fr, ground, n);
    else if (kind === "barrier") waterBarriers(vb, fr, ground, n);
    else if (kind === "tower") {
      cameraTower(vb, fr, ground, n, n);
      if (cable) cableRun(vb, fr, ground, 1.1, 0.9, cable[0], cable[1]);
    } else {
      const y = ground(fr, 0, 0);
      for (const x of [-0.42, 0.42]) vb.bar("steel", fr, x, y - 0.3, 0.05, x, y + 5.0, 0.05, 0.034, STEEL, { sides: 5, ...ZINC });
      plateSign(vb, fr, 0, y + 4.55, 0, 1.15, n);
    }
  }
}

/** Rectangles where no grass is left: { x, z, r: long axis, w, d: half sizes }. */
export function wornGround(layout, plan) {
  const out = [];
  for (const sd of layout.standDefs) {
    const l = Math.hypot(sd.sh[0], sd.sh[2]) || 1, fx = (sd.sh[0] * sd.out) / l, fz = (sd.sh[2] * sd.out) / l, back = sd.tiers * 1.06 + (sd.isMain ? 9.5 : 4.2), mid = back * 0.5 - 0.6;
    out.push({ x: sd.base[0] + fx * mid, z: sd.base[2] + fz * mid, r: [fz, -fx], w: sd.L * 0.5 + 2.2, d: back * 0.5 + 0.6 });
  }
  for (const { at, r } of plan) if (r) out.push({ x: at.x, z: at.z, r: at.fr.r, w: r, d: r });
  return out;
}
