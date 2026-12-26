// The start screen's answer to "what is there to do today": the times to beat, how long the circuit stays,
// what has changed since the last visit, and one turn a day to get better at.
import { fmtMs } from "./lap.js";
import { medalTimes, medalOf, nextMedal, nextGoal, goalName, placeOf } from "./next-goal.js";

const DAY = 86400000, PERIOD = 3 * DAY;
const MEDAL = { gold: "Gold", silver: "Silver", bronze: "Bronze" };
const sec = (ms) => (Math.abs(ms) / 1000).toFixed(Math.abs(ms) < 9995 ? 2 : 1);
const people = (n) => `${n} driver${n === 1 ? "" : "s"}`;

/** The times to beat, fastest first, with your own among them: [{ kind, name, ms, rank, won }]. */
export function ladder(entries, house, bestMs, ownKey = null) {
  const list = [...(entries ?? [])].filter((e) => e.ms > 0).sort((a, b) => a.ms - b.ms), first = list[0], mine = bestMs > 0 ? bestMs : null;
  const times = medalTimes(house, first?.ms ?? null), rows = [];
  if (first && (!ownKey || first.pubkey !== ownKey)) rows.push({ kind: "leader", name: String(first.name ?? ""), ms: first.ms, rank: 1 });
  if (times) for (const level of ["gold", "silver", "bronze"]) rows.push({ kind: level, name: `${MEDAL[level]} medal`, ms: times[level], won: mine !== null && mine <= times[level] });
  if (mine !== null) rows.push({ kind: "you", name: "You", ms: mine, rank: ownKey && list.some(e => e.pubkey === ownKey && e.ms === mine) ? placeOf(list, mine, ownKey) : null });
  return rows.sort((a, b) => a.ms - b.ms || (a.kind === "you" ? -1 : 1));
}

/** The rows that fit beside the circuit: first without the easiest medals you have, then without the hardest you have not. */
export function fitting(rows, max = 4) {
  const left = [...rows], medal = (won) => (r) => MEDAL[r.kind] && Boolean(r.won) === won;
  while (left.length > max) {
    let at = left.findLastIndex(medal(true));
    if (at < 0) at = left.findIndex(medal(false));
    if (at < 0) break;
    left.splice(at, 1);
  }
  return left;
}

/** What a later visit compares with. */
export function snapshot(entries, bestMs, ownKey, now = Date.now()) {
  const own = ownKey ? (entries ?? []).find((e) => e.pubkey === ownKey) : null;
  return { at: now, count: (entries ?? []).length, leadMs: entries?.[0]?.ms ?? null, ms: own?.ms ?? null, place: own ? placeOf(entries, own.ms, ownKey) : null };
}
/** One sentence about the time between two visits, or "". Only things that have really changed. */
export function visitNews(before, now, entries = []) {
  if (!before || !(now.at - before.at > 1800000)) return "";
  if (before.place && now.place > before.place && now.ms === before.ms) {
    const n = now.place - before.place;
    return `${n === 1 ? "One driver" : `${n} drivers`} went past you since your last visit: P${before.place} to P${now.place}.`;
  }
  if (before.place && now.place && now.place <= before.place && now.count > before.count) return `${people(now.count - before.count)} more since your last visit, and you are still P${now.place}.`;
  if (before.leadMs && now.leadMs < before.leadMs) return `${String(entries[0]?.name ?? "Somebody")} has a new best lap since your last visit: ${fmtMs(now.leadMs)}.`;
  if (now.count > before.count && before.count > 0) return `${people(now.count - before.count)} more since your last visit.`;
  return "";
}

/** One sentence: the nearest thing worth driving for. */
export function nextStep({ entries = [], house = null, bestMs = null, ownKey = null, offline = false } = {}) {
  if (offline && !entries.length && !(bestMs > 0)) return "No connection. Laps stay on this device.";
  if (!(bestMs > 0)) return "Set your first clean lap.";
  const goal = nextGoal(entries, house, bestMs, { ownKey }), times = medalTimes(house, entries[0]?.ms ?? null), medal = nextMedal(bestMs, times);
  const person = goal && !goal.house ? goal : null;
  if (medal && (!person || bestMs - medal.ms <= person.gapMs)) return `${sec(bestMs - medal.ms)} s to ${MEDAL[medal.level].toLowerCase()}.`;
  if (person) return `${sec(person.gapMs)} s to ${goalName(person)} in P${person.rank}.`;
  if (entries.length && entries[0].ms >= bestMs) return ownKey && entries[0].pubkey === ownKey && entries[0].ms === bestMs ? "You lead." : "You matched or beat the fastest time shown.";
  return medalOf(bestMs, times) === "gold" ? "Gold is yours. Now for the drivers ahead." : "Next: a faster lap of your own.";
}

