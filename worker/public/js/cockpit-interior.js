/**
 * cockpit-interior.js: the inside of the player's car: the tub's inner skin with the leg tunnel, the padding and
 * the runs on its walls, the pedals, and the driver's legs and boots.
 *
 * Sizes were taken from photographs of real cockpits (looked at, never copied), with known sizes as the scale:
 * the steering wheel (280 mm wide), a racing boot (about 100 mm across the ball) and belt webbing (75 mm at the
 * shoulder, 50 mm at the lap). Numbers marked "est." could not be measured in a photograph.
 * All of it lies in the car's own frame: x to the driver's left, y up, z forwards, metres.
 */
import * as THREE from "../vendor/three.module.js";
import { thighSag } from "./driver-rig.js";
import { FOLD_SIZE, FOLD_TILE, SUIT_FOLDS, SUIT_FOLD_GLSL, foldAt } from "./suit-folds.js";

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const bell = (t, mid, width) => Math.exp(-(((t - mid) / width) ** 2));

// --- The tub ---------------------------------------------------------------------------------------------------
const Z_BACK = -0.38;       // bulkhead behind the seat
const Z_DASH = 0.648;       // bulkhead under the cowl, where the legs go into the tunnel
const Z_PEDALS = 1.040;     // closed end of the tunnel, 1.11 m in front of the eye (est.: a real one is 1.1 to 1.3 m)
const FILLET = 0.040;       // wall into floor
/** Half width of the tub inside: widest at the hips, drawn in towards the dash and behind the shoulders. */
export function wallInnerX(z) {
  if (z > 0.32) return 0.246 - (z - 0.32) * 0.155;
  if (z < -0.18) return Math.max(0.194, 0.246 - (-0.18 - z) * 0.26);
  return 0.246;
}
/** Top edge of the inner skin, under the rolled sill. */
export const rimHeight = (z) => (z < 0 ? 0.418 + (-z / 0.38) * 0.056 : 0.418 - Math.max(0, z - 0.42) * 0.17);
// How far the top of the wall leans out to the sill. Beside the dash the sill draws in over it: there the skin leans
// further out, so that its edge ends inside the sill and does not cut through the cowl's trim as a row of teeth.
const flare = (z) => 0.017 + 0.012 * smooth((z - 0.46) / 0.12);
/** The wall at a height: in its top 70 mm it leans out to the sill. */
export const wallAt = (z, y) => wallInnerX(z) + flare(z) * (1 - smooth((rimHeight(z) - y) / 0.07));
/** Leg tunnel: half width, floor and roof. It draws in towards the pedals as the nose does. */
export const TUNNEL = {
  half: (z) => lerp(0.196, 0.166, clamp01((z - Z_DASH) / (Z_PEDALS - Z_DASH))),
  floor: (z) => lerp(0.049, 0.056, clamp01((z - Z_DASH) / (Z_PEDALS - Z_DASH))),
  roof: (z) => lerp(0.338, 0.318, clamp01((z - Z_DASH) / (Z_PEDALS - Z_DASH))),
};

/** Is this place (car frame) in the room that the inner skin encloses? `floorY(z)` is the floor of the open part. */
function inTub(x, y, z, floorY) {
  if (z < Z_BACK + 0.006 || z > Z_PEDALS - 0.006) return false;
  // The nose draws in around the tunnel: a piece of shell that lies in its skin, or 2 mm outside, would stand in it as a shard
  if (z > Z_DASH) return Math.abs(x) < TUNNEL.half(z) + 0.002 && y > TUNNEL.floor(z) - 0.002 && y < TUNNEL.roof(z) + 0.002;
  // On Low the skin has few flats around the fillet and lies up to 3 mm inside its true round: what is that close behind it goes too
  return Math.abs(x) < wallInnerX(z) + 0.004 && y > floorY(z) - 0.004 && y < rimHeight(z) - 0.03;
}
/**
 * Take out of a body shell every triangle that reaches into the tub: the shell was drawn with a lid over the legs
 * and a wall behind the dash, and what is left of them after a cut by centre points hangs in the cockpit as flat spikes.
 */
export function clearTub(geo, footwellDrop) {
  const p = geo.attributes.position, src = geo.index?.array, n = src ? src.length : p.count, kept = [];
  const floorY = (z) => 0.204 - footwellDrop(z);
  const q = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < n; t += 3) {
    const i = [src ? src[t] : t, src ? src[t + 1] : t + 1, src ? src[t + 2] : t + 2];
    for (let k = 0; k < 3; k++) { q[k * 3] = p.getX(i[k]); q[k * 3 + 1] = p.getY(i[k]); q[k * 3 + 2] = p.getZ(i[k]); }
    // Corners, middles of the sides and points on the way to the centre
    let inside = false;
    for (let a = 0; a <= 4 && !inside; a++) for (let b = 0; a + b <= 4 && !inside; b++) {
      const wa = a / 4, wb = b / 4, wc = 1 - wa - wb;
      inside = inTub(q[0] * wa + q[3] * wb + q[6] * wc, q[1] * wa + q[4] * wb + q[7] * wc, q[2] * wa + q[5] * wb + q[8] * wc, floorY);
    }
    if (!inside) kept.push(i[0], i[1], i[2]);
  }
  if (kept.length < n) geo.setIndex(kept);
  return geo;
}

// --- The driver's legs -------------------------------------------------------------------------------------------
// Sections across the leg (left leg; the right mirrors x): centre, half width, half heights above and below, and how
// square the section is. Up to the knee the upper side is the one the arms are kept clear of in driver-rig.js.
// Thigh 0.41 m from hip to knee, shin 0.38 m from knee to ankle: a driver of 1.76 m (est.).
const LEG = [
  { z: -0.010, cx: 0.082, cy: 0.214, rx: 0.074, rt: 0.022, rb: 0.012, n: 2.3 },
  { z: 0.080, cx: 0.079, cy: 0.212, rx: 0.072, rt: 0.020, rb: 0.011, n: 2.3 },
  { z: 0.210, cx: 0.077, cy: 0.204, rx: 0.069, rt: 0.028, rb: 0.024, n: 2.1 },
  { z: 0.310, cx: 0.075, cy: 0.192, rx: 0.064, rt: 0.0405, rb: 0.044, n: 2.0 },
  { z: 0.360, cx: 0.074, cy: 0.184, rx: 0.060, rt: 0.049, rb: 0.050, n: 2.0 },
  { z: 0.410, cx: 0.073, cy: 0.178, rx: 0.056, rt: 0.056, rb: 0.052, n: 2.0 },   // knee
  { z: 0.470, cx: 0.073, cy: 0.172, rx: 0.052, rt: 0.047, rb: 0.054, n: 2.0 },
  { z: 0.550, cx: 0.073, cy: 0.164, rx: 0.049, rt: 0.042, rb: 0.058, n: 2.0 },   // calf
  { z: 0.640, cx: 0.072, cy: 0.156, rx: 0.044, rt: 0.040, rb: 0.050, n: 2.0 },
  { z: 0.710, cx: 0.071, cy: 0.154, rx: 0.041, rt: 0.040, rb: 0.042, n: 2.0 },
  { z: 0.748, cx: 0.070, cy: 0.152, rx: 0.047, rt: 0.047, rb: 0.047, n: 2.0 },   // cuff over the boot
];
/** Ankle joints: the boots turn about them. */
export const ANKLE = { x: 0.070, y: 0.152, z: 0.780 };
// How far a foot leans forward from upright (rad): throttle foot off and on the pedal, brake foot resting and pressing.
export const FOOT = { throttleRest: 0.72, throttleTravel: 0.21, brakeRest: 0.78, brakeTravel: 0.06 };
// Boot as it stands on its heel with the sole to the front: 270 mm long, ankle 75 mm behind the sole and 55 mm above the heel.
const BOOT = { heel: -0.055, toe: 0.215, sole: 0.075, ball: 0.140 };
// The boot's collar on the shin: 35 mm across its half, inside the trouser's hem
const COLLAR = 0.035;
// A pedal turns about a pin 100 mm in front of the ankle, so that its plate stays flat on the sole (est.).
const PIN = 0.100;
// Pedal plates [width, height] and the foot rest by the left wall. Measured against a boot in a photograph of a footwell.
const PLATE = { brake: [0.092, 0.106], throttle: [0.052, 0.122], rest: [0.060, 0.108] };

// What differs from team to team: colour of the knee padding and the boots' band, and on which wall the two guarded buttons sit.
// Covered foam in blacks and dark greys; a tan pad read as cardboard in a pale car
const FOAMS = [0x45474d, 0x3a3c41, 0x474e59, 0x4c4d52, 0x36383d, 0x3f434a];
function teamLook(team) {
  let h = 2166136261;
  for (const c of String(team?.id ?? "")) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return { foam: FOAMS[h % FOAMS.length], side: (h >> 5) & 1 ? 1 : -1, band: team?.accentHex ?? 0xd8d8d8, piping: team?.suitPipingHex ?? 0xd9d6cf, belt: team?.secondaryHex ?? 0x9c1a18 };
}

