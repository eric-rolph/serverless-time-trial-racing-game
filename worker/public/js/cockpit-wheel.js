/**
 * cockpit-wheel.js: the steering wheel of the player's car, built from measured parts.
 *
 * Sizes come from photographs of real wheels with the overall width as the known size (280 mm): one pixel of the
 * main reference was 0.431 mm. They are noted in millimetres as the driver sees the wheel: u to the right, v up from
 * the steering axis, depth towards the driver. Numbers marked "est." could not be measured in a photograph.
 * The wheel itself lies in the frame of the rim: x to the driver's left, y up, the face towards -z.
 */
import * as THREE from "../vendor/three.module.js";

const MM = 0.001;
// Depths in mm, negative towards the driver.
const Z_PLATE = -12, PLATE_THICK = 4;          // carbon front plate (thickness est.)
const Z_POD = -16.5;                           // top of the raised button housings, 4.5 mm proud (est.)
const Z_BACK = 14;                             // back cover of the electronics housing (est. from side views)
const SCREEN = { v: 56, w: 88, h: 44, frameW: 97, frameH: 59, zFrame: -17, zGlass: -16.1, zPicture: -13.4 }; // frame measured 94 x 60
const LIGHTS = { v: 90.6, pitch: 6.2, lens: 2.1 };   // 15 lamps, 6.2 mm apart, 4 mm lenses
const FLAGS = { u: 67, v: [82, 75.5, 69] };          // two columns of three, 6.5 mm apart
// Six buttons a side on a line that leans inwards: [u, v, big]. Caps 11 mm, the top one 15 mm; guards 18 and 23 mm.
// The columns stand close to the grips, as on a real wheel: a thumb that lies on the grip only has to lean over.
const BUTTON_PLACES = [[88, 76, 1], [86, 53, 0], [80, 32, 0], [72, 10, 0], [71, -12, 0], [68, -33, 0]];
// What each cap says and does: left column first (driver's left), top to bottom. `live` names the game state it follows.
// Every one stands for something the game has. Three letters at most, so that they can be read from the seat:
// R reverse, BST battery boost, RAD a question to the engineer, BB brake balance (set in the garage), LCH launch,
// MRK save a practice point, PIT limiter, WNG open wings, PG display page, BOX stop on this lap, WET rain light.
// What a driver presses on the way lies in the upper four rows, where his thumb gets to.
const BUTTONS = [
  { text: "R", hex: 0x2fae4a, ink: "#fff", live: "reverse" },
  { text: "BST", hex: 0x8a3fc4, ink: "#fff", live: "boost" },
  { text: "RAD", hex: 0xe8892a, ink: "#111", live: "radio" },
  { text: "MRK", hex: 0xe9ebee, ink: "#111", live: "mark" },
  { text: "BB+", hex: 0x9fd7e6, ink: "#111", live: "biasUp" },
  { text: "LCH", hex: 0xd9482b, ink: "#fff", live: "launch" },
  { text: "PIT", hex: 0xf0c81e, ink: "#111", live: "pit" },
  { text: "WNG", hex: 0x2a6fd6, ink: "#fff", live: "wing" },
  { text: "PG", hex: 0x2fae4a, ink: "#fff", live: "page" },
  { text: "BOX", hex: 0xe9ebee, ink: "#111", live: "box" },
  { text: "BB\u2212", hex: 0x9fd7e6, ink: "#111", live: "biasDown" },
  { text: "WET", hex: 0xd0d4da, ink: "#111", live: "rain" },
];
// Four rotaries around the centre one: [u, v, ring colour, label, the setting it stands at, its scale]. Skirt 24 mm, knob 15 mm.
// They show how the car is set up: wings and gear ratios from the garage, traction control and ABS from the driving help.
// The controls of the coming hybrid physics (recovery, differential) take their places in this table: controls.md of the lane.
const STEPS = { at: value => value * .55, marks: [-3, -2, -1, 0, 1, 2, 3].map(n => [n, n > 0 ? "+" + n : String(n)]) };
const SWITCH = { at: value => value ? .65 : -.65, marks: [[0, "OFF"], [1, "ON"]] };
const ROTARIES = [
  [-31, 1, 0xb3261e, "AERO", "aero", STEPS], [31, 1, 0x1f6fb0, "RATIO", "ratio", STEPS],
  [-30, -38, 0x9aa4b2, "TC", "tc", SWITCH], [30, -38, 0xc0983a, "ABS", "abs", SWITCH],
];
const CENTRE = { u: 0, v: -17, ring: 20 };           // page selector, coloured ring 40 mm
// Fields of its ring, clockwise from the top. The pages of the display lie around the top, the first one two fields left.
const RING_WORDS = ["ERS", "BRK", "RACE", "DMG", "", "", "", "", "", "", "", "", "", "", "DRV", "TYRE"];
const RING_HEX = ["#2f9e44", "#e8e8e8", "#c8281e", "#e8892a", "#1d1d1f", "#2b2d31", "#1d1d1f", "#2b2d31", "#1d1d1f", "#2b2d31", "#1d1d1f", "#2b2d31", "#1d1d1f", "#2b2d31", "#2a6fd6", "#f0c81e"];
const THUMBWHEEL = { u: 90, v: 2, r: 7, w: 8 };      // ribbed wheels in slots beside the fourth button
const THUMB_ROTARY = { u: 120, v: 64, r: 11 };       // drums on the ears, 24 mm: what the screen shows, height of the seat
const DRUM_MARKS = 12;
// Centre line of a grip [u, v, depth]: 32 mm across and 37 mm deep, a horn turning in under the plate. It bows
// outwards, widest where the palm lies; its top runs in under the drum on the ear, its foot ends in a clamp on the
// lower edge of the plate.
const GRIP_LINE = [[116, 52, -2], [119.5, 40, 0], [121.8, 20, 1], [122.2, -8, 2], [121, -34, 2], [118, -52, 2], [110.5, -69, 1], [96, -79, 0], [80, -81, -1], [68, -80, -1.5]];
// The oval swells by `palm` mm under the palm and is `slim` thinner towards both ends (from 22 to 50 mm from the palm)
const GRIP_FORM = { palm: 2.2, palmAt: -8, palmWide: 26, slim: .1 };
/** Where the hands sit and what they reach, in metres in the frame of the rim (x to the driver's left). The right side mirrors x. */
export const WHEEL_GRIP = {
  x: .1228, y: -.008, z: .002, halfWidth: .0158, halfDepth: .0186,
  // Its upright part for the hands: the middle of the oval [y, x] from below upwards, and how the oval changes
  line: GRIP_LINE.slice(0, 6).reverse().map(([u, v]) => [v * MM, u * MM]), form: GRIP_FORM,
  fingerRidges: [.012, -.008, -.028], thumbRest: [.114, .030, -.014],
  // What the gloves were made for; the hand paths around the rim scale by these
  scaleX: .1228 / .141, lowerArch: .090 / .097,
  // Where the fingers find the left paddles at rest, read from the built blades: [from, to] in x, y and z (z: front and back face)
  shiftPad: { x: [.076, .121], y: [-.013, .039], z: [.0255, .0306] },
  clutchPad: { x: [.057, .110], y: [-.054, -.029], z: [.0265, .0296] },
  plateFront: -.012,
  // Caps under the thumb from above downwards [x, y]
  buttons: BUTTON_PLACES.map(([u, v]) => [u * MM, v * MM]),
  // The drum on the ear above the thumb: [x, y, radius, how far it stands off the plate]
  thumbDrum: [THUMB_ROTARY.u * MM, THUMB_ROTARY.v * MM, .013, .0112],
  // The opening in the plate beside the grip, where the thumb hooks in: [from, to] in x and y
  thumbHole: { x: [.094, .1108], y: [.019, .041], z: [0, 0] },
  // Outer edge of the raised button housing beside the thumb: [y, x] from below upwards, and the depth of its face
  podEdge: [[.018, .090], [.036, .091], [.045, .096], [.066, .101], [.091, .101]], podFront: -.0165,
};
const PADDLE = { pivot: [30, 12, 19], reach: 91, pull: .075, clutchPivot: [28, -40, 19] };
const TRAVEL = 1.5; // mm a cap goes down
const WEAVE = .024; // m of cloth to one tile of 32 tows: .75 mm to a tow, as fine as the cloth of a real wheel reads

const quality = level => level === "low" ? .36 : level === "medium" ? .62 : 1;
const paper = (w, h) => {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d");
  return ctx?.measureText && ctx.createImageData ? { cv, ctx } : null; // a page without a real canvas gets plain materials
};

