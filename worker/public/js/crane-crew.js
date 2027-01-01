/**
 * crane-crew.js: who does what while the crane truck takes the car away, and how they stand and move while they do it. The strap and the ropes
 * are in rescue-rig.js, what the load does in lift-load.js, the phases of the crane in rescue.js.
 *
 *   J_R2 fetches the strap and hangs it on the hook with somebody across from him · two on the guide ropes, one at the nose, one at the tail
 *   J_RC stands where the operator sees him and gives the hand signals (European directive 92/58/EEC) · J_R1 works the levers of the truck, or
 *   the radio box when that place is not safe · on the deck: wedges, a ratchet strap over every wheel, the strap off the hook and back in its locker
 *
 * Whoever is missing is replaced by the next who is free; what nobody can do is left out, and the lift goes on without it where that is safe.
 */
import { armTo } from "./crew-space.js";
import { COLOURS, RED, STEEL } from "./lift-gear.js";
import { CARRY_TIME } from "./rescue-rig.js";

export const T_GUIDE = 19, T_SIGNAL = 20, T_LASH = 21, T_UNHOOK = 22, T_GETW = 23, T_SETW = 24, T_STANDBY = 26;
const ALONG = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.5, -1.5];
const BACK = [0, 0.6, -0.6, 1.2, -1.2]; // ways to step back from the hanging car, turned out of the straight one [rad]
const T_WAIT = 0, T_HOME = 1, T_STRAP = 9, C_WORK = 3, PARKED = 2, FLATBED = 4;
const L_LEGS = 1, L_REACH = 2, L_HOOK = 3, L_RAISE = 4, L_UP = 5, L_SWING = 6, L_LOWER = 7, L_STOW = 8;
const M1 = 0, M2 = 1, F1 = 2, F2 = 3, T1 = 6, T2 = 7, T3 = 8, R1 = 11, R2 = 12, T5 = 16, T6 = 17, RC = 18;
/** The jobs of a lift and who may do them, best first. */
const SLOT = [[R2, F1, F2, M1], [F1, F2, M1, T5, T1], [F2, T5, T1, T3, M2], [M1, T6, T2, T3, M2, F1], [RC, T6, M2]];
const LASHERS = [F1, F2, R2, M1, RC]; // four wheels, four straps: whoever is free takes one
const DECK_Z = -1.62, DECK_Y = 1.13, HUB = 1.30, TRACK = 0.84;
export const LASH = 5.2, GRAB = 1.7, SETW = 1.9;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v), mix = (a, b, t) => a + (b - a) * t, wrapPi = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const ramp = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const T0 = new Float64Array(3), T1P = new Float64Array(3), G2 = new Float64Array(2), H = new Float64Array(12), Q4 = { x: 0, y: 0, z: 0, w: 1 };
// Over a tyre on the deck, from the ratchet at the edge to the hook inside: metres out from the middle of the truck and above the ground
const OVER = [[1.205, 1.185], [1.10, 1.42], [1.045, 1.66], [0.985, 1.815], [0.84, 1.850], [0.70, 1.815], [0.645, 1.62], [0.62, 1.36], [0.60, 1.15]], NL = 17, line = new Float64Array(NL * 3);

export class CraneCrew {
  constructor(rd) { this.rd = rd; }
  static fresh(sc) {
    sc.slots = [-1, -1, -1, -1, -1]; sc.slotFail = [0, 0, 0, 0, 0]; sc.hookLow = sc.swapped = sc.flip = false; sc.turns = 0; sc.wedgeBy = -1; sc.deckWedges = false; sc.deckT = 0; sc.landedT = 0; sc.signal = ""; sc.readyT = 0; sc.barring = -1; sc.radio = false; sc.leverAt = 0;
    (sc.lash ??= Array.from({ length: 4 }, () => ({ s: 0, who: -1, t: 0, side: 1, z: 0, crank: 0, fails: 0 }))).forEach((l) => { l.s = l.fails = 0; l.who = -1; l.t = l.crank = 0; });
  }
  truck(sc) { const v = sc.vehicles[FLATBED]; return v && v.state === PARKED ? v : null; }
  /** Slot k has nobody and will get nobody. */
  closed(sc, k) { return sc.slots[k] < 0 && sc.slotFail[k] > 2; }
  worker(sc, k) { const i = sc.slots[k]; return i < 0 ? null : this.rd.crew[i]; }

