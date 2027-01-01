/**
 * closed-lane.js: the stretch of road on which a rescue crew works, and how a racing car gets past it. Pure arithmetic, nothing allocated after
 * construction. rescue.js says what is closed (`closures`), ai-race.js asks it for every rival.
 *
 *   a closure: { on, s0, len, free, edge }   from s0 on for len metres only the lane on the side `free` (+1 left, -1 right) beyond `edge` is open;
 *                                            edge is a distance from the middle of the road, + to the left like every lat in the game
 */
export const WARN = 90, CRAWL = 20, STOP = 9;   // m before it a driver makes up his mind; m/s past people; m before it he waits for room
const HALF = 1.0, LEAVE = 0.8, NOSE = 2.6;      // half a car, what he keeps off the edge, and from his middle to his nose [m]
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class ClosedLanes {
  constructor(n = 4) { this.list = Array.from({ length: n }, () => ({ on: false, s0: 0, len: 0, free: 1, edge: 0 })); this.any = this.near = this.clear = false; this.lat = 0; this.cap = Infinity; this.ahead = Infinity; }
  set(list) {
    this.any = false;
    for (let i = 0; i < this.list.length; i++) { const a = this.list[i], b = list?.[i]; a.on = !!b?.on && Number.isFinite(b.edge) && b.len >= 0; if (a.on) { a.s0 = b.s0; a.len = b.len; a.free = b.free; a.edge = b.edge; this.any = true; } }
  }
  /**
   * What a car at (s, lat) with the speed v has to do that wants to be at `want`. Fills lat (where to go), cap (how fast at most), ahead (metres to the
   * stretch, less than nothing in it) and clear (its lane is the open one already). left, right: somebody is beside it there. False: nothing near.
   */
  look(s, lat, v, want, half, maxLat, total, left, right) {
    this.near = false; this.clear = true; this.lat = want; this.cap = Infinity; this.ahead = Infinity;
    if (!this.any) return false;
    for (const k of this.list) {
      if (!k.on) continue;
      let a = (k.s0 - s) % total; if (a < 0) a += total; if (a > total - k.len - 40) a -= total; // it may have begun behind him
      if (a > WARN + v * 1.5 || a + k.len < -NOSE - 1.5) continue;
      const q = lat * k.free, hi = Math.max(maxLat, Math.min(k.edge * k.free + HALF + LEAVE, half + 0.5)), lo = Math.min(k.edge * k.free + HALF + LEAVE, hi), miss = lo - q;
      this.near = true; this.ahead = Math.min(this.ahead, a);
      const slow = a > 30 ? Math.sqrt(CRAWL * CRAWL + 2 * 5 * (a - 30)) : CRAWL; if (slow < this.cap) this.cap = slow;
      if (a > WARN) continue;
      this.lat = (miss > 0.35 && (k.free > 0 ? left : right) ? q : clamp(this.lat * k.free, lo, hi)) * k.free; // behind him first, then over
      if (miss < 0.35) continue;
      if (miss > LEAVE) this.clear = false;
      if (a + k.len < NOSE) continue; // his nose is past it
      const shut = k.free > 0 ? left : right;
      const go = miss < LEAVE ? 6 : a > STOP ? Math.max(2.8, Math.sqrt(2 * 5 * (a - STOP))) : clamp(0.9 * (a - NOSE - 2.2), a < -NOSE ? 2.5 : shut ? 0 : a < 1.5 ? 2.5 : 1.4, 2.8); // a car turns in only while it rolls; in it already: on and out of it
      if (go < this.cap) this.cap = go;
    }
    return this.near;
  }
}
