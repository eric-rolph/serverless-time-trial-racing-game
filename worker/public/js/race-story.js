// What happened in a race: places over the laps, every pass that lasted, the fights, and a short report made of it.
// It only watches the race. Nothing here changes how anybody drives.

export const PLAYER_ID = "__player__";
const LOOK_SEC = 0.25;
const LASTS_SEC = 1.6;     // a place is won when it is still held after this
const CLOSE_SEC = 0.75;    // two cars this near fight each other
const POINTS_PER_LAP = 12; // of the chart
const MAX_EVENTS = 160, EVENTS_PER_LAP = 12; // a full Grand Prix holds more than a short race

const nth = (n) => ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"][n] ?? `${n}th`;
const times = (n, one, many = `${one}s`) => `${["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][n] ?? n} ${n === 1 ? one : many}`;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const playerDistance = r => r.playerFinishTimeMs != null ? 1e9 - r.playerFinishTimeMs : r.playerTotalDist;

export class RaceStory {
  constructor(race) {
    this.race = race;
    this.reset();
  }

  reset() {
    this.events = [];            // { lap, t, type, who, other, place }
    this.chart = [];             // { at: laps of the leader, ids: order }
    this.neutral = [];           // [from, to] in laps, for the chart
    this._held = [];             // the order everybody has agreed on
    this._new = new Map();       // who|other -> since when
    this.pairs = new Map();      // who|other, sorted -> { a, b, sec, swaps, place, lap }
    this._next = 0;
    this._look = 0;
    this._was = new Map();       // id -> what he was doing
    this._lead = new Map();      // id -> laps led
    this._leadLaps = 0;
    this._sc = false;
  }

  _entries() {
    const r = this.race, out = [];
    if (!r._ghostPlayer) out.push({ id: PLAYER_ID, code: "You", d: playerDistance(r), v: r.playerPrevSpeed, pit: r.playerInPits, gone: r.playerFinishTimeMs != null });
    for (const c of r.cars) if (!c.retired) out.push({ id: c.profile.id, code: c.profile.code, d: c.finished ? 1e9 - c.finishTimeMs : c.totalDist, v: c.v, pit: c.pitPhase !== "track", gone: c.finished });
    return out.sort((a, b) => b.d - a.d);
  }

  _add(type, who, other = "", place = 0, lap = 0, more = null) {
    if (this.events.length < Math.max(MAX_EVENTS, EVENTS_PER_LAP * this.race.totalLaps)) this.events.push({ type, who, other, place, lap, t: this.race.raceElapsedMs * 0.001, ...more });
  }