/** The same turn for everybody on the same day, and each day of a circuit another one. */
export function turnOfTheDay(hash, count, now = Date.now()) {
  if (!(count > 0)) return -1;
  const seed = Number(BigInt.asUintN(32, typeof hash === "bigint" ? hash : BigInt("0x" + (String(hash) || "0"))));
  const day = Math.floor(now / DAY), third = Math.max(1, Math.floor(count / 3));
  return ((seed % count) + (day % 3) * third) % count;
}

// ---------------------------------------------------------------- on the page
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* No storage: no comparison next time. */ } },
};

export const briefing = {
  circuit: "", turns: 0, game: null, news: null, data: null, before: null,
  /** Once: `game` is what screens.install() was given. */
  start(game, place, untilText) {
    Object.assign(this, { game, circuit: place.id, turns: place.turns, untilText });
    this.clock();
    setInterval(() => { if (!document.hidden && !document.body.classList.contains("racing")) { this.clock(); this.turn(); } }, 30000);
  },
  clock() {
    const left = this.game?.leftMs?.();
    $("briefLeft").textContent = left > 0 ? `${this.untilText(left)} left` : "";
    $("briefDays").hidden = !(left > 0);
    if (left > 0) $("briefDays").firstElementChild.style.transform = `scaleX(${Math.max(0, Math.min(1, 1 - left / PERIOD)).toFixed(3)})`;
  },
  /** With every new state of the standings, the house laps or the own best lap. */
  update(data) {
    this.data = data;
    const { entries, house, bestMs, ownKey, offline } = data;
    if (this.news === null && !offline && ownKey && this.circuit) { // the first board of this visit, once it is known who asks
      const key = `sttr-visit-v1:${this.circuit}`, now = snapshot(entries, bestMs, ownKey);
      this.news = visitNews(store.get(key), now, entries);
      this.before = bestMs;
      store.set(key, now);
    }
    if (this.news && this.before !== bestMs) this.news = ""; // a new best lap is the news now
    const rows = fitting(ladder(entries, house, bestMs, ownKey));
    $("briefCount").textContent = entries.length ? people(entries.length) : offline ? "No connection" : "Times to beat";
    const goal = bestMs > 0 ? null : rows[rows.length - 1];
    $("ladder").replaceChildren(...rows.map((row) => {
      const li = el("li", `${row.kind}${row.won ? " won" : ""}${row === goal ? " first" : ""}`), name = el("span", "who", row.kind === "you" && row.rank ? `You, P${row.rank}` : row.name);
      if (MEDAL[row.kind] && row.kind !== "author") {
        name.textContent = MEDAL[row.kind];
        name.append(el("span", "medalWord", " medal"));
      }
      if (row.won) name.append(el("span", "sr", ", reached"));
      li.append(el("i"), name, el("b", "", fmtMs(row.ms)));
      return li;
    }));
    $("ladder").hidden = !rows.length;
    $("briefing").classList.toggle("fresh", !(bestMs > 0));
    const step = nextStep(data);
    $("todo").textContent = this.news ? `${this.news} ${bestMs > 0 ? step : ""}`.trim() : step;
    $("briefing").hidden = false;
    this.clock();
    this.turn();
  },
  /** Today's turn, and what has become of it. */
  turn() {
    const button = $("dayTurn"), index = turnOfTheDay(this.circuit, this.turns), practise = this.game?.practise;
    button.hidden = !practise || index < 0;
    if (button.hidden) return;
    const day = Math.floor(Date.now() / DAY), key = `sttr-turnday-v1:${this.circuit}`, best = this.game.turnBest?.(index) ?? null;
    let kept = store.get(key);
    if (kept?.day !== day || kept.index !== index) store.set(key, kept = { day, index, best });
    const done = best && (!kept.best || best < kept.best), won = done && kept.best ? (kept.best - best) / 400 : 0;
    const note = done ? (won ? `Done: ${won.toFixed(2)} s faster than before` : `Done in ${(best / 400).toFixed(2)} s`) : best ? `Your best ${(best / 400).toFixed(2)} s` : "Try it on its own, as often as you like";
    button.classList.toggle("done", Boolean(done));
    button.replaceChildren(el("b", "", `Turn of the day: T${index + 1}`), el("small", "", note));
    button.onclick = () => practise(index);
  },
};
