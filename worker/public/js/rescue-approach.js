/**
 * rescue-approach.js: how a crew goes to a car. While it rolls, or somebody plays with its pedals, nobody does: they stand back at the
 * barrier or beside a vehicle, look at it, and the marshal nearest to it holds a hand up. When it has stood long enough (wreck-rest.js) one
 * marshal comes from the side, looks at the two lights that tell whether the high voltage is safe, puts wedges at two wheels and waves the
 * others in. Rolls it again, everybody clears it. A car that rolls slowly with nobody at the pedals is stopped with a wedge.
 *
 *   const A = new Approach(director)      A.mesh into the scene
 *   A.step(sc, dt)                        every frame, before anybody decides anything
 *   A.decide(c, sc)                       a task for this person, or NaN: go on with the work
 *   A.place(c, sc, j) · A.ok(c, sc) · A.perform(c, sc, dt) · A.draw()
 */
import { armTo } from "./crew-space.js";
import { gearMaterial } from "./lift-gear.js";
import { MIN, SIDE } from "./wreck-rest.js";

export const T_CLEAR = 16, T_CHECK = 17, T_WEDGE = 18;
const M1 = 0, M2 = 1, F1 = 2, F2 = 3, M3 = 13, C_WORK = 3, KIND_PARKED = 2;
const FIRST = [M1, M2, F1, F2];                         // who may be the first one at the car
const LOOK = 1.5, KNEEL = 2.3, SET = 1.15, WAVE = 1.5;  // seconds: at the lights, for one wedge, when it lies at the wheel, waving the others in
const NEAR = 5;                                         // so close the others may stand while one of them looks at a car that stands [m]
const PATIENCE = 26;                                    // s: nobody can get to it to look: then it counts as safe, it has stood long enough
export const WEDGE = { w: 0.16, h: 0.13, l: 0.24, at: 0.37 }; // width, height, length, and how far its middle lies from under the hub [m]
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v), smooth = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); }, mix = (a, b, t) => a + (b - a) * t;
const HUB = 1.30, TRACK = 0.84, LOW = -0.31;            // the wheels, in the axes of the car (CAR_PIECES of crew-space.js)
const hand = new Float64Array(12), P3 = new Float64Array(3);