// --- The suit's cloth ----------------------------------------------------------------------------------------------
// One sheet for the driver's lower half. Its lower three quarters are a leg, unrolled: across goes around the leg
// (0 outside, a quarter on top, a half inside), up goes from hip to hem. The top quarter is belly and lap seen from above.
const SUIT = { legV: 0.74, lapV0: 0.77, lapV1: 0.99, lapZ0: -0.090, lapZ1: 0.250, lapHalf: 0.240 };
// Where the belts lie on the lap ([x, z] in the car, left side; half width): car.js builds them at these places
const BELTS = [
  [[[0.024, 0.085], [0.118, 0.074], [0.170, 0.060], [0.200, 0.050]], 0.024],
  [[[0.024, 0.086], [0.082, 0.005], [0.106, -0.085]], 0.023],
  [[[0.014, 0.088], [0.018, 0.115], [0.022, 0.145], [0.024, 0.168]], 0.0135],
];
let _suitSheet;
/** Seams, stitching, the knee's stretch panel, the ribbed hem, wear, and the shade the belts press into the lap. Grey: the team's colour multiplies it. */
function suitSheet() {
  if (_suitSheet !== undefined) return _suitSheet;
  _suitSheet = null;
  if (typeof document === "undefined") return null;
  const W = 512, H = 1024, cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const z0 = LEG[0].z, z1 = LEG[LEG.length - 1].z;
  const X = (deg) => deg / 360 * W, Y = (z) => (1 - (z - z0) / (z1 - z0) * SUIT.legV) * H;
  const dark = (a) => `rgba(0,0,0,${a})`, pale = (a) => `rgba(255,255,255,${a})`;
  const line = (pts, width, style, dash = null) => {
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.setLineDash(dash ?? []);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.setLineDash([]);
  };
  // A sewn seam: the cloth dips into it, and a row of stitches runs beside it
  const seam = (pts, side = 5) => {
    line(pts, 1.6, dark(0.26));
    line(pts.map(([x, y]) => [x + 1.4, y + 1.4]), 1, pale(0.07));
    for (const d of side ? [-side, side] : []) line(pts.map(([x, y], i) => {
      const [bx, by] = pts[Math.min(pts.length - 1, i + 1)], [ax, ay] = pts[Math.max(0, i - 1)], l = Math.hypot(bx - ax, by - ay) || 1;
      return [x - (by - ay) / l * d, y + (bx - ax) / l * d];
    }), 1.0, pale(0.16), [4, 3.2]);
  };
  ctx.fillStyle = "#e9e9e9";
  ctx.fillRect(0, 0, W, H);
  // Cloth is never one flat tone: soft clouds where it is worn and washed, and the weave as a fine grid of threads.
  // Nothing here runs across the sheet for long: across is around the leg, and long runs showed as bands.
  for (let i = 0; i < 260; i++) {
    const x = rnd() * W, y = rnd() * H, r = 14 + rnd() * 46, a = 0.02 + rnd() * 0.035, g = ctx.createRadialGradient(x, y, 1, x, y, r);
    const tone = rnd() < 0.55 ? dark : pale;
    g.addColorStop(0, tone(a)); g.addColorStop(1, tone(0));
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // No lines for the threads here: rows drawn round the leg showed as rings from the seat. The knit is the normal map's
  for (let i = 0; i < 1500; i++) {
    ctx.fillStyle = rnd() < 0.5 ? dark(0.03 + rnd() * 0.04) : pale(0.03 + rnd() * 0.05);
    ctx.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 3 + rnd() * 9);
  }
  // --- A leg
  // Pressed against the knee padding outside and the other knee inside; rubbed pale over the knee
  for (const [deg, z, w, h, a] of [[0, 0.46, 40, 130, 0.10], [360, 0.46, 40, 130, 0.10], [180, 0.40, 46, 90, 0.13], [90, 0.405, 60, 46, -0.07]]) {
    const g = ctx.createRadialGradient(X(deg), Y(z), 2, X(deg), Y(z), Math.max(w, h));
    g.addColorStop(0, a > 0 ? dark(a) : pale(-a)); g.addColorStop(1, a > 0 ? dark(0) : pale(0));
    ctx.fillStyle = g;
    ctx.save(); ctx.translate(X(deg), Y(z)); ctx.scale(w / Math.max(w, h), h / Math.max(w, h)); ctx.translate(-X(deg), -Y(z));
    ctx.fillRect(X(deg) - 200, Y(z) - 200, 400, 400);
    ctx.restore();
  }
  // Stretch panel over the knee: ribbed knit inside a stitched frame
  const kx0 = X(26), kx1 = X(154), ky0 = Y(0.478), ky1 = Y(0.338);
  ctx.fillStyle = dark(0.07);
  ctx.fillRect(kx0, ky0, kx1 - kx0, ky1 - ky0);
  seam([[kx0, ky0], [kx1, ky0], [kx1, ky1], [kx0, ky1], [kx0, ky0]], 4);
  // Inside leg seam from crotch to hem, a panel seam along the top of the thigh and down the shin
  seam([[X(180), Y(z0)], [X(180), Y(z1)]]);
  seam([[X(126), Y(0.0)], [X(132), Y(0.17)], [X(154), Y(0.338)]], 4);
  seam([[X(154), Y(0.478)], [X(150), Y(0.60)], [X(140), Y(0.722)]], 4);
  // The game's own mark on the thigh: a peak over a bar, the same from both sides, so that the mirrored leg wears it too
  ctx.fillStyle = "rgba(246,246,246,0.92)";
  ctx.beginPath();
  for (const [dx, dy] of [[-17, 12], [0, -18], [17, 12], [9, 12], [0, -3], [-9, 12]]) ctx.lineTo(X(90) + dx, Y(0.215) + dy);
  ctx.fill();
  ctx.fillRect(X(90) - 17, Y(0.215) + 16, 34, 5);
  // Hem: an elastic rib, sewn on
  ctx.fillStyle = dark(0.14);
  ctx.fillRect(0, Y(z1), W, Y(0.722) - Y(z1));
  for (let x = 2; x < W; x += 5) line([[x, Y(z1)], [x, Y(0.722)]], 1.4, dark(0.2));
  seam([[0, Y(0.722)], [W, Y(0.722)]], 0);
  // Dust from the footwell on the shins
  const dust = ctx.createLinearGradient(0, Y(0.52), 0, Y(z1));
  dust.addColorStop(0, "rgba(120,110,95,0)"); dust.addColorStop(1, "rgba(120,110,95,0.16)");
  ctx.fillStyle = dust;
  ctx.fillRect(0, Y(z1), W, Y(0.52) - Y(z1));
  // --- Belly and lap
  const LX = (x) => (0.5 + x / (2 * SUIT.lapHalf)) * W, LY = (z) => (1 - lerp(SUIT.lapV0, SUIT.lapV1, (z - SUIT.lapZ0) / (SUIT.lapZ1 - SUIT.lapZ0))) * H;
  const mm = W / (2 * SUIT.lapHalf);
  ctx.save();
  ctx.beginPath(); ctx.rect(0, LY(SUIT.lapZ1), W, LY(SUIT.lapZ0) - LY(SUIT.lapZ1)); ctx.clip();
  // Front flap over the zip and the waistband
  seam([[LX(0.013), LY(SUIT.lapZ0)], [LX(0.013), LY(0.045)]], 4);
  seam([[LX(0.004), LY(0.125)], [LX(0.0), LY(SUIT.lapZ1)]], 3);
  seam([[0, LY(-0.052)], [W, LY(-0.052)]], 3);
  // Creases pulled out from under the buckle
  for (let i = 0; i < 14; i++) {
    const a = (i + 0.5 + (rnd() - 0.5) * 0.6) / 14 * Math.PI * 2, r0 = 0.036 + rnd() * 0.01, r1 = 0.075 + rnd() * 0.05;
    const at = (r, da = 0) => [LX(Math.cos(a + da) * r), LY(0.085 + Math.sin(a + da) * r)];
    line([at(r0), at((r0 + r1) / 2, 0.05), at(r1, 0.02)], 2.4, dark(0.13));
    line([at(r0, 0.05), at((r0 + r1) / 2, 0.10), at(r1, 0.07)], 1.6, pale(0.10));
  }
  // The belts press into the cloth: a soft shade along each, a little wider than the webbing, and under the buckle
  for (const side of [1, -1]) for (const [path, half] of BELTS) {
    for (const [grow, a] of [[0.014, 0.07], [0.009, 0.09], [0.005, 0.12], [0.001, 0.16]]) line(path.map(([x, z]) => [LX(side * x), LY(z)]), (half + grow) * 2 * mm, dark(a));
  }
  for (const [r, a] of [[0.046, 0.08], [0.040, 0.10], [0.035, 0.14]]) { ctx.fillStyle = dark(a); ctx.beginPath(); ctx.arc(LX(0), LY(0.085), r * mm, 0, Math.PI * 2); ctx.fill(); }
  // Down between the thighs
  const deep = ctx.createLinearGradient(0, LY(0.14), 0, LY(SUIT.lapZ1));
  deep.addColorStop(0, dark(0)); deep.addColorStop(1, dark(0.45));
  ctx.fillStyle = deep;
  ctx.fillRect(0, LY(SUIT.lapZ1), W, LY(0.14) - LY(SUIT.lapZ1));
  ctx.restore();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping; tex.anisotropy = 8;
  return (_suitSheet = tex);
}

let _padSheet;
/**
 * The cover of a foam pad. Grey: the pad's colour multiplies it. Across goes round the pad, up goes along it.
 * Sewn shut at both ends, creased where it is drawn round the corners, scuffed pale where a knee or an elbow rubs,
 * with dust and fluff caught in the weave.
 */
function padSheet() {
  if (_padSheet !== undefined) return _padSheet;
  _padSheet = null;
  if (typeof document === "undefined") return null;
  const W = 256, H = 256, cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  let seed = 29;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const dark = (a) => `rgba(0,0,0,${a.toFixed(3)})`, pale = (a) => `rgba(255,255,255,${a.toFixed(3)})`;
  ctx.fillStyle = "#dcdcdc";
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 150; i++) {
    const x = rnd() * W, y = rnd() * H, r = 8 + rnd() * 34, g = ctx.createRadialGradient(x, y, 1, x, y, r), tone = rnd() < 0.5 ? dark : pale;
    g.addColorStop(0, tone(0.05 + rnd() * 0.08)); g.addColorStop(1, tone(0));
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  ctx.lineCap = "round";
  // Scuffs along the pad, most in its middle third
  for (let i = 0; i < 46; i++) {
    const x = rnd() * W, y = H * (0.2 + 0.6 * rnd()), len = 8 + rnd() * rnd() * 70;
    ctx.strokeStyle = pale(0.05 + rnd() * 0.12); ctx.lineWidth = 0.6 + rnd() * 2.2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rnd() - 0.5) * 10, y + len); ctx.stroke();
  }
  // The seams that close the cover: across each end, and one along the pad's face (the sheet's left and right edge)
  // A seam is a soft valley where the thread pulls the cover in, never quite straight; the thread is the cover's own
  // colour (rows of pale stitches shimmered from the seat and read as drawn with a ruler)
  const seam = (x0, y0, x1, y1) => {
    const nx = (y1 - y0) / Math.hypot(x1 - x0, y1 - y0), ny = -(x1 - x0) / Math.hypot(x1 - x0, y1 - y0), phase = rnd() * 6;
    for (const [width, a] of [[9, 0.10], [4.5, 0.16], [1.6, 0.34]]) {
      ctx.strokeStyle = dark(a); ctx.lineWidth = width;
      ctx.beginPath();
      // Whole turns of the wobble, so that the seam meets itself where the sheet repeats
      for (let k = 0; k <= 32; k++) { const t = k / 32, w = 1.6 * Math.sin(t * Math.PI * 4 + phase) + 0.9 * Math.sin(t * Math.PI * 10 + phase * 2); ctx.lineTo(x0 + (x1 - x0) * t + nx * w, y0 + (y1 - y0) * t + ny * w); }
      ctx.stroke();
    }
  };
  seam(0, H * 0.06, W, H * 0.06); seam(0, H * 0.94, W, H * 0.94); seam(1, 0, 1, H); seam(W - 1, 0, W - 1, H);
  // Creases where the cover is pulled round the ends
  for (let i = 0; i < 44; i++) {
    const top = rnd() < 0.5, x = rnd() * W, y = top ? H * (0.07 + 0.10 * rnd()) : H * (0.93 - 0.10 * rnd()), len = 6 + rnd() * 20, lean = (rnd() - 0.5) * 12;
    ctx.strokeStyle = dark(0.10 + rnd() * 0.14); ctx.lineWidth = 0.8 + rnd() * 1.2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + lean, y + (top ? len : -len)); ctx.stroke();
    ctx.strokeStyle = pale(0.07); ctx.beginPath(); ctx.moveTo(x + 1.6, y); ctx.lineTo(x + lean + 1.6, y + (top ? len : -len)); ctx.stroke();
  }
  // Fluff and dust
  for (let i = 0; i < 500; i++) { ctx.fillStyle = pale(0.06 + rnd() * 0.16); ctx.fillRect(rnd() * W, rnd() * H, 0.6 + rnd() * 1.4, 0.6 + rnd() * 1.4); }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = 4;
  return (_padSheet = tex);
}

// --- Small geometry kit: every part carries its colour and how much of the sky reaches it -------------------------
const _c = new THREE.Color(), _turn = new THREE.Quaternion(), _lean = new THREE.Euler();
/** Paint a whole piece: colour, and occlusion (1 open, 0 buried) either as a number or as a function of the place. */
function paint(geo, hex, occlusion = 1) {
  const p = geo.attributes.position, col = new Float32Array(p.count * 4);
  _c.setHex(hex);
  for (let i = 0; i < p.count; i++) {
    col[i * 4] = _c.r; col[i * 4 + 1] = _c.g; col[i * 4 + 2] = _c.b;
    col[i * 4 + 3] = typeof occlusion === "function" ? occlusion(p.getX(i), p.getY(i), p.getZ(i)) : occlusion;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
  return geo;
}
function merge(geos) {
  let count = 0, indices = 0;
  for (const g of geos) { count += g.attributes.position.count; indices += g.index ? g.index.count : g.attributes.position.count; }
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2), col = new Float32Array(count * 4);
  const idx = count > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let v = 0, k = 0;
  for (const g of geos) {
    const a = g.attributes, n = a.position.count;
    if (!a.normal) g.computeVertexNormals();
    pos.set(a.position.array, v * 3); nor.set(g.attributes.normal.array, v * 3);
    if (a.uv) uv.set(a.uv.array, v * 2);
    if (a.color) col.set(a.color.array, v * 4); else col.fill(1, v * 4, (v + n) * 4);
    if (g.index) for (let i = 0; i < g.index.count; i++) idx[k++] = g.index.array[i] + v;
    else for (let i = 0; i < n; i++) idx[k++] = v + i;
    v += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  out.setAttribute("color", new THREE.BufferAttribute(col, 4));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}
/** A sheet of nu x nv squares: at(u, v, out) writes [x, y, z, r, g, b, occlusion, uvU, uvV]. `closed` joins the last column to the first. */
function sheet(nu, nv, at, { flip = false, closed = false } = {}) {
  const cols = nu + 1, rows = nv + 1, pos = new Float32Array(cols * rows * 3), col = new Float32Array(cols * rows * 4), uv = new Float32Array(cols * rows * 2);
  const out = [0, 0, 0, 1, 1, 1, 1, 0, 0], idx = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const k = j * cols + i;
    at(i / nu, j / nv, out);
    pos.set([out[0], out[1], out[2]], k * 3); col.set([out[3], out[4], out[5], out[6]], k * 4); uv.set([out[7], out[8]], k * 2);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
    if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  if (closed) {
    // One smooth skin across the join
    const n = geo.attributes.normal;
    for (let j = 0; j < rows; j++) {
      const a = j * cols, b = a + nu;
      const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b), l = Math.hypot(x, y, z) || 1;
      n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l);
    }
  }
  return geo;
}
/** A round bar along points, painted. */
function bar(points, radius, hex, occlusion = 1, sides = 8, steps = 0) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, "centripetal");
  return paint(new THREE.TubeGeometry(curve, steps || points.length * 5, radius, sides, false), hex, occlusion);
}
const box = (w, h, d, hex, occlusion = 1) => paint(new THREE.BoxGeometry(w, h, d), hex, occlusion);
const drum = (r, len, hex, occlusion = 1, sides = 14, r2 = r) => paint(new THREE.CylinderGeometry(r2, r, len, sides), hex, occlusion);
/** Value of a table of sections at z, eased between its rows. */
function across(table, z, key) {
  let i = 0;
  while (i < table.length - 2 && z > table[i + 1].z) i++;
  const a = table[i], b = table[i + 1], t = clamp01((z - a.z) / (b.z - a.z));
  const p = table[Math.max(0, i - 1)], q = table[Math.min(table.length - 1, i + 2)];
  // Hermite with slopes from the neighbours, so that the leg has no kinks at the rows
  const ma = (b[key] - p[key]) / (b.z - p.z) * (b.z - a.z), mb = (q[key] - a[key]) / (q.z - a.z) * (b.z - a.z);
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * a[key] + (t3 - 2 * t2 + t) * ma + (-2 * t3 + 3 * t2) * b[key] + (t3 - t2) * mb;
}