/** Collects many small solids into one mesh. Colours are per corner, so one material draws them all. */
class Part {
  constructor(colours = false) { this.p = []; this.n = []; this.t = []; this.c = colours ? [] : null; this.i = []; }
  add(geo, matrix = null, hex = 0xffffff, weave = false) {
    const pos = geo.attributes.position, uv = geo.attributes.uv, base = this.p.length / 3;
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const nor = geo.attributes.normal, flip = matrix && matrix.determinant() < 0;
    if (matrix) _n3.getNormalMatrix(matrix);
    _c.set(hex);
    for (let k = 0; k < pos.count; k++) {
      _v.fromBufferAttribute(pos, k); _w.fromBufferAttribute(nor, k);
      if (matrix) { _v.applyMatrix4(matrix); _w.applyMatrix3(_n3).normalize(); }
      this.p.push(_v.x, _v.y, _v.z); this.n.push(_w.x, _w.y, _w.z);
      // The weave lies flat on every face of a plate
      if (weave) Math.abs(_w.z) > .5 ? this.t.push(_v.x / WEAVE, _v.y / WEAVE) : Math.abs(_w.x) > Math.abs(_w.y) ? this.t.push(_v.y / WEAVE, _v.z / WEAVE) : this.t.push(_v.x / WEAVE, _v.z / WEAVE);
      else this.t.push(uv ? uv.getX(k) : 0, uv ? uv.getY(k) : 0);
      this.c?.push(_c.r, _c.g, _c.b);
    }
    const n = geo.index ? geo.index.count : pos.count, at = k => base + (geo.index ? geo.index.getX(k) : k);
    for (let k = 0; k < n; k += 3) flip ? this.i.push(at(k), at(k + 2), at(k + 1)) : this.i.push(at(k), at(k + 1), at(k + 2));
    geo.dispose();
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.t, 2));
    if (this.c) g.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _n3 = new THREE.Matrix3(), _c = new THREE.Color(), _m = new THREE.Matrix4(), _hsl = { h: 0, s: 0, l: 0 };
const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(1, 1, 1);
/** A place in the frame of the rim from the driver's u, v and depth in mm, with a turn about the axes. */
const put = (m, u, v, z, rx = 0, ry = 0, rz = 0) => m.compose(_v.set(-u * MM, v * MM, z * MM), _q.setFromEuler(_e.set(rx, ry, rz)), _s);
const at = (...place) => put(new THREE.Matrix4(), ...place);

/** Rounds every corner of an outline given in mm; returns points in metres as the rim sees them (x = -u). */
function rounded(points, radius, steps) {
  const out = [], n = points.length;
  for (let k = 0; k < n; k++) {
    const [ax, ay] = points[(k + n - 1) % n], [bx, by] = points[k], [cx, cy] = points[(k + 1) % n];
    const inLen = Math.hypot(ax - bx, ay - by), outLen = Math.hypot(cx - bx, cy - by);
    const r = Math.min(radius, inLen * .45, outLen * .45);
    const p0 = [bx + (ax - bx) / inLen * r, by + (ay - by) / inLen * r], p1 = [bx + (cx - bx) / outLen * r, by + (cy - by) / outLen * r];
    for (let j = 0; j <= steps; j++) {
      const t = j / steps, m = 1 - t;
      out.push(new THREE.Vector2(-(m * m * p0[0] + 2 * m * t * bx + t * t * p1[0]) * MM, (m * m * p0[1] + 2 * m * t * by + t * t * p1[1]) * MM));
    }
  }
  return out;
}
const mirrored = half => [...half, ...half.slice().reverse().filter(([u]) => u !== 0).map(([u, v]) => [-u, v])];
const flipped = points => points.map(([u, v]) => [-u, v]).reverse();
const circle = (u, v, r, steps) => Array.from({ length: steps }, (_, k) =>
  new THREE.Vector2(-(u + Math.cos(k / steps * 2 * Math.PI) * r) * MM, (v + Math.sin(k / steps * 2 * Math.PI) * r) * MM));
/** A plate with real thickness and a chamfered edge: its face at depth `z` mm, `thick` mm away from the driver. */
function slab(outline, holes, z, thick, chamfer) {
  const shape = new THREE.Shape(outline);
  for (const hole of holes) shape.holes.push(new THREE.Path(hole));
  const c = chamfer * MM;
  return new THREE.ExtrudeGeometry(shape, { depth: thick * MM - 2 * c, steps: 1, curveSegments: 1, bevelEnabled: c > 0,
    bevelThickness: c, bevelSize: c, bevelOffset: -c, bevelSegments: 1 }).translate(0, 0, z * MM + c);
}
/** A turned part about the axis towards the driver. Profile points [radius, height, fluted] in mm, from the outer foot
 *  over the top to the middle; a point given twice makes a sharp edge. Fluted points alternate in radius: knurling. */
