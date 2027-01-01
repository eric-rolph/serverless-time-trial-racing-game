/**
 * rescue-haul.js: the car stands where no truck can take it, with its nose, its tail or a flank at the barrier. Then the crew does what marshals
 * do: the clutch is freed, somebody takes the wedges away, up to four put their hands on it and roll it three to nine metres to where there is
 * room round it, and it is wedged again. The truck is sent to that place as soon as the car moves.
 *
 *   const H = new Haul(director)       H.ask(sc)          is there a better place? answered over the next frames
 *   H.busy(sc)                         they are at it: nobody lifts, nobody parks where it will roll
 *   H.step(sc, dt)                     every frame · H.decide(c, sc), H.place(c, sc, j), H.moves(c), H.perform(c, sc, dt) as in rescue-approach.js
 *   H.holdsBay(sc, v)                  would the crane truck still get to the wreck if v stood where its route ends?
 */
export const T_HAUL = 25;
const T_WEDGE = 18, C_WORK = 3, FLATBED = 4, PARKED = 2;
const IDLE = 0, SEARCH = 1, COMING = 2, ROLLS = 3, WEDGE = 4;
const M1 = 0, M2 = 1, F1 = 2, F2 = 3, T1 = 6, T2 = 7, T3 = 8, R2 = 12, T5 = 16, T6 = 17;
const PUSHERS = [F1, F2, M1, T5, T6, T1, T2, T3, R2, M2];
const REAR = 1.30, HALF_L = 2.5, HALF_W = 1.0;       // rear axle behind the origin of the car; half its size on the ground [m]
const WHEEL = 0.36, STEP = 0.25;
const TURNS = [0, 0.06, -0.06, 0.12, -0.12];         // 1/m: as far as the front wheels go
const SPEED = 0.8, LAME = 0.5, PULL = 0.45;          // m/s, on four wheels and with one of them gone; m/s2
/** Places at the car: side, metres along it. Between the wheels first, then beyond them. */
const AT = [[1, 0.5], [-1, 0.5], [1, -0.42], [-1, -0.42], [1, 1.98], [-1, 1.98], [1, -1.98], [-1, -1.98]], BESIDE = 1.33;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v), wrapPi = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const O8 = new Float64Array(8), A3 = new Float64Array(3), B3 = new Float64Array(3), POSE = { x: 0, z: 0, yaw: 0 };

export class Haul {
  constructor(rd) { const T = rd.T; this.rd = rd; this.q0 = new T.Quaternion(); this.q1 = new T.Quaternion(); this.up = new T.Vector3(0, 1, 0); this.n = new T.Vector3(); this.p = new T.Vector3(); this.q = new T.Quaternion(); }
  static fresh(sc) {
    const h = sc.haul ??= { crew: [-1, -1, -1, -1], hands: Array.from({ length: 4 }, () => new Float64Array(6)), list: [] };
    h.state = IDLE; h.t = h.d = h.k = h.u = h.v = h.roll = h.y0 = 0; h.at = 0; h.done = h.asked = 0; h.wedger = -1; h.wedgeT = 0; h.crew.fill(-1); h.list.length = 0; h.held = 0; h.x = h.z = h.yaw = 0; h.near = false; h.off = -1; sc.bay = undefined;
  }
  busy(sc) { return sc.haul.state > IDLE; }
  /** Hands on it, or rolling. */
  live(sc) { return sc.haul.state > SEARCH; }

