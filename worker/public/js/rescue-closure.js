/**
 * rescue-closure.js: which part of the road belongs to the crew, told to the racing cars as one piece instead of as single vehicles. Around every
 * accident it puts together the wreck, the vehicles that stand or are about to stop there and the people on the road, and leaves the wider side open.
 *
 *   const C = new RoadClosure(director)   C.step(dt)   C.list: [{ on, s0, len, free, edge }], see closed-lane.js
 */
const EVERY = 0.2, NEED = 2.6, KEEP = 0.9;   // s between two looks; a car and the air beside it [m]; so much better has the other side to be before it changes
const FAR = 60, BEFORE = 6, PERSON = 0.45;   // m from the wreck what still belongs to it; m before the first thing; round a person
const V_IN = 1, V_PARKED = 2, C_OUT = 2, C_BACK = 4;

export class RoadClosure {
  constructor(rd) { this.rd = rd; this.list = rd.scenes.map(() => ({ on: false, s0: 0, len: 0, free: 0, edge: 0 })); this.t = 0; this.a = this.b = this.l = this.r = 0; }
  reset() { for (const k of this.list) { k.on = false; k.free = 0; } this.t = 0; }
  _take(ds, hs, lat, hl) { this.a = Math.min(this.a, ds - hs); this.b = Math.max(this.b, ds + hs); this.l = Math.max(this.l, lat + hl); this.r = Math.min(this.r, lat - hl); }
  _car(sc, half, p) { const P = this.rd.plan; P.locate(p.x, p.z); const d = P.gap(sc.s, P.s); if (Math.abs(d) < 25 && Math.abs(P.lat) < half + 1.6) this._take(d, 2.6, P.lat, 1.1); }
  step(dt) {
    if ((this.t -= dt) > 0) return; this.t = EVERY;
    const rd = this.rd, P = rd.plan;
    for (let i = 0; i < this.list.length; i++) {
      const sc = rd.scenes[i], k = this.list[i];
      if (!sc.on || sc.clearSent || sc.t < 0.8 || Math.abs(sc.lat) > P.read(P.half, sc.s) + 6) { k.on = false; k.free = 0; continue; }
      const half = P.read(P.half, sc.s), on = (lat, hl) => Math.abs(lat) - hl < half + 0.6; // what stands clear of the road closes nothing
      this.a = this.r = 1e9; this.b = this.l = -1e9;
      const b = sc.block; if (b.on && b.hl && !sc.loaded && on(b.lat, b.hl)) this._take(P.gap(sc.s, b.s), b.hs, b.lat, b.hl);
      for (const v of rd.vehicles) if ((v.state === V_PARKED || v.state === V_IN) && v.block.on) { const q = v.block, d = P.gap(sc.s, q.s); if (Math.abs(d) < FAR && on(q.lat, q.hl)) this._take(d, q.hs, q.lat, q.hl); }
      const a = this.a, e = this.b, l = this.l, r = this.r;
      if (sc.loaded === 1) { P.locate(sc.P.x, sc.P.z); this._take(P.gap(sc.s, P.s), 2.8, P.lat, 2.4); }
      for (const c of rd.crew) if (c.phase >= C_OUT && c.phase <= C_BACK && c.scene === sc) { P.locate(c.px, c.pz); const d = P.gap(sc.s, P.s); if (Math.abs(d) < FAR && on(P.lat, 0)) this._take(d, PERSON, P.lat, PERSON); }
      if (this.b < this.a) { k.on = false; k.free = 0; continue; } // nobody and nothing on the road
      // Another wreck that waits for its turn, a car left behind, the player's own car that stands there: no lane leads through them either
      const c0 = this.a, c1 = this.b, c2 = this.l, c3 = this.r;
      for (const q of rd.queue) if (q.on && q.hasCar && !q.rolling) this._car(sc, half, q.pos);
      for (const q of rd._left) if (q.on) this._car(sc, half, q);
      if (rd.hasCar && !sc.byPlayer && rd.carSpeed < 0.8) this._car(sc, half, rd.carPos);
      if (Math.max(half - this.l, half + this.r) < NEED) { this.a = c0; this.b = c1; this.l = c2; this.r = c3; }
      // The people count as long as a car still gets past them; else they make room for it, as they do for every car
      if (Math.max(half - this.l, half + this.r) < NEED && e > a) { this.a = a; this.b = e; this.l = l; this.r = r; }
      const left = half - this.l, right = half + this.r, best = left > right ? 1 : -1;
      if (!k.on || !k.free || (best > 0 ? left - right : right - left) > KEEP && (k.free > 0 ? left : right) < NEED) k.free = best;
      k.edge = k.free > 0 ? this.l : this.r; k.s0 = P.wrap(sc.s + this.a - BEFORE); k.len = this.b - this.a + BEFORE; k.on = true;
    }
  }
}
