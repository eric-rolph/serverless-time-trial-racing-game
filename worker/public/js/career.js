// What a driver has done, kept on this device only. A circuit lives three days; this remembers it.
// One compact JSON value: arrays instead of names, so that 200 circuits stay far below 40 KB.
export const CAREER_KEY = "sttr-career-v1";
export const CAREER_MAX = 200;
const MEDALS = [null, "bronze", "silver", "gold"];
const OUTLINE = 22; // points of the small track outline
const DAY = 86_400_000, PERIOD = 3 * DAY;
/** The date on the player's own calendar, as a day number. */
const localDay = (at) => Math.floor((at - new Date(at).getTimezoneOffset() * 60_000) / DAY);

const int = (v, max = 2 ** 40) => (Number.isFinite(v) && v > 0 ? Math.min(max, Math.round(v)) : 0);
const blank = () => ({ v: 1, c: [], t: [0, 0, 0, 0, 0], g: 0, a: {}, s: [] });
const unsaved = "New progress is only in this tab. Keep it open and reopen Driver to retry saving.";
// Keep old, unversioned keys readable. A different car starts a separate row
// even if the same track stays live across a physics update.
const recordKey = (track, sim) => track && sim ? `${track}-${sim}` : track;

// A red flag sets finished on every running car. Only the final crossing
// sets finishTimeMs, including for a lapped driver on the cooldown lap.
function driverFinished(row, carGivenUp) {
  return Boolean(row && !row.retired && (!carGivenUp ||
    (row.finished && Number.isFinite(row.finishTimeMs) && row.finishTimeMs > 0)));
}

/** Preserve the order. An empty car can coast over the line after the driver leaves. */
export function raceResultRows(standings, carGivenUp, leftAtPlayerFlag = false) {
  return standings.map(r => r.isPlayer && (leftAtPlayerFlag || !driverFinished(r, carGivenUp))
    ? { ...r, finished: false, retired: true, disqualified: false, ruling: "" }
    : r.disqualified ? { ...r, finished: false, retired: true } : { ...r }); // no points and no places won
}

export function careerRaceResult(row, grid, carGivenUp = false) {
  const finished = driverFinished(row, carGivenUp);
  return { position: row?.pos, grid, laps: finished ? int(row.lapsDone) : 0, finished };
}

/** A closed centre line as two characters per point, for a thumbnail. */
export function packOutline(center, points = OUTLINE) {
  if (!center?.length) return "";
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, , z] of center) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const size = Math.max(x1 - x0, z1 - z0, 1);
  let out = "";
  for (let i = 0; i < points; i++) {
    const [x, , z] = center[Math.floor(i * center.length / points)];
    out += String.fromCharCode(40 + Math.round(80 * (x - x0) / size), 40 + Math.round(80 * (z - z0) / size));
  }
  return out;
}
/** The same outline as an SVG path in a box of `size` units. */
export function outlinePath(packed, size = 40) {
  if (typeof packed !== "string" || packed.length < 8) return "";
  const at = (i) => ((packed.charCodeAt(i) - 40) * size / 80);
  const p = [];
  for (let i = 0; i + 1 < packed.length; i += 2) p.push([at(i), at(i + 1)]);
  const mid = (a, b) => `${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)}`;
  let d = `M${mid(p[p.length - 1], p[0])}`;
  for (let i = 0; i < p.length; i++) d += `Q${p[i][0].toFixed(1)} ${p[i][1].toFixed(1)} ${mid(p[i], p[(i + 1) % p.length])}`;
  return d + "Z";
}

// id: [title, how to get it]. Only looks: nothing in the game waits for them.
export const ACHIEVEMENTS = Object.freeze({
  first: ["First lap", "Finish a clean lap"], bronze: ["Bronze", "Beat a bronze time"], silver: ["Silver", "Beat a silver time"],
  gold: ["Gold", "Beat a gold time"], apex: ["Faster than the house", "Beat the best house lap"], golds: ["Collector", "Gold on five circuits"],
  ten: ["Regular", "Ten clean laps on one circuit"], hundred: ["Hundred", "One hundred clean laps"], km100: ["100 km", "Drive 100 km"],
  km1000: ["1,000 km", "Drive 1,000 km"], turn: ["Student", "Improve a turn in practice"], turns: ["Perfectionist", "Improve ten turns on one circuit"],
  race: ["On the grid", "Finish a race"], win: ["Winner", "Win a race"], podiums: ["Podium regular", "Ten podium places"],
  charge: ["Charge", "Gain four places in one race"], top10: ["Top ten", "Reach a world rank in the top ten"], leader: ["Fastest of all", "Lead the standings"],
  rain: ["Rain driver", "Finish a clean lap in the wet"], streak: ["Never miss one", "Five circuits in a row"],
});