  // ---------------------------------------------------------------- where to
  ask(sc) {
    const h = sc.haul; if (h.state || h.done > 1 || h.asked > 5 || !sc.hasCar || sc.upside || sc.burning || sc.beyond || sc.loaded || !this.rd.cast) return false;
    h.asked++; h.state = SEARCH; h.at = 0; h.t = 0; h.list.length = 0;
    this._from(sc);
    for (const k of TURNS) for (const e of [1, -1]) for (let d = 1.5; d < 9.2; d += 0.75) h.list.push({ d: e * d, k, c: d + Math.abs(k) * 14 });
    h.list.sort((a, b) => a.c - b.c); return true;
  }
  /** Where the car stands now. */
  _from(sc) { const h = sc.haul, p = sc.posed ? sc.P : sc.pos; h.x = p.x; h.z = p.z; h.yaw = sc.yaw; }
  /** The pose d metres on, along a bend: the rear wheels follow their own way, the front ones steer. */
  _pose(h, d, k, o = POSE) {
    const s = Math.sin(h.yaw), c = Math.cos(h.yaw), x = h.x - s * REAR, z = h.z - c * REAR, a = h.yaw + k * d;
    if (Math.abs(k) < 1e-4) { o.x = x + s * d; o.z = z + c * d; } else { o.x = x + (c - Math.cos(a)) / k; o.z = z + (Math.sin(a) - s) / k; }
    o.x += Math.sin(a) * REAR; o.z += Math.cos(a) * REAR; o.yaw = a; return o;
  }
  /** Nothing solid on the way. It may start with a corner in the tyres of a barrier: the further it goes the less of that is allowed. */
  _clear(sc, d, k) {
    const rd = this.rd, h = sc.haul, n = Math.ceil(Math.abs(d) / STEP);
    for (let i = 0; i <= n; i++) {
      const p = this._pose(h, d * i / n, k), in_ = Math.max(0, 0.34 - 0.11 * i * STEP);
      if (rd.plan.boxHits(p.x, p.z, p.yaw, HALF_L - in_, HALF_W - in_) || rd.standsIn(p.x, p.z, p.yaw, HALF_L + 0.3, HALF_W + 0.3, sc)) return false;
    }
    return true;
  }
  _search(sc) {
    const h = sc.haul, rd = this.rd, v = sc.vehicles[FLATBED], parked = v && v.state === PARKED ? v : null; let looks = 14;
    if (!parked && rd._planned) return;
    while (h.at < h.list.length && looks-- > 0) {
      const o = h.list[h.at++]; if (!this._clear(sc, o.d, o.k)) continue;
      const p = this._pose(h, o.d, o.k), P = rd.plan;
      if (P.boxHits(p.x, p.z, p.yaw, HALF_L + 0.3, HALF_W + 0.85)) continue; // room for people on both sides of it
      let ok;
      if (parked) { // it is there already: closer to the crane, and not against it
        const s = Math.sin(v.yaw), c = Math.cos(v.yaw), q = v.pivots[11][2], r = Math.hypot(p.x - v.x - s * q, p.z - v.z - c * q), out = Math.abs((p.x - v.x) * c - (p.z - v.z) * s);
        ok = r > 2.4 && r < 6.2 && out > v.spec.W / 2 + 0.75 + Math.abs(Math.sin(p.yaw - v.yaw)) * HALF_L + Math.abs(Math.cos(p.yaw - v.yaw)) * HALF_W;
      } else { ok = this.with(sc, p, () => rd.couldPark(sc)); rd._planned = true; }
      if (ok) { h.d = o.d; h.k = o.k; h.state = COMING; h.t = 0; h.u = h.v = h.held = 0; h.crew.fill(-1); h.wedger = h.off = -1; h.wedgeT = 0; h.near = !!parked; h.list.length = 0; return; }
      if (!parked) return; // one route a frame
    }
    if (h.at >= h.list.length) { h.state = IDLE; h.list.length = 0; }
  }
  /** Do something as if the car stood there already. */
  with(sc, p, fn) {
    const b = sc.block, P = this.rd.plan, s = sc.s, lat = sc.lat, x = sc.pos.x, z = sc.pos.z, bx = b.x, bz = b.z, by = b.yaw;
    P.locate(p.x, p.z); sc.s = P.s; sc.lat = P.lat; sc.pos.x = p.x; sc.pos.z = p.z; b.x = p.x; b.z = p.z; b.yaw = p.yaw; this.rd._span(b);
    const r = fn(); sc.s = s; sc.lat = lat; sc.pos.x = x; sc.pos.z = z; b.x = bx; b.z = bz; b.yaw = by; this.rd._span(b); return r;
  }

