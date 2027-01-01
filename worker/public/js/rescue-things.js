/**
 * A medic has to step sideways between the wreck and other responders.
 * Leave the case on the road, keep the same obstacle and instance, and
 * pick it up when there is room. Stowing on the door is a separate move.
 */
const MAX = 12, BOX_ID = 460;
const TIME = 1.4, AT = .68; // seconds to bend & rise, seconds left at handoff
const DOWN = 1, UP = 2;
const smooth = x => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
const owns = (o, c) => o?.on && o.scene === c.scene && o.h === c.h && o.who === c.id;

export class CrewThings {
  /** @param rd the rescue director */
  constructor(rd) {
    this.rd = rd; this.v = new Float64Array(12);
    this.list = Array.from({ length: MAX }, (_, index) => ({ index, on: false, gi: -1, name: "", x: 0, z: 0, scene: null, t: 0, who: -1 }));
  }
  reset() { for (let k = 0; k < MAX; k++) if (this.list[k].on) this._clear(k); }
  _clear(k) { const o = this.list[k]; o.on = false; this.rd.space.unbox(BOX_ID + k); this.rd.cast?.castClear?.(o.gi, o.h); }
  /** They stay as long as there is work, and after that until nobody looks. */
  update(dt) {
    for (let k = 0; k < MAX; k++) {
      const o = this.list[k]; if (!o.on) continue;
      if (!o.scene.on || o.scene.pack && !o.returning) { o.t += dt; if (o.t > 1 && this.rd.unseen(o.x, o.z, 0.6)) this._clear(k); }
    }
  }
  /** Somebody is to hold `name` ("" for nothing) from now on. False: that happens at once, as they have nothing to put down. */
  change(c, name) {
    if (c.stoop > 0) return true;
    const o = c.leftKit, rd = this.rd;
    if (name === "BAG" && owns(o, c)) return true;
    if (!c.sidle || c.prop !== "BAG" || !rd.cast?.castPut) return false;
    if (rd.unseen(c.px, c.pz, 1, 0.9)) return false;
    if (c.now < 1.9) {
      // Beside a tyre there may be room alongside the boot but not ahead.
      if (this._room(c)) this._bend(c, DOWN, name);
      else if (this._room(c, .14)) this._bend(c, DOWN, name, .14);
    }
    return true; // no room yet: keep hold
  }
  /** Before boarding, return to the same piece of kit. Choose a clear
   * stance on the side where the responder arrives. */
  collect(c, dt) {
    const o = c.leftKit, rd = this.rd;
    if (!owns(o, c) || c.prop) return false;
    if (o.wait > 5) { o.returning = false; return false; }
    o.wait += dt;
    const dx = o.x - c.px, dz = o.z - c.pz, dist = Math.hypot(dx, dz);
    const a = Math.atan2(dx, dz), yaw = a + 0.95;
    if (dist < 0.53) {
      rd._step(c, 0, 0, yaw, dt, false);
      if (c.now < 0.08 && Math.cos(c.yaw - yaw) > 0.997) {
        this._bend(c, UP, o.name);
        c.stoopYaw = yaw;
      }
      return true;
    }
    if (!o.returning || c.stall > 1.2 || c.there) {
      for (const offset of [0, 0.49, -0.49, 1, -1, 1.57, -1.57, 2.4, -2.4, Math.PI]) {
        const x = o.x - Math.sin(a + offset) * 0.55, z = o.z - Math.cos(a + offset) * 0.55;
        if (!rd.space.clear(x, z, 0.30, c.id)) continue;
        rd._go(c, x, z, yaw + offset, 1.45);
        o.returning = true;
        break;
      }
    }
    if (o.returning) rd._drive(c, dt);
    else rd._step(c, 0, 0, yaw, dt, false);
    return true;
  }
  _bend(c, how, name, front = .25) {
    c.stoop = TIME; c.stoopHow = how; c.stoopFor = name; c.stoopYaw = c.yaw;
    const o = how === UP ? c.leftKit : null;
    const u = Math.cos(c.yaw), v = Math.sin(c.yaw);
    const x = o ? o.x : c.px - u * .34 + v * front;
    const z = o ? o.z : c.pz + v * .34 + u * front;
    const yaw = (o ? o.yaw : c.yaw) - Math.PI / 2;
    const ground = this.rd.ground(x, z);
    c.kitGrip = { x, y: (Number.isFinite(ground) ? ground : c.py) + .435, z, yaw, weight: 0, lift: 0 };
  }
  /** Is there room on the ground at the right hand? */
  _room(c, front = .25) {
    const S = this.rd.space, s = Math.sin(c.yaw), k = Math.cos(c.yaw), x = c.px - k * .34 + s * front, z = c.pz + s * .34 + k * front, r = .22;
    return S.thing(x, z, r + 0.02) > r && !this.rd.plan.hit(x, z, r) && S.clear(x, z, r, c.id);
  }
  /** One frame of bending down. True until they stand upright again. */
  step(c, dt) {
    if (!(c.stoop > 0)) return false;
    const rd = this.rd, K = rd.cast, P = c.P, at = c.kitGrip ? AT : .52, was = c.stoop, bag = c.prop === "BAG" || c.stoopFor === "BAG";
    c.stoop -= dt;
    rd._step(c, 0, 0, c.stoopYaw, dt, false);
    P.fill(0);
    // The director also uses the stoop timer to peer under the car.
    // That movement never takes or releases an item.
    if (!c.kitGrip && c.stoop <= at - .14) {
      P[6] = .06; P[7] = .22; P[9] = .10; P[10] = .12;
    } else {
      const d = c.kitGrip ? 1.24 : bag ? 1 : .86;
      P[0] = c.kitGrip ? .975 : .78 * d; P[1] = -.10; P[3] = -.1;
      P[5] = .55; P[7] = .7; P[8] = .62; P[9] = .22; P[10] = .10;
      P[11] = 1.02 * d; P[12] = 1.62 * d; P[13] = .80 * d; P[14] = 1.42 * d;
    }
    if (c.kitGrip) {
      const bend = smooth(Math.min((TIME - c.stoop) / .47, c.stoop / .55));
      for (let i = 0; i <= 14; i++) P[i] *= bend;
      P[3] += .28 * bend; P[4] -= .36 * bend;
      P[9] += .15 * (1 - bend); P[10] += .12 * (1 - bend);
      c.kitGrip.weight = smooth(Math.min((TIME - c.stoop) / .45, c.stoop / .50));
      // Close on the handle before the lift. Open only after the case
      // rests on the ground, with the thumb opposing the fingers.
      c.kitGrip.curl = c.stoopHow === UP ? smooth((AT + .18 - c.stoop) / .15)
        : smooth((c.stoop - AT + .18) / .14);
      // As the knees extend, lift the wrist clear before it swings
      // back to the thigh. The case comes up with the same hand.
      c.kitGrip.lift = .286 * smooth((AT - c.stoop - .04) / .52);
    }
    K.castPose?.(c.h, P, c.kitGrip ? .21 : .2, c.kitGrip); c.act = "LOAD"; c.hold = -1;
    if (c.kitGrip && was > at && c.stoop <= at) this._hand(c);
    if (c.stoop <= 0) { c.stoop = c.stoopHow = 0; c.kitGrip = null; rd._act(c, "IDLE"); c.think = 0; }
    return true;
  }
  _hand(c) {
    const rd = this.rd, K = rd.cast, name = c.stoopFor;
    if (c.stoopHow === UP) {
      const o = c.leftKit;
      if (!owns(o, c) || o.name !== name || !K.castTake(c.h, o.gi)) return;
      o.on = false; rd.space.unbox(BOX_ID + o.index);
      c.prop = name; c.leftKit = null;
      return;
    }
    const o = this.list.find(item => !item.on);
    if (!o) return; // never evict another visible case
    const v = this.v;
    let { x, z } = c.kitGrip;
    if (K.castHand?.(c.h, "R", v) && (v[9] - x) ** 2 + (v[11] - z) ** 2 < .09) {
      x = v[9]; z = v[11];
    }
    const g = rd.ground(x, z), gi = K.castPut(c.h, x, Number.isFinite(g) ? g : c.py, z, c.stoopYaw);
    if (gi < 0) return;
    o.on = true; o.gi = gi; o.name = c.prop; o.x = x; o.z = z;
    o.scene = c.scene; o.who = c.id; o.h = c.h; o.yaw = c.stoopYaw;
    o.t = o.wait = 0; o.returning = false; c.leftKit = o;
    rd.space.box(BOX_ID + o.index, x, z, o.yaw, .22, .11, 0, .5);
    c.prop = name; K.castProp?.(c.h, name || null);
  }
}