// The licence follows from the medals alone: [id, name, what the next one takes, circuits needed]
export const LICENCES = Object.freeze([
  ["none", "No licence yet", "Finish one clean lap", 1], ["rookie", "Rookie", "Beat the bronze time on a circuit", 1],
  ["bronze", "Bronze", "Beat the silver time on two circuits", 2], ["silver", "Silver", "Beat the gold time on three circuits", 3],
  ["gold", "Gold", "Be faster than the house lap on three circuits", 3], ["apex", "Apex", "", 0],
]);

export class Career {
  sim = ""; // set once the page knows which kernel it loaded
  /** @param {{getItem:Function,setItem:Function}|null} storage usually localStorage */
  constructor(storage, now = Date.now) {
    this.storage = storage;
    this.now = now;
    this.data = blank();
    this.pending = [];
    this.refresh();
  }

  read(text) {
    if (text === null) return blank();
    const raw = JSON.parse(text);
    if (raw?.v !== 1 || !Array.isArray(raw.c)) return null;
    const b = blank();
    b.c = raw.c.filter((c) => Array.isArray(c) && typeof c[0] === "string").slice(-CAREER_MAX);
    b.t = b.t.map((_, i) => int(raw.t?.[i]));
    b.g = int(raw.g);
    if (raw.a && typeof raw.a === "object") for (const id of Object.keys(ACHIEVEMENTS)) if (raw.a[id]) b.a[id] = int(raw.a[id]);
    if (Array.isArray(raw.s)) b.s = raw.s.slice(-40);
    return b;
  }
  // Another tab can finish an entire championship between two local updates.
  // Reapply only changes that failed to save, retaining their own dates and car.
  sync() {
    this.notice = "Career save unavailable. New progress stays in this tab. Reopen Driver to retry.";
    let text, latest;
    try {
      if (this.storage === undefined) this.storage = globalThis.localStorage;
      if (!this.storage) return false;
      text = this.storage.getItem(CAREER_KEY) ?? null;
      if (text !== this.saved) latest = this.read(text);
    } catch { return false; }
    if (latest === null) return false; // leave unknown versions untouched
    if (latest) {
      // Both tabs may have earned the same badge on different days.
      if (this.pending.length) for (const id of Object.keys(latest.a)) {
        if (this.data.a[id]) latest.a[id] = Math.min(latest.a[id], this.data.a[id]);
      }
      this.saved = text;
      this.data = latest;
      for (const apply of this.pending) apply();
    }
    this.notice = "";
    return true;
  }
  refresh() {
    if (!this.sync()) return false;
    if (!this.pending.length) return true;
    try {
      const text = JSON.stringify(this.data);
      this.storage.setItem(CAREER_KEY, text);
      this.saved = text;
      this.pending.length = 0;
      return true;
    } catch { this.notice = unsaved; return false; }
  }
  change(circuit, update) {
    const ready = this.sync();
    const id = recordKey(String(circuit?.id ?? "").slice(0, 16), this.sim);
    const event = { id, at: this.now(), circuit: { ...circuit } };
    const apply = () => update(event);
    const result = apply();
    // An explicit null is memory only. A denied localStorage getter may recover.
    if (this.storage !== null && result !== false) this.pending.push(apply);
    if (ready) this.refresh();
    return result;
  }

  // [0 id, 1 name, 2 last day driven, 3 best ms, 4 medal, 5 rank, 6 laps, 7 improved turns, 8 author ms, 9 outline, 10 metres, 11 period]
  row({ circuit, id, at }) {
    if (!id) return null;
    let row = this.data.c.find((c) => c[0] === id);
    if (!row) {
      row = [id, "", 0, 0, 0, 0, 0, 0, 0, "", 0, 0];
      this.data.c.push(row);
      if (this.data.c.length > CAREER_MAX) this.data.c.splice(0, this.data.c.length - CAREER_MAX);
    }
    if (circuit.name) row[1] = String(circuit.name).slice(0, 40);
    if (circuit.authorMs) row[8] = int(circuit.authorMs);
    if (circuit.outline) row[9] = String(circuit.outline).slice(0, 2 * OUTLINE);
    if (circuit.lengthM) row[10] = int(circuit.lengthM, 1e6);
    row[2] = Math.max(int(row[2]), localDay(at));
    row[11] = Math.min(row[11] || Infinity, Math.floor(at / PERIOD)); // first rotation, even after a delayed write
    return row;
  }