  // ---------------------------------------------------------------- the crane truck's place
  /** The pickup is the first to come and the truck the last: whoever stops first leaves the way to the wreck open. True as well if there is none anyhow. */
  holdsBay(sc, v) {
    const rd = this.rd; if (!sc.hasCar || sc.bay === 0) return true;
    if (!sc.bay) { sc.bay = rd.couldPark(sc) ? { e: rd._bayE, off: rd._bayO } : 0; if (!sc.bay) return true; }
    const b = v.block, on = b.on, x = b.x, z = b.z, yaw = b.yaw; b.on = true; b.x = v.endX; b.z = v.endZ; b.yaw = v.endYaw; rd._span(b);
    const ok = rd.couldPark(sc, sc.bay); b.on = on; b.x = x; b.z = z; b.yaw = yaw; rd._span(b); return ok;
  }

  // ---------------------------------------------------------------- how it goes
  step(sc, dt) {
    const h = sc.haul, rd = this.rd; if (!h.state) return;
    if (sc.pack || sc.standDown || sc.burning || !sc.hasCar || sc.lift > 1 && h.state < COMING && !h.near && sc.vehicles[FLATBED]?.state !== PARKED) { if (h.state < ROLLS) { this._end(sc); return; } }
    h.t += dt;
    if (h.state === SEARCH) { this._search(sc); return; }
    if (h.state === COMING) {
      this._staff(sc); let hands = 0, coming = 0; for (const i of h.crew) if (i >= 0) { const c = rd.crew[i]; if (c.there && c.task === T_HAUL && c.t > 0.6) hands++; else coming++; }
      const wedged = sc.wedges[0].on || sc.wedges[1].on; if (wedged && h.t > 16) for (const w of sc.wedges) w.on = 0; // nobody got at them: the first pull throws them aside
      if (!(sc.wedges[0].on || sc.wedges[1].on) && (hands >= 4 || hands >= 3 && h.t > 9 || hands >= 2 && (!coming || h.t > 15) || hands && h.t > 22)) this._go(sc);
      else if (h.t > 40) this._end(sc);
      return;
    }
    if (h.state === ROLLS) { this._roll(sc, dt); return; }
    // it stands where they wanted it: one of them puts the wedges back, the others keep their hands on it
    h.wedgeT += dt; if (h.wedger < 0) this._wedger(sc);
    if (h.wedgeT > 16 && !sc.wedges[0].on) { rd.approach._lay(sc, 0, 1, -1); rd.approach._lay(sc, 1, 1, -1); rd.approach._safe(sc); }
    if (sc.safe) this._end(sc);
  }
  _end(sc) { const h = sc.haul; h.state = IDLE; h.crew.fill(-1); h.wedger = -1; for (const c of this.rd.crew) if (c.scene === sc) c.think = Math.min(c.think, 0.05); }
  _staff(sc) {
    const h = sc.haul, rd = this.rd;
    for (let i = 0; i < 4; i++) { const c = h.crew[i] >= 0 ? rd.crew[h.crew[i]] : null; if (c && (c.scene !== sc || c.phase !== C_WORK || c.skip === T_HAUL && c.skipT > 0)) h.crew[i] = -1; }
    for (let i = 0; i < 4; i++) if (h.crew[i] < 0) for (const j of PUSHERS) { const c = sc.jobs[j]; if (!c || c.phase !== C_WORK || h.crew.includes(c.id) || c.skip === T_HAUL && c.skipT > 0 || c.task === 5 || c.hold > 0) continue; h.crew[i] = c.id; c.think = 0; break; }
  }
  /** Off it goes: from here on the crew has the car. */
  _go(sc) {
    const h = sc.haul, rd = this.rd; h.state = ROLLS; h.t = 0; h.v = h.u = 0; h.done++;
    if (!sc.posed) { if (sc.byPlayer && rd.hasCar) { sc.P0.copy(rd.carPos); sc.Q0.copy(rd.carQuat); } sc.P.copy(sc.P0); sc.Q.copy(sc.Q0); }
    this._from(sc); sc.posed = true; sc.kept = false; for (const w of sc.wedges) w.on = 0;
    h.lame = sc.flags >> 10 & 15; this._ground(h.x, h.z, h.yaw); h.y0 = sc.P.y - this.g; this.q0.copy(this.q).invert(); (h.tilt ??= this.q0.clone()).copy(this.q0).multiply(sc.Q);
    const to = this._pose(h, h.d, h.k), b = sc.block; b.x = to.x; b.z = to.z; b.yaw = to.yaw; rd._span(b); sc.bay = undefined; // whoever drives here now reckons with where it will be
    if (!h.near) { rd._stopped(true); if (this.with(sc, to, () => rd._send(sc, FLATBED))) { sc.sent[FLATBED] = 1; sc.canLift = true; } rd._stopped(false); }
  }
  /** Height and slope under the four wheels: g and q. */
  _ground(x, z, yaw) {
    const g = this.rd.ground, s = Math.sin(yaw), c = Math.cos(yaw), at = (a, b) => g(x + c * a + s * b, z - s * a + c * b), fl = at(0.84, REAR), fr = at(-0.84, REAR), rl = at(0.84, -REAR), rr = at(-0.84, -REAR);
    this.g = (fl + fr + rl + rr) / 4; if (this.g !== this.g) this.g = this.rd.ground(x, z) || 0;
    const a = Math.atan2((rl + rr - fl - fr) / 2, 2 * REAR) || 0, b = Math.atan2((fl + rl - fr - rr) / 2, 1.68) || 0;
    this.q.setFromAxisAngle(this.up, yaw).multiply(this.q1.setFromAxisAngle(this.n.set(1, 0, 0), a)).multiply(this.q1.setFromAxisAngle(this.n.set(0, 0, 1), b)); return this.g;
  }
  _roll(sc, dt) {
    const h = sc.haul, rd = this.rd, L = Math.abs(h.d), left = L - h.u, e = Math.sign(h.d), top = h.lame ? LAME : SPEED;
    const way = this._pose(h, Math.sign(h.d) * Math.min(L, h.u + 0.9), h.k); let shut = false; // does somebody stand where it goes?
    for (const c of rd.crew) if (c.scene === sc && c.phase >= 2 && !(c.task === T_HAUL && h.crew.includes(c.id))) {
      const dx = c.px - way.x, dz = c.pz - way.z, x = Math.abs(dx * Math.cos(way.yaw) - dz * Math.sin(way.yaw)), z = Math.abs(dx * Math.sin(way.yaw) + dz * Math.cos(way.yaw)); if (x > HALF_W + 0.42 || z > HALF_L + 0.45) continue;
      shut = true; if (c.phase === C_WORK && c.now < 0.3) for (let k = 0; k < 7 && c.task !== 14; k++) { const a = Math.atan2(dx, dz) + (k & 1 ? 1 : -1) * ((k + 1) >> 1) * 0.4; rd._shove(c, c.px + Math.sin(a) * 1.5, c.pz + Math.cos(a) * 1.5); }
    }
    let behind = 0; for (const i of h.crew) if (i >= 0) { const c = rd.crew[i]; if (c.task === T_HAUL && c.there) behind = Math.max(behind, Math.hypot(c.wx - c.px, c.wz - c.pz)); } // and nobody runs after it
    const want = shut && (h.held += dt) < 9 ? 0 : Math.min(top * (behind > 0.35 ? 0.5 : 1), Math.sqrt(2 * PULL * Math.max(0, left)) + 0.03);
    h.v += clamp(want - h.v, -1.2 * dt, PULL * dt); const du = Math.min(left, h.v * dt); h.u += du; h.roll += e * du / WHEEL;
    const p = this._pose(h, e * h.u, h.k); this._ground(p.x, p.z, p.yaw); sc.Q.copy(this.q).multiply(h.tilt); sc.P.set(p.x, this.g + h.y0, p.z); sc.yaw = p.yaw; rd._pushPose(sc);
    if (left > 0.01 && h.t < 45) return;
    // it stands: everything hangs on this place now
    const y = sc.yaw, P0 = this.p.copy(sc.P0), Q0 = this.q1.copy(sc.Q0), acc = sc.side; rd._aim(sc, sc.P, null, y); sc.side = acc; sc.P0.copy(P0); sc.Q0.copy(Q0);
    sc.rest0 = sc.P.y - rd.ground(sc.P.x, sc.P.z); sc.runX = sc.runZ = 0; sc.kept = true; sc.safe = false; h.state = WEDGE; h.wedgeT = 0; h.wedger = -1; h.t = 0;
    if (sc.rig) { sc.rig.sideOk = false; sc.rig.sat = 0; }
  }
  _wedger(sc) { // the one nearest to a rear wheel
    const h = sc.haul, rd = this.rd; let best = 1e9; for (const i of h.crew) if (i >= 0) { const c = rd.crew[i]; if (c.phase !== C_WORK || c.skip === T_WEDGE && c.skipT > 0) continue; rd.space.toWorld(sc.index, 0, 0, -REAR, A3); const d = Math.hypot(c.px - A3[0], c.pz - A3[2]); if (d < best) { best = d; h.wedger = i; } }
    if (h.wedger >= 0) { const c = rd.crew[h.wedger]; sc.checker = c.job; sc.checkT = sc.waveT = 0; c.think = 0; }
  }

