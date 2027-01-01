/**
 * rescue-rig.js: how the wreck gets on the hook. One of the crew takes a strap from the locker of the crane truck, carries it folded in one hand
 * to the car and hands one end through the slot of the roll hoop to a second one on the other side; both hang their eye on the hook, whose
 * latch snaps shut. Two more have tied a guide rope to the front suspension and one to the crash structure at the tail: with these they
 * steady the car while it hangs. The operator moves one lever for every movement of the crane, a moment before it moves.
 *
 *   const rig = new LiftRig(director, scene)      one for every scene of rescue.js
 *   rig.work(c, k, dt)      c is at the hoop (k 0: he has the strap, 1: across from him)
 *   rig.tie(c, k, dt) · rig.guide(c, k, dt)       a guide rope: tied to the car, then held (k 0 front, 1 tail)
 *   rig.lift(v) · rig.step(v, dt)                 the car leaves the ground: from here on lift-load.js moves it
 *   rig.draw(gear)
 *
 * Places on the car are in its own axes (crew-space.js). What the load does is in lift-load.js, straps and ropes are in lift-rope.js.
 */
import { armTo, CAR_RIDE } from "./crew-space.js";
import { COM, LiftedLoad, LINE, SLOT, STRAP } from "./lift-load.js";
import { Rope } from "./lift-rope.js";
import { COLOURS, RED, STEEL } from "./lift-gear.js";

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v), mix = (a, b, t) => a + (b - a) * t;
const ramp = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const REST = 0.45;                                           // s: how long the hands take back to his sides after work
export const HOOK_UP = 1.05;                                 // the hook over the origin of the car while they hang the strap on it [m]
export const TAUT = SLOT[1] + Math.sqrt(((STRAP - 2 * SLOT[0]) / 2) ** 2 - SLOT[0] ** 2) + LINE; // the tip over the origin of the car when the strap has just become straight
const THROUGH = 1.55, TAKEN = 2.0, SNAP = 4.95, AWAY = 5.15, FIRST = 3.7; export const DONE = 5.75; // s of the work at the hoop
export const TIE = 2.4, CARRY_TIME = 1.7;                     // s: for one knot, at the locker
const OVER_COM = 1.66;                                       // three straps: the hook so high over the origin of the car
const NOSE = [0, 0.09, 2.36], NO_NOSE = [0, 0.15, 1.62], TAIL = [0, 0.125, -2.12]; // where the guide ropes are tied: round the nose behind the wing, or what is left of it, and the crash structure at the tail
const OUT = 2.45, ALONG = [1.7, -1.7], ROPE_LONG = 4.2, NA = 20, NG = 24;
const DRAWN = new Float64Array((NG * 3 + 1) * 3), TAIL_END = new Float64Array(15);
const H = new Float64Array(12), A3 = new Float64Array(3), B3 = new Float64Array(3), C3 = new Float64Array(3), E1 = new Float64Array(3), E2 = new Float64Array(3), K3 = new Float64Array(3), T0 = new Float64Array(3), T1 = new Float64Array(3), Q4 = new Float64Array(8);
const set = (o, x, y, z) => { o[0] = x; o[1] = y; o[2] = z; return o; }, lerp = (o, a, b, t) => { for (let i = 0; i < 3; i++) o[i] = mix(a[i], b[i], t); return o; };

export class LiftRig {
  constructor(rd, sc) {
    this.rd = rd; this.sc = sc; this.load = new LiftedLoad(); this.a = new Rope(NA, 0.35); this.b = new Rope(NA, 0.35); this.c = new Rope(NA, 0.35); this.thread = new Float64Array(6); this.hank = new Float64Array(5); this.hand = "R"; this.points = new Float64Array(9);
    this.guides = [0, 1].map(() => ({ rope: new Rope(NG, 0.08), state: 0, who: -1, t: 0, side: 1, x: 0, z: 0, gather: 0, held: 0, gave: false, up: false, low: 1e9 })); this.levers = new Float32Array(4); this.lidT = this.lid = 0; this.cmd = { yaw: 0, main: 0, jib: 0, ext: 0, legs: 0 }; this.was = { yaw: 0, main: 0, jib: 0, ext: 0, legs: 0 };
    for (const r of [this.a, this.b, this.c]) { r.round = 0.93; r.drag = 4; r.quick = 2.6; } for (const g of this.guides) { g.rope.round = 0.80; g.rope.drag = 2.4; }
    this.reset();
  }
  reset() {
    for (const g of this.guides) { g.far = false; g.hold = 0; } this.t = 0; this.from = 1.06; this.close = false; this.state = 0;       // 0 in the locker, 1 over a shoulder, 2 in their hands, 3 on the hook, 4 off the hook and on its way out through the hoop, 5 put away
    this.side = 1; this.single = false; this.latch = 0; this.pull = 0.2; this.miss = this.gap = 0; this.fetchT = 0; this.sat = 0; this.wait = 0; this.live = false; this.off = 0; this.ratchet = 0; this.levers.fill(0); this.lid = this.lidT = 0; this.landT = 0; this.lidSide = 1; this.sideOk = false; this.three = false; this.hookFree = false; this.ran = false; this.offSide = 1; this.coil = 0; this.stowT = 0; this.spare = 0; this.a.whole = this.b.whole = this.c.whole = true; this.gap0 = this.gap1 = this.miss0 = this.miss1 = 0; this.seen0 = this.seen1 = -9;
    for (const g of this.guides) { g.state = 0; g.who = -1; g.t = g.held = 0; g.gave = g.up = false; g.low = 1e9; g.gather = 0; g.seen = -9; }
    for (const k in this.cmd) this.cmd[k] = this.was[k] = 0; this.load.live = false;
  }
  get secured() { return this.t >= SNAP; }
  get released() { return this.t >= DONE; }

