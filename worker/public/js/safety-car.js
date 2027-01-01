// The safety car of a race: when it comes out, how the field closes up behind it, and the restart.
//
//   out     it waits for the leader ahead of him, slowly, with the lights on; everybody else may drive faster until he
//           has caught the queue
//   last    the queue stands and the road is clear: the lights go out, it leaves at the pit entry
//   gone    the leader has the field behind him and chooses the moment; nobody may pass before the line
//
// Short races only get the virtual one (a speed limit for everybody), a queue would cost them too many laps.

export const SAFETY_CAR_LAPS = 5;   // shortest race that gets a real one
const LAPS_LEFT = 2;                // and so many laps must be left for the leader
const AHEAD_M = 380;                // it appears this far ahead of the leader
const CATCH = 0.9, QUEUE = 0.7, WAIT = 0.42, HOME = 0.9; // shares of the usual speed
const MIN_SEC = 20, SOON_SEC = 50, MAX_SEC = 110; // from SOON on it is enough that nobody works on the road
const HALF_W = 0.95, HALF_L = 2.44, MASS = 1850;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrap = (s, L) => ((s % L) + L) % L;

export class SafetyCar {
  constructor(race) {
    this.race = race;
    this.reset();
  }

  reset() {
    this.on = false;
    this.phase = "";
    this.s = this.lat = this.v = this.clock = 0;
    this.shown = 0;      // 0 not there, 1 there: it fades in and out
    this.lights = false;
    this.going = false;  // the leader has gone
    this.goAt = 0;
    this.lineLap = 0;
    this.pitAt = 0;      // m along the pit lane
    this.told = false;
    this.calls = 0;
    this._player = { s: 0, v: 0, dist: 0 };
  }

  get inLane() { return this.phase === "gone"; }

  /** Is there room for one in this race, now? */
  possible() {
    const r = this.race;
    if (this.on || !r.active || r.phase !== "racing" || r.totalLaps < SAFETY_CAR_LAPS || r.raceElapsedMs < 15_000) return false;
    const lead = this._leader();
    return Boolean(lead) && Math.floor(lead.dist / r.geom.totalLen) + 1 <= r.totalLaps - LAPS_LEFT;
  }

  /** Send it out. False when a race like this one has to do without. */
  call() {
    if (!this.possible()) return false;
    const r = this.race, L = r.geom.totalLen, lead = this._leader();
    const calls = this.calls;
    this.reset();
    this.calls = calls + 1;
    this.on = this.lights = true;
    this.phase = "out";
    this.s = wrap(lead.s + AHEAD_M, L);
    this.v = QUEUE * this._usual(r.idxAt(this.s));
    this.lat = r.geom.lineOff[r.idxAt(this.s)] * 0.4;
    return true;
  }

  /** A race that is started again in the wet: it stands in front of the grid and leads the first lap. */
  lead() {
    const r = this.race, lead = this._leader();
    if (!lead || !r.pitLane) return false;
    const { s } = lead, calls = this.calls;
    this.reset();
    this.calls = calls + 1;
    this.on = this.lights = true;
    this.phase = "out";
    this.s = wrap(s + 45, r.geom.totalLen);
    this.lat = r.geom.lineOff[r.idxAt(this.s)] * 0.4;
    return true;
  }

  _usual(idx) {
    const g = this.race.geom;
    return (this.race.wet ? g.baseWetSpeeds : g.baseDrySpeeds)[idx];
  }

  /** The car that leads the race and is on the road: { s, v, dist, car } (car null: the player). */
  _leader() {
    const r = this.race;
    let best = null, dist = -Infinity;
    for (let i = 0; i < r.cars.length; i++) {
      const c = r.cars[i];
      if (c.retired || c.finished || c.pitPhase !== "track" || c.totalDist <= dist) continue;
      best = c;
      dist = c.totalDist;
    }
    const at = this._at ??= { s: 0, v: 0, dist: 0, car: null };
    if (!r._ghostPlayer && !r.playerInPits && r.playerTotalDist > dist) {
      at.s = wrap(r.playerTotalDist, r.geom.totalLen); at.v = r.playerPrevSpeed; at.dist = r.playerTotalDist; at.car = null;
      return at;
    }
    if (!best) return null;
    at.s = best.s; at.v = best.v; at.dist = best.totalDist; at.car = best;
    return at;
  }

  /** The longest way from this car back to somebody who has not caught the queue yet, in metres. */
  _tail() {
    const r = this.race, L = r.geom.totalLen;
    let far = 0, n = 0;
    for (let i = 0; i < r.cars.length; i++) {
      const c = r.cars[i];
      if (c.retired || c.finished || c.pitPhase !== "track") continue;
      far = Math.max(far, wrap(this.s - c.s, L));
      n++;
    }
    if (!r._ghostPlayer && !r.playerInPits) { far = Math.max(far, wrap(this.s - r.playerTotalDist, L)); n++; }
    return far - 34 * n;
  }

