/**
 * medical-room.js — nobody in the medical scenes passes through the car, the driver or anybody else.
 *
 *   const room = new BodyRoom(stage)        stage: MedicalStage of rescue-medical.js
 *   room.settle(people)                     at a cut: everybody finds a place and a way for his arms at once
 *   room.step(people, dt)                   every frame, after the poses and before they are written out
 *
 * The scenes say where somebody stands and what his hands hold. Here his body gives way where it would be inside something,
 * and each arm is a chain of shoulder, elbow and wrist that slides round what is in its way while the wrist is drawn to where
 * it belongs. The chain starts from where it was in the last frame, so an arm that went over the halo stays over it.
 * Everything is in the axes of the scene (mirrored for a driver who leaves to the right); nothing is allocated after the start.
 */
import { armFrom, armTo, bodyCapsules, BODY, carPieces, inCockpit, nearCar } from "./crew-space.js";

const CAPS = 16, U = BODY.UARM, F = BODY.FARM, BODY_CAPS = [0, 1, 2, 3, 10, 11, 12, 13, 14, 15], CORE = [0, 1, 2, 3, 4, 7, 10, 11, 12, 13, 14, 15];
const GAP = 0.012;                      // everything keeps so far off [m]
const KNEE = 0.035, BY_SILL = 0.09, TOE_TURN = 0.066;    // a planted foot beside the sill bends the knee farther
const ARM_SWEEP = 0.06;                 // anticipate the elbow swinging up as the driver stands
const R_UP = 0.050, R_FORE = 0.037, R_HAND = 0.022, TWISTS = [0.35, 0.9, 1.4, 0, -0.4];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (6 * t - 15) + 10));

class Arm { constructor() { this.fn = null; this.e = new Float64Array(3); this.h = new Float64Array(3); this.bent = false; this.left = 0; this.last = new Float64Array(6); this.k = 1; } }

const _n = new Float64Array(8), _p = new Float64Array(3), _q = new Float64Array(3), _g = new Float64Array(5);
/** Nearest points of two segments: _g = share on the first, share on the second, distance; _q = from the second to the first. */
function segments(ax, ay, az, bx, by, bz, B, o) {
  const cx = B[o], cy = B[o + 1], cz = B[o + 2], ux = bx - ax, uy = by - ay, uz = bz - az, vx = B[o + 3] - cx, vy = B[o + 4] - cy, vz = B[o + 5] - cz, rx = ax - cx, ry = ay - cy, rz = az - cz;
  const A = ux * ux + uy * uy + uz * uz, E = vx * vx + vy * vy + vz * vz, f = vx * rx + vy * ry + vz * rz; let s = 0, t = 0;
  if (A > 1e-9 && E > 1e-9) {
    const c = ux * rx + uy * ry + uz * rz, b = ux * vx + uy * vy + uz * vz, d = A * E - b * b;
    s = d > 1e-12 ? clamp((b * f - c * E) / d, 0, 1) : 0; t = (b * s + f) / E;
    if (t < 0) { t = 0; s = clamp(-c / A, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / A, 0, 1); }
  } else if (A > 1e-9) s = clamp(-(ux * rx + uy * ry + uz * rz) / A, 0, 1); else if (E > 1e-9) t = clamp(f / E, 0, 1);
  _q[0] = rx + ux * s - vx * t; _q[1] = ry + uy * s - vy * t; _q[2] = rz + uz * s - vz * t;
  _g[0] = s; _g[1] = t; _g[2] = Math.sqrt(_q[0] * _q[0] + _q[1] * _q[1] + _q[2] * _q[2]);
}

export class BodyRoom {
  constructor(stage) {
    this.S = stage; this.on = true;
    this.C = Array.from({ length: 13 }, () => new Float64Array(CAPS * 7)); this.arms = Array.from({ length: 13 }, () => [new Arm(), new Arm()]);
    this.him = new Float64Array(CAPS * 7); this.nHim = 0;
    this.M = new Float64Array(12); this.near = Array.from({ length: 13 }, () => new Int16Array(40)); this.nNear = new Int16Array(13); this.flags = 0; this.car = false;
    this.O2 = new Float64Array(2); this.van = null; this._tail = { x: 1, y: 2.6, z: -3, lean: 0, open: false }; this._h0 = 0; this.list = []; this.S3 = new Float64Array(3); this.E = new Float64Array(3); this.H = new Float64Array(3); this.T = new Float64Array(3); this.bE = new Float64Array(3); this.bH = new Float64Array(3);
  }

