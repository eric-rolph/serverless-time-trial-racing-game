// When a rival stops in a race with pit rules or a long one, and for which tyres.
//
// The time of every possible rest of the race is worked out once, from the end backwards: with a fresh set of each
// kind, for as many laps as it lasts, then the next stop. At the pit entry the driver compares stopping now with the
// best later stop. Safety cars, traffic in the lane, damage and a wrong guess all go into that one comparison, and what
// the rules still ask for is part of it. Drivers differ: some mind a stop less, each has a kind he gets on with best.
import { KIND, kindsDone } from "./pit-rules.js";
import { tyreCondition } from "./rival-pace.js";

const WORN = 0.93;          // nobody plans to drive a set further than this
/** s that every stop costs a team beside the time in the lane: cold tyres, traffic behind the exit, a slow wheel. */
export const STOP_RISK_SEC = 10;
const BREACH = 1e5;         // s: a rest of the race that breaks the rules is never the best one
const KINDS = ["S", "M", "H"];
const OLD_SET_SEC = 4, NONE = 255; // s a lap on a set that has been used before, when no new one is left

export class StintPlan {
  /**
   * laps: of the race; load: tyre wear of a lap before the kind counts (rate included); tyres: grip and wear by kind;
   * lapSec, sens: his lap and how it answers to speed; lossSec: what a stop costs him; taste: seconds by kind;
   * sets: how many new ones of each kind he has for the race (tyre-sets.js), or null for as many as he likes.
   */
  constructor({ laps, load, tyres, lapSec, sens, lossSec, rule, wet = false, taste = null, sets = null }) {
    Object.assign(this, { laps, load, tyres, lossSec, rule, sec: lapSec, exponent: sens * 0.5 });
    this.kinds = wet ? ["W"] : KINDS;
    this.taste = taste ?? { S: 0, M: 0, H: 0, W: 0 };
    this.stops = rule.kind === "stops" ? rule.stops : 0;
    this.N = laps + 1;
    // What is behind him: the kinds he has used, or with a limited number the sets that are left, which says the same
    this.sets = wet ? null : sets;
    this.step = this.sets ? [1, sets.S + 1, (sets.S + 1) * (sets.M + 1)] : null;
    this.slots = this.sets ? this.step[2] * (sets.H + 1) : 16;
    this.cost = {};
    for (const k of this.kinds) { // seconds lost on a fresh set over m laps
      const most = Math.max(1, Math.min(laps, Math.floor(WORN / (load * tyres[k].wear)))), c = this.cost[k] = new Float64Array(most + 1);
      for (let m = 1; m <= most; m++) c[m] = c[m - 1] + this.lapLoss(k, (m - 0.5) * load * tyres[k].wear);
    }
    const size = (this.stops + 1) * this.slots * this.N;
    this.best = new Float64Array(size);
    this.fit = new Uint8Array(size);      // the kind to take ...
    this.stint = new Uint16Array(size);   // ... and the laps to drive on it
    for (let n = 1; n <= laps; n++) for (let due = 0; due <= this.stops; due++) for (let slot = 0; slot < this.slots; slot++) this._solve(due, slot, n);
  }

  /** Seconds a lap takes longer on this kind at this wear than on a new medium. */
  lapLoss(kind, wear) {
    return this.sec * ((this.tyres[kind].grip * tyreCondition(Math.min(1, wear))) ** this.exponent - 1);
  }

  _at(due, slot, n) { return (due * this.slots + slot) * this.N + n; }
  _left(slot, k) { return Math.floor(slot / this.step[k]) % (this.sets[KINDS[k]] + 1); }
  _slot(used, fresh) { return this.sets ? fresh.S * this.step[0] + fresh.M * this.step[1] + fresh.H * this.step[2] : used; }
  /** With one more new set of a kind on the car; -1: there is none left. */
  _after(slot, kind) {
    if (!this.sets) return slot | KIND[kind];
    const k = KINDS.indexOf(kind);
    return this._left(slot, k) ? slot - this.step[k] : -1;
  }
  /** What it costs to finish like this. */
  _end(due, slot) {
    const used = this.sets ? KINDS.reduce((sum, kind, k) => sum | (this._left(slot, k) < this.sets[kind] ? KIND[kind] : 0), 0) : slot;
    return (due ? BREACH * due : 0) + (kindsDone(this.rule, used) ? 0 : BREACH);
  }

