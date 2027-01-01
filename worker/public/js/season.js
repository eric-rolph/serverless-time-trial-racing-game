// A season against the seven rivals: six rounds, one on each circuit of the three-day rotation. It is kept in this
// browser only.
//
// A round may be driven up to three times and the best try counts, with the whole field as it finished then. A round that
// nobody drove here is worked out for the rivals with a fixed seed, so it looks the same whenever it is opened.

import { resolveTeamLivery } from "./liveries.js";
import { CAST, pickCast, seeded, spread } from "./rival-pace.js";

export const SEASON_KEY = "sttr-season-v1";
export const SEASON_ROUNDS = 6;
export const SEASON_TRIES = 3;
export const POINTS = Object.freeze([25, 18, 15, 12, 10, 8, 6, 4]);
export const FASTEST_LAP_POINT = 1;
export const ROUND_MS = 3 * 86400 * 1000;

/** The same lap earns the bonus and the results badge. Ties follow final order. */
export function fastestFinisher(rows) {
  let fast = null;
  for (const r of rows) {
    if (!r.retired && r.bestLapMs > 0 && r.bestLapMs < (fast?.bestLapMs ?? Infinity)) fast = r;
  }
  return fast;
}

/** More points first. Level on points: more wins, then more second places, and so on. */
export function byPoints(a, b) {
  if (a.points !== b.points) return b.points - a.points;
  for (let p = 1; p <= 8; p++) {
    const more = b.places.filter((q) => q === p).length - a.places.filter((q) => q === p).length;
    if (more) return more;
  }
  return 0;
}

const ME = "player";
const HISTORY = 12; // old seasons that are remembered

/** Number of the three-day circuit that ends at `nextRotationMs`, or that is on at `nowMs`. */
export const periodOf = ({ nextRotationMs = null, nowMs = Date.now() } = {}) =>
  Number.isFinite(nextRotationMs) ? Math.round(nextRotationMs / ROUND_MS) - 1 : Math.floor(nowMs / ROUND_MS);

const store = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const whole = (v, or = 0) => (Number.isInteger(v) ? v : or);

// Save one copy of the last successful result. A damaged primary stays in
// place, with the copy taking over until the primary is repaired or cleared.
export const SEASON_COPY_KEY = SEASON_KEY + "-copy";
const temporary = "Season progress is available only in this tab. Browser storage is unavailable.";
const emptySeason = () => ({ v: 1, n: 1, start: null, field: [], rounds: [], duels: {}, heat: {}, goals: 0, old: [], hurt: {} });
const driverId = (s) => typeof s === "string" && s.length > 0 && !Object.hasOwn(Object.prototype, s);
const drivers = (ids) => Array.isArray(ids) && ids.every(driverId) && new Set(ids).size === ids.length;
const count = (n) => Number.isSafeInteger(n) && n >= 0;
function records(value, valid) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, v]) => driverId(id) && valid(v)));
}

// Never guess points or disqualifications from a partial classification.
// Older v1 saves can lack optional rivalry, injury and history fields.
function readSeason(text) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (d?.v !== 1 || !count(d.n) || !d.n || !drivers(d.field) || d.field.includes(ME) ||
      !Array.isArray(d.rounds) || d.rounds.length > SEASON_ROUNDS ||
      (d.start === null ? d.rounds.length : !count(d.start) || !d.field.length || !d.rounds.length)) return null;
  // A hole in a stored schedule is a broken save. Only open() can
  // simulate a missed round, and only after the last saved classification.
  if (!d.rounds.every(r => count(r?.n))) return null;
  d.rounds.sort((a, b) => a.n - b.n);
  for (const [i, r] of d.rounds.entries()) {
    if (r.n !== i ||
        !drivers(r.ids) || !r.ids.includes(ME) || d.field.some(id => !r.ids.includes(id)) ||
        !drivers(r.out) || r.out.some(id => !r.ids.includes(id)) || (r.missed && !r.out.includes(ME)) ||
        typeof r.fast !== "string" || (r.fast && (!r.ids.includes(r.fast) || r.out.includes(r.fast))) ||
        typeof r.circuit !== "string" ||
        !count(r.tries) || r.tries > SEASON_TRIES || (r.missed ? r.tries !== 0 : r.tries === 0)) return null;
  }
  d.duels = records(d.duels, v => Array.isArray(v) && v.length === 2 && v.every(count));
  d.heat = records(d.heat, Number.isFinite);
  d.hurt = records(d.hurt, count);
  d.goals = count(d.goals) ? d.goals : 0;
  d.old = Array.isArray(d.old) ? d.old.filter(r => count(r?.n) && count(r.place) && count(r.points) &&
    typeof r.champion === "string").slice(-HISTORY) : [];
  return d;
}