  // ---- what is where
  _look(people) {
    const S = this.S, sc = S.sc, R = S.rescue, W = R.space.wrecks[sc.index], M = this.M, w = S._look3 ??= new Float64Array(3), c = S._look4 ??= new Float64Array(3);
    this.car = !!W?.on; this.flags = W?.flags ?? 0;
    if (this.car) for (let k = 0; k < 4; k++) { S.world(k === 1 ? 1 : 0, k === 2 ? 1 : 0, k === 3 ? 1 : 0, w); R.space.toCar(sc.index, w[0], w[1], w[2], c); for (let a = 0; a < 3; a++) M[(k + 3) % 4 * 3 + a] = k ? c[a] - M[9 + a] : c[a]; }
    const v = S.van, T = this._tail; this.van = v?.spec && Math.hypot(S.at.ox - v.x, S.at.oz - v.z) < 0.05 ? T : null; if (this.van) { T.x = v.spec.W / 2; T.y = v.spec.H ?? 2.6; T.open = v.doors[2] > 0.4;
      const m = v.body.elements, h = -v.spec.L / 2; for (let k = 0; k < 2; k++) { const y = k * 1.5; w[0] = m[4] * y + m[8] * h + m[12]; w[1] = m[5] * y + m[9] * h + m[13]; w[2] = m[6] * y + m[10] * h + m[14]; S.local(w, c); if (k) T.lean = (c[2] - T.z) / Math.max(0.5, c[1] - this._h0); else { T.z = c[2]; this._h0 = c[1]; } } T.z -= T.lean * this._h0; } // it stands on a slope: its tail leans
    this.nHim = 0;
    if (!S.hidden && S.m) {
      this.nHim = R.drivers.capsules(sc.index, this.him);
      for (let i = 0; i < this.nHim; i++) for (let e = 0; e < 6; e += 3) { const o = i * 7 + e; _p[0] = this.him[o]; _p[1] = this.him[o + 1]; _p[2] = this.him[o + 2]; S.local(_p, _q); this.him[o] = _q[0]; this.him[o + 1] = _q[1]; this.him[o + 2] = _q[2]; }
    }
    const L = this.list; L.length = 0; for (const p of people) if (!p.shown) p.tight = false;
    for (const p of people) if (p.actor && p.used && p.shown) { L.push(p); this._caps(p); this._reachOf(p); }
  }
  _caps(p) { bodyCapsules(p.P, p.x, p.y, p.z, p.yaw, p.scale, this.C[p.id], p.balance); }
  _tight(p) { // is anything within reach that a foot or an arm could get into?
    if (this.nNear[p.id]) return true; if (this.nHim && Math.hypot(p.x - this.him[0], p.z - this.him[2]) < 1.5) return true;
    for (const b of this.list) if (b !== p && Math.hypot(b.x - p.x, b.z - p.z) < 1.0) return true;
    return false;
  }
  _reachOf(p) { // the pieces of the car somebody could touch at all
    const C = this.C[p.id], M = this.M, x = (C[7] + C[10]) / 2, y = (C[8] + C[11]) / 2 - 0.25, z = (C[9] + C[12]) / 2;
    this.nNear[p.id] = this.car ? carPieces(M[0] * x + M[3] * y + M[6] * z + M[9], M[1] * x + M[4] * y + M[7] * z + M[10], M[2] * x + M[5] * y + M[8] * z + M[11], 1.15, this.flags, this.near[p.id]) : 0;
  }
  /** Distance to the car, its normal turned into the scene in _n[3..5]. free: an arm, which may be in the cockpit. */
  _toCar(p, x, y, z, free) {
    const n = this.nNear[p.id]; if (!n) return 9;
    const M = this.M, cx = M[0] * x + M[3] * y + M[6] * z + M[9], cy = M[1] * x + M[4] * y + M[7] * z + M[10], cz = M[2] * x + M[5] * y + M[8] * z + M[11];
    if (free && inCockpit(cx, cy, cz)) return 9;
    const d = nearCar(cx, cy, cz, this.flags, _n, this.near[p.id], n), a = _n[3], b = _n[4], c = _n[5];
    _n[3] = M[0] * a + M[1] * b + M[2] * c; _n[4] = M[3] * a + M[4] * b + M[5] * c; _n[5] = M[6] * a + M[7] * b + M[8] * c;
    return d;
  }

