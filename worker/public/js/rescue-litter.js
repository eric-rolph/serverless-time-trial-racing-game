/**
 * rescue-litter.js: what the driver has thrown out of his cockpit (the pad round his head, the steering wheel) does not stay on the road. Somebody who
 * has nothing else to do picks it up and lays it on the bed of the crane truck behind the cab, or into the bed of the pickup, and there it stays.
 *
 *   const L = new Litter(director)   L.step(sc, dt) every frame, after the drivers · L.decide(c, sc) · L.place(c, sc, j) · L.perform(c, sc, dt)
 */
export const T_PICK = 27;
const NAMES = ["headrest", "wheel"], REACH = 15, PARKED = 2, WORK = 3, PICKUP = 0, FLATBED = 4, T_WAIT = 0;
const M1 = 0, M2 = 1, F1 = 2, F2 = 3, T5 = 16, T6 = 17, RC = 18, WHO = [M1, M2, F2, T5, T6, F1, RC], STOW = 8;
const DOWN = 0.85, UP = 1.7, OVER = 0.9, AWAY = 1.6;      // s: the hand at it, upright again; the hand over the bed, and back
const T0 = new Float64Array(3), T1 = new Float64Array(3);
const ramp = (a, b, t) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * (3 - 2 * x); }, mix = (a, b, t) => a + (b - a) * t;

export class Litter {
  constructor(rd) { this.rd = rd; this.v = new rd.T.Vector3(); this.q = new rd.T.Quaternion(); }
  static fresh(sc) { const l = sc.litter ??= { who: -1, held: null, got: false, tries: 0, look: 0, item: null, put: NAMES.map(() => ({ o: null, v: null, x: 0, y: 0, z: 0, a: 0 })) }; l.who = -1; l.held = l.item = null; l.wait = l.tries = l.look = 0; for (const p of l.put) p.o = p.v = null; }
  _props(sc) { const a = this.rd.drivers?.actors?.[sc.index]; return sc.begun && a?.on ? a.m.props : null; }
  /** The next thing that lies on the ground near the car. */
  _next(sc) {
    const P = this._props(sc); if (!P) return null;
    for (const n of NAMES) { const o = P[n]; if (o?.on && o.f === 0 && !o.fall && !sc.litter.put.some((p) => p.o === o) && Math.hypot(o.p[0] - sc.pos.x, o.p[2] - sc.pos.z) < REACH) return o; }
    return null;
  }
  /** Where it goes: 1 the crane truck, 2 the pickup. */
  _bed(sc) { const a = sc.vehicles[FLATBED], b = sc.vehicles[PICKUP]; return a?.state === PARKED && sc.loaded !== 1 ? a : b?.state === PARKED ? b : null; }
  step(sc, dt) {
    const l = sc.litter, rd = this.rd, c = l.who < 0 ? null : rd.crew[l.who];
    if (c && (c.scene !== sc || c.phase !== WORK || c.task !== T_PICK)) { if (l.held) this._drop(sc, c); l.who = -1; l.item = null; }
    if (l.held && c) {
      const o = l.held, G = sc.rig, s = Math.sin(c.yaw), k = Math.cos(c.yaw); if (!G._fist(c, "R", T0)) { T0[0] = c.px + s * 0.25 - k * 0.22; T0[1] = c.py + 0.85; T0[2] = c.pz + k * 0.25 + s * 0.22; }
      o.p[0] = T0[0]; o.p[1] = T0[1] - 0.10; o.p[2] = T0[2]; this.q.setFromAxisAngle(rd._up, c.yaw); this._turn(o, this.q, 1.35);
    }
    for (const p of l.put) if (p.o) { // it goes along with the truck
      if (!p.v.state || p.v.fade > 0.5 || !p.o.on) { p.o.on = false; p.o = null; continue; }
      p.v.toWorld(this.v, p.x, p.y, p.z); p.o.p[0] = this.v.x; p.o.p[1] = this.v.y; p.o.p[2] = this.v.z; this.q.setFromRotationMatrix(rd._m0.copy(p.v.body)); this._turn(p.o, this.q, 0);
    }
    const P = this._props(sc); if (P) for (const n of NAMES) { const o = P[n]; if (o?.on && o.f === 0 && !o.fall && o !== l.held && !l.put.some((p) => p.o === o)) this._swept(sc, o, dt); }
    l.look -= dt;
  }
  /** A lorry that rolls in does not stop on top of it: the apron under its bumper shoves the light thing out to the side, where somebody can get at it. */
  _swept(sc, o, dt) {
    for (const v of sc.vehicles) {
      if (!v || !v.state || v.v < 0.2) continue;
      const s = Math.sin(v.yaw), k = Math.cos(v.yaw), dx = o.p[0] - v.x, dz = o.p[2] - v.z, x = dx * k - dz * s, z = dx * s + dz * k, out = v.spec.W / 2 + 0.75 - Math.abs(x); if (out <= 0 || Math.abs(z) > v.spec.L / 2 + 0.35) continue;
      const g = x < 0 ? -1 : 1, d = Math.min(out, Math.max(1.2, v.v * 0.9) * dt) * g; o.p[0] += k * d; o.p[2] -= s * d; const y = this.rd.ground(o.p[0], o.p[2]), was = this.rd.ground(o.p[0] - k * d, o.p[2] + s * d); if (y === y && was === was) o.p[1] += y - was;
    }
  }
  _turn(o, q, tip) { const e = rd_(this, tip); q.multiply(e); o.q[0] = q.x; o.q[1] = q.y; o.q[2] = q.z; o.q[3] = q.w; }
  /** He has to go: down with it where he stands. */
  _drop(sc, c) { const o = sc.litter.held; sc.litter.held = null; o.p[1] = Math.max(o.p[1], this.rd.ground(c.px, c.pz) + 0.05); o.v[0] = o.v[1] = o.v[2] = 0; o.spin = 0; o.fall = true; }