// --- Parts -------------------------------------------------------------------------------------------------------
/** How much of the sky reaches a place inside the tub: less towards the floor, little in the tunnel. */
function skyAt(y, z, floor) {
  const depth = smooth((y - floor) / Math.max(0.05, rimHeight(Math.min(z, Z_DASH)) - floor));
  // Light comes down the opening and back off pale suit and floor: the tunnel is dim, but its walls, the pedals and the boots still part
  const tunnel = 1 - 0.30 * smooth((z - 0.50) / 0.40);
  return (0.62 + 0.38 * depth) * tunnel;
}
/** Plies of the lay-up: patches a few percent lighter or darker, with their edges on the squares of the sheet. */
function ply(z, t) {
  const a = Math.floor((z + 0.4) / 0.17 + Math.floor(t * 3) * 0.37), b = Math.floor(t * 3);
  const h = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return 0.90 + 0.16 * (h - Math.floor(h));
}
function buildLiner({ floorY, q }) {
  const geos = [], span = Math.round(44 * q) * 2, along = Math.round(36 * q);
  const WEAVE = 3.1; // the car's carbon picture has 256 tows across: 1.3 mm a tow, a fine 1K cloth as bare tubs show
  // Open part: from the left rim down the wall, through the fillet, over the floor and up the right wall
  const section = (z, u, out) => {
    const wx = wallInnerX(z), top = rimHeight(z), floor = floorY(z), s = u < 0.5 ? 1 : -1, t = s > 0 ? u * 2 : (1 - u) * 2; // t: 0 rim .. 1 centre of the floor
    const wall = top - floor - FILLET, arc = FILLET * Math.PI / 2, flat = wx - FILLET, total = wall + arc + flat, d = t * total;
    let x, y;
    if (d < wall) { y = top - d; x = wx + flare(z) * (1 - smooth(d / 0.07)); }
    else if (d < wall + arc) { const a = (d - wall) / FILLET; x = wx - FILLET * (1 - Math.cos(a)); y = floor + FILLET * (1 - Math.sin(a)); }
    else { x = flat * (1 - (d - wall - arc) / flat); y = floor; }
    out[0] = s * x; out[1] = y; out[2] = z;
    const shade = ply(z, s > 0 ? t : 2 - t) * (1 - 0.10 * bell(d, wall + arc * 0.5, 0.03));
    out[3] = out[4] = out[5] = shade;
    // Scuffed pale by boots and belts where people climb in: the floor under the knees and the top of the wall
    const scuff = 0.10 * smooth((d - wall - arc) / 0.05) * bell(z, 0.30, 0.16) + 0.05 * (1 - smooth(d / 0.03));
    out[3] += scuff; out[4] += scuff; out[5] += scuff * 0.95;
    // Dust and grit gather in the round between wall and floor and along the floor's edge
    const dust = 0.085 * bell(d, wall + arc * 0.75, 0.035) * (0.6 + 0.4 * Math.sin(z * 53 + s) * Math.sin(z * 17));
    out[3] += dust; out[4] += dust * 0.93; out[5] += dust * 0.82;
    out[6] = skyAt(y, z, floor) * (1 - 0.35 * bell(d, wall + arc * 0.5, 0.035));
    // One cloth from rim to rim: the twill keeps its direction across the middle of the floor
    out[7] = (s > 0 ? d : 2 * total - d) * WEAVE; out[8] = z * WEAVE;
  };
  geos.push(sheet(span, along, (u, v, out) => section(lerp(Z_BACK, Z_DASH, v), u, out), { flip: true }));
  // Tunnel: a closed ring with round corners, and its end
  const ring = (z, u, out) => {
    const w = TUNNEL.half(z), f = TUNNEL.floor(z), r = TUNNEL.roof(z), a = u * Math.PI * 2, n = 5;
    const cx = Math.cos(a), sy = Math.sin(a), mid = (f + r) / 2, h = (r - f) / 2;
    const x = w * Math.sign(cx) * Math.abs(cx) ** (2 / n), y = mid + h * Math.sign(sy) * Math.abs(sy) ** (2 / n);
    out[0] = x; out[1] = y; out[2] = z;
    out[3] = out[4] = out[5] = ply(z, u * 2);
    out[6] = skyAt(y, z, f) * (0.75 + 0.25 * smooth((y - f) / 0.1));
    out[7] = u * 0.95 * WEAVE; out[8] = z * WEAVE;
  };
  const around = Math.round(20 * q) * 2, deep = Math.round(12 * q);
  geos.push(sheet(around, deep, (u, v, out) => ring(lerp(Z_DASH, Z_PEDALS, v), u, out), { closed: true }));
  geos.push(sheet(around, 2, (u, v, out) => { ring(Z_PEDALS, u, out); out[0] *= 1 - v; out[1] = lerp(out[1], 0.19, v); out[6] *= 0.8; out[7] = out[0] * WEAVE; out[8] = out[1] * WEAVE; }, { closed: true }));
  // The mouth of the tunnel: a face of the bulkhead all round it. With few flats on Low the ring lies some millimetres
  // inside the walls' end, and the red shell showed through that slit.
  geos.push(sheet(around, 1, (u, v, out) => {
    ring(Z_DASH, u, out);
    const mid = (TUNNEL.floor(Z_DASH) + TUNNEL.roof(Z_DASH)) / 2;
    out[0] *= 1 + 0.12 * v; out[1] = mid + (out[1] - mid) * (1 + 0.12 * v);
    out[3] = out[4] = out[5] = 0.92; out[6] *= 0.8; out[7] = out[0] * WEAVE; out[8] = out[1] * WEAVE;
  }, { closed: true, flip: true }));
  // Dash bulkhead: from the tunnel's roof up to the cowl
  geos.push(sheet(around / 2, 3, (u, v, out) => {
    ring(Z_DASH, u * 0.5, out);
    const wx = wallInnerX(Z_DASH) + flare(Z_DASH), top = rimHeight(Z_DASH) + 0.012;
    out[0] = lerp(out[0], wx * Math.cos(u * Math.PI), v); out[1] = lerp(out[1], top, v);
    out[3] = out[4] = out[5] = 0.96; out[6] = 0.5 + 0.3 * v; out[7] = out[0] * WEAVE; out[8] = out[1] * WEAVE;
  }, { flip: true }));
  // Behind the seat
  geos.push(sheet(span, 2, (u, v, out) => { section(Z_BACK, u, out); out[0] *= 1 - v; out[1] = lerp(out[1], rimHeight(Z_BACK), v); out[7] = out[0] * WEAVE; out[8] = out[1] * WEAVE; }));
  return merge(geos);
}

// How much deeper than measured a leg's folds are drawn: the cloth was simulated on a nearly straight leg with 4 %
// to spare, and trousers are cut looser than that
const LEG_DEEP = 2.0;
const _fold = [0, 1];
/**
 * A place on a leg's cloth (drawn as the left leg; s = -1 takes the right leg's folds) at z, at the angle a around it
 * (0 = outside, a quarter turn = on top): writes x, y, the height of the folds there (suit-folds.js: simulated cloth)
 * and how open the place is. `smooth` leaves the folds out of x and y.
 */
function legPoint(z, a, out, s = 1, plain = false) {
  const ca = Math.cos(a), sa = Math.sin(a);
  const n = across(LEG, z, "n"), rx = across(LEG, z, "rx"), ry = sa > 0 ? across(LEG, z, "rt") : across(LEG, z, "rb");
  const x = rx * Math.sign(ca) * Math.abs(ca) ** (2 / n), y = ry * Math.sign(sa) * Math.abs(sa) ** (2 / n);
  const z0 = LEG[0].z, z1 = LEG[LEG.length - 1].z, u = a / (Math.PI * 2), v = (z - z0) / (z1 - z0), tile = s > 0 ? FOLD_TILE.legLeft : FOLD_TILE.legRight;
  // The mesh has a point every centimetre: it takes the folds' broad shape, the material draws the rest
  let fold = 0, open = 0;
  for (const [du, dv, w] of FOLD_TAPS) {
    foldAt(tile, u + du, v + dv, _fold); borrowed(s, u + du, v + dv, _lent);
    fold += (_fold[0] + _lent[0]) * w; open += _fold[1] * _lent[1] * w;
  }
  // Under the lap the cloth is held down; the cuff is drawn together by its elastic
  fold = fold * smooth((z - z0) / 0.03) * (1 - smooth((z - 0.735) / 0.012)) - 0.002 * smooth((z - 0.725) / 0.02);
  // The mesh moves as far as measured: it keeps the smooth leg's normals, and steeper facets fit those less (car.js, sleeves)
  const r = Math.hypot(x, y) || 1, k = plain ? 0 : fold;
  out[0] = across(LEG, z, "cx") + x + (x / r) * k;
  out[1] = across(LEG, z, "cy") - thighSag(z) + y + (y / r) * k;
  out[2] = fold; out[3] = open;
  return out;
}
const FOLD_TAPS = [[0, 0, 0.36], [0.012, 0, 0.16], [-0.012, 0, 0.16], [0, 0.006, 0.16], [0, -0.006, 0.16]];
/**
 * Where a leg wears gathers that were simulated for the bent sleeve, until there is a run of the legs with the knees
 * raised (the simulated leg lay almost straight and came out nearly smooth). Along the leg (0 hip, 1 hem):
 * [from, full from, full to, to, place along the sleeve at `at`, at, sleeve per leg along, turn round the leg].
 * Thigh: the elbow's gathers at the crotch, running out towards the knee. Knee: the crook of the elbow behind the knee,
 * in true size, the cloth stretched over the knee's top. Above the boot: what the cuff's elastic draws together.
 * The last number turns the right leg's cloth further, so that the two legs do not match.
 */
const BORROW = [
  [-2, -1, 0.33, 0.47, 0.52, 0, -1, 0, 0.37],
  [0.47, 0.53, 0.64, 0.74, 0.582, 0.554, FOLD_SIZE.leg[1] / FOLD_SIZE.sleeve[1], 0.5, 0.05],
  [0.76, 0.86, 2, 3, 1, 1, FOLD_SIZE.leg[1] / FOLD_SIZE.sleeve[1], 0.13, 0.31],
];
/** The gathers a leg borrows at (u round, v along): [height in m, how open]. Each leg takes another pose and turn of the sleeve. */
function borrowed(s, u, v, out) {
  const b = v < BORROW[0][3] ? BORROW[0] : v < BORROW[1][3] ? BORROW[1] : BORROW[2];
  const w = smooth((v - b[0]) / (b[1] - b[0])) * (1 - smooth((v - b[2]) / (b[3] - b[2])));
  foldAt(FOLD_TILE.sleeve + (s > 0 ? 0 : 2), u + b[7] + (s > 0 ? 0 : b[8]), b[4] + (v - b[5]) * b[6], out);
  out[0] *= w; out[1] = 1 + (out[1] - 1) * w;
  return out;
}
const _lent = [0, 1];
const _leg = [0, 0, 0, 1];
/** One leg from the hip into the boot. Its normals are those of the smooth leg: the material leans them by the folds' slope. */
function buildLeg(s, q, floorY) {
  const rings = Math.round(90 * q), sides = Math.round(36 * q), z0 = LEG[0].z, z1 = LEG[LEG.length - 1].z, moved = [];
  const geo = sheet(sides, rings, (u, v, out) => {
    const z = lerp(z0, z1, v), a = u * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    legPoint(z, a, _leg, s);
    moved.push(s * _leg[0], _leg[1]);
    const [x, y] = legPoint(z, a, _leg, s, true), top = smooth(sa * 0.5 + 0.5), inner = smooth(-ca * 0.5 + 0.5);
    out[0] = s * x; out[1] = y; out[2] = z;
    // Shade: the seam down the inside of the leg and the underside are darker
    // The lap lies over the thigh: no edge there, a crease with shade in it
    const tuck = 0.45 + 0.55 * smooth((y - lapTop(x, z)) / 0.016);
    const shade = (1 - 0.22 * bell(a, Math.PI - 0.1, 0.03)) * (0.7 + 0.3 * tuck);
    out[3] = out[4] = out[5] = clamp01(shade);
    const sky = skyAt(y, z, floorY(Math.min(z, 0.62)) - 0.02);
    out[6] = clamp01(sky * (0.45 + 0.55 * top) * (1 - 0.45 * inner * (1 - top * 0.6)) * tuck);
    out[7] = u; out[8] = v * SUIT.legV;
  }, { closed: true, flip: s > 0 });
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) p.setXY(i, moved[i * 2], moved[i * 2 + 1]);
  return geo;
}
/** The hem of a trouser leg: turned in and drawn onto the boot's collar by its elastic, so that the leg is closed all round. */
function buildHem(s, q) {
  const z1 = LEG[LEG.length - 1].z, cx = across(LEG, z1, "cx"), cy = across(LEG, z1, "cy") - thighSag(z1);
  return sheet(Math.round(36 * q), 3, (u, v, out) => {
    const [x, y] = legPoint(z1, u * Math.PI * 2, _leg, s), r = Math.hypot(x - cx, y - cy), k = lerp(1, (COLLAR + 0.0008) / r, smooth(v));
    out[0] = s * (cx + (x - cx) * k); out[1] = cy + (y - cy) * k; out[2] = z1 + 0.0045 * Math.sin(v * Math.PI * 0.8);
    out[3] = out[4] = out[5] = 0.86 - 0.5 * v; out[6] = 0.5 - 0.3 * v;
    out[7] = u; out[8] = SUIT.legV;
  }, { closed: true, flip: s > 0 });
}
/**
 * What shows between trouser and boot: the boot's knitted collar up the shin and the padded ankle that the boot turns
 * about. Both belong to the leg and stand still, and the ankle is a ball, so that no lean of the foot opens a gap.
 */
