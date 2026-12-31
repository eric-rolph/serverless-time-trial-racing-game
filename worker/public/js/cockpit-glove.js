// The driver's hands in their gloves, built in code: a hand with real proportions and sixteen bones, closed
// around the measured grip of cockpit-wheel.js until every finger touches it or the paddle behind it.
// Sizes are those of a lean man's hand of 190 mm in a thin glove (about 1 mm of cloth), in mm, in the frame
// of the LEFT hand: x towards the thumb, y towards the finger tips, z out of the back of the hand, wrist at 0.
// The right hand is the mirror image. No real maker's glove is copied: seams outside, knit back, suede palm
// with a silicone print and the game's own name.
import * as THREE from "../vendor/three.module.js";
import { gripForm, WHEEL_GRIP } from "./cockpit-wheel.js";

// The table below is a hand of 190 mm; this driver's is 4 % smaller (182 mm), which is what the cockpit has room for
const MM = .00096;
// Knuckle [x, y, z], fan (rad, + = towards the thumb), bone lengths, then half width and half thickness at
// knuckle, middle joint, end joint and tip.
const FINGERS = [
  { name: "index", at: [27, 93, 0], fan: .07, len: [43, 25, 24], w: [9.7, 9.1, 8.2, 7.1], t: [8.2, 7.5, 6.6, 5.4] },
  { name: "middle", at: [6, 97, 1.5], fan: 0, len: [47, 29, 25], w: [9.9, 9.3, 8.4, 7.3], t: [8.4, 7.7, 6.8, 5.6] },
  { name: "ring", at: [-14, 92, 0], fan: -.05, len: [43, 27, 25], w: [9.3, 8.7, 7.9, 6.8], t: [7.9, 7.2, 6.3, 5.2] },
  { name: "little", at: [-32, 82, -3], fan: -.11, len: [34, 19, 22], w: [8.3, 7.7, 7, 6.1], t: [7.1, 6.4, 5.7, 4.8] },
];
// The thumb starts at its own base joint beside the wrist. Its first bone lies inside the hand, in the ball of the
// thumb, which rests on the front of the grip `ball` m from its middle and faces the driver. Its two outer bones lie
// up along the front of the grip, first towards `over`, then bent a little towards `into` (pivot frame, m): seen from
// the seat it points up and some 20 degrees inwards, its tip below the upper caps, as in every picture of a real car.
const THUMB = { name: "thumb", at: [21, 14, -8], len: [44, 31, 27], w: [11.2, 9.5, 8.3, 6.9], t: [10.4, 8.6, 7.1, 5.3],
  ball: 0, over: [-.010, .042, -.031], into: [-.022, .066, -.018], most: [1.3, 1, 1] };
const MOST = [1.5, 1.85, 1.2]; // rad a finger joint can bend
const FIST = [1.15, 1.45, .75]; // and does in a loose fist with nothing in it
// How the hand lies on the left grip: turned about the grip until its back looks outwards and the ball of the thumb
// at the driver, as filmed from a driver's eyes; its long axis rising with the forearm, which comes from below;
// rolled a little about that axis. The grip lies across the palm: `deep` mm towards the wrist from the middle
// knuckle and `off` mm under the middle of the hand; `up`: m the hand sits higher.
const HOLD = { turn: .4, rise: .3, roll: .1, deep: 26, off: 31, up: -.002 };
const ATLAS = { w: 455, h: 227.5 }; // mm of cloth on the texture sheet: 4.5 px to a mm at 2048 x 1024
const STRIP = { finger: 58, long: 118, thumbAt: [2, 122, 68, 104], palmAt: [236, 2, 217, 116], strapAt: [76, 124, 190, 24] };
const SEAM = 1.36; // rad from the middle of the back to the seam on each side of a finger
// The ball of the thumb under the palm's cloth: a round body along the thumb's first bone (radius `base` to `ball` at the
// knuckle) that runs out `run` mm past the knuckle (to `end`). The thumb's own skin lies `over` mm outside it all the
// way, so the palm's cloth never comes through the thumb: its edge on the ball of the thumb is the one seam of the two.
const THUMB_ROOT = { base: 11.5, ball: 10.6, end: 6, run: 12, over: .35 };

const smooth = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
const hump = (x, mid, wide) => Math.exp(-(((x - mid) / wide) ** 2));
const quality = level => level === "low" ? .4 : level === "medium" ? .64 : 1;
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1), ONE = new THREE.Vector3(1, 1, 1);

/** The hand's frame in the frame of the left pivot (metres): columns are thumb side, finger tips and back of the hand. */
const HAND = (() => {
  const base = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0));
  const m = new THREE.Matrix4().makeRotationY(HOLD.turn).multiply(base)
    .multiply(_m.makeRotationZ(-HOLD.rise)).multiply(new THREE.Matrix4().makeRotationY(HOLD.roll));
  const e = m.elements, knuckle = new THREE.Vector3(e[4], e[5], e[6]).multiplyScalar(HOLD.deep * MM).addScaledVector(new THREE.Vector3(e[8], e[9], e[10]), HOLD.off * MM);
  knuckle.y += HOLD.up;
  const wrist = new THREE.Vector3(...FINGERS[1].at).multiplyScalar(MM).applyMatrix4(m).negate().add(knuckle);
  return m.setPosition(wrist).scale(new THREE.Vector3(MM, MM, MM));
})();

/** A digit ready to be bent: where it starts, its joints along y, and its section along its length. */
function digit(spec, base = new THREE.Matrix4().makeRotationZ(-spec.fan).setPosition(...spec.at), kink = null) {
  const [a, b, c] = spec.len, ys = [0, a, a + b, a + b + c], thumb = spec === THUMB;
  // Each joint turns about a line a little towards the palm, so that the knuckle stands out and the inside folds
  const joint = [0, 1, 2].map(j => ({ y: ys[j], z: -.22 * spec.t[j], h: .95 * spec.t[j] }));
  // A finger's skin starts inside the hand; the thumb's a little before its knuckle, in the ball of the thumb
  return { ...spec, thumb, ys, total: ys[3], base, joint, kink, most: spec.most ?? MOST, from: thumb ? a - 7 : -10 };
}
const DIGITS = FINGERS.map(f => digit(f));

/** Half width, half thickness to the back and to the palm of a digit at y. */
function section(d, y, out) {
  const k = y <= d.ys[1] ? 0 : y <= d.ys[2] ? 1 : 2, t = Math.max(0, (y - d.ys[k]) / d.len[k]);
  const w = lerp(d.w[k], d.w[k + 1], t), th = lerp(d.t[k], d.t[k + 1], t);
  const joints = hump(y, d.ys[1], 5) + hump(y, d.ys[2], 4.4), pads = Math.sin(Math.PI * Math.min(1, t)) * (y > 0 ? 1 : 0);
  // Wider at the joints, a little waisted between them
  out.a = w * (1 + .045 * joints - .03 * pads) + (!d.thumb && y < 16 ? .5 : 0);
  // A finger grows out of the back of the hand as a low ridge and stands up at its knuckle
  out.back = th * (1 + .06 * joints + (d.thumb ? .05 * hump(y, d.ys[1], 6) : .10 * hump(y, 1, 7))) * (d.thumb ? 1 : lerp(.6, 1, smooth((y - d.from) / 10)));
  out.palm = th * (1 + .07 * pads - .06 * joints);
  return out;
}
/** Bends a point of a straight digit (mm, in the digit's own frame) by the joint angles; y0 is where it lay along the digit. */
function bend(d, angles, p, y0, soft = true) {
  for (let j = 2; j >= 0; j--) {
    const J = d.joint[j], w = soft ? smooth((y0 - (J.y - J.h)) / (2 * J.h)) : y0 > J.y ? 1 : 0;
    if (w <= 0) continue;
    const turn = angles[j] * w, c = Math.cos(turn), s = Math.sin(turn), dy = p.y - J.y, dz = p.z - J.z;
    p.y = J.y + dy * c + dz * s;
    p.z = J.z - dy * s + dz * c;
    // The thumb leaves its knuckle in a direction of its own
    if (j === 1 && d.kink) { p.y -= J.y; p.z -= J.z; p.applyAxisAngle(d.kink.axis, d.kink.angle * w); p.y += J.y; p.z += J.z; }
  }
  return p;
}
/** The same point in the frame of the left pivot, in metres. */
const place = (d, p) => p.applyMatrix4(d.base).applyMatrix4(HAND);

