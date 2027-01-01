// The page after a lap or a race: what happened, where you stand, what to do next.
// Everything below the buttons' height scrolls; the buttons never do.
import { fmtMs } from "./lap.js";
import { names } from "./first-steps.js";
import { medalTimes, medalOf, nextMedal, nextGoal, placeOf, goalName, aroundYou } from "./next-goal.js";
import { drawLapMap } from "./lap-review.js";

const $ = (id) => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";
const MEDAL_NAME = { gold: "Gold", silver: "Silver", bronze: "Bronze" };
const signed = (ms) => `${ms > 0 ? "+" : ms < 0 ? "\u2212" : "\u00b1"}${(Math.abs(ms) / 1000).toFixed(3)}`;

/** The referee's words as one short state. */
export function refereeState(message) {
  const text = String(message ?? "").trim();
  if (/^(Referee \u00b7|Validating|Saving practice)/.test(text)) return { state: "checking", text: "Checking your lap\u2026" };
  let m = /^(?:Accepted|Posted to standings as (.+?)) \u00b7 World rank #(\d+)( of \d+)?(.*)$/.exec(text);
  if (m) {
    const rest = m[4], review = /Flagged for review/.test(rest), among = /Faster than \d+% of \d+ drivers/.exec(rest)?.[0];
    return { state: "accepted", rank: Number(m[2]), text: `World rank #${m[2]}${m[3] ?? ""}${m[1] ? ` as ${m[1]}` : ""}${among ? ` \u00b7 ${among}` : ""}${review ? " \u00b7 Under review" : /Verified/.test(rest) ? " \u00b7 Verified" : ""}` };
  }
  m = /projected #(\d+)/.exec(text);
  if (/^Verified qualifying lap/.test(text)) {
    return { state: "unclaimed", rank: m ? Number(m[1]) : null, text: `Your lap counts${m ? `: place ${m[1]}` : ""}. Enter a driver name to post it.` };
  }
  if (/^Submission failed/.test(text)) return { state: "failed", text: "Not posted: no connection. Your best lap is kept on this device." };
  if (/^Queued for validation/.test(text)) return { state: "queued", text: "Waiting to be checked. Look at the standings in 30 minutes." };
  return { state: "other", text };
}

/** Why a name cannot be posted, or "" when it can. */
export function nameProblem(name) {
  const letters = [...String(name ?? "").trim().toLowerCase()].filter((c) => /\S/.test(c));
  if (!letters.length) return "Type a name first.";
  if (letters.length > 1 && new Set(letters).size === 1) return "That is one letter repeated. Pick a name others can recognise.";
  return "";
}

const DRIVING = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "KeyQ", "KeyE"]);
const ARM_MS = 300;

/**
 * Keeps a held driving key out of the name box: no focus on its own, no key repeats,
 * no key that was already down when the box appeared, nothing until 300 ms after the last one is up.
 */
export function guardNameBox({ box, input, button, hint, target = window, now = () => performance.now() }) {
  const down = new Set();
  let stale = new Set(), releasedAt = -Infinity;
  const drives = (code) => DRIVING.has(code) || names().isHeld(code);
  const armed = () => ![...down].some(drives) && now() - releasedAt >= ARM_MS;
  const focus = HTMLElement.prototype.focus;
  input.focus = () => {}; // only the player may put the cursor here
  const say = (text) => { if (hint) hint.textContent = text; };
  const take = () => { focus.call(input, { preventScroll: true }); say(""); };
  target.addEventListener("keydown", (e) => {
    if (!e.repeat) down.add(e.code);
    if (e.code !== "KeyN" || e.repeat || e.ctrlKey || e.altKey || e.metaKey || box.hidden || !box.getClientRects().length) return;
    if (document.activeElement === input || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "") || !armed()) return;
    e.preventDefault();
    take();
  }, true);
  target.addEventListener("keyup", (e) => {
    down.delete(e.code);
    stale.delete(e.code);
    if (drives(e.code)) releasedAt = now();
  }, true);
  target.addEventListener("blur", () => { down.clear(); stale.clear(); });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // R types an r here and restarts nothing
    const letter = e.key?.length === 1 && !e.ctrlKey && !e.metaKey;
    if (letter && (e.repeat || stale.has(e.code))) return e.preventDefault();
    if (e.key === "Escape") { e.preventDefault(); $("again")?.focus({ preventScroll: true }); }
    if (e.key === "Enter" && refuse()) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  const refuse = () => {
    const problem = nameProblem(input.value);
    say(problem);
    return Boolean(problem);
  };
  box.addEventListener("click", (e) => {
    if (button.contains(e.target) && refuse()) { e.preventDefault(); e.stopImmediatePropagation(); take(); say(nameProblem(input.value)); }
  }, true);
  return { opened() { stale = new Set(down); say(""); }, armed, take };
}