  // ---------------------------------------------------------------- who
  /** Once a think: keep the slots filled. */
  _fill(sc) {
    const crew = this.rd.crew, S = sc.slots; sc.rig.single = this.closed(sc, 1) || sc.lift === L_HOOK && sc.liftT > 10 && !(this.worker(sc, 1)?.there);
    for (let k = 0; k < 2; k++) if (!sc.rig.guides[k].state && sc.slotFail[k + 2] < 3) { sc.rig.anchor(k, T0); if (T0[1] - sc.gy > 1.35) sc.slotFail[k + 2] = 3; } // a nose that stands up on the barrier: no hand gets there from the ground
    for (let k = 0; k < 5; k++) {
      const now = S[k] >= 0 ? crew[S[k]] : null, task = k < 2 ? T_STRAP : k < 4 ? T_GUIDE : T_SIGNAL;
      const stuck = k === 0 && now && !now.there && now.stall > 2.4 && now.task === T_STRAP; if (stuck) { now.stall = 0; if ((sc.rig.state !== 1 || sc.swapped) && (sc.turns = (sc.turns || 0) + 1) < 3) { sc.flip = !sc.flip; now.task = -1; now.think = 0; } } // squeezed in somewhere: the other way
      if (now && now.scene === sc && now.phase === C_WORK && !(stuck && sc.rig.state === 1 && !sc.swapped) && !(k === 1 && sc.rig.released) && !(now.skip === task && now.skipT > 0)) continue;
      if (k === 0 && sc.lift > L_HOOK) { if (now && now.phase === C_WORK) continue; if (now) { S[0] = -1; if (sc.rig.state === 1) sc.rig.state = 5; } continue; } // from now on the strap is his alone
      if (k === 0 && now && now.phase === C_WORK && sc.rig.state === 1 && !sc.rig.released && !sc.swapped && sc.lift < L_RAISE) { // no way to the hoop on the side of the truck: he goes round, and whoever stood there makes room
        sc.swapped = true; sc.rig.side = -sc.rig.side; now.skipT = 0; now.task = -1; now.think = 0; S[1] = -1; sc.slotFail[1] = 3; continue;
      }
      if (now && !(k === 1 && sc.rig.released)) { S[k] = -1; sc.slotFail[k]++; const g = k > 1 && k < 4 ? sc.rig.guides[k - 2] : null; if (g && g.state) { g.state = 4; } if (k === 0 && sc.rig.state === 1) { sc.rig.state = 0; sc.rig.fetchT = 0; } if (k === 0) sc.flip = !sc.flip; }
      if (sc.slotFail[k] > 2) continue;
      if (k === 1 && sc.rig.released) { S[1] = -1; sc.slotFail[1] = 3; continue; } // he is free for a rope now
      if (k === 0 && sc.rig.released || k > 1 && k < 4 && sc.lift > L_HOOK) continue; // too late for that
      for (const j of SLOT[k]) { const c = sc.jobs[j]; if (c && c.phase < C_WORK && (sc.lift < L_REACH || sc.lift === L_REACH && sc.liftT < 8)) break; /* the right man is just getting out; but nobody waits for him for ever */ if (c && c.phase === C_WORK && c.task !== 13 && c.task !== 5 && sc.litter.who !== c.id && !S.includes(c.id) && !(c.skip === task && c.skipT > 0) && !(c.hold > 0) && !(c.prop === "BAG")) { S[k] = c.id; break; } }
      if (S[k] < 0 && sc.lift === L_HOOK && sc.liftT > 6 && (k < 2 || sc.rig.released)) sc.slotFail[k] = Math.max(sc.slotFail[k], 3); // nobody there who could
    }
  }
  /** What this person does in the lift, or NaN: nothing. */
  decide(c, sc) {
    const rd = this.rd, v = this.truck(sc), G = sc.rig; if (!v || sc.lift > L_STOW || !rd.cast || rd.haul.live(sc)) return NaN;
    if (sc.lift < L_LEGS) { // while the others still look after the driver he gets the strap ready
      if (c.job !== R2 || !sc.hasCar || !sc.safe || v.stopT < 1 || sc.sent[FLATBED] === 2 || c.skip === T_STRAP && c.skipT > 0) return NaN;
      rd._p = ""; rd._sp = 1.7; rd._arg = 0; if (G.fetchT < CARRY_TIME) { sc.slots[0] = c.id; return T_STRAP; } return G.state === 1 ? T_WAIT : NaN;
    }
    if (sc.lift <= L_HOOK || sc.lift < L_STOW && !sc.loaded) this._fill(sc); else this._fill(sc);
    const k = sc.slots.indexOf(c.id); rd._p = ""; rd._sp = 2.1; rd._arg = 0;
    if (sc.lift === L_STOW && !sc.loaded) return NaN; // broken off
    if (k === 0 && !G.released) {
      if (sc.swapped && G.state === 1) for (const o of rd.crew) if (o !== c && o.phase === C_WORK && o.scene === sc) { rd.space.toCar(sc.index, o.px, sc.gy + 1, o.pz, T0); if (T0[0] * G.side > 0.7 && T0[0] * G.side < 1.8 && Math.abs(T0[2] + 0.6) < 0.9) return T_WAIT; } // until the other one is out of the way
      return T_STRAP;
    }
    if (k === 1 && !G.released) { rd._arg = 1; return T_STRAP; }
    if (k === 0 && sc.loaded !== 2 && sc.lift >= L_HOOK && sc.lift <= L_LOWER) { rd._sp = 1.7; return T_STANDBY; } // he has hung it up: now he stands clear of it and watches
    if ((k === 2 || k === 3) && sc.loaded !== 2 && G.guides[k - 2].state < 4) { rd._arg = k - 2; rd._sp = 1.7; return T_GUIDE; }
    if (k === 2 || k === 3) { const g = G.guides[k - 2]; if (g.state && g.state < 4) { rd._arg = k - 2; return T_GUIDE; } } // the rope is gathered in first
    if (k === 4 && (sc.lift <= L_LOWER)) { rd._sp = 1.7; return T_SIGNAL; }
    // the car is off the road or on the deck
    if (k === 0 && sc.loaded === 2) { if (G.state === 3 || G.state === 4) return T_UNHOOK; if (G.state === 1 || G.stowT > 0 && G.stowT < 1.75) { rd._arg = 2; return T_STRAP; } }
    if (c.task === T_SETW && c.there && c.t < SETW) { rd._arg = c.arg; return T_SETW; } // his hands first
    if (c.job === F1 || c.job === F2 && !sc.jobs[F1] || c.id === sc.wedgeBy) {
      if (c.id === sc.wedgeBy) { rd._sp = 1.5; rd._arg = sc.loaded === 2 ? 1 : 0; return sc.loaded === 2 ? T_SETW : T_WAIT; }
      if (sc.wedgeBy < 0 && !sc.deckWedges && (sc.wedges[0].on || sc.wedges[1].on) && sc.lift >= L_SWING && !(c.skip === T_GETW && c.skipT > 0) && (sc.loaded === 2 || rd.space.beyond(sc.index, sc.wedges[0].px, sc.wedges[0].pz) > 2.6)) return T_GETW;
    }
    if (sc.loaded === 2 && (k > 0 && k < 4 || LASHERS.includes(c.job)) && !(k === 0 && G.state < 5)) return this._lashFor(c, sc);
    return NaN;
  }
  _lashFor(c, sc) {
    const L = sc.lash;
    for (let i = 0; i < 4; i++) if (L[i].who === c.id && L[i].s < 2) {
      if (c.skip === T_LASH && c.skipT > 0) { L[i].who = -1; if (++L[i].fails > 2) L[i].s = 3; return NaN; } // no way to that wheel now; perhaps in a moment
      this.rd._arg = i; this.rd._sp = 1.6; return T_LASH;
    }
    if (sc.lift === L_STOW && this.done(sc)) return NaN;
    let best = -1, near = 1e9; const v = this.truck(sc);
    for (let i = 0; i < 4; i++) { const l = L[i]; if (l.s || l.who >= 0 || c.skip === T_LASH && c.skipT > 0) continue; this._lashAt(sc, v, i); if (l.s || !(i & 1) && !sc.deckWedges && sc.wedgeBy >= 0 && i < 2) continue; // the wedges come first there
      v.toWorld(this.rd._v0, l.side * (v.spec.W / 2 + 0.4), 0, l.z); const d = Math.hypot(this.rd._v0.x - c.px, this.rd._v0.z - c.pz); if (d < near) { near = d; best = i; } }
    if (best < 0) return NaN;
    L[best].who = c.id; L[best].t = 0; this.rd._arg = best; this.rd._sp = 1.6; c.skipT = c.skip === T_LASH ? 0 : c.skipT; return T_LASH;
  }
  /** Wheel i: 0, 1 on the side the load came from, 2, 3 on the other; is there still a wheel to strap down? */
  _lashAt(sc, v, i) {
    const l = sc.lash[i], q = sc.backward ? -1 : 1; l.side = (i < 2 ? 1 : -1) * sc.rig.away(v); const front = !(i & 1), left = l.side * q > 0; l.z = DECK_Z + (front ? 1 : -1) * q * HUB;
    if (sc.flags >> (front ? left ? 11 : 10 : left ? 13 : 12) & 1) l.s = 3; return l;
  }