const curve = (table, y) => {
  let k = 0;
  while (k + 2 < table.length && y > table[k + 1][0]) k++;
  const [y0, v0] = table[k], [y1, v1] = table[k + 1];
  return lerp(v0, v1, smooth((y - y0) / (y1 - y0)));
};

// What the left hand may not pass through, in the pivot's frame: the grip, the paddles behind it and the plate.
const box = (b, pad = 0) => ({ x: [b.x[0] - WHEEL_GRIP.x - pad, b.x[1] - WHEEL_GRIP.x + pad], y: [b.y[0] - WHEEL_GRIP.y - pad, b.y[1] - WHEEL_GRIP.y + pad],
  z: [b.z[0] - WHEEL_GRIP.z, b.z[1] - WHEEL_GRIP.z] });
// A finger between two paddles is squeezed a little: their edges count 2 mm less
const HOLE = box(WHEEL_GRIP.thumbHole), PLATE_Z = [WHEEL_GRIP.plateFront - WHEEL_GRIP.z, WHEEL_GRIP.plateFront - WHEEL_GRIP.z + .004];
const SOLIDS = [box(WHEEL_GRIP.shiftPad, -.002), box(WHEEL_GRIP.clutchPad, -.002),
  // The plate inside the grip, around the opening for the thumb
  { x: [-.2, -.011], y: [-.2, HOLE.y[0]], z: PLATE_Z }, { x: [-.2, -.011], y: [HOLE.y[1], .2], z: PLATE_Z }, { x: [-.2, HOLE.x[0]], y: [HOLE.y[0], HOLE.y[1]], z: PLATE_Z }];
const REST_Y = WHEEL_GRIP.thumbRest[1] - WHEEL_GRIP.y;
const POD = WHEEL_GRIP.podEdge.map(([y, x]) => [y - WHEEL_GRIP.y, x - WHEEL_GRIP.x]), POD_FRONT = WHEEL_GRIP.podFront - WHEEL_GRIP.z;
const DRUM = { x: WHEEL_GRIP.thumbDrum[0] - WHEEL_GRIP.x, y: WHEEL_GRIP.thumbDrum[1] - WHEEL_GRIP.y, r: WHEEL_GRIP.thumbDrum[2],
  z: [WHEEL_GRIP.plateFront - WHEEL_GRIP.z - WHEEL_GRIP.thumbDrum[3], WHEEL_GRIP.plateFront - WHEEL_GRIP.z] };
const LINE = WHEEL_GRIP.line.map(([y, x]) => [y - WHEEL_GRIP.y, x - WHEEL_GRIP.x]);
/** Free room (m, + = free) between a point and the wheel. */
export function gripRoom(x, y, z) {
  // The grip bows and swells along its length as cockpit-wheel.js builds it
  const [palm, slim] = gripForm((y + WHEEL_GRIP.y) * 1000), a = WHEEL_GRIP.halfWidth * slim + palm * .001, b = WHEEL_GRIP.halfDepth * slim + palm * .001;
  const gx = x - curve(LINE, y), far = Math.hypot(gx, z), oval = Math.pow(Math.pow(Math.abs(gx / a), 2.6) + Math.pow(Math.abs(z / b), 2.6), 1 / 2.6);
  const shelf = .0036 * hump(y, REST_Y, .009) * Math.max(0, Math.cos(Math.atan2(z, gx) - 3.95)) ** 3;
  // Above and below its upright part the grip ends; the hand does not reach there
  let room = y > .058 || y < -.05 ? 1 : far - far / Math.max(oval, 1e-6) - shelf;
  for (const s of SOLIDS) {
    const dx = Math.max(s.x[0] - x, 0, x - s.x[1]), dy = Math.max(s.y[0] - y, 0, y - s.y[1]), dz = Math.max(s.z[0] - z, 0, z - s.z[1]);
    const out = Math.hypot(dx, dy, dz);
    room = Math.min(room, out > 0 ? out : Math.max(s.x[0] - x, x - s.x[1], s.y[0] - y, y - s.y[1], s.z[0] - z, z - s.z[1]));
  }
  // The drum above the thumb, and the raised housing of the buttons beside it
  const side = Math.hypot(x - DRUM.x, y - DRUM.y) - DRUM.r, front = Math.max(DRUM.z[0] - z, z - DRUM.z[1]);
  room = Math.min(room, side > 0 || front > 0 ? Math.hypot(Math.max(side, 0), Math.max(front, 0)) : Math.max(side, front));
  const edge = Math.max(x - curve(POD, y), POD[0][0] - y), face = POD_FRONT - z;
  return Math.min(room, edge > 0 || face > 0 ? Math.hypot(Math.max(edge, 0), Math.max(face, 0)) : Math.max(edge, face));
}
const _sec = {}, _p = new THREE.Vector3();
/** Least room under the palm side of one bone of a digit at these angles. */
function boneRoom(d, angles, j) {
  let least = 1;
  for (let k = 0; k <= 6; k++) {
    const y = Math.min(d.ys[j] + d.len[j] * (.3 + .7 * k / 6), d.total - d.t[3] * .9);
    section(d, y, _sec);
    place(d, bend(d, angles, _p.set(0, y, 0), y, false));
    least = Math.min(least, gripRoom(_p.x, _p.y, _p.z) - _sec.palm * MM);
  }
  return least;
}
/**
 * Closes a finger around the wheel: of all bends of its three joints that keep it out of the wheel (cloth and
 * flesh give 1.2 mm) it takes the one where every bone lies nearest to grip or paddle, the end joint bent about
 * two thirds as far as the middle one, as a closing hand does.
 */