  /** Called with every step of a running race. */
  step(dt) {
    this._look -= dt;
    if (this._look > 0) return;
    const passed = LOOK_SEC - this._look, r = this.race, L = r.geom.totalLen;
    this._look = LOOK_SEC;
    const now = this._entries(), t = r.raceElapsedMs * 0.001;
    if (!now.length || !(L > 0)) return;
    const front = now.find((e) => !e.gone);
    if (!front) return;
    const at = front.d / L, lap = Math.max(1, Math.floor(at) + 1), sc = r.sc?.on === true;
    if (!r._alone && now[0] === front && at < r.totalLaps) this._lead.set(front.id, (this._lead.get(front.id) ?? 0) + passed * front.v / L);
    if (at >= this._next) {
      const order = now.map(e => e.id);
      // Cars ignore the player in the pit lane or while simulating the
      // remaining finishers. The timing chart must still show their place.
      if (r._ghostPlayer && !r.playerOut && !r.playerCarTaken && (!r._alone || r.playerFinishTimeMs != null)) {
        const distance = playerDistance(r);
        const behind = now.findIndex(e => e.d <= distance);
        order.splice(behind < 0 ? order.length : behind, 0, PLAYER_ID);
      }
      this.chart.push({ at: Math.min(at, r.totalLaps), ids: order });
      this._next = (Math.floor(at * POINTS_PER_LAP) + 1) / POINTS_PER_LAP;
    }
    // Fast-forward can fill the classification and chart. The live
    // battle history already ended at the flag, as it did for spectators
    // who watched the cooldown.
    if (r._alone) return;
    if (sc !== this._sc) {
      this._sc = sc;
      if (sc) { this.neutral.push([at, at]); this._add("safety", "", "", 0, lap); }
    }
    if (sc) this.neutral.at(-1)[1] = at;

    const ids = now.map((e) => e.id), held = this._held;
    if (!held.length) { held.push(...ids); return; }
    for (let k = held.length - 1; k >= 0; k--) if (!ids.includes(held[k])) held.splice(k, 1); // out of the race
    for (const id of ids) if (!held.includes(id)) held.push(id);
    // Who is ahead of somebody he was behind, and still is after a while?
    const place = new Map(ids.map((id, k) => [id, k]));
    for (let k = 1; k < held.length; k++) {
      const who = held[k], other = held[k - 1], key = `${who}|${other}`;
      if (place.get(who) > place.get(other)) { this._new.delete(key); continue; }
      const since = this._new.get(key);
      if (since === undefined) { this._new.set(key, t); continue; }
      if (t - since < LASTS_SEC) continue;
      this._new.delete(key);
      held[k - 1] = who; held[k] = other;
      const a = now[place.get(who)], b = now[place.get(other)];
      const how = b.pit || t - (this._was.get(other)?.pit ?? -99) < 12 ? "stop" : a.pit || a.gone || b.gone || t < 25 ? "" : "pass";
      const slip = this._was.get(other)?.slip ?? -99;
      if (how !== "" || t < 25) this._add(how || "start", who, other, k, lap, { forced: how === "pass" && t - slip < 7 });
      if (how === "pass") this._pair(who, other).swaps++;
      if (k === 1 && (how || t > 25)) this._add("lead", who, other, 1, lap);
    }
    // Fights: neighbours on the road, close together for a long time
    for (let k = 1; k < now.length; k++) {
      const a = now[k - 1], b = now[k];
      if (a.gone || a.pit || b.pit || sc || t < 20 || (a.d - b.d) > CLOSE_SEC * Math.max(15, b.v)) continue;
      const p = this._pair(a.id, b.id);
      p.sec += passed;
      p.place = Math.min(p.place || 9, k);
      if (p.to !== lap) p.laps++;
      p.to = lap;
    }
    // Slips and stops of the rivals
    for (const c of r.cars) {
      const w = this._was.get(c.profile.id) ?? { slip: -99, pit: -99, slips: 0, busy: false, out: false };
      this._was.set(c.profile.id, w);
      const busy = c.slipKind > 0 || c.spinTimer > 0.4;
      if (busy && !w.busy) w.slips++;
      if (busy) w.slip = t;
      w.busy = busy;
      if (c.pitPhase !== "track") w.pit = t;
      if (c.retired && !w.out) { w.out = true; this._add("out", c.profile.id, "", 0, lap); }
    }
    if (r.playerInPits) { const w = this._was.get(PLAYER_ID) ?? {}; w.pit = t; this._was.set(PLAYER_ID, w); }
  }

  _pair(a, b) {
    const [x, y] = a < b ? [a, b] : [b, a], key = `${x}|${y}`;
    let p = this.pairs.get(key);
    if (!p) this.pairs.set(key, (p = { a: x, b: y, sec: 0, swaps: 0, place: 0, laps: 0, to: 0 }));
    return p;
  }

  name(id) {
    if (id === PLAYER_ID) return "you";
    const c = this.race.cars.find((q) => q.profile.id === id);
    return c ? c.profile.name.split(" ").at(-1) : "";
  }

  /** The fights that were worth watching, best first. */
  fights() {
    return [...this.pairs.values()].map((p) => ({ ...p, score: p.sec / 10 + p.swaps * 4 + (p.a === PLAYER_ID || p.b === PLAYER_ID ? 3 : 0) + Math.max(0, 4 - p.place) }))
      .filter((p) => p.sec > 12 || p.swaps > 1).sort((x, y) => y.score - x.score);
  }