  /** The one with the strap stands at the hoop, and so does whoever is across from him, if anybody comes. */
  strapThere(sc) { const a = this.worker(sc, 0), b = this.worker(sc, 1); return sc.rig.state === 1 && !!a && a.there && a.task === T_STRAP && !a.arg && this.rd.space.beyond(sc.index, a.px, a.pz) < 0.8 && (this.closed(sc, 1) || !!b && b.there && b.task === T_STRAP || sc.liftT > 16); }
  /** Everybody has stepped back, and the ropes are in the hands of those who hold them. */
  clear(sc) {
    const rd = this.rd, G = sc.rig, near = sc.readyT > 18 ? 0.24 : sc.readyT > 14 ? 0.45 : 0.75; /* in the end he presses himself against the lorry, and the car goes up past him */ sc.barring = -1; // at first it goes up by a hand only, straight, and the signal to go on is not given while anybody stands there
    for (const c of rd.crew) if (c.phase > 1 && !c.sat && !(c.task === T_GUIDE && c.there && G.handsOn(c.arg) && (G.guides[c.arg].hold > 0.9 || sc.readyT > 6)) && rd.space.beyond(sc.index, c.px, c.pz) < near) { sc.barring = c.id; return false; }
    for (let k = 0; k < 2; k++) { const c = this.worker(sc, k + 2), s = G.guides[k].state; if (c && c.task !== T_WAIT && !(c.there && s === 2) && sc.readyT < (s === 1 ? 12 : 9)) return false; }
    return true;
  }
  /** The strap is on and somebody is still in the way: he is sent off, then the one beside him makes room, and after ten seconds he leaves whatever he was at. */
  waitFor(sc, dt) {
    const rd = this.rd, c = sc.barring < 0 ? null : rd.crew[sc.barring], was = sc.readyT, S = rd.space; sc.readyT += dt; if (!c || was < 2.5) return;
    if (c.phase === C_WORK && c.task !== T_GUIDE && c.now < 0.3 && !c.sidle) { const a = Math.atan2(c.px - sc.pos.x, c.pz - sc.pos.z); rd._shove(c, c.px + Math.sin(a) * 1.2, c.pz + Math.cos(a) * 1.2); }
    if (c.stall > 1.2) c.jamT = Math.max(c.jamT, 3.5); // he need not find out by himself that he cannot get through
    if (was < 5) return;
    for (let k = 0; k < 2; k++) { const o = this.worker(sc, k + 2), g = sc.rig.guides[k]; if (o && o !== c && !g.far && g.state === 2 && Math.hypot(o.px - c.px, o.pz - c.pz) < 1.9) { g.far = true; o.task = -1; o.think = 0; } } // out with the rope, and he can pass
    if (was >= 10 && c.phase === C_WORK && c.task === T_GUIDE) { const k = sc.slots.indexOf(c.id); if (k > 1) { sc.slots[k] = -1; sc.slotFail[k] = 3; } S.release(c.id); c.task = -1; c.think = 0; c.skip = T_GUIDE; c.skipT = 60; }
  }
  /** It goes up now: whoever has not got his rope by then does without. */
  leaveRopes(sc) { for (let k = 0; k < 2; k++) { const g = sc.rig.guides[k], c = this.worker(sc, k + 2); if (g.state >= 2) continue; g.state = 0; g.t = 0; sc.slotFail[k + 2] = 3; sc.slots[k + 2] = -1; if (c && c.task === T_GUIDE) { c.task = -1; c.think = 0; c.skip = T_GUIDE; c.skipT = 60; } } }
  /** Before the crane puts its feet out: does anybody who is not needed there stand between truck and car? He would be shut in. */
  pocket(sc, v) {
    const rd = this.rd, w = sc.rig.away(v), s = Math.sin(v.yaw), k = Math.cos(v.yaw);
    for (const c of rd.crew) if (c.phase > 1 && !c.sat && c.scene === sc && !sc.slots.includes(c.id)) { const dx = c.px - v.x, dz = c.pz - v.z, x = (dx * k - dz * s) * w; if (x > v.spec.W / 2 && Math.abs(dx * s + dz * k) < 4.5 && rd.space.beyond(sc.index, c.px, c.pz) < 1.0) { if (c.stall > 1.2) c.jamT = Math.max(c.jamT, 3.5); return true; } }
    return false;
  }
  /** On the deck nothing is left to do. */
  done(sc) { if (!this.rd.cast || sc.deckT > 55) return true; if (sc.rig.state === 1 || sc.rig.state === 4 || sc.rig.lid > 0.02) return false; if (sc.deckT < 1) return false; for (const l of sc.lash) if (l.s === 1) return false; return sc.deckT > 45 || sc.lash.every((l) => l.s > 1); }