function buildAnkle(s, q) {
  const z1 = LEG[LEG.length - 1].z, cx = across(LEG, z1, "cx"), cy = across(LEG, z1, "cy") - thighSag(z1), knit = _c.setHex(0x1b1c1f).clone();
  const collar = sheet(Math.round(24 * q), 4, (u, v, out) => {
    const a = u * Math.PI * 2, t = lerp(-0.6, 1, v), r = COLLAR - 0.0015 * v;
    out[0] = s * (lerp(cx, ANKLE.x, t) + Math.cos(a) * r); out[1] = lerp(cy, ANKLE.y, t) + Math.sin(a) * r; out[2] = lerp(z1, ANKLE.z, t);
    // Ribs of the knit run along the collar
    const rib = 0.82 + 0.18 * Math.cos(a * 22);
    out[3] = knit.r * rib; out[4] = knit.g * rib; out[5] = knit.b * rib; out[6] = 0.35 + 0.3 * smooth(Math.sin(a) * 0.5 + 0.5);
    out[7] = u * 3; out[8] = v;
  }, { closed: true, flip: s > 0 });
  const ball = paint(new THREE.SphereGeometry(COLLAR + 0.0015, Math.round(14 * q), Math.round(10 * q)), 0x17181b, 0.5).translate(s * ANKLE.x, ANKLE.y, ANKLE.z);
  return merge([collar, ball]);
}
/**
 * The stripe sewn down the outside of a leg, 9 mm wide, in the team's piping colour. It is laid on the flats of the
 * leg's own mesh (the same rings, its points between the leg's own columns), 0.4 mm proud: a stripe with points of
 * its own stood off the cloth where the leg's flats cut the corner, and showed as a loose thread.
 */
function buildPiping(s, q, hex, floorY) {
  _c.setHex(hex);
  const r = _c.r, g = _c.g, b = _c.b;
  const rings = Math.round(90 * q), sides = Math.round(36 * q), z0 = LEG[0].z, z1 = LEG[LEG.length - 1].z, from = Math.ceil((0.03 - z0) / (z1 - z0) * rings);
  const u0 = 0.040, u1 = 0.064, us = [u0];
  for (let i = Math.ceil(u0 * sides); i / sides < u1; i++) if (i / sides > u0) us.push(i / sides);
  us.push(u1);
  const A = [0, 0, 0, 1], B = [0, 0, 0, 1];
  return sheet(us.length - 1, rings - from, (u, v, out) => {
    const z = lerp(z0, z1, (from + Math.round(v * (rings - from))) / rings), at = us[Math.round(u * (us.length - 1))];
    const i = Math.min(sides - 1, Math.floor(at * sides + 1e-9)), t = at * sides - i;
    legPoint(z, i / sides * Math.PI * 2, A, s); legPoint(z, (i + 1) / sides * Math.PI * 2, B, s);
    const x = lerp(A[0], B[0], t), y = lerp(A[1], B[1], t), open = lerp(A[3], B[3], t), a = at * Math.PI * 2;
    out[0] = s * (x + 0.0004 * Math.cos(a)); out[1] = y + 0.0004 * Math.sin(a); out[2] = z;
    const shade = 1.04 * open ** LEG_DEEP;
    out[3] = r * shade; out[4] = g * shade; out[5] = b * shade;
    out[6] = clamp01(skyAt(y, z, floorY(Math.min(z, 0.62)) - 0.02) * 0.8);
    out[7] = u; out[8] = z * 9;
  }, { flip: s > 0 });
}
// --- Belts and seat ------------------------------------------------------------------------------------------------
// The shoulder belts as car.js lays them between adjuster and buckle (left; the right mirrors x); `rise` is the webbing's half thickness
const SHOULDER_BELT = { from: [0.082, 0.296, 0.005], to: [0.024, 0.258, 0.086], rise: 0.0046 };
/**
 * A shoulder belt's adjuster in its own frame: x across the belt, y up the belt towards the shoulder, z off the belt,
 * the origin on the belt's upper face. A three-bar slide: two cheeks, and bars [y, z, radius] across. The belt runs
 * under it; its end comes up through the upper slot, over the middle bar, down under the lower bar and lies on the belt.
 */
export const ADJUSTER = {
  cheekX: 0.0235, cheek: [0.0015, 0.017, 0.0040], cheekZ: 0.0048,
  bars: [[0.0125, 0.0058, 0.0022], [0, 0.0034, 0.0024], [-0.0125, 0.0064, 0.0022]],
  half: 0.0185,          // webbing as it lies across the adjuster, which stands square to the belt's run
  thread: [[0.0105, -0.0012], [0.0078, 0.0030], [0.0036, 0.0066], [0, 0.0073], [-0.0036, 0.0066], [-0.0070, 0.0041], [-0.0098, 0.0024], [-0.0125, 0.0020]],
  tail: 0.045,
};
/** Where the left (s = 1) or right adjuster stands in the car. */
export function adjusterFrame(s, out = new THREE.Matrix4()) {
  const B = SHOULDER_BELT, along = new THREE.Vector3(s * (B.from[0] - B.to[0]), B.from[1] - B.to[1], B.from[2] - B.to[2]).normalize();
  const off = new THREE.Vector3(1, 0, 0).cross(along).normalize(), across = along.clone().cross(off);
  // A tenth of the way down from the kink, on the straight run; the belt's face lies `rise` above its middle, measured upright
  const at = new THREE.Vector3(s * lerp(B.from[0], B.to[0], 0.1), lerp(B.from[1], B.to[1], 0.1), lerp(B.from[2], B.to[2], 0.1)).addScaledVector(off, B.rise * off.y);
  return out.makeBasis(across, along, off).setPosition(at);
}
/**
 * A length of webbing through points, `hints` saying at each which way its face looks. Flat, `thick` to each side of
 * its middle, with round edges; across it the belt's own picture, so that the edge stitching runs on.
 * `taper(v)` may narrow and thicken it towards its end: [width, thickness] as factors.
 */
function webbing(points, hints, half, thick, steps, { around = 10, taper = null } = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, "centripetal"), length = curve.getLength();
  const C = new THREE.Vector3(), T = new THREE.Vector3(), N = new THREE.Vector3(), A = new THREE.Vector3();
  return sheet(around, steps, (u, v, out) => {
    curve.getPointAt(v, C); curve.getTangentAt(v, T);
    const k = v * (hints.length - 1), i = Math.min(hints.length - 2, Math.floor(k)), t = k - i;
    N.set(lerp(hints[i][0], hints[i + 1][0], t), lerp(hints[i][1], hints[i + 1][1], t), lerp(hints[i][2], hints[i + 1][2], t));
    A.crossVectors(T, N).normalize(); N.crossVectors(A, T);
    const a = u * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), [kw, kt] = taper ? taper(v) : [1, 1];
    const x = half * kw * Math.sign(ca) * Math.abs(ca) ** 0.25, z = thick * kt * Math.sign(sa) * Math.abs(sa) ** 0.5;
    out[0] = C.x + A.x * x + N.x * z; out[1] = C.y + A.y * x + N.y * z; out[2] = C.z + A.z * x + N.z * z;
    out[3] = out[4] = out[5] = 1; out[6] = 0.8;
    out[7] = 0.5 + x / (half * 2.1); out[8] = v * length * 2.2;
  }, { closed: true });
}
/** The adjusters' metal, both sides, in the car's frame. */
function buildAdjusters(q) {
  const parts = [], A = ADJUSTER, alu = 0xa7abb1, m = new THREE.Matrix4();
  for (const s of [1, -1]) {
    const one = [];
    for (const side of [-1, 1]) one.push(box(A.cheek[0] * 2, A.cheek[1] * 2, A.cheek[2] * 2, alu, 0.85).translate(side * A.cheekX, 0, A.cheekZ));
    for (const [y, z, r] of A.bars) one.push(drum(r, A.cheekX * 2, alu, 0.85, q > 0.5 ? 10 : 6).rotateZ(Math.PI / 2).translate(0, y, z));
    adjusterFrame(s, m);
    for (const g of one) parts.push(g.applyMatrix4(m));
  }
  return merge(parts);
}
/** The belt ends where they are threaded through the adjusters: they stand still. Both sides, in the car's frame. */
function buildThreads(q) {
  const A = ADJUSTER, m = new THREE.Matrix4();
  return merge([1, -1].map((s) => webbing(A.thread.map(([y, z]) => [0, y, z]), A.thread.map(() => [0, 0, 1]), A.half, 0.0008, Math.round(14 * q) + 6, { around: 6 }).applyMatrix4(adjusterFrame(s, m))));
}
/**
 * The loose end of a shoulder belt, from where it comes out under the adjuster's lower bar (the origin): it lies down
 * the belt along -y, doubled over and sewn for its last third, the tip lifting a little.
 */
function buildBeltTail(q) {
  const L = ADJUSTER.tail;
  return webbing([[0, 0, 0], [0, -L * 0.27, 0], [0, -L * 0.66, 0.0003], [0, -L * 0.89, 0.0012], [0, -L, 0.0030]], [[0, 0, 1], [0, 0, 1]], ADJUSTER.half, 0.0008, Math.round(12 * q) + 4,
    { taper: (v) => [1 - 0.5 * smooth((v - 0.93) / 0.07) ** 2, (1 + smooth((v - 0.66) / 0.04)) * (1 - 0.6 * smooth((v - 0.96) / 0.04))] });
}