function close(d) {
  const angles = [0, 0, 0], best = [d.most[0] * .8, d.most[1] * .55, d.most[2] * .55], give = -.0012;
  let least = Infinity;
  const tryOut = (a0, a1, a2) => {
    angles[0] = a0; angles[1] = a1; angles[2] = a2;
    // A finger that holds something is hooked, not straight
    let cost = .8 * (a2 - .65 * a1) ** 2 + 12 * Math.max(0, .8 - a1) ** 2;
    for (let k = 0; k < 3 && cost < least; k++) {
      const room = boneRoom(d, angles, k);
      cost += room < give ? Infinity : Math.max(room, 0) * 1000 * (k ? 1 : .7);
    }
    if (cost < least) { least = cost; best[0] = a0; best[1] = a1; best[2] = a2; }
  };
  for (let a0 = 0; a0 <= d.most[0]; a0 += .1) for (let a1 = .1; a1 <= d.most[1]; a1 += .1) for (let a2 = .1; a2 <= d.most[2]; a2 += .15) tryOut(a0, a1, a2);
  for (let step = .05; step > .01; step /= 2) {
    const [b0, b1, b2] = best;
    for (const k0 of [-1, 0, 1]) for (const k1 of [-1, 0, 1]) for (const k2 of [-1, 0, 1]) tryOut(b0 + k0 * step, b1 + k1 * step, Math.max(.1, b2 + k2 * step));
  }
  return best;
}
/** The thumb's frame: its first bone runs from the base joint to where the ball of the thumb lies on the grip; at the knuckle it turns over the grip's shoulder. */
function thumbDigit() {
  const from = new THREE.Vector3(...THUMB.at), base = from.clone().applyMatrix4(HAND), ball = new THREE.Vector3(THUMB.ball, base.y + .03, 0);
  const toHand = new THREE.Matrix4().copy(HAND).invert(), long = THUMB.len[0] * MM;
  for (let pass = 0; pass < 8; pass++) {
    // Pressed 1.5 mm into the rubber
    let free = -.08, held = 0;
    for (let k = 0; k < 16; k++) { const z = (free + held) / 2; gripRoom(ball.x, ball.y, z) > THUMB.t[1] * MM - .0015 ? free = z : held = z; }
    ball.z = free;
    ball.y = base.y + Math.sqrt(Math.max(1e-8, long * long - (ball.x - base.x) ** 2 - (ball.z - base.z) ** 2));
  }
  const frame = (y, back) => { const z = back.addScaledVector(y, -back.dot(y)).normalize(); return new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z); };
  const knuckle = ball.clone().applyMatrix4(toHand), y = knuckle.clone().sub(from).normalize();
  const first = frame(y, new THREE.Vector3(0, 0, -1).transformDirection(toHand));
  first.setPosition(from);
  // The free bones: along `over`, the end one bent towards `into`. Where the shoulder of the grip is in the way,
  // `over` moves towards the driver until the thumb lies on it.
  const over = new THREE.Vector3(...THUMB.over), into = new THREE.Vector3(...THUMB.into);
  for (let lift = 0; ; lift++) {
    const along = over.clone().sub(ball).normalize(), joint = ball.clone().addScaledVector(along, THUMB.len[1] * MM);
    const hook = into.clone().sub(joint).normalize(), bent = Math.min(THUMB.most[2], Math.acos(THREE.MathUtils.clamp(along.dot(hook), -1, 1)));
    const free = frame(along.transformDirection(toHand), hook.negate().transformDirection(toHand));
    const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(first).transpose().multiply(free));
    const axis = new THREE.Vector3(turn.x, turn.y, turn.z).multiplyScalar(turn.w < 0 ? -1 : 1).normalize();
    const d = digit(THUMB, first, { axis, angle: 2 * Math.acos(Math.min(1, Math.abs(turn.w))), bent });
    if (lift > 16 || boneRoom(d, [0, 0, bent], 1) >= -.0012) return d;
    over.z -= .0005;
  }
}
DIGITS.push(thumbDigit());
/** The thumb lies as it was laid out; its end bone straightens where the wheel is in its way. */
function closeThumb(d) {
  const angles = [0, 0, d.kink.bent];
  while (angles[2] > .1 && boneRoom(d, angles, 2) < -.0012) angles[2] -= .02;
  return angles;
}
/** Bone frames of a digit (pivot frame, metres) for joint angles: knuckle, middle joint, end joint. */
function boneFrames(d, angles) {
  const m = new THREE.Matrix4().multiplyMatrices(HAND, d.base), out = [];
  for (let j = 0; j < 3; j++) {
    const J = d.joint[j], P = d.joint[j - 1];
    m.multiply(_m.makeTranslation(0, J.y - (P?.y ?? 0), J.z - (P?.z ?? 0)));
    if (j === 1 && d.kink) m.multiply(_m.makeRotationAxis(d.kink.axis, d.kink.angle));
    m.multiply(_m.makeRotationX(-angles[j]));
    out.push(m.clone());
  }
  return out;
}
/** Where the pad of the thumb is for bends of its two joints and a swing of its base (pivot frame, metres). */
function thumbPad(bends, swingX, swingZ, out) {
  const d = DIGITS[4], m = new THREE.Matrix4().multiplyMatrices(HAND, d.base);
  m.multiply(_m.makeTranslation(0, 0, d.joint[0].z)).multiply(_m.makeRotationZ(swingZ)).multiply(_m.makeRotationX(-swingX));
  for (let j = 1; j < 3; j++) {
    m.multiply(_m.makeTranslation(0, d.len[j - 1], d.joint[j].z - d.joint[j - 1].z));
    if (j === 1) m.multiply(_m.makeRotationAxis(d.kink.axis, d.kink.angle));
    m.multiply(_m.makeRotationX(-bends[j - 1]));
  }
  return out.set(0, d.len[2] - 9, -d.t[3] - d.joint[2].z).applyMatrix4(m);
}
/** Swing of the thumb's base and bend of its two joints that bring the pad onto a place of the wheel. */
function reach(target, from, most) {
  // The end joint stays bent, so that the pad presses and not the tip
  const v = [0, 0, from[0], Math.max(from[1], .4)], lo = [-most, -.8, -.3, .35], hi = [most, .8, 1, 1], to = new THREE.Vector3();
  const miss = () => thumbPad([v[2], v[3]], v[0], v[1], to).distanceTo(target);
  let best = miss();
  for (let step = .2; step > .003; step *= .6) for (let pass = 0; pass < 5; pass++) for (let k = 0; k < 4; k++) for (const dir of [1, -1]) {
    const was = v[k];
    v[k] = Math.min(hi[k], Math.max(lo[k], was + dir * step));
    const now = miss();
    now < best ? best = now : v[k] = was;
  }
  // One joint at a time can stall short of the place: a few hundred small moves of all four at once finish it
  let seed = 4711;
  for (let n = 0; n < 400 && best > .0005; n++) {
    const was = v.slice(), size = .12 * (1 - n / 400);
    for (let k = 0; k < 4; k++) v[k] = Math.min(hi[k], Math.max(lo[k], v[k] + ((seed = seed * 16807 % 2147483647) / 2147483647 - .5) * size));
    const now = miss();
    if (now < best) best = now; else for (let k = 0; k < 4; k++) v[k] = was[k];
  }
  return { swingX: v[0], swingZ: v[1], bend: [v[2], v[3]], miss: best };
}
/** Joint angles of the five digits (index to little finger, thumb) while the hand holds the grip. */
export const GRIP_ANGLES = DIGITS.map(d => d.thumb ? closeThumb(d) : close(d));
// The upper four caps of a side (mirrored on the right). BOOST and WING, the second, lie best under the thumb. For the
// outer ones the whole hand slides along the grip by `slide` (metres) and the thumb does the rest.
export const THUMB_REACHES = WHEEL_GRIP.buttons.slice(0, 4).map(([x, y], row) => {
  const slide = [.014, 0, 0, -.016][row];
  return { slide, ...reach(new THREE.Vector3(x - WHEEL_GRIP.x, y - WHEEL_GRIP.y - slide, -.0193 - WHEEL_GRIP.z), GRIP_ANGLES[4].slice(1), .35) };
});
export const THUMB_REACH = THUMB_REACHES[1];

/** Where the wrist is and how the hand lies, for the arm that carries it: metres from the grip, left hand. */
export const GLOVE_HOLD = (() => {
  const e = HAND.elements, unit = k => new THREE.Vector3(e[k], e[k + 1], e[k + 2]).normalize().toArray();
  return { wrist: [e[12], e[13], e[14]], thumbSide: unit(0), fingers: unit(4), back: unit(8) };
})();