  // ---------------------------------------------------------------- places
  /** The hook as it hangs now. */
  hook(v, o) { const C = v.crane, L = this.load; if (this.live) return set(o, L.hook[0], L.hook[1], L.hook[2]); const l = Math.hypot(C.swX, C.swZ, 2.2); return set(o, C.tipX + C.swX / l * LINE, C.tipY - LINE * 2.2 / l, C.tipZ + C.swZ / l * LINE); }
  /** The slot of the hoop, or the middle between three straps, metres along the car; and the tip over its origin when it hangs. */
  get along() { return this.three ? COM[2] : SLOT[2]; }
  get taut() { return this.three ? OVER_COM + LINE : TAUT; }
  /** Is the hoop still good for a strap? Silverstone 2022: round a rear wheel, the front suspension, the halo. */
  look() { const sc = this.sc, s = this.side; this.three = sc.righted && (sc.flags >> 8 & 1) === 1 && sc.severity > 0.8; const p = this.points; p[0] = s * 0.35; p[1] = 0.30; p[2] = -1.12; p[3] = -s * 0.52; p[4] = 0.20; p[5] = 1.02; p[6] = s * 0.28; p[7] = 0.73; p[8] = -0.12; }
  /** Metres out of the middle, toward the one who has the hook in his hands: the operator brings it to them one after the other. */
  get reachOut() { return this.side * 0.24 * (1 - 2 * ramp(FIRST - 0.1, FIRST + 0.7, this.t)) * (1 - ramp(SNAP, DONE, this.t)); }
  slot(s, o) { return this.rd.space.toWorld(this.sc.index, s * SLOT[0], SLOT[1], SLOT[2], o); }
  /** Where the car's hoop is supposed to be, and the way it points: for the people on the ropes. */
  _plan(v) { const C = v.crane, y = C.hookYaw; this.px = C.tipX; this.pz = C.tipZ; this.py = C.tipY - this.taut; this.ps = Math.sin(y); this.pc = Math.cos(y); }
  /** A place to stand with guide rope k: well out on the side away from the truck, ahead of the nose or behind the tail. */
  guidePlace(v, k, o) {
    const sc = this.sc, g = this.guides[k], a = this.at(k), held = sc.loaded === 1; let x, z, s, c;
    if (held) { this._plan(v); s = this.ps; c = this.pc; const ax = a[0] * g.side, az = a[2] - this.along; x = this.px + c * ax + s * az; z = this.pz - s * ax + c * az; }
    else { s = Math.sin(sc.loaded === 2 ? v.yaw + (sc.backward ? Math.PI : 0) : sc.yaw); c = Math.cos(sc.loaded === 2 ? v.yaw + (sc.backward ? Math.PI : 0) : sc.yaw); const p = sc.posed ? sc.P : sc.pos; x = p.x + c * a[0] * g.side + s * a[2]; z = p.z - s * a[0] * g.side + c * a[2]; }
    const w = this.away(v), ox = Math.cos(v.yaw) * w, oz = -Math.sin(v.yaw) * w, l = ALONG[k];
    x += ox * OUT * 0.86 + s * l; z += oz * OUT * 0.86 + c * l;
    if (held && sc.lift > 4) { // the car has to come round: he goes ahead of his end of it, on the side it has to turn to, and draws it after him
      const need = clamp(Math.atan2(Math.sin(sc.yaw1 - this.load.yaw), Math.cos(sc.yaw1 - this.load.yaw)) / 0.6, -1, 1), m = Math.abs(need), e = k ? -1 : 1, ys = Math.sin(this.load.yaw), yc = Math.cos(this.load.yaw); this.anchor(k, T1);
      x = mix(x, T1[0] + e * (yc * Math.sign(need) * 1.9 + ys * 1.0), m); z = mix(z, T1[2] + e * (-ys * Math.sign(need) * 1.9 + yc * 1.0), m);
    }
    const dx = x - v.x, dz = z - v.z, out = (dx * Math.cos(v.yaw) - dz * Math.sin(v.yaw)) * w, least = v.spec.W / 2 + 1.25; if (out < least) { x += ox * (least - out); z += oz * (least - out); } // never between the load and the truck
    o[0] = x; o[1] = z; return o;
  }
  /** Hands on the car itself: from when the knots are tied until the tyre goes up with the car: it would take the hands along, and the forearms under it, and again when it comes down to the deck. */
  handsOn(k) {
    const sc = this.sc, g = this.guides[k], L = this.load; if (g.state !== 2 || g.far) return false;
    if (sc.loaded === 1 && sc.lift < 6) return !g.up && (sc.lift < 5 || g.hold > 0.3);
    if (sc.lift > 0 && sc.lift < 5) { const v = sc.vehicles[4]; return this.released || !v || this.side !== this.outer(v); } // if the strap comes from that side as well they stay off with the ropes until it is on
    if (sc.loaded !== 1) return false;
    return sc.lift === 7 && L.clear < 0.6;
  }
  /** Beside the front tyre or the rear one, on the side away from the truck; at the deck beside it on the ground. a: 0, a little nearer or further along. */
  handPlace(v, k, o, a = 0) {
    const sc = this.sc, w = this.away(v), S = this.rd.space;
    if (sc.lift === 7) { const p = this.rd._v0; v.toWorld(p, w * (v.spec.W / 2 + 0.47), 0, -1.62 + (sc.backward ? -1 : 1) * (k ? -1.45 : 1.45) + a); o[0] = p.x; o[1] = p.z; return o; }
    const s = this.outer(v); S.toWorld(sc.index, s * 1.42, 0, (k ? -1.30 : 1.30) + a, T0); o[0] = T0[0]; o[1] = T0[2]; return o;
  }
  /** The side of the car that looks away from the truck. */
  outer(v) { const sc = this.sc, y = sc.loaded === 1 ? this.load.yaw : sc.yaw; return (Math.cos(y) * Math.cos(v.yaw) + Math.sin(y) * Math.sin(v.yaw)) * this.away(v) >= 0 ? 1 : -1; }
  /** Both palms on the tyre (and the end of the wing), the rope in the fingers; whatever the car does, they push and hold, no harder than people can. */
  steady(c, k, v, dt) {
    const g = this.guides[k], S = this.rd.space, i = this.sc.index, s = this.outer(v), e = k ? -1 : 1;
    const x = s * (k ? 1.02 : 0.98); const y = k ? 0.48 : 0.47; S.toWorld(i, x, y, e * 1.30 + 0.13, T0); S.toWorld(i, x + s * k * 0.02, y + k * 0.035, e * 1.30 - 0.13, T1); // the shoulder of the tyre, a hand on each side of its top
    if (this.sc.loaded !== 1) { g.low = T0[1]; g.up = false; } else if (this.sc.lift < 6) { g.low = Math.min(g.low, T0[1]); /* as the rope takes the weight the car dips first */ if (T0[1] > g.low + 0.025 || this.load.clear > 0.015) g.up = true; }
    if (dt < 0) { // letting go: the palms leave it straight toward himself, whatever the tyre does next
      const f = g.free ??= new Float64Array(7); if (!f[6]) { f.set(T0); f.set(T1, 3); f[6] = 1; } const u = 1 - g.hold, back = 0.14 + 0.26 * u, sx = Math.sin(c.yaw) * back, sz = Math.cos(c.yaw) * back; for (let j = 0; j < 2; j++) { const o = j ? T1 : T0; o[0] = f[j * 3] - sx; o[1] = f[j * 3 + 1] + 0.03 + 0.07 * u; o[2] = f[j * 3 + 2] - sz; }
    } else if (g.free) g.free[6] = 0;
    const q = Math.cos(c.yaw), n = -Math.sin(c.yaw), l = (T0[0] - T1[0]) * q + (T0[2] - T1[2]) * n > 0; g.hold = Math.min(1, Math.max(0, (g.hold || 0) + dt / 0.45));
    if (dt > 0) { this._onto(c, "L", l ? T0 : T1, dt); this._onto(c, "R", l ? T1 : T0, dt); }
    this.reach(c, l ? T0 : T1, l ? T1 : T0, g.hold * g.hold * (3 - 2 * g.hold), 0.12, 0.75, 0.08, 0.35); this._fingers(c, "PALM"); c.act = "STEADIES"; c.hold = -1; g.who = c.id; g.seen = this.rd.time;
    g.x = g.tx = T1[0]; g.y = g.ty = T1[1]; g.z = g.tz = T1[2];
  }
  /** How far the fingers of that hand, as it is drawn, are off the tyre or in it: learnt from picture to picture, and the place they go to moves by it. */
  _onto(c, side, o, dt) {
    const S = this.rd.space, F = c.palm ??= new Float64Array(2), k = side === "L" ? 0 : 1, N = Q4; if (!this.guides[c.arg] || this.guides[c.arg].hold < 0.2) F[k] = 0.03; /* they come to it from outside */
    if (c.t > 0.5 && this.guides[c.arg]?.hold > 0.9 && this.rd.cast.castHand?.(c.h, side, H) && Math.hypot(H[9] - c.px, H[11] - c.pz) < 1.3) {
      const d = S.surface(this.sc.index, H[9] - H[3] * 0.085, H[10] - H[4] * 0.085, H[11] - H[5] * 0.085, N);
      if (Math.abs(d) < 0.3) F[k] = clamp(F[k] + clamp(0.018 - d, -0.1, 0.1) * (1 - Math.exp(-dt / (d < 0.018 ? 0.05 : 0.15))), this.sc.loaded === 1 && this.sc.lift < 6 ? -0.03 : -0.07, 0.12); // a tyre that rises away from the hands is not followed with the arms
    }
    o[0] -= Math.sin(c.yaw) * F[k] * 0.9; o[1] += Math.max(0, F[k]) * 0.35; o[2] -= Math.cos(c.yaw) * F[k] * 0.9;
  }
  /** On which side of the truck the car lies: 1 its left. */
  away(v) { if (!this.sat) { const sc = this.sc; this.sat = (sc.pos.x - v.x) * Math.cos(v.yaw) - (sc.pos.z - v.z) * Math.sin(v.yaw) >= 0 ? 1 : -1; } return this.sat; }