  /** A finished clean lap. Returns the achievements it brought. */
  lap({ circuit, ms, medal = null, rank, wet, km } = {}) {
    return this.change(circuit, event => this.creditLap(event, ms, medal, rank, wet, km));
  }
  creditLap(event, ms, medal, rank = null, wet = false, km = null) {
    const row = this.row(event);
    if (!row || !int(ms)) return [];
    row[6] = int(row[6]) + 1;
    if (!row[3] || ms < row[3]) row[3] = int(ms);
    row[4] = Math.max(row[4] | 0, Math.max(0, MEDALS.indexOf(medal)));
    if (int(rank) && row[3] === int(ms)) row[5] = int(rank);
    this.data.t[1]++;
    this.data.t[0] += int(km !== null ? km * 1000 : row[10]);
    return this.settle(event.at, { wet });
  }
  /** The place the referee gave, which arrives after the lap. */
  rank(circuit, rank) {
    const id = recordKey(String(circuit?.id ?? "").slice(0, 16), this.sim);
    const best = this.data.c.find(r => r[0] === id)?.[3];
    return this.change(circuit, event => {
      const row = this.row(event);
      if (row && int(rank) && row[3] === (best ?? 0)) row[5] = int(rank);
      return this.settle(event.at);
    });
  }
  /** A finished race. */
  race({ circuit, position, grid = null, laps = 0, finished = true } = {}) {
    return this.change(circuit, event => {
      const row = this.row(event);
      if (!row) return [];
      const t = this.data.t;
      t[2]++;
      t[0] += Math.round((row[10] || 0) * Math.max(0, laps));
      if (finished && position === 1) t[3]++;
      if (finished && position >= 1 && position <= 3) t[4]++;
      return this.settle(event.at, { finished, gained: finished && Number.isFinite(grid) ? grid - position : 0 });
    });
  }
  /** One more turn driven faster than ever before in practice. */
  turn(circuit) {
    return this.change(circuit, event => {
      const row = this.row(event);
      if (row) row[7] = int(row[7]) + 1;
      return this.settle(event.at);
    });
  }
  /** Metres driven outside counted laps. */
  drive(metres) { this.change(null, () => { this.data.t[0] += int(metres, 1e6); }); }

  // Lifetime progress counts a circuit once. Compare each PB only to the
  // house time in its own row, never to the time of another car.
  progress() {
    const tracks = new Map();
    for (const r of this.data.c) {
      const id = r[0].slice(0, 16);
      const record = tracks.get(id) ?? { medal: 0, laps: 0, turns: 0, apex: false };
      record.medal = Math.max(record.medal, r[4] | 0);
      record.laps += int(r[6]);
      record.turns += int(r[7]);
      if (r[8] && r[3] && r[3] < r[8]) record.apex = true;
      tracks.set(id, record);
    }
    return [...tracks.values()];
  }
  settle(at, { wet = false, finished = false, gained = 0 } = {}) {
    const c = this.data.c, tracks = this.progress(), t = this.data.t, got = [];
    const golds = tracks.filter((r) => r.medal === 3).length;
    const has = {
      first: t[1] > 0, bronze: c.some((r) => r[4] >= 1), silver: c.some((r) => r[4] >= 2), gold: golds > 0,
      apex: tracks.some((r) => r.apex), golds: golds >= 5, ten: tracks.some((r) => r.laps >= 10), hundred: t[1] >= 100,
      km100: t[0] >= 1e5, km1000: t[0] >= 1e6, turn: tracks.some((r) => r.turns >= 1), turns: tracks.some((r) => r.turns >= 10),
      race: finished || Boolean(this.data.a.race), win: t[3] > 0, podiums: t[4] >= 10, charge: gained >= 4,
      top10: c.some((r) => r[5] >= 1 && r[5] <= 10), leader: c.some((r) => r[5] === 1), rain: wet, streak: this.streak(at) >= 5,
    };
    for (const id of Object.keys(ACHIEVEMENTS)) {
      if (!has[id] || this.data.a[id]) continue;
      this.data.a[id] = Math.max(1, localDay(at));
      got.push(id);
    }
    return got;
  }

  /** Circuits driven in a row, one period of three days after the other, up to today. */
  streak(now = this.now()) {
    const days = new Set(this.data.c.map((r) => r[11]).filter(Boolean));
    let at = Math.floor(now / PERIOD);
    if (!days.has(at)) at--;
    let n = 0;
    while (days.has(at)) { n++; at--; }
    return n;
  }