  // ---------------------------------------------------------------- where
  place(c, sc, j) {
    const rd = this.rd, S = rd.space, v = this.truck(sc), G = sc.rig; if (!v) return 0; rd._keep = true; rd._ck = "hips"; rd._ct = 0.32;
    const beside = (side, z, out, turn = 0, high = 0) => { const top = v.body.elements[1] * side < 0 ? high : 0; /* on a banked road its edge hangs over to this side */ v.toWorld(rd._v0, side * (v.spec.W / 2 + out), top, z); const more = 0.37 - S.thing(rd._v0.x, rd._v0.z, 0.5); if (more > 0) v.toWorld(rd._v0, side * (v.spec.W / 2 + out + Math.min(0.14, more)), top, z); rd._cx = rd._v0.x; rd._cz = rd._v0.z; rd._cw = v.yaw - side * Math.PI / 2 + turn; return 1; }; // facing the truck
    switch (c.task) {
      case T_STRAP: {
        if (c.arg === 2 || !c.arg && G.fetchT < CARRY_TIME) { if (j > 3) return 0; let s = G.away(v); if (!c.arg) { v.toWorld(rd._v0, s * (v.spec.W / 2 + 0.4), 0, v.spec.crane.locker.z); if (S.beyond(sc.index, rd._v0.x, rd._v0.z) < 0.75) s = -s; } if (sc.flip && !c.arg) s = -s; if (j & 1) s = -s; // not where the wreck leaves no room to walk
          c.lockerSide = s; rd._near = true; rd._ct = 0.26; return beside(s, v.spec.crane.locker.z - 0.02 + (j > 1 ? 0.12 : 0), 0.52, 0, 1.1); }
        if (j > 31) return 0;
        if (!G.sideOk) { S.toCar(sc.index, v.x, sc.gy + 1, v.z, T0); G.side = T0[0] > 0 ? 1 : -1; G.sideOk = true; G.look(); } // the one with the strap on the side of the truck
        const me = (c.arg ? -1 : 1) * G.side; rd._near = true; rd._ct = 0.19;
        S.toWorld(sc.index, me * (1.12 + (j & 3) * 0.04), j >> 3 & 1 ? 0 : 0.5, -0.76 + ALONGSIDE[(j >> 3 & 2) + (j >> 2 & 1)], T0); // on a car that stands crooked there is more room now at its hips, now at its feet
        if (G.three && c.arg) S.toWorld(sc.index, me * (1.26 + (j >> 1) * 0.05), 0, 0.98 + (j & 1 ? -0.1 : 0), T0); // the front suspension from beside the wheel
        rd._cx = T0[0]; rd._cz = T0[2]; rd._cw = sc.yaw - me * Math.PI / 2; return 1;
      }
      case T_GUIDE: {
        const k = c.arg, g = G.guides[k];
        if (g.state < 2) {
          if (j > 5) return 0; rd._near = true; rd._ct = 0.22;
          const a = G.at(k), e = k ? -1 : 1, up = k ? Math.max(0, S.wrecks[sc.index].R[7]) * 0.5 : 0; /* nose up: the wing hangs back over the tail */ S.toWorld(sc.index, (j & 1 ? 1 : -1) * (j ? 0.12 : 0), 0, a[2] + e * ((k ? 0.78 : 0.56) + up + (j >> 1) * 0.06), T0); rd._cw = sc.yaw + (k ? 0 : Math.PI); // from ahead of the nose, from behind the tail
          rd._cx = T0[0]; rd._cz = T0[2]; return 1;
        }
        if (j > 24) return 0;
        if (G.handsOn(k) && j < 6) { // beside a tyre, hands on it; the rope place is for whoever finds no room there
          G.handPlace(v, k, G2, SIDEWAYS[j]); rd._near = true; rd._ck = "hips"; rd._ct = 0.24; rd._cx = G2[0]; rd._cz = G2[1]; const s = G.outer(v); rd._cw = sc.yaw - s * Math.PI / 2; return S.beyond(sc.index, rd._cx, rd._cz) < 0.22 || rd.plan.hit(rd._cx - Math.sin(rd._cw) * 0.5, rd._cz - Math.cos(rd._cw) * 0.5, 0.2) ? 2 : 1; /* and a step back must be left to him: the car swings when it is up */
        }
        if (sc.lift <= L_HOOK) g.far = true;
        rd._ck = "stand"; rd._ct = 0.34;
        G.guidePlace(v, k, G2); const a = j * 2.4, r = 0.24 * Math.sqrt(j); rd._cx = G2[0] + Math.sin(a) * r; rd._cz = G2[1] + Math.cos(a) * r; G.anchor(k, T0); rd._cw = Math.atan2(T0[0] - rd._cx, T0[2] - rd._cz); if (rd.plan.hit(rd._cx + Math.sin(rd._cw) * 0.45, rd._cz + Math.cos(rd._cw) * 0.45, 0.14)) return 2; // his arms are out over there
        return S.beyond(sc.index, rd._cx, rd._cz) < 0.95 ? 2 : 1;
      }
      case T_SIGNAL: { // where the operator looks past the load and sees him, well off the way of it
        if (j > 27) return 0; const o = sc.jobs[R1], ox = o ? o.x : v.x, oz = o ? o.z : v.z, a = Math.atan2(sc.pos.x - ox, sc.pos.z - oz) + (j & 1 ? 1 : -1) * ((j % 7) + 1 >> 1) * 0.16, r = Math.hypot(sc.pos.x - ox, sc.pos.z - oz) + 4.1 - (j / 7 | 0) * 0.7;
        rd._keep = false; rd._ck = "flag"; rd._ct = 0.36; rd._cx = ox + Math.sin(a) * r; rd._cz = oz + Math.cos(a) * r; rd._cw = Math.atan2(ox - rd._cx, oz - rd._cz);
        const w = G.away(v), dx = rd._cx - v.x, dz = rd._cz - v.z; void w; void dx; void dz;
        return S.beyond(sc.index, rd._cx, rd._cz) < 2.2 ? 2 : 1;
      }
      case T_STANDBY: { // four or five metres off, where the operator sees him: at the end of the truck, beside the cab, or round the car; not under the load, not in the road of a race, not before the one who signals
        if (j > 29) return 0; const w = G.away(v); rd._ck = "stand"; rd._ct = 0.34;
        if (j < 10) { const e = STAND_CLEAR[j >> 1]; v.toWorld(rd._v0, w * (v.spec.W / 2 + e[0] + (j & 1) * 0.6), 0, e[1]); rd._cx = rd._v0.x; rd._cz = rd._v0.z; }
        else { const a = Math.atan2(c.px - sc.pos.x, c.pz - sc.pos.z) + (j & 1 ? 1 : -1) * (j - 9 >> 1) * 0.32; rd._cx = sc.pos.x + Math.sin(a) * 4.9; rd._cz = sc.pos.z + Math.cos(a) * 4.9; }
        rd._cw = Math.atan2(sc.pos.x - rd._cx, sc.pos.z - rd._cz); if (j < 10 && Math.hypot(rd._cx - c.px, rd._cz - c.pz) > 7.5) return 2; const P = rd.plan; P.locate(rd._cx, rd._cz); if (rd.isRace && j < 24 && Math.abs(P.lat) < P.read(P.half, P.s) - 1.5 && Math.abs(P.lat) < Math.abs(sc.lat) - 0.8) return 2;
        return S.beyond(sc.index, rd._cx, rd._cz) < 2.6 || rd._between(sc, rd._cx, rd._cz) || this._crosses(sc, c, rd._cx, rd._cz) && j < 24 ? 2 : 1;
      }
      case T_LASH: { if (j > 3) return 0; const l = this._lashAt(sc, v, c.arg); rd._near = true; rd._ct = 0.26; return beside(l.side, l.z + SIDEWAYS[j] * 0.7, 0.45); }
      case T_UNHOOK: { if (j > 5) return 0; const s = G.away(v); G.offSide = s; rd._near = true; rd._ct = 0.26; return beside(s, this.hoopZ(sc) + SIDEWAYS[j], 0.45); }
      case T_GETW: { if (j > 11) return 0; const w = sc.wedges[0].on ? sc.wedges[0] : sc.wedges[1], w2 = sc.wedges[1], x = (w.px + w2.px) / 2, z = (w.pz + w2.pz) / 2, a = Math.atan2(c.px - x, c.pz - z) + (j & 1 ? 1 : -1) * (j + 1 >> 1) * 0.5; rd._cx = x + Math.sin(a) * 0.52; rd._cz = z + Math.cos(a) * 0.52; rd._cw = a + Math.PI; rd._ck = "hips"; return 1; }
      case T_SETW: { if (j > 7) return 0; const s = (j > 3 ? -1 : 1) * G.away(v), q = sc.backward ? -1 : 1; sc.wedgeSide = s; rd._near = true; rd._ct = 0.26; return beside(s, DECK_Z + q * HUB + SIDEWAYS[j & 3] * 0.6, 0.46); }
      default: return 0;
    }
  }
  /** Would the way there lead between the operator and the one who gives him the signals? */
  _crosses(sc, c, x, z) {
    const o = sc.jobs[R1], s = this.worker(sc, 4); if (!o || !s || o.phase !== C_WORK) return false; const side = (ax, az, bx, bz, px, pz) => (bx - ax) * (pz - az) - (bz - az) * (px - ax);
    return side(o.px, o.pz, s.px, s.pz, c.px, c.pz) * side(o.px, o.pz, s.px, s.pz, x, z) < 0 && side(c.px, c.pz, x, z, o.px, o.pz) * side(c.px, c.pz, x, z, s.px, s.pz) < 0;
  }
  /** The hoop, metres along the truck, when the car stands on the deck. */
  hoopZ(sc) { return DECK_Z + (sc.backward ? -1 : 1) * sc.rig.along; }
  /** Where the hook has to come so that a man beside the deck can take the strap off it: out, up, along the truck. */
  unhookAt(sc, v, o) { return v.toWorld(o, sc.rig.away(v) * 1.16, 1.70, this.hoopZ(sc)); }
  /** A place for the operator: at the levers on the side away from the load, else with the radio box where he sees everything, else the near levers. */
  controls(sc, v) {
    const rd = this.rd, K = v.spec.crane.stand, w = sc.rig.away(v), free = (x, z) => !rd.plan.hit(x, z, 0.45) && rd.space.thing(x, z, 0.44) > 0.31; sc.ctlOk = false; sc.radio = false;
    const at = (side) => { v.toWorld(rd._v0, side * (v.spec.W / 2 + 0.47), 0, K.z + 0.175); sc.ctlX = rd._v0.x; sc.ctlZ = rd._v0.z; sc.ctlYaw = v.yaw - side * Math.PI / 2; sc.leverAt = side; };
    rd.plan.locate(v.x, v.z); const truckLat = rd.plan.lat; at(-w); rd.plan.locate(sc.ctlX, sc.ctlZ); const road = Math.abs(rd.plan.lat) < Math.abs(truckLat) && rd.isRace; // no back to the cars that still race
    if (!road && free(sc.ctlX, sc.ctlZ)) { sc.ctlOk = true; return; }
    for (const [z, out] of [[4.6, 1.5], [4.6, 0.95], [-5.0, 1.2], [3.6, 1.9]]) { v.toWorld(rd._v0, w * (v.spec.W / 2 + out), 0, z); if (!free(rd._v0.x, rd._v0.z) || rd.space.beyond(sc.index, rd._v0.x, rd._v0.z) < 1.8) continue; sc.ctlX = rd._v0.x; sc.ctlZ = rd._v0.z; sc.ctlYaw = Math.atan2(sc.pos.x - sc.ctlX, sc.pos.z - sc.ctlZ); sc.leverAt = 0; sc.radio = sc.ctlOk = true; return; }
    at(w); sc.ctlOk = free(sc.ctlX, sc.ctlZ);
  }