  // ---------------------------------------------------------------- arms
  /**
   * Both hands to places in the world, the back as far down as that takes. l, r: null for a hand with nothing to do. w: how much of the way.
   * Returns how far the worse of the two is from where it should be [m].
   */
  reach(c, l, r, w, lean = 0.10, most = 0.95, crouch = 0, twist = 0.4, blend = 0.10) {
    let best = 9, at = lean, bend = lean;
    for (let n = 0; n < 9; n++) {
      const miss = this._bend(c, l, r, w, lean, bend, crouch, twist); if (miss < best - 0.002) { best = miss; at = bend; }
      if (miss < 0.004 || bend >= most) break; bend = Math.min(most, bend + 0.15);
    }
    if (at !== bend) this._bend(c, l, r, w, lean, at, crouch, twist); // bent further than that the arms do not get up to it any more
    else if (best < 0.004 && at > lean) { let a = Math.max(lean, at - 0.15), b = at; for (let n = 0; n < 4; n++) { const q = (a + b) / 2; if (this._bend(c, l, r, w, lean, q, crouch, twist) < 0.004) b = q; else a = q; } this._bend(c, l, r, w, lean, b, crouch, twist); } // no further than it takes: in whole steps his back would jerk while the hands move
    this.rd.cast.castPose?.(c.h, c.P, blend); c.rest = REST; c.restOf = c.task; return best;
  }
  /** His work ends or is broken off: the hands come back to him, then down along his sides, before he turns. Straight from one pose to the other they would swing out into whatever he stands at. */
  rest(c, dt) {
    const F = c.palms, t = REST - (c.rest -= dt), s = Math.sin(c.yaw), k = Math.cos(c.yaw), sc = c.scale, u = ramp(0, 0.22, t), d = ramp(0.16, REST, t);
    for (let i = 0; i < 2; i++) {
      const o = i ? T1 : T0, q = (i ? -1 : 1) * mix(0.19, 0.25, d), f = mix(0.15, 0.05, d);
      o[0] = mix(F[i * 3], c.px + (s * f + k * q) * sc, u); o[1] = mix(F[i * 3 + 1], c.py + 0.84 * sc, d); o[2] = mix(F[i * 3 + 2], c.pz + (k * f - s * q) * sc, u);
    }
    this._bend(c, T0, T1, 1, 0.05, 0.08, 0, 0.4, false); if (c.rest > 0) this.rd.cast.castPose?.(c.h, c.P, 0.08); else { c.rest = 0; this._fingers(c, ""); this.rd.cast.castPose?.(c.h, null); }
  }
  _bend(c, l, r, w, lean, bend, crouch, twist, keep = true) {
    const P = c.P, s = Math.sin(c.yaw), k = Math.cos(c.yaw), sc = c.scale, fore = this.from > 1.2 || this.close ? 0.15 : 0.26; let miss = 0;
    P.fill(0); P[0] = mix(lean * 0.4, bend, w); P[3] = -0.12 * bend; P[11] = P[13] = 0.06 + crouch * w; P[12] = P[14] = 1.9 * P[11]; P[5] = P[8] = 0.10; P[7] = P[10] = 0.35;
    for (let i = 0; i < 2; i++) {
      const t = i ? r : l, q = i ? -1 : 1, F = c.palms ??= new Float64Array(6), n = i * 3; if (!t) { if (keep) { F[n] = c.px + (s * 0.05 + k * q * 0.25) * sc; F[n + 1] = c.py + 0.84 * sc; F[n + 2] = c.pz + (k * 0.05 - s * q * 0.25) * sc; } continue; }
      const x = mix(c.px + (s * fore + k * q * 0.19) * sc, t[0], w), y = mix(c.py + this.from * sc, t[1], w), z = mix(c.pz + (k * fore - s * q * 0.19) * sc, t[2], w), d = armTo(P, q, c.px, c.py, c.pz, c.yaw, sc, x, y, z, twist); if (d > miss) miss = d;
      if (keep) { F[n] = x; F[n + 1] = y; F[n + 2] = z; }
      const o = i ? 8 : 5; if (P[o] < -1.7) P[o] += 2 * Math.PI; // a little behind the head, not once round by the front
    }
    return miss;
  }
  _gap(c, side, t) { if (!t || !this.rd.cast.castHand?.(c.h, side, H)) return 0; const d = Math.hypot(H[9] - t[0], H[10] - t[1], H[11] - t[2]); return d < 0.9 ? d : 0; } // further off: nobody has drawn him lately
  /** The middle of a closed fist as it is drawn at this moment; false if nobody has drawn him lately. */
  _fist(c, side, o) {
    if (!c || c.h < 0 || !this.rd.cast?.castHand?.(c.h, side, H)) return false; const e = side === "L" ? 1 : -1;
    for (let n = 0; n < 3; n++) o[n] = H[9 + n] - H[n] * e * 0.034 - H[3 + n] * 0.013; return Math.hypot(o[0] - c.px, o[2] - c.pz) < 1.3 && Math.abs(o[1] - c.py) < 2.4;
  }
  _fingers(c, name) { if (c.slingHands !== name) { c.slingHands = name; this.rd.cast.castHands?.(c.h, name || null); } }