export class Season {
  constructor({ storage = store(), playerTeamId = "valenza" } = {}) {
    this.storage = storage;
    this.playerTeamId = playerTeamId;
    this.now = null;  // the round that can be driven: { period, circuit }
    this.goal = null; // what the player wants from the next race
    this.data = this._load();
  }

  _load() {
    this.notice = "";
    this.slot = SEASON_KEY;
    try {
      if (!this.storage) throw new Error("No season storage");
      this.saved = this.storage.getItem(SEASON_KEY);
      if (this.saved === null) return emptySeason();
      const current = readSeason(this.saved);
      if (current) return current;
      this.slot = SEASON_COPY_KEY;
      this.damaged = this.saved;
      this.saved = this.storage.getItem(this.slot);
      const copy = readSeason(this.saved);
      if (copy || this.saved === null) {
        this.notice = copy ? "Recovered your season from the local backup. The original save is unchanged."
          : "Your season could not be read. Apex will keep new results separately on this device.";
        return copy ?? emptySeason();
      }
      this.notice = "Neither season save could be read. Both are unchanged. New results stay in this tab.";
    } catch { this.notice = temporary; }
    this.slot = null;
    return emptySeason();
  }

  _save() {
    if (!this.slot) return;
    try {
      // A stopped tab can wake up after another race has been saved.
      if (this.storage.getItem(this.slot) !== this.saved ||
          (this.slot === SEASON_COPY_KEY && this.storage.getItem(SEASON_KEY) !== this.damaged)) {
        this.notice = "Season progress changed in another tab. This tab’s new results are unsaved. Reload to see the saved standings.";
        this.slot = null;
        return;
      }
      const text = JSON.stringify(this.data);
      this.storage.setItem(this.slot, text);
      this.saved = text;
      if (this.slot === SEASON_COPY_KEY) {
        this.notice = "Season saved to the local backup. The original save is unchanged.";
      } else {
        this.notice = "";
        try { this.storage.setItem(SEASON_COPY_KEY, text); }
        catch { this.notice = "Season saved. Browser storage could not hold a backup."; }
      }
    } catch { this.notice = temporary; }
  }

  /** Tell the season which circuit is on. Rounds that have gone by without the player are worked out here. */
  open({ period, circuit = "" }) {
    this.now = { period, circuit };
    const d = this.data;
    if (d.start === null) return this.view();
    let changed = false;
    for (let n = 0; n < SEASON_ROUNDS && d.start + n < period; n++) {
      if (d.rounds.some((r) => r.n === n)) continue;
      d.rounds.push(this._missed(n));
      changed = true;
    }
    if (changed) { d.rounds.sort((a, b) => a.n - b.n); this._save(); }
    return this.view();
  }

  /** The original seven used to score unattended rounds. Actual races use the chosen team and grid size. */
  field() {
    if (this.data.field.length) return this.data.field;
    return pickCast(7, this.playerTeamId).map((p) => p.id);
  }

  _over() { return this.data.start !== null && this.now !== null && this.now.period >= this.data.start + SEASON_ROUNDS; }

  // Call when the grid is formed and after scoring. If the event changes
  // mid-race, let the existing grid finish, then close it to new starts.
  checkRotation(livePeriod) {
    if (this.now && this.now.period !== livePeriod) this.now.closed = true;
  }

  // A clock correction or a stale page must not reopen a past result.
  // Even the latest round is closed if a later visit marked it missed.
  stale(period = this.now?.period) {
    if (this.now?.closed && period === this.now.period) return true;
    const last = this.data.rounds.at(-1);
    if (!last || !Number.isInteger(period)) return false;
    const n = period - this.data.start;
    return n < last.n || (n === last.n && Boolean(last.missed));
  }

  /** The next grid is chosen before record() closes the previous season. */
  absent() { return this._over() ? [] : Object.keys(this.data.hurt); }