// The seat's shell, moulded to the driver: sections from behind the shoulders to under the thighs.
// yb its floor (the back rest rises behind the hips), yr its rim, hx its half width inside: 6 to 10 mm outside the suit.
const SEAT = [
  { z: -0.352, yb: 0.425, yr: 0.470, hx: 0.196 },
  { z: -0.312, yb: 0.378, yr: 0.456, hx: 0.206 },
  { z: -0.255, yb: 0.305, yr: 0.436, hx: 0.222 },
  { z: -0.185, yb: 0.244, yr: 0.402, hx: 0.240 },
  { z: -0.095, yb: 0.207, yr: 0.362, hx: 0.236 },
  { z: -0.005, yb: 0.202, yr: 0.312, hx: 0.220 },
  { z: 0.085, yb: 0.203, yr: 0.262, hx: 0.212 },
  { z: 0.155, yb: 0.204, yr: 0.236, hx: 0.186 },
  { z: 0.215, yb: 0.204, yr: 0.222, hx: 0.168 },
];
const SEAT_RIM = 0.008;   // radius of the rolled rim
// The lap belts go through a slot in each side of the shell, low beside the hip
const LAP_SLOT = { z: 0.047, y: 0.224 };
/** A section of the shell at z: floor (it falls away under the thighs as they do), rim, half width, the round into the side, and the lip out to the tub's wall. */
function seatShape(z) {
  const zc = Math.max(SEAT[0].z, Math.min(SEAT[SEAT.length - 1].z, z));
  const yb = across(SEAT, zc, "yb") - 0.9 * thighSag(zc), yr = across(SEAT, zc, "yr"), hx = Math.min(across(SEAT, zc, "hx"), wallInnerX(zc) - 0.005);
  const R = Math.min(0.055, Math.max(0.004, (yr - yb - SEAT_RIM) * 0.9));
  // Beside chest and hips the shell fills the tub: a lip from its rim out to the wall. It is gone beside the thighs.
  const lip = Math.max(0, wallInnerX(zc) - 0.002 - (hx + 0.004 + SEAT_RIM)) * (1 - smooth((zc - 0.02) / 0.10));
  return { yb, yr, hx, R, lip };
}
/** Inner face of the shell's left side at a height: [x, the face's normal x and y]. */
export function seatSide(z, y, out = [0, 0, 0]) {
  const { yb, yr, hx, R } = seatShape(z);
  if (y < yb + R) {
    const h = R - (y - yb), w = Math.sqrt(Math.max(0, R * R - h * h));
    out[0] = hx - R + w; out[1] = -w / R; out[2] = h / R;
  } else { out[0] = hx + 0.004 * (y - yb - R) / Math.max(0.001, yr - SEAT_RIM - yb - R); out[1] = -1; out[2] = 0; }
  return out;
}
function buildSeat(q, floorY) {
  const front = SEAT[SEAT.length - 1].z, back = SEAT[0].z, WEAVE = 2.6, geos = [];
  // From the middle of the floor out: floor, round, side, rim, lip, and down outside to the tub
  const section = (z, t, out) => {
    const { yb, yr, hx, R, lip } = seatShape(z), r = SEAT_RIM, cx = hx + 0.004 + r, drop = Math.max(0.01, yr - r - Math.min(yb, floorY(z)) + 0.004);
    const side = Math.hypot(0.004, Math.max(0, yr - r - yb - R));
    const len = [hx - R, R * Math.PI / 2, side, r * Math.PI / 2, lip, r * Math.PI / 2, drop], total = len.reduce((a, b) => a + b, 0);
    let d = t * total, k = 0;
    while (k < len.length - 1 && d > len[k]) d -= len[k++];
    const f = len[k] > 0 ? d / len[k] : 0;
    let x, y;
    if (k === 0) { x = d; y = yb; }
    else if (k === 1) { const a = f * Math.PI / 2; x = hx - R + R * Math.sin(a); y = yb + R * (1 - Math.cos(a)); }
    else if (k === 2) { x = hx + 0.004 * f; y = lerp(yb + R, yr - r, f); }
    else if (k === 3) { const a = f * Math.PI / 2; x = cx - r * Math.cos(a); y = yr - r + r * Math.sin(a); }
    else if (k === 4) { x = cx + d; y = yr; }
    else if (k === 5) { const a = f * Math.PI / 2; x = cx + lip + r * Math.sin(a); y = yr - r + r * Math.cos(a); }
    else { x = cx + lip + r + 0.003 * f; y = yr - r - d; }
    // Where the shell meets the tub's wall it ends in it
    out[0] = Math.min(x, wallInnerX(z) + 0.002); out[1] = y;
    out[2] = k; out[3] = t * total; out[4] = (y - yb) / Math.max(0.02, yr - yb);
  };
  const o = [0, 0, 0, 0, 0];
  geos.push(sheet(Math.round(26 * q) * 2, Math.round(34 * q), (u, v, out) => {
    const s = u < 0.5 ? 1 : -1, t = Math.abs(u * 2 - 1), roll = clamp01((v - 0.9) / 0.1), z = lerp(back, front, Math.min(1, v / 0.9));
    section(z, t, o);
    // The front edge rolls over and goes down to the floor of the tub
    const zr = z + 0.016 * Math.sin(roll * Math.PI / 2), y = lerp(o[1], Math.min(o[1], floorY(zr) - 0.004), 1 - Math.cos(roll * Math.PI / 2));
    out[0] = s * o[0]; out[1] = y; out[2] = zr;
    // Plies; lacquer worn pale on the rim, where hands and belts go over it; rubbed dull where the driver sits
    const rim = o[2] >= 3 && o[2] <= 5 ? 0.16 : 0, shade = ply(z * 1.3 + 0.2, t * 1.7 + (s > 0 ? 0 : 0.5)) * 1.12 + rim - 0.10 * bell(o[4], 0.12, 0.2) * (1 - roll);
    out[3] = out[4] = out[5] = shade;
    out[6] = clamp01((0.45 + 0.55 * smooth(o[4])) * (o[2] === 6 ? 0.5 : 1) * (1 - 0.4 * roll));
    out[7] = (s > 0 ? o[3] : -o[3]) * WEAVE; out[8] = (z + (y - o[1])) * WEAVE;
  }, { flip: true }));
  // A slot with a bonded edge in each side, where the lap belt goes through to its anchor on the tub
  const at = seatSide(LAP_SLOT.z, LAP_SLOT.y);
  for (const s of [1, -1]) {
    // Its own frame: x along the face, y out of it, z along the car
    const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(at[2], -s * at[1], 0), new THREE.Vector3(s * at[1], at[2], 0), new THREE.Vector3(0, 0, 1)).setPosition(s * at[0], LAP_SLOT.y, LAP_SLOT.z);
    const one = [box(0.012, 0.0012, 0.056, 0x030303, 0.3).translate(0, 0.0008, 0)];
    for (const side of [-1, 1]) {
      one.push(box(0.0035, 0.0032, 0.066, 0x2a2b2e, 0.8).translate(side * 0.0078, 0.0016, 0));
      one.push(box(0.019, 0.0032, 0.0035, 0x2a2b2e, 0.8).translate(0, 0.0016, side * 0.0313));
    }
    for (const g of one) geos.push(g.applyMatrix4(m));
  }
  return merge(geos);
}
/** A lap belt: from the buckle over the lap and the hip, down between hip and shell and out through the shell's slot. */
function buildLapBelt(s, q) {
  const at = seatSide(LAP_SLOT.z, LAP_SLOT.y), path = [[0.026, 0.2565, 0.085], [0.070, 0.2575, 0.080], [0.118, 0.2572, 0.074], [0.170, 0.2518, 0.060], [0.197, 0.2390, 0.0515],
    [at[0] - 0.001, LAP_SLOT.y, LAP_SLOT.z], [at[0] + 0.008, LAP_SLOT.y - 0.016, LAP_SLOT.z - 0.001]];
  const hints = [[0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.85, 0], [0.9, 0.45, 0], [1, 0.1, 0], [1, 0.1, 0]];
  return webbing(path.map(([x, y, z]) => [s * x, y, z]), hints.map(([x, y, z]) => [s * x, y, z]), 0.024, 0.0013, Math.round(20 * q) + 5);
}
const HIP = [
  { z: SUIT.lapZ0, cy: 0.262, rx: 0.200, rt: 0.066, rb: 0.050 },
  { z: -0.020, cy: 0.236, rx: 0.206, rt: 0.060, rb: 0.044 },
  { z: 0.040, cy: 0.226, rx: 0.198, rt: 0.042, rb: 0.034 },
  { z: 0.095, cy: 0.219, rx: 0.186, rt: 0.026, rb: 0.027 },
  { z: 0.150, cy: 0.210, rx: 0.160, rt: 0.012, rb: 0.020 },
  { z: 0.200, cy: 0.192, rx: 0.120, rt: 0.008, rb: 0.016 },
  { z: SUIT.lapZ1, cy: 0.168, rx: 0.070, rt: 0.005, rb: 0.012 },
];
/** Height of the lap's upper side over a place, and of a thigh's (far below where there is none). */
function lapTop(x, z) {
  if (z > SUIT.lapZ1) return -1;
  const t = Math.abs(x) / across(HIP, z, "rx");
  return t >= 1 ? -1 : across(HIP, z, "cy") + across(HIP, z, "rt") * (1 - t ** 2.6) ** (1 / 2.6);
}
function thighTop(x, z) {
  if (z < LEG[0].z) return -1;
  const n = across(LEG, z, "n"), t = Math.abs(Math.abs(x) - across(LEG, z, "cx")) / across(LEG, z, "rx");
  return t >= 1 ? -1 : across(LEG, z, "cy") - thighSag(z) + across(LEG, z, "rt") * (1 - t ** n) ** (1 / n);
}
/** Belly, lap and hips as one piece of suit: it rises to the chest behind the buckle and sinks between the thighs in front. */
function buildLap(q) {
  return sheet(Math.round(40 * q), Math.round(24 * q), (u, v, out) => {
    const z = lerp(SUIT.lapZ0, SUIT.lapZ1, v), a = u * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), n = 2.6;
    const rx = across(HIP, z, "rx"), ry = sa > 0 ? across(HIP, z, "rt") : across(HIP, z, "rb");
    const x = rx * Math.sign(ca) * Math.abs(ca) ** (2 / n);
    // Creases fan out from the buckle where the belts press the cloth down, and the belly is round, not a board
    const from = Math.hypot(x, z - 0.085);
    const fold = 0.0030 * smooth(sa) * Math.sin(Math.atan2(z - 0.085, x) * 9 + from * 40) * smooth(from / 0.05) * (1 - smooth((z - 0.13) / 0.06));
    const round = 0.010 * smooth(sa) * Math.cos(Math.min(1, Math.abs(x) / 0.17) * Math.PI / 2) * (1 - smooth((z + 0.03) / 0.07));
    const y = ry * Math.sign(sa) * Math.abs(sa) ** (2 / n) + fold + round;
    out[0] = x; out[1] = across(HIP, z, "cy") + y; out[2] = z;
    // Where the lap comes down onto a thigh the cloth turns under: shade in that crease, so that hip and thigh read as one
    const onThigh = sa > 0 ? 0.5 + 0.5 * smooth(Math.abs(out[1] - thighTop(x, z)) / 0.014) : 1;
    out[3] = out[4] = out[5] = clamp01((1 + 40 * Math.min(0, fold)) * (0.6 + 0.4 * onThigh));
    // Little sky reaches the cloth where it goes down between the thighs
    out[6] = clamp01(onThigh * (0.5 + 0.5 * smooth(sa * 0.5 + 0.5)) * (0.75 + 0.25 * smooth(Math.abs(x) / 0.06)) * (1 + 60 * Math.min(0, fold)) * (1 - 0.6 * smooth((z - 0.14) / 0.09)));
    out[7] = 0.5 + x / (2 * SUIT.lapHalf); out[8] = lerp(SUIT.lapV0, SUIT.lapV1, v);
  }, { closed: true, flip: true });
}
/** A racing boot on its heel, sole to the front, ankle at the origin: thin sole with a welt, suede upper, laces under a strap over the instep. */
function buildBoot(s, q, look) {
  // Along the foot from heel to toe: half width, and where the upper lies behind the sole
  const LAST = [
    { z: BOOT.heel, w: 0.020, back: 0.045 }, { z: -0.040, w: 0.031, back: 0.000 }, { z: -0.010, w: 0.035, back: -0.036 },
    { z: 0.030, w: 0.038, back: -0.030 }, { z: 0.075, w: 0.043, back: -0.002 }, { z: 0.125, w: 0.047, back: 0.022 },
    { z: 0.170, w: 0.045, back: 0.039 }, { z: 0.200, w: 0.035, back: 0.052 }, { z: BOOT.toe, w: 0.018, back: 0.063 },
  ];
  const suede = 0x222327, rubber = 0x0a0a0b, welt = 0x8f8d84, lace = 0x6a6c72, band = _c.setHex(look.band).clone();
  return sheet(Math.round(28 * q), Math.round(42 * q), (u, v, out) => {
    const y = lerp(BOOT.heel, BOOT.toe, v), a = u * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    const w = across(LAST, y, "w"), back = across(LAST, y, "back"), mid = (back + BOOT.sole) / 2, half = (BOOT.sole - back) / 2;
    // sa > 0 is the sole side, squarer than the upper
    const n = sa > 0 ? 4.5 : 2.2;
    let x = w * Math.sign(ca) * Math.abs(ca) ** (2 / n) + (sa > 0 ? 0 : -0.004 * smooth(v * 2)); // the last curves inwards a little
    let z = mid + half * Math.sign(sa) * Math.abs(sa) ** (2 / n);
    const depth = BOOT.sole - z, onSole = depth < 0.006, onWelt = !onSole && depth < 0.011;
    // The sole stands 1.5 mm proud of the upper all round
    if (onSole) x *= 1 + 0.0015 / Math.max(0.02, w);
    const instep = smooth((-sa - 0.55) / 0.3), side = Math.abs(ca) > 0.72 && !onSole && !onWelt;
    const onStrap = !onSole && sa < 0.1 && Math.abs(y - 0.048) < 0.017, onLace = instep > 0.5 && Math.abs(ca) < 0.42 && y > 0.074 && y < 0.168 && Math.round(y / 0.0125) % 2 === 0;
    // Strap and laces lie on the upper
    if (onStrap) z -= 0.0018; else if (onLace) z -= 0.0006;
    out[0] = s * x; out[1] = y; out[2] = z;
    _c.setHex(onSole ? rubber : onWelt ? welt : suede);
    if (onStrap) { _c.setHex(0x2c2d31); if (Math.abs(y - 0.048) < 0.005) _c.copy(band).multiplyScalar(0.7); }
    else if (onLace) _c.setHex(lace);
    // A slanted flash in the team's colour on both sides, the toe cap a shade darker behind its seam
    else if (side && Math.abs((y - 0.105) - depth * 0.9 + 0.03) < 0.007) _c.copy(band).multiplyScalar(0.6);
    else if (!onSole && !onWelt && y > 0.176) _c.multiplyScalar(y < 0.184 ? 0.45 : 0.8);
    // Dust from the paddock on toe and sole edge
    const dust = 0.05 * smooth((y - 0.15) / 0.06);
    out[3] = _c.r + dust; out[4] = _c.g + dust * 0.9; out[5] = _c.b + dust * 0.75;
    out[6] = 0.55 + 0.45 * smooth(-sa * 0.5 + 0.5);
    out[7] = u * 3; out[8] = y * 12;
  }, { closed: true, flip: s < 0 });
}
/** A pedal as it stands on its pin (at the origin, along x), its plate towards the driver at z = -(PIN - sole). */
function buildPedal(kind, q) {
  const [w, h] = PLATE[kind], face = -(PIN - BOOT.sole), alu = 0xa9adb2, dark = 0x26282b, parts = [];
  const lit = 0.85, anodised = 0x3a3d43, guide = 0x5a5e65;
  // Plate, 5 mm, with a rolled top edge: a dark anodised face in a bare edge, so that it reads as a pedal beside the boot.
  // Each has a guide on its outer side that keeps the boot on it, tall on the throttle.
  parts.push(box(w, h, 0.005, alu, lit).translate(0, BOOT.ball, face + 0.0025));
  parts.push(box(w - 0.006, h - 0.006, 0.001, anodised, lit).translate(0, BOOT.ball, face - 0.0002));
  parts.push(drum(0.004, w, alu, lit, 8).rotateZ(Math.PI / 2).translate(0, BOOT.ball + h / 2, face + 0.003));
  if (kind === "throttle") parts.push(box(0.004, h * 0.9, 0.030, guide, lit).translate(-w / 2 - 0.002, BOOT.ball, face - 0.012));
  if (kind === "brake") parts.push(box(0.004, h * 0.7, 0.022, guide, lit).translate(w / 2 + 0.002, BOOT.ball - h * 0.1, face - 0.008));
  // Grip: rows of punched holes, dark (on High: the boots cover most of them)
  if (q > 0.7) {
    const nx = Math.round(w / 0.0125), ny = Math.round(h / 0.0125);
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      parts.push(paint(new THREE.CircleGeometry(0.0034, 6), 0x101113, 0.5).rotateY(Math.PI)
        .translate((i - (nx - 1) / 2) * 0.0125, BOOT.ball + (j - (ny - 1) / 2) * 0.0125, face - 0.0009));
    }
  }
  // The foot rest is its plate alone, bolted to the wall
  if (kind === "rest") return merge(parts).translate(0, -BOOT.ball, -face);
  // Arm: a slim milled beam from the pin to the back of the plate, with a web
  for (const side of [-1, 1]) parts.push(box(0.004, BOOT.ball + 0.02, 0.016, alu, 0.45).translate(side * 0.012, BOOT.ball / 2, face / 2 + 0.006));
  parts.push(box(0.022, BOOT.ball * 0.8, 0.003, dark, 0.4).translate(0, BOOT.ball * 0.5, face / 2 + 0.006));
  parts.push(box(0.028, 0.012, Math.abs(face) + 0.004, alu, 0.45).translate(0, BOOT.ball - 0.02, face / 2 + 0.004));
  parts.push(drum(0.011, 0.040, alu, 0.45, 12).rotateZ(Math.PI / 2));
  return merge(parts);
}