  // ---------------------------------------------------------------- the strap
  /** At the locker: lid up, down with an arm, and out with it, folded. True when he has it. */
  fetch(c, v, dt) {
    this.lidT = 1; this.lidSide = c.lockerSide || 1; this.fetchT += dt; const K = v.spec.crane.locker, t = this.fetchT, s = this.lidSide, u = ramp(0.3, 0.8, t) * (1 - ramp(1.15, 1.65, t));
    v.toWorld(this.rd._v0, s * (K.x - 0.05), K.y - 0.24, K.z + 0.05); const p = this.rd._v0; set(T0, p.x, p.y, p.z); v.toWorld(p, s * (K.x + 0.17), K.y + 0.04, K.z - 0.16); set(T1, p.x, p.y, p.z);
    this.from = 0.84; this.reach(c, s > 0 ? T0 : T1, s > 0 ? T1 : T0, Math.max(u, 0.02), 0.06, 0.36, 0.95); this.from = 1.06; c.act = "FETCH"; c.hold = -1;
    if (t > 0.95 && !this.state) { this.state = 1; this.a.lay(T0[0], T0[1], T0[2], T0[0], T0[1] - 0.5, T0[2], STRAP / 2); this.b.lay(T0[0], T0[1], T0[2], T0[0] + 0.03, T0[1] - 0.5, T0[2], STRAP / 2); this.a.pin(1, false); this.b.pin(1, false); this.carrier = c.id; this.hand = s > 0 ? "L" : "R"; this.hank.fill(1e6); }
    if (t < CARRY_TIME) return false;
    this.lidT = 0; this.rd.cast.castPose?.(c.h, null); return true;
  }
  /** The other way round: off the shoulder, into the locker, lid down. */
  putAway(c, v, dt) {
    if (this.state !== 1 && this.state !== 5) return true;
    if (this.state === 1 && !this.stowT) this.stowT = 1e-4; this.stowT += dt; this.lidT = this.stowT < 1.35 ? 1 : 0; this.lidSide = c.lockerSide || 1; const K = v.spec.crane.locker, t = this.stowT, s = this.lidSide, u = ramp(0.3, 0.85, t) * (1 - ramp(1.2, 1.7, t)), p = this.rd._v0;
    v.toWorld(p, s * (K.x - 0.05), K.y - 0.24, K.z + 0.08); set(T0, p.x, p.y, p.z); v.toWorld(p, s * (K.x - 0.03), K.y - 0.22, K.z - 0.12); set(T1, p.x, p.y, p.z);
    this.from = 0.84; this.reach(c, s > 0 ? T0 : T1, s > 0 ? T1 : T0, Math.max(u, 0.02), 0.06, 0.36, 0.95); this.from = 1.06; c.act = "PUTS"; c.hold = -1; if (t > 0.9) this.state = 5;
    if (t < 1.75) return false; this.lidT = 0; this.rd.cast.castPose?.(c.h, null); return true;
  }
  /** The car stands on the deck and the hook hangs beside it: both eyes off, the strap out through the hoop hand over hand, and folded in the right hand. */
  unhook(c, v, dt) {
    this.off += dt; const t = this.off, s = Math.sin(c.yaw), k = Math.cos(c.yaw), out = ramp(1.5, 1.9, t); this.hook(v, K3);
    v.toWorld(this.rd._v0, this.offSide * v.spec.W / 2, 1.30, 0); const edge = this.rd._v0.y; // the deck may be higher than his chest where the road is banked
    const pull = t > 1.5 && t < 4.2 ? 0.5 - 0.5 * Math.cos((t - 1.5) * 2 * Math.PI / 0.68) : 0; // arm over arm
    for (let i = 0; i < 2; i++) { const o = i ? T1 : T0, q = i ? -1 : 1, a = i ? pull : 1 - pull, f = mix(0.26, 0.56, a); o[0] = mix(K3[0] + k * q * 0.05, c.px + s * f + k * q * 0.10, out); o[1] = mix(K3[1] + (i ? 0.03 : -0.05), Math.max(edge, c.py + mix(1.15, 1.42, a) * c.scale), out); o[2] = mix(K3[2] - s * q * 0.05, c.pz + k * f - s * q * 0.10, out); }
    const over = ramp(4.2, 4.9, t); this.from = 1.32; this.reach(c, T0, T1, ramp(0, 0.55, t) * (1 - over) + 0.01, 0.05, 0.5); this.from = 1.06; this._fingers(c, t < 4.8 ? "GRIP" : ""); c.act = "TAKES OFF"; c.hold = -1;
    this.latch = ramp(0.7, 0.95, t) * (1 - ramp(1.35, 1.6, t)); set(this.gripA ??= new Float64Array(3), T0[0], T0[1], T0[2]); set(this.gripB ??= new Float64Array(3), T1[0], T1[1], T1[2]);
    if (t > 1.45 && this.state === 3) { this.state = 4; this.hookFree = true; }
    if (t > 4.75 && this.state === 4) { this.state = 1; this.carrier = c.id; this.hand = "R"; this.hank.fill(1e6); this.stowT = 0; this.a.whole = this.b.whole = true; const x = c.px - k * 0.165, y = c.py + 1.47 * c.scale, z = c.pz + s * 0.165; this.a.lay(x, y, z, x + s * 0.15, y - 0.8, z + k * 0.15, 0.94); this.b.lay(x, y, z, x - s * 0.15, y - 0.8, z - k * 0.15, 0.94); this.a.pin(1, false); this.b.pin(1, false); }
    if (t < 5.1) return false; this.rd.cast.castPose?.(c.h, null); return true;
  }
  /** The rope comes in arm over arm once the knot is off. */
  gather(c, k, dt) {
    const g = this.guides[k], s = Math.sin(c.yaw), n = Math.cos(c.yaw), p = 0.5 - 0.5 * Math.cos(g.gather * 2 * Math.PI / 0.62), w = 1 - ramp(2.2, 2.6, g.gather);
    for (let i = 0; i < 2; i++) { const o = i ? T1 : T0, q = i ? -1 : 1, a = i ? p : 1 - p, f = mix(0.22, 0.52, a); set(o, c.px + s * f + n * q * 0.09, c.py + mix(1.0, 1.22, a) * c.scale, c.pz + n * f - s * q * 0.09); }
    this.reach(c, T0, T1, Math.max(0.02, w), 0.03, 0.2); this._fingers(c, w > 0.5 ? "GRIP" : ""); c.act = "GATHERS"; c.hold = -1; const h = p > 0.5 ? T0 : T1; g.tx = h[0]; g.ty = h[1]; g.tz = h[2]; void dt;
    if (g.gather > 2.55) this.rd.cast.castPose?.(c.h, null);
  }
  /** Seconds of the work, both of them together: nothing goes on before every hand is where it has to be. */
  work(c, k, dt) {
    const { sc, rd } = this, v = sc.vehicles[4]; if (!v) return;
    const s0 = this.side, me = k ? -s0 : s0, S = rd.space, t = this.t, i = sc.index; this.hook(v, K3); S.toCar(i, K3[0], K3[1], K3[2], B3); const hx = B3[0], hy = B3[1], hz = B3[2];
    const front = me > 0; // facing the car, the hand toward its nose is the left one on its left side
    let fx, fy, fz, rx, ry, rz, w;
    if (!k) { // he pushes one end through, then the other goes up to the hook
      const a = ramp(0.45, 1.35, t), b = ramp(1.4, TAKEN, t), up = ramp(2.5, 3.6, t), st = ramp(2.1, 2.9, t);
      fx = mix(mix(0.62, 0.255, a), 0.21, b); fy = mix(0.80, SLOT[1] + 0.05, a); fz = mix(-0.56, SLOT[2] - 0.07, a); fx = mix(fx, hx * me + 0.075, st); fy = mix(fy, hy - 0.03, st); fz = mix(fz, hz - 0.02, st);
      rx = mix(0.60, hx * me + 0.045, up); ry = mix(0.72, hy + 0.045, up) + 0.10 * up * (1 - up) * 4; rz = mix(-0.70, hz - 0.06, up); w = ramp(0, 0.5, t) * (1 - (this.single ? ramp(AWAY, DONE, t) : ramp(FIRST + 0.05, FIRST + 0.6, t)));
      if (this.single) { fx = mix(fx, -0.10, ramp(2.15, 2.65, t) * (1 - ramp(3.55, 3.95, t))); fy += 0.28 * ramp(1.85, 2.2, t) * (1 - ramp(3.75, 4.05, t)); } // nobody across from him: he reaches over for the other end
    } else { // he is ready at the slot, takes it, draws it through and hangs it up
      const on = ramp(TAKEN, 2.9, t), up = ramp(3.85, 4.70, t), st = ramp(3.9, 4.6, t);
      fx = mix(0.235, 0.50, on); fy = mix(SLOT[1] + 0.04, 0.84, on); fz = mix(SLOT[2] - 0.05, -0.56, on); fx = mix(fx, hx * me + 0.045, up); fy = mix(fy, hy + 0.045, up) + 0.10 * up * (1 - up) * 4; fz = mix(fz, hz - 0.02, up);
      rx = mix(0.34, hx * me + 0.08, st); ry = mix(0.80, hy - 0.05, st); rz = mix(-0.68, hz - 0.08, st); w = ramp(0.7, 1.4, t) * (1 - ramp(AWAY, DONE, t));
    }
    if (this.three) { const p = this.points; // no slot to go through: round the wheel, over the halo, and the third at the front suspension by the other one
      if (!k) { const a = ramp(0.45, 1.35, t), b = ramp(1.4, TAKEN, t), st = ramp(2.1, 2.9, t); fx = mix(mix(0.72, 0.42, a), 0.30, b); fy = mix(mix(0.80, 0.42, a), 0.80, b); fz = mix(mix(-0.60, -1.04, a), -0.20, b); fx = mix(fx, hx * me + 0.075, st); fy = mix(fy, hy - 0.03, st); fz = mix(fz, hz + 0.02, st); }
      else { const q = 0.04 * Math.sin(t * 6); fx = p[3] * me + 0.10; fy = p[4] + 0.10 + q; fz = p[5] + 0.05; rx = fx; ry = p[4] + 0.08 - q; rz = p[5] - 0.07; w = ramp(0.7, 1.4, t) * (1 - ramp(3.3, 3.9, t)); }
    }
    S.toWorld(i, me * fx, fy, fz, T0); S.toWorld(i, me * rx, ry, rz, T1); const l = front ? T0 : T1, r = front ? T1 : T0;
    const miss = this.reach(c, l, r, w, 0.12, Math.abs(S.wrecks[i].R[7]) > 0.12 ? 0.8 : 1.28, 0.05), gap = w > 0.98 ? Math.max(this._gap(c, "L", l), this._gap(c, "R", r)) : 0;
    this._fingers(c, t < AWAY ? "GRIP" : "OPEN"); c.act = "RIGS"; c.hold = -1;
    if (k) { this.miss1 = miss; this.gap1 = gap; this.seen1 = rd.time; } else { this.miss0 = miss; this.gap0 = gap; this.seen0 = rd.time; }
    if (k && !this.single) return; // he keeps the time for both
    const ready = this.single || t < 0.6 || t >= AWAY || this.seen1 >= rd.time - 0.2 && this.miss1 < 0.05 && this.gap1 < 0.12, mine = t < 0.6 || t >= AWAY || miss < 0.05 && gap < 0.12;
    this.state = Math.max(this.state, 2); if (ready && mine) { this.t += dt; this.wait = 0; } else if ((this.wait += dt) > 1.0) { this.t += dt * 0.6; } // a hand's breadth short: he stretches
    this.latch = ramp(2.4, 2.8, this.t) * (this.t < SNAP ? 1 : 0); if (this.t >= SNAP) this.state = Math.max(this.state, 3);
  }
  /** Where the ends of the strap are, in every state of it. */
  _strap(v, dt) {
    const { sc, rd, a, b, side: s0 } = this, S = rd.space, i = sc.index; if (!this.state || this.state > 4) return;
    this.hook(v, K3);
    if (this.state === 1) { // folded, in one hand: it hangs from the fist and lags a little behind it
      const c = rd.crew[this.carrier]; if (!c || c.h < 0 || c.phase !== 3) { this.state = 0; return; }
      const e = this.hand === "L" ? 1 : -1, s = Math.sin(c.yaw), k = Math.cos(c.yaw), g = this.hank;
      if (rd.cast?.castHand?.(c.h, this.hand, H)) for (let n = 0; n < 3; n++) B3[n] = H[9 + n] - H[n] * e * 0.034 - H[3 + n] * 0.013; else set(B3, c.px + k * e * 0.26, c.py + 0.80 * c.scale, c.pz - s * e * 0.26);
      if (Math.hypot(g[0] - B3[0], g[2] - B3[2]) > 1) { g[3] = B3[0]; g[4] = B3[2]; } const u = Math.min(1, dt * 5); g[3] += (B3[0] - g[3]) * u; g[4] += (B3[2] - g[4]) * u; g[0] = B3[0]; g[1] = B3[1]; g[2] = B3[2];
      if (!c.slingHands) { c.slingHands = "HANK"; rd.cast?.castHands?.(c.h, e > 0 ? "GRIP" : null, e > 0 ? null : "GRIP"); } return;
    }
    if (this.three) { this._threeStraps(dt); return; }
    const t = this.t, L = STRAP - 2 * SLOT[0];
    if (this.state === 2 && t < THROUGH) { // still one length: from one of his hands to the other
      S.toWorld(i, s0 * mix(mix(0.62, 0.225, ramp(0.45, 1.35, t)), 0.12, ramp(1.4, THROUGH, t)), mix(0.80, SLOT[1], ramp(0.45, 1.35, t)), mix(-0.50, SLOT[2], ramp(0.45, 1.35, t)), E1); S.toWorld(i, s0 * 0.60, 0.72, -0.70, E2);
      if (!a.whole) { a.whole = true; a.lay(E2[0], E2[1], E2[2], E1[0], E1[1], E1[2], 0.6); } const d = Math.hypot(E1[0] - E2[0], E1[1] - E2[1], E1[2] - E2[2]); a.length = Math.min(STRAP, d * 1.06 + 0.10); this.spare = STRAP - a.length; /* the rest is still folded in his other hand */ a.pin(0, true, E2[0], E2[1], E2[2]); a.pin(1, true, E1[0], E1[1], E1[2]); this._round(a, dt); a.step(dt); return;
    }
    this.slot(s0, A3); this.slot(-s0, B3); // two halves with the slot between them
    const up0 = ramp(2.5, 3.6, t), on = ramp(TAKEN, 2.9, t), up1 = ramp(3.85, 4.70, t);
    if (t < 3.6 && !this.live) { S.toWorld(i, s0 * 0.60, 0.72, -0.70, E2); S.toCar(i, K3[0], K3[1], K3[2], T0); S.toWorld(i, mix(s0 * 0.60, T0[0], up0), mix(0.72, T0[1], up0) + 0.4 * up0 * (1 - up0), mix(-0.70, T0[2], up0), E2); } else set(E2, K3[0], K3[1], K3[2]);
    if (t < 4.70 && !this.live) { S.toCar(i, K3[0], K3[1], K3[2], T0); const x = mix(-0.15 - 0.35 * on, T0[0] * s0, up1); S.toWorld(i, s0 * x, mix(mix(SLOT[1], 0.84, on), T0[1], up1) + 0.4 * up1 * (1 - up1), mix(mix(SLOT[2], -0.54, on), T0[2], up1), E1); } else set(E1, K3[0], K3[1], K3[2]);
    if (a.whole !== false) { a.whole = false; a.lay(E2[0], E2[1], E2[2], A3[0], A3[1], A3[2], Math.min(L - 0.1, Math.hypot(E2[0] - A3[0], E2[1] - A3[1], E2[2] - A3[2]) * 1.06 + 0.08)); b.lay(B3[0], B3[1], B3[2], E1[0], E1[1], E1[2], 0.1); }
    if (this.state === 4) { // both eyes are in his hands, he draws the strap out through the hoop
      const g = this.gripA; b.length = Math.max(0.05, b.length - 0.85 * dt); b.pin(0, true, B3[0], B3[1], B3[2]); b.pin(1, false); a.pin(0, true, g[0], g[1], g[2]);
      if (b.length > 0.06) { a.length = Math.max(0.3, Math.hypot(g[0] - A3[0], g[1] - A3[1], g[2] - A3[2]) * 1.07); a.pin(1, true, A3[0], A3[1], A3[2]); } else { a.pin(1, false); a.length = Math.max(0.55, a.length - dt * 0.9); }
      this.coil = clamp(this.coil + dt * 0.4, 0, 1); this._round(a, dt); this._round(b, dt); a.step(dt); b.step(dt); return;
    }
    const db = Math.hypot(E1[0] - B3[0], E1[1] - B3[1], E1[2] - B3[2]), da = Math.hypot(E2[0] - A3[0], E2[1] - A3[1], E2[2] - A3[2]);
    if (this.live || t >= 4.70) { this.spare = 0; a.length += (L / 2 - a.length) * Math.min(1, dt * 5); b.length = L - a.length; } else { b.length = clamp(db * 1.05 + 0.02, 0.06, L - da * 1.02); const all = L - b.length, out = da * 1.06 + 0.08 + Math.max(0, t - 2.4) * 0.45; a.length += clamp(Math.min(all, out) - a.length, -2.5 * dt, 2.5 * dt); a.length = Math.max(a.length, da * 1.01); this.spare = Math.max(0, all - a.length); } // he gives it out of his hand as it is drawn through
    a.pin(0, true, E2[0], E2[1], E2[2]); a.pin(1, true, A3[0], A3[1], A3[2]); b.pin(0, true, B3[0], B3[1], B3[2]); b.pin(1, true, E1[0], E1[1], E1[2]);
    this._round(a, dt); this._round(b, dt); a.step(dt); b.step(dt);
  }
  /** From the wheel, the front suspension and the halo to the hook, or to the hand that carries their eyes there. */
  _threeStraps(dt) {
    const S = this.rd.space, i = this.sc.index, t = this.t, up = ramp(2.5, 3.6, t), p = this.points, s0 = this.side, e = E2;
    if (this.state === 4) e.set(this.gripA); else if (up < 1 && !this.live) { S.toWorld(i, s0 * 0.60, 0.72, -0.70, e); for (let k = 0; k < 3; k++) e[k] = mix(e[k], K3[k], up); } else e.set(K3);
    for (let k = 0; k < 3; k++) {
      const r = k === 0 ? this.a : k === 1 ? this.b : this.c, off = this.state === 4 && this.off > 2.6 + k * 0.4; S.toWorld(i, p[k * 3], p[k * 3 + 1], p[k * 3 + 2], A3);
      const d = Math.hypot(e[0] - A3[0], e[1] - A3[1], e[2] - A3[2]); if (r.whole !== false) { r.whole = false; r.lay(e[0], e[1], e[2], A3[0], A3[1], A3[2], d * 1.05); }
      r.pin(0, true, e[0], e[1], e[2]); r.pin(1, !off, A3[0], A3[1], A3[2]); r.length = this.live && this.load.legs ? this.load.leg[k * 4 + 3] : off ? Math.max(0.6, r.length - dt * 1.5) : d * 1.05; this._round(r, dt); r.step(dt);
    }
    this.coil = this.state === 4 ? clamp(this.coil + dt * 0.4, 0, 1) : 0;
  }
  /** On the car and on the ground, never in them: over the engine cover it lies on its back, beside it on whatever is nearest. */
  _round(r) {
    const S = this.rd.space, i = this.sc.index, w = S.wrecks[i], p = r.p, n = r.n, o = Q4;
    for (let k = 1; k < n - 1; k++) {
      const q = k * 3, x = p[q], y = p[q + 1], z = p[q + 2];
      if (w.on) {
        S.toCar(i, x, y, z, C3); const a = Math.abs(C3[0]), l = C3[2];
        if (a < 0.74 && l > -1.05 && l < 0 && C3[1] < 1) { const h = a < 0.17 && l < -0.36 && l > -0.62 ? 0.60 : 0.47 - Math.max(0, -0.6 - l) * 0.35 - Math.min(0.13, Math.max(0, a - 0.2) * 0.6), R = w.R; S.toWorld(i, C3[0], h, l, C3); r.under(k, R[3], R[4], R[5], R[3] * C3[0] + R[4] * C3[1] + R[5] * C3[2]); continue; }
        const d = S.surface(i, x, y, z, o); if (d < 0.12 && d > -0.10 && o[4] > -0.3) { r.under(k, o[3], o[4], o[5], o[3] * o[0] + o[4] * o[1] + o[5] * o[2] + 0.008); continue; }
      }
      const g = this.sc.loaded === 2 ? this.floorY : this.rd.ground(x, z); r.under(k, 0, 1, 0, (g === g ? g : -1e6) + 0.008);
    }
  }