  _advanceAbsences() {
    const { hurt } = this.data;
    for (const id in hurt) if (--hurt[id] <= 0) delete hurt[id];
  }

  /** Pick a nearby championship rival who will start this race, including reserves. */
  goals(gridPlace = null, rivals = pickCast(7, this.playerTeamId, this.absent()).map(p => p.id)) {
    const table = this._table().filter(r => r.isPlayer || rivals.includes(r.id));
    const me = table.findIndex(r => r.isPlayer);
    const target = this.goal?.type === "beat" && rivals.includes(this.goal.rival) ? this.goal.rival
      : (table[me - 1] ?? table[me + 1])?.id ?? rivals[0];
    const place = Math.max(1, (gridPlace ?? 5) - 1);
    return [
      ...(target ? [{ type: "beat", rival: target, text: `Finish ahead of ${this._who(target).name}` }] : []),
      { type: "clean", text: "Finish without touching another car" },
      { type: "gain", place, text: gridPlace === 1 ? "Win from first place" : `Finish higher than you start${gridPlace ? `, P${place} or better` : ""}` },
    ];
  }

  setGoal(goal) {
    this.goal = goal && ["beat", "clean", "gain"].includes(goal.type) ? { ...goal } : null;
    return this.goal;
  }

  /** A withdrawn opponent cancels the goal. Only the player can choose another. */
  checkGoal(rivals) {
    if (this.goal?.type !== "beat" || rivals.includes(this.goal.rival)) return "";
    const name = driverId(this.goal.rival) ? this._who(this.goal.rival).name : "Your rival";
    this.goal = null;
    return `Goal cleared. ${name} is not on this grid.`;
  }

  /** May a race on this circuit still count? */
  triesLeft(period = this.now?.period) {
    const d = this.data;
    if (this.stale(period)) return 0;
    if (d.start === null || period >= d.start + SEASON_ROUNDS) return SEASON_TRIES;
    const r = d.rounds.find((q) => q.n === period - d.start);
    return r?.missed ? 0 : SEASON_TRIES - (r?.tries ?? 0);
  }

  /**
   * A race is over. `rows` is the classification with penalties applied: { id, isPlayer, pos, gridSlot, bestLapMs, retired, hurt }.
   * hurt 3 misses three races, more than that the rest of the season.
   * Returns what it means for the season; `counted` is false when the three tries were used up.
   */
  record({ period = this.now?.period, circuit = this.now?.circuit ?? "", playerTeamId = this.playerTeamId,
    rows, contacts = 0, fights = null, livePeriod = period }) {
    const d = this.data;
    if (!Number.isInteger(period) || this.stale(period) || !Array.isArray(rows) || rows.length < 2) return null;
    if (d.start !== null && period >= d.start + SEASON_ROUNDS) this._close();
    if (d.start === null) { d.start = period; d.field = pickCast(7, playerTeamId).map((p) => p.id); }
    this.open({ period, circuit });
    const n = period - d.start;
    if (n < 0) return null;
    const order = rows.slice().sort((a, b) => a.pos - b.pos), mine = order.find((r) => r.isPlayer);
    const ids = order.map((r) => (r.isPlayer ? ME : r.id)), out = order.filter((r) => r.retired).map((r) => (r.isPlayer ? ME : r.id));
    const quickest = fastestFinisher(order);
    const fast = quickest?.isPlayer ? ME : quickest?.id ?? "";
    // Whoever of the seven was not in this race is classed behind it, without points
    for (const id of d.field) if (!ids.includes(id)) { ids.push(id); out.push(id); }

    const place = mine ? ids.indexOf(ME) + 1 : 0, beaten = [], lostTo = [];
    for (const r of order) {
      if (r.isPlayer || !mine) continue;
      const w = (d.duels[r.id] ??= [0, 0]);
      const ahead = !mine.retired && (r.retired || r.pos > mine.pos);
      w[ahead ? 0 : 1]++;
      (ahead ? beaten : lostTo).push(r.id);
    }

    // Whoever fought with you is remembered, and slowly forgotten again
    for (const id in d.heat) d.heat[id] = Math.round(d.heat[id] * 60) / 100;
    for (const id in fights ?? {}) if (this._who(id)) d.heat[id] = Math.min(99, Math.round(((d.heat[id] ?? 0) + fights[id].sec / 20 + fights[id].swaps * 1.5) * 100) / 100);

    const goalNotice = this.checkGoal(order.filter(r => !r.isPlayer).map(r => r.id));
    const g = this.goal;
    let goal = null;
    if (g && mine) {
      const done = !mine.retired && (g.type === "beat" ? beaten.includes(g.rival) : g.type === "clean" ? contacts === 0
        : place < (Number.isInteger(mine.gridSlot) ? mine.gridSlot + 1 : g.place + 1) || (mine.gridSlot === 0 && place === 1));
      if (done) d.goals++;
      goal = { ...g, done };
      this.goal = null;
    }

    let round = d.rounds.find((r) => r.n === n);
    const had = round ? this._scoreOf(round, ME) : 0;
    const counted = !round || (!round.missed && round.tries < SEASON_TRIES);
    let improved = false;
    if (counted) {
      const now = { n, circuit, ids, out, fast, tries: (round?.tries ?? 0) + 1 };
      improved = !round || this._scoreOf(now, ME) > had || (this._scoreOf(now, ME) === had && place < round.ids.indexOf(ME) + 1);
      if (improved) {
        if (round) d.rounds[d.rounds.indexOf(round)] = now; else d.rounds.push(now);
        round = now;
      } else round.tries++;
      d.rounds.sort((a, b) => a.n - b.n);
    }
    this._advanceAbsences();
    for (const r of order) if (!r.isPlayer && r.hurt >= 3) d.hurt[r.id] = Math.max(d.hurt[r.id] ?? 0, r.hurt === 3 ? 3 : 999);
    this._save();
    this.checkRotation(livePeriod);
    return { round: n + 1, place, points: this._scoreOf(round, ME), counted, improved, triesLeft: this.triesLeft(period), goal, goalNotice, beaten, lostTo, rival: this.rival(), view: this.view() };
  }