/** Everything fixed to the tub: padding, inserts, the loom and its clips, buttons, drink tube, heel rest, cylinders, lower column. */
function buildFittings({ floorY, q, look }) {
  const hard = [], metal = [], soft = [];
  const fine = q > 0.5;
  for (const s of [-1, 1]) {
    const wall = (z, inset = 0) => s * (wallInnerX(z) - inset);
    const lean = (z, y, inset = 0) => s * (wallAt(z, y) - inset);
    // Knee padding: 22 mm of foam in a cover, where the outside of the knee and shin lie (the rules ask for it; est. size)
    soft.push(sheet(Math.round(18 * q), Math.round(16 * q), (u, v, out) => {
      const z = lerp(0.325, 0.640, v), a = u * Math.PI * 2, n = 5, ca = Math.cos(a), sa = Math.sin(a), end = Math.min(1, Math.min(v, 1 - v) * 9) ** 0.5;
      const y = lerp(0.212, 0.196, v) + 0.070 * end * Math.sign(sa) * Math.abs(sa) ** (2 / n);
      out[0] = wall(z, 0.011 + 0.011 * end * Math.sign(ca) * Math.abs(ca) ** (2 / n) + 0.0012 * Math.sin(z * 80)); out[1] = y; out[2] = z;
      _c.setHex(look.foam);
      // Worn darker where the knee rubs
      const rub = 1 - 0.22 * bell(z, 0.42, 0.06) * bell(y, 0.215, 0.04);
      // Its cover is drawn tight over the corners and shines a little there; one seam runs along the middle of its face
      const corner = (Math.abs(ca * sa) * 2) ** 3, face = ca > 0.92 ? 1 - 0.3 * bell(sa, 0, 0.05) : 1, tone = rub * (1 + 0.55 * corner) * face;
      out[3] = _c.r * tone; out[4] = _c.g * tone; out[5] = _c.b * tone; out[6] = skyAt(y, z, floorY(z)) * 1.3;
      out[7] = u; out[8] = v;
    }, { closed: true, flip: s < 0 }));
    // Elbow pad: a thin sheet of dense foam bonded to the wall under the rim
    soft.push(sheet(4, 8, (u, v, out) => {
      const z = lerp(0.030, 0.235, v), edge = Math.min(1, Math.min(u, 1 - u, v, 1 - v) * 10);
      out[0] = wall(z, 0.002 + 0.007 * edge); out[1] = lerp(0.318, 0.398, u); out[2] = z;
      out[3] = 0.05; out[4] = 0.051; out[5] = 0.055; out[6] = 0.8; out[7] = 0.25 + 0.5 * u; out[8] = v;
    }, { flip: s < 0 }));
    // Bonded inserts: alloy discs with a thread, in a ring of grey adhesive. All below the lean of the wall's top, where a flat disc would stand off
    if (fine) for (const [z, y] of [[-0.22, 0.385], [-0.06, 0.262], [0.30, 0.30], [0.53, 0.325], [0.60, 0.31], [0.20, 0.265], [0.02, 0.27]]) {
      const turn = s * Math.PI / 2;
      hard.push(paint(new THREE.CircleGeometry(0.0105, 14), 0x3b3d40, 0.7).rotateY(-turn).translate(wall(z, 0.0006), y, z));
      metal.push(paint(new THREE.CircleGeometry(0.0072, 14), 0x8d9197, 0.8).rotateY(-turn).translate(wall(z, 0.0012), y, z));
      hard.push(paint(new THREE.CircleGeometry(0.0030, 8), 0x0c0c0d, 0.5).rotateY(-turn).translate(wall(z, 0.0018), y, z));
    }
    // The loom: one sleeved bundle under the rim, sagging a little between its clips, with a round connector half way.
    // It climbs over the service plate (car.js: 0.32 to 0.48 along the wall, up to 0.364), so that every sign on it can be read.
    const loomY = (z) => 0.352 + 0.022 * smooth((z - 0.235) / 0.07) * (1 - smooth((z - 0.49) / 0.09)) - 0.010 * smooth((z - 0.50) / 0.1) + 0.0025 * Math.cos(z * 41);
    const run = [];
    for (let z = -0.30; z <= 0.625; z += 0.025) run.push([lean(z, loomY(z), 0.008), loomY(z), z]);
    hard.push(bar(run, 0.0052, 0x141518, 0.75, fine ? 7 : 5, run.length * (fine ? 2 : 1)));
    if (fine) for (const z of [-0.26, -0.11, 0.045, 0.20, 0.30, 0.50, 0.59]) { // none on the plate
      const y = loomY(z);
      // Each piece stands on the wall where its lower edge is: the wall leans
      hard.push(box(0.014, 0.019, 0.011, 0x0b0b0c, 0.7).translate(lean(z, y - 0.0095, 0.007), y, z));
      metal.push(drum(0.0032, 0.004, 0x9a9ea4, 0.8, 6).rotateZ(Math.PI / 2).translate(lean(z, y - 0.016, 0.004), y - 0.0125, z));
      hard.push(box(0.003, 0.009, 0.011, 0x0b0b0c, 0.7).translate(lean(z, y - 0.0165, 0.0015), y - 0.012, z));
    }
    metal.push(drum(0.0098, 0.036, 0x4a4e55, 0.8, 14).rotateX(Math.PI / 2).translate(wall(0.125, 0.0105), loomY(0.125), 0.125));
    metal.push(drum(0.0108, 0.008, 0x2c2e33, 0.8, 14).rotateX(Math.PI / 2).translate(wall(0.125, 0.0105), loomY(0.125), 0.131));
    hard.push(drum(0.0101, 0.003, s > 0 ? 0xb3261c : 0x2456a8, 0.8, 14).rotateX(Math.PI / 2).translate(wall(0.125, 0.0105), loomY(0.125), 0.112));
  }
  {
    // Two guarded buttons on one wall (which one differs by team): fire bottle and neutral, each inside a ring that keeps a knee off it
    const s = look.side, z0 = 0.245, y = 0.318, x = s * (wallInnerX(z0) - 0.003);
    hard.push(box(0.004, 0.046, 0.082, 0x101113, 0.8).translate(x, y, z0));
    for (const [dz, hex] of [[-0.019, 0xc22318], [0.019, 0x2f9a48]]) {
      metal.push(paint(new THREE.TorusGeometry(0.0125, 0.0026, 6, 16), 0x7d8187, 0.85).rotateY(Math.PI / 2).translate(x - s * 0.006, y, z0 + dz));
      hard.push(drum(0.0085, 0.008, hex, 0.9, 12).rotateZ(Math.PI / 2).translate(x - s * 0.005, y, z0 + dz));
    }
    // Drink tube on the other wall: from the coupling of the bag (which lies under the knees) back along the wall
    // under the elbow pad, held by clips, over the loom on a stand-off and on behind the shoulder to the helmet.
    const t = -s, at = (z, y, inset) => [t * (wallAt(z, y) - inset), y, z];
    metal.push(drum(0.0062, 0.020, 0x8d9197, 0.8, 10).rotateX(Math.PI / 2).translate(...at(0.262, 0.286, 0.0075)));
    metal.push(drum(0.0080, 0.006, 0x3c62a8, 0.8, 6).rotateX(Math.PI / 2).translate(...at(0.250, 0.286, 0.0075)));
    hard.push(box(0.010, 0.022, 0.020, 0x101113, 0.8).translate(...at(0.268, 0.286, 0.004)));
    const tube = [at(0.252, 0.286, 0.0075), at(0.20, 0.290, 0.006), at(0.10, 0.296, 0.006), at(-0.03, 0.298, 0.006), at(-0.13, 0.305, 0.006),
      at(-0.185, 0.330, 0.012), at(-0.215, 0.356, 0.019), at(-0.245, 0.392, 0.014), at(-0.285, 0.432, 0.008), at(-0.335, 0.452, 0.008), at(-0.372, 0.455, 0.010)];
    hard.push(bar(tube, 0.0029, 0x3b464e, 0.8, 6, 32));
    for (const z of [0.15, 0.03, -0.09]) {
      const y = 0.2975 - (z - 0.03) * 0.03;
      hard.push(box(0.009, 0.012, 0.008, 0x0b0b0c, 0.7).translate(...at(z, y, 0.0045)));
      metal.push(drum(0.0026, 0.003, 0x9a9ea4, 0.8, 6).rotateZ(Math.PI / 2).translate(...at(z, y - 0.0085, 0.003)));
    }
    hard.push(box(0.016, 0.010, 0.010, 0x0b0b0c, 0.7).translate(...at(-0.215, 0.356, 0.010)));
    hard.push(box(0.010, 0.012, 0.010, 0x0b0b0c, 0.7).translate(...at(-0.300, 0.441, 0.005)));
    // Radio lead: from a socket in the wall to the plug that hangs by the helmet
    const lead = [[s * 0.236, 0.405, -0.13], [s * 0.220, 0.398, -0.15], [s * 0.200, 0.418, -0.19], [s * 0.176, 0.452, -0.24]];
    hard.push(bar(lead, 0.0030, 0x0d0d0e, 0.8, 6, 20));
    metal.push(drum(0.008, 0.016, 0x55585e, 0.8, 10).rotateZ(Math.PI / 2).translate(s * 0.238, 0.405, -0.13));
  }
  // Heel rest: a carbon step across the tunnel with grit tape on top
  const heelZ = ANKLE.z + 0.045, heelY = TUNNEL.floor(heelZ);
  hard.push(box(0.300, 0.010, 0.050, 0x151618, 0.35).translate(0, heelY + 0.005, heelZ));
  soft.push(box(0.290, 0.0015, 0.044, 0x08080a, 0.4).translate(0, heelY + 0.0108, heelZ));
  // Foot rest by the left wall, pedal brackets, the two brake cylinders with their bar, the throttle's sensor
  const lean = FOOT.brakeRest;
  metal.push(buildPedal("rest", q).rotateX(lean).translate(0.136, 0.205, 0.950));
  metal.push(box(0.012, 0.050, 0.012, 0x4d5157, 0.35).rotateX(lean).translate(0.160, 0.200, 0.958));
  for (const [x, rest] of [[ANKLE.x, FOOT.brakeRest], [-ANKLE.x - 0.008, FOOT.throttleRest]]) {
    const py = ANKLE.y - Math.sin(rest) * PIN, pz = ANKLE.z + Math.cos(rest) * PIN;
    for (const side of [-1, 1]) metal.push(box(0.005, py - TUNNEL.floor(pz) + 0.012, 0.030, 0x6c7076, 0.4).translate(x + side * 0.024, (py + TUNNEL.floor(pz)) / 2 + 0.004, pz));
  }
  for (const x of [0.050, 0.092]) {
    metal.push(drum(0.013, 0.085, 0x2a2c30, 0.35, 12).rotateX(Math.PI / 2).translate(x, 0.176, 0.993));
    metal.push(drum(0.0045, 0.050, 0xb9bcc0, 0.4, 8).rotateX(Math.PI / 2).translate(x, 0.176, 0.933));
    hard.push(drum(0.006, 0.012, 0x2a57a5, 0.4, 6).translate(x, 0.196, 1.007));
    hard.push(bar([[x, 0.202, 1.007], [x + 0.004, 0.250, 1.017], [x + 0.016, 0.290, 1.030]], 0.0035, 0x60646b, 0.35, 5, 8));
  }
  metal.push(drum(0.005, 0.070, 0xb9bcc0, 0.4, 8).rotateZ(Math.PI / 2).translate(0.071, 0.176, 0.911));
  hard.push(box(0.034, 0.030, 0.045, 0x18191b, 0.35).translate(-0.078, 0.165, 1.010));
  hard.push(bar([[-0.078, 0.165, 0.94], [-0.078, 0.172, 0.950]], 0.004, 0x9a9ea4, 0.35, 6, 3));
  // Lower column: from the joint under the dash, between the shins and the boots, to the rack in front of the pedals
  metal.push(drum(0.012, 0.340, 0x5b5f66, 0.45, 10).rotateX(Math.PI / 2 - 0.04).translate(0, 0.214, 0.855));
  hard.push(box(0.060, 0.040, 0.030, 0x1a1b1e, 0.4).translate(0, 0.218, 1.025));
  // What holds the column: a bearing on two slim carbon legs down from the roof of the tunnel
  const roof = TUNNEL.roof(0.72);
  metal.push(drum(0.018, 0.012, 0x4a4e55, 0.5, 14).rotateX(Math.PI / 2).translate(0, 0.2125, 0.720));
  // One slim alloy blade up to the roof, on the car's middle line: it leaves the boots' inner edges in view
  metal.push(box(0.005, roof - 0.229, 0.016, 0x7b7f86, 0.5).translate(0, (roof + 0.229) / 2, 0.720));
  return { hard: merge(hard), metal: merge(metal), soft: merge(soft) };
}
// The lower column's universal joint, under the dash: it turns with the steering wheel
const JOINT = { at: [0, 0.2095, 0.678], tilt: -0.04 };
/** The joint in its own frame, z along the column: two forks on a cross, and further down a clamp with its pinch bolt. */
function buildJoint() {
  const parts = [];
  parts.push(box(0.032, 0.011, 0.030, 0x6b6f76, 0.5).translate(0, 0, -0.014));
  parts.push(box(0.011, 0.032, 0.030, 0x6b6f76, 0.5).translate(0, 0, 0.014));
  parts.push(drum(0.0055, 0.038, 0xa4a8ae, 0.5, 8).rotateZ(Math.PI / 2));
  parts.push(drum(0.0055, 0.038, 0xa4a8ae, 0.5, 8));
  parts.push(drum(0.0165, 0.016, 0x8d9197, 0.5, 12).rotateX(Math.PI / 2).translate(0, 0, 0.085));
  parts.push(box(0.010, 0.012, 0.012, 0x8d9197, 0.5).translate(0, 0.020, 0.085));
  parts.push(drum(0.0032, 0.030, 0x2a2c30, 0.5, 6).rotateZ(Math.PI / 2).translate(0, 0.021, 0.085));
  return merge(parts);
}
/** Rubber crumbs and grit that gather on the floor over a race. */
function buildCrumbs(floorY, count) {
  const geos = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < count; i++) {
    // Most roll forward under braking and lie against the heel rest and in the corners
    const z = rnd() < 0.5 ? lerp(0.20, 0.62, rnd()) : lerp(0.70, ANKLE.z + 0.02, rnd() ** 0.4);
    const w = (z > Z_DASH ? TUNNEL.half(z) : wallInnerX(z)) - 0.05, x = (rnd() < 0.6 ? Math.sign(rnd() - 0.5) * w * (1 - rnd() ** 2 * 0.3) : (rnd() * 2 - 1) * w);
    const r = 0.0012 + rnd() * 0.0024, y = (z > Z_DASH ? TUNNEL.floor(z) : floorY(z)) + r * 0.5;
    geos.push(paint(new THREE.TetrahedronGeometry(r), rnd() < 0.8 ? 0x070707 : 0x6b6558, 0.4).rotateY(rnd() * 6).translate(x, y, z));
  }
  return merge(geos);
}