  // ---------------------------------------------------------------- how
  perform(c, sc, dt) {
    const rd = this.rd, v = this.truck(sc), G = sc.rig; if (!v) return false;
    if (c.t < dt * 1.5 && (c.task === T_LASH || c.task === T_UNHOOK && !G.off || c.task === T_GETW || c.task === T_SETW || c.task === T_GUIDE && G.guides[c.arg].state < 2 && G.guides[c.arg].t < 0.05) && Math.abs(wrapPi(c.yaw - c.goal)) > 0.3) { c.t = 0; rd._look(c, 0); rd._act(c, "IDLE"); return true; } // he turns to it before he lifts his hands
    switch (c.task) {
      case T_STRAP: return this._strap(c, sc, v, dt);
      case T_GUIDE: return this._guide(c, sc, v, dt);
      case T_SIGNAL: this._signal(c, sc, v); return true;
      case T_STANDBY: { const f = rd._focus(sc); rd._look(c, 1, f.x, f.y, f.z); c.goal = Math.atan2(f.x - c.px, f.z - c.pz); rd._act(c, "IDLE"); return true; }
      case T_LASH: return this._lash(c, sc, v, dt);
      case T_UNHOOK: {
        rd._look(c, 1, v.crane.tipX, v.crane.tipY - 0.4, v.crane.tipZ); if (!sc.hookLow && !G.off) { rd._act(c, "IDLE"); return true; }
        rd._look(c, 0); if (G.unhook(c, v, dt)) { c.task = -1; c.think = 0; } return true;
      }
      case T_GETW: {
        if (c.prop) { rd._prop(c, ""); c.carry = ""; }
        const t = c.t, u = ramp(0.1, 0.7, t) * (1 - ramp(1.0, 1.6, t)); this._bend(c, u, 0.42, 0.10); if (t > 0.85 && sc.wedgeBy < 0) { sc.wedgeBy = c.id; sc.wedges[0].on = sc.wedges[1].on = 0; } if (t > GRAB) { c.task = -1; c.think = 0; rd.cast.castPose?.(c.h, null); } return true;
      }
      case T_SETW: {
        const t = c.t, s = sc.wedgeSide, q = sc.backward ? -1 : 1, z = DECK_Z + q * HUB, w = ramp(0.1, 0.7, t) * (1 - ramp(1.5, SETW, t)); for (let i = 0; i < 2; i++) { v.toWorld(rd._v0, s * mix(1.34, TRACK + 0.20, ramp(0.7, 1.05, t) * (1 - ramp(1.25, 1.5, t))), DECK_Y + 0.22, z + (i ? -1 : 1) * 0.55); const o = i ? T1P : T0; o[0] = rd._v0.x; o[1] = rd._v0.y; o[2] = rd._v0.z; }
        G.from = mix(1.32, 1.0, ramp(1.55, SETW, t)); G.close = true; G.reach(c, s > 0 ? T0 : T1P, s > 0 ? T1P : T0, Math.max(0.02, w), 0.1, 0.55); G.from = 1.06; G.close = false; c.act = "WEDGE"; c.hold = -1;
        if (t > 1.1 && !sc.deckWedges) { sc.deckWedges = true; sc.wedgeBy = -1; for (let i = 0; i < 2; i++) { const e = sc.wedges[i]; e.on = 1; e.way = i ? -1 : 1; e.x = s * q * TRACK; e.z = HUB + e.way * 0.37; } c.setT = 1; }
        if (t >= SETW) { rd.cast.castPose?.(c.h, null); c.task = -1; c.think = 0; } return true;
      }
      default: return false;
    }
  }
  /** Down with the arms to something on the ground before him. */
  _bend(c, u, far, up, wide = 0.2) { const s = Math.sin(c.yaw), k = Math.cos(c.yaw); for (let i = 0; i < 2; i++) { const o = i ? T1P : T0, q = i ? -wide : wide; o[0] = c.px + s * far + k * q; o[1] = c.py + up + 0.12; o[2] = c.pz + k * far - s * q; } c.scene.rig.reach(c, T0, T1P, Math.max(0.02, u), 0.5, 1.35, 0.6); c.act = "PICKS"; c.hold = -1; }