  // ---- bodies
  _shift(p, dx, dz) { p.x += dx; p.z += dz; const C = this.C[p.id]; for (let i = 0; i < CAPS; i++) { const o = i * 7; C[o] += dx; C[o + 3] += dx; C[o + 2] += dz; C[o + 5] += dz; } }
  /** Somebody on the car: how far he is in it, or over it when he has just been put there. Up is more. */
  _onto(p, down) {
    const C = this.C[p.id]; let up = 0, gap = 9;
    for (let k = 3; k < 16; k++) {
      if (k > 3 && k < 10) continue; const o = k * 7, flat = (k === 12 || k === 15) && Math.abs(C[o - 6] - C[o - 3]) < 0.2; // the foot of a shin that lies on the ground is stretched out behind it
      for (let i = 0; i < (flat ? 1 : 4); i++) {
        const u = i / 3, d = C[o + 6] + 0.004 - this._toCar(p, C[o] + (C[o + 3] - C[o]) * u, C[o + 1] + (C[o + 4] - C[o + 1]) * u, C[o + 2] + (C[o + 5] - C[o + 2]) * u, false);
        if (d > 0 && _n[4] > 0.6) up = Math.max(up, d / _n[4]); gap = Math.min(gap, -d); // only what lies under him lifts him
      }
    }
    return up > 0 ? up : down && gap < 0.4 ? -gap : 0;
  }
  _raise(p, h) { if (h > 0 && p.up > 0.95) return; p.y += h; p.up += h; const C = this.C[p.id]; for (let i = 0; i < CAPS; i++) { C[i * 7 + 1] += h; C[i * 7 + 4] += h; } }
  /** One look at what somebody's body is in; the way out goes to _p, its length is returned. */
  _pressed(p) {
    const C = this.C[p.id]; let worst = 0, wx = 0, wz = 0;
    if (this.nNear[p.id] && !p.up) { // out of the car means over its nearest side
      const M = this.M, y = p.y + 0.5, X = M[0] * p.x + M[3] * y + M[6] * p.z + M[9], Z = M[2] * p.x + M[5] * y + M[8] * p.z + M[11], i = Math.abs(X) / 0.95 > Math.abs(Z) / 2.3 ? 0 : 2, g = (i ? Z : X) < 0 ? -1 : 1, l = Math.hypot(M[i], M[6 + i]) || 1;
      this.O2[0] = g * M[i] / l; this.O2[1] = g * M[6 + i] / l;
    }
    if (this.nNear[p.id] && !p.up) for (const k of BODY_CAPS) {
      // Leave room for the front of the boot to turn as the helper
      // changes from leaning over the hoop to stepping back with the driver.
      const foot = k === 12 || k === 15;
      const extra = k <= 9 ? 0 : foot ? (p.besideSill ? TOE_TURN : 0) : (p.besideSill ? BY_SILL : KNEE);
      const o = k * 7, r = C[o + 6] + GAP + extra, m = k > 9 ? 4 : 2;
      for (let i = 0; i < m; i++) {
        const u = i / (m - 1), d = r - this._toCar(p, C[o] + (C[o + 3] - C[o]) * u, C[o + 1] + (C[o + 4] - C[o + 1]) * u, C[o + 2] + (C[o + 5] - C[o + 2]) * u, false);
        if (d <= worst) continue;
        const ox = this.O2[0], oz = this.O2[1], h = Math.hypot(_n[3], _n[5]);
        worst = d; if (h > 0.4 && _n[3] * ox + _n[5] * oz > 0.2) { wx = _n[3] / h; wz = _n[5] / h; } else { wx = ox; wz = oz; }
      }
    }
    if (this.van && !p.up) for (const k of CORE) { // the tail of the vehicle he is loaded into
      const o = k * 7; for (let e = 0; e < 6; e += 3) { const x = C[o + e], z = C[o + e + 2]; const tail = this.van.z + this.van.lean * C[o + e + 1]; if (z > tail || Math.abs(x) > this.van.x + 0.1) continue; const d = z + C[o + 6] + GAP - (tail - (this.van.open && Math.abs(x) < 0.8 && C[o + e + 1] > 0.75 ? 9 : 0)); if (d > worst && d < 1) { worst = d; wx = 0; wz = -1; } }
    }
    if (this.nHim) for (const k of CORE) for (let j = 0; j < this.nHim; j++) {
      // A helper can support a forearm. A rising shoulder needs room
      // beside the helper's chest as well as the helper's face.
      const i = j < 4 ? -1 : (j - 4) % 6;
      if (i === 1 || i === 2 || (i === 0 && k && (!p.supportsShoulder || k > 3))) continue;
      const o = k * 7, r = C[o + 6] + this.him[j * 7 + 6] + (i === 0 && p.supportsShoulder ? ARM_SWEEP : 0); segments(C[o], C[o + 1], C[o + 2], C[o + 3], C[o + 4], C[o + 5], this.him, j * 7);
      const d = r - _g[2]; if (d <= worst) continue;
      const h = Math.hypot(_q[0], _q[2]), hx = this.him[0], hz = this.him[2], fx = p.x - hx, fz = p.z - hz, l = Math.hypot(fx, fz) || 1; // out of his way: away from his hips
      worst = d; if (h > 0.03 && _q[0] * fx + _q[2] * fz > 0) { wx = _q[0] / h; wz = _q[2] / h; } else { wx = fx / l; wz = fz / l; }
    }
    for (const b of this.list) {
      if (b === p || Math.hypot(b.x - p.x, b.z - p.z) > 1.3) continue; const B = this.C[b.id];
      // The line of pushers needs room to load the outside arm as one
      // shoulder drops. Keep that room while returning to the stance too.
      const shoulderRoom = p.bracing && b.bracing ? 0.02 : 0;
      for (const k of CORE) for (const j of CORE) {
        const o = k * 7; segments(C[o], C[o + 1], C[o + 2], C[o + 3], C[o + 4], C[o + 5], B, j * 7);
        const d = (C[o + 6] + B[j * 7 + 6] + shoulderRoom - _g[2]) * (b.up || b.onCar ? 1 : 0.6); if (d <= worst) continue;
        const h = Math.hypot(_q[0], _q[2]), fx = p.x - b.x, fz = p.z - b.z, l = Math.hypot(fx, fz) || 1;
        worst = d; if (h > 0.03) { wx = _q[0] / h; wz = _q[2] / h; } else { wx = fx / l; wz = fz / l; }
      }
    }
    _p[0] = wx; _p[2] = wz; return worst;
  }
  _bodies(rounds, most, firm) {
    for (const p of this.list) p.pushed = 0;
    for (let n = 0; n < rounds; n++) {
      let any = false;
      for (const p of this.list) {
        if (p.up && this.nNear[p.id]) { const h = this._onto(p, firm); if (Math.abs(h) > 0.003) { this._raise(p, clamp(h, -0.08, firm ? 0.12 : 0.01)); any = true; } }
        const d = this._pressed(p); if (d < 0.002) continue;
        const v = Math.min(d + 0.003, most - p.pushed); if (v <= 0) continue;
        const dx = _p[0] * v, dz = _p[2] * v; if (firm && !this.S.stands(p.x + dx, p.z + dz, 0.2)) continue;
        this._shift(p, dx, dz); p.offX += dx; p.offZ += dz; p.pushed += v; any = true;
      }
      if (!any) return;
    }
  }