  circuits() {
    return this.data.c.map((r) => ({ id: r[0].slice(0, 16), sim: r[0].slice(17),
      name: (r[1] || "Circuit") + (this.sim && this.sim !== r[0].slice(17) ? " · Earlier car" : ""),
      at: r[2] * DAY, ms: r[3] || null, medal: MEDALS[r[4]] ?? null,
      rank: r[5] || null, laps: r[6], turns: r[7], authorMs: r[8] || null, outline: r[9], lengthM: r[10],
      pace: r[3] && r[8] ? r[3] / r[8] : null }))
      .sort((a, b) => b.at - a.at || Number(b.sim === this.sim) - Number(a.sim === this.sim));
  }
  totals() {
    const [m, laps, races, wins, podiums] = this.data.t;
    const list = this.progress();
    return { km: m / 1000, laps, races, wins, podiums, circuits: list.length, streak: this.streak(),
      gold: list.filter((c) => c.medal === 3).length, silver: list.filter((c) => c.medal === 2).length, bronze: list.filter((c) => c.medal === 1).length };
  }
  /** { level, id, name, next, have, need, nextName }: the licence and how far it is to the one after it. */
  licence() {
    const c = this.progress(), medals = (m) => c.filter((r) => r.medal >= m).length;
    const have = [this.data.t[1] > 0 ? 1 : 0, medals(1), medals(2), medals(3), c.filter((r) => r.apex).length];
    let level = 0;
    while (level < have.length && have[level] >= LICENCES[level][3]) level++;
    const [id, name, next, need] = LICENCES[level];
    return { level, id, name, next, need, have: Math.min(need, have[level] ?? 0), nextName: LICENCES[level + 1]?.[1] ?? "" };
  }
  /** Achievements that can be counted and are still open, the nearest first: [{ title, how, have, need }]. */
  nearest(count = 3) {
    const c = this.progress(), [m, laps, races, wins, podiums] = this.data.t, most = (k) => c.reduce((a, r) => Math.max(a, r[k]), 0);
    const counted = { first: [laps, 1], bronze: [c.filter((r) => r.medal >= 1).length, 1], silver: [c.filter((r) => r.medal >= 2).length, 1], gold: [c.filter((r) => r.medal === 3).length, 1],
      race: [races, 1], turn: [most("turns"), 1], ten: [most("laps"), 10], golds: [c.filter((r) => r.medal === 3).length, 5], hundred: [laps, 100], km100: [Math.floor(m / 1000), 100],
      km1000: [Math.floor(m / 1000), 1000], turns: [most("turns"), 10], win: [wins, 1], podiums: [podiums, 10], streak: [this.streak(), 5] };
    return Object.entries(counted).filter(([id]) => !this.data.a[id]).map(([id, [have, need]], order) => ({ id, title: ACHIEVEMENTS[id][0], how: ACHIEVEMENTS[id][1], have: Math.min(have, need), need, order }))
      .sort((a, b) => b.have / b.need - a.have / a.need || a.order - b.order).slice(0, count);
  }
  achievements() {
    return Object.entries(ACHIEVEMENTS).map(([id, [title, how]]) => ({ id, title, how, day: this.data.a[id] ? this.data.a[id] * DAY : null }));
  }

  /**
   * First start: today's players already have best laps. Each is counted once.
   * An old lap says how fast it was, but not where or when.
   */
  adopt(circuit, bestMs, medal = null) {
    return this.change(circuit, event => {
      if (this.data.g) return false;
      this.data.g = 1;
      for (const [id, ms] of this.storedLaps()) {
        if (id === event.id || this.data.c.some((c) => c[0] === id)) continue;
        this.data.c.unshift([id, "Earlier circuit", 0, ms, 0, 0, 1, 0, 0, "", 0, 0]);
        this.data.t[1]++;
      }
      if (int(bestMs) && !this.data.c.some(c => c[0] === event.id && c[3])) this.creditLap(event, bestMs, medal);
      return true;
    });
  }
  storedLaps() {
    const found = new Map();
    try {
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        const id = /^sttr-best-([0-9a-f]{16}(?:-[0-9a-f]{16})?)(?!.*-wet$)/.exec(key)?.[1];
        const ticks = id && Number(/^\{"lapTicks":(\d+)/.exec(this.storage.getItem(key).slice(0, 40))?.[1]);
        if (ticks > 4000) found.set(id, Math.min(found.get(id) ?? Infinity, Math.round(ticks * 2.5)));
      }
    } catch { /* No storage: nothing to adopt. */ }
    return found;
  }
}