  _strap(c, sc, v, dt) {
    const rd = this.rd, G = sc.rig;
    if (c.arg === 2) { rd._look(c, 0); if (G.putAway(c, v, dt)) { c.task = -1; c.think = 0; } return true; }
    if (!c.arg && G.fetchT < CARRY_TIME) { rd._look(c, 0); if (G.fetch(c, v, dt)) { c.task = -1; c.think = 0; } return true; }
    if (sc.lift !== L_HOOK || sc.liftT < 1.4 || Math.abs(wrapPi(c.yaw - c.goal)) > 0.13) { rd._look(c, 1, v.crane.tipX, v.crane.tipY - 0.4, v.crane.tipZ); rd._act(c, "IDLE"); return true; }
    if (G.released) { rd._act(c, "IDLE"); return true; }
    rd._look(c, 0); G.work(c, c.arg, dt); return true;
  }
  /** Does somebody stand or walk where his head and arms will be? */
  inTheWay(c) { const x = c.px + Math.sin(c.yaw) * 0.4, z = c.pz + Math.cos(c.yaw) * 0.4; for (const o of this.rd.crew) if (o !== c && o.phase > 1 && Math.hypot(o.px - x, o.pz - z) < 0.72) return true; return false; }
  /** On a guide rope. True when he has moved himself. */
  _guide(c, sc, v, dt) {
    const rd = this.rd, G = sc.rig, k = c.arg, g = G.guides[k]; g.who = c.id; if (c.t < dt * 1.5) g.hold = 0; // he has walked here: his hands are on nothing yet
    if (g.state < 2 && g.t < 0.05 && (g.held += dt) < 14 && this.inTheWay(c)) { if (g.held > 2 && !g.gave) { g.gave = true; rd._shove(c, c.px - Math.sin(c.yaw) * 0.9, c.pz - Math.cos(c.yaw) * 0.9); return true; } /* the other one cannot get by: a step back for him */ c.kind = "stand"; rd._act(c, "IDLE"); rd._look(c, 0); return true; } // he lets the other one by before he bends down
    c.kind = g.state < 2 ? "kneel" : sc.lift > L_HOOK ? "reach" : "stand"; /* so much room the others leave him: his arms are out in front */
    if (g.state < 2) { rd._look(c, 0); if (G.tie(c, k, dt)) { c.task = -1; c.think = 0; } return true; }
    G.anchor(k, T0); rd._look(c, 1, T0[0], T0[1] + 0.3, T0[2]);
    if (G.handsOn(k)) {
      G.handPlace(v, k, G2); const dx = G2[0] - c.px, dz = G2[1] - c.pz, d = Math.hypot(dx, dz), deck = sc.lift === L_LOWER, out = deck ? v.yaw - G.away(v) * Math.PI / 2 : (sc.loaded === 1 ? G.load.yaw : sc.yaw) - G.outer(v) * Math.PI / 2;
      if (deck || sc.loaded === 1 || d > 0.10 && d < 0.8 && g.hold < 0.5) { /* and before it goes up he takes the last half step to the tyre */ const nears = -(dx * Math.sin(out) + dz * Math.cos(out)) > 0.03; /* the tyre comes at him */ c.follows = d > (c.follows ? 0.03 : nears ? 0.05 : 0.13); let vx = 0, vz = 0; if (c.follows) { const u = clamp(d * (nears ? 5 : 2.2), 0.2, 1.5); vx = dx / d * u; vz = dz / d * u; if (rd.plan.hit(c.px + vx * 0.25, c.pz + vz * 0.25, 0.32)) vx = vz = 0; } rd._step(c, vx, vz, out, dt, true); c.x = c.px; c.z = c.pz; c.goal = out; } else rd._step(c, 0, 0, c.goal, dt, true);
      c.kind = "hips"; if (d < (G.guides[k].hold > 0.5 ? 0.34 : 0.26)) G.steady(c, k, v, dt); /* from further aside his arm would lie across the tyre */ else this._letOff(c, k, v, dt); return true;
    }
    if (g.state === 3) { g.hold = 0; rd._step(c, 0, 0, c.yaw, dt, true); c.x = c.px; c.z = c.pz; G.gather(c, k, dt); return true; }
    let vx = 0, vz = 0; const face = Math.atan2(T0[0] - c.px, T0[2] - c.pz);
    if (sc.loaded === 1) { G.guidePlace(v, k, G2); const dx = G2[0] - c.px, dz = G2[1] - c.pz, d = Math.hypot(dx, dz); c.follows = d > (c.follows ? 0.14 : 0.36); if (c.follows) { const u = clamp(d * 1.5, 0.25, 1.6); vx = dx / d * u; vz = dz / d * u; if (rd.plan.hit(c.px + vx * 0.25, c.pz + vz * 0.25, 0.36) || rd.space.thing(c.px + vx * 0.3, c.pz + vz * 0.3, 0.45) < Math.min(0.32, rd.space.thing(c.px, c.pz, 0.45))) vx = vz = 0; /* the barrier, a leg of the crane: he pays out rope instead */ }
      const near = rd.space.beyond(sc.index, c.px, c.pz); if (near < 1.0) { const ax = c.px - sc.P.x, az = c.pz - sc.P.z, l = Math.hypot(ax, az) || 1, u = near < 0.75 ? 2.1 : 1.3, w = Math.atan2(ax, az); for (const d of BACK) { const s = Math.sin(w + d), k = Math.cos(w + d); if (rd.plan.hit(c.px + s * 0.4, c.pz + k * 0.4, 0.34) || rd.space.thing(c.px + s * 0.4, c.pz + k * 0.4, 0.75) < Math.min(0.7, rd.space.thing(c.px, c.pz, 0.75) + 0.01)) continue; vx = s * u; vz = k * u; break; } if (near < 0.6 && !vx && !vz) for (let n = 0; n < 2 * ALONG.length; n++) { const d = ALONG[n % ALONG.length], thin = n < ALONG.length ? 0.24 : 0.16; /* his back is at the barrier: along it, in the end sideways */ const s = Math.sin(w + d), k = Math.cos(w + d), x = c.px + s * 0.3, z = c.pz + k * 0.3; if (rd.plan.hit(x, z, thin) || rd.space.beyond(sc.index, x, z) < near + 0.01 || rd.space.thing(x, z, 0.5) < Math.min(0.3, rd.space.thing(c.px, c.pz, 0.5) + 0.01)) continue; vx = s; vz = k; break; } } /* the car comes round toward him: back, and let the rope run */
    } else c.follows = false;
    rd._step(c, vx, vz, face, dt, true); c.x = c.px; c.z = c.pz; c.goal = face; this._letOff(c, k, v, dt); return true;
  }
  /** Off the tyre the hands come straight back to him before they take up the rope. */
  _letOff(c, k, v, dt) { const G = c.scene.rig; if (G.guides[k].hold > 0.02) G.steady(c, k, v, -1.7 * dt); else G.guide(c, k, dt, c.now > 0.15); }
  /** Before anything else in the frame: whoever follows the load walks by himself. */
  moves(c) { return c.task === T_GUIDE && c.scene.rig.guides[c.arg]?.state >= 2; }