  _solve(due, slot, n) {
    let best = Infinity, fit = 0, stint = 1;
    for (let k = 0; k < this.kinds.length; k++) {
      const kind = this.kinds[k], c = this.cost[kind], now = this._after(slot, kind), next = Math.max(0, due - 1);
      if (now < 0) continue;
      for (let m = Math.min(n, c.length - 1); m >= 1; m--) {
        const t = c[m] + this.taste[kind] + (m === n ? this._end(due, now) : this.lossSec + this.best[this._at(next, now, n - m)]);
        if (t < best) { best = t; fit = k; stint = m; }
      }
    }
    if (best === Infinity) { best = OLD_SET_SEC * n + this._end(due, slot); fit = NONE; stint = n; }
    const i = this._at(due, slot, n);
    this.best[i] = best; this.fit[i] = fit; this.stint[i] = stint;
  }

  /**
   * The best set for the next `left` laps: { kind, laps, sec }. `due`: stops still needed after this one; `fresh`: the new
   * sets he has left. `kind` is "" when there is none: then an old one has to do.
   */
  next(left, used, due = 0, fresh = null) {
    const i = this._at(Math.max(0, Math.min(this.stops, due)), this._slot(used, fresh), Math.max(1, Math.min(this.laps, left)));
    return { kind: this.kinds[this.fit[i]] ?? "", laps: this.stint[i], sec: this.best[i] };
  }

  /** Seconds won by stopping now over the best way of staying out; `nowSec`: what the stop costs at this moment. */
  saving({ kind, wear, left, used, due, nowSec, fresh = null }) {
    if (left < 1) return -Infinity;
    const after = Math.max(0, due - 1), perLap = this.load * (this.tyres[kind]?.wear ?? 1);
    const now = nowSec + this.next(left, used, after, fresh).sec, slot = this._slot(used, fresh);
    let old = 0, stay = Infinity;
    for (let j = 1; j <= left; j++) {
      const w = wear + (j - 0.5) * perLap;
      if (w + 0.5 * perLap > WORN + 0.04 && this.load > 0) break; // it would not last
      old += this.lapLoss(kind, w);
      stay = Math.min(stay, old + (j === left ? this._end(due, slot) : this.lossSec + this.next(left - j, used, after, fresh).sec));
    }
    return stay - now;
  }

  /** The whole race from the start: [{ kind, laps }]. */
  outline(first = null) {
    const out = [];
    let left = this.laps, used = 0, due = this.stops;
    const fresh = { ...this.sets };
    while (left > 0 && out.length < 12) {
      let { kind, laps } = this.next(left, used, due, fresh);
      if (!out.length && first && first !== kind) { kind = first; laps = this.firstStint(first).laps; }
      out.push({ kind, laps });
      used |= KIND[kind]; left -= laps; fresh[kind]--; due = Math.max(0, due - 1);
    }
    return out;
  }

  /** Start on this kind: how long, and what the race costs then. */
  firstStint(kind) {
    const c = this.cost[kind], used = this._after(this._slot(0, this.sets), kind), n = this.laps;
    let best = { kind, laps: 1, sec: Infinity };
    for (let m = Math.min(n, c.length - 1); m >= 1; m--) {
      const sec = c[m] + this.taste[kind] + (m === n ? this._end(this.stops, used) : this.lossSec + this.best[this._at(Math.max(0, this.stops - 1), used, n - m)]);
      if (sec < best.sec) best = { kind, laps: m, sec };
    }
    return best;
  }
}

/** The habits of a driver: how much he minds a stop, his taste in tyres, and how early he goes for one. */
export function habits(profile, rand) {
  const keen = profile.style === "charger" || profile.style === "late_braker" ? 1 : profile.style === "defensive" || profile.style === "smooth" ? -1 : 0;
  const taste = () => 3 * (2 * rand() - 1);
  return { stop: 1 - 0.18 * keen + 0.16 * (2 * rand() - 1), early: 0.3 * keen + (2 * rand() - 1) * 0.4, taste: { S: taste() - keen, M: taste(), H: taste() + keen, W: 0 } };
}