/** Collects the skins of the hand: places, sheet coordinates, bones and weights. */
class Skin {
  constructor() { this.p = []; this.uv = []; this.i = []; this.b = []; this.w = []; this.rings = []; }
  /** A sheet of rows x cols points closed around; put(j, k, o) fills o.p (pivot frame), o.u, o.v, o.b and o.w. */
  sheet(rows, cols, put, { pole = null, foot = null, rect } = {}) {
    const base = this.p.length / 3, o = { p: new THREE.Vector3(), u: 0, v: 0, b: [0, 0, 0, 0], w: [1, 0, 0, 0] };
    const add = () => {
      this.p.push(o.p.x, o.p.y, o.p.z);
      this.uv.push((rect[0] + o.u * rect[2]) / ATLAS.w, 1 - (rect[1] + o.v * rect[3]) / ATLAS.h, rect[0] / ATLAS.w, (rect[0] + rect[2]) / ATLAS.w);
      this.b.push(...o.b); this.w.push(...o.w);
    };
    for (let j = 0; j < rows; j++) for (let k = 0; k <= cols; k++) { put(j, k, o); add(); }
    const at = (j, k) => base + j * (cols + 1) + k;
    for (let j = 0; j + 1 < rows; j++) for (let k = 0; k < cols; k++) this.i.push(at(j, k), at(j, k + 1), at(j + 1, k + 1), at(j, k), at(j + 1, k + 1), at(j + 1, k));
    for (let j = 0; j < rows; j++) this.rings.push([at(j, 0), at(j, cols)]);
    if (pole) {
      pole(o); add();
      const tip = this.p.length / 3 - 1;
      for (let k = 0; k < cols; k++) this.i.push(at(rows - 1, k), at(rows - 1, k + 1), tip);
    }
    if (foot) {
      foot(o); add();
      const end = this.p.length / 3 - 1;
      for (let k = 0; k < cols; k++) this.i.push(at(0, k + 1), at(0, k), end);
    }
  }
  /** The geometry of one hand; the right one is the mirror image with its cloth turned back the right way. */
  build(side) {
    const g = new THREE.BufferGeometry(), n = this.p.length / 3, pos = new Float32Array(this.p), uv = new Float32Array(n * 2), idx = this.i.slice();
    // Where palm and fingers press on the wheel the flesh gives way: points inside it move out to its surface
    for (let pass = 0; pass < 2; pass++) for (let k = 0; k < n; k++) {
      const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2], room = gripRoom(x, y, z), e = .0004;
      if (room > .0002 || room < -.014) continue;
      _v.set(gripRoom(x + e, y, z) - gripRoom(x - e, y, z), gripRoom(x, y + e, z) - gripRoom(x, y - e, z), gripRoom(x, y, z + e) - gripRoom(x, y, z - e));
      if (_v.lengthSq() < 1e-12) continue;
      _v.normalize().multiplyScalar(.0003 - room);
      pos[k * 3] += _v.x; pos[k * 3 + 1] += _v.y; pos[k * 3 + 2] += _v.z;
    }
    for (let k = 0; k < n; k++) {
      const u = this.uv[k * 4];
      uv[k * 2] = side > 0 ? u : this.uv[k * 4 + 2] + this.uv[k * 4 + 3] - u;
      uv[k * 2 + 1] = this.uv[k * 4 + 1];
    }
    if (side < 0) {
      for (let k = 0; k < n; k++) pos[k * 3] = -pos[k * 3];
      for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; }
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(this.b, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(this.w, 4));
    g.setIndex(idx);
    g.computeVertexNormals();
    // Where a sheet closes around, both edges share one normal
    const nor = g.attributes.normal;
    for (const [a, b] of this.rings) {
      _v.fromBufferAttribute(nor, a).add(_p.fromBufferAttribute(nor, b)).normalize();
      nor.setXYZ(a, _v.x, _v.y, _v.z); nor.setXYZ(b, _v.x, _v.y, _v.z);
    }
    g.computeBoundingSphere();
    return g;
  }
}
/** Angles around a digit, from the middle of the palm side round the back: closer together at the two seams. */
function around(n) {
  const list = [];
  for (let k = 0; k < n; k++) list.push(-Math.PI + 2 * Math.PI * k / n);
  if (n >= 14) for (const s of [-SEAM, SEAM]) for (const off of [-.11, 0, .11]) list.push(s + off);
  list.sort((a, b) => a - b);
  const out = list.filter((a, k) => k === 0 || a - list[k - 1] > .05);
  out.push(Math.PI);
  return out;
}
/** Steps along a digit in mm: closer together where a joint folds. */
function along(d, step) {
  const ys = [];
  for (let y = d.from; y < d.total - d.t[3]; ) {
    ys.push(y);
    const near = d.joint.some(J => Math.abs(y - J.y) < J.h + 1);
    y += step * (near ? .58 : 1);
  }
  return ys;
}
const rounded = (c, n) => Math.sign(c) * Math.pow(Math.abs(c), 2 / n);

/** One finger or the thumb as a skin around its bones, bent into the grip it is bound in. */
function digitSkin(skin, d, index, f) {
  const angles = GRIP_ANGLES[index], ring = around(Math.max(8, Math.round(20 * f))), ys = along(d, 2.3 / f), cap = d.t[3];
  // The tip closes as a flattened dome
  const dome = [.22, .45, .66, .84, .95].filter((_, k) => f > .6 || k % 2 === 0);
  const rows = ys.length + dome.length, sec = {}, bone = 1 + index * 3;
  const rect = d.thumb ? STRIP.thumbAt : [2 + index * STRIP.finger, 2, STRIP.finger - 2, STRIP.long - 2];
  const long = d.total - d.from, weigh = (y, o) => {
    const w = d.joint.map(J => smooth((y - (J.y - J.h)) / (2 * J.h)));
    o.b[0] = 0; o.b[1] = bone; o.b[2] = bone + 1; o.b[3] = bone + 2;
    o.w[0] = 1 - w[0]; o.w[1] = w[0] - w[1]; o.w[2] = w[1] - w[2]; o.w[3] = w[2];
  };
  skin.sheet(rows, ring.length - 1, (j, k, o) => {
    const tip = j - ys.length, lift = tip < 0 ? 0 : dome[tip];
    const y = tip < 0 ? ys[j] : d.total - cap * (1 - Math.sin(lift * Math.PI / 2)), shrink = tip < 0 ? 1 : Math.pow(Math.cos(lift * Math.PI / 2), .75);
    section(d, Math.min(y, d.total - cap), sec);
    const th = ring[k], sin = Math.sin(th), cos = Math.cos(th);
    // The outside seams: a narrow raised welt along both sides and over the tip
    const welt = (d.thumb && y < d.ys[1] - 6 ? 0 : .85) * (hump(th, SEAM, .075) + hump(th, -SEAM, .075)) * (y < 4 ? smooth((y + 4) / 8) : 1);
    const root = d.thumb && y < d.ys[1] + THUMB_ROOT.run ? THUMB_ROOT.over + (y < d.ys[1] ? lerp(THUMB_ROOT.base, THUMB_ROOT.ball, y / d.ys[1]) : lerp(THUMB_ROOT.ball, THUMB_ROOT.end, (y - d.ys[1]) / THUMB_ROOT.run)) : 0;
    const a = Math.max(sec.a, root) * shrink + welt * shrink, b = Math.max(cos >= 0 ? sec.back : sec.palm, root) * shrink + welt * shrink;
    // A fold inside each bent joint, and a flatter nail side at the tip
    const crease = cos < 0 ? .5 * (hump(y, d.ys[1], 1.6) + hump(y, d.ys[2], 1.4)) * -cos : 0;
    o.p.set(rounded(sin, 2.35) * a, y, rounded(cos, cos >= 0 ? 2.7 : 2.1) * (b - crease) - (tip < 0 ? 0 : .9 * lift));
    place(d, bend(d, angles, o.p, y));
    o.u = (th + Math.PI) / (2 * Math.PI); o.v = 1 - (y - d.from) / (long + 1);
    weigh(y, o);
  }, { rect, pole: o => {
    o.p.set(0, d.total, -.9); place(d, bend(d, angles, o.p, d.total));
    o.u = .5; o.v = 0; weigh(d.total, o);
  // Inside the hand a digit is closed, so that no open end shows between two fingers
  }, foot: o => {
    o.p.set(0, d.from - 3, 0); place(d, bend(d, angles, o.p, d.from));
    o.u = .5; o.v = 1; weigh(d.from, o);
  } });
}
// Under the strap the hand narrows to the wrist, which ends inside the cuff of the sleeve at every angle. Towards
// the fingers the back rises to the knuckles, which stand out of it only a little.
const PALM = { from: -14, a: [[-14, 13.5], [-4, 21], [4, 26.5], [20, 33], [45, 37.6], [70, 39], [99, 38.6]], back: [[-14, 12], [-4, 13.6], [4, 14.4], [25, 12], [55, 9.4], [78, 7.4], [92, 8.6], [99, 8.2]],
  palm: [[-14, 12], [-4, 13.6], [4, 15], [25, 14.6], [55, 13], [80, 12], [99, 9.5]] };