function turned(profile, steps, flute = 0) {
  const pos = [], idx = [], rows = profile.length, cols = steps + 1;
  for (const [r, h, f] of profile) for (let k = 0; k <= steps; k++) {
    const a = k / steps * 2 * Math.PI, rr = (f && (k & 1) ? r - flute : r) * MM;
    pos.push(Math.cos(a) * rr, Math.sin(a) * rr, -h * MM);
  }
  for (let j = 0; j + 1 < rows; j++) {
    if (profile[j][0] === profile[j + 1][0] && profile[j][1] === profile[j + 1][1]) continue;
    for (let k = 0; k < steps; k++) {
      const a = j * cols + k, b = a + cols;
      if (profile[j + 1][0] > 0) idx.push(a, b, b + 1);
      if (profile[j][0] > 0) idx.push(a, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  if (flute) return facets(g); // facets keep the knurling crisp
  g.computeVertexNormals();
  // The seam shares its normals, so that no line shows on a round part
  const nor = g.attributes.normal;
  for (let j = 0; j < rows; j++) {
    const a = j * cols, b = a + steps;
    _v.fromBufferAttribute(nor, a).add(_w.fromBufferAttribute(nor, b)).normalize();
    nor.setXYZ(a, _v.x, _v.y, _v.z); nor.setXYZ(b, _v.x, _v.y, _v.z);
  }
  return g;
}
function facets(g) {
  const flat = g.index ? g.toNonIndexed() : g;
  if (flat !== g) g.dispose();
  flat.computeVertexNormals();
  return flat;
}
const box = (w, h, d) => new THREE.BoxGeometry(w * MM, h * MM, d * MM);

/** How thick the grip is at height y (mm): [mm added under the palm, factor towards the ends]. */
export const gripForm = y => [GRIP_FORM.palm * Math.exp(-(((y - GRIP_FORM.palmAt) / GRIP_FORM.palmWide) ** 2)),
  1 - GRIP_FORM.slim * THREE.MathUtils.smoothstep(Math.abs(y - GRIP_FORM.palmAt), 22, 50)];
/** A point on a grip: `t` along its length, `th` round it, `grow` mm outside its surface. */
function gripPoint(curve, s, t, th, grow, out) {
  const c = curve.getPointAt(t, _gc), tan = curve.getTangentAt(t, _gt);
  _go.set(tan.y, -tan.x, 0).multiplyScalar(-s).normalize();
  _gb.set(0, 0, 1).addScaledVector(tan, -tan.z).normalize();
  const y = c.y / MM, upright = THREE.MathUtils.smoothstep(Math.abs(c.x) / MM, 104, 118), bump = (x, mid, wide) => Math.exp(-(((x - mid) / wide) ** 2));
  const [palm, slim] = gripForm(y), horn = 1 - .14 * (1 - upright);
  const a = (WHEEL_GRIP.halfWidth / MM * slim + palm * upright) * horn, b = (WHEEL_GRIP.halfDepth / MM * slim + palm * upright) * horn;
  const cos = Math.cos(th), sin = Math.sin(th);
  // An oval with flatter sides than an ellipse
  const e = 1 / Math.pow(Math.pow(Math.abs(cos / a), 2.6) + Math.pow(Math.abs(sin / b), 2.6), 1 / 2.6);
  const thumb = 3.6 * bump(y, 31, 9) * upright * Math.max(0, Math.cos(th - 3.95)) ** 3;       // towards the driver and the plate
  const ridges = WHEEL_GRIP.fingerRidges.reduce((sum, at) => sum + bump(y, at / MM, 3.4), 0);
  const fingers = 1.9 * ridges * upright * Math.max(0, Math.cos(th - 1.95)) ** 2;              // behind, towards the plate
  const r = (e + thumb + fingers + grow) * MM;
  return out.set(c.x + (_go.x * cos + _gb.x * sin) * r, c.y + (_go.y * cos + _gb.y * sin) * r, c.z + (_go.z * cos + _gb.z * sin) * r);
}
const _gc = new THREE.Vector3(), _gt = new THREE.Vector3(), _go = new THREE.Vector3(), _gb = new THREE.Vector3();
const gripCurve = s => new THREE.CatmullRomCurve3(GRIP_LINE.map(([u, v, z]) => new THREE.Vector3(s * u * MM, v * MM, z * MM)), false, "centripetal");
/** Rings of points round a grip made into a skin; `rows` are [t, grow, scale], and a row given twice makes a sharp edge. */
function gripSkin(s, rows, around) {
  const curve = gripCurve(s), pos = [], uvs = [], idx = [], cols = around + 1, p = new THREE.Vector3();
  for (const [t, grow, scale = 1] of rows) for (let k = 0; k <= around; k++) {
    gripPoint(curve, s, t, k / around * 2 * Math.PI, grow, p);
    if (scale !== 1) p.sub(curve.getPointAt(t, _w)).multiplyScalar(scale).add(_w);
    pos.push(p.x, p.y, p.z);
    uvs.push(k / around, t);
  }
  for (let j = 0; j + 1 < rows.length; j++) {
    if (rows[j][0] === rows[j + 1][0] && rows[j][1] === rows[j + 1][1] && (rows[j][2] ?? 1) === (rows[j + 1][2] ?? 1)) continue;
    for (let k = 0; k < around; k++) {
      const a = j * cols + k, b = a + cols;
      s > 0 ? idx.push(a, b + 1, b, a, a + 1, b + 1) : idx.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const nor = g.attributes.normal;
  for (let j = 0; j < rows.length; j++) {
    const a = j * cols, b = a + around;
    _v.fromBufferAttribute(nor, a).add(_w.fromBufferAttribute(nor, b)).normalize();
    nor.setXYZ(a, _v.x, _v.y, _v.z); nor.setXYZ(b, _v.x, _v.y, _v.z);
  }
  return g;
}
/**
 * One moulded grip: an oval that swells under the palm, with a rest for the thumb and ridges between the fingers
 * behind. Its top is rounded off under the drum; its foot closes inside the clamp.
 */
function grip(s, rings, around) {
  const rows = [[0, 0, 0], [.003, 0, .55], [.01, 0, .86]];
  for (let k = 0; k <= rings; k++) rows.push([.022 + .978 * k / rings, 0]);
  rows.push([1, 0, 0]);
  return gripSkin(s, rows, around);
}
/** The clamp that holds the foot of a grip on the plate: a chamfered band 9 mm long and 1.9 mm proud. */
function gripClamp(s, around) {
  const long = gripCurve(s).getLength() / MM, from = 1 - 9 / long, to = .999, c = 1.1 / long;
  return gripSkin(s, [[from, 0], [from, 1.2], [from, 1.2], [from + c, 1.9], [from + c, 1.9], [to - c, 1.9], [to - c, 1.9], [to, 1.2], [to, 1.2], [to, 0]], around);
}

/**
 * A paddle cut from thin carbon plate: outline in mm from its pivot outwards, bent back to pass behind the grip.
 * It is built as bars lofted along its length, section by section, so that faces and chamfers follow the bend and
 * the outline point by point; a slot splits it into an upper and a lower bar.
 */
function paddle(s, outline, slot, f, behind) {
  const pts = rounded(outline.map(([x, y]) => [-x, y]), 3, Math.max(1, Math.round(4 * f))).map(p => [p.x / MM, p.y / MM]);
  const THICK = 2.6, xs = pts.map(p => p[0]), x0 = Math.min(...xs) + .05, x1 = Math.max(...xs) - .05;
  // Lowest and highest point of the outline at x
  const span = x => {
    let low = Infinity, high = -Infinity;
    for (let k = 0; k < pts.length; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[(k + 1) % pts.length];
      if ((ax - x) * (bx - x) > 0 || ax === bx) continue;
      const y = ay + (by - ay) * (x - ax) / (bx - ax);
      low = Math.min(low, y); high = Math.max(high, y);
    }
    return [low, high];
  };
  const line = ([[xa, ya], [xb, yb]], x) => ya + (yb - ya) * (x - xa) / (xb - xa);
  const pos = [], uv = [], idx = [];
  const bar = (from, to, low, high) => {
    const n = Math.max(3, Math.round((to - from) / 2.4 * f)), rings = [];
    for (let k = 0; k <= n; k++) {
      const x = from + (to - from) * k / n, a = low(x), b = Math.max(high(x), a + .3), c = Math.min(.9, (b - a) * .3);
      const rise = THREE.MathUtils.smoothstep(x, 6, 52), curl = Math.max(0, x - 62) / 30, z = behind * rise - 3.2 * curl * curl;
      rings.push([x, z, [[a + c, 0], [b - c, 0], [b, c], [b, THICK - c], [b - c, THICK], [a + c, THICK], [a, THICK - c], [a, c]]]);
    }
    const put = (x, z, [y, d]) => { pos.push(x * MM, y * MM, (z + d) * MM); uv.push(x * MM / WEAVE, y * MM / WEAVE); return pos.length / 3 - 1; };
    // Eight faces around, each with corners of its own, so that the chamfers stay crisp
    for (let side = 0; side < 8; side++) {
      const base = pos.length / 3;
      for (const [x, z, ring] of rings) { put(x, z, ring[side]); put(x, z, ring[(side + 1) % 8]); }
      for (let k = 0; k < n; k++) { const a = base + 2 * k; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
    }
    for (const [end, flip] of [[rings[0], true], [rings[n], false]]) {
      const base = pos.length / 3;
      for (const corner of end[2]) put(end[0], end[1], corner);
      for (let k = 1; k < 7; k++) flip ? idx.push(base, base + k + 1, base + k) : idx.push(base, base + k, base + k + 1);
    }
  };
  const low = x => span(x)[0], high = x => span(x)[1];
  if (slot && f > .5) {
    const [a, b, c, d] = slot, from = a[0], to = b[0];
    bar(x0, from, low, high); bar(to, x1, low, high);
    bar(from, to, low, x => line([a, b], x)); bar(from, to, x => line([d, c], x), high);
  } else bar(x0, x1, low, high);
  const g = new THREE.BufferGeometry();
  if (s < 0) {
    for (let k = 0; k < pos.length; k += 3) pos[k] = -pos[k];
    for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; }
  }
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const SHIFT_BLADE = [[-8, -6], [10, -7], [40, -9], [54, -17], [64, -24], [84, -25], [90, -18], [91, 10], [87, 24], [76, 28], [62, 26], [52, 17], [38, 10], [10, 8], [-8, 7]];
const SHIFT_SLOT = [[16, -3.5], [36, -4.5], [36, 5], [16, 3.5]];
const CLUTCH_BLADE = [[-6, -5], [30, -6], [48, -12], [72, -14], [78, -6], [76, 8], [60, 12], [44, 9], [28, 6], [-6, 5]];

// Outlines of the plates, right half as the driver sees it, in mm.
// Its edge crosses a grip only once, level, under the ear; below that it runs inside the rubber
const PLATE = [[0, 98], [86, 98], [99, 93], [110, 82], [131, 73], [140, 61], [140.5, 46], [136, 40], [122, 40], [122, 20], [122, -20], [120, -52], [112, -70], [98, -80], [74, -84], [60, -80], [40, -76], [0, -76]];
// The outer edge of both openings lies inside the grip, so that the rubber itself bounds them
const HOLE_UPPER = [[95, 43], [104, 44], [114, 38], [115, 20], [110, 16], [95, 16], [92, 20], [92, 38]];
const HOLE_LOWER = [[84, -12], [110, -12], [115, -18], [115, -44], [110, -57], [100, -65], [84, -64], [78, -56], [80, -20]];
const POD = [[61, 91], [96, 91], [102, 85], [101, 66], [96, 45], [91, 36], [90, 18], [101, 16], [101, -12], [86, -14], [83, -38], [77, -47], [59, -47], [55, -38], [56, 0], [59, 30], [61, 52]];
const HOUSING = [[0, 86], [72, 86], [80, 78], [80, 18], [74, 8], [74, -52], [62, -66], [0, -66]];
const PLATE_SCREWS = [[20, -71], [52, -73], [136, 50], [107, 77]], POD_SCREWS = [[61, -41], [66, 62]];

const drumPlace = side => at(side * THUMB_ROTARY.u, THUMB_ROTARY.v, Z_PLATE, -.22, side * .3, 0);

/** Every solid of the wheel at one level of detail. */
function shapes(level) {
  const f = quality(level), seg = (n, least = 6) => Math.max(least, Math.round(n * f)), fine = f > .5, full = f > .9;
  const carbon = new Part(), matte = new Part(true), metal = new Part(true);
  const BLACK = 0x0b0b0c, POD_BLACK = 0x121214, STEEL = 0x7d828a, DARK = 0x2a2d33;
  const screwHoles = (list, steps) => fine ? list.flatMap(([u, v]) => [circle(u, v, 2.7, steps), circle(-u, v, 2.7, steps)]) : [];
  const corner = seg(4, 1);

  // Front plate with its four openings and the counterbores of its screws
  const holes = [HOLE_UPPER, HOLE_LOWER].flatMap(h => [rounded(h, 5, corner).reverse(), rounded(flipped(h), 5, corner).reverse()]);
  carbon.add(slab(rounded(mirrored(PLATE), 5, corner), [...holes, ...screwHoles(PLATE_SCREWS, seg(12, 6))], Z_PLATE, PLATE_THICK, .8), null, 0xffffff, true);
  // Housing behind it, with cooling slots over the display electronics
  const slots = [];
  if (fine) for (const side of [1, -1]) for (let k = 0; k < 5; k++) {
    const v = 44 + k * 7, slot = [[side * 44, v - 1.6], [side * 68, v - 1.6], [side * 68, v + 1.6], [side * 44, v + 1.6]];
    slots.push(rounded(side > 0 ? slot : slot.reverse(), 1.5, 2).reverse());
  }
  carbon.add(slab(rounded(mirrored(HOUSING), 4, corner), slots, Z_PLATE + PLATE_THICK, Z_BACK - Z_PLATE - PLATE_THICK, 1.6), null, 0xffffff, true);
  if (fine) matte.add(box(150, 44, .4), at(0, 58, Z_BACK - 9), 0x050506); // the dark inside behind the slots

  // Raised housings of the two button columns
  for (const side of [1, -1]) {
    const outline = side > 0 ? POD : flipped(POD);
    const bores = fine ? POD_SCREWS.map(([u, v]) => circle(side * u, v, 2.6, seg(10, 6))) : [];
    matte.add(slab(rounded(outline, 3.5, corner), bores, Z_POD, Z_PLATE - Z_POD, .9), null, POD_BLACK);
  }
  // Display frame, and the strip of the shift lights with a bore for every lens
  const { v: sv, w: sw, h: sh, frameW, frameH, zFrame } = SCREEN;
  const rect = (u, v, w, h) => [[u - w / 2, v + h / 2], [u + w / 2, v + h / 2], [u + w / 2, v - h / 2], [u - w / 2, v - h / 2]];
  matte.add(slab(rounded(rect(0, sv + .5, frameW, frameH), 3, corner), [rounded(rect(0, sv, sw + 1.6, sh + 1.6), 1.2, 2).reverse()], zFrame, Z_PLATE - zFrame, 1.1), null, 0x101012);
  const bores = full ? Array.from({ length: 15 }, (_, k) => circle((k - 7) * LIGHTS.pitch, LIGHTS.v, 2.55, 10)) : [];
  matte.add(slab(rounded(rect(0, LIGHTS.v, 98, 9), 2.5, corner), bores, Z_POD, Z_PLATE - Z_POD, .7), null, BLACK);

  // Buttons: a ring guard round every cap, with a gap for its travel
  const guard = big => turned([[big ? 11.6 : 9.2, 0], [big ? 11.6 : 9.2, 2.1], [big ? 10.7 : 8.4, 3], [big ? 9.2 : 7, 3], [big ? 8.2 : 6.25, 2.3], [big ? 8.2 : 6.25, -.4]], seg(28, 10));
  for (const side of [1, -1]) for (const [u, v, big] of BUTTON_PLACES) matte.add(guard(big), at(side * u, v, Z_POD), BLACK);
  // Lamp bezels of the flag columns
  for (const side of [1, -1]) for (const v of FLAGS.v) matte.add(turned([[3.1, 0], [3.1, .7], [2.5, .9], [2.3, .2]], seg(14, 8)), at(side * FLAGS.u, v, Z_POD), BLACK);

  // Rotaries: knurled skirt, anodised ring; the knob itself turns and is drawn apart
  const skirt = (r, h) => turned([[r, 0, 1], [r, h * .8, 1], [r - .9, h], [r - 3, h]], seg(72, 20) & ~1, fine ? .45 : 0);
  for (const [u, v, hex] of ROTARIES) {
    metal.add(skirt(12, 3.6), at(u, v, Z_PLATE), DARK);
    metal.add(turned([[9.4, 0], [9.4, .9], [8.6, 1.3], [7.4, 1.3]], seg(32, 12)), at(u, v, Z_PLATE - 3.6), hex);
  }
  metal.add(skirt(10.6, 3.2), at(CENTRE.u, CENTRE.v, Z_PLATE), DARK);
  metal.add(turned([[8.4, 0], [8.4, .9], [7.7, 1.3], [6.8, 1.3]], seg(32, 12)), at(CENTRE.u, CENTRE.v, Z_PLATE - 3.2), 0x19b8c8);

  // Thumb wheels: a block with a slot on the spoke, the ribbed wheel is drawn apart
  for (const side of [1, -1]) {
    const u = side * THUMBWHEEL.u, v = THUMBWHEEL.v;
    matte.add(slab(rounded(rect(u, v, 15, 21), 2.2, corner), [rounded(rect(u, v, 9.4, 15), 1, 1).reverse()], Z_POD - 2.6, 2.6, .6), null, BLACK);
  }
  // Thumb rotaries on the ears: a drum leaning towards the thumb, with an index line
  for (const side of [1, -1]) {
    const place = drumPlace(side);
    matte.add(turned([[13, 0], [13, 3], [11.6, 4.2], [0, 4.2]], seg(28, 10)), place, BLACK);
    metal.add(turned([[THUMB_ROTARY.r, 4, 1], [THUMB_ROTARY.r, 10, 1], [THUMB_ROTARY.r - 1.2, 11.2], [0, 11.2]], seg(48, 16) & ~1, fine ? .55 : 0), place, DARK);
    matte.add(box(1.5, 2.4, .7), place.clone().multiply(at(0, 12.1, -3.8)), 0xf2c21a); // fixed index beside the numbers
  }

  // Screws sit below the surface in their bores
  const head = () => new Part().add(turned([[2.2, 0], [2.2, .5], [1.9, .8], [1.2, .8]], seg(14, 8))).add(turned([[1.2, .8], [1.2, .2], [0, .2]], 6)).build();
  if (fine) for (const side of [1, -1]) {
    for (const [u, v] of PLATE_SCREWS) metal.add(head(), at(side * u, v, Z_PLATE + 2.2), STEEL);
    for (const [u, v] of POD_SCREWS) metal.add(head(), at(side * u, v, Z_POD + 1.6), STEEL);
  }

  // Behind: flange for the quick release, pivots, stops with magnets, plug, cover screws
  metal.add(turned([[37, 0], [37, 1.6], [35.4, 2.4], [29, 2.4], [29, 0]], seg(48, 16)), at(0, -4, Z_BACK, Math.PI), 0x3a3d44);
  for (let k = 0; k < 6 && fine; k++) {
    const a = (k + .5) / 6 * 2 * Math.PI;
    metal.add(turned([[2.4, 0], [2.4, 1.6], [1.9, 2], [0, 2]], 6), at(Math.cos(a) * 32.6, -4 + Math.sin(a) * 32.6, Z_BACK + 2.2, Math.PI), STEEL);
  }
  for (const side of [1, -1]) for (const [pu, pv, pz] of [PADDLE.pivot, PADDLE.clutchPivot]) {
    matte.add(box(12, 20, pz - Z_BACK + 3), at(side * (pu - 4), pv, (pz + Z_BACK) / 2 + 1), 0x17181b);
    metal.add(new THREE.CylinderGeometry(1.7 * MM, 1.7 * MM, 25 * MM, seg(10, 6)), at(side * pu, pv, pz + 1.3), STEEL);
    if (fine) metal.add(turned([[3.2, 0], [3.2, 2.4], [2.6, 3], [0, 3]], seg(14, 8)), at(side * (pu + 24), pv - 2, Z_BACK, Math.PI), 0xd8dbe0); // magnet that holds the paddle
  }
  metal.add(turned([[7.5, 0], [7.5, 6, 1], [6.4, 7], [5, 7], [5, 5.5], [0, 5.5]], seg(24, 10) & ~1, .4), at(0, -52, Z_BACK, Math.PI), 0x8f2f2a); // socket of the cable
  if (fine) for (const [u, v] of [[70, 80], [-70, 80], [70, -46], [-70, -46], [40, -60], [-40, -60]]) metal.add(head(), at(u, v, Z_BACK + .6, Math.PI), STEEL);

  const grips = new Part();
  grips.add(grip(1, seg(88, 18), seg(30, 10))).add(grip(-1, seg(88, 18), seg(30, 10)));
  for (const side of [1, -1]) {
    matte.add(gripClamp(side, seg(30, 10)), null, 0x17181b);
    // Moulded cover of the spoke between the two openings, from the housing into the grip
    if (fine) matte.add(slab(rounded(rect(side * 101, 2, 28, 22), 3, corner), [], Z_PLATE - 1.5, 1.5, .6), null, POD_BLACK);
  }

  // Turning and moving parts, each about its own origin
  // Moulded caps, domed so that a thumb finds their middle
  const cap = turned([[5.6, -2.4], [5.6, 1.3], [5.3, 1.8], [4.3, 2.25], [2.6, 2.6], [0, 2.75]], seg(28, 10));
  const lens = turned([[LIGHTS.lens, -.6], [LIGHTS.lens, .35], [1.5, .85], [0, 1.05]], seg(12, 6));
  const knobParts = (r, h, bar) => {
    const k = new Part(true);
    k.add(turned([[r, 0], [r, h - 1.2], [r - .9, h], [0, h]], seg(28, 10)), null, 0x101113);
    if (bar) k.add(box(4.6, 2 * r - .6, 4.4), at(0, 0, -h - 1.7), 0x101113).add(box(1.2, r - .8, .3), at(0, r / 2 - .2, -h - 4), 0xf4f4f4);
    else k.add(box(3.6, r + 4.6, h + .4), at(0, (r + 4.6) / 2 - .5, -(h + .4) / 2), 0x101113).add(box(1.1, r + 3, .3), at(0, (r + 3) / 2 + .6, -h - .45), 0xf4f4f4);
    return k.build();
  };
  const ribs = seg(40, 12) & ~1;
  const thumb = new Part(true).add(facets(turned([[0, 0], [THUMBWHEEL.r, 0, 1], [THUMBWHEEL.r, THUMBWHEEL.w, 1], [0, THUMBWHEEL.w]], ribs, fine ? .7 : 0)),
    new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(THUMBWHEEL.w / 2 * MM, 0, 0), DARK).build();
  return {
    carbon: carbon.build(), matte: matte.build(), metal: metal.build(), grips: grips.build(), cap, lens,
    knob: knobParts(7.5, 9.4, false), centre: knobParts(7.2, 8.6, true), thumb,
    shift: [1, -1].map(s => paddle(s, SHIFT_BLADE, SHIFT_SLOT, f, 9)), clutch: [1, -1].map(s => paddle(s, CLUTCH_BLADE, null, f, 8)),
  };
}

// --- Printed ink: one sheet for every label ---------------------------------
function labels() {
  const sheet = paper(1024, 1024), quads = [];
  const ctx = sheet?.ctx;
  let x = 0, y = 0, row = 0;
  const cell = (w, h) => { if (x + w > 1024) { x = 0; y += row; row = 0; } const r = [x, y, w, h]; x += w; row = Math.max(row, h); return r; };
  const face = "Arial Narrow, 'Helvetica Neue', Arial, sans-serif";
  /** A quad of w x h mm at (u, v) on depth z, turned by `turn`; draws itself into its own cell of the sheet. */
  const print = (u, v, z, w, h, turn, px, draw) => {
    const r = cell(px, Math.round(px * h / w));
    if (ctx) { ctx.save(); ctx.translate(r[0], r[1]); ctx.beginPath(); ctx.rect(0, 0, r[2], r[3]); ctx.clip(); draw(ctx, r[2], r[3]); ctx.restore(); }
    quads.push({ u, v, z, w, h, turn, r });
  };
  const word = (text, ink, weight = 700, fill = .86, box = null) => (c, w, h) => {
    if (box) { c.fillStyle = box; c.beginPath(); c.roundRect(1, 1, w - 2, h - 2, h * .22); c.fill(); }
    let size = h * (box ? .7 : .92);
    c.font = `${weight} ${size}px ${face}`;
    const wide = c.measureText(text)?.width ?? 0;
    if (wide > w * fill) size *= w * fill / wide;
    c.font = `${weight} ${size}px ${face}`;
    c.fillStyle = ink; c.textAlign = "center"; c.textBaseline = "middle";
    c.fillText(text, w / 2, h / 2 + size * .04);
  };
  // Caps. A gloved thumb rubs the print off: most on the upper four of a side, which it presses on the way
  let seed = 5381;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  BUTTONS.forEach((b, k) => {
    const [u, v, big] = BUTTON_PLACES[k % 6], side = k < 6 ? -1 : 1, d = big ? 12.5 : 9.2, used = k % 6 < 4 ? 1 : .4, draw = word(b.text, b.ink, 900, .94);
    print(side * u, v, Z_POD - 2.75 - .08, d * .9, d * .52, 0, 128, (c, w, h) => {
      c.globalAlpha = .92;
      draw(c, w, h);
      c.globalAlpha = 1;
      c.globalCompositeOperation = "destination-out";
      // Never so far that a cap cannot be read from the seat
      for (let n = 0; n < 70 * used; n++) {
        // Worn most in the middle, where the thumb's pad lands
        const x = w * (.5 + (rnd() - .5) * (.5 + .5 * rnd())), y = h * (.5 + (rnd() - .5) * (.6 + .4 * rnd())), r = .5 + 2.2 * rnd() * rnd();
        c.fillStyle = `rgba(0,0,0,${(.3 + .5 * rnd()).toFixed(2)})`;
        c.fillRect(x, y, r * (1 + 2 * rnd()), r);
      }
      c.globalCompositeOperation = "source-over";
    });
  });
  // Scales under the four rotaries, each its own
  for (const [u, v, , , , scale] of ROTARIES) print(u, v, Z_PLATE - .1, 34, 34, 0, 192, (c, w) => {
    c.translate(w / 2, w / 2); c.scale(w / 256, w / 256);
    c.fillStyle = c.strokeStyle = "#e9ebee"; c.textAlign = "center"; c.textBaseline = "middle"; c.font = `800 ${scale === SWITCH ? 27 : 24}px ${face}`; c.lineWidth = 3;
    for (const [value, text] of scale.marks) {
      const a = scale.at(value), sin = Math.sin(a), cos = -Math.cos(a);
      c.fillText(text, sin * 108, cos * 108);
      c.beginPath(); c.moveTo(sin * 90, cos * 90); c.lineTo(sin * 96, cos * 96); c.stroke();
    }
  });
  // Numbers on top of the two thumb drums, leaning and turning with them under a fixed index
  const drums = [1, -1].map(side => {
    print(0, 0, -11.3, 20.5, 20.5, 0, 160, (c, w) => {
      c.translate(w / 2, w / 2); c.fillStyle = "#e9ebee"; c.textAlign = "center"; c.textBaseline = "middle"; c.font = `800 22px ${face}`;
      for (let k = 0; k < DRUM_MARKS; k++) { c.fillText(String(k + 1), 0, -w * .4); c.rotate(2 * Math.PI / DRUM_MARKS); }
    });
    quads[quads.length - 1].lean = drumPlace(side);
    return quads.length - 1;
  });
  // Coloured ring of the page selector: sixteen fields of 22.5 degrees, the three pages of the display at the top
  print(CENTRE.u, CENTRE.v, Z_PLATE - .1, 2 * CENTRE.ring, 2 * CENTRE.ring, 0, 384, (c, w) => {
    const mid = w / 2, outer = mid - 2, inner = mid * 11.2 / CENTRE.ring;
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8 - Math.PI / 2, half = Math.PI / 16;
      c.beginPath(); c.arc(mid, mid, outer, a - half, a + half); c.arc(mid, mid, inner, a + half, a - half, true); c.closePath();
      c.fillStyle = RING_HEX[k]; c.fill(); c.strokeStyle = "#0a0a0b"; c.lineWidth = 2; c.stroke();
      c.save(); c.translate(mid + Math.cos(a) * (outer + inner) / 2, mid + Math.sin(a) * (outer + inner) / 2);
      const turn = a + Math.PI / 2;
      c.rotate(k > 4 && k < 12 ? turn + Math.PI : turn);
      const light = ["#e8e8e8", "#f0c81e"].includes(RING_HEX[k]);
      c.fillStyle = light ? "#111" : "#fff"; c.textAlign = "center"; c.textBaseline = "middle";
      let size = 30; c.font = `800 ${size}px ${face}`;
      const fit = (outer + inner) / 2 * 2 * half * .9 / (c.measureText(RING_WORDS[k])?.width || 1);
      if (fit < 1) c.font = `800 ${size * fit}px ${face}`;
      c.fillText(RING_WORDS[k], 0, 1); c.restore();
    }
  });
  // Words on the plate and the housings
  const INK = "#e9ebee";
  print(0, 18.6, Z_PLATE - .1, 24, 6.6, 0, 256, word("APEX", INK, "italic 900", .96));
  for (const [u, , , text] of ROTARIES.slice(0, 2)) print(u, 21.6, Z_PLATE - .1, 17, 4.1, 0, 192, word(text, INK, 800));
  print(ROTARIES[2][0], -60, Z_PLATE - .1, 16, 6.4, 0, 160, word(ROTARIES[2][3], "#fff", 900, .9, "#8a3fc4"));
  print(ROTARIES[3][0], -60, Z_PLATE - .1, 16, 6.4, 0, 160, word(ROTARIES[3][3], "#fff", 900, .9, "#2a6fd6"));
  print(-94.5, 14.8, Z_POD - .1, 12, 4.6, 0, 160, word("BAL", INK, 900));
  print(94.5, 14.8, Z_POD - .1, 12, 4.6, 0, 160, word("MIR", INK, 900));
  print(-121.5, 47.4, Z_PLATE - .1, 14, 4.2, 0, 128, word("MODE", INK, 900));
  print(121.5, 47.4, Z_PLATE - .1, 14, 4.2, 0, 128, word("SEAT", INK, 900));
  print(0, -70.5, Z_PLATE - .1, 22, 2.6, 0, 256, word("AR-01 / 03", "#8d939c", 600));

  /** Corners of a quad, turned by `turn`: written to `put`. */
  const corners = ({ u, v, z, w, h, lean }, turn, put) => {
    const cos = Math.cos(turn), sin = Math.sin(turn);
    for (let k = 0; k < 4; k++) {
      const a = k === 1 || k === 2 ? 1 : -1, b = k > 1 ? 1 : -1, du = a * w / 2 * cos - b * h / 2 * sin, dv = a * w / 2 * sin + b * h / 2 * cos;
      _v.set(-(u + du) * MM, (v + dv) * MM, z * MM);
      if (lean) _v.applyMatrix4(lean);
      put(_v, a, b, k);
    }
  };
  const pos = [], uv = [], nor = [], idx = [];
  for (const quad of quads) {
    const { turn, r, lean } = quad, base = pos.length / 3;
    _w.set(0, 0, -1);
    if (lean) _w.transformDirection(lean);
    corners(quad, turn, (p, a, b) => {
      pos.push(p.x, p.y, p.z); nor.push(_w.x, _w.y, _w.z);
      uv.push((r[0] + (a > 0 ? r[2] : 0)) / 1024, 1 - (r[1] + (b > 0 ? 0 : r[3])) / 1024);
    });
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  let map = null;
  if (sheet) {
    map = new THREE.CanvasTexture(sheet.cv);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
  }
  return { geometry: g, map, used: y + row, turnDrum(k, turn) {
    const at = g.attributes.position;
    corners(quads[drums[k]], turn, (p, a, b, corner) => at.setXYZ(drums[k] * 4 + corner, p.x, p.y, p.z));
    at.needsUpdate = true;
  } };
}

/** 2x2 twill, tows 2 mm wide: colour of the cloth and the lie of its fibres. */
function weave() {
  const size = 256, tow = 8, colour = paper(size, size), relief = paper(size, size);
  if (!colour || !relief) return {};
  const a = colour.ctx.createImageData(size, size), b = relief.ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const tx = Math.floor(x / tow), ty = Math.floor(y / tow), fx = (x % tow + .5) / tow, fy = (y % tow + .5) / tow;
    const warp = ((tx + ty) & 3) < 2, across = warp ? fx : fy, along = warp ? fy : fx;
    // Each tow is a flat ribbon of fibres with rounded shoulders, dipping where it goes under its neighbour
    const shoulder = Math.cos(across * Math.PI) * Math.pow(Math.abs(Math.cos(across * Math.PI)), 2.2);
    const dip = Math.cos(along * Math.PI) * .35;
    const fibres = .5 + .5 * Math.sin(across * Math.PI * 10);
    // Nearly black both ways: which tows shine is left to the light on their fibres
    const shade = (warp ? 25 : 15) + fibres * 5 - Math.abs(shoulder) * 7;
    const k = (y * size + x) * 4;
    a.data[k] = shade; a.data[k + 1] = shade * 1.02; a.data[k + 2] = shade * 1.06; a.data[k + 3] = 255;
    const nx = warp ? shoulder : dip, ny = warp ? dip : shoulder;
    b.data[k] = 128 + nx * 72; b.data[k + 1] = 128 - ny * 72; b.data[k + 2] = 255; b.data[k + 3] = 255;
  }
  colour.ctx.putImageData(a, 0, 0); relief.ctx.putImageData(b, 0, 0);
  const tile = (cv, srgb) => {
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: tile(colour.cv, true), normalMap: tile(relief.cv, false) };
}
/** Moulded rubber: fine grain, the parting lines of the mould, and a shine where the palms and thumbs have worn it.
 *  One grey picture serves as colour, roughness and relief. Across: once round the grip. Up: its length. */
function rubber() {
  const w = 256, h = 512, sheet = paper(w, h);
  if (!sheet) return null;
  const img = sheet.ctx.createImageData(w, h);
  let seed = 9173;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const bump = (x, mid, wide) => Math.exp(-(((x - mid) / wide) ** 2));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const round = x / w, up = 1 - y / h;                       // up: 0 at the top of the grip, 1 at the horn
    const grain = (rand() - .5) * 34 + (((x >> 1) + (y >> 1)) & 1 ? 7 : -7);
    // Palm outside and in front, thumb in front near the top, fingers behind
    const wear = Math.min(1, bump(up, .34, .2) * (bump(round, .86, .2) + bump(round, -.14, .2) + .8 * bump(round, .3, .16)) + .9 * bump(up, .1, .07) * bump(round, .66, .12));
    const line = Math.min(Math.abs(round - .5), Math.abs(round - .002), Math.abs(round - .998)) * w;
    let value = 205 + grain * (1 - .8 * wear) - 105 * wear;
    if (line < 1.1) value = 255; else if (line < 2.4) value -= 45;
    const k = (y * w + x) * 4;
    img.data[k] = img.data[k + 1] = img.data[k + 2] = Math.max(0, Math.min(255, value)); img.data[k + 3] = 255;
  }
  sheet.ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(sheet.cv);
  t.wrapS = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

/** What a season leaves on the display's glass: thumb marks, the arcs of a wiping cloth and dust. Black where the glass is clean. */
function smudges() {
  const w = 256, h = 160, sheet = paper(w, h);
  if (!sheet) return null;
  const c = sheet.ctx;
  let seed = 7411;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  c.fillStyle = "#000"; c.fillRect(0, 0, w, h);
  // Wiped with a glove: long faint arcs
  c.lineCap = "round";
  for (let n = 0; n < 9; n++) {
    c.strokeStyle = `rgba(255,255,255,${(.012 + .02 * rand()).toFixed(3)})`; c.lineWidth = 6 + 18 * rand();
    c.beginPath(); c.arc(w * (.2 + .6 * rand()), h * (1.2 + rand()), h * (.9 + .8 * rand()), Math.PI * 1.15, Math.PI * 1.85); c.stroke();
  }
  // Thumb marks, mostly near the edges where the wheel is held to take it off
  for (let n = 0; n < 7; n++) {
    const x = w * (n < 5 ? (rand() < .5 ? .04 + .16 * rand() : .8 + .16 * rand()) : .2 + .6 * rand()), y = h * (.1 + .8 * rand()), r = 9 + 7 * rand();
    c.save(); c.translate(x, y); c.rotate(rand() * 3); c.scale(1, .68);
    // The ridges of a print: rings, each a little broken
    for (let k = 1; k < 7; k++) {
      c.strokeStyle = `rgba(255,255,255,${(.03 + .04 * rand()).toFixed(3)})`; c.lineWidth = .8;
      c.beginPath(); c.arc(0, 0, r * k / 7, rand() * 2, rand() * 2 + 3.2 + 2 * rand()); c.stroke();
    }
    const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, "rgba(255,255,255,.035)"); g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g; c.fillRect(-r, -r, 2 * r, 2 * r);
    c.restore();
  }
  // Dust: specks, more of them along the lower edge
  for (let n = 0; n < 420; n++) {
    const y = h * (rand() < .45 ? 1 - .3 * rand() * rand() : rand());
    c.fillStyle = `rgba(255,255,255,${(.03 + .1 * rand()).toFixed(3)})`; c.fillRect(w * rand(), y, .6 + rand(), .6 + rand());
  }
  const t = new THREE.CanvasTexture(sheet.cv);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

/**
 * Builds the wheel into `rim` (the group that turns with the steering).
 * `screen`: material of the live display. `dress(shader)`: the car's night fill, lamp glow and weather for a material.
 */
export function buildCockpitWheel({ rim, screen, level = "high", dress = null, lensMaterial }) {
  const cloth = weave(), ink = labels(), grain = rubber(), marks = smudges();
  const physical = typeof THREE.MeshPhysicalMaterial === "function";
  const named = (material, key, patch) => {
    material.customProgramCacheKey = () => "apex_cockpit_wheel_" + key;
    material.onBeforeCompile = shader => { patch?.(shader); dress?.(shader); };
    return material;
  };
  const housing = key => named(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .5, metalness: .12, envMapIntensity: .7 }), key);
  const anodised = key => named(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .3, metalness: .92, envMapIntensity: 1.1 }), key);
  const mats = {
    // Carbon under clear lacquer: the cloth scatters, the lacquer above it mirrors
    carbon: named(new (physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({ color: cloth.map ? 0xffffff : 0x1a1b1e, map: cloth.map ?? null, normalMap: cloth.normalMap ?? null,
      normalScale: new THREE.Vector2(.85, .85), roughness: .44, metalness: .2, envMapIntensity: .8, ...(physical && { clearcoat: 1, clearcoatRoughness: .03, specularIntensity: .6 }) }), "carbon"),
    rubber: named(new THREE.MeshStandardMaterial({ color: grain ? 0x2b2b2e : 0x1d1e20, map: grain, roughnessMap: grain, bumpMap: grain, bumpScale: 1.6,
      roughness: 1, metalness: 0, envMapIntensity: .9 }), "rubber"),
    // Parts that are drawn many times at once need materials of their own
    matte: housing("matte"), knob: housing("knob"), metal: anodised("metal"), thumb: anodised("thumb"),
    // Moulded caps, handled all season: a soft sheen, no gloss. Every one its own colour, and its own glow when its function is on
    cap: named(new THREE.MeshStandardMaterial({ roughness: .56, metalness: 0, envMapIntensity: .45 }), "cap", shader => {
      shader.vertexShader = "attribute float aGlow;\nvarying float vGlow;\n" + shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = aGlow;");
      shader.fragmentShader = "varying float vGlow;\n" + shader.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vGlow;");
    }),
    ink: named(new THREE.MeshStandardMaterial({ map: ink.map, color: ink.map ? 0xffffff : 0x000000, transparent: true, opacity: ink.map ? 1 : 0, depthWrite: false, roughness: .62, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), "ink"),
    // Clear glass adds only what it mirrors, and the light that finger marks and dust on it scatter
    glass: named(new (physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({ color: marks ? 0xffffff : 0x000000, map: marks, roughness: .05, metalness: 0, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, envMapIntensity: .32 }), "glass"),
  };
  const root = new THREE.Group();
  root.name = "AR-01 / hero wheel";
  rim.add(root);
  let geo = shapes(level), detail = level;
  const mesh = (name, geometry, material, parent = root) => {
    const m = new THREE.Mesh(geometry, material);
    m.name = "AR-01 / " + name;
    parent.add(m);
    return m;
  };
  const body = mesh("hero wheel body", geo.carbon, mats.carbon), grips = mesh("wheel grips", geo.grips, mats.rubber);
  const matte = mesh("wheel housings", geo.matte, mats.matte), metal = mesh("wheel metal", geo.metal, mats.metal);
  const print = mesh("wheel labels", ink.geometry, mats.ink);
  print.renderOrder = 1;
  const picture = mesh("oled", new THREE.PlaneGeometry(SCREEN.w * MM, SCREEN.h * MM), screen);
  picture.rotation.y = Math.PI;
  picture.position.set(0, SCREEN.v * MM, SCREEN.zPicture * MM);
  const glass = mesh("wheel glass", new THREE.PlaneGeometry((SCREEN.w + 1.6) * MM, (SCREEN.h + 1.6) * MM), mats.glass);
  glass.rotation.y = Math.PI;
  glass.position.set(0, SCREEN.v * MM, SCREEN.zGlass * MM);
  glass.renderOrder = 2;

  // Lamps: the 15 shift lights the car drives itself, and six more for flags and tyres
  const many = (name, geometry, material, count) => {
    const m = new THREE.InstancedMesh(geometry, material, count);
    m.name = "AR-01 / " + name;
    m.frustumCulled = false;
    root.add(m);
    return m;
  };
  const shiftBar = many("shift lights", geo.lens, lensMaterial, 15);
  // On High every lens sits in a bore of the strip; below that the strip is closed and the lenses stand on it
  const seatShiftLights = () => {
    for (let k = 0; k < 15; k++) shiftBar.setMatrixAt(k, at((k - 7) * LIGHTS.pitch, LIGHTS.v, Z_POD + (detail === "high" ? 1.9 : -.1)));
    shiftBar.instanceMatrix.needsUpdate = true;
  };
  seatShiftLights();
  const lamps = many("flag lights", geo.lens, lensMaterial, 6);
  // Slots 0-3 are the tyres [FR, FL, RR, RL] above and below, 4 and 5 the flag lamp between them
  const LAMP_PLACES = [[1, 0], [-1, 0], [1, 2], [-1, 2], [-1, 1], [1, 1]];
  LAMP_PLACES.forEach(([side, row], k) => lamps.setMatrixAt(k, at(side * FLAGS.u, FLAGS.v[row], Z_POD - .2)));
  // The car sets a colour and a strength for each tyre as it did for the old lamps; they are kept under the old names
  const tireLeds = ["FR", "FL", "RR", "RL"].map(corner => {
    const lamp = new THREE.Object3D();
    lamp.name = "AR-01 / tread " + corner;
    lamp.material = { emissive: new THREE.Color(0x1685ff), emissiveIntensity: .87 };
    root.add(lamp);
    return lamp.material;
  });
  const lampKey = new Float64Array(6).fill(-1);

  const caps = many("wheel buttons", geo.cap, mats.cap, 12);
  const glow = new THREE.InstancedBufferAttribute(new Float32Array(12), 1);
  const capPlace = BUTTONS.map((b, k) => { const [u, v, big] = BUTTON_PLACES[k % 6]; return [(k < 6 ? -1 : 1) * u, v, big ? 1.34 : 1]; });
  const setCap = (k, down) => { const [u, v, size] = capPlace[k]; put(_m, u, v, Z_POD + down).scale(_v.set(size, size, 1)); caps.setMatrixAt(k, _m); };
  // Dyed plastic is greyer and darker than the same colour on a screen
  BUTTONS.forEach((b, k) => { setCap(k, 0); _c.set(b.hex).getHSL(_hsl); caps.setColorAt(k, _c.setHSL(_hsl.h, _hsl.s * .70, _hsl.l * .62)); }); // dyed plastic gone dull and dark with use, not pale
  geo.cap.setAttribute("aGlow", glow);
  const knobs = many("wheel rotaries", geo.knob, mats.knob, 4);
  const setKnob = (k, turn) => knobs.setMatrixAt(k, put(_m, ROTARIES[k][0], ROTARIES[k][1], Z_PLATE - 3.6, 0, 0, turn));
  ROTARIES.forEach((r, k) => setKnob(k, r[5].at(0)));
  const thumbs = many("wheel thumb wheels", geo.thumb, mats.thumb, 2);
  const setThumb = (k, turn) => thumbs.setMatrixAt(k, put(_m, (k ? 1 : -1) * THUMBWHEEL.u, THUMBWHEEL.v, Z_POD + 1.9, turn));
  setThumb(0, 0); setThumb(1, .4);

  const mfdDialPivot = new THREE.Group();
  mfdDialPivot.name = "AR-01 / mfd dial";
  mfdDialPivot.position.set(-CENTRE.u * MM, CENTRE.v * MM, (Z_PLATE - 3.2) * MM);
  root.add(mfdDialPivot);
  const centre = mesh("wheel page knob", geo.centre, mats.matte, mfdDialPivot);

  const pivots = [], blades = [];
  for (const [kind, place, list] of [["paddle", PADDLE.pivot, geo.shift], ["clutch paddle", PADDLE.clutchPivot, geo.clutch]]) [1, -1].forEach((s, k) => {
    const pivot = new THREE.Group();
    pivot.name = "AR-01 / " + (s > 0 ? "left " : "right ") + kind;
    pivot.position.set(s * place[0] * MM, place[1] * MM, place[2] * MM);
    root.add(pivot);
    blades.push(mesh((s > 0 ? "left " : "right ") + kind + " blade", list[k], mats.carbon, pivot));
    pivots.push({ side: s, pivot, clutch: kind !== "paddle" });
  });

  // What the driver last did, so that a cap goes down for a moment when its function changes
  const holds = new Uint8Array(12), press = new Float32Array(12), down = new Float32Array(12).fill(-1), lit = new Float32Array(12).fill(-1);
  const last = { reverse: null, pit: null, launch: null, page: null, bias: null, thumb: -9, box: null, mirror: null, wet: false };
  const stands = new Float64Array(ROTARIES.length).fill(NaN), drumStands = new Float64Array(2).fill(NaN);
  const LIVE = Object.fromEntries(BUTTONS.map((b, k) => [b.live, k]));
  const PRESS_SEC = .16, REACH_SEC = .13; // s a cap is down, and what the thumb needs to get to it
  const since = new Float32Array(12).fill(9); // s a held function has been on
  /** A cap goes down once: for functions the car's telemetry does not tell (radio, practice point). */
  const tap = name => { if (name in LIVE) press[LIVE[name]] = PRESS_SEC + REACH_SEC; };
  /** Row of the cap (0 to 3 from above) that the left (1) or right (-1) thumb is on, or -1. */
  function thumbRow(side) {
    const first = side > 0 ? 0 : 6;
    for (let k = 0; k < 4; k++) if (press[first + k] > 0) return k;
    return holds[first + 1] ? 1 : -1; // on: boost and wings
  }
  /** Once a frame from the car's telemetry. Nothing is allocated and nothing uploaded unless a part moved. */
  function update(s) {
    const dt = s.dt > 0 ? Math.min(s.dt, .1) : 0;
    const reverse = s.gear === 0, set = s.settings, box = Boolean(set?.stop), pit = Boolean(s.pitLimiter), launch = Boolean(s.launchMode);
    if (last.reverse !== null && reverse !== last.reverse) tap("reverse");
    if (last.box !== null && box !== last.box) tap("box");
    if (last.pit !== null && pit !== last.pit) tap("pit");
    if (last.launch !== null && launch !== last.launch) tap("launch");
    if (last.page !== null && s.mfdPage !== last.page) tap("page");
    if (last.bias !== null && Math.abs(s.brakeBias - last.bias) > .01) tap(s.brakeBias > last.bias ? "biasUp" : "biasDown");
    last.reverse = reverse; last.box = box; last.pit = pit; last.launch = launch; last.page = s.mfdPage; last.bias = s.brakeBias;
    if (Boolean(s.wet) !== last.wet) {
      // In the rain a film of water lies on rubber and housings: they shine, the lacquered carbon did already
      last.wet = Boolean(s.wet);
      mats.rubber.roughness = last.wet ? .55 : 1; mats.rubber.envMapIntensity = last.wet ? 1.6 : .9;
      mats.matte.roughness = last.wet ? .26 : .5; mats.matte.envMapIntensity = last.wet ? 1.1 : .7;
    }
    let moved = false, shone = false;
    for (let k = 0; k < 12; k++) {
      if (press[k] > 0) press[k] = Math.max(0, press[k] - dt);
      const name = BUTTONS[k].live;
      const held = (name === "boost" && s.boost) || (name === "wing" && s.wing);
      const on = held || (name === "reverse" && reverse) || (name === "box" && box) || (name === "pit" && pit) || (name === "launch" && launch) || (name === "rain" && s.wet);
      since[k] = !held ? 0 : dt > 0 ? since[k] + dt : 9;
      holds[k] = held ? 1 : 0;
      const depth = held ? Math.min(1, Math.max(0, (since[k] - REACH_SEC) / .04)) : press[k] > 0 ? Math.sin(Math.min(1, press[k] / PRESS_SEC) * Math.PI) : 0;
      if (Math.abs(depth - down[k]) > .02) { down[k] = depth; setCap(k, depth * TRAVEL); moved = true; }
      const shine = on ? 1.6 : 0;
      if (shine !== lit[k]) { lit[k] = shine; glow.array[k] = shine; shone = true; }
    }
    if (moved) caps.instanceMatrix.needsUpdate = true;
    if (shone) glow.needsUpdate = true;
    // Dials stand at the settings of car, driving help, screen and seat; the left thumb wheel at the brake balance
    if (set) {
      for (let k = 0; k < ROTARIES.length; k++) {
        const value = Number(set[ROTARIES[k][4]]) || 0;
        if (value !== stands[k]) { stands[k] = value; setKnob(k, ROTARIES[k][5].at(value)); knobs.instanceMatrix.needsUpdate = true; }
      }
      const screen = Number(set.screen) || 0, seat = Number(set.seat) || 0;
      if (screen !== drumStands[0]) { drumStands[0] = screen; ink.turnDrum(0, screen * 2 * Math.PI / DRUM_MARKS); }
      if (seat !== drumStands[1]) { drumStands[1] = seat; ink.turnDrum(1, seat * 2 * Math.PI / DRUM_MARKS); }
      const mirror = Boolean(set.mirror);
      if (mirror !== last.mirror) { last.mirror = mirror; setThumb(1, mirror ? .55 : .4); thumbs.instanceMatrix.needsUpdate = true; }
    }
    const bias = Number.isFinite(s.brakeBias) ? Math.round(s.brakeBias * 10) * .07 : 0;
    if (bias !== last.thumb) { last.thumb = bias; setThumb(0, bias); thumbs.instanceMatrix.needsUpdate = true; }
    for (const p of pivots) {
      if (p.clutch) p.pivot.rotation.y = launch ? p.side * PADDLE.pull * 1.3 : 0;
      else p.pivot.rotation.y = p.side === s.pullSide ? p.side * s.pull * PADDLE.pull : 0;
    }
    // Lamps: tyres as the car set them, the middle pair yellow under a yellow flag
    let changed = false;
    for (let k = 0; k < 6; k++) {
      const led = tireLeds[k];
      const flash = s.yellowFlag && Math.sin(s.timeSec * 14) > 0;
      const r = led ? led.emissive.r * led.emissiveIntensity : flash ? 3.2 : .012;
      const g = led ? led.emissive.g * led.emissiveIntensity : flash ? 2.2 : .012;
      const b = led ? led.emissive.b * led.emissiveIntensity : flash ? .1 : .014;
      const key = r * 7 + g * 13 + b * 29;
      if (key !== lampKey[k]) { lampKey[k] = key; lamps.setColorAt(k, _c.setRGB(r, g, b)); changed = true; }
    }
    if (changed) lamps.instanceColor.needsUpdate = true;
  }
  /** Another level of detail: the same parts with fewer corners. Called when the picture level changes. */
  function setDetail(next) {
    if (next === detail || !["high", "medium", "low"].includes(next)) return;
    detail = next;
    const old = geo;
    geo = shapes(next);
    geo.cap.setAttribute("aGlow", glow);
    body.geometry = geo.carbon; grips.geometry = geo.grips; matte.geometry = geo.matte; metal.geometry = geo.metal;
    seatShiftLights();
    shiftBar.geometry = lamps.geometry = geo.lens; caps.geometry = geo.cap; knobs.geometry = geo.knob; thumbs.geometry = geo.thumb; centre.geometry = geo.centre;
    blades.forEach((blade, k) => { blade.geometry = (k < 2 ? geo.shift : geo.clutch)[k % 2]; });
    for (const g of Object.values(old).flat()) g.dispose();
  }
  const triangles = () => {
    let n = ink.geometry.index.count / 3 + 4;
    const count = g => (g.index ? g.index.count : g.attributes.position.count) / 3;
    n += count(geo.carbon) + count(geo.grips) + count(geo.matte) + count(geo.metal) + count(geo.centre) + count(geo.lens) * 21 + count(geo.cap) * 12 + count(geo.knob) * 4 + count(geo.thumb) * 2;
    for (const g of [...geo.shift, ...geo.clutch]) n += count(g);
    return n;
  };
  // Only the plate and the grips throw a shadow on the driver's legs
  root.traverse(o => { if ((o.isMesh || o.isInstancedMesh) && o !== body && o !== grips) { o.castShadow = false; o.userData.skipShadowCast = true; } });
  return { root, shiftBar, tireLeds, mfdDialPivot, update, tap, thumbRow, setDetail, triangles, materials: mats, get detail() { return detail; } };
}