  // ---------------------------------------------------------------- the guide ropes
  anchor(k, o) { const a = this.at(k); return this.rd.space.toWorld(this.sc.index, a[0], a[1], a[2], o); }
  at(k) { return k ? TAIL : this.sc.flags >> 2 & 1 ? NO_NOSE : NOSE; }
  /** Down to the wishbone or the tail, a knot, and up again. */
  tie(c, k, dt) {
    const g = this.guides[k]; g.t += dt; const u = ramp(0, 0.6, g.t) * (1 - ramp(TIE - 0.5, TIE, g.t)), q = 0.05 * Math.sin(g.t * 7) * u; this.anchor(k, T0); T1.set(T0); T0[1] += (k ? 0.07 : 0.16) + q; T1[1] += (k ? 0.05 : 0.14) - q; const s = Math.sin(c.yaw), n = Math.cos(c.yaw); T0[0] += n * 0.06; T0[2] -= s * 0.06; T1[0] -= n * 0.06; T1[2] += s * 0.06; for (const t of [T0, T1]) { t[0] -= s * (k ? 0.09 : 0.05); t[2] -= n * (k ? 0.09 : 0.05); t[1] += 0.56 * u * (1 - u); /* down onto it and up again, not through the edge of the wing */ }
    if (k) this.reach(c, T0, T1, Math.max(0.02, u), 0.22, 1.1, 0.92, 0.3); else this.reach(c, T0, T1, Math.max(0.02, u), 0.5, 1.2, 0.55, 0.3); this._fingers(c, "WORK"); c.act = "RIGS"; c.hold = -1; g.who = c.id;
    if (g.t > 0.9 && g.state === 0) { g.state = 1; this.anchor(k, A3); g.rope.lay(A3[0], A3[1], A3[2], T1[0], T1[1], T1[2], 0.5); }
    if (g.t >= TIE) { g.state = 2; this._fingers(c, ""); return true; } return false;
  }
  /** Both hands on the rope, the weight against it: how far he leans back is what he pulls. */
  guide(c, k, dt, moving) {
    const g = this.guides[k], h = this.load.help[k], f = this.live && h.on ? h.f : 12; this.anchor(k, A3); g.who = c.id;
    const dx = A3[0] - c.px, dz = A3[2] - c.pz, d = Math.hypot(dx, dz) || 1, s = Math.sin(c.yaw), n = Math.cos(c.yaw), ux = dx / d, uz = dz / d, pull = clamp(f / 250, 0, 1), work = 0.03 * Math.sin(this.rd.time * 1.3 + k * 2), up = clamp((A3[1] - c.py - 1.0) / d, -0.5, 0.9);
    const lead = -1, out = Math.min(0.47, Math.max(0.17, d - 0.95)); // the right hand goes ahead: the one that has had the end since the knot; drawn in when the nose with its wing swings past close by
    set(T0, c.px + ux * (out + work) + n * 0.03 * lead, c.py + (1.10 + 0.34 * up) * c.scale, c.pz + uz * (out + work) - s * 0.03 * lead); set(T1, c.px + ux * 0.20 - n * 0.10 * lead, c.py + (0.98 + 0.10 * up) * c.scale, c.pz + uz * 0.20 + s * 0.10 * lead);
    if (this.sc.loaded === 1) for (let i = 0; i < 2; i++) { const o = i ? T1 : T0, far = this.rd.space.surface(this.sc.index, o[0], o[1], o[2], Q4); if (far < 0.16) { const b = Math.min(0.34, 0.16 - far); o[0] -= ux * b; o[2] -= uz * b; } } // a wing that swings through there
    const P = c.P; P.fill(0); P[0] = mix(0.03, -0.17, pull); P[2] = -0.24 * lead; P[3] = 0.02 + 0.10 * pull; const kn = moving ? 0.06 : 0.12 + 0.24 * pull; P[11] = kn + (lead > 0 ? 0.20 * pull : 0); P[13] = kn + (lead < 0 ? 0.20 * pull : 0); P[12] = 1.7 * kn; P[14] = 1.7 * kn;
    armTo(P, lead, c.px, c.py, c.pz, c.yaw, c.scale, T0[0], T0[1], T0[2], 0.35); armTo(P, -lead, c.px, c.py, c.pz, c.yaw, c.scale, T1[0], T1[1], T1[2], 0.35);
    this.rd.cast.castPose?.(c.h, P, moving ? 0.12 : 0.16); this._fingers(c, "GRIP"); c.act = "ROPE"; c.hold = -1; g.x = T0[0]; g.y = T0[1]; g.z = T0[2]; g.tx = T1[0]; g.ty = T1[1]; g.tz = T1[2]; g.seen = this.rd.time;
  }
  _ropes(v, dt) {
    const S = this.rd.space, L = this.load;
    if (this.live) this._plan(v);
    for (let k = 0; k < 2; k++) {
      const g = this.guides[k], r = g.rope, a = this.at(k), h = L.help[k]; if (!g.state) { h.on = false; continue; }
      const held = g.seen >= this.rd.time - 0.25, c = this.rd.crew[g.who], has = !!c && c.phase === 3 && c.scene === this.sc; if (g.state < 3) this.anchor(k, A3); g.tail = has && g.state < 3 && this._fist(c, "R", B3);
      if (g.tail) { const b = g.fist ??= new Float64Array(3); b.set(B3); } else if (has && g.state < 3) set(B3, c.px + Math.sin(c.yaw) * 0.3, c.py + 1.0, c.pz + Math.cos(c.yaw) * 0.3); // the end is in his right hand from the knot until he lets go of it
      if (this.live) { // how he pulls: toward where the car should be, never more than a man can
        const near = this.handsOn(k), s = near ? this.outer(v) : 0, x = near ? s * 0.9 : a[0] * g.side, y = near ? 0.35 : a[1], z = near ? (k ? -1.45 : 1.3) : a[2];
        if (held && (!h.on || h.rope === near)) L.hold(k, true, x, y, z, !near); else if (!held) h.on = false;
        if (h.on) { const ax = x, az = z - this.along; h.tx = this.px + this.pc * ax + this.ps * az; h.tz = this.pz - this.ps * ax + this.pc * az; h.ty = near ? NaN : this.py + a[1]; h.hx = g.x; h.hy = g.y; h.hz = g.z; }
      } else h.on = false;
      if (g.state === 3) { // cast off: it is gathered in, arm over arm
        g.gather += dt; r.length = Math.max(0.35, r.length - dt * 1.5); r.pin(0, false); r.pin(1, true, g.tx ?? r.p[45], g.ty ?? 1, g.tz ?? r.p[47]); if (g.gather > 2.6) { g.state = 4; } }
      else if (g.state === 1 || !held) { // while he ties it, and on his way to where he will stand, it is in his right hand
        r.pin(0, true, A3[0], A3[1], A3[2]); if (has) { r.pin(1, true, B3[0], B3[1], B3[2]); const d = Math.hypot(B3[0] - A3[0], B3[1] - A3[1], B3[2] - A3[2]); r.length = Math.max(0.5, Math.min(ROPE_LONG + 1.5, Math.max(r.length - dt, d * 1.10))); } else { r.pin(1, false); r.length = Math.min(ROPE_LONG, r.length + dt * 3); }
      }
      else { if (!has) set(B3, g.x, g.y, g.z); const d = Math.hypot(B3[0] - A3[0], B3[1] - A3[1], B3[2] - A3[2]), f = h.on ? h.f : 0; r.pin(0, true, A3[0], A3[1], A3[2]); r.pin(1, true, B3[0], B3[1], B3[2]); r.length += (Math.min(ROPE_LONG + 1.5, d * mix(1.09, 1.002, clamp(f / 70, 0, 1))) - r.length) * Math.min(1, dt * 6); }
      r.free(); for (let n = 0; n < NG; n++) { const gy = this.rd.ground(r.p[n * 3], r.p[n * 3 + 2]); if (gy === gy) r.under(n, 0, 1, 0, gy + 0.010); }
      r.step(dt);
    }
    void S; void COM;
  }

