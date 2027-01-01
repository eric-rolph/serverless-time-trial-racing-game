// Who to chase next: the slowest lap that is still faster than yours.
// Pure functions, so the board, the driving display and the result page agree.
import { fmtMs } from "./lap.js";

export const HOUSE = Object.freeze(["bronze", "silver", "gold", "author"]);
const HOUSE_NAME = { bronze: "Bronze", silver: "Silver", gold: "Gold", author: "Apex" };
// Medal times relative to the author's lap, and to the leader where no author lap exists.
const AUTHOR_FACTOR = { gold: 1.06, silver: 1.15, bronze: 1.30 };
const LEADER_FACTOR = { gold: 1.02, silver: 1.08, bronze: 1.20 };

const msOf = (v) => {
  const ms = typeof v === "number" ? v : v?.ms ?? v?.lapMs ?? v?.lapTimeMs;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
};

/** The fixed times of a circuit in ms, fastest last. `house` is what the house lap file gives, or null. */
export function medalTimes(house, leaderMs = null) {
  const author = msOf(house?.author);
  const source = author ?? (Number.isFinite(leaderMs) && leaderMs > 0 ? leaderMs : null);
  if (source === null) return null;
  const factor = author ? AUTHOR_FACTOR : LEADER_FACTOR;
  const at = (level) => msOf(house?.[level]) ?? Math.round(source * factor[level]);
  return { bronze: at("bronze"), silver: at("silver"), gold: at("gold"), author, fixed: Boolean(author) };
}

/** The best medal a time earns: "gold", "silver", "bronze" or null. */
export function medalOf(ms, times) {
  if (!times || !Number.isFinite(ms)) return null;
  return ms <= times.gold ? "gold" : ms <= times.silver ? "silver" : ms <= times.bronze ? "bronze" : null;
}

/** The medal still missing and how far away it is, or null with gold in hand. */
export function nextMedal(ms, times) {
  if (!times) return null;
  for (const level of ["bronze", "silver", "gold"]) {
    if (!Number.isFinite(ms) || ms > times[level]) {
      return { level, ms: times[level], gapMs: Number.isFinite(ms) ? ms - times[level] : null };
    }
  }
  return null;
}

/** House laps as rows. They carry no rank: nobody can be ranked behind a robot. */
export function houseRows(house, times = null) {
  const rows = [];
  for (const level of HOUSE) {
    const lap = house?.laps?.[level] ?? house?.[level];
    const ms = msOf(lap) ?? msOf(times?.[level]);
    if (ms !== null) rows.push({ house: true, level, name: HOUSE_NAME[level], ms });
  }
  return rows;
}

/** People and house laps in one list by time; `rank` counts only people. */
export function boardRows(entries, house) {
  const people = (entries ?? []).filter((e) => msOf(e) !== null)
    .map((entry) => ({ house: false, name: String(entry.name ?? ""), ms: msOf(entry), entry, index: entries.indexOf(entry) }))
    .sort((a, b) => a.ms - b.ms);
  people.forEach((row, i) => { row.rank = i + 1; });
  return [...people, ...houseRows(house)].sort((a, b) => a.ms - b.ms || a.house - b.house);
}

/**
 * The next lap to beat: the slowest one faster than yours, at most `reach` faster.
 * Without a lap of your own it is the slowest lap there is.
 */
export function nextGoal(entries, house, bestMs, { reach = 0.06, ownKey = null } = {}) {
  const rows = boardRows(entries, house).filter((r) => !ownKey || r.entry?.pubkey !== ownKey);
  if (!rows.length) return null;
  const mine = Number.isFinite(bestMs) && bestMs > 0 ? bestMs : null;
  let goal = null;
  if (mine === null) goal = rows[rows.length - 1];
  else for (const row of rows) if (row.ms < mine) goal = row;
  if (!goal || (mine !== null && goal.ms < mine * (1 - reach))) return null;
  return { ...goal, gapMs: mine === null ? null : mine - goal.ms };
}

/** Your place among people: 1 + everyone faster. */
export function placeOf(entries, ms, ownKey = null) {
  if (!Number.isFinite(ms)) return null;
  let place = 1;
  for (const e of entries ?? []) if (msOf(e) < ms && (!ownKey || e.pubkey !== ownKey)) place++;
  return place;
}

/**
 * The standings around a lap: at most `size` rows by time, the lap itself as `you`, house laps between the people.
 * On an empty board the house laps alone show how far it is to the next one.
 */