  step(dt) {
    if (!this.on) return;
    const r = this.race, L = r.geom.totalLen, lead = this._leader();
    this.clock += dt;
    if (!lead) { this._green(); return; }
    if (this.phase !== "gone") {
      this.shown = Math.min(1, this.shown + dt / 1.2);
      const idx = r.idxAt(this.s), gap = wrap(this.s - lead.s, L), usual = this._usual(idx), toPits = wrap(this._entry() - this.s, L);
      if (gap > L * 0.75 && gap < L - 12 && lead.car === null) { r.stewards.passedSafetyCar(); this._green(); return; }
      const pace = this.phase === "last" ? HOME : gap > 70 && gap < L * 0.7 ? WAIT : QUEUE;
      // It never runs away from the one who follows it, and slows down for the bend ahead in time
      const next = Math.min(usual, this._usual((idx + Math.max(1, Math.round(this.v / r.geom.avgStep))) % r.geom.S));
      const want = Math.max(13, Math.min(pace * next, gap < L * 0.7 ? lead.v + 9 : 99));
      this.v = Math.max(0, this.v + clamp((want - this.v) * 1.5, -7, 4) * dt);
      this.s = wrap(this.s + this.v * dt, L);
      const side = this.phase === "last" && toPits < 170 ? r.pitLane.sideOut * (r.track.width[idx] * 0.5 - 1.2) : r.geom.lineOff[idx] * 0.4;
      this.lat += clamp((side - this.lat) * 0.9, -2.4, 2.4) * dt;
      if (this.phase === "out") {
        const clear = r._rescueLevel < 1 || (r._rescueLevel < 2 && this.clock > SOON_SEC) || this.clock > MAX_SEC; // not between two trips of the truck
        if (this.clock > MIN_SEC && clear && (this._tail() < 0.3 * toPits || this.clock > MAX_SEC) && toPits > 260 && toPits < L * 0.9) {
          this.phase = "last";
          this.lights = false;
          r.vsc.ending = true;
          r.onRadio?.("Safety car in at the end of this lap. Stay close, no passing before the line.", "race-control");
        }
      } else if (this.v * dt >= toPits || toPits > L - 30) {
        this.phase = "gone";
        this.lineLap = Math.floor(lead.dist / L);
        // Between the pits and the line, where he likes
        const toLine = L - wrap(lead.dist, L);
        this.goAt = toLine * (0.25 + 0.5 * r._rand());
        if (lead.car === null) r.onRadio?.("You lead the restart. You choose the moment, they have to wait behind you.", "engineer");
      }
      return;
    }
    // Into the pit lane and out of sight
    this.pitAt += this.v * dt;
    this.v += clamp((r.pitLane?.speedLimitMps ?? 20) - this.v, -7 * dt, 4 * dt);
    if (this.pitAt > 45) this.shown = Math.max(0, this.shown - dt / 1.2);
    const toLine = L - wrap(lead.dist, L), crossed = Math.floor(lead.dist / L) > this.lineLap;
    if (!this.going && (crossed || (lead.car === null ? lead.v > 0.82 * this._usual(r.playerHintIdx) : toLine < this.goAt))) this.going = true;
    if (crossed) this._green();
  }

  _green() {
    const r = this.race;
    this.on = this.lights = this.going = false;
    this.phase = "";
    this.shown = 0;
    this.overAt = r.raceElapsedMs;
    r._safetyCarOver();
  }

  _entry() {
    const r = this.race, P = r.pitLane;
    return P ? r.geom.cumS[P.entryTrackIdx % r.geom.S] : r.geom.totalLen * 0.94;
  }

  /** What the stewards allow at a place. */
  limitAt(idx) { return Math.max(18, (this.going ? 1.3 : CATCH + 0.04) * this._usual(idx)); }

  /** The speed somebody at `s` keeps: up to the queue, then the gap to the car ahead. `self` null: the player. */
  paceFor(self, s, v, idx) {
    const r = this.race, L = r.geom.totalLen, usual = this._usual(idx);
    // Whoever stands or crawls in the way is passed, he does not hold up the queue
    let d = this.phase === "gone" ? Infinity : wrap(this.s - s, L), vo = this.v, want = 15 + 0.45 * v;
    for (let i = -1; i < r.cars.length; i++) {
      const o = i < 0 ? null : r.cars[i];
      if (o === self || (o ? o.retired || o.finished || o.pitPhase !== "track" : r._ghostPlayer || r.playerInPits)) continue;
      // The player can regain a place while still following the next car's pace.
      if (!self && o.yieldTo > 0) continue;
      if ((o ? o.v : r.playerPrevSpeed) < 6 && this.v > 9 || (!o && self && r.playerPrevSpeed < 0.85 * this.v && r.stewards.owes(r.cars.indexOf(self)))) continue;
      const e = wrap((o ? o.s : r.playerTotalDist) - s, L);
      if (e < d) { d = e; vo = o ? o.v : r.playerPrevSpeed; want = 9.5 + 0.34 * v; }
    }
    if (d > L * 0.6) return this.going ? 99 : Math.max(13, 0.55 * usual); // nobody ahead: he leads the restart
    return Math.max(4, Math.min(this.going ? 99 : Math.max(18, CATCH * usual), vo + (d - want) * 0.55));
  }

  /** Solid for the player's car. The other cars never come that near. */
  touch(sim, state, at) {
    if (this.shown < 0.6 || this.phase === "gone") return false;
    const dx = state.pos[0] - at.x, dz = state.pos[2] - at.z;
    if (dx * dx + dz * dz > 30) return false;
    const along = dx * at.tx + dz * at.tz, over = dx * at.sx + dz * at.sz;
    const penL = HALF_L + 2.2 - Math.abs(along), penW = HALF_W * 2 - Math.abs(over);
    if (penL <= 0 || penW <= 0) return false;
    const lon = penL < penW, sgn = Math.sign(lon ? along : over) || 1, nx = (lon ? at.tx : at.sx) * sgn, nz = (lon ? at.tz : at.sz) * sgn;
    const closing = Math.max(0, (at.tx * this.v - state.linVel[0]) * nx + (at.tz * this.v - state.linVel[2]) * nz);
    const push = Math.max(closing, Math.min(2, (lon ? penL : penW) * 6));
    sim?.applyCarContact?.(state.pos[0] - nx, state.pos[1], state.pos[2] - nz, nx, 0, nz, push, clamp(1.2 * push * (800 * MASS) / (800 + MASS), 200, 14000), 9);
    return true;
  }
}
