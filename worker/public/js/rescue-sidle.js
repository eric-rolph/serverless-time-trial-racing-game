/**
 * rescue-sidle.js: somebody stands between the wreck and a lorry, a barrier or the foot of the crane, where there is no room to walk. He turns his
 * chest to one of them and goes out sideways with short steps, as everybody does in a narrow passage. Whatever he carried stays where it is.
 *
 *   const S = new Sidle(director)   S.step(c, dt)   in every frame in which c wants to get on. True: he has moved himself
 */
const CAR = 1.35, JAM = 3.5, BODY = 0.20, THIN = 0.155, WIDE = 0.34, V = 0.36, GIVE_UP = 14;  // m from the wreck; s on the spot before it begins; half a body seen from the side [m], with the breath held, and from the front; m/s
const wrapPi = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

export class Sidle {
  constructor(rd) { this.rd = rd; }
  /** Nobody else there, and no wall: would he fit at (x, z) with his side ahead? No worse than now counts as well. */
  _fits(c, x, z) {
    const { space: S, plan: P } = this.rd, r = S.thing(x, z, 0.4), SLIM = c.slim || BODY;
    if (r < SLIM - 0.005 && r < S.thing(c.px, c.pz, 0.4) + 0.001 || P.hit(x, z, SLIM - 0.04) && !P.hit(c.px, c.pz, SLIM - 0.04)) return false;
    for (const o of this.rd.crew) if (o !== c && o.phase > 1 && !o.sat) { const a = Math.hypot(o.px - x, o.pz - z); if (a < 0.5 && a < Math.hypot(o.px - c.px, o.pz - c.pz)) return false; }
    const D = c.scene.drv; if (D?.out) { const a = Math.hypot(D.x - x, D.z - z); if (a < 0.62 && a < Math.hypot(D.x - c.px, D.z - c.pz)) return false; } // nor the driver, who may sit there
    return true;
  }
  step(c, dt) {
    const rd = this.rd, S = rd.space, sc = c.scene; if (!sc || !sc.hasCar || c.hold > 0 || c.back > 0) { c.sidle = 0; return false; }
    if (!c.sidle) {
      if (c.jamT < JAM || c.stall < 1.2 || c.phase !== 3 && c.phase !== 4 || S.beyond(sc.index, c.px, c.pz) > CAR || S.room(c.px, c.pz, c.id) > 0.75) return false;
      if ((c.sidleT = (c.sidleT || 0) - dt) > 0) return false; c.sidleT = 1.5;
      if (rd._ways <= 0) return false; rd._ways--;
      const SLIM = c.slim = c.slimT > 2 ? THIN : BODY; c.slimT = (c.slimT || 0) + 1;
      let n = S.path(c.px, c.pz, c.x, c.z, SLIM, c.id, c.way);
      if (!n) { const a = Math.atan2(c.px - sc.pos.x, c.pz - sc.pos.z); for (let k = 0; k < 8 && !n; k++) { const b = a + (k & 1 ? 1 : -1) * ((k + 1) >> 1) * 0.55; n = S.path(c.px, c.pz, sc.pos.x + Math.sin(b) * 4.5, sc.pos.z + Math.cos(b) * 4.5, SLIM, c.id, c.way); } } // not there, but out of here
      if (!n) return false; c.slimT = 0;
      c.wayN = n; c.wayI = 0; c.sidle = 1e-3;
      c.side = 0;
    }
    c.sidle += dt;
    const W = c.way; while (c.wayI < c.wayN - 1 && (W[c.wayI * 2] - c.px) ** 2 + (W[c.wayI * 2 + 1] - c.pz) ** 2 < 0.03) c.wayI++;
    const dx = W[c.wayI * 2] - c.px, dz = W[c.wayI * 2 + 1] - c.pz, d = Math.hypot(dx, dz);
    const open = c.sidle > 0.8 && (c.sidleT -= dt) <= 0 && S.thing(c.px, c.pz, 0.4) > 0.27 && /* room for a leg when he turns */ rd._ways > 0 && (rd._ways--, c.sidleT = 0.7, S.path(c.px, c.pz, c.x, c.z, 0.33, c.id, rd._try) > 0); // from here on he can walk
    if (open || c.sidle > GIVE_UP || d < 0.12 || c.sidle > 0.8 && S.thing(c.px, c.pz, 0.4) > WIDE && S.room(c.px, c.pz, c.id) > 0.5) { c.sidle = 0; c.sidleT = 0.5; c.wayN = 0; c.plan = 0; c.jamT = 0; c.stall = 0; return false; }
    // A path ending at our feet is not a squeeze. Do not put the
    // case down only to lift it again without having moved.
    if (!c.side && (c.prop === "BAG" || c.prop === "EXTINGUISHER")) {
      rd._prop(c, "");
      c.carry = "";
    }
    const go = Math.atan2(dx, dz); if (!c.side) { const S0 = sc.pos; c.side = Math.cos(go + Math.PI / 2 - Math.atan2(S0.x - c.px, S0.z - c.pz)) > 0 ? 1 : -1; } // the chest to the car: that is what he looks at
    const face = wrapPi(go + c.side * Math.PI / 2), turn = Math.abs(wrapPi(face - c.yaw)); let vx = 0, vz = 0;
    if (turn < 0.5) for (const q of [0, 0.35, -0.35, 0.8, -0.8]) { const x = Math.sin(go + q), z = Math.cos(go + q); if (rd._toLoad(c, x * V, z * V) || !this._fits(c, c.px + x * 0.10, c.pz + z * 0.10)) continue; vx = x * V; vz = z * V; break; }
    const K = rd.cast; K.castStop?.(c.h); if (vx || vz) { K.castWalk(c.h, c.px + vx / V, c.pz + vz / V, V); c.moving = true; c.now = V; } else { c.moving = false; c.now = 0; }
    c.mvx = vx; c.mvz = vz; c.face = c.yaw + Math.max(-1.8, Math.min(1.8, wrapPi(face - c.yaw) * 4)) / (c.moving ? 7 : 4.5); K.castYaw?.(c.h, c.face); c.stall = 0;
    return true;
  }
}