  _lash(c, sc, v, dt) {
    const rd = this.rd, l = sc.lash[c.arg]; if (l.s > 1) return true; l.s = 1; l.t += dt; if (l.t < 0.2) c.fix?.fill(0); const t = l.t, s = l.side, G = sc.rig;
    const at = (x, y, dz, o) => { v.toWorld(rd._v0, s * x, y, l.z + dz); o[0] = rd._v0.x; o[1] = rd._v0.y; o[2] = rd._v0.z; };
    const up = ramp(0.55, 1.15, t) * (1 - ramp(1.6, 2.2, t)), work = ramp(2.3, 2.6, t) * (1 - ramp(4.5, 4.7, t)), swing = 0.5 - 0.5 * Math.cos(Math.max(0, t - 2.4) * 2 * Math.PI / 0.72); l.crank = swing * work;
    const left = s, a = 0.25 + 1.1 * l.crank; // where his left hand is along the truck; how far the handle of the ratchet is down
    at(mix(1.31, 1.20, up), mix(1.27, 1.73, up), left * 0.10, T0); at(mix(mix(1.36, 1.20, up), RATCHET[0] + 0.15 * Math.sin(a), work), mix(mix(1.31, 1.73, up), RATCHET[1] + 0.15 * Math.cos(a), work), -left * mix(0.10, 0, work), T1P); if (work > 0.05) { this._true(c, "R", 3, T1P, dt, 0.6); } // slower than the handle swings, or the hand runs after it
    G.from = mix(1.32, 1.0, ramp(LASH - 0.7, LASH, t)); G.close = true; /* down along himself, not through the edge of the deck */ c.short = G.reach(c, T0, T1P, ramp(0, 0.45, t) * (1 - ramp(LASH - 0.5, LASH, t)) + 0.01, 0.06 + 0.10 * work, 0.6, 0.04 + 0.10 * work); G.from = 1.06; G.close = false; G._fingers(c, "GRIP"); c.act = "LASH"; c.hold = -1; rd._look(c, 1, T1P[0], T1P[1], T1P[2]);
    if (t >= LASH) { l.s = 2; l.who = -1; l.crank = 0; G._fingers(c, ""); rd.cast.castPose?.(c.h, null); c.task = -1; c.think = 0; }
    return true;
  }

  // ---- the hand signals
  /** What the operator is told now. */
  order(sc) {
    const t = sc.liftT;
    if (sc.lift === L_REACH) return t < 1.2 ? "attention" : "lower"; if (sc.lift === L_HOOK) return t < 1.4 ? "lower" : t < 2.4 ? "stop" : sc.readyT > 3 && sc.barring >= 0 ? "danger" : ""; // somebody is too close: both arms up
    if (sc.lift === L_RAISE) return t < 2.7 ? "raise" : "stop"; if (sc.lift === L_UP) return "raise"; if (sc.lift === L_SWING) return sc.flow < 0.25 ? "danger" : "sideways";
    if (sc.lift === L_LOWER) return sc.loaded === 1 ? "lower" : sc.landedT < 1.8 ? "end" : ""; return "";
  }
  _signal(c, sc, v) {
    const rd = this.rd, P = c.P, w = this.order(sc), a = rd.time * 2 * Math.PI / 1.35, si = Math.sin(a), co = Math.cos(a), o = sc.jobs[R1]; sc.signal = w;
    const f = rd._focus(sc); if (o && c.t % 5 < 2.2) rd._look(c, 1, o.px, o.py + 1.5, o.pz); else rd._look(c, 1, f.x, f.y, f.z);
    if (o) c.goal = Math.atan2(o.px - c.px, o.pz - c.pz);
    if (!w) { rd._act(c, "IDLE"); return; }
    P.fill(0); P[7] = P[10] = 0.22; P[3] = 0.03; let blend = 0.35;
    if (w === "attention") { P[5] = P[8] = 0.05; P[6] = P[9] = 1.50; P[7] = P[10] = 0.05; } // both arms out: take my signals
    else if (w === "raise") { P[8] = 2.72 + 0.17 * si; P[9] = 0.20 + 0.17 * co; P[10] = 0.30; blend = 0.14; }
    else if (w === "lower") { P[8] = 0.42 + 0.15 * si; P[9] = 0.42 + 0.15 * co; P[10] = 0.12; blend = 0.14; }
    else if (w === "stop") { P[8] = 2.95; P[9] = 0.10; P[10] = 0.04; blend = 0.2; }
    else if (w === "danger") { P[5] = P[8] = 2.9; P[6] = P[9] = 0.22; P[7] = P[10] = 0.05; blend = 0.2; }
    else if (w === "end") { P[5] = P[8] = 0.72; P[6] = P[9] = -0.22; P[7] = P[10] = 1.72; }
    else { // along with the load: the arm on that side, small movements of the forearm
      v.toWorld(rd._v0, 0, 0, DECK_Z); const mx = rd._v0.x - sc.P.x, mz = rd._v0.z - sc.P.z, l = mx * Math.cos(c.yaw) - mz * Math.sin(c.yaw) > 0 ? 5 : 8; P[l] = 0.10; P[l + 1] = 1.42; P[l + 2] = 0.35 + 0.30 * si; blend = 0.14;
    }
    rd.cast.castPose?.(c.h, P, blend); if (c.slingHands !== "FLAT") { c.slingHands = "FLAT"; rd.cast.castHands?.(c.h, "FLAT"); } c.act = "SIGNALS"; c.hold = -1;
  }

  /** He looks over his shoulder at the load, and chest and arms turn with the head: by as much as the hand misses, the arm is told to go further. */
  _true(c, side, at, t, dt, lag = 0.12) {
    const F = c.fix ??= new Float64Array(6), k = 1 - Math.exp(-dt / lag), q = (side === "L" ? -1 : 1) * GRASP[0]; if (c.t < dt * 1.5) F.fill(0, at, at + 3);
    if (c.short > 0.03) for (let i = 0; i < 3; i++) F[at + i] *= 1 - k; // the arm is too short for it: asking for more only throws it about
    else if (c.t > 0.7 && this.rd.cast.castHand?.(c.h, side, H)) for (let i = 0; i < 3; i++) F[at + i] = clamp(F[at + i] + clamp(t[i] - H[9 + i] - H[i] * q + H[3 + i] * GRASP[1], -0.25, 0.25) * k, -0.34, 0.34); // what is held lies inside the fist, not at the wrist
    for (let i = 0; i < 3; i++) t[i] += F[at + i];
  }
  // ---- the levers
  control(c, sc, dt) {
    const rd = this.rd, v = this.truck(sc), f = rd._focus(sc), sig = this.worker(sc, 4), G = sc.rig; if (!v) return;
    if (sc.lift >= L_REACH && sc.lift < L_STOW) f.set(v.crane.tipX, Math.max(sc.gy + 1, v.crane.tipY - 2), v.crane.tipZ); // whatever the driver does meanwhile
    if (sig && sig.there && c.t % 6 < 1.6) rd._look(c, 1, sig.px, sig.py + 1.5, sig.pz); else rd._look(c, 1, f.x, f.y, f.z); // at the load, now and then at the one who signals; never at the hands
    if (sc.lift < L_LEGS || sc.lift > L_STOW) { if (sc.lift > L_STOW) rd.cast.castPose?.(c.h, null); rd._act(c, sc.lift > L_STOW ? "IDLE" : "RADIO"); return; }
    const s = Math.sin(c.yaw), k = Math.cos(c.yaw);
    if (sc.radio) { const l = G.levers, a = 0.02 * l[0], b = 0.02 * l[1]; for (let i = 0; i < 2; i++) { const o = i ? T1P : T0, q = i ? -0.115 : 0.115; o[0] = c.px + s * (0.34 + (i ? b : a)) + k * q; o[1] = c.py + 1.06 * c.scale; o[2] = c.pz + k * (0.34 + (i ? b : a)) - s * q; } G.reach(c, T0, T1P, ramp(0, 0.5, c.t), 0.02, 0.1, 0, 0.2); G._fingers(c, "GRIP"); c.act = "LEVERS"; c.hold = -1; return; }
    // a hand on the lever that moves; the other one on its neighbour or on the edge of the panel
    const K = v.spec.crane.stand, side = sc.leverAt, l = G.levers; let far = -1, hi = 0.10, lo = -1, hl = 0.10; const right = side > 0 ? HIGH : LOW, left = side > 0 ? LOW : HIGH;
    for (const i of right) if (Math.abs(l[i]) > hi) { hi = Math.abs(l[i]); far = i; } for (const i of left) if (Math.abs(l[i]) > hl) { hl = Math.abs(l[i]); lo = i; }
    c.leverR = far >= 0 ? far : c.leverR ?? right[0]; c.leverL = lo >= 0 ? lo : c.leverL ?? left[0]; if (!right.includes(c.leverR)) c.leverR = right[0]; if (!left.includes(c.leverL)) c.leverL = left[0];
    c.lr = c.lr === undefined ? c.leverR : c.lr + clamp(c.leverR - c.lr, -dt * 4, dt * 4); c.ll = c.ll === undefined ? c.leverL : c.ll + clamp(c.leverL - c.ll, -dt * 4, dt * 4);
    this._knob(sc, v, c.ll, T0); this._knob(sc, v, c.lr, T1P); this._true(c, "L", 0, T0, dt, 0.05); this._true(c, "R", 3, T1P, dt, 0.05); const off = sc.lift === L_STOW && sc.liftT > 5.2 && (!sc.loaded || this.done(sc)) ? 1 : 0; c.offT = clamp((c.offT || 0) + (off ? dt : -dt) * 2, 0, 1); c.short = G.reach(c, T0, T1P, ramp(0, 0.6, c.t) * (1 - ramp(0, 1, c.offT)), 0.08, 0.24, 0, 0.5); G._fingers(c, "GRIP"); c.act = "LEVERS"; c.hold = -1;
  }