  /** Whoever was pushed aside goes back to his place as soon as there is room: his hands are wanted there. */
  _return(p, dt) {
    if (p.wayN) { p.offX = p.offZ = 0; return; } // he walks to a place of his own
    const l = Math.hypot(p.offX, p.offZ); if (l < 1e-3) return;
    const s = Math.min(1, 0.3 * dt / l), dx = -p.offX * s, dz = -p.offZ * s; this._shift(p, dx, dz);
    if (this._pressed(p) >= 0.002) this._shift(p, -dx, -dz); else { p.offX += dx; p.offZ += dz; }
  }

  // ---- arms
  /** Everything in the way of one arm pushes it; returns how deep it still was. k: 0 upper arm, 1 forearm with the hand. */
  _way(p, i, k, A, B, r, wa, wb) {
    let deep = 0; const m = 5, C = this.C;
    const count = k ? 9 : m;
    // The drawn fingertip is 18 mm off the forearm axis. A fixed grip
    // while pushing has less sweep than a free hand reaching past the halo.
    const hand = R_HAND + (p.bracing && !p.back ? 0.006 : 0.018);
    if (this.nNear[p.id]) for (let j = k ? 0 : 1; j < count; j++) {
      // A narrow board can slip between the wrist and fingertip samples.
      const u = k ? 0.25 + 0.1225 * j : j / (m - 1);
      const q = k && u > 0.88 ? hand : r, x = A[0] + (B[0] - A[0]) * u, y = A[1] + (B[1] - A[1]) * u, z = A[2] + (B[2] - A[2]) * u, d = q + GAP - this._toCar(p, x, y, z, true);
      if (d > 0) { deep = Math.max(deep, d - GAP); this._push(A, B, u, d, _n[3], _n[4], _n[5], wa, wb); }
    }
    if (this.van && !p.up) for (let j = 1; j < m; j++) {
      const u = k ? 0.25 + 0.245 * j : j / (m - 1), q = k && u > 0.88 ? R_HAND : r, x = A[0] + (B[0] - A[0]) * u, y = A[1] + (B[1] - A[1]) * u, z = A[2] + (B[2] - A[2]) * u, d = z + q + GAP + (this.van.open ? 0 : 0.04) - this.van.z - this.van.lean * y;
      if (d > 0 && d < 0.8 && Math.abs(x) < this.van.x + 0.02 && y < this.van.y && !(this.van.open && Math.abs(x) < 0.82 && y > 0.7)) { deep = Math.max(deep, d - GAP); this._push(A, B, u, d, 0, 0, -1, wa, wb); }
    }
    // A hand cradling the head needs room to turn as the chin comes
    // up. Keep the straight palm target outside a conservative inner
    // sphere, before rotating the glove to follow the curved shell.
    if (k && this.shell) {
      const x = B[0] - this.shell[0], y = B[1] - this.shell[1], z = B[2] - this.shell[2];
      const length = Math.hypot(x, y, z) || 1e-6;
      if (length < 0.149) {
        const d = 0.149 - length;
        deep = Math.max(deep, d);
        this._push(A, B, 1, d, x / length, y / length, z / length, wa, wb);
      }
    }
    const tx = k ? A[0] + (B[0] - A[0]) * 1.23 : B[0], ty = k ? A[1] + (B[1] - A[1]) * 1.23 : B[1], tz = k ? A[2] + (B[2] - A[2]) * 1.23 : B[2], long = k ? 1.23 : 1;
    if (this.nHim && !k) for (let j = 0; j < this.nHim; j++) { segments(A[0], A[1], A[2], tx, ty, tz, this.him, j * 7); const d = r + this.him[j * 7 + 6] - _g[2]; if (d > 0) { deep = Math.max(deep, d); this._push(A, B, _g[0], d, _q[0] / (_g[2] || 1), _q[1] / (_g[2] || 1), _q[2] / (_g[2] || 1), wa, wb); } }
    for (const b of this.list) {
      if (b === p) continue; const O = C[b.id]; if (Math.abs(b.x - p.x) + Math.abs(b.z - p.z) > 2.2) continue;
      for (let j = 0; j < CAPS; j++) { segments(A[0], A[1], A[2], tx, ty, tz, O, j * 7); const d = r + O[j * 7 + 6] - _g[2]; if (d > 0) { deep = Math.max(deep, d); const l = _g[2] || 1; this._push(A, B, _g[0] * long, d, _q[0] / l, _q[1] / l, _q[2] / l, wa, wb); } }
    }
    // A reach over the cockpit can put the elbow through the wearer's
    // own helmet. Check both segments, including the inside of the bend.
    const O = C[p.id];
    if (!this.grip) {
      segments(A[0], A[1], A[2], B[0], B[1], B[2], O, 0);
      const helmet = r + O[6] - _g[2];
      if (helmet > 0) {
        const l = _g[2] || 1;
        // Once a hand has a hold, swing the forearm round it. Sliding
        // both ends would pull the glove off the bar beside the head.
        const h = p.hands[i];
        const moveHand = k && h.on && h.t >= 1 && h.shape === "GRIP" ? 0 : wb;
        this._push(A, B, _g[0], helmet, _q[0] / l, _q[1] / l, _q[2] / l, wa, moveHand);
      }
    }
    // His own chest and belly.
    for (let j = 1; j < 3; j++) { segments(k ? A[0] : B[0], k ? A[1] : B[1], k ? A[2] : B[2], B[0], B[1], B[2], O, j * 7); const d = r + 0.07 * p.scale - _g[2]; if (d > 0) { const l = _g[2] || 1; this._push(A, B, k ? _g[0] : 1, d, _q[0] / l, _q[1] / l, _q[2] / l, wa, wb); } }
    return deep;
  }
  _push(A, B, u, d, nx, ny, nz, wa, wb) {
    const a = (1 - Math.min(u, 1)) * wa, b = u * wb, k = a * (1 - Math.min(u, 1)) + b * u; if (k < 1e-4) return;
    const s = Math.min(d / k, 0.25); A[0] += nx * s * a; A[1] += ny * s * a; A[2] += nz * s * a; B[0] += nx * s * b; B[1] += ny * s * b; B[2] += nz * s * b;
  }
  _length(A, B, l, wa, wb) {
    const dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2], d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6, k = (d - l) / d / (wa + wb);
    A[0] += dx * k * wa; A[1] += dy * k * wa; A[2] += dz * k * wa; B[0] -= dx * k * wb; B[1] -= dy * k * wb; B[2] -= dz * k * wb;
  }
  /** The chain finds its place. E, H: where elbow and wrist start and end; e0: where the elbow would like to be, pull: how strongly both are drawn there. Returns what is left in the way. */
  _chain(p, i, rounds, e0, T, pull = 1) {
    const S = this.S3, E = this.E, H = this.H, s = p.scale; let deep = 0;
    for (let n = 0; n < rounds; n++) {
      const last = n >= rounds - 2, k = last ? 0 : 0.45 * pull, q = last ? 0 : 0.12 * pull;
      for (let a = 0; a < 3; a++) { H[a] += (T[a] - H[a]) * k; E[a] += (e0[a] - E[a]) * q; }
      this._length(S, E, U * s, 0, 1); this._length(E, H, F * s, 0.5, 0.5); this._length(S, E, U * s, 0, 1);
      // A hand cannot fold all the way back onto its own shoulder.
      // Keep the same minimum reach as armTo while finding a way round.
      if (!this.grip && (H[0] - S[0]) ** 2 + (H[1] - S[1]) ** 2 + (H[2] - S[2]) ** 2 < (0.16 * s) ** 2)
        this._length(S, H, 0.16 * s, 0, 1);
      const d0 = this._way(p, i, 0, S, E, R_UP * s, 0, 1), d1 = this._way(p, i, 1, E, H, R_FORE * s, 0.6, 1); deep = Math.max(d0, d1);
      this._length(S, E, U * s, 0, 1); this._length(E, H, F * s, 0.25, 0.75);
    }
    this._length(S, E, U * s, 0, 1); this._length(E, H, F * s, 0, 1);
    return deep;
  }
  _put(p, i) { // the arm as it is now goes into the capsules others are measured against
    const C = this.C[p.id], S = this.S3, E = this.E, H = this.H, o = (4 + i * 3) * 7, f = 1.23;
    for (let a = 0; a < 3; a++) { C[o + a] = S[a]; C[o + 3 + a] = E[a]; C[o + 7 + a] = E[a]; C[o + 10 + a] = E[a] + (H[a] - E[a]) * 0.79; C[o + 14 + a] = E[a] + (H[a] - E[a]) * 0.9; C[o + 17 + a] = E[a] + (H[a] - E[a]) * f; }
  }
  // The collision solver follows the shoulder. A glove supporting the driver
  // must also have a continuous path in the frame of the car, even as the
  // medic leans over or takes their weight off the rail.
  _guide(p, prev, dt) {
    const S = this.S3, E = this.E, H = this.H;
    const dx = H[0] - prev[0], dy = H[1] - prev[1], dz = H[2] - prev[2];
    const step = (p.role === "MEDIC" ? 1.64 : 2.72) * dt;
    const distance = Math.hypot(dx, dy, dz);
    if (distance <= step) return;
    const k = step / distance;
    // Keep the elbow in its chosen plane. On the line from shoulder to
    // wrist the projection of the upper arm follows the law of cosines.
    const x = prev[0] + dx * k - S[0], y = prev[1] + dy * k - S[1], z = prev[2] + dz * k - S[2];
    const length = Math.hypot(x, y, z);
    if (length < 1e-6) return;
    const ax = x / length, ay = y / length, az = z / length;
    const ex = E[0] - S[0], ey = E[1] - S[1], ez = E[2] - S[2], t = ex * ax + ey * ay + ez * az;
    const bx = ex - ax * t, by = ey - ay * t, bz = ez - az * t;
    const norm = Math.hypot(bx, by, bz);
    if (norm < 1e-6) return;
    const u = U * p.scale, f = F * p.scale, reach = clamp(length, 0.16 * p.scale, u + f - 0.002);
    const along = (u * u - f * f + reach * reach) / (2 * reach);
    const height = Math.sqrt(Math.max(0, u * u - along * along)) / norm;
    E[0] = S[0] + ax * along + bx * height;
    E[1] = S[1] + ay * along + by * height;
    E[2] = S[2] + az * along + bz * height;
    H[0] = S[0] + ax * reach;
    H[1] = S[1] + ay * reach;
    H[2] = S[2] + az * reach;
  }
  _arm(p, i, cut, dt = 0) {
    // Hold the helmet steady while its bearers are reaching over the
    // cockpit. The other arms need full freedom to clear the halo.
    const carrying = this.S.shot?.steadyHands;
    const steady = carrying && (p.role === "MEDIC" || !this.S.shot.front);
    this.shell = steady ? this.S.helmetCenter(p.hands[i]) : null;
    const C = this.C[p.id], o = (4 + i * 3) * 7, A = this.arms[p.id][i], h = p.hands[i], S = this.S3, E = this.E, H = this.H, T = this.T, s = p.scale, e0 = this._e0 ??= new Float64Array(3);
    // These wrists already have a guided path. Preserve the hold as the
    // bearers get up from the squat and the medic supports the helmet.
    this.grip = !!this.shell || p.liftingBed;
    const was = h.drawn;
    const high = cut || this.grip ? 0 : clamp((-Math.cos(was[0]) * Math.cos(was[1]) - 0.25) / 0.45, 0, 1);
    for (let a = 0; a < 3; a++) { S[a] = C[o + a]; e0[a] = C[o + 3 + a]; H[a] = e0[a] + (C[o + 10 + a] - C[o + 7 + a]) * F / 0.23; } // where the pose has them
    const k = h.on ? ease(h.t) : 0; for (let a = 0; a < 3; a++) T[a] = H[a] + (h.at[a] - H[a]) * k;
    if (cut) {
      let best = Infinity; const e = this._e1 ??= new Float64Array(3), g = this._h1 ??= new Float64Array(3); for (let a = 0; a < 3; a++) { e[a] = e0[a]; g[a] = H[a]; }
      for (let n = 0; n < (h.on ? TWISTS.length : 1); n++) {
        for (let a = 0; a < 3; a++) { E[a] = e[a]; H[a] = g[a]; }
        if (n) { // the elbow somewhere else round the line from shoulder to wrist
          const lx = T[0] - S[0], ly = T[1] - S[1], lz = T[2] - S[2], l = Math.hypot(lx, ly, lz) || 1, w = (TWISTS[n] - 0.35) * (i ? -1 : 1) * 1.6, m = ((e[0] - S[0]) * lx + (e[1] - S[1]) * ly + (e[2] - S[2]) * lz) / (l * l);
          const ax = e[0] - S[0] - lx * m, ay = e[1] - S[1] - ly * m, az = e[2] - S[2] - lz * m, c = Math.cos(w), t = Math.sin(w) / l;
          E[0] = S[0] + lx * m + ax * c + (ly * az - lz * ay) * t; E[1] = S[1] + ly * m + ay * c + (lz * ax - lx * az) * t; E[2] = S[2] + lz * m + az * c + (lx * ay - ly * ax) * t; for (let a = 0; a < 3; a++) H[a] = T[a];
        }
        for (let a = 0; a < 3; a++) this.bE[a] = E[a]; // it likes to stay where this try has put it
        const d = this._chain(p, i, 22, n ? Float64Array.from(this.bE) : e0, T), miss = h.on ? Math.hypot(H[0] - T[0], H[1] - T[1], H[2] - T[2]) : 0, c = d * 4 + miss + n * 0.004;
        if (c < best) { best = c; for (let a = 0; a < 3; a++) { this.bE[a] = E[a]; this.bH[a] = H[a]; } A.left = d; (A.keep ??= new Float64Array(3)).set(this.bE); }
        if (best < 0.006) break;
      }
      for (let a = 0; a < 3; a++) { E[a] = A.keep[a]; } H.set(this._kh ??= new Float64Array(3)); H.set(this.bH);
      A.bent = Math.hypot(E[0] - e[0], E[1] - e[1], E[2] - e[2]) > 0.004 || Math.hypot(H[0] - g[0], H[1] - g[1], H[2] - g[2]) > 0.004;
    } else {
      // Keep the previous chain while a bearer changes holds. Switching
      // back to the free pose mid-reach can skip the last part of the arc.
      if (!carrying && !p.bracing && !A.bent && !p.pushed && !(h.on && high)) { // free as it is?
        for (let a = 0; a < 3; a++) E[a] = e0[a];
        const x = this._pre ??= new Float64Array(6); for (let a = 0; a < 3; a++) { x[a] = E[a]; x[3 + a] = H[a]; }
        const d = Math.max(this._way(p, i, 0, S, E, R_UP * s, 0, 1), this._way(p, i, 1, E, H, R_FORE * s, 0.6, 1)), moved = Math.abs(E[0] - x[0]) + Math.abs(E[1] - x[1]) + Math.abs(E[2] - x[2]) + Math.abs(H[0] - x[3]) + Math.abs(H[1] - x[4]) + Math.abs(H[2] - x[5]);
        if (d <= 0 && moved < 1e-6) { for (let a = 0; a < 3; a++) { A.e[a] = E[a] - S[a]; A.h[a] = H[a] - S[a]; } A.left = 0; return; }
      }
      for (let a = 0; a < 3; a++) { E[a] = S[a] + A.e[a]; H[a] = S[a] + A.h[a]; }
      A.left = this._chain(p, i, 7, e0, T, A.k);
      // Between two bodies the chain can find one way out after the other. An arm that is sent back and forth is drawn to its goal less, so it stays on its side, and takes smaller steps; none moves faster than an arm does
      const D = this._d ??= new Float64Array(6), L = A.last; let back = 0;
      for (let a = 0; a < 3; a++) { D[a] = E[a] - S[a] - A.e[a]; D[3 + a] = H[a] - S[a] - A.h[a]; }
      for (let a = 0; a < 6; a++) { back += D[a] * L[a]; L[a] = D[a]; }
      if (A.fn !== h.fn) { A.fn = h.fn; A.k = 1; } // a new order: he sets out with all he has
      A.k = back < -4e-5 ? Math.max(0.06, A.k * 0.6) : Math.min(1, A.k * (1 + 3 * dt));
      const far = Math.max(Math.hypot(D[0], D[1], D[2]), Math.hypot(D[3], D[4], D[5])), k1 = Math.min(Math.sqrt(A.k), far > 1e-6 ? (p.bracing ? 2.4 : 3) * this.dt / far : 1);
      if (k1 < 1) {
        for (let a = 0; a < 3; a++) { E[a] = S[a] + A.e[a] + D[a] * k1; H[a] = S[a] + A.h[a] + D[3 + a] * k1; }
        this._length(S, E, U * s, 0, 1); this._length(E, H, F * s, 0, 1);
      }
      A.bent = Math.hypot(E[0] - e0[0], E[1] - e0[1], E[2] - e0[2]) > 0.006;
    }
    if (steady && !cut && A.grasp) this._guide(p, A.grasp, dt);
    if (steady || p.bracing || A.bent || p.pushed || h.on) {
      const side = i ? -1 : 1, a = i ? 8 : 5;
      armFrom(p.P, side, p.x, p.y, p.z, p.yaw, s, E[0], E[1], E[2], H[0], H[1], H[2]);
      if (!cut && !p.anew) {
        // Reaching over the cockpit can take an arm straight overhead.
        // Slow the last part of that swing near extension. While bent,
        // the arm still needs to follow the clear arc over the halo.
        let slow = false;
        if (high > 0) {
          const pitch = p.P[a] - was[0], rise = Math.atan2(Math.sin(pitch), Math.cos(pitch));
          const straight = clamp((0.75 - was[2]) / 0.40, 0, 1);
          const step = (10 - (3 + 4 * straight) * high) * dt;
          const sideward = p.P[a + 1] - was[1];
          const swing = Math.hypot(rise * Math.cos(was[1]), sideward);
          if (swing > step) {
            slow = true;
            p.P[a] = was[0] + rise * step / swing;
            p.P[a + 1] = was[1] + sideward * step / swing;
          }
        }
        // The wrist hardly moves as a straight elbow changes sides.
        // Track the actual turn even as the elbow bends again, and let
        // the next solve start from the arm the viewer has just seen.
        let turn = p.P[18 + i];
        if (this.grip) {
          // Keep the palm planted and move the elbow round the grip.
          const d = turn - was[3], angle = Math.atan2(Math.sin(d), Math.cos(d));
          // Keep the same limit as the elbow bends over the helmet.
          // Releasing it mid-turn can whip the fingers over the visor.
          if ((this.shell || p.P[a + 2] < 0.65) && Math.abs(angle) > 10 * dt) turn = was[3] + Math.sign(angle) * 10 * dt;
        } else turn = p.twist(i, dt);
        if (slow || turn !== p.P[18 + i]) {
          if (this.grip) armTo(p.P, side, p.x, p.y, p.z, p.yaw, s, H[0], H[1], H[2], turn);
          else p.P[18 + i] = turn;
          const pose = this._reached ??= new Float64Array(CAPS * 7);
          bodyCapsules(p.P, p.x, p.y, p.z, p.yaw, s, pose, p.balance);
          for (let j = 0; j < 3; j++) {
            E[j] = pose[o + 3 + j];
            H[j] = E[j] + (pose[o + 10 + j] - E[j]) * F / 0.23;
          }
        }
      }
      for (let c = 0; c < 3; c++) h.now[c] = p.P[a + c];
      h.now[3] = p.P[18 + i];
      // Hold the elbow turn that cleared the hoop and neighbouring
      // bearer at the cut. The torso can still follow the rising shoulder.
      if (cut && h.on && h.fn?.underHoop) h.twist = h.now[3];
    }
    for (let a = 0; a < 3; a++) { A.e[a] = E[a] - S[a]; A.h[a] = H[a] - S[a]; }
    if (steady) (A.grasp ??= new Float64Array(3)).set(H);
    this._put(p, i);
  }

  // The camera determines where the observers stand, after the crew
  // has settled. Move only the new arrival before the cut becomes visible.
  placeObserver(p, people) {
    if (!this.on || !this.S.sc || !p.shown) return;
    this._look(people);
    let room = 0.5; // same maximum correction as the initial crew placement
    for (let n = 0; n < 12 && room > 0; ++n) {
      const d = this._pressed(p);
      if (d < 0.002) break;
      const step = Math.min(room, d + 0.003);
      const x = p.x + _p[0] * step, z = p.z + _p[2] * step;
      if (!this.S.stands(x, z, 0.2)) break;
      p.x = x;
      p.z = z;
      p.y = this.S.ground(x, z) + p.up;
      this._caps(p);
      this._reachOf(p);
      room -= step;
    }
    p.tight = this._tight(p);
  }

  settle(people) {
    if (!this.on || !this.S.sc) return;
    this._look(people); this._bodies(40, 0.5, true);
    for (const p of this.list) { p.offX = p.offZ = 0; for (const A of this.arms[p.id]) { A.k = 1; A.last.fill(0); } }
    for (const p of this.list) { this._reachOf(p); p.tight = this._tight(p); if (p.shut || !p.up && !this._fits(p)) p.shown = false; } // no room at all between the car and a wall: nobody there
    this.list = this.list.filter((p) => p.shown);
    for (let n = 0; n < 2; n++) for (const p of this.list) for (let i = 0; i < 2; i++) this._arm(p, i, true);
  }
  /** Room for him where he is, and for his feet where he leans over something. */
  _fits(p) {
    const P = p.P, f = P[11] < 0 && P[13] < 0 && P[12] < 0.5 ? 0.24 * p.scale : 0;
    return this.S.stands(p.x, p.z, 0.20) && (!f || this.S.stands(p.x - Math.sin(p.yaw) * f, p.z - Math.cos(p.yaw) * f, 0.10) && this.S.stands(p.x + Math.sin(p.yaw) * 0.35, p.z + Math.cos(p.yaw) * 0.35, 0.22));
  }
  step(people, dt) {
    if (!this.on || !this.S.sc) return;
    this.dt = dt; this._look(people); for (const p of this.list) this._return(p, dt);
    this._bodies(2, 0.6 * dt, false);
    for (const p of this.list) if (!p.tight) p.tight = this._tight(p);
    for (const p of this.list) for (let i = 0; i < 2; i++) this._arm(p, i, false, dt);
  }
}
