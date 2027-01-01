// The stewards of a race: the same few rules for the player and the rivals, checked once per step of the simulation.
//
//   track limits       the third time off is the last warning, the fourth costs 5 s
//   safety car         more than a second faster than the given speed costs 5 s
//   yellow flags       give the place back within 15 s (30 s in the queue) or by the flag, or pay 5 s
//   contact from behind   above 4.6 m/s, if it cost the other driver more than a second: 5 s
//
// How a penalty is paid is in race-penalties.js: in long races and races with pit rules it is served in the pits, in short
// ones it is added to the time. There a hit from behind that puts the other car out of the race costs more than one that
// cost it a second: a drive-through, and a stop and go for doing it again.
//
// Whoever was hit himself has two seconds in which nothing counts against him.

import { account, AT_END, atBox, byLap, due, heldWords, hold, IGNORED, intoLane, order, orderWords, overLine, stood, tooLate, wentThrough } from "./race-penalties.js";

export const STEWARD_MODES = Object.freeze(["off", "warnings", "full"]);
export const PENALTY_SEC = 5;

const PLAYER = -1;
const LAST_WARNING = 3;       // times off the road
const OFF_MIN_SEC = 0.25, OFF_AGAIN_SEC = 0.8;
const DELTA_REACT_SEC = 3, DELTA_LIMIT_SEC = 1.0;
const GIVE_BACK_SEC = 15, CLEAR_M = 3;
const HARD_HIT = 4.6, HIT_WATCH_SEC = 6, HIT_LOSS_SEC = 1.0;
const EXCUSE_SEC = 2;

const file = () => ({ off: 0, on: 9, times: 0, counted: false, hitAt: -99, ahead: 0, told: false, fined: false, out: 0, ...account() });

export class Stewards {
  /** `onDecision({ who, name, reason, text, seconds, timeSec })`: `who` is "player" or the id of a rival. */
  constructor({ mode = "full", onDecision = null } = {}) {
    this.onDecision = onDecision;
    this.reset(mode);
  }

  reset(mode = this.mode) {
    this.mode = STEWARD_MODES.includes(mode) ? mode : "full";
    this.decisions = [];
    this.player = file();
    this.rivals = Array.from({ length: 8 }, file);
    this._limits = null;      // what the simulation had counted before
    this._neutralSec = 0;
    this._order = new Int8Array(8);
    this._cases = [];         // places won under yellow: { by, from, left, under }
    this._hits = [];          // hits from behind that are still being looked at
    this._race = null;
    this._t = 0;
  }

  /** Every decision of this race, oldest first. */
  list() { return this.decisions; }

  /** Seconds that are added to somebody's time: "player" or the id of a rival. */
  secondsFor(who) {
    if (who === "player") return this.player.seconds;
    const i = this._race ? this._race.cars.findIndex((c) => c.id === who) : -1;
    return i < 0 ? 0 : this.rivals[i].seconds;
  }

  /**
   * One step. `ctx` = { race, dt, off, limits }: the AIRaceManager, the step in seconds, whether the player's car is off
   * the road and, if the simulation counts that itself, what `sim.limits()` says.
   */
  step(ctx) {
    if (this.mode === "off") return;
    const { race, dt } = ctx, P = this.player;
    this._race = race;
    const t = (this._t = race.raceElapsedMs * 0.001);
    if (race.phase !== "racing" || t < 1) return;

    // Track limits
    if (ctx.limits && Number.isFinite(ctx.limits.count)) {
      const n = ctx.limits.count;
      if (this._limits !== null && n > this._limits) this._excursion(PLAYER, P, t);
      this._limits = n;
    } else {
      this._watchEdge(PLAYER, P, Boolean(ctx.off), race.playerPrevSpeed, dt, t);
    }
    for (let i = 0; i < race.cars.length; i++) {
      const c = race.cars[i];
      if (c.retired || c.finished || c.pitPhase !== "track") continue;
      this._watchEdge(i, this.rivals[i], c.offRoad === true, c.v, dt, t);
    }

    // Speed under the safety car: seconds won against the given speed
    if (race.vsc.active) {
      this._neutralSec += dt;
      if (this._neutralSec > DELTA_REACT_SEC) {
        this._delta(PLAYER, P, race.playerPrevSpeed, race._vscSpeedAt(race.playerHintIdx), dt, t);
        for (let i = 0; i < race.cars.length; i++) {
          const c = race.cars[i];
          if (!c.retired && !c.finished && c.pitPhase === "track") this._delta(i, this.rivals[i], c.v, race._vscSpeedAt(race.idxAt(c.s)), dt, t);
        }
      }
    } else if (this._neutralSec > 0) {
      this._neutralSec = 0;
      P.ahead = 0; P.told = P.fined = false;
      for (const r of this.rivals) { r.ahead = 0; r.told = r.fined = false; }
    }

    this._places(race, t);
    if (this._cases.length) this._giveBack(race, dt);
    if (this._hits.length) this._lookAtHits(race, t);
  }