/** Where the palm ends towards the fingers, across the hand (-1 little finger side .. 1 thumb side). */
const knuckleLine = side => 99 - 5 * side * side - (side < 0 ? 5 * side * side - 4 * side : 0);
/** One point of the palm's skin in the hand's frame (mm). */
function palmPoint(v, th, grow, out) {
  const sin = Math.sin(th), cos = Math.cos(th), n = 2.5 + .7 * smooth(v * 3);
  const side = rounded(sin, n), end = knuckleLine(side), y = lerp(PALM.from, end, v), yy = Math.min(y, 99);
  // The far edge closes as a rounded lip between the knuckles
  const lip = v > .84 ? Math.sqrt(Math.max(0, 1 - ((v - .84) / .16) ** 2)) : 1;
  const a = curve(PALM.a, yy) + grow, cx = -1.7 * smooth(y / 60);
  let b = (cos >= 0 ? curve(PALM.back, yy) : curve(PALM.palm, yy)) + grow;
  if (cos < 0) {
    // Heel of the hand under the little finger, and the hollow of the palm
    b += 4.5 * hump(y, 30, 24) * smooth((-side - .05) / .6) * -cos - 2.6 * hump(y, 52, 22) * hump(side, .1, .5) * -cos;
  }
  return out.set(cx + side * a, y, rounded(cos, cos >= 0 ? n + .7 : n) * b * lip);
}
const CUFF = 16; // the bone that lies in the end of the sleeve's cuff
// What lies under the cloth of the palm besides the flat of the hand (hand's frame, mm): the ball of the thumb along
// its first bone, the web from the thumb's knuckle to the root of the forefinger, and the root of every digit. The
// palm's cloth is drawn over them in one piece and runs out on each digit a little past its knuckle, where the
// digit's own skin takes over. `k`: how wide the hollow beside it fills.
const BODIES = DIGITS.flatMap((d, n) => {
  const at = y => bend(d, GRIP_ANGLES[n], new THREE.Vector3(0, y, 0), y, false).applyMatrix4(d.base), mean = (d.w[0] + d.t[0]) / 2;
  if (!d.thumb) return [{ a: at(-6), b: at(13), ra: mean + .7, rb: d.t[0] - 3.2, k: 8, bone: 0 }];
  const fore = FINGERS[0].at;
  // The two halves of the ball of the thumb join without a swelling: that would come through the thumb's skin
  const R = THUMB_ROOT;
  return [{ a: at(0), b: at(d.ys[1]), ra: R.base, rb: R.ball, k: 13, bone: 13 }, { a: at(d.ys[1]), b: at(d.ys[1] + R.run), ra: R.ball, rb: R.end, k: 2, bone: 14 },
    { a: at(d.ys[1] - 4), b: new THREE.Vector3(fore[0] + 7, fore[1] - 7, fore[2] - 5), ra: 7, rb: 6, k: 11, bone: 0 }];
});
const smoothMin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * .25; };
const _ab = new THREE.Vector3(), _ap = new THREE.Vector3();
function bodyRoom(body, p) {
  _ab.subVectors(body.b, body.a); _ap.subVectors(p, body.a);
  const h = THREE.MathUtils.clamp(_ap.dot(_ab) / _ab.lengthSq(), 0, 1);
  body.along = h;
  return _ap.addScaledVector(_ab, -h).length() - lerp(body.ra, body.rb, h);
}
const _n = new THREE.Vector3(), _du = new THREE.Vector3(), _dv = new THREE.Vector3(), _q0 = new THREE.Vector3(), _q1 = new THREE.Vector3();
/** The palm's point moved out along its normal onto whatever lies under the cloth there; returns how much of it goes with the thumb, and in `beyond` how much of that with the bone past its knuckle. */
let beyond = 0;
function grown(v, th, p) {
  _du.subVectors(palmPoint(v, th + .03, 0, _q0), palmPoint(v, th - .03, 0, _q1));
  _dv.subVectors(palmPoint(Math.min(1, v + .012), th, 0, _q0), palmPoint(Math.max(0, v - .012), th, 0, _q1));
  palmPoint(v, th, 0, p);
  _n.crossVectors(_du, _dv).normalize();
  if (_n.dot(_q0.set(p.x, Math.max(0, p.y - 85), p.z)) < 0) _n.negate();
  let out = 0, thumb = 99;
  for (let pass = 0; pass < 14; pass++) {
    _q0.copy(p).addScaledVector(_n, out);
    let room = out;
    thumb = 99; // mm to the nearest part of the thumb
    for (const body of BODIES) {
      const r = bodyRoom(body, _q0);
      room = smoothMin(room, r, body.k);
      if (body.bone && r < thumb) { thumb = r; beyond = body.bone === 14 ? smooth(body.along * 1.6) : 0; }
    }
    out = THREE.MathUtils.clamp(out - room, 0, 34);
  }
  p.addScaledVector(_n, out);
  return 1 - smooth(thumb / 10);
}
/** The wrist bends between the cuff and the palm: how much of a point at y (mm from the wrist) goes with the cuff. */
function wristShare(y, o) {
  const cuff = 1 - smooth((y + 12) / 36);
  o.b[0] = 0; o.b[1] = CUFF; o.b[2] = o.b[3] = 0;
  o.w[0] = 1 - cuff; o.w[1] = cuff; o.w[2] = o.w[3] = 0;
}
function palmSkin(skin, f) {
  const cols = Math.max(16, Math.round(52 * f)), rows = Math.max(14, Math.round(46 * f));
  skin.sheet(rows, cols, (j, k, o) => {
    const v = j / (rows - 1), th = -Math.PI + 2 * Math.PI * k / cols;
    const thumb = grown(v, th, o.p);
    wristShare(o.p.y, o);
    // The ball of the thumb goes with the thumb's first bone
    o.b[2] = 13; o.w[2] = thumb * (1 - beyond); o.b[3] = 14; o.w[3] = thumb * beyond; o.w[0] *= 1 - thumb; o.w[1] *= 1 - thumb;
    o.p.applyMatrix4(HAND);
    o.u = k / cols; o.v = 1 - v;
  }, { rect: STRIP.palmAt });
}
/** The closing strap around the wrist: a band over the end of the cuff, edges turned down. */
function strapSkin(skin, f) {
  const cols = Math.max(14, Math.round(40 * f)), edge = [[-1, -1.2], [-.2, .9], [1.5, 1.3], [12.5, 1.3], [14.2, .9], [15, -1.2]];
  skin.sheet(edge.length, cols, (j, k, o) => {
    const [y, lift] = edge[j], th = -Math.PI + 2 * Math.PI * k / cols, sin = Math.sin(th), cos = Math.cos(th);
    // Wide enough to cover the cuff of the sleeve, which ends inside it
    const a = Math.max(curve(PALM.a, y), 28.2) + .9 + lift, b = 19 + lift;
    o.p.set(rounded(sin, 2.6) * a, y, rounded(cos, 2.6) * b).applyMatrix4(HAND);
    o.u = k / cols; o.v = 1 - (y + 1) / 16;
    wristShare(y, o);
  }, { rect: STRIP.strapAt });
}
function handGeometry(side, level) {
  const f = quality(level), skin = new Skin();
  palmSkin(skin, f);
  DIGITS.forEach((d, k) => digitSkin(skin, d, k, f));
  strapSkin(skin, f);
  return skin.build(side);
}