/** A wedge as it lies: high end toward +z, ribs across the ramp, worn where tyres have stood, the hollow side dark, a loop of rope at the back. */
function wedgeGeometry(T) {
  const { w, h, l } = WEDGE, x = w / 2, a = -l / 2, b = l / 2, at = [], col = [], worn = (k) => 0.62 + 0.38 * Math.abs(Math.sin(k * 12.9898) * 43758.5453 % 1);
  const quad = (p, q, r, s, c, k = 1) => { for (const v of [p, q, r, p, r, s]) { at.push(...v); const dirt = k * mix(0.55, 1, clamp(v[1] / 0.05, 0, 1)); col.push(c[0] * dirt, c[1] * dirt, c[2] * dirt); } };
  const Y = [0.46, 0.235, 0.012], GRIP = [0.13, 0.095, 0.045], IN = [0.035, 0.028, 0.018], ROPE = [0.20, 0.17, 0.12];
  const ramp = (z) => 0.012 + (h - 0.012) * (1 - (b - z) / l) ** 1.35, n = 7, rib = 0.007; // it takes the round of the tyre
  for (let k = 0; k < n; k++) { // a rib and the groove behind it
    const z0 = mix(a, b, k / n), zm = mix(a, b, (k + 0.55) / n), z1 = mix(a, b, (k + 1) / n), y0 = ramp(z0), y1 = ramp(zm), y2 = ramp(z1), i = x - 0.012, t = worn(k + 1);
    quad([-i, y0 + rib, z0], [-i, y1 + rib, zm], [i, y1 + rib, zm], [i, y0 + rib, z0], GRIP, t); quad([-i, y1, zm], [-i, y2, z1], [i, y2, z1], [i, y1, zm], Y, t * 0.7);
    quad([i, y0, z0], [-i, y0, z0], [-i, y0 + rib, z0], [i, y0 + rib, z0], GRIP, 0.8); quad([-i, y1, zm], [i, y1, zm], [i, y1 + rib, zm], [-i, y1 + rib, zm], Y, 0.6);
    for (const s of [1, -1]) { const f = (p, q, r, u, c, m) => s > 0 ? quad(p, q, r, u, c, m) : quad(u, r, q, p, c, m), e0 = y0 + rib, e2 = y2 + rib; // the rim along each side stands proud, the web below it lies back
      f([s * i, e0, z0], [s * i, e2, z1], [s * x, e2, z1], [s * x, e0, z0], Y, worn(k + 9)); f([s * x, Math.max(0, e0 - 0.022), z0], [s * x, e0, z0], [s * x, e2, z1], [s * x, Math.max(0, e2 - 0.022), z1], Y, worn(k * 3 + s));
      f([s * (x - 0.014), 0, z0], [s * (x - 0.014), e0, z0], [s * (x - 0.014), e2, z1], [s * (x - 0.014), 0, z1], k === 3 ? Y : IN, k === 3 ? 0.6 : 1); f([s * x, 0, z0], [s * x, 0.016, z0], [s * x, 0.016, z1], [s * x, 0, z1], Y, 0.7); }
  }
  quad([-x, 0, b], [x, 0, b], [x, h + rib, b], [-x, h + rib, b], Y, 0.8); quad([-x + 0.018, 0.018, b + 0.001], [x - 0.018, 0.018, b + 0.001], [x - 0.018, h - 0.02, b + 0.001], [-x + 0.018, h - 0.02, b + 0.001], IN);
  const m = 7, way = (k) => { const u = k / m * Math.PI; return [Math.cos(u) * 0.045, h - 0.035 - Math.sin(u) * 0.055, b + 0.006 + Math.sin(u) * 0.060]; }; // the rope hangs down from two holes
  for (let k = 0; k < m; k++) { const p = way(k), q = way(k + 1), r = 0.0055, o = (c, i) => { const g = i / 4 * 2 * Math.PI; return [c[0] + Math.cos(g) * r * 0.7, c[1] + Math.sin(g) * r, c[2] + Math.cos(g) * r]; }; for (let i = 0; i < 4; i++) { quad(o(p, i), o(q, i), o(q, i + 1), o(p, i + 1), ROPE, 1.4); quad(o(p, i + 1), o(q, i + 1), o(q, i), o(p, i), ROPE, 1.4); } }
  const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(at, 3)); g.setAttribute("color", new T.Float32BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
}

export class Approach {
  constructor(rd) {
    this.rd = rd; const T = rd.T;
    const m = this.mesh = new T.InstancedMesh(wedgeGeometry(T), gearMaterial(T, rd.applyWorldAtmosphere, 0.7), rd.scenes.length * 8);
    m.name = "Wheel wedges"; m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true; m.count = 0; m.visible = false; m.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.q = new T.Quaternion(); this.e = new T.Quaternion(); this.v = new T.Vector3(); this.one = new T.Vector3(1, 1, 1); this.up = new T.Vector3(0, 1, 0); this.m = new T.Matrix4();
  }
  static fresh(sc) {
    sc.safe = false; sc.checker = -1; sc.checkT = sc.waveT = sc.waitT = 0; sc.caught = 0; sc.kept = false;
    (sc.wedges ??= Array.from({ length: 4 }, () => ({ on: 0, x: 0, z: 0, way: 1, px: 0, pz: 0, yaw: 0 }))).forEach((w) => { w.on = 0; });
  }