const menu = () => $("menu");
let shape = null;      // the circuit's outline for the small map
let guard = null, last = null, watching = false, places = null, adviceNow = null;

const text = (id, value) => { const el = $(id); if (el && el.textContent !== value) el.textContent = value; };

function showReferee(message, cls = null) {
  const el = $("response"), answer = refereeState(message);
  if (el.textContent !== answer.text) el.textContent = answer.text;
  if (cls !== null) el.className = cls;
  el.classList.toggle("busy", answer.state === "checking");
  if (last && answer.rank) { last.rank = answer.rank; standing(); }
  return answer;
}

function standing() {
  if (!last || !Number.isFinite(last.lapMs)) return;
  const { lapMs, entries, house, ownKey, valid } = last;
  const known = entries?.length > 0;
  const times = medalTimes(house, known ? Math.min(...entries.map((e) => e.ms)) : null);
  const best = Number.isFinite(last.bestMs) ? Math.min(last.bestMs, lapMs) : lapMs;
  const goal = nextGoal(entries, house, best, { ownKey });
  const posted = known && ownKey && entries.some(e => e.pubkey === ownKey && e.ms === best);
  const slower = best < lapMs, place = valid === false ? null : last.rank ?? (posted ? placeOf(entries, best, ownKey) : null);
  const medal = valid === false ? null : medalOf(lapMs, times) ?? (times ? null : last.medal ?? null);
  const parts = [place ? `${slower ? "Still " : ""}P${place}` : "", medal ? MEDAL_NAME[medal] : ""].filter(Boolean);
  text("standingPlace", parts.join(" \u00b7 "));
  $("standingPlace").dataset.medal = medal ?? "";
  text("standingGap", goal && goal.gapMs !== null ? `${((lapMs - goal.ms) / 1000).toFixed(2)} s to ${goalName(goal)}`
    : place === 1 ? "The fastest lap of this circuit" : "");
  const rows = valid === false ? [] : aroundYou(entries, house, best, { ownKey });
  if (!posted) for (const row of rows) row.rank = null;
  drawAround(rows, goal);
  const race = $("raceNext"), can = goal && last.raceNext && !rows.length;
  race.hidden = !can;
  if (can) { text("raceNext", `Race ${goalName(goal)}`); race.onclick = () => last.raceNext(goal); }
  $("standing").hidden = !parts.length && !$("standingGap").textContent && race.hidden;
  drawMedals(lapMs, times);
}

/** Who is just ahead and who just behind, with the lap to chase one press away. */
function drawAround(rows, goal) {
  const list = $("around"), cell = (cls, words) => { const n = document.createElement("span"); n.className = cls; n.textContent = words; return n; };
  list.hidden = rows.length < 2;
  list.replaceChildren(...rows.map((row) => {
    const li = document.createElement("li"), next = goal && !row.you && row.ms === goal.ms && goalName(row) === goalName(goal);
    li.className = row.you ? "you" : row.house ? "house" : "";
    li.append(cell("rank", row.rank ? String(row.rank) : ""), cell("who", row.you ? "You" : goalName(row)), cell("t", fmtMs(row.ms)),
      cell("gap", row.you ? "" : signed(row.gapMs)));
    if (next && last.raceNext) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = "Race"; b.setAttribute("aria-label", `Race the lap of ${goalName(row)}`);
      b.onclick = () => last.raceNext(goal);
      li.append(b);
    }
    return li;
  }));
}

function drawMedals(ms, times) {
  const bar = $("medalBar");
  bar.hidden = !times;
  if (!times) return;
  const slow = Math.max(times.bronze * 1.03, Math.min(ms, times.bronze * 1.12)), fast = Math.min(times.author ?? times.gold * 0.985, ms) * 0.998;
  const at = (t) => `${(100 * Math.max(0, Math.min(1, (slow - t) / (slow - fast)))).toFixed(1)}%`;
  const line = document.createElement("div");
  line.className = "medalLine";
  for (const level of ["bronze", "silver", "gold"]) {
    const mark = document.createElement("i");
    mark.className = level + (ms <= times[level] ? " won" : "");
    mark.style.left = at(times[level]);
    mark.title = `${MEDAL_NAME[level]} ${fmtMs(times[level])}`;
    line.append(mark);
  }
  const you = document.createElement("b");
  you.style.left = at(ms);
  line.append(you);
  const missing = nextMedal(ms, times), words = document.createElement("span");
  words.textContent = missing ? `${((ms - missing.ms) / 1000).toFixed(2)} s to ${MEDAL_NAME[missing.level]} (${fmtMs(missing.ms)})` : "Gold is yours on this circuit";
  bar.replaceChildren(line, words);
}