  /** Where knob q is now, also between two of them. */
  _knob(sc, v, q, o) {
    const K = v.spec.crane.stand, l = sc.rig.levers, i = Math.floor(q), t = q - i, a = (l[i] * (1 - t) + l[Math.min(3, i + 1)] * t) * 0.34;
    v.toWorld(this.rd._v0, sc.leverAt * K.knob[0] + Math.tan(a) * (K.knob[1] - K.y), K.knob[1] + 0.035, K.z + (1.5 - q) * K.pitch); o[0] = this.rd._v0.x; o[1] = this.rd._v0.y; o[2] = this.rd._v0.z;
  }

  // ---------------------------------------------------------------- the picture
  draw(sc, g) {
    const rd = this.rd, v = sc.vehicles[FLATBED]; if (!v || !v.state) return; sc.rig.draw(g, v);
    const o = sc.jobs[R1]; if (sc.radio && o && o.act === "LEVERS" && sc.lift >= L_LEGS) { const s = Math.sin(o.yaw), k = Math.cos(o.yaw), x = o.px + s * 0.30, y = o.py + 1.0 * o.scale, z = o.pz + k * 0.30; Q4.x = Q4.z = 0; Q4.y = Math.sin(o.yaw / 2); Q4.w = Math.cos(o.yaw / 2); g.box(x, y, z, Q4, 0.27, 0.10, 0.17, YELLOW); g.box(x + k * 0.0, y + 0.055, z, Q4, 0.25, 0.012, 0.15, BLACK); g.box(x - k * 0.09, y + 0.075, z + s * 0.09, Q4, 0.03, 0.03, 0.03, RED); }
    if (sc.loaded !== 2) return;
    const e = v.body.elements, ax = e[8], ay = e[9], az = e[10];
    for (const l of sc.lash) {
      if (l.s !== 1 && l.s !== 2) continue;
      const t = l.s === 2 ? LASH : l.t, u = ramp(0.5, 1.7, t), slack = 1 - ramp(2.4, 4.4, t), arc = ramp(0.5, 1.0, t) * (1 - ramp(1.2, 1.7, t)); if (u <= 0.02) continue;
      for (let i = 0; i < NL; i++) { const w = i / (NL - 1) * u * (OVER.length - 1), a = Math.min(OVER.length - 2, Math.floor(w)), f = w - a, x = mix(OVER[a][0], OVER[a + 1][0], f), y = mix(OVER[a][1], OVER[a + 1][1], f), b = 0.035 * slack * Math.sin(Math.PI * i / (NL - 1)); v.toWorld(rd._v0, l.side * (x + b), y + b + 0.13 * arc * Math.sin(Math.PI * 0.8 * i / (NL - 1)), l.z); line[i * 3] = rd._v0.x; line[i * 3 + 1] = rd._v0.y; line[i * 3 + 2] = rd._v0.z; }
      g.strap(line, NL, ax, ay, az, COLOURS.orange, 0.05, 0);
      // the ratchet: two cheeks with the spool between them, and the handle, which goes down flat when it is tight
      const sy = Math.sin(v.yaw / 2), cy = Math.cos(v.yaw / 2), box = (x, y, dz, a, sx, h, sz, col) => { const h2 = -l.side * a / 2, sn = Math.sin(h2), cn = Math.cos(h2); Q4.x = sy * sn; Q4.y = sy * cn; Q4.z = cy * sn; Q4.w = cy * cn; v.toWorld(rd._v0, l.side * x, y, l.z + dz); g.box(rd._v0.x, rd._v0.y, rd._v0.z, Q4, sx, h, sz, col); };
      const a = l.s === 2 ? 2.75 : 0.25 + 1.1 * l.crank, [px, py] = RATCHET;
      for (const e of [-1, 1]) { box(px - 0.012, py - 0.035, e * 0.034, 0, 0.052, 0.115, 0.007, STEEL); box(px + 0.075 * Math.sin(a), py + 0.075 * Math.cos(a), e * 0.027, a, 0.030, 0.17, 0.006, STEEL); }
      box(px, py, 0, 0, 0.030, 0.030, 0.060, BLACK); box(px + 0.155 * Math.sin(a), py + 0.155 * Math.cos(a), 0, a, 0.028, 0.042, 0.062, RED);
    }
  }
}
const STAND_CLEAR = [[0.9, 4.9], [0.9, -6.6], [2.4, -6.4], [2.2, 5.4], [0.3, -7.2]]; // out from the side of the truck and along it [m]
const RATCHET = [1.262, 1.215], GRASP = [0.034, 0.013]; // where the handle turns, out from the middle of the truck and above its ground; the middle of a closed fist, from the end of the forearm: toward the palm, on from it [m]
const ALONGSIDE = [0, 0.09, 0.18, 0.28], SIDEWAYS = [0, 0.12, -0.12, 0.22, -0.25, 0.4], LOW = [0, 1], HIGH = [2, 3], YELLOW = [0.62, 0.42, 0.02], BLACK = [0.02, 0.02, 0.022];
void armTo; void T_HOME;