  decide(c, sc) {
    const l = sc.litter, rd = this.rd; if (sc.standDown || !sc.safe || !sc.medDone || sc.upside || sc.burning) return NaN;
    if (l.who === c.id) { rd._p = ""; rd._sp = 1.5; rd._arg = l.held ? 1 : 0; if (c.skip === T_PICK && c.skipT > 0 || !l.held && this._shut(sc) || !this._bed(sc)) { if (!this._waits(sc)) l.tries++; l.look = 3; return NaN; } return T_PICK; }
    if (l.who >= 0 || l.look > 0 || l.tries > 5 || !WHO.includes(c.job) || c.task !== T_WAIT && c.task < 14 && c.task !== 12 || sc.lift < STOW && (sc.slots.includes(c.id) || c.job === RC) || sc.wedgeBy === c.id || sc.lash.some((w) => w.who === c.id) || c.hold > 0 || this._shut(sc) || c.skip === T_PICK && c.skipT > 0) return NaN;
    l.item = this._next(sc); if (!l.item || !this._bed(sc)) { l.look = 1.5; l.item = null; return NaN; }
    l.who = c.id; rd._p = ""; rd._sp = 1.6; rd._arg = 0; return T_PICK;
  }
  /** From the moment the hook comes down until the car is on the deck nobody goes about there for such a thing. */
  _shut(sc) { return sc.lift > 2 && sc.lift < STOW || this._waits(sc); }
  /** A lorry on its way in has stopped for want of room: whoever goes back to the pad each time would keep it there for good. */
  _waits(sc) { for (const v of sc.vehicles) if (v && v.state === 1 && v.v < 0.5 && Math.hypot(v.x - sc.pos.x, v.z - sc.pos.z) < 16) return true; return false; }
  /** Is somebody at it, or does something still lie there that somebody could fetch? Nobody packs up before that, for a while. */
  open(sc) { const l = sc.litter; return l.who >= 0 || l.tries <= 5 && !!this.rd.cast && !!this._next(sc) && !!this._bed(sc); }
  place(c, sc, j) {
    const rd = this.rd, l = sc.litter, o = l.item; rd._keep = true; rd._near = true; rd._ck = "hips"; rd._ct = 0.3;
    if (!c.arg) { if (j > 11 || !o) return 0; const a = Math.atan2(c.px - o.p[0], c.pz - o.p[2]) + (j & 1 ? 1 : -1) * (j + 1 >> 1) * 0.5; rd._cx = o.p[0] + Math.sin(a) * 0.55; rd._cz = o.p[2] + Math.cos(a) * 0.55; rd._cw = a + Math.PI; return rd.space.hit?.(rd._cx - Math.sin(a) * 0.45, rd._cz - Math.cos(a) * 0.45, 0.30) || rd.space.hit?.(rd._cx - Math.sin(a) * 0.15, rd._cz - Math.cos(a) * 0.15, 0.34) ? 2 : 1; /* his head comes down over it: not into the barrier */ }
    const v = this._bed(sc); if (!v || j > 7) return 0; const crane = !!v.spec.crane, near = (c.px - v.x) * Math.cos(v.yaw) - (c.pz - v.z) * Math.sin(v.yaw) > 0 ? 1 : -1, s = j > 3 ? -near : near, z = (crane ? 1.05 : -1.55) + SIDE[j & 3];
    v.toWorld(rd._v0, s * (v.spec.W / 2 + 0.42), 0, z); rd._cx = rd._v0.x; rd._cz = rd._v0.z; rd._cw = v.yaw - s * Math.PI / 2; c.bedSide = s; return 1;
  }
  perform(c, sc, dt) {
    const rd = this.rd, l = sc.litter, G = sc.rig, t = c.t, o = l.item; if (!o) { c.task = -1; c.think = 0; return true; }
    if (!c.arg) {
      if (t < 0.1 && !l.held && l.wait < 5 && (Math.abs(Math.atan2(Math.sin(c.goal - c.yaw), Math.cos(c.goal - c.yaw))) > 0.25 || rd.crane.inTheWay(c))) { l.wait += dt; c.t = 0; rd._act(c, "IDLE"); rd._look(c, 1, o.p[0], o.p[1], o.p[2]); return true; } // he turns to it first, and lets the other one by before he bends down
      const u = ramp(0.1, DOWN, t) * (1 - ramp(DOWN + 0.15, UP, t)), s = Math.sin(c.yaw), k = Math.cos(c.yaw); // one hand goes down to it, the other one rests on the knee
      T1[0] = o.p[0]; T1[1] = Math.max(c.py, o.p[1] - 0.05) + 0.14; T1[2] = o.p[2]; if (l.held) { T1[0] = c.px + s * 0.5; T1[1] = c.py + 0.16; T1[2] = c.pz + k * 0.5; }
      T0[0] = c.px + s * 0.34 + k * 0.17; T0[1] = c.py + 0.52; T0[2] = c.pz + k * 0.34 - s * 0.17;
      G.reach(c, T0, T1, Math.max(0.02, u), 0.4, 1.35, 0.6); G._fingers(c, t > DOWN - 0.1 ? "GRIP" : ""); c.act = "PICKS"; c.hold = -1; rd._look(c, 1, o.p[0], o.p[1], o.p[2]);
      if (t > DOWN && !l.held) { l.held = o; l.wait = 0; o.fall = false; }
      if (t > UP) { rd.cast.castPose?.(c.h, null); c.think = 0; } return true;
    }
    const v = this._bed(sc); if (!v) { c.task = -1; c.think = 0; return true; }
    const s = c.bedSide || 1, crane = !!v.spec.crane, n = l.put.findIndex((p) => p.o === null), y = crane ? 1.13 : 0.86, over = crane ? 1.36 : 1.42, z = (crane ? 1.05 : -1.55), w = ramp(0.1, OVER - 0.1, t) * (1 - ramp(OVER + 0.15, AWAY, t)), slot = l.put[n < 0 ? 0 : n];
    v.toWorld(rd._v0, s * (v.spec.W / 2 + 0.03), over, z); T1[0] = rd._v0.x; T1[1] = rd._v0.y; T1[2] = rd._v0.z; G.close = true; G.reach(c, null, T1, Math.max(0.02, w), 0.06, 0.5, 0.05); G.close = false; c.act = "LAYS"; c.hold = -1;
    if (t > OVER && l.held) { slot.o = l.held; slot.v = v; slot.x = s * (v.spec.W / 2 - 0.34); slot.y = y + 0.05; slot.z = z; l.held = null; G._fingers(c, ""); }
    if (t > AWAY) { rd.cast.castPose?.(c.h, null); l.who = -1; l.item = null; c.task = -1; c.think = 0; } return true;
  }
}
const SIDE = [0, 0.25, -0.25, 0.5];
let _e = null;
function rd_(self, tip) { _e ??= new self.rd.T.Quaternion(); const h = tip / 2; return _e.set(Math.sin(h), 0, 0, Math.cos(h)); }