  /** Two cars touched. `front` and `back` are indexes of rivals, or -1 for the player; -2 when it was side by side. */
  contact({ front, back, approach }) {
    if (this.mode === "off" || !this._race) return;
    const race = this._race, t = race.raceElapsedMs * 0.001;
    if (front < PLAYER || back < PLAYER || race.cars[front]?.finished || race.cars[back]?.finished) return;
    const behind = this._file(back), hit = this._file(front);
    // Only whoever is hit gets the two seconds; the one who hits had them if somebody pushed him into it
    if (approach >= 1.2) hit.hitAt = t;
    if (approach < HARD_HIT || t - behind.hitAt < EXCUSE_SEC || this._hits.some((h) => h.front === front && h.back === back)) return;
    this._hits.push({ front, back, at: t, ref: race._distToRefTimeSec(this._dist(race, front)) });
  }

  /** A penalty of the player that the game has found itself, such as a jump start. It counts in every mode. */
  add(race, { reason, text, what = "", seconds }) {
    this._race = race;
    this._t = race.raceElapsedMs * 0.001;
    if (what) return this._charge(PLAYER, this.player, reason, what, seconds);
    this.player.seconds += seconds;
    this._say(PLAYER, reason, text, seconds);
  }

  // ---------------------------------------------------------------- serving them (race-penalties.js)
  /** What this driver has to drive into the pits for, or null. `who`: index of a rival, -1 the player. */
  orderOf(who = PLAYER) { return due(this._file(who)); }
  /** He turns into the pit lane. */
  intoLane(race, who = PLAYER) { this._race = race; intoLane(this._file(who), race.vsc.active); }
  /** He stands at his box: { sec, work }. Once that time is over, stood(). */
  atBox(who = PLAYER) { return atBox(this._file(who)); }
  stood(stop, who = PLAYER) { stood(this._file(who), stop); }
  wentThrough(who = PLAYER) { return wentThrough(this._file(who)); }
  /** He has crossed the line on the track with laps to go. */
  overLine(race, who) {
    this._race = race;
    this._t = race.raceElapsedMs * 0.001;
    const f = this._file(who), kind = f.orders.length ? overLine(f, race.vsc.active) : null;
    if (kind) this._say(who, "ignored", `${kind === "through" ? "Drive-through" : "Stop and go"} not served in time: ${IGNORED[kind]} seconds added.`, IGNORED[kind]);
  }

  /** Somebody was pushed from the side: what happens to him in the next two seconds is not his fault. */
  excuse(who) {
    if (this._race) this._file(who).hitAt = this._race.raceElapsedMs * 0.001;
  }

  _file(who) { return who === PLAYER ? this.player : this.rivals[who]; }
  _dist(race, who) { return who === PLAYER ? race.playerTotalDist : race.cars[who].totalDist; }
  _code(who) { return who === PLAYER ? "you" : this._race.cars[who].code; }