  /** The driver the player has fought most lately: { id, code, name, ahead, behind }, or null when nobody stands out yet. */
  rival() {
    let id = "", most = 3;
    for (const k in this.data.heat) if (this.data.heat[k] > most && this._who(k)) { most = this.data.heat[k]; id = k; }
    if (!id) return null;
    const who = this._who(id), [ahead, behind] = this.data.duels[id] ?? [0, 0];
    return { id, code: who.code, name: who.name, ahead, behind };
  }

  /** What the engineer says about him before the start. */
  rivalLine(rows = null) {
    const r = this.rival();
    if (!r || (rows && !rows.some((q) => q.id === r.id))) return "";
    const score = r.ahead > r.behind ? `${r.ahead} to ${r.behind} for you so far` : r.ahead < r.behind ? `${r.behind} to ${r.ahead} for ${r.code} so far` : `${r.ahead} all so far`;
    return `${r.code} is your rival, ${score}.`;
  }

  /** Everything a page needs to show the season. */
  view() {
    const d = this.data, over = this._over(), stale = this.stale();
    // Practice and older pages show the latest saved classification.
    const snapshot = !this.now || stale;
    const current = d.start === null ? 0 : snapshot ? d.rounds.at(-1)?.n ?? 0 :
      Math.max(0, this.now.period - d.start);
    const rounds = Array.from({ length: SEASON_ROUNDS }, (_, n) => {
      const r = d.rounds.find((q) => q.n === n);
      return {
        n: n + 1,
        state: r ? (r.missed ? "missed" : "done") : n === current ? "open" : "ahead",
        circuit: r?.circuit || (!snapshot && n === current ? this.now.circuit : ""),
        place: r && !r.missed ? r.ids.indexOf(ME) + 1 : 0, points: r ? this._scoreOf(r, ME) : 0,
        retired: Boolean(r && !r.missed && r.out.includes(ME)),
        winner: r && !r.out.includes(r.ids[0]) ? this._who(r.ids[0]).name : "", tries: r?.tries ?? 0,
      };
    });
    const table = this._table();
    let notice = this.notice;
    if (stale) {
      const next = notice === temporary ? "Reloading will lose unsaved results."
        : this.now.closed ? "Reload to race the current circuit." : "Check your clock and reload.";
      notice = `This round has closed. ${next} ${notice}`.trim();
    }
    return {
      season: d.n, round: Math.min(SEASON_ROUNDS, current + 1), rounds, table, over,
      place: table.findIndex((r) => r.isPlayer) + 1, triesLeft: over || stale ? 0 : this.triesLeft(d.start + current), goal: this.goal, goalsDone: d.goals,
      champion: over ? table[0] : null, old: d.old, snapshot, notice,
    };
  }