const paper = (w, h) => {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  return ctx?.measureText && ctx.getImageData ? { cv, ctx } : null; // a page without a real canvas gets a plain glove
};
const hex = n => "#" + n.toString(16).padStart(6, "0");
/** Paints the sheet three times over the same drawing: colours, heights (for the relief) and kind of cloth. */
function drawGlove(ctx, px, layer, team) {
  const colour = layer === "colour", high = layer === "height";
  // kind: red = knit (255), smooth print (128) or suede (0); green = how rough
  const ink = (c, h, kind) => colour ? c : high ? `rgb(${h},${h},${h})` : kind;
  const KNIT = "rgb(255,236,0)", SUEDE = "rgb(0,244,0)", PRINT = "rgb(128,105,0)", RUBBER = "rgb(128,150,0)";
  // A glove that has been raced in is a light grey, not white
  const white = "#a7a8a6", dark = "#2c2e33", suede = "#4b4e55", teamInk = hex(team), print = "#25272b", side = "#3f4249";
  ctx.setTransform(px, 0, 0, px, 0, 0);
  ctx.fillStyle = ink(dark, 128, KNIT);
  ctx.fillRect(0, 0, ATLAS.w, ATLAS.h);
  const dots = (x, y, w, h, pitch, r, shade, lift) => {
    // Printed silicone is a film: half the size the pads were drawn at first, and a quarter as high
    pitch *= .6; r *= .5; lift = Math.round(128 + (lift - 128) * .25);
    ctx.fillStyle = ink(shade, lift, PRINT);
    for (let row = 0, yy = y + pitch / 2; yy < y + h; yy += pitch * .866, row++) for (let xx = x + pitch / 2 + (row % 2) * pitch / 2; xx < x + w - r; xx += pitch) {
      ctx.beginPath();
      for (let k = 0; k < 6; k++) ctx.lineTo(xx + r * Math.cos(k * Math.PI / 3), yy + r * Math.sin(k * Math.PI / 3));
      ctx.fill();
    }
  };
  // Cloth pushed together lies in short uneven folds: `n` of them between x0 and x1, scattered about y
  let seed = 4099;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  // Each fold is a soft valley with a lit ridge beside it, not a drawn line
  const folds = (x0, x1, y, spread, n, depth, kind, dark = .16) => {
    for (let k = 0; k < n; k++) {
      const yy = y + (rnd() - .5) * 2 * spread, a = x0 + (x1 - x0) * rnd() * .22, b = x1 - (x1 - x0) * rnd() * .22, sag = (rnd() - .5) * 3.4, end = (rnd() - .5) * 3.2;
      // Thin cloth wrinkles wide and shallow: a narrow deep line reads as engraved
      const shade = dark * (.3 + .6 * rnd()), deep = Math.round(128 + (depth - 14 + 26 * rnd() - 128) * .5), wide = 1.1 + 1.6 * rnd();
      const line = (off, style, w) => { ctx.strokeStyle = style; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(a, yy + off); ctx.quadraticCurveTo((a + b) / 2, yy + sag + off, b, yy + end + off); ctx.stroke(); };
      ctx.lineCap = "round";
      if (high) { line(-wide * .9, `rgb(${256 - deep + 20},${256 - deep + 20},${256 - deep + 20})`, wide * 1.3); line(0, `rgb(${deep},${deep},${deep})`, wide); }
      else if (colour) { line(0, `rgba(0,0,0,${(shade * .45).toFixed(3)})`, wide * 2.4); line(0, `rgba(0,0,0,${shade.toFixed(3)})`, wide * .8); line(-wide * 1.1, "rgba(255,255,255,.05)", wide); }
      else line(0, kind, wide);
    }
  };
  const stitch = (x, y0, y1) => {
    // A raised welt with a row of thread on each side of it
    ctx.fillStyle = ink("#3a3d42", 190, KNIT); ctx.fillRect(x - .55, y0, 1.1, y1 - y0);
    if (!high && !colour) return;
    ctx.fillStyle = ink("#c9cdd2", 150, KNIT);
    for (const off of [-1.25, 1.0]) for (let y = y0 + .4; y < y1 - 1; y += 1.9) ctx.fillRect(x + off, y, .32, 1.15);
  };
  const strip = (x, y, w, h, d, k) => {
    const seam = SEAM / (2 * Math.PI) * w, mid = x + w / 2, scale = h / (d.total - d.from + 1), at = yy => y + h - (yy - d.from) * scale;
    // Back: light knit; sides between the seams: dark stretch cloth; palm side: suede
    ctx.fillStyle = ink(suede, 128, SUEDE); ctx.fillRect(x, y, w, h);
    ctx.fillStyle = ink(white, 128, KNIT); ctx.fillRect(mid - seam, y, 2 * seam, h);
    // The back is cut from two cloths: a darker panel runs along the side away from the thumb
    ctx.fillStyle = ink(side, 128, KNIT); ctx.fillRect(mid + seam * .38, y, seam * .62, h);
    // The team's colour on the back of the last joint
    ctx.fillStyle = ink(teamInk, 128, KNIT);
    if (k === 0) ctx.fillRect(mid - seam, y, 2 * seam, at(d.ys[2] - 2) - y);
    else ctx.fillRect(mid - seam, at(d.ys[2] + 9), 2 * seam, 2.2);
    // Over a bent joint the cloth is drawn tight and creases beside it; inside the joint it folds deep. Two or three
    // creases that cross the whole back, each its own way: a stack of short ones reads as printed
    for (const j of [1, 2]) {
      folds(mid - seam + 1, mid + seam - 1, at(d.ys[j]), 3.2, d.thumb ? 2 : 3, 78, KNIT, .13);
      folds(mid - seam + 1, mid + seam - 1, at(d.ys[j] - 9), 2.2, 1, 88, KNIT, .08);
      for (const [a, b] of [[x, mid - seam - 1.5], [mid + seam + 1.5, x + w]]) folds(a, b, at(d.ys[j]), 2.4, 3, 52, SUEDE, .4);
    }
    // Silicone print on the pads of each bone, both halves of the palm side
    for (let j = 0; j < 3; j++) {
      const top = at(d.ys[j] + d.len[j] - (j === 2 ? 3 : 5)), low = at(d.ys[j] + (j ? 5 : 16));
      if (d.thumb && j === 0) continue;
      for (const sx of [x + .8, mid + seam + 2.2]) dots(sx, top, w / 2 - seam - 3, low - top, 3.1, 1.15, print, 205);
    }
    stitch(mid - seam, y, y + h); stitch(mid + seam, y, y + h); stitch(mid + seam * .38, y, y + h);
    if (d.thumb) {
      // The thumb is sewn in a little past its knuckle: up to that seam it is the palm's suede, so that the line
      // where it lies on the palm's cloth does not show
      // where it lies on the palm's cloth does not show. The seam is flat and its thread the suede's own grey: a
      // raised welt with pale stitches, seen along the thumb, broke up into a ragged edge
      const sewn = at(d.ys[1] + 17);
      ctx.fillStyle = ink(suede, 128, SUEDE); ctx.fillRect(x, sewn, w, y + h - sewn);
      ctx.fillStyle = ink("#3c3f45", 140, SUEDE); ctx.fillRect(x, sewn - .35, w, .7);
    }
  };
  DIGITS.forEach((d, k) => d.thumb ? strip(...STRIP.thumbAt, d, k) : strip(2 + k * STRIP.finger, 2, STRIP.finger - 2, STRIP.long - 2, d, k));
  // Palm sheet: back of the hand in the middle, palm at both edges
  const [px0, py0, pw, ph] = STRIP.palmAt, mid = px0 + pw / 2, half = pw * .245;
  ctx.fillStyle = ink(suede, 128, SUEDE); ctx.fillRect(px0, py0, pw, ph);
  ctx.fillStyle = ink(white, 128, KNIT); ctx.fillRect(mid - half, py0, 2 * half, ph);
  // A slanted band of the team's colour and a dark one beside it across the back
  ctx.save();
  ctx.beginPath(); ctx.rect(mid - half, py0, 2 * half, ph); ctx.clip();
  for (const [off, wide, c] of [[0, 15, teamInk], [17, 3.2, dark]]) {
    ctx.fillStyle = ink(c, 128, KNIT);
    ctx.beginPath(); ctx.moveTo(mid - half, py0 + 58 + off); ctx.lineTo(mid + half, py0 + 30 + off); ctx.lineTo(mid + half, py0 + 30 + off + wide); ctx.lineTo(mid - half, py0 + 58 + off + wide); ctx.fill();
  }
  // Stretch ribs over the knuckles
  for (let n = 0; n < 9; n++) { ctx.fillStyle = ink("rgba(0,0,0,.09)", 108, KNIT); ctx.fillRect(mid - half + 2, py0 + 5 + n * 1.7, 2 * half - 4, .55); }
  // Above the strap the cloth gathers when the wrist bends; over the knuckles it creases
  folds(mid - half + 2, mid + half - 2, py0 + ph * .70, 5, 11, 80, KNIT, .11);
  folds(mid - half + 2, mid + half - 2, py0 + 12, 5, 9, 86, KNIT, .09);
  // The game's name, printed in raised rubber
  ctx.fillStyle = ink("#16181b", 215, RUBBER);
  ctx.font = "italic 900 15px Arial, Helvetica, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.save(); ctx.translate(mid, py0 + 82); ctx.rotate(-.27); ctx.scale(1.25, 1); ctx.fillText("APEX", 0, 0); ctx.restore();
  ctx.restore();
  // Print across the palm: a field of small hexagons, bigger pads under the knuckles and on the heel
  for (const [x0, w] of [[px0 + 2, pw / 2 - half - 5], [mid + half + 3, pw / 2 - half - 5]]) {
    dots(x0, py0 + 6, w, 30, 3.1, 1.15, print, 205);
    dots(x0, py0 + 40, w, 52, 4.4, 1.7, print, 200);
  }
  // The ball of the thumb and the web are one plain patch of suede, sewn on: nothing printed that could stretch.
  // On both halves of the palm: the right hand reads the sheet mirrored, and wore the print on its thumb's ball
  for (const x0 of [mid + half + 2.2, px0]) {
    const w = pw / 2 - half - 2.2;
    ctx.fillStyle = ink(suede, 128, SUEDE); ctx.fillRect(x0, py0 + 4, w, 92);
    ctx.fillStyle = ink("#34363b", 170, SUEDE); ctx.fillRect(x0, py0 + 96, w, .9);
    ctx.fillStyle = ink("#c9cdd2", 150, SUEDE);
    if (high || colour) for (let xx = x0 + .4; xx < x0 + w - 1; xx += 1.9) ctx.fillRect(xx, py0 + 94.6, 1.15, .32);
    // Soft: a hard dark line on the ball of the thumb reads as drawn on
    folds(x0 + 2, x0 + w - 2, py0 + 26, 9, 7, 70, SUEDE, .15);
  }
  // Creases of the palm
  ctx.strokeStyle = ink("rgba(0,0,0,.4)", 60, SUEDE); ctx.lineWidth = .7;
  for (const [x0, dir] of [[px0, 1], [px0 + pw, -1]]) for (const [ya, yb] of [[36, 30], [52, 62]]) {
    ctx.beginPath(); ctx.moveTo(x0, py0 + ya); ctx.quadraticCurveTo(x0 + dir * 22, py0 + ya - 4, x0 + dir * (pw / 2 - half - 3), py0 + yb); ctx.stroke();
  }
  stitch(mid - half, py0, py0 + ph); stitch(mid + half, py0, py0 + ph);
  // Strap: dark band with stitched edges and a tab in the team's colour where it closes
  const [sx, sy, sw, sh] = STRIP.strapAt;
  ctx.fillStyle = ink("#1b1d20", 150, RUBBER); ctx.fillRect(sx, sy, sw, sh);
  ctx.fillStyle = ink("#5a5e66", 120, RUBBER);
  for (const y of [sy + 4.2, sy + sh - 4.6]) for (let x = sx + .5; x < sx + sw; x += 1.9) ctx.fillRect(x, y, 1.15, .32);
  ctx.fillStyle = ink(teamInk, 175, RUBBER); ctx.fillRect(sx + sw / 2 + 18, sy + 7, 7, sh - 14);
  if (colour) {
    // A used glove: tyre dust and rubber in soft patches, darkest on the palm side and at the finger ends
    let s = 977;
    const r = () => (s = s * 16807 % 2147483647) / 2147483647;
    for (let k = 0; k < 150; k++) {
      const gx = r() * ATLAS.w, gy = r() * 150, size = 5 + 16 * r(), g = ctx.createRadialGradient(gx, gy, 0, gx, gy, size);
      const grey = r() < .6 ? "62,58,54" : "128,118,104";
      g.addColorStop(0, `rgba(${grey},${(.07 + .11 * r()).toFixed(3)})`); g.addColorStop(1, `rgba(${grey},0)`);
      ctx.fillStyle = g; ctx.fillRect(gx - size, gy - size, 2 * size, 2 * size);
    }
    DIGITS.forEach((d, k) => {
      const [x, y, w, h] = d.thumb ? STRIP.thumbAt : [2 + k * STRIP.finger, 2, STRIP.finger - 2, STRIP.long - 2];
      const g = ctx.createLinearGradient(0, y, 0, y + h * .45);
      g.addColorStop(0, "rgba(48,45,42,.36)"); g.addColorStop(1, "rgba(48,45,42,0)");
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h * .45);
    });
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
/** Relief and kind of cloth in one sheet: red, green = slope of the surface; blue = knit, print or suede; alpha = roughness. */
function reliefSheet(w, h) {
  const high = paper(w, h), kind = paper(w, h);
  if (!high || !kind) return null;
  drawGlove(high.ctx, w / ATLAS.w, "height", 0);
  drawGlove(kind.ctx, w / ATLAS.w, "kind", 0);
  const H = high.ctx.getImageData(0, 0, w, h)?.data, K = kind.ctx.getImageData(0, 0, w, h)?.data, out = new Uint8Array(w * h * 4);
  if (!H || !K) return null;
  const at = (x, y) => H[(Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = ((h - 1 - y) * w + x) * 4, s = (y * w + x) * 4;
    out[k] = 128 - Math.max(-127, Math.min(127, (at(x + 1, y) - at(x - 1, y)) * 1.5));
    out[k + 1] = 128 + Math.max(-127, Math.min(127, (at(x, y + 1) - at(x, y - 1)) * 1.5));
    out[k + 2] = K[s]; out[k + 3] = K[s + 1];
  }
  const tex = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4; tex.needsUpdate = true;
  return tex;
}
/** Fine cloth that repeats every 6 mm: red, green = slope of a plain knit; blue, alpha = slope of brushed suede. */
function clothTile() {
  const n = 128, knit = new Float32Array(n * n), nap = new Float32Array(n * n), out = new Uint8Array(n * n * 4);
  let seed = 9173;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    // Eight wales of loops: each loop a small V, rows offset by half a loop
    const u = x / n * 8, v = y / n * 10, col = u - Math.floor(u) - .5, row = v + Math.abs(col) * 1.1;
    knit[y * n + x] = (.5 + .5 * Math.cos(row * 2 * Math.PI)) * (1 - 1.5 * col * col) - 1.4 * Math.pow(Math.abs(col) * 2, 6);
    nap[y * n + x] = rnd();
  }
  // Short fibres lying one way: the noise smeared along y
  for (let pass = 0; pass < 2; pass++) for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) nap[y * n + x] = (nap[y * n + x] * 2 + nap[((y + 1) % n) * n + x] + nap[((y + n - 1) % n) * n + x]) / 4;
  const slope = (a, x, y, dx, dy) => a[((y + dy + n) % n) * n + (x + dx + n) % n] - a[((y - dy + n) % n) * n + (x - dx + n) % n];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const k = (y * n + x) * 4, byte = v => Math.round(128 + 127 * Math.max(-1, Math.min(1, v)));
    out[k] = byte(-slope(knit, x, y, 1, 0) * 1.6); out[k + 1] = byte(-slope(knit, x, y, 0, 1) * 1.6);
    out[k + 2] = byte(-slope(nap, x, y, 1, 0) * 2.6); out[k + 3] = byte(-slope(nap, x, y, 0, 1) * 2.6);
  }
  const tex = new THREE.DataTexture(out, n, n, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4; tex.needsUpdate = true;
  return tex;
}

