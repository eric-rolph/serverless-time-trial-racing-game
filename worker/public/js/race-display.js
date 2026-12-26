/**
 * race-display.js: what may stand on the race display, and for how long. Pure decisions, no page: app.js asks once a
 * picture and shows the answer.
 */

/**
 * One message at a time. Everybody who has something to say goes on as before; this decides who is seen.
 * A sign (off the track, wrong way) stands for as long as it is true and comes back after a message. A message is said
 * once: whoever is cut off, or had to wait too long, is not shown again with the rest of his time.
 */
export class OneMessage {
  constructor(ids, signs = []) {
    this.ids = ids;
    this.signs = signs;
    this.shown = "";
    this.patience = 1200; // ms a message may wait for the one before it
    this._since = ids.map(() => 0);
    this._spent = ids.map(() => false);
  }
  /** New words from somebody whose old ones still stand. */
  fresh(id) {
    const i = this.ids.indexOf(id);
    if (i >= 0) { this._since[i] = 0; this._spent[i] = false; }
  }
  /** ranks[id]: 0 for silence, the highest is shown. Between equals the one that stands stays. Returns an id or "". */
  pick(ranks, now) {
    const { ids, _since: since, _spent: spent } = this;
    let best = -1, top = 0;
    for (let i = 0; i < ids.length; i++) {
      const rank = ranks[ids[i]] || 0;
      if (!rank) { since[i] = 0; spent[i] = false; continue; }
      if (!since[i]) since[i] = now;
      if (spent[i]) continue;
      if (rank > top || rank === top && ids[i] === this.shown) { best = i; top = rank; }
    }
    for (let i = 0; i < ids.length; i++) {
      if (i === best || !since[i] || this.signs.includes(ids[i])) continue;
      if (ids[i] === this.shown || now - since[i] > this.patience) spent[i] = true;
    }
    return this.shown = best < 0 ? "" : ids[best];
  }
}

const NEAR = 1.5, LEFT = 1.8; // seconds: the gap appears at the one and goes at the other
/**
 * The gap to one car, for as long as it matters: somebody is within 1.5 s, or a place has just changed hands. The table
 * has all the others.
 */
export class GapPill {
  constructor() { this.reset(); }
  reset() { this.side = 0; this.since = 0; this.place = 0; this.changed = 0; this.told = 0; }
  /** rows: the order, { pos, gapSec, isPlayer, retired }. Returns { ahead, row, gap } or null; the same object again and again. */
  pick(rows, now) {
    let me = -1;
    for (let i = 0; i < rows.length; i++) if (rows[i].isPlayer) { me = i; break; }
    if (me < 0) return null;
    const gapTo = (i) => (i < 0 || i >= rows.length || rows[i].retired ? Infinity : Math.max(0, Math.abs(rows[me].gapSec - rows[i].gapSec)));
    const front = gapTo(me - 1), back = gapTo(me + 1), place = rows[me].pos;
    if (this.place && place !== this.place) { this.told = place < this.place ? -1 : 1; this.changed = now; }
    this.place = place;
    let side = 0;
    if (this.told && now - this.changed < 3000) side = this.told; // the one he has just passed, or who has passed him
    else {
      const stays = this.side > 0 ? front < LEFT : this.side < 0 ? back < LEFT : false, one = front <= back ? 1 : -1;
      if (stays && now - this.since < 1500) side = this.side;
      else if (Math.min(front, back) < NEAR) side = stays && Math.abs(front - back) < 0.2 ? this.side : one;
      else if (stays) side = this.side;
    }
    if (side !== this.side) { this.side = side; this.since = now; }
    const row = side ? rows[me - side] : null;
    if (!row || row.retired) return null;
    const out = this._out ??= { ahead: false, row: null, gap: 0 };
    out.ahead = side > 0; out.row = row; out.gap = side > 0 ? front : back;
    return Number.isFinite(out.gap) ? out : null;
  }
}

/** Is a car beside or behind, where the driver cannot see it? fx, fz: the way he looks. */
export function besideOrBehind(pos, fx, fz, cars, reach = 12) {
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i];
    if (c.wreck === 3) continue; // taken away
    const dx = c.pos[0] - pos[0], dz = c.pos[2] - pos[2];
    if (dx * dx + dz * dz < reach * reach && dx * fx + dz * fz < 3) return true;
  }
  return false;
}

/**
 * The table of a race compares three sectors: up to the first line, from there to the second, and the rest of the lap.
 * A circuit with more timing lines has shorter sectors after the second one, which nobody else is measured in: -1.
 */
export const raceSector = (sector, sectorCount) => (sectorCount <= 3 || sector < 2 ? sector : -1);

// A close car should appear immediately. Require a little more clearance
// before dropping a warning so a slow overlap does not strobe on the edge.
// Use the same value for the flank arrow, real mirrors and virtual mirror.
function warningLevel(level, previous, low, margin) {
  if (previous > .55 && level > .55 - margin) return Math.max(.551, level);
  if (previous > low && level > low - margin) return Math.max(low + .001, level);
  return level > low ? level : 0;
}

// Positive to the right. A car centred behind never lights a flank.
// The 12–16 cm release bands exceed 5 cm of jitter in either direction.
export function flankWarning(x, z, previous = 0) {
  const side = Math.abs(x);
  const same = x * previous > 0 ? Math.abs(previous) : 0;
  if (side <= (same ? .28 : .4) || Math.abs(z) >= (same ? 5.56 : 5.4)) return 0;
  const level = warningLevel(Math.min(1, (4.8 - side) / 3), same, .08, .05);
  return level ? Math.sign(x) * level : 0;
}

export function rearWarning(x, z, previous = 0) {
  if (z >= (previous ? -2.24 : -2.4) || Math.abs(x) >= (previous ? 3.56 : 3.4)) return 0;
  return warningLevel(Math.min(1, 1 + (z + 3) / 6.5), previous, .12, .025);
}

// Keep the narrow timing strip at hundredths except for close calls. A
// single timing tick is 2.5 ms. Round its magnitude before adding a sign.
export function signedSplit(seconds) {
  const secondsAbs = Math.abs(seconds);
  const ms = Math.round(secondsAbs * 1000);
  if (!ms) return "0.00";
  const places = secondsAbs < .01 ? 3 : 2;
  const value = places === 3 ? ms / 1000 : Math.round(secondsAbs * 100) / 100;
  return (seconds < 0 ? "−" : "+") + value.toFixed(places);
}

export function splitClass(seconds) {
  return seconds == null || seconds === 0 ? "done" : seconds < 0 ? "faster" : "slower";
}