  /** What the season keeps: with whom the player fought. */
  playerFights() {
    const out = {};
    for (const p of this.pairs.values()) {
      if (p.a !== PLAYER_ID && p.b !== PLAYER_ID) continue;
      out[p.a === PLAYER_ID ? p.b : p.a] = { sec: Math.round(p.sec), swaps: p.swaps };
    }
    return out;
  }

  /** Three to five sentences about the race, most important first. `rows`: the classification. */
  report(rows) {
    const out = [], ev = this.events, laps = this.race.totalLaps, N = (id) => this.name(id);
    const say = (id) => (id === PLAYER_ID ? "You" : N(id));
    const idOf = (r) => (r.isPlayer ? PLAYER_ID : r.id), win = rows[0] ? idOf(rows[0]) : "", me = rows.find((r) => r.isPlayer);
    const passes = ev.filter((e) => e.type === "pass"), leads = ev.filter((e) => e.type === "lead");
    // A sampled position chart can trail the flag. Describe a penalty
    // reversal only if the unadjusted times on the winning lap prove it.
    const last = leads.at(-1), winner = rows[0];
    const timed = r => r?.finished && !r.retired && r.lapsDone > 0 &&
      Number.isFinite(r.finishTimeMs) && r.finishTimeMs > 0;
    let first = winner;
    if (timed(winner)) {
      for (const r of rows) {
        if (timed(r) && r.lapsDone === winner.lapsDone && r.finishTimeMs < first.finishTimeMs) first = r;
      }
    }
    const adjusted = r => r.finishTimeMs + 1000 * (r.penaltySec ?? 0);
    if (first !== winner && adjusted(first) > adjusted(winner)) {
      out.push(`${say(idOf(first))} crossed the line first, but with penalties the win goes to ${N(win)}.`);
    } else if (win && last && last.who === win) {
      const left = laps - last.lap, forced = passes.some((e) => e.who === last.who && e.other === last.other && e.lap === last.lap && e.forced);
      const byStop = !passes.some((e) => e.who === last.who && e.other === last.other && e.lap === last.lap);
      out.push(`${say(win)} took the lead ${left <= 0 ? "on the last lap" : `on lap ${last.lap}`}${byStop ? "" : forced ? `, after a mistake by ${N(last.other)},` : ` from ${N(last.other)}`} and kept it.`);
    } else if (win) {
      const alone = !leads.length && this._lead.size === 1 && this._lead.has(win);
      out.push(alone ? `${say(win)} led from start to finish.` : `${say(win)} won.`);
    }
    if (leads.length > 1) {
      let most = "", share = 0;
      for (const [id, n] of this._lead) if (n > share) { share = n; most = id; }
      out.push(`The lead changed ${times(leads.length, "time")}.${most && most !== win ? ` ${say(most)} led for longest.` : ""}`);
    }
    if (me) {
      const won = passes.filter((e) => e.who === PLAYER_ID).length, lost = passes.filter((e) => e.other === PLAYER_ID).length;
      if (won || lost) out.push(`You passed ${times(won, "car")} on the track and were passed ${lost === 1 ? "once" : lost ? times(lost, "time") : "by nobody"}.`);
    }
    const f = this.fights()[0];
    if (f) {
      const [x, y] = f.b === PLAYER_ID ? [f.b, f.a] : [f.a, f.b], laps = Math.max(1, f.laps);
      out.push(`Best fight: ${N(x)} and ${N(y)} ${laps > 1 ? `over ${times(laps, "lap")}` : "on one lap"}${f.swaps > 1 ? `, with ${times(f.swaps, "pass", "passes")}` : ""}, for ${nth(Math.max(1, f.place))} place.`);
    }
    const s = ev.find((e) => e.type === "safety");
    if (s) out.push(`The safety car came out on lap ${s.lap} and brought everybody together again.`);
    for (const e of ev) if (e.type === "out" && out.length < 6) out.push(`${N(e.who)} was out on lap ${e.lap}.`);
    const wild = [...this._was].filter(([, w]) => w.slips > 2).sort((a, b) => b[1].slips - a[1].slips)[0];
    if (wild && out.length < 5) out.push(`${N(wild[0])} made ${times(wild[1].slips, "mistake")}, more than anybody else.`);
    return out.map(cap).slice(0, 6);
  }