function wide() { return innerWidth >= 1100 && innerHeight >= 560; }
function details(open) {
  $("result").hidden = false;
  $("resultMore").classList.toggle("closed", !open);
  $("moreToggle").setAttribute("aria-expanded", String(open));
}

let map = null, chart = null; // the lap on the map and in the chart: pointing at one shows the place on the other

/** One of the costly turns: why, what to do, and the two ways to work on it. */
function chooseTurn(k) {
  const { advice, watch, practise } = adviceNow, one = advice.worst[k] ?? advice, turn = one.turn;
  text("adviceText", one.text.replace(/^T\d+ cost you [\d.]+ s\. /, ""));
  text("adviceTip", one.tip ?? "");
  const a = $("practiseTurn"), b = $("watchTurnBtn");
  a.hidden = !(turn && practise); b.hidden = !(turn && watch);
  if (turn) {
    text("practiseTurn", `Practise T${turn}`); text("watchTurnBtn", `Watch T${turn}`);
    a.onclick = () => practise(one.index); b.onclick = () => watch(one.index);
  }
  [...$("adviceTurns").children].forEach((c, i) => c.setAttribute("aria-pressed", String(i === k)));
  map?.turn(turn ? one.index : -1);
  chart?.shade(turn ? one.index : -1);
}

function drawAdvice() {
  const advice = adviceNow?.advice, box = $("adviceMap");
  $("advice").hidden = !advice;
  map = null;
  if (!advice) return;
  $("adviceTurns").replaceChildren(...advice.worst.map((w, k) => {
    const b = document.createElement("button"), time = document.createElement("b");
    b.type = "button"; b.append(`T${w.turn}`, time); time.textContent = `+${w.lossSec.toFixed(2)}`;
    b.setAttribute("aria-label", `Turn ${w.turn}, ${w.lossSec.toFixed(2)} seconds lost`);
    b.onclick = () => chooseTurn(k);
    return b;
  }));
  const than = adviceNow.than ? `against ${adviceNow.than}` : "";
  text("adviceThan", than);
  const traces = adviceNow.lap && adviceNow.reference;
  $("adviceKey").hidden = !traces;
  box.toggleAttribute("hidden", !shape);
  if (!shape) return chooseTurn(0);
  if (traces) {
    map = drawLapMap(box, shape, adviceNow.lap, adviceNow.reference);
    return chooseTurn(0);
  }
  oldMap(box, advice);
  chooseTurn(0);
}
/** Without the traces: only the circuit and its three turns. */
function oldMap(map, advice) {
  const turn = advice.turn;
  map.setAttribute("viewBox", shape.viewBox);
  const path = (d, cls) => { const p = document.createElementNS(svgNS, "path"); p.setAttribute("d", d); p.setAttribute("class", cls); return p; };
  const nodes = [path(shape.path(shape.points) + "Z", "road")];
  [...advice.worst].reverse().forEach((w, i, all) => {
    const t = shape.guide.turns[w.index];
    if (t) nodes.push(path(shape.path(shape.points.slice(t.start, t.end + 1)), `loss l${all.length - 1 - i}`));
  });
  if (advice.worst[0]) {
    const t = shape.guide.turns[advice.worst[0].index], [x, y] = shape.points[t.peakIdx], label = document.createElementNS(svgNS, "text");
    label.setAttribute("x", String(Math.max(16, Math.min(shape.width - 16, x)))); label.setAttribute("y", String(y < shape.height / 2 ? y + 30 : y - 14)); label.textContent = `T${turn}`;
    nodes.push(label);
  }
  map.replaceChildren(...nodes);
}

/** Puts the page back to a plain pause menu. */
function clear() {
  last = adviceNow = null;
  menu().classList.remove("result", "race", "practiceResult");
  chart = null;
  for (const id of ["resultHead", "medalBar", "advice", "driverNotes", "news", "standing", "around"]) $(id).hidden = true;
  $("claimPrompt").hidden = $("shareLap").hidden = true;
  $("again").classList.remove("primary");
}