export function aroundYou(entries, house, ms, { ownKey = null, size = 5 } = {}) {
  if (!Number.isFinite(ms) || ms <= 0) return [];
  const others = boardRows((entries ?? []).filter((e) => !ownKey || e.pubkey !== ownKey), house);
  let at = others.findIndex((r) => r.ms > ms);
  if (at < 0) at = others.length;
  const people = others.filter((r) => !r.house), place = 1 + people.filter((r) => r.ms < ms).length;
  const rows = [...others.slice(0, at), { you: true, name: "You", ms, rank: people.length ? place : null }, ...others.slice(at)]
    .map((r, i) => ({ ...r, rank: r.house ? null : i > at ? r.rank + 1 : r.rank, gapMs: r.ms - ms }));
  const from = Math.max(0, Math.min(at - Math.ceil((size - 1) / 2), rows.length - size));
  return rows.slice(from, from + size);
}

const seconds = (ms, digits = 2) => (Math.max(0, ms) / 1000).toFixed(digits);
export const goalName = (goal) => !goal ? "" : goal.house ? `House ${goal.name}` : goal.name;

/** "NEXT - tess_k 1:49.1 (-0.4)" for the driving display. */
export function goalLine(goal) {
  if (!goal) return "";
  const time = fmtMs(goal.ms).replace(/(\.\d)\d*$/, "$1");
  return `Next \u00b7 ${goalName(goal)} ${time}${goal.gapMs === null ? "" : ` (\u2212${seconds(goal.gapMs, 1)})`}`;
}

/** "P4 - 0.41 s to tess_k" for the result page. */
export function standingLine(place, goal) {
  const parts = [];
  if (Number.isFinite(place)) parts.push(`P${place}`);
  if (goal && goal.gapMs !== null) parts.push(`${seconds(goal.gapMs)} s to ${goalName(goal)}`);
  else if (place === 1) parts.push("Fastest lap of this circuit");
  return parts.join(" \u00b7 ");
}

// With fewer drivers than this a percentage says less than the plain place.
const MANY = 20;
/** `at`: { rank, total, slower } from the referee. The share of all drivers who are slower in whole per cent, or null. */
function share({ rank, total, slower }) {
  const percent = Math.floor(100 * slower / total);
  return total >= MANY && rank > 1 && percent >= 1 ? percent : null;
}
/** "World rank #69 · Faster than 83% of 412 drivers", or "World rank #3 of 7". */
export function worldRank(at) {
  const percent = share(at);
  return `World rank #${at.rank}${percent !== null ? ` \u00b7 Faster than ${percent}% of ${at.total} drivers` : at.total > 1 ? ` of ${at.total}` : ""}`;
}
/** The same for the head of the standings. */
export function placeLine(total, at = null) {
  if (!at) return total > 1 ? `${total} drivers have posted a lap.` : "";
  const percent = share(at);
  return percent !== null ? `You are P${at.rank}, faster than ${percent}% of ${at.total} drivers.`
    : at.total > 1 ? `You are P${at.rank} of ${at.total} drivers.` : "Your lap is the only one so far.";
}
/** The page of a hundred rows that holds a place of /api/place: drivers who share a rank can be on two pages. */
export const pageOf = ({ position, rank }) => Math.ceil((position ?? rank) / 100);

/** Your place from the first of `total` drivers, or null when only the ledger knows it: the lap is not among them, or
 *  drivers who are not shown may have the same time. */
export function placeIn(entries, ownKey, total = entries.length) {
  const own = ownKey && entries.find((e) => e.pubkey === ownKey);
  return own && (total <= entries.length || entries.some((e) => e.ms > own.ms)) ? { rank: 1 + entries.filter((e) => e.ms < own.ms).length, total, slower: total - entries.filter((e) => e.ms <= own.ms).length } : null;
}

/** Which ghost to drive against. An earlier choice always wins. */
export const GHOST_CHOICES = Object.freeze([
  ["next", "Next rival"], ["best", "My best"], ["first", "First place"], ["off", "Off"],
]);
export function ghostPlan(choice, entries, house, bestMs, ownKey = null) {
  if (choice === "off") return { kind: "off" };
  if (choice === "best") return { kind: "best" };
  const people = boardRows(entries, null);
  if (choice === "first") return people.length && people[0].entry.pubkey !== ownKey
    ? { kind: "entry", rank: 1, ...people[0] } : { kind: "best" };
  const goal = nextGoal(entries, house, bestMs, { ownKey });
  return !goal ? { kind: "best" } : goal.house ? { kind: "house", ...goal } : { kind: "entry", ...goal };
}