  /** The chart: one line per car, places from top to bottom, laps from left to right. Returns SVG text. */
  svg(rows, colourOf, { width = 560, rowH = 20 } = {}) {
    const laps = this.race.totalLaps, n = rows.length, left = 26, right = 44, top = 8, h = top + n * rowH + 20;
    const X = (at) => left + (width - left - right) * Math.min(1, at / laps), Y = (k) => top + rowH * (k + 0.5);
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    let out = `<svg viewBox="0 0 ${width} ${h}" role="img" aria-label="Places over the laps" xmlns="http://www.w3.org/2000/svg">`;
    for (const [a, b] of this.neutral) out += `<rect class="sc" x="${X(a).toFixed(1)}" y="${top}" width="${Math.max(2, X(b) - X(a)).toFixed(1)}" height="${n * rowH}"/>`;
    const every = laps > 50 ? 10 : laps > 20 ? 5 : laps > 10 ? 2 : 1;
    for (let l = 0; l <= laps; l += every) out += `<path class="grid" d="M${X(l).toFixed(1)} ${top}V${top + n * rowH}"/>${l ? `<text class="ax" x="${X(l).toFixed(1)}" y="${h - 5}" text-anchor="middle">${l}</text>` : `<text class="ax" x="${left}" y="${h - 5}" text-anchor="middle">Lap</text>`}`;
    for (let k = 0; k < n; k++) out += `<text class="ax" x="${left - 9}" y="${Y(k) + 4}" text-anchor="end">${k + 1}</text>`;
    const draw = rows.map((r, k) => ({ r, k, id: r.isPlayer ? PLAYER_ID : r.id })).sort((a, b) => (a.r.isPlayer ? 1 : 0) - (b.r.isPlayer ? 1 : 0));
    for (const { r, k, id } of draw) {
      let d = "", was = -1, lastAt = 0;
      for (const p of this.chart) {
        const at = p.ids.indexOf(id);
        if (at < 0) break;
        const x = X(p.at);
        if (was < 0) d = `M${x.toFixed(1)} ${Y(at)}`;
        else if (at !== was) { const x0 = X(lastAt); d += `L${x0.toFixed(1)} ${Y(was)}C${((x0 + x) / 2).toFixed(1)} ${Y(was)} ${((x0 + x) / 2).toFixed(1)} ${Y(at)} ${x.toFixed(1)} ${Y(at)}`; }
        was = at; lastAt = p.at;
      }
      if (!d) continue;
      if (!r.retired) d += `L${X(lastAt).toFixed(1)} ${Y(was)}L${(X(laps) + 4).toFixed(1)} ${Y(k)}`;
      else d += `L${X(lastAt).toFixed(1)} ${Y(was)}`;
      out += `<path class="${r.isPlayer ? "line you" : "line"}" style="stroke:${esc(colourOf(r))}" d="${d}"/>`;
      if (!r.retired) out += `<text class="${r.isPlayer ? "who you" : "who"}" x="${(X(laps) + 8).toFixed(1)}" y="${Y(k) + 4}">${esc(r.isPlayer ? "You" : r.code)}</text>`;
    }
    for (const e of this.events) {
      if (e.type !== "stop" && e.type !== "out") continue;
      const id = e.type === "out" ? e.who : e.other;
      if (e.type === "out") {
        const last = this.chart.filter((q) => q.ids.includes(id)).at(-1);
        if (last) out += `<text class="ax" x="${X(last.at).toFixed(1)}" y="${Y(last.ids.indexOf(id)) + 4}">×</text>`;
      } else {
        const p = this.chart.find((q) => q.at >= Math.max(0, e.lap - 1) && q.ids.includes(id));
        if (p) out += `<circle class="stop" cx="${X(p.at).toFixed(1)}" cy="${Y(p.ids.indexOf(id)).toFixed(1)}" r="3"><title>Pit stop</title></circle>`;
      }
    }
    return out + "</svg>";
  }
}