  // ---------------------------------------------------------------- the lift
  lift(v) {
    const { sc, load: L, rd } = this, C = v.crane, up = sc.byPlayer ? 0 : CAR_RIDE; L.floor = (x, z) => this._floor(v, x, z);
    this.hook(v, K3); this.floorY = v.y + 1.13; const n = Math.sin(sc.homeX * 12.99 + sc.homeZ * 78.23) * 43758.5; L.trim = 0.03 - 0.20 * (n - Math.floor(n)); L.begin(sc.P.x, sc.P.y + up, sc.P.z, sc.Q.x, sc.Q.y, sc.Q.z, sc.Q.w, sc.flags, C.tipX, C.tipY, C.tipZ); L.hook.set(K3); if (this.three) L.sling(this.points, OVER_COM); this.live = true; this.landT = 0; void rd;
  }
  /** The deck where there is deck, else the ground. */
  _floor(v, x, z) {
    const e = v.body.elements, dx = x - e[12], dz = z - e[14], lx = dx * e[0] + dz * e[2], lz = dx * e[8] + dz * e[10];
    if (Math.abs(lx) < 1.22 && lz < 1.60 && lz > -4.3) return e[13] + e[1] * lx + e[9] * lz + 1.13 * e[5];
    const g = this.rd.ground(x, z); return g === g ? g : -1e3;
  }
  /** One frame: strap, ropes and load. The pose of the car goes to the scene. */
  step(v, dt) {
    const { sc, load: L } = this, C = v.crane; this.lid += clamp(this.lidT - this.lid, -dt / 0.5, dt / 0.4);
    if (this.live) {
      L.step(dt, C.tipX, C.tipY, C.tipZ); const up = sc.byPlayer ? 0 : CAR_RIDE; sc.P.set(L.p[0], L.p[1] - up, L.p[2]); sc.Q.set(L.q[0], L.q[1], L.q[2], L.q[3]);
      const l = Math.hypot(L.hook[0] - C.tipX, L.hook[1] - C.tipY, L.hook[2] - C.tipZ) || 1; C.swX = (L.hook[0] - C.tipX) / l * 2.2; C.swZ = (L.hook[2] - C.tipZ) / l * 2.2; C.swU = C.swW = 0; C.lastX = NaN;
    }
    this._ropes(v, dt); this._strap(v, dt);
  }
  /** The two on the ropes cast off once it stands on the deck. */
  castOff() { for (const g of this.guides) if (g.state === 1 || g.state === 2) { g.state = 3; g.gather = 0; } }