  // ---------------------------------------------------------------- does it stand?
  step(sc, dt) {
    const rd = this.rd, r = sc.still, over = !sc.byPlayer || rd.runOverNow;
    if (!sc.hasCar || sc.pack || sc.standDown) return;
    let x = sc.pos.x, z = sc.pos.z, vx = 0, vz = 0, seen = null;
    if (sc.byPlayer) { if (rd.hasCar) { seen = rd.carPos; vx = rd.carVel.x; vz = rd.carVel.z; } }
    else if (sc.model?.visible && sc.model.position) { // a rival: from where it is drawn
      seen = sc.model.position; const l = sc.seenAt; if (l.on) { vx = (seen.x - l.x) / dt; vz = (seen.z - l.z) / dt; if (vx * vx + vz * vz > 900) vx = vz = 0; } l.on = true; l.x = seen.x; l.z = seen.z;
    }
    if (sc.posed || sc.lift > 1) { r.update(dt, sc.posed ? sc.P.x : x, sc.posed ? sc.P.z : z, 0, 0, sc.yaw, 0, false, true); this._keep(sc, seen, Math.hypot(vx, vz)); return; }
    if (seen) { x = seen.x; z = seen.z; }
    const s = Math.sin(sc.yaw), c = Math.cos(sc.yaw), g = rd.ground, slope = sc.upside ? 0 : ((g(x + s, z + c) - g(x - s, z - c)) / 2 || 0);
    const held = sc.safe || sc.staged || sc.begun && over; // wedges, the crew round it, or his own foot on the brake
    r.update(dt, x, z, vx, vz, sc.yaw, slope, !over, held && r.v < 1.5 && over);
    if (r.moving && !sc.caught) {
      if (sc.safe && !over) { sc.safe = false; for (const w of sc.wedges) w.on = 0; } // he drives over them
      if (!sc.safe) { sc.checker = -1; sc.checkT = sc.waveT = 0; }
      if (sc.byPlayer && over && (sc.safe || sc.begun || sc.staged) && r.v < 1.5) this._hold(sc);
    }
    if (r.stands && !sc.safe) {
      sc.waitT += dt;
      if (!rd.cast || sc.waitT > PATIENCE || sc.upside && sc.checkT > LOOK) this._safe(sc);
    } else if (!r.stands) sc.waitT = 0;
    if (sc.waveT > 0) sc.waveT -= dt;
    if (sc.staged && rd.medical?.k > 0 && !sc.upside && !sc.wedges[0].on) { this._lay(sc, 0, -(rd.medical.side || 1), -1); this._lay(sc, 1, -(rd.medical.side || 1), -1); sc.safe = true; } // the first of those who play in rescue-medical.js has done it
  }
  _safe(sc) { sc.safe = true; for (const c of this.rd.crew) if (c.scene === sc) c.think = Math.min(c.think, 0.3 * this.rd._rand()); }
  /** The wedge has it: from now on it is drawn where it was stopped, wherever a car without brakes would roll to. */
  _hold(sc) {
    const rd = this.rd; if (sc.posed || !rd.hasCar) return;
    sc.posed = sc.kept = true; sc.P0.copy(rd.carPos); sc.Q0.copy(rd.carQuat); sc.P.copy(rd.carPos); sc.Q.copy(rd.carQuat); sc.runX = rd.carVel.x; sc.runZ = rd.carVel.z;
    sc.pos.copy(sc.P); sc.block.x = sc.P.x; sc.block.z = sc.P.z; rd._span(sc.block); rd._pushPose(sc);
  }
  _keep(sc, seen, v) {
    if (!sc.kept || sc.lift > 1 || sc.righting > 0) return;
    const rd = this.rd, dt = rd._dt;
    if (seen && sc.byPlayer) { sc.P0.copy(rd.carPos); sc.Q0.copy(rd.carQuat); if (v > 2.5) { sc.kept = false; rd._letCarGo(sc); sc.safe = false; for (const w of sc.wedges) w.on = 0; sc.still.reset(); return; } } // another car has hit it
    const d = Math.exp(-dt / 0.22); sc.P.x += sc.runX * dt; sc.P.z += sc.runZ * dt; sc.runX *= d; sc.runZ *= d; // against the wedge in half a second
    const g = rd.ground(sc.P.x, sc.P.z); if (Number.isFinite(g) && !sc.upside) sc.P.y = Math.max(sc.P.y - 0.4 * dt, Math.min(sc.P.y + 0.4 * dt, g + sc.rest0));
    sc.pos.x = sc.P.x; sc.pos.z = sc.P.z; rd._pushPose(sc);
  }