/** Follows today's writers of #result and #response until they call this module themselves. */
function follow() {
  if (watching || typeof MutationObserver === "undefined") return;
  watching = true;
  guard = guardNameBox({ box: $("claimPrompt"), input: $("claimNameInput"), button: $("claimNameBtn"), hint: $("claimHint") });
  new MutationObserver(() => {
    if (!$("result").hasChildNodes()) return clear();
    if (!menu().classList.contains("result")) {
      menu().classList.add("result", "race");
      $("driverNotes").hidden = !$("driverNotes").hasChildNodes();
      details(true);
      $("again").classList.add("primary");
      $("again").focus({ preventScroll: true });
    }
  }).observe($("result"), { childList: true });
  new MutationObserver(() => { if (last) showReferee($("response").textContent); })
    .observe($("response"), { childList: true, characterData: true, subtree: true });
  new MutationObserver(() => { if (!$("claimPrompt").hidden) { guard.opened(); text("claimPromptMsg", "Enter a driver name to post this lap."); text("claimHint", matchMedia("(pointer:coarse)").matches ? "" : "Click the box or press N."); } })
    .observe($("claimPrompt"), { attributes: true, attributeFilter: ["hidden"] });
  $("moreToggle").onclick = () => details($("resultMore").classList.contains("closed"));
  addEventListener("resize", () => { if (menu().classList.contains("result") && wide()) details(true); });
}

export const resultView = {
  /** Once, as soon as the circuit is known. */
  circuit(route, guide, track = null) {
    this.track = track;
    const [, , width, height] = route.viewBox.split(" ").map(Number);
    shape = { ...route, guide, width, height };
    follow();
  },
  /** Board, house laps and own key, used when a caller does not hand them over. */
  sources(from) { places = from; },
  /**
   * @param {object} d lapMs, isPB, priorBestMs (or vsPbMs), entries, house, ownKey, valid,
   *   rank, medal (used while no target times are known), raceNext(goal), news: [strings], drivers: [strings]
   */
  open(d) {
    follow();
    const from = places?.() ?? {};
    last = { ...from, ...d, rank: d.rank ?? null };
    const vsPb = Number.isFinite(d.vsPbMs) ? d.vsPbMs : Number.isFinite(d.priorBestMs) ? d.lapMs - d.priorBestMs : null;
    menu().classList.remove("race");
    menu().classList.add("result");
    menu().classList.toggle("practiceResult", Boolean(d.practice));
    text("verdict", d.title ?? (d.isPB ? vsPb === null ? "First lap done" : "New personal best" : "Lap complete"));
    $("resultHead").hidden = false;
    text("resultTime", fmtMs(d.lapMs));
    text("resultDiff", vsPb === null ? "" : `${signed(vsPb)} s`);
    $("resultDiff").className = vsPb === null ? "" : vsPb <= 0 ? "faster" : "slower";
    this.news(d.news ?? []);
    this.drivers(d.drivers ?? []);
    $("advice").hidden = true;
    standing();
    details(wide());
    if ($("response").textContent) showReferee($("response").textContent);
    $("resultTop").scrollTop = $("result").scrollTop = 0;
    $("again").classList.add("primary");
    $("again").focus({ preventScroll: true });
    guard?.opened();
  },
  /** The referee's answer: {message, cls, title, rank}. */
  update(answer) {
    const el = $("response");
    el.title = answer.title ?? "";
    if (last && answer.rank) last.rank = answer.rank;
    const state = showReferee(answer.message, answer.cls ?? null);
    standing();
    return state;
  },
  /** Board or house laps arrived after the page opened. */
  refresh() { if (last) { Object.assign(last, places?.() ?? {}, { rank: last.rank }); standing(); } },
  /** The turn that cost most, with what the two buttons do. */
  advice(advice, actions = {}) { chart = null; adviceNow = advice ? { advice, ...actions } : null; drawAdvice(); },
  /** The chart of the same lap, from review-controls.js. */
  chart(box) {
    chart = box;
    box.onplace = (f) => map?.point(f);
    if (adviceNow) chooseTurn(0);
  },
  /** At most two lines about the driver, from the injury package. */
  drivers(lines) {
    const box = $("driverNotes"), rows = (lines ?? []).filter(Boolean).slice(0, 2).map((line) => {
      const p = document.createElement("p"); p.textContent = line; return p;
    });
    box.replaceChildren(...rows);
    box.hidden = !rows.length;
  },
  /** Small good news: a medal, an achievement, a goal reached. A line is text, or { text, button, action }. */
  news(lines) {
    this.newsLines = (lines ?? []).filter(Boolean).slice(0, 3);
    const box = $("news"), rows = this.newsLines.map((line) => {
      const p = document.createElement("p");
      p.textContent = line.text ?? line;
      if (line.button) {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = line.button;
        b.onclick = () => { line.action(); this.news(this.newsLines.filter((l) => l !== line)); };
        p.append(b);
      }
      return p;
    });
    box.replaceChildren(...rows);
    box.hidden = !rows.length;
  },
  get data() { return last; },
  get nameBox() { return guard; },
  clear,
};