  // ---------------------------------------------------------------- the crane and its levers
  /** The crane follows its levers: what is ordered for it is here, and it gets going a moment later. */
  obey(v, dt) {
    const C = v.crane, K = this.cmd, W = this.was, k = 1 - Math.exp(-dt / 0.24), d = Math.max(dt, 1e-3);
    this._lever(0, (K.yaw - W.yaw) / d * 2.2, dt); this._lever(1, (K.main - W.main) / d * 3.0, dt); this._lever(2, ((K.ext - W.ext) + (K.jib - W.jib) * 0.6) / d * 1.6, dt); this._lever(3, (K.legs - W.legs) / d * 1.4, dt);
    C.yaw += (K.yaw - C.yaw) * k; C.main += (K.main - C.main) * k; C.jib += (K.jib - C.jib) * k; C.ext += (K.ext - C.ext) * k; C.legs += (K.legs - C.legs) * k;
    W.yaw = K.yaw; W.main = K.main; W.jib = K.jib; W.ext = K.ext; W.legs = K.legs;
    C.levers.set(this.levers); C.latch = this.latch; const n = this.lidSide > 0 ? 0 : 1; C.lids[n] = this.lid; C.lids[1 - n] = 0;
  }
  _lever(i, x, dt) { const l = this.levers; l[i] += (clamp(x, -1, 1) - l[i]) * (1 - Math.exp(-dt / 0.07)); }