  _watchEdge(who, f, off, v, dt, t) {
    if (!off) {
      f.on += dt;
      if (f.on > OFF_AGAIN_SEC) { f.off = 0; f.counted = false; }
      return;
    }
    if (f.on > OFF_AGAIN_SEC) f.startedAt = t;
    f.on = 0;
    f.off += dt;
    // Somebody who has spun off and crawls back has been punished enough
    if (!f.counted && f.off >= OFF_MIN_SEC && v > 9) {
      f.counted = true;
      this._excursion(who, f, f.startedAt ?? t);
    }
  }

  _excursion(who, f, since) {
    if (since - f.hitAt < EXCUSE_SEC) return;
    f.times++;
    if (f.times < LAST_WARNING) this._say(who, "limits", `Off the track: warning ${f.times} of ${LAST_WARNING}.`, 0);
    else if (f.times === LAST_WARNING) this._say(who, "limits", `Off the track: last warning.${this.mode === "full" ? ` Next time it costs ${PENALTY_SEC} seconds.` : ""}`, 0);
    else {
      this._fine(who, f, "limits", "Off the track too often");
      f.times = LAST_WARNING - 1; // the next one is the last warning again
    }
  }

  _delta(who, f, v, allowed, dt, t) {
    if (t - f.hitAt < EXCUSE_SEC || f.fined) return;
    f.ahead = Math.max(0, f.ahead + (v / allowed - 1) * dt);
    if (!f.told && f.ahead > DELTA_LIMIT_SEC * 0.5) {
      f.told = true;
      if (who === PLAYER) this._say(who, "delta", "Too fast under the safety car, slow down.", 0);
    }
    if (f.ahead > DELTA_LIMIT_SEC) {
      f.fined = true;
      this._fine(who, f, "delta", "Too fast under the safety car");
    }
  }

  /** Who is in front of whom between the player and each rival; a change under yellow opens a case. */
  _places(race, t) {
    for (let i = 0; i < race.cars.length; i++) {
      const c = race.cars[i], d = race.playerTotalDist - c.totalDist;
      const now = d > CLEAR_M ? 1 : d < -CLEAR_M ? -1 : 0, was = this._order[i];
      if (!now) continue;
      this._order[i] = now;
      if (!was || was === now || c.retired || c.finished || c.pitPhase !== "track" || race.playerInPits || Math.abs(d) > 30) continue;
      if (!race.isYellowAt(c.s) || c.spinTimer > 0 || (race.sc.on && race.sc.clock < 4)) continue; // what was under way when it came out counts
      const by = now > 0 ? PLAYER : i, from = now > 0 ? i : PLAYER;
      // A car that crawls, spins or has just been hit may be passed anywhere
      const slow = race.sc.on ? 7 : 0.6 * race._vscSpeedAt(race.idxAt(c.s));
      if ((from === PLAYER ? race.playerPrevSpeed : c.v) < slow || t - this._file(by).hitAt < EXCUSE_SEC || race._ghostPlayer) continue;
      // Either driver may be taking back a place. Resolve the existing
      // case below before considering another pass between these two.
      if (this._cases.some((k) => k.by === i || k.from === i)) continue;
      const under = race.sc.on ? "the safety car" : "yellow";
      this._cases.push({ by, from, left: GIVE_BACK_SEC, under });
      if (by === PLAYER) this._say(by, "yellow", `Passed under ${under}. Give the place back to ${this._code(from)}.`, 0);
      else race.cars[by].yieldTo = GIVE_BACK_SEC; // a rival lets him by again
    }
  }

  /** Does the player have to let this rival by again? */
  owes(rival) {
    for (const k of this._cases) if (k.by === PLAYER && k.from === rival) return true;
    return false;
  }

  /** Once either driver takes the flag, even a narrow lead decides who kept the place. */
  atFlag(who) {
    if (!this._cases.length) return;
    this._t = this._race.raceElapsedMs * 0.001;
    this._giveBack(this._race, 0, who);
  }