/**
 * Dresses one cloth material as the glove: its own colour sheet, relief and fine cloth. Both hands share it.
 * Returns setTeam(hex) to repaint the team's colour and setDetail(level) for a smaller sheet.
 */
export function dressGloveMaterial(mat, { team = 0xc8281e, level = "high" } = {}) {
  let size = 0, colour = null;
  const paint = () => {
    const wide = level === "high" ? 2048 : 1024;
    if (wide !== size) { colour = paper(wide, wide / 2); size = wide; mat.map?.dispose(); mat.map = null; }
    if (!colour) return;
    drawGlove(colour.ctx, size / ATLAS.w, "colour", team);
    if (!mat.map) { mat.map = new THREE.CanvasTexture(colour.cv); mat.map.colorSpace = THREE.SRGBColorSpace; mat.map.anisotropy = 8; }
    mat.map.needsUpdate = true;
  };
  paint();
  const relief = colour ? reliefSheet(1024, 512) : null, cloth = relief ? clothTile() : null, sheen = { value: 1 };
  mat.color.setHex(colour ? 0xffffff : 0xc9cbcd);
  mat.normalMap = relief; mat.roughnessMap = null;
  mat.normalScale.set(1.1, 1.1);
  mat.side = THREE.DoubleSide; // the fold of the web turns its inside out when the thumb opens
  if (relief) {
    const before = mat.onBeforeCompile, key = mat.customProgramCacheKey?.() ?? "";
    mat.customProgramCacheKey = () => key + "_apex_glove_cloth_1";
    mat.onBeforeCompile = (shader, renderer) => {
      before?.(shader, renderer);
      shader.uniforms.uGloveCloth = { value: cloth };
      shader.uniforms.uGloveSheen = sheen;
      // The fine cloth repeats every 6 mm of the sheet
      shader.uniforms.uGloveTile = { value: new THREE.Vector2(ATLAS.w / 6, ATLAS.h / 6) };
      shader.fragmentShader = ("uniform sampler2D uGloveCloth;\nuniform vec2 uGloveTile;\nuniform float uGloveSheen;\n" + shader.fragmentShader)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp(texture2D(normalMap, vNormalMapUv).a * uGloveSheen, .2, 1.);")
        .replace("#include <normal_fragment_maps>", `
          vec4 gloveRelief = texture2D(normalMap, vNormalMapUv);
          vec4 gloveCloth = texture2D(uGloveCloth, vNormalMapUv * uGloveTile) * 2. - 1.;
          vec3 mapN = vec3((gloveRelief.xy * 2. - 1.) * normalScale, 0.);
          mapN.xy += gloveCloth.xy * (.55 * clamp(gloveRelief.b * 2. - 1., 0., 1.)) + gloveCloth.zw * (.42 * clamp(1. - gloveRelief.b * 2., 0., 1.));
          mapN.z = sqrt(max(.04, 1. - dot(mapN.xy, mapN.xy)));
          normal = normalize(tbn * mapN);`);
    };
  }
  mat.needsUpdate = true;
  return {
    /** Wet cloth is darker and shines a little. */
    setWet(wet) { sheen.value = wet ? .62 : 1; mat.color.setScalar(colour ? (wet ? .74 : 1) : .79); },
    setTeam(next) { if (next !== team) { team = next; paint(); } },
    setDetail(next) { if (next !== level) { level = next; paint(); mat.needsUpdate = true; } },
  };
}