  // ---------------------------------------------------------------- who does what
  decide(c, sc) {
    const r = sc.still, rd = this.rd;
    if (!sc.hasCar || sc.safe && r.stands || sc.posed && !sc.kept) return NaN;
    if (c.job === M3 && (r.stands || r.away(c.px, c.pz))) return NaN; // the flag stays up
    if (sc.burning || sc.damp > 0) { if (!r.moving && r.stillT > 0.6) return NaN; return this._clear(c, sc); } // flames do not wait for wedges
    { const f = this._first(sc); if (f) r.reach = Math.max(0, Math.hypot(f.px - r.x, f.pz - r.z) - 1.5) / 2.6 + 0.8; }
    if (r.slow && !sc.beyond && c === this._first(sc)) { rd._sp = 2.6; rd._arg = this._lower(sc); return T_WEDGE; }
    if (r.rolls || sc.beyond) return sc.beyond && !r.moving ? NaN : this._clear(c, sc);
    if (c !== this._first(sc)) return this._clear(c, sc);
    rd._p = ""; rd._sp = 3.4;
    if (sc.upside) return T_CHECK; // no wheel to put anything under
    rd._arg = this._lower(sc);
    return T_WEDGE;
  }
  _clear(c, sc) { const rd = this.rd, r = sc.still; rd._p = c.prop === "BAG" || c.prop === "EXTINGUISHER" ? c.prop : ""; rd._sp = r.v > 0.1 && r.gap(c.px, c.pz) < 7 ? 4.2 : 1.9; return T_CLEAR; }
  /** The one who goes to it alone: a marshal of the post, else of the fire crew, the nearest that is free. */
  _first(sc) {
    const J = sc.jobs, now = J[sc.checker]; if (now && now.phase === C_WORK && !(now.skip === T_CHECK && now.skipT > 0)) return now;
    let best = null, near = 1e9;
    for (const j of FIRST) { const c = J[j]; if (!c || c.phase !== C_WORK || (c.skip === T_CHECK || c.skip === T_WEDGE) && c.skipT > 0) continue; const d = Math.hypot(c.px - sc.still.x, c.pz - sc.still.z) + (j > 1 ? 4 : 0); if (d < near) { near = d; best = c; } }
    sc.checker = best ? best.job : -1; return best;
  }
  /** Which end is lower: the wedge goes there first. */
  _lower(sc) { return (sc.still.moving ? sc.still.dx * Math.sin(sc.yaw) + sc.still.dz * Math.cos(sc.yaw) > 0 : sc.still.slope < 0) ? 0 : 1; }