  _scoreOf(round, id) {
    if (round.out.includes(id)) return 0;
    const at = round.ids.indexOf(id);
    return at < 0 ? 0 : (POINTS[at] ?? 0) + (round.fast === id ? FASTEST_LAP_POINT : 0);
  }

  _who(id) {
    if (id === ME) return { name: "You", code: "YOU", teamId: this.playerTeamId };
    return CAST.find((p) => p.id === id) ?? { id, name: id, code: id.slice(0, 3).toUpperCase(), teamId: "" };
  }

  _table() {
    const d = this.data, ids = [ME, ...this.field()];
    for (const r of d.rounds) for (const id of r.ids) if (!ids.includes(id)) ids.push(id); // a stand-in scores for himself
    const rows = ids.map((id, i) => {
      const who = this._who(id), places = d.rounds.filter((r) => r.ids.includes(id) && !r.out.includes(id)).map((r) => r.ids.indexOf(id) + 1);
      const duel = d.duels[id] ?? [0, 0];
      return {
        id, isPlayer: id === ME, you: id === ME, name: who.name, code: who.code, teamId: who.teamId, team: who.teamId ? resolveTeamLivery(who.teamId).shortName : "", i,
        points: d.rounds.reduce((sum, r) => sum + this._scoreOf(r, id), 0), wins: places.filter((p) => p === 1).length,
        places: places.sort((a, b) => a - b), aheadOf: duel[0], behind: duel[1],
      };
    });
    rows.sort((a, b) => byPoints(a, b) || a.i - b.i);
    return rows.map(({ i: _i, places, ...r }, k) => ({ pos: k + 1, best: places[0] ?? 0, ...r }));
  }

  /** A round without the player: the rivals in an order that fits how fast they are, always the same for the same round. */
  _missed(n) {
    const d = this.data, rand = seeded((d.start + n) * 7919 + 17);
    const away = d.field.filter(id => Object.hasOwn(d.hurt, id));
    // Only a complete roster identifies the original player team after a livery change.
    const regulars = CAST.filter(p => !p.reserve);
    const omitted = regulars.filter(p => !d.field.includes(p.id));
    const grid = away.length && regulars.length === d.field.length + 1 && omitted.length === 1
      ? pickCast(d.field.length, omitted[0].teamId, Object.keys(d.hurt)) : [];
    // Keep each team's seeded draws in its original slot, even if no reserve can start.
    const runs = d.field.map((id) => {
      const regular = this._who(id);
      const p = away.includes(id) ? grid.find(r => r.reserve && r.teamId === regular.teamId) : regular;
      const pace = p?.pace ?? 0, t = pace + 0.9 * spread(rand), out = rand() < 0.03;
      return { id: p?.id, t: t + (out ? 100 : 0), out, lap: pace + 0.6 * spread(rand) };
    }).filter(r => r.id);
    runs.sort((a, b) => a.t - b.t);
    const fast = runs.filter((r) => !r.out).sort((a, b) => a.lap - b.lap)[0];
    this._advanceAbsences();
    return { n, circuit: "", ids: [...runs.map((r) => r.id), ME, ...away], out: [...runs.filter((r) => r.out).map((r) => r.id), ME, ...away], fast: fast?.id ?? "", tries: 0, missed: true };
  }

  /** The season is over: remember how it ended and start the next one. */
  _close() {
    const d = this.data;
    for (let n = 0; n < SEASON_ROUNDS; n++) if (!d.rounds.some((r) => r.n === n)) d.rounds.push(this._missed(n));
    const t = this._table(), me = t.find((r) => r.isPlayer);
    d.old.push({ n: d.n, place: me.pos, points: me.points, champion: t[0].isPlayer ? "You" : t[0].name });
    d.old = d.old.slice(-HISTORY);
    d.n = whole(d.n, 1) + 1;
    d.start = null;
    d.field = [];
    d.rounds = [];
    d.goals = 0;
    d.hurt = {};
  }
}
