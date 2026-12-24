/**
 * What the crews put down: extinguishers and bags stand on the ground where somebody has left them, are walked round, and are
 * taken up again by whoever put them there. Nothing leaves a hand that is in the picture without going somewhere.
 * Used by rescue.js; the crowd draws the things (castPut, castTake, castClear in crowd-life.js).
 */
const MAX = 12, BOX_ID = 460, TIME = 1.1, AT = 0.52; // seconds bent down, and what is left of them when the hand lets go or takes hold
const DOWN = 1, UP = 2, STOW = 3;
const heavy = (name) => name === "BAG" || name === "EXTINGUISHER";

export class CrewThings {
  /** @param rd the rescue director */
  constructor(rd) {
    this.rd = rd; this.v = new Float64Array(12);
    this.list = Array.from({ length: MAX }, () => ({ on: false, gi: -1, name: "", x: 0, z: 0, scene: null, t: 0, who: -1 }));
  }
  reset() { for (let k = 0; k < MAX; k++) if (this.list[k].on) this._clear(k); }
  _clear(k) { const o = this.list[k]; o.on = false; this.rd.space.unbox(BOX_ID + k); this.rd.cast?.castClear?.(o.gi); }
  /** They stay as long as there is work, and after that until nobody looks. */
  update(dt) {
    for (let k = 0; k < MAX; k++) {
      const o = this.list[k]; if (!o.on) continue;
      if (!o.scene.on || o.scene.pack) { o.t += dt; if (o.t > 1 && this.rd.unseen(o.x, o.z, 0.6)) this._clear(k); }
    }
  }
  /** Somebody is to hold `name` ("" for nothing) from now on. False: that happens at once, as they have nothing to put down. */
  change(c, name) {
    if (c.stoop > 0) return true;
    const rd = this.rd, K = rd.cast;
    if (!K?.castPut || rd.unseen(c.px, c.pz, 1, 0.9)) return false;
    if (heavy(c.prop)) {
      if (c.now > 1.9) return true; // not at a run
      if (this._room(c)) this._bend(c, DOWN, name);
      return true; // no room for it here: they keep it for now
    }
    if (heavy(name)) for (const o of this.list) if (o.on && o.name === name && o.who === c.id && (o.x - c.px) ** 2 + (o.z - c.pz) ** 2 < 0.8) { this._bend(c, UP, name); c.stoopYaw = Math.atan2(o.x - c.px, o.z - c.pz) + 0.75; return true; }
    return false;
  }
  /** Before they get in: what they carry goes into the cab first. True as long as they are at it. */
  stow(c) {
    if (c.stoop > 0) return true;
    if (!heavy(c.prop) || !this.rd.cast?.castPut || this.rd.unseen(c.px, c.pz, 1, 0.9)) return false;
    this._bend(c, STOW, ""); return true;
  }
  _bend(c, how, name) { c.stoop = TIME; c.stoopHow = how; c.stoopFor = name; c.stoopYaw = c.yaw; }
  /** Is there room on the ground at the right hand? */
  _room(c) {
    const S = this.rd.space, s = Math.sin(c.yaw), k = Math.cos(c.yaw), x = c.px - k * 0.30 + s * 0.24, z = c.pz + s * 0.30 + k * 0.24, r = c.prop === "BAG" ? 0.22 : 0.13;
    return S.thing(x, z, r + 0.02) > r && !this.rd.plan.hit(x, z, r) && S.clear(x, z, r, c.id);
  }
  /** One frame of bending down. True until they stand upright again. */
  step(c, dt) {
    if (!(c.stoop > 0)) return false;
    const rd = this.rd, K = rd.cast, P = c.P, was = c.stoop, bag = c.prop === "BAG" || c.stoopFor === "BAG";
    c.stoop -= dt;
    rd._step(c, 0, 0, c.stoopYaw, dt, false);
    P.fill(0);
    if (c.stoopHow === STOW) { if (c.stoop > AT - 0.1) { P[0] = 0.42; P[5] = 0.3; P[7] = 0.3; P[8] = 0.75; P[10] = 0.35; P[3] = 0.15; } }
    else if (c.stoop > AT - 0.14) { // on bent knees, one hand down beside the right foot
      const d = bag ? 1 : 0.86;
      P[0] = 0.78 * d; P[1] = -0.10; P[3] = -0.1; P[5] = 0.55; P[7] = 0.7; P[8] = 0.62; P[9] = 0.22; P[10] = 0.10;
      P[11] = 1.02 * d; P[12] = 1.62 * d; P[13] = 0.80 * d; P[14] = 1.42 * d;
    } else { P[6] = 0.06; P[7] = 0.22; P[9] = 0.10; P[10] = 0.12; }
    K.castPose?.(c.h, P, 0.2); c.act = "LOAD"; c.hold = -1;
    if (was > AT && c.stoop <= AT) this._hand(c);
    if (c.stoop <= 0) { c.stoop = 0; rd._act(c, "IDLE"); c.think = 0; }
    return true;
  }
  _hand(c) {
    const rd = this.rd, K = rd.cast, name = c.stoopFor;
    if (c.stoopHow === UP) {
      for (let k = 0; k < MAX; k++) { const o = this.list[k]; if (o.on && o.name === name && o.who === c.id && K.castTake(c.h, o.gi)) { o.on = false; rd.space.unbox(BOX_ID + k); c.prop = name; return; } }
      return;
    }
    if (c.stoopHow === DOWN) {
      let k = 0; while (k < MAX && this.list[k].on) k++;
      if (k === MAX) { k = 0; this._clear(0); }
      const o = this.list[k], v = this.v; let x = c.px - Math.cos(c.yaw) * 0.30 + Math.sin(c.yaw) * 0.24, z = c.pz + Math.sin(c.yaw) * 0.30 + Math.cos(c.yaw) * 0.24;
      if (K.castHand?.(c.h, "R", v) && (v[9] - x) ** 2 + (v[11] - z) ** 2 < 0.09) { x = v[9]; z = v[11]; }
      const g = rd.ground(x, z), gi = K.castPut(c.h, x, Number.isFinite(g) ? g : c.py, z, c.yaw);
      if (gi < 0) { c.prop = ""; K.castProp?.(c.h, null); return; }
      o.on = true; o.gi = gi; o.name = c.prop; o.x = x; o.z = z; o.scene = c.scene; o.t = 0; o.who = c.id;
      const r = o.name === "BAG" ? 0.21 : 0.08; rd.space.box(BOX_ID + k, x, z, c.yaw, o.name === "BAG" ? 0.11 : 0.08, r, 0, 0.5);
    }
    c.prop = name; K.castProp?.(c.h, name || null);
  }
}