/**
 * One gloved hand on its bones, bound in the grip. Hang `group` in the hand's pivot on the rim.
 * pose(open, pull, sway, press, clutch, tight, row) moves fingers and thumb without allocating.
 */
export function buildGlove({ side, level = "high", material, tabMaterial = null }) {
  const name = side > 0 ? "left" : "right", group = new THREE.Group();
  group.name = "AR-01 / " + name + " glove";
  // Bones: the hand, then knuckle, middle and end joint of index, middle, ring and little finger, then the thumb's three
  const hand = new THREE.Bone(), bones = [hand], rest = [], mirror = new THREE.Matrix4().makeScale(side, 1, 1);
  hand.name = name + "_hand";
  DIGITS.forEach((d, k) => {
    let parent = hand, above = null;
    boneFrames(d, GRIP_ANGLES[k]).forEach((frame, j) => {
      const bone = new THREE.Bone();
      bone.name = j === 0 && k === 0 ? "AR-01 / " + name + " shift finger" : name + "_" + d.name + (j + 1);
      // Frames carry the mm of the hand's table: bones keep only place and turn
      _m.copy(mirror).multiply(frame).multiply(mirror).decompose(_v, _q, _p);
      const world = new THREE.Matrix4().compose(_v, _q, ONE);
      if (above) _m.copy(above).invert().multiply(world).decompose(bone.position, bone.quaternion, _p);
      else { bone.position.copy(_v); bone.quaternion.copy(_q); }
      rest.push({ bone, q: bone.quaternion.clone() });
      parent.add(bone); bones.push(bone); parent = bone; above = world;
    });
  });
  // The end of the cuff: the arm turns it, and the wrist of the glove bends between it and the palm
  const cuff = new THREE.Bone();
  cuff.name = name + "_cuff";
  _m.copy(mirror).multiply(HAND).multiply(mirror).decompose(cuff.position, cuff.quaternion, _p);
  const cuffRest = cuff.quaternion.clone();
  hand.add(cuff); bones.push(cuff);
  const mesh = new THREE.SkinnedMesh(handGeometry(side, level), material);
  mesh.name = "AR-01 / " + name + " glove skin";
  mesh.frustumCulled = false; // the bones move it
  mesh.add(hand);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  group.add(mesh);
  if (tabMaterial) {
    // Moulded pull tab at the end of the strap, on the back of the wrist; it goes with the cuff
    const tab = new THREE.Mesh(new THREE.BoxGeometry(.014, .009, .002).translate(-.008 * side, .007, .0202), tabMaterial);
    tab.name = "AR-01 / " + name + " strap tab";
    cuff.add(tab);
  }
  // The thumb's other poses, as turns of its three bones: lifted off while the hand lets go, and on its button
  const thumb = rest.slice(12), g = GRIP_ANGLES[4];
  const turned = (j, x, z = 0) => thumb[j].q.clone().multiply(_q.setFromAxisAngle(Z, side * z)).multiply(new THREE.Quaternion().setFromAxisAngle(X, -x));
  const away = [turned(0, -.16, -.18), turned(1, -g[1] * .5), turned(2, -g[2] * .5)];
  const shut = [turned(0, .30, .10), turned(1, .45), turned(2, .75 - g[2])];
  const onButtons = THUMB_REACHES.map(T => [turned(0, T.swingX, T.swingZ), turned(1, T.bend[0] - g[1]), turned(2, T.bend[1] - g[2])]);
  const flex = (k, by) => { const r = rest[k]; r.bone.quaternion.copy(r.q).multiply(_q.setFromAxisAngle(X, -by)); };
  return {
    group, mesh, bones, shiftFinger: bones[1],
    /** Turns the end of the cuff away from the hand's own line by a turn given in the frame of the pivot (as the arm found it). */
    bendWrist(turn) { cuff.quaternion.multiplyQuaternions(turn, cuffRest); },
    triangles: () => mesh.geometry.index.count / 3,
    setDetail(next) { if (next === level) return; level = next; mesh.geometry.dispose(); mesh.geometry = handGeometry(side, level); },
    /**
     * open 0-1: the hand lets go, finger after finger from the index. pull 0-1: index and middle finger hook the
     * shift paddle towards the driver. sway: the thumb's small life (rad towards the middle of the wheel). press 0-1: thumb on the button
     * of `row` (0 to 3 from above). clutch 0-1: ring and little finger pull the clutch paddle. tight 0-1: the hand clenches, as before braking.
     * fist 0-1: an empty hand shuts, the thumb over the fingers.
     */
    pose(open = 0, pull = 0, sway = 0, press = 0, clutch = 0, tight = 0, row = 1, fist = 0) {
      for (let k = 0; k < 4; k++) {
        const o = smooth(open * 1.3 - .1 * k), a = GRIP_ANGLES[k], tug = k < 2 ? pull : clutch;
        // An open hand in the air stays loosely curled; a pulling finger hooks its end joint behind the paddle
        flex(k * 3, lerp(-o * (a[0] - .25) + (.02 * tight + .09 * tug) * (1 - o), FIST[0] - .05 * k - a[0], fist));
        flex(k * 3 + 1, lerp(-o * (a[1] - .55) + (.015 * tight + .2 * tug) * (1 - o), FIST[1] - a[1], fist));
        flex(k * 3 + 2, lerp(-o * (a[2] - .30) + (.07 * tight + .34 * tug) * (1 - o), FIST[2] - a[2], fist));
      }
      const off = smooth(open * 1.6), on = press * (1 - off), onButton = onButtons[row] ?? onButtons[1];
      for (let j = 0; j < 3; j++) {
        const q = thumb[j].bone.quaternion.copy(thumb[j].q);
        // No two hands lie alike: the right thumb rests a little straighter and further in
        if (side < 0 && j) q.multiply(_q.setFromAxisAngle(X, j === 1 ? .04 : .2));
        if (off > 0) q.slerp(away[j], off);
        if (fist > 0) q.slerp(shut[j], fist);
        if (on > 0) q.slerp(onButton[j], on);
        // A clenching hand, and one that pulls a paddle against the thumb, hooks the thumb's end deeper
        if (j === 2) q.multiply(_q.setFromAxisAngle(X, -(.14 * tight + .1 * pull) * (1 - on) * (1 - off)));
      }
      // The free thumb wanders about its knuckle; its ball stays on the grip
      thumb[1].bone.quaternion.multiply(_q.setFromAxisAngle(Z, -side * (sway + (side < 0 ? .06 : 0)) * (1 - on)));
    },
  };
}