// --- Materials ---------------------------------------------------------------------------------------------------
// How strongly the inside answers the dark. The glow of the sky over a floodlit circuit is faint: by night the tub
// is black, and what shows in it is lit by the lamps along the track, the display and the shift lights.
const NIGHT_GLOW = 0.4;
// The dark around the car is a light too, a faint cool one. Every surface in the cockpit gives back the same share of
// it in its own colour (suit, belts, pads and seat darken alike from day to night), and a little comes back from black
// carbon as well, or walls and floor would be a hole at night.
const nightGlow = (open) => `vec3(0.50, 0.58, 0.72) * (uTubDark * ${NIGHT_GLOW.toFixed(2)}) * (diffuseColor.rgb * 0.34 + vec3(0.013)) * ${open}`;
/**
 * The fourth colour number of a part says how much sky reaches it: it dims the light from the surroundings, not the lamps.
 * `calm` (0..1) takes that share out of the contrast of the material's picture: carbon cloth seen from the seat is a
 * dark sheen more than a pattern.
 */
function shaded(mat, dark, calm = 0, air = null) {
  mat.vertexColors = true;
  mat.userData.apexTubDark = true;
  mat.emissive = new THREE.Color(0xbcc8dc);
  mat.emissiveIntensity = 0;
  mat.customProgramCacheKey = () => "apex_interior_sky_4" + (calm ? "_calm" : "") + (air ? "_air" : "");
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTubDark = dark;
    if (calm) shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>",
      `#ifdef USE_MAP\nvec4 sampledDiffuseColor = mix(texture2D(map, vMapUv), texture2D(map, vMapUv, 3.0), ${calm.toFixed(2)});\ndiffuseColor *= sampledDiffuseColor;\n#endif`);
    shader.fragmentShader = ("uniform float uTubDark;\n" + shader.fragmentShader).replace("#include <lights_fragment_end>",
      "#include <lights_fragment_end>\n#ifdef USE_COLOR_ALPHA\nreflectedLight.indirectDiffuse *= vColor.a; reflectedLight.indirectSpecular *= vColor.a * vColor.a;\n#endif")
      // The car's own night fill (the material's emissive) shows a part in its own colour as well
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n#ifdef USE_COLOR_ALPHA\n"
        + `totalEmissiveRadiance = totalEmissiveRadiance * (diffuseColor.rgb * 0.55 + vec3(0.013)) * (0.45 + 0.55 * vColor.a) + ${nightGlow("(0.45 + 0.55 * vColor.a)")};\n#endif`);
    // Cloud shadows and the lamps round a circuit by night, as on the sleeves and gloves beside these parts
    air?.(shader);
  };
  return mat;
}
/** Give a material of the car (belts, cushions, buckle) the same answer to the dark, on top of what it does itself. */
function answersDark(mat, dark) {
  if (!mat?.isMeshStandardMaterial || mat.userData.apexTubDark) return;
  mat.userData.apexTubDark = true;
  // Its key as it was (by default the text of what it does to its shader) with this added
  const before = mat.onBeforeCompile, key = mat.customProgramCacheKey() + "|tub_dark_1";
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = function (shader, renderer) {
    before.call(this, shader, renderer);
    shader.uniforms.uTubDark = dark;
    shader.fragmentShader = ("uniform float uTubDark;\n" + shader.fragmentShader)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\ntotalEmissiveRadiance += ${nightGlow("1.0")};`);
  };
  mat.needsUpdate = true;
}
/** The suit's legs: the folds of suit-folds.js lean the normal and shade the cloth. The lap (upper part of the sheet) has none. */
function folded(mat, wet) {
  const before = mat.onBeforeCompile, f = (v) => v.toFixed(4);
  mat.customProgramCacheKey = () => "apex_interior_suit_folds_6";
  mat.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    shader.uniforms.uSuitFolds = SUIT_FOLDS.uSuitFolds;
    shader.uniforms.uSuitWet = wet;
    // Which leg: the left one lies at +x
    shader.vertexShader = ("varying float vSuitX;\n" + shader.vertexShader).replace("#include <begin_vertex>", "#include <begin_vertex>\nvSuitX = position.x;");
    shader.fragmentShader = "varying float vSuitX;\nuniform float uSuitWet;\n" + SUIT_FOLD_GLSL + shader.fragmentShader
      .replace("#include <map_fragment>", `#include <map_fragment>
        vec2 lgSt = vec2(fract(vMapUv.x), vMapUv.y / ${f(SUIT.legV)}), lgDx = dFdx(vMapUv) * vec2(1.0, ${f(1 / SUIT.legV)}), lgDy = dFdy(vMapUv) * vec2(1.0, ${f(1 / SUIT.legV)});
        float lgLeg = step(vSuitX, 0.0), lgOn = (1.0 - smoothstep(0.985, 1.0, lgSt.y)) * smoothstep(0.0, 0.04, lgSt.y);
        vec4 lgFold = apexFold(${FOLD_TILE.legLeft}.0 + ${FOLD_TILE.legRight - FOLD_TILE.legLeft}.0 * lgLeg, lgSt, lgDx, lgDy), lgB;
        float lgW;
        {
          // Gathers borrowed from the sleeve at crotch, knee and hem: BORROW above, the same rule as the mesh
          ${BORROW.map((b, i) => `${i ? "else " : ""}${i < 2 ? `if (lgSt.y < ${f(b[3])}) ` : ""}lgB = vec4(${f(b[4])}, ${f(b[5])}, ${f(b[6])}, ${f(b[7])} + ${f(b[8])} * lgLeg), lgW = smoothstep(${f(b[0])}, ${f(b[1])}, lgSt.y) * (1.0 - smoothstep(${f(b[2])}, ${f(b[3])}, lgSt.y));`).join("\n          ")}
          vec4 lgT = apexFold(${FOLD_TILE.sleeve}.0 + 2.0 * lgLeg, vec2(lgSt.x + lgB.w, lgB.x + (lgSt.y - lgB.y) * lgB.z), lgDx * vec2(1.0, lgB.z), lgDy * vec2(1.0, lgB.z));
          lgFold.xy += lgT.xy * vec2(${f(FOLD_SIZE.sleeve[0] / FOLD_SIZE.leg[0])}, ${f(FOLD_SIZE.sleeve[1] / FOLD_SIZE.leg[1])} * lgB.z) * lgW;
          lgFold.w *= mix(1.0, lgT.w, lgW);
        }
        diffuseColor.rgb *= mix(1.0, 1.04 * pow(lgFold.w, ${f(LEG_DEEP)}), lgOn);
        // Rain reaches lap and thighs through the opening and soaks what looks up, in patches (as on the sleeves, car.js)
        float lgPatch = apexSoak(vec2(vMapUv.x * 12.0, vMapUv.y * 34.0));
        float lgWet = uSuitWet * smoothstep(-0.10, 0.50, dot(normalize(vNormal), viewMatrix[1].xyz)) * smoothstep(0.70, 0.25, lgPatch - 0.45 * uSuitWet)
          * (1.0 - smoothstep(${f(SUIT.legV * 0.45)}, ${f(SUIT.legV * 0.62)}, vMapUv.y) * step(vMapUv.y, ${f(SUIT.legV)}));
        diffuseColor.rgb *= 1.0 - 0.42 * lgWet;`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor *= 1.0 - 0.06 * lgWet;")
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        {
          vec3 lgSx = dFdx(-vViewPosition), lgSy = dFdy(-vViewPosition);
          vec3 lgR1 = cross(lgSy, normal), lgR2 = cross(normal, lgSx);
          float lgDet = dot(lgSx, lgR1) * faceDirection;
          vec2 lgRise = lgFold.xy * vec2(${f(FOLD_SIZE.leg[0])}, ${f(FOLD_SIZE.leg[1])}) * (lgOn * ${f(LEG_DEEP)});
          vec3 lgG = sign(lgDet) * (dot(lgRise, lgDx) * lgR1 + dot(lgRise, lgDy) * lgR2);
          // As on the sleeves (car.js): a moved mesh with the smooth leg's normals, so a flank counts as no steeper
          // than 66 degrees, and no normal leans further than about 55
          float lgFace = max(abs(lgDet), 0.4 * length(cross(lgSx, lgSy))), lgMost = 1.45 * lgFace;
          lgG *= lgMost / sqrt(lgMost * lgMost + dot(lgG, lgG) + 1e-20);
          normal = normalize(lgFace * normal - lgG);
          // And none faces away from the eye
          vec3 lgEye = normalize(vViewPosition);
          normal = normalize(normal + lgEye * max(0.0, 0.12 - dot(normal, lgEye)));
        }`);
  };
  return mat;
}
const QUALITY = { high: 1, medium: 0.62, low: 0.36 };