  _giveBack(race, dt, flagged = null) {
    for (let k = this._cases.length - 1; k >= 0; k--) {
      const w = this._cases[k];
      if (flagged !== null && flagged !== w.by && flagged !== w.from) continue;
      const back = flagged !== null ? flagged === w.from : this._dist(race, w.from) > this._dist(race, w.by) + CLEAR_M;
      const gone = w.from === PLAYER ? race.playerInPits || race.playerOut || race.playerCarLeft
        : race.cars[w.from].retired || race.cars[w.from].pitPhase !== "track";
      w.left -= race.sc.on ? dt * 0.5 : dt;
      if (flagged === null && !back && !gone && w.left > 0) continue;
      this._cases.splice(k, 1);
      if (w.by !== PLAYER) race.cars[w.by].yieldTo = 0;
      if (back) { if (w.by === PLAYER) this._say(w.by, "yellow", "Place given back, no penalty.", 0); }
      else if (!gone) this._fine(w.by, this._file(w.by), "yellow", `Passed under ${w.under}`);
    }
  }

  /** Some seconds after a hit from behind: how much time did it cost the car in front? */
  _lookAtHits(race, t) {
    for (let k = this._hits.length - 1; k >= 0; k--) {
      const h = this._hits[k], out = h.front !== PLAYER && race.cars[h.front].retired;
      // After the flag everybody drives slowly: that is no time lost through the hit
      if (!out && (race.cars[h.front]?.finished || race.cars[h.back]?.finished)) { this._hits.splice(k, 1); continue; }
      if (t - h.at < HIT_WATCH_SEC && !out) continue;
      this._hits.splice(k, 1);
      const pace = h.front === PLAYER ? (race.playerPaceMs || 0) : race.cars[h.front].paceMs;
      const usual = (race._distToRefTimeSec(this._dist(race, h.front)) - h.ref) * (pace > 0 ? pace / 1000 / race.refLapSec : 1.05);
      if (out && race.servedInPits && this.mode === "full") this._knockedOut(h);
      else if (out || t - h.at - usual > HIT_LOSS_SEC) this._fine(h.back, this._file(h.back), "contact", `Contact with ${this._code(h.front)} from behind`);
    }
  }

  /** He has put the car in front out of the race. */
  _knockedOut({ front, back }) {
    const f = this._file(back), race = this._race, lap = back === PLAYER ? race.playerLap : race.cars[back].lap;
    const kind = f.out++ ? "stopgo" : "through", what = `Put ${this._code(front)} out of the race`;
    const open = order(f, kind, tooLate(lap, race.lapsExpected()));
    this._say(back, "contact", open ? `${what}: ${orderWords(kind, byLap(f, lap))}` : `${what}: ${AT_END[kind]} seconds added.`, AT_END[kind], open ? kind : "");
  }

  /** The player led and drove past the safety car: twice the usual penalty, and the race is on again. */
  passedSafetyCar() {
    if (this.mode === "off" || !this._race) return;
    this._fine(PLAYER, this.player, "delta", "Passed the safety car", 2 * PENALTY_SEC);
  }

  _fine(who, f, reason, what, seconds = PENALTY_SEC) {
    if (this.mode === "warnings") { this._say(who, reason, `${what}. That is a warning.`, 0); return; }
    this._charge(who, f, reason, what, seconds);
  }

  _charge(who, f, reason, what, seconds) {
    const race = this._race, lap = who === PLAYER ? race.playerLap : race.cars[who].lap;
    // Nobody comes in any more on his last lap
    const held = Boolean(race.servedInPits) && lap < race.lapsExpected();
    if (held) hold(f, seconds); else f.seconds += seconds;
    this._say(who, reason, `${what}: ${held ? heldWords(seconds) : `${seconds} seconds added.`}`, seconds, held ? "held" : "");
  }

  _say(who, reason, text, seconds, serve = "") {
    const d = {
      who: who === PLAYER ? "player" : this._race.cars[who].id, name: this._code(who), reason, text, seconds, serve,
      timeSec: +this._t.toFixed(1), lap: who === PLAYER ? this._race.playerLap : this._race.cars[who].lap,
    };
    this.decisions.push(d);
    this.onDecision?.(d);
  }
}
