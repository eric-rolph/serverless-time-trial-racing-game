// The page behind the helmet: what you have driven, kept on this device.
import { fmtMs } from "./lap.js";
import { outlinePath } from "./career.js";
import { cupView } from "./cup.js";
import { DIVISIONS, RATED_BEST, RATED_FROM, RATED_LAST, ratingOf } from "./driver-rating.js";
import { POINTS } from "./season.js";

const $ = (id) => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";
const MEDAL = { gold: "#ffd038", silver: "#cfd9e6", bronze: "#e29a68" };
const MEDAL_WORD = { gold: "Gold", silver: "Silver", bronze: "Bronze" };
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const svg = (tag, attrs) => { const n = document.createElementNS(svgNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
const day = (at) => (at > 0 ? new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");

let career = null, place = null, more = {}, shown = 12, asked = null;

function totals(t) {
  const box = el("div", "totals");
  for (const [value, label] of [[t.circuits, "Circuits"], [t.laps, "Clean laps"], [t.km >= 100 ? Math.round(t.km) : t.km.toFixed(1), "Kilometres"], [t.races, "Races"], [t.wins, "Wins"], [t.podiums, "Podiums"], [t.streak, "Circuits in a row"]]) {
    const cell = el("div"); cell.append(el("b", "", String(value)), label); box.append(cell);
  }
  return box;
}
const LICENCE = { none: "#9fb0c6", rookie: "#59e1d6", bronze: "#e29a68", silver: "#cfd9e6", gold: "#ffd038", apex: "#ff4337" };
const bar = (have, need) => { const b = el("div", "bar"), i = el("i"); i.style.transform = `scaleX(${need ? have / need : 1})`; b.append(i); return b; };
/** The card at the top: who you are, what you hold, and what the next one takes. */
function licenceCard(name) {
  const l = career.licence(), card = el("section", "licence"), who = el("div", "who"), next = el("div", "next");
  card.style.setProperty("--of", LICENCE[l.id]);
  who.append(el("small", "", "Racing licence"), el("strong", "", l.name), el("span", "", name || "Driver"));
  if (l.next) {
    next.append(el("small", "", `Next: ${l.nextName}`), el("b", "", l.next), bar(l.have, l.need));
    if (l.need > 1) next.append(el("small", "", `${l.have} of ${l.need} circuits`));
  } else next.append(el("b", "", "There is no higher one."), el("small", "", "Every circuit is a new chance to defend it."));
  const number = el("div", "no", $("carNumBadge")?.textContent ?? "");
  number.setAttribute("aria-hidden", "true");
  card.append(who, next, number);
  return card;
}
function nearest() {
  const box = el("div", "nearest");
  for (const a of career.nearest(3)) {
    const cell = el("div");
    cell.append(el("b", "", a.title), el("small", "", a.how), bar(a.have, a.need), el("small", "count", `${a.have} of ${a.need}`));
    box.append(cell);
  }
  return box;
}
function circuitCard(c) {
  const card = el("article");
  if (c.medal) card.style.setProperty("--medal", MEDAL[c.medal]);
  const d = outlinePath(c.outline, 60);
  if (d) { const map = svg("svg", { viewBox: "-3 -3 66 66", "aria-hidden": "true" }); map.append(svg("path", { d })); card.append(map); }
  card.append(el("b", "", c.name), el("time", "", c.ms ? fmtMs(c.ms) : "No clean lap"));
  const facts = [c.medal ? MEDAL_WORD[c.medal] : "", c.rank ? `World rank #${c.rank}` : ""].filter(Boolean).join(" \u00b7 ");
  const laps = `${c.laps} lap${c.laps === 1 ? "" : "s"}${c.turns ? `, ${c.turns} turn${c.turns === 1 ? "" : "s"} improved` : ""}`;
  for (const line of [facts, c.pace ? `${(100 * c.pace).toFixed(1)}% of the house lap` : "", laps, day(c.at)]) if (line) card.append(el("small", "", line));
  return card;
}
/** Your time against the house lap over the last circuits: lower is better, 100 % is the house. */
function paceChart(list) {
  const rows = list.filter((c) => c.pace).slice(0, 20).reverse();
  if (rows.length < 2) return null;
  const W = 940, H = 150, left = 58, top = 14, low = 118, v = rows.map((r) => 100 * r.pace);
  const lo = Math.min(99, Math.floor(Math.min(...v) - 0.5)), hi = Math.max(103, Math.ceil(Math.max(...v) + 0.5));
  const x = (i) => left + 14 + (W - left - 44) * i / Math.max(1, rows.length - 1), y = (p) => low - (low - top) * (p - lo) / (hi - lo);
  const g = svg("svg", { id: "percent", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Your time as a share of the house lap: from ${v[0].toFixed(1)} to ${v[v.length - 1].toFixed(1)} per cent` });
  const word = (tx, ty, text, anchor, fill = "#a9b8cb") => { const t = svg("text", { x: tx, y: ty, fill, "text-anchor": anchor, "font-size": 14, "font-family": "Titillium Web, sans-serif" }); t.textContent = text; return t; };
  for (const p of [100, hi]) g.append(svg("line", { x1: left, x2: W - 10, y1: y(p), y2: y(p), stroke: p === 100 ? "#59e1d6" : "#ffffff22", "stroke-dasharray": p === 100 ? "6 5" : "0" }), word(left - 8, y(p) + 5, `${p}%`, "end"));
  g.append(svg("path", { d: "M" + v.map((p, i) => `${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join("L"), fill: "none", stroke: "#8fa1b8", "stroke-width": 2 }));
  rows.forEach((r, i) => g.append(svg("circle", { cx: x(i), cy: y(v[i]), r: 5.5, fill: MEDAL[r.medal] ?? "#8fa1b8" })));
  g.append(word(x(rows.length - 1), y(v[v.length - 1]) - 11, `${v[v.length - 1].toFixed(1)}%`, "end", "#fff"), word(left + 8, H - 6, `Last ${rows.length} circuits, the newest on the right. The dashed line is the house lap.`, "start"));
  return g;
}
/** What the page says about a season: one sentence and a line for each circuit. null before its first race. */
export function seasonWords(view) {
  if (!view?.table?.length || !view.rounds.some((r) => r.state === "done")) return null;
  const left = view.triesLeft, open = view.rounds.some((r) => r.state === "open"), place = `P${view.place} of ${view.table.length}`;
  return {
    text: view.over ? `Season ${view.season} is over. Champion: ${view.champion?.name ?? "nobody"}. You finished ${place}.`
      : view.snapshot ? `Saved through round ${view.round} of ${view.rounds.length} in season ${view.season}. You are ${place}.`
      : `Season ${view.season}, round ${view.round} of ${view.rounds.length}. You are ${place}. ${open ? "You have not raced here yet."
        : left ? `${left} more ${left === 1 ? "race" : "races"} can improve this round.` : "No tries left on this circuit."}`,
    rounds: view.rounds.map((r) => ({ state: r.state, title: r.circuit || `Round ${r.n}`,
      text: r.retired ? "Retired, 0 points" : r.place ? `P${r.place}, ${r.points} points`
        : { missed: "Missed", open: "Now", ahead: "To come" }[r.state] ?? "" })),
  };
}
export function seasonGap(view) {
  const me = view.table.find(r => r.isPlayer);
  if (view.over || !me || view.table.length < 2) return "";
  const leading = me === view.table[0], other = view.table[leading ? 1 : 0];
  const gap = Math.abs(me.points - other.points);
  if (!gap) return `Level on points with ${other.name}. Wins and then finishing places break a tie.`;
  return `You are ${gap} ${gap === 1 ? "point" : "points"} ${leading ? "ahead of" : "behind"} ${other.name}.`;
}

function seasonPart(view) {
  const words = seasonWords(view);
  if (!words && !view?.notice) return null;
  const part = el("div"), rounds = el("ol", "rounds");
  if (view.notice) {
    const note = el("p", "seasonNotice", view.notice);
    note.setAttribute("role", "status");
    part.append(note);
  }
  if (!words) return part;
  part.append(el("p", "", [words.text, seasonGap(view)].filter(Boolean).join(" ")));
  for (const r of words.rounds) {
    const li = el("li", r.state);
    li.append(el("b", "", r.title), el("small", "", r.text));
    rounds.append(li);
  }
  const table = el("table", "season"), top = el("tr");
  for (const t of ["", "Driver", "Wins", "Points"]) top.append(el("th", "", t));
  table.append(top);
  view.table.forEach((r, i) => {
    const tr = el("tr", r.isPlayer ? "you" : "");
    tr.append(el("td", "", String(i + 1)), el("td", "", String(r.name ?? "")), el("td", "", String(r.wins ?? 0)), el("td", "", String(r.points ?? 0)));
    table.append(tr);
  });
  part.append(rounds, table);
  if (view.old?.length) {
    const history = el("details", "pastSeasons");
    history.append(el("summary", "", "Past seasons"));
    const list = el("ol");
    for (const s of view.old.slice().reverse()) {
      list.append(el("li", "", `Season ${s.n} · P${s.place} · ${s.points} ${s.points === 1 ? "point" : "points"} · ${s.champion} won`));
    }
    history.append(list);
    part.append(history);
  }
  return part;
}
/** The rating from verified ranked laps, or how many circuits it still takes. */
function ratingPart(results) {
  const { rating, division, circuits } = ratingOf(results), part = el("div", "rating");
  if (rating === null) {
    part.append(el("p", "", `Your rating starts once you have a verified ranked lap on ${RATED_FROM} circuits. You have ${circuits || "none yet"}.`), bar(circuits, RATED_FROM));
    return part;
  }
  const head = el("p", "ratingNow"), used = Math.min(RATED_BEST, circuits);
  head.append(el("b", "", String(rating)), el("span", "", `Division ${division}`));
  part.append(head, el("p", "", `The average of your ${used === circuits ? "" : "best "}${used} ${used === circuits ? "circuits" : `of the last ${Math.min(RATED_LAST, circuits)} circuits`}. 1000 is the time of the house lap Apex.`
    + (division > 1 ? ` Division ${division - 1} begins at ${DIVISIONS[division - 2]}.` : "")));
  return part;
}
const span = ({ from, to }) => [from, to].map((t) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" })).join(" to ");
/** The cup among real drivers. An empty one says so. */
function cupPart(view) {
  const part = el("div"), me = view.table.find((r) => r.you), rounds = el("ol", "rounds");
  const standing = !view.table.length ? "Nobody has posted a verified ranked lap in this cup yet."
    : me ? `You are P${me.pos} of ${view.table.length} with points.` : "You have no points in it yet.";
  part.append(el("p", "", `${span(view)}, round ${view.round} of ${view.rounds.length}. ${standing}`),
    el("p", "cupRule", `The ${POINTS.length} fastest verified ranked laps on each circuit score ${POINTS.slice(0, -1).join(", ")} and ${POINTS.at(-1)} points.`));
  for (const r of view.rounds) {
    const li = el("li", r.state);
    li.append(el("b", "", r.title), el("small", "", r.text));
    rounds.append(li);
  }
  part.append(rounds);
  if (view.table.length) {
    const table = el("table", "season cup"), top = el("tr");
    for (const t of ["", "Driver", "Division", "Wins", "Points"]) top.append(el("th", "", t));
    table.append(top);
    for (const r of view.table) {
      const tr = el("tr", r.you ? "you" : "");
      for (const v of [r.pos, r.name, r.division ?? "\u2013", r.wins, r.points]) tr.append(el("td", "", String(v)));
      table.append(tr);
    }
    part.append(table);
  }
  if (view.last) part.append(el("p", "cupRule", `Last cup: ${view.last.names.join(" and ")} won with ${view.last.points} points.`));
  return part;
}
/** Both come from the referee after the page has opened. Each says for itself when it did not arrive. */
function rankedParts(ask) {
  const rating = el("div", "", "Loading\u2026"), cup = el("div", "", "Loading\u2026"), failed = () => el("p", "", "This could not be loaded. Open the page again to retry.");
  ask.results().then((r) => rating.replaceChildren(ratingPart(r)), () => rating.replaceChildren(failed()));
  ask.cup().then(({ data, player, nameOf }) => cup.replaceChildren(cupPart(cupView(data, { player, nameOf }))))
    .catch(() => cup.replaceChildren(failed()));
  return { rating, cup };
}
function keyBox(key) {
  const box = el("div", "keyBox"), note = el("p", "", "Your driver key proves that your times are yours. Save it to go on with the same name on another computer."), save = el("button", "", "Save driver key"), load = el("button", "", "Load driver key"), file = el("input");
  file.type = "file"; file.accept = ".json,.txt,.key,application/json,text/plain"; file.hidden = true;
  save.onclick = async () => {
    try {
      const data = await key.export(), { save: keep } = await import("./challenge.js");
      if (data) keep(data instanceof Blob ? data : new Blob([typeof data === "string" ? data : JSON.stringify(data)], { type: "application/json" }), "apex-driver-key.json");
      note.textContent = "Saved. Keep the file to yourself: whoever has it can drive under your name.";
    } catch { note.textContent = "The key could not be saved."; }
  };
  load.onclick = () => file.click();
  file.onchange = async () => {
    if (!file.files[0]) return;
    try { await key.import(await file.files[0].text()); note.textContent = "Loaded. Reload the page to drive with this key."; }
    catch { note.textContent = "That file is not a driver key. Nothing was changed."; }
    file.value = "";
  };
  box.append(note, save, load, file);
  return box;
}

function draw() {
  career.refresh();
  const body = $("driverBody"), list = career.circuits(), parts = [], name = ($("name")?.value ?? "").trim();
  $("driverTitle").textContent = "Driver";
  const head = (text) => parts.push(el("h3", "", text)), sum = career.totals();
  parts.push(licenceCard(name));
  if (career.notice) {
    const notice = el("p", "seasonNotice", career.notice);
    notice.setAttribute("role", "status");
    parts.push(notice);
  }
  if (sum.laps || sum.races) parts.push(totals(sum));
  const near = nearest();
  if (near.childElementCount) { head("Within reach"); parts.push(near); }
  if (list.length) {
    head("Circuits");
    const grid = el("div", "driven");
    grid.append(...list.slice(0, shown).map(circuitCard));
    parts.push(grid);
    if (list.length > shown) {
      const b = el("button", "", `Show all ${list.length}`);
      b.style.marginTop = "10px";
      b.onclick = () => { shown = Infinity; draw(); };
      parts.push(b);
    }
  }
  const chart = paceChart(list);
  if (chart) { head("Your pace"); parts.push(chart); }
  const season = seasonPart(more.season?.view?.());
  if (season) { head("Season"); parts.push(season); }
  if (more.ranked) {
    asked ??= rankedParts(more.ranked); // once for each time the page is opened
    head("Rating"); parts.push(asked.rating);
    head("Cup"); parts.push(asked.cup);
  }
  const all = career.achievements();
  head(`Achievements ${all.filter((a) => a.day).length} of ${all.length}`);
  const badges = el("div", "badges");
  for (const a of all.sort((p, q) => Boolean(q.day) - Boolean(p.day))) {
    const b = el("div", a.day ? "got" : ""); b.append(el("i"), el("b", "", a.title), el("small", "", a.day ? `${a.how}. ${day(a.day)}` : a.how)); badges.append(b);
  }
  parts.push(badges);
  if (more.driverKey) { head("Driver key"); parts.push(keyBox(more.driverKey)); }
  body.replaceChildren(...parts);
}

export const driverPage = {
  /** The page finds its own button; the career and the current circuit come from session.js. */
  connect(book, circuit) {
    career = book; place = circuit;
    if (typeof document === "undefined" || !$("driverBtn")) return;
    $("driverBtn").onclick = () => this.open();
    $("closeDriver").onclick = () => $("driverDialog").close();
    $("driverDialog").addEventListener("keydown", (e) => { if (e.code !== "Escape") e.stopPropagation(); });
    $("driverDialog").addEventListener("click", (e) => { if (e.target === $("driverDialog")) $("driverDialog").close(); });
  },
  /** Later packages hand over { driverKey: {export, import}, season: {view}, ranked: {results, cup} }. */
  provide(parts) { more = { ...more, ...parts }; },
  open() {
    if (!career || $("driverDialog").open) return;
    shown = 12;
    asked = null;
    draw();
    $("driverDialog").showModal();
    $("driverDialog").scrollTop = 0;
  },
};