/**
 * Build the interior. `ghost` is the one material of a translucent car: then only the seat's shell, the legs and the boots are made.
 * `beltMaterial` is the webbing of the car's harness, for the lap belts and the shoulder belts' ends. `air(shader)` adds
 * the world's cloud shadows and circuit lamps to a material, as lighting.js does for the rest of the car.
 * Returns the fixed parts (`tub`), the seat's shell with what is threaded through it (`seat`), the driver's parts
 * (`legs`: hidden with the driver) and what moves them.
 */
export function buildCockpitInterior({ team, level = "high", footwellDrop, carbonTex = {}, clothTex = {}, beltMaterial = null, ghost = null, air = null }) {
  const floorY = (z) => 0.204 - footwellDrop(z);
  const tub = new THREE.Group(), legs = new THREE.Group(), seat = new THREE.Group();
  tub.name = "AR-01 / tub interior"; legs.name = "AR-01 / driver legs and boots"; seat.name = "AR-01 / seat shell and belts";
  let look = teamLook(team);
  // The knit lies about 6 by 9 times over a leg's sheet
  const suitKnit = ghost || !clothTex.normalMap ? null : clothTex.normalMap.clone();
  if (suitKnit) { suitKnit.repeat.set(clothTex.normalMap.repeat.x * 3, clothTex.normalMap.repeat.y * 9); suitKnit.needsUpdate = true; }
  // On a pad the same knit: 5 mm to a tile round it and along it
  const padKnit = ghost || !clothTex.normalMap ? null : clothTex.normalMap.clone();
  if (padKnit) { padKnit.repeat.set(clothTex.normalMap.repeat.x * 6, clothTex.normalMap.repeat.y * 9.5); padKnit.needsUpdate = true; }
  const dark = { value: 0 }, wet = { value: 0 };
  const mats = ghost ? null : {
    carbon: shaded(new THREE.MeshStandardMaterial({ color: 0x9a9ca0, map: carbonTex.map ?? null, normalMap: carbonTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.17, 0.17), roughness: 0.44, metalness: 0.10, envMapIntensity: 1.0 }), dark, 0.68, air),
    // The legs wear the cloth of the sleeves: the same knit and the same dull edge light (car.js, sleeve material)
    suit: folded(shaded(new THREE.MeshPhysicalMaterial({ color: 0xffffff, map: suitSheet(), normalMap: suitKnit, normalScale: new THREE.Vector2(0.62, 0.62), roughness: 0.90, metalness: 0,
      sheen: 0.14, sheenRoughness: 0.92, sheenColor: new THREE.Color(0x3e4656), envMapIntensity: 0.10 }), dark, 0, air), wet),
    cloth: shaded(new THREE.MeshStandardMaterial({ color: 0xffffff, normalMap: clothTex.normalMap ?? null, normalScale: new THREE.Vector2(0.7, 0.7), roughness: 0.96, metalness: 0, envMapIntensity: 0.2 }), dark, 0, air),
    // Foam pads in a sewn cover
    pad: shaded(new THREE.MeshStandardMaterial({ color: 0xffffff, map: padSheet(), normalMap: padKnit, normalScale: new THREE.Vector2(0.32, 0.32), roughness: 0.94, metalness: 0, envMapIntensity: 0.25 }), dark, 0, air),
    hard: shaded(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.0, envMapIntensity: 0.6 }), dark, 0, air),
    metal: shaded(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.36, metalness: 0.85, envMapIntensity: 0.8 }), dark, 0, air),
  };
  for (const tex of [carbonTex.map, carbonTex.normalMap, clothTex.normalMap]) if (tex) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  const mesh = (name, material, parent) => {
    const m = new THREE.Mesh(new THREE.BufferGeometry(), material);
    m.name = "AR-01 / " + name; m.castShadow = false; m.receiveShadow = true; m.userData.skipShadowCast = true;
    parent.add(m);
    return m;
  };
  const part = {};
  if (!ghost) for (const [name, material] of [["tub skin", mats.carbon], ["tub fittings", mats.hard], ["tub metal", mats.metal], ["tub padding", mats.pad], ["floor crumbs", mats.hard]]) part[name] = mesh(name, material, tub);
  part.legs = mesh("driver legs cloth", ghost ?? mats.suit, legs);
  if (!ghost) part.piping = mesh("suit piping", mats.cloth, legs);
  part.seat = mesh("carbon bucket seat", ghost ?? mats.carbon, seat);
  let joint = null;
  if (!ghost) {
    const webbing = beltMaterial ?? mats.cloth;
    answersDark(beltMaterial, dark);
    part.lapLeft = mesh("left lap strap", webbing, seat);
    part.lapRight = mesh("right lap strap", webbing, seat);
    part.threads = mesh("belt threads", webbing, seat);
    part.adjusters = mesh("harness adjusters", mats.metal, seat);
    joint = new THREE.Group();
    joint.name = "AR-01 / column joint";
    joint.position.set(...JOINT.at);
    joint.rotation.set(JOINT.tilt, 0, 0);
    tub.add(joint);
    part.joint = mesh("lower column joint", mats.metal, joint);
  }
  // Loose ends of the shoulder belts, in the belts' own webbing: each comes out under its adjuster's lower bar, lies on the belt and stirs with the car
  const tails = ghost ? [] : [1, -1].map((s, i) => {
    const hang = new THREE.Group(), [y, z] = ADJUSTER.thread[ADJUSTER.thread.length - 1];
    hang.name = "AR-01 / belt end " + i;
    // A few degrees off the belt's line, as a strap pulled by hand ends up
    adjusterFrame(s).multiply(new THREE.Matrix4().makeRotationZ(s * 0.06).setPosition(0, y, z)).decompose(hang.position, hang.quaternion, hang.scale);
    seat.add(hang);
    return { hang, rest: hang.quaternion.clone(), mesh: mesh("belt end webbing " + i, beltMaterial ?? mats.cloth, hang) };
  });
  const feet = {};
  for (const [side, s, kind] of [["left", 1, "brake"], ["right", -1, "throttle"]]) {
    const boot = new THREE.Group();
    boot.name = "AR-01 / driver boot " + side;
    boot.position.set(s * ANKLE.x, ANKLE.y, ANKLE.z);
    legs.add(boot);
    const rest = kind === "brake" ? FOOT.brakeRest : FOOT.throttleRest, x = s * ANKLE.x - (kind === "throttle" ? 0.008 : 0);
    feet[kind] = { boot, bootMesh: mesh(side + " boot", ghost ?? mats.cloth, boot), rest, travel: kind === "brake" ? FOOT.brakeTravel : FOOT.throttleTravel, s };
    if (!ghost) {
      const pedal = new THREE.Group();
      pedal.name = "AR-01 / " + kind + " pedal";
      pedal.position.set(x, ANKLE.y - Math.sin(rest) * PIN, ANKLE.z + Math.cos(rest) * PIN);
      tub.add(pedal);
      feet[kind].pedal = pedal;
      feet[kind].pedalMesh = mesh(kind + " pedal plate", mats.metal, pedal);
    }
  }
  const suitShade = [];
  const dress = () => {
    // The suit takes the team's colour; its shading is kept apart so that a change of team repaints it
    const col = part.legs.geometry.attributes.color;
    if (!col || ghost) return;
    // Dyed cloth is a little greyer than paint in the same colour. The cloth's sheet is a pale grey.
    _c.setHex(team?.primaryHex ?? 0xb0160a);
    const grey = (_c.r * 0.3 + _c.g * 0.5 + _c.b * 0.2) * 0.9 + 0.035;
    _c.setRGB(lerp(_c.r, grey, 0.26), lerp(_c.g, grey, 0.26), lerp(_c.b, grey, 0.26)).multiplyScalar(mats.suit.map ? 0.41 : 0.34);
    for (let i = 0; i < suitShade.length; i++) col.setXYZ(i, _c.r * suitShade[i], _c.g * suitShade[i], _c.b * suitShade[i]);
    col.needsUpdate = true;
  };
  let crumbs = 0, worn = 0;
  const setDetail = (next) => {
    const q = QUALITY[next] ?? 1;
    level = next;
    for (const m of [...Object.values(part), feet.brake.bootMesh, feet.throttle.bootMesh, feet.brake.pedalMesh, feet.throttle.pedalMesh]) m?.geometry.dispose();
    part.legs.geometry = merge([buildLeg(1, q, floorY), buildLeg(-1, q, floorY), buildHem(1, q), buildHem(-1, q), buildLap(q), ...(ghost ? [buildAnkle(1, q), buildAnkle(-1, q)] : [])]);
    suitShade.length = 0;
    const col = part.legs.geometry.attributes.color;
    for (let i = 0; i < col.count; i++) suitShade.push(col.getX(i));
    dress();
    for (const f of Object.values(feet)) f.bootMesh.geometry = buildBoot(f.s, q, look);
    part.seat.geometry = buildSeat(q, floorY);
    if (ghost) return;
    part.lapLeft.geometry = buildLapBelt(1, q); part.lapRight.geometry = buildLapBelt(-1, q);
    part.threads.geometry = buildThreads(q); part.adjusters.geometry = buildAdjusters(q);
    part.joint.geometry = buildJoint();
    // The boots' collars and ankles go with the piping: the same plain cloth, and one mesh less
    part.piping.geometry = merge([buildPiping(1, q, look.piping, floorY), buildPiping(-1, q, look.piping, floorY), buildAnkle(1, q), buildAnkle(-1, q)]);
    for (const t of tails) { t.mesh.geometry.dispose(); t.mesh.geometry = buildBeltTail(q); }
    part["tub skin"].geometry = buildLiner({ floorY, q });
    const fit = buildFittings({ floorY, q, look });
    part["tub fittings"].geometry = fit.hard; part["tub metal"].geometry = fit.metal; part["tub padding"].geometry = fit.soft;
    crumbs = q > 0.5 ? 140 : 0;
    part["floor crumbs"].geometry = buildCrumbs(floorY, crumbs || 1); // never an empty geometry: other code measures every mesh
    part["floor crumbs"].visible = crumbs > 0;
    part["floor crumbs"].geometry.setDrawRange(0, Math.round(crumbs * worn) * 12);
    feet.brake.pedalMesh.geometry = buildPedal("brake", q);
    feet.throttle.pedalMesh.geometry = buildPedal("throttle", q);
  };
  setDetail(level);
  const pose = (f, amount) => {
    f.boot.rotation.x = f.rest + f.travel * amount;
    if (f.pedal) f.pedal.rotation.x = f.rest + f.travel * amount;
  };
  pose(feet.brake, 0); pose(feet.throttle, 0);
  return {
    tub, legs, seat, setDetail,
    /** Belts, cushions and buckle are the car's own: let everything under `root` answer the dark as the tub does. */
    answerDark(root) { if (!ghost) root.traverse((o) => { if (o.isMesh) for (const mat of [].concat(o.material)) answersDark(mat, dark); }); },
    /** For the car's night fill: how strongly each material answers the glow of the display. */
    nightMaterials: mats ? Object.values(mats).map((mat) => ({ mat, peak: 0.07 })) : [],
    /** Feet and pedals follow the inputs, the column's joint the steering wheel (`steer`, rad); `wear` (0..1 over a race) lets crumbs gather on the floor; `glow` (0..1) is how dark it is around the car; `wet` (0..1) how wet the circuit is. */
    update({ throttle = 0, brake = 0, wear = 0, latG = 0, lonG = 0, speed = 0, timeSec = 0, glow = 0, steer = 0, wet: rain = 0 }) {
      dark.value = smooth(glow);
      wet.value = clamp01(rain);
      pose(feet.throttle, clamp01(throttle));
      pose(feet.brake, clamp01(brake));
      if (joint) joint.rotation.z = steer;
      // Belt ends: thrown outwards in a corner, forwards under braking, and shaken by the car at speed
      const buzz = Math.min(1, speed / 70) * 0.035;
      for (let i = 0; i < tails.length; i++) {
        const t = tails[i], shake = buzz * (Math.sin(timeSec * (41 + i * 7)) + 0.6 * Math.sin(timeSec * (67 + i * 5) + i));
        // They lift off the belt and swing a little to the side, never through it nor into the adjuster's cheeks
        t.hang.quaternion.copy(t.rest).multiply(_turn.setFromEuler(_lean.set(-Math.abs(shake) * 0.5 - Math.max(0, lonG) * 0.02, 0, Math.max(-0.07, Math.min(0.07, latG * 0.02 + shake * 0.4)))));
      }
      if (crumbs && Math.abs(wear - worn) > 0.01) { worn = clamp01(wear); part["floor crumbs"].geometry.setDrawRange(0, Math.round(crumbs * worn) * 12); }
    },
    setTeam(next) {
      team = next; look = teamLook(next);
      if (ghost) return;
      setDetail(level);
    },
    triangles() {
      let n = 0;
      for (const root of [tub, legs, seat]) root.traverse((o) => { if (o.isMesh && o.geometry.index) n += o.geometry.index.count / 3; });
      return n;
    },
  };
}