  // ---------------------------------------------------------------- drawing
  /** The strap folded three times, over the fingers of a closed hand; the two eyes of leather hang lowest. */
  _hank(g, c) {
    const q = this.hank, s = Math.sin(c.yaw), k = Math.cos(c.yaw), e = this.hand === "L" ? 1 : -1, p = this.loop ??= new Float64Array(33), lx = clamp((q[3] - q[0]) * 0.9, -0.16, 0.16), lz = clamp((q[4] - q[2]) * 0.9, -0.16, 0.16);
    for (let j = 0; j < 3; j++) {
      const wide = 0.030 + 0.012 * j, long = 0.40 + 0.035 * j, off = (j - 1) * 0.013, a = 0.05 * (j - 1);
      for (let n = 0; n < 11; n++) { const t = n / 10 * Math.PI * 2, d = 0.5 - 0.5 * Math.cos(t), f = Math.sin(t) * wide * (0.35 + 0.95 * d) + a * d; p[n * 3] = q[0] + s * f + k * off * e + lx * d * d; p[n * 3 + 1] = q[1] + 0.012 - long * d; p[n * 3 + 2] = q[2] + k * f - s * off * e + lz * d * d; }
      g.strap(p, 11, k, 0, -s, COLOURS.green, 0.06, 0);
    }
    for (let j = 0; j < 2; j++) { const f = j ? -0.035 : 0.04; for (let n = 0; n < 4; n++) { const d = n / 3; p[n * 3] = q[0] + s * f + k * 0.03 * e + lx; p[n * 3 + 1] = q[1] - 0.30 - 0.20 * d - j * 0.03; p[n * 3 + 2] = q[2] + k * f - s * 0.03 * e + lz; } g.strap(p, 4, k, 0, -s, COLOURS.green, 0.06, 2); }
  }
  /** What he has not given out yet hangs in loops from the hand at that end. */
  _spare(g, fx, fz) {
    const p = this.loop ??= new Float64Array(33), q = this.a.p, n = this.spare > 1.2 ? 3 : this.spare > 0.7 ? 2 : 1, long = Math.min(0.36, this.spare / n / 2.1);
    for (let j = 0; j < n; j++) { const off = (j - 1) * 0.014; for (let k = 0; k < 11; k++) { const e = k / 10 * Math.PI * 2, d = 0.5 - 0.5 * Math.cos(e), w = Math.sin(e) * (0.028 + 0.010 * j) * (0.4 + 0.9 * d); p[k * 3] = q[0] + fx * w - fz * off; p[k * 3 + 1] = q[1] + 0.01 - (long + 0.03 * j) * d; p[k * 3 + 2] = q[2] + fz * w + fx * off; } g.strap(p, 11, -fz, 0, fx, COLOURS.green, 0.06, 0); }
  }
  draw(g, v) {
    const sc = this.sc, q = sc.posed ? sc.Q : sc.Q0, fx = 2 * (q.x * q.z + q.w * q.y), fy = 2 * (q.y * q.z - q.w * q.x), fz = 1 - 2 * (q.x * q.x + q.y * q.y); // the car's own way ahead: the flat of the strap lies along it in the slot
    if (this.state === 1) { const c = this.rd.crew[this.carrier]; if (c) this._hank(g, c); }
    else if (this.state >= 2 && this.state < 5) {
      const woven = (r, eyes) => g.strap(DRAWN, Rope.smooth(r.p, NA, 2, DRAWN), fx, fy, fz, COLOURS.green, 0.06, eyes);
      if (this.spare > 0.25 && this.state === 2) this._spare(g, fx, fz);
      if (this.three && this.a.whole === false) for (const r of [this.a, this.b, this.c]) woven(r, 1);
      else if (this.a.whole) woven(this.a, this.spare > 0.25 ? 2 : 3);
      else {
        woven(this.a, 1);
        if (this.state === 4 && this.coil > 0.25) { const p = this.loop ??= new Float64Array(33), q = this.gripB; for (let n = 0; n < 11; n++) { const e = n / 10 * Math.PI * 2; p[n * 3] = q[0] + fx * 0.09 * Math.sin(e); p[n * 3 + 1] = q[1] - 0.17 + 0.17 * Math.cos(e); p[n * 3 + 2] = q[2] + fz * 0.09 * Math.sin(e); } g.strap(p, 11, -fz, 0, fx, COLOURS.green, 0.06, 0); }
        if (this.b.length > 0.07) { woven(this.b, 2); const p = this.thread; this.slot(this.side, A3); this.slot(-this.side, B3); p.set(A3); p.set(B3, 3); g.strap(p, 2, fx, fy, fz, COLOURS.green, 0.06, 0); }
      }
    }
    for (const k of this.guides) if (k.state && k.state < 4) {
      g.rope(DRAWN, Rope.smooth(k.rope.p, NG, 2, DRAWN), 0.0065);
      const c = k.tail ? this.rd.crew[k.who] : null; if (!c) continue; // and what is left over hangs from his fist
      const t = TAIL_END, e = k.rope.p, l = (NG - 1) * 3, s = Math.sin(c.yaw), q = Math.cos(c.yaw), w = 0.02 * Math.sin(this.rd.time * 2.1 + c.id); for (let n = 0; n < 5; n++) { const u = n / 4; t[n * 3] = e[l] - s * 0.05 * u + q * w * u * u; t[n * 3 + 1] = e[l + 1] + 0.01 - 0.36 * u; t[n * 3 + 2] = e[l + 2] - q * 0.05 * u - s * w * u * u; } g.rope(t, 5, 0.0065);
    }
    void v; void RED; void STEEL;
  }
}