  // ---------------------------------------------------------------- who, where, how
  decide(c, sc) {
    const h = sc.haul, rd = this.rd; if (h.state < COMING) return NaN; const k = h.crew.indexOf(c.id); rd._p = "";
    if (h.state === WEDGE && c.id === h.wedger) { if (c.skip === T_WEDGE && c.skipT > 0) h.wedger = -1; else { rd._sp = 1.8; rd._arg = 1; return T_WEDGE; } }
    if (k < 0) { rd._p = c.prop === "BAG" || c.prop === "EXTINGUISHER" ? c.prop : ""; rd._sp = 1.6; return sc.pack ? NaN : c.job === 13 || c.task === 13 ? NaN : 0; }
    rd._sp = 2.4; rd._arg = k + (h.state === COMING && k === this._nearWedge(sc) ? 10 : 0); return T_HAUL;
  }
  /** Which of the four takes the wedges away: the nearest to them. */
  _nearWedge(sc) {
    const h = sc.haul, w = sc.wedges[0].on ? sc.wedges[0] : sc.wedges[1].on ? sc.wedges[1] : null; if (!w) return -1; let best = 1e9, k = -1;
    if (h.off >= 0 && h.crew[h.off] >= 0) return h.off;
    for (let i = 0; i < 4; i++) if (h.crew[i] >= 0) { const c = this.rd.crew[h.crew[i]], d = Math.hypot(c.px - w.px, c.pz - w.pz); if (d < best) { best = d; k = i; } } return h.off = k;
  }
  place(c, sc, j) {
    const rd = this.rd, S = rd.space, h = sc.haul; rd._near = true; rd._keep = true; rd._ck = "hips"; rd._ct = 0.22;
    if (c.arg > 9) { // at the wedges, bent down to them
      if (j > 11) return 0; const w = sc.wedges[0], w2 = sc.wedges[1], x = (w.px + w2.px) / 2, z = (w.pz + w2.pz) / 2, a = Math.atan2(x - h.x, z - h.z), b = Math.round((a - sc.yaw - Math.PI / 2) / Math.PI) * Math.PI + sc.yaw + Math.PI / 2 + (j & 1 ? 1 : -1) * (j + 1 >> 1) * 0.25;
      const o = 0.56 + (j > 6 ? 0.1 : 0); rd._cx = x + Math.sin(b) * o; rd._cz = z + Math.cos(b) * o; rd._cw = b + Math.PI; return 1;
    }
    if (j >= AT.length * 2) return 0;
    const k = (j + c.arg) % AT.length, e = Math.sign(h.d), [s, z] = AT[k], out = BESIDE + (j >= AT.length ? 0.1 : 0) - (Math.abs(z) > 1.5 ? 0.12 : 0);
    for (const u of [0, 0.5, 1]) { const p = this._pose(h, h.d * u, h.k), cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), x = p.x + cy * s * out + sy * z, q = p.z - sy * s * out + cy * z; if (rd.plan.hit(x, q, u ? 0.4 : 0.32)) return 2; } // beside it all the way
    const p = this._pose(h, e * h.u, h.k), cy = Math.cos(p.yaw), sy = Math.sin(p.yaw); rd._cx = p.x + cy * s * out + sy * z; rd._cz = p.z - sy * s * out + cy * z; rd._cw = this._face(p.yaw, s, e); c.spotS = s * out; c.spotZ = z; c.gripped = false; void S; return 1;
  }
  /** Half toward the car, half the way it goes. */
  _face(yaw, side, e) { const go = yaw + (e > 0 ? 0 : Math.PI), at = yaw - Math.sign(side) * Math.PI / 2; return go + wrapPi(at - go) * 0.48; }
  moves(c) { const h = c.scene.haul; return c.task === T_HAUL && c.arg < 10 && c.there && h.state === ROLLS; }
  perform(c, sc, dt) {
    const rd = this.rd, S = rd.space, h = sc.haul, G = sc.rig, e = Math.sign(h.d) || 1;
    if (c.arg > 9) { const t = c.t, u = clamp((t - 0.1) / 0.6, 0, 1) * (1 - clamp((t - 1.0) / 0.6, 0, 1)); rd.crane._bend(c, u * u * (3 - 2 * u), 0.40, 0.10, 0.37); if (t > 0.85) sc.wedges[0].on = sc.wedges[1].on = 0; if (t > 1.7) { h.off = -1; c.task = -1; c.think = 0; rd.cast.castPose?.(c.h, null); } return true; }
    const p = sc.posed ? sc.P : sc.pos, cy = Math.cos(sc.yaw), sy = Math.sin(sc.yaw), side = Math.sign(c.spotS), face = this._face(sc.yaw, side, e);
    c.wx = p.x + cy * c.spotS + sy * c.spotZ; c.wz = p.z - sy * c.spotS + cy * c.spotZ;
    if (h.state === ROLLS) { // along with the car, at its pace
      const k = h.k * e * h.v, x = c.wx - p.x, z = c.wz - p.z, vx = sy * e * h.v + k * z + (c.wx - c.px) * 2.2, vz = cy * e * h.v - k * x + (c.wz - c.pz) * 2.2, l = Math.hypot(vx, vz), m = l > 1.5 ? 1.5 / l : 1;
      rd._step(c, vx * m, vz * m, face, dt, true); c.x = c.px; c.z = c.pz; c.goal = face;
    }
    const n = h.crew.indexOf(c.id), on = h.hands[n < 0 ? 0 : n];
    if (!c.gripped && c.t > 0.05) { // one hand on whatever is beside him, the other further on: the same places for as long as it rolls
      c.gripped = true; for (let i = 0; i < 2; i++) { const a = i ? 0.42 : -0.02; S.toWorld(sc.index, c.spotS - side * 0.62, 0.52, c.spotZ + e * a, A3); S.surface(sc.index, A3[0], c.py + 0.98, A3[2], O8); S.toCar(sc.index, O8[0] + O8[3] * 0.065, O8[1] + O8[4] * 0.065, O8[2] + O8[5] * 0.065, B3); on.set(B3, i * 3); }
    }
    const near = (side > 0) === (e > 0) ? 0 : 1; void near;
    S.toWorld(sc.index, on[0], on[1], on[2], A3); S.toWorld(sc.index, on[3], on[4], on[5], B3); const lead = (side > 0) === (e > 0); // the hand further on is the left one when the car is on his right
    const w = clamp(c.t / 0.6, 0, 1), push = h.state === ROLLS ? 0.14 * clamp(1 - h.v / SPEED, 0, 1) : 0;
    G.reach(c, lead ? B3 : A3, lead ? A3 : B3, w * w * (3 - 2 * w), 0.22 + push, 0.85, 0.10 + push, 0.35); G._fingers(c, "PALM"); c.act = "HAULS"; c.hold = -1;
    rd._look(c, 1, p.x + sy * e * 4, sc.gy + 0.8, p.z + cy * e * 4); return true;
  }
}
void M2;