  /** May this place be stood on now? */
  ok(sc, x, z) {
    const r = sc.still, P = this.rd.plan;
    if (r.stands) return r.gap(x, z) >= NEAR;
    P.locate(x, z); const l = Math.abs(P.lat); P.at(P.s, 0);
    return l > P.hw + 0.3 && r.away(x, z);
  }
  place(c, sc, j) {
    const rd = this.rd, r = sc.still, P = rd.plan;
    if (c.task === T_CHECK) { // from the side, level with the lights behind the cockpit
      if (j > 7) return 0;
      return rd._beside(sc, 0, 0.55 - (j >> 2) * 0.35, (j & 1 ? -this._side(c, sc) : this._side(c, sc)) * Math.PI / 2 + (j & 2 ? 0.25 : 0), 0.62, "stand");
    }
    if (c.task === T_WEDGE) {
      if (j > 11) return 0;
      const end = (j >> 1 & 1) === (c.arg & 1) ? 1 : -1, side = j & 1 ? -this._side(c, sc) : this._side(c, sc);
      rd._near = true;
      const ok = rd._beside(sc, 0, end * HUB, side * Math.PI / 2, [0.52, 0.45, 0.60][j >> 2], "hips"); // the lower end first, on his side of the car
      return ok === 1 && j < 4 && P.hit(rd._cx - Math.sin(rd._cw) * 0.5, rd._cz - Math.cos(rd._cw) * 0.5, 0.12) ? 2 : ok; // he kneels: room behind him for a foot
    }
    rd._keep = false; rd._ck = "stand"; rd._ct = 0.32;
    if (j === 0) { if (!this.ok(sc, c.px, c.pz)) return 2; rd._cx = c.px; rd._cz = c.pz; rd._cw = Math.atan2(r.x - c.px, r.z - c.pz); rd._keep = true; return 1; } // far enough: they stop where they are
    if (j <= 6) { // behind a vehicle, the bonnet or the tail
      const v = c.veh?.state === KIND_PARKED ? c.veh : null; if (!v) return 2;
      const w = (j & 1 ? 1 : -1) * (j > 4 ? -1 : 1), dx = r.x - v.x, dz = r.z - v.z, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), side = dx * cy - dz * sy > 0 ? -1 : 1, l = (j > 2 ? 0.55 : 0.2) * v.spec.L * w, o = side * (v.spec.W / 2 + 0.75);
      return this._past(c, sc, v.x + cy * o + sy * l, v.z - sy * o + cy * l) ? 2 : this._try(sc, v.x + cy * o + sy * l, v.z - sy * o + cy * l, j <= 4);
    }
    if (j > 90) return 0;
    // along the verge they are on, as near to the barrier as there is room, the nearest place first
    const k = j - 7, step = ((k >> 1) + 1 >> 1) * (k >> 1 & 1 ? 1 : -1) * 1.7, s = c.s + step, g = c.lat > 0 ? 1 : 0, edge = P.read(P.half, s) + 0.75, room = P.read(P.room[g], s) - 0.5;
    const lat = k & 1 ? mix(edge, Math.max(edge, room), 0.45) : Math.max(edge, room);
    P.at(s, (g ? 1 : -1) * lat);
    return j < 60 && this._past(c, sc, P.x, P.z) ? 2 : this._try(sc, P.x, P.z, false);
  }
  /** It rolls, and the way there leads past it: whoever stands near it goes away from it first of all. */
  _past(c, sc, x, z) {
    const r = sc.still; if (r.v < 0.1 || r.gap(c.px, c.pz) > 7) return false;
    const ax = c.px - r.x, az = c.pz - r.z, dx = x - c.px, dz = z - c.pz; // the first four metres of the way count: does it bring him nearer?
    const l = Math.hypot(dx, dz) || 1, q = Math.min(4, l) / l, now = Math.hypot(ax, az); return Math.hypot(ax + dx * q * 0.5, az + dz * q * 0.5) < now + 0.4 || Math.hypot(ax + dx * q, az + dz * q) < now + 1;
  }
  /** shield: behind something big nobody has to be ten metres away. */
  _try(sc, x, z, shield) {
    const rd = this.rd, r = sc.still; if (shield ? r.gap(x, z) < 4 : !this.ok(sc, x, z)) return 2;
    rd._cx = x; rd._cz = z; rd._cw = Math.atan2(r.x - x, r.z - z); rd._keep = false; return 1;
  }
  _side(c, sc) { return (c.px - sc.pos.x) * Math.cos(sc.yaw) - (c.pz - sc.pos.z) * Math.sin(sc.yaw) >= 0 ? 1 : -1; }

  // ---------------------------------------------------------------- doing it
  perform(c, sc, dt) {
    const rd = this.rd, r = sc.still, K = rd.cast, P = c.P;
    if (c.task === T_CLEAR) {
      rd._look(c, 1, r.x, sc.gy + 0.8, r.z); c.goal = Math.atan2(r.x - c.px, r.z - c.pz);
      if (c === this._first(sc) && (r.rolls && (r.toys || r.moving))) { this._halt(c); return true; }
      if (c.act === "HALT") rd._act(c, "IDLE");
      return false; // like anybody who waits
    }
    if (c.task === T_CHECK) {
      rd._look(c, 1, sc.pos.x - Math.sin(sc.yaw) * 0.45, sc.gy + 1.0, sc.pos.z - Math.cos(sc.yaw) * 0.45);
      P.fill(0); const k = smooth(c.t / 0.4); P[0] = 0.24 * k; P[3] = 0.12 * k; P[5] = 0.06; P[8] = 0.06; P[7] = P[10] = 0.25; K.castPose?.(c.h, P, 0.25); c.act = "CHECK"; c.hold = -1;
      sc.checkT += dt;
      return true;
    }
    // beside the wheel he looks at the lights, then he is on one knee, a wedge in each hand and one under each side of the tyre, and up again
    const t = c.t - (sc.still.moving ? 0 : LOOK), down = smooth(t / 0.7) * (1 - smooth((t - KNEEL + 0.55) / 0.5));
    if (sc.waveT > 0) { this._wave(c, sc); return true; }
    const S = rd.space, side = this._side(c, sc), end = (c.px - sc.pos.x) * Math.sin(sc.yaw) + (c.pz - sc.pos.z) * Math.cos(sc.yaw) > 0 ? 1 : -1;
    if (t < -0.1) rd._look(c, 1, sc.pos.x - Math.sin(sc.yaw) * 0.45, sc.gy + 1.0, sc.pos.z - Math.cos(sc.yaw) * 0.45); else rd._look(c, 1, c.px + Math.sin(c.yaw) * 0.7, sc.gy, c.pz + Math.cos(c.yaw) * 0.7);
    P.fill(0); P[0] = 0.44 * down; P[3] = 0.16 * down; P[11] = 1.42 * down; P[12] = 1.5 * down; P[13] = 0.12 * down; P[14] = 1.7 * down; P[7] = P[10] = 0.3 + 0.3 * down; P[5] = 0.45 * down;
    if (down > 0.6) {
      const p = smooth((t - 0.7) / 0.4) * (1 - smooth((t - SET - 0.25) / 0.35)), s = Math.sin(c.yaw), q = Math.cos(c.yaw);
      const arms = (lean) => { let miss = 0; P[0] = lean;
        for (let k = 1; k > -2; k -= 2) { // the left hand is the one toward the nose when he kneels on its right
          S.toWorld(sc.index, side * (TRACK + (end < 0 ? 0.24 : 0.22)), LOW + 0.15, end * HUB - side * k * WEDGE.at, P3);
          miss = Math.max(miss, armTo(P, k, c.px, c.py, c.pz, c.yaw, c.scale, mix(c.px + s * 0.34 + q * k * 0.24, P3[0], p), mix(c.py + 0.60, P3[1], p), mix(c.pz + q * 0.34 - s * k * 0.24, P3[2], p), 0.4));
        } return miss; };
      let lean = P[0], miss = arms(lean); // bent no further than it helps the arms: over the wheel of the end that is up there is little room for his head
      while (miss > 0.01 && lean < 0.62 * down) { const m = arms(lean + 0.03); if (m > miss - 0.003) { arms(lean); break; } miss = m; lean += 0.03; }
    }
    K.castPose?.(c.h, P, 0.16); c.act = "WEDGE"; c.hold = -1;
    if (r.moving && !sc.caught && t > 0.75 && !r.driven) { sc.caught = 1; this._hold(sc); }
    if (t > SET && !sc.wedges[0].on) { this._lay(sc, 0, side, end); this._lay(sc, 1, side, end); }
    if (t < KNEEL) return true;
    sc.caught = 0; sc.waveT = WAVE; c.t = 0; this._safe(sc);
    return true;
  }
  /** A wedge ahead of (0) or behind (1) the wheel at one end of one side: from now on it lies where it is, whatever the car does. */
  _lay(sc, n, side, end) {
    const w = sc.wedges[n], way = n & 1 ? -1 : 1, s = Math.sin(sc.yaw), c = Math.cos(sc.yaw);
    w.on = 1; w.x = side * TRACK; w.z = end * HUB + way * WEDGE.at; w.way = way; w.yaw = sc.yaw; w.px = sc.pos.x + c * w.x + s * w.z; w.pz = sc.pos.z - s * w.x + c * w.z;
    // On whatever is drawn there, a kerb as well: as high as its four corners allow, and turned to their slope
    const rd = this.rd, at = (a, b) => { const x = w.px + c * a + s * b, z = w.pz - s * a + c * b, y = rd.floorAt?.(x, z) ?? rd.ground(x, z); return Number.isFinite(y) ? y : sc.gy; };
    const a = WEDGE.w / 2, b = WEDGE.l / 2, p = at(a, b), q = at(-a, b), r = at(a, -b), t = at(-a, -b), roll = Math.atan2(p + r - q - t, 4 * a), pitch = Math.atan2(r + t - p - q, 4 * b);
    w.y = (p + q + r + t) / 4; w.q ??= new rd.T.Quaternion(); this.v.set(pitch, 0, roll); const g = Math.min(0.5, this.v.length()); w.q.identity(); if (g > 1e-3) w.q.setFromAxisAngle(this.v.normalize(), g); w.q.premultiply(this.e.setFromAxisAngle(this.up, w.yaw)); if (way < 0) w.q.multiply(this.e.setFromAxisAngle(this.up, Math.PI));
  }
  /** Palm out, arm up: stay where you are. */
  _halt(c) {
    const P = c.P, t = this.rd.time, load = c.prop === "EXTINGUISHER" || c.prop === "BAG", a = load ? 5 : 8; P.fill(0); P[7] = P[10] = 0.24; P[a] = 2.35 + 0.05 * Math.sin(t * 1.3 + c.id); P[a + 1] = 0.16; P[a + 2] = 0.22; P[3] = 0.04; if (load) { P[9] = 0.10; P[10] = 0.12; }
    this.rd.cast.castPose?.(c.h, P, 0.3); c.act = "HALT"; c.hold = -1; c.kind = "stand";
  }
  /** Come in: the whole arm, from outside to the chest, twice. */
  _wave(c, sc) {
    const P = c.P, u = (WAVE - sc.waveT) / WAVE, k = smooth(u * 4) * (1 - smooth((u - 0.86) / 0.14)), b = 0.5 - 0.5 * Math.cos(u * Math.PI * 4.4);
    P.fill(0); P[5] = 0.05; P[7] = 0.25; P[8] = (1.75 - 0.25 * b) * k; P[9] = (0.75 - 0.6 * b) * k; P[10] = 0.25 + (0.25 + 1.6 * b) * k; P[19] = 0.4 * k; P[2] = -0.12 * k;
    let q = null; for (const o of this.rd.crew) if (o !== c && o.scene === sc && o.phase === C_WORK && (!q || (o.px - c.px) ** 2 + (o.pz - c.pz) ** 2 < (q.px - c.px) ** 2 + (q.pz - c.pz) ** 2)) q = o;
    if (q) { c.goal = Math.atan2(q.px - c.px, q.pz - c.pz); this.rd._look(c, 1, q.px, q.py + 1.5, q.pz); }
    this.rd.cast.castPose?.(c.h, P, 0.12); c.act = "WAVE_IN"; c.hold = -1;
  }

  // ---------------------------------------------------------------- the wedges
  draw() {
    const M = this.mesh, rd = this.rd; let n = 0;
    const put = (x, y, z, q) => { this.v.set(x, y, z); M.setMatrixAt(n++, this.m.compose(this.v, q, this.one)); };
    for (const sc of rd.scenes) {
      if (!sc.on || !sc.hasCar || sc.removed) continue;
      if (sc.deckWedges) { for (const w of sc.wedges) if (w.on) { this.v.set(w.x, LOW, w.z).applyQuaternion(sc.Q).add(sc.P); this.v.y += sc.byPlayer ? 0 : 0.30; const { x, y, z } = this.v; put(x, y, z, this.q.copy(sc.Q).multiply(this.e.setFromAxisAngle(this.up, w.way > 0 ? 0 : Math.PI))); } continue; }
      for (const w of sc.wedges) if (w.on) put(w.px, w.y, w.pz, w.q);
      const f = sc.jobs[sc.checker]; // the ones that are not laid yet he carries by their ropes
      if (f && f.phase === C_WORK && !sc.safe && (f.task === T_CHECK || f.task === T_WEDGE)) for (let k = 0, i = 0; k < 2; k++) if (!sc.wedges[k].on && rd.cast.castHand?.(f.h, k ? "L" : "R", hand)) { const yaw = f.yaw + (i++ ? 0.3 : -0.2); put(hand[9], hand[10] - WEDGE.h - 0.06, hand[11], this.q.setFromAxisAngle(this.up, yaw)); }
    }
    M.count = n; M.visible = n > 0; if (n) M.instanceMatrix.needsUpdate = true;
  }
}
export const _limits = { MIN, SIDE, NEAR, LOOK, KNEEL, WAVE };