const TRUST = {
  verified: ["Verified", "Driven in a live session and checked by the referee"],
  legacy: ["Older version", "Driven with an older version of the game"],
  flagged: ["Under review", "The referee looks at this lap again"],
};
const cell = (cls, text, title) => { const n = document.createElement("span"); n.className = cls; n.textContent = text; if (title) n.title = title; return n; };
const act = (cls, text, label) => { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = text; b.setAttribute("aria-label", label); return b; };

/**
 * The standings as a list: people with their place, house laps between them, your own lap where it belongs.
 * A row carries data-i, its place in `entries`. Names are inserted as text. `from`: how many drivers come before
 * these entries, `total`: how many there are. Laps that belong between other pages are left to those.
 */
export function drawBoard(list, { entries, house, ownKey, bestMs, armedKey = null, offline = false, from = 0, total = 0 } = {}) {
  const own = ownKey ? (entries ?? []).find((e) => e.pubkey === ownKey) : null;
  const mine = own ? own.ms : Number.isFinite(bestMs) && bestMs > 0 ? bestMs : null;
  const last = total > from + (entries?.length ?? 0) ? entries?.at(-1)?.ms ?? 0 : Infinity, first = from > 0 ? entries?.[0]?.ms ?? Infinity : 0;
  const here = (ms) => ms >= first && ms <= last;
  const rows = boardRows(entries, house).filter((r) => !r.house || here(r.ms)), out = [];
  const line = (text) => { const li = document.createElement("li"); li.className = "sub"; li.textContent = text; return li; };
  if (offline) out.push(line(mine === null ? "No connection. Your own times stay on this device." : `No connection. Your own times are still here: best ${fmtMs(mine)}.`));
  else if (!rows.some((r) => !r.house)) {
    const gold = medalTimes(house)?.gold;
    if (gold) out.push(line(`Gold target ${fmtMs(gold)}`));
  }
  const gap = (ms) => {
    if (mine === null || ms === mine) return cell("toYou", "");
    const d = ms - mine;
    return cell(`toYou ${d < 0 ? "ahead" : "behind"}`, `${d < 0 ? "\u2212" : "+"}${(Math.abs(d) / 1000).toFixed(Math.abs(d) < 1e5 ? 3 : 1)}`);
  };
  const you = () => {
    const li = document.createElement("li");
    li.className = "mine";
    li.append(cell("rank", "\u2013"), (() => { const d = cell("driver", ""); d.append(cell("driverName", "You"), cell("badge", "Not posted")); return d; })(), cell("t", fmtMs(mine)));
    return li;
  };
  let placed = Boolean(own) || mine === null || offline || !here(mine);
  for (const r of rows) {
    if (!placed && r.ms > mine) { out.push(you()); placed = true; }
    const li = document.createElement("li"), driver = cell("driver", ""), acts = cell("rowActs", "");
    driver.append(cell("driverName", r.name, r.name));
    if (r.house) {
      li.className = "houseRow";
      li.dataset.house = r.level;
      driver.append(cell("badge", "House", "A lap by the game's own driver. It takes no place."));
      if (house?.laps?.[r.level]) acts.append(act("race", "Race", `Race the ${r.name} house lap`));
      li.append(cell("rank", ""), driver, cell("t", fmtMs(r.ms)), gap(r.ms), acts);
    } else {
      const isYou = r.entry === own, trust = TRUST[r.entry.trust];
      li.className = [isYou ? "you" : "", armedKey && armedKey === r.entry.pubkey ? "armed" : ""].filter(Boolean).join(" ");
      li.dataset.i = r.index;
      if (trust) driver.append(cell(`badge ${r.entry.trust}`, trust[0], trust[1]));
      acts.append(act("watchEntry", "Watch", `Watch the lap of ${r.name}`), act("race", "Race", `Race against ${r.name}`));
      li.append(cell("rank", String(from + r.rank)), driver, cell("t", fmtMs(r.ms)), gap(r.ms), acts);
    }
    out.push(li);
  }
  if (!placed) out.push(you());
  const at = list.scrollTop;
  list.replaceChildren(...out);
  list.scrollTop = at;
}
