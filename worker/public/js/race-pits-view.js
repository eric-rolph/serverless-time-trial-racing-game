// What the player sees and hears of the pit rules during a race and on the result page.
import { PitDuty, dutyWords, stopsDue } from "./pit-rules.js";
import { leftKind, hasKind, shelfWords } from "./tyre-sets.js";
import { due, owedWords, PenaltyRadio, wheelWords } from "./race-penalties.js";

const KIND_NAME = { S: "Soft", M: "Medium", H: "Hard", W: "Wet" };
const el = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });

/** The set the crew lays out first: one that counts for the rules. */
export const firstChoice = (race) => race.playerCompound === "H" ? "M" : race.planned ? "H" : "M";

/** The kind he gets when he asks for `kind`: another one when his sets of it are gone. */
export const fromShelf = (race, kind) => !race?.playerShelf || hasKind(race.playerShelf, kind) ? kind : leftKind(race.playerShelf, kind === "W") || kind;
/** How many sets there are, on the button of a tyre. */
export function showSets(button, race) {
  const shelf = race?.playerShelf, kind = button.dataset.comp, note = shelf ? shelfWords(shelf, kind) : "", was = button.querySelector("small");
  if (!note) { was?.remove(); return; }
  const box = was ?? button.appendChild(el("small", ""));
  if (box.textContent !== note) box.textContent = note;
  button.disabled ||= !hasKind(shelf, kind);
}

/** The line on the strategy page. */
export function showDuty(line, race, next) {
  const text = race ? dutyWords(race.rule, race.playerKinds, race.playerPitStops, race.lapsExpected(), next) : "";
  line.hidden = !text;
  if (line.textContent !== text) line.textContent = text;
  line.classList.toggle("open", Boolean(race && text && stopsDue(race.rule, race.playerKinds, race.playerPitStops)));
}

/** What the player has to serve, and by when. */
export function showOwed(line, race) {
  const text = race ? owedWords(race.stewards.player, race.playerLap) : "";
  line.hidden = !text;
  if (line.textContent !== text) line.textContent = text;
}
/** The same for the display in the wheel; "" when nothing is open. */
export const wheelPenalty = (race) => race?.phase === "racing" ? wheelWords(race.stewards.player, race.playerLap) : "";

/** What the message in the pit lane says about a penalty: { badge, limit, msg }, or null. */
export function laneWords(snap, file) {
  if (snap.state === "penalty") {
    return { badge: "Penalty", limit: `${snap.penaltyLeft.toFixed(1)} s`, msg: snap.penaltyWork ? "Stand still, then the tyres" : "Stand still, no work on the car" };
  }
  if (!file || snap.state !== "in_pit_lane" && snap.state !== "in_box" || snap.servicedThisVisit || !file.lane) return null;
  return due(file)?.kind === "through" ? { badge: "Penalty", limit: "", msg: "Drive through, do not stop" } : null;
}

/** The engineer: a word in time, not one on every lap. `tell(text, urgent)` */
export class DutyRadio {
  constructor(tell) { this.duty = new PitDuty(); this.penalty = new PenaltyRadio(); this.tell = tell; }
  reset() { this.duty.reset(); this.penalty.reset(); }
  /** What he owes the stewards: after a decision, every lap, on the way into the pits and when it is served. */
  penalties(race, how) {
    if (race.phase !== "racing" || race._leaderHome) return;
    const text = this.penalty.say(race.stewards.player, race.playerLap, how);
    if (text) this.tell(text, Boolean(how?.boxing) || this.penalty.last);
  }
  check(race) {
    if (race.phase !== "racing" || race._leaderHome) return;
    this.penalties(race);
    const text = this.duty.say(race.rule, race.playerKinds, race.playerPitStops, race.playerLap, race.lapsExpected());
    if (text) this.tell(text, this.duty.said === 3 && this.duty.open);
  }
}

/** Every driver's sets in order, with the laps driven on each. */
export function tyreTable(rows) {
  const box = el("details", "tyreTable"), list = el("div", "ttList");
  box.append(el("summary", "", "Tyres and stops"), list);
  for (const r of rows) {
    const line = el("div", r.isPlayer ? "ttRow you" : "ttRow"), end = (r.lapsDone || 0) + 1, sets = el("span", "ttSets");
    (r.sets ?? []).forEach((s, i) => {
      const laps = Math.max(0, Math.min(end, r.sets[i + 1]?.lap ?? end) - s.lap), chip = el("span", "ttSet", String(laps));
      chip.dataset.kind = s.kind;
      chip.title = `${KIND_NAME[s.kind]}${s.used ? ", used" : ""}, ${laps} ${laps === 1 ? "lap" : "laps"}`;
      chip.prepend(el("b", "", s.kind), " ");
      sets.append(chip);
    });
    line.append(el("span", "ttWho", r.isPlayer ? "You" : r.code), sets);
    const why = [r.ruling, r.served].filter(Boolean).join(" ");
    if (why) line.append(el("small", "ttWhy", why));
    list.append(line);
  }
  box.open = rows.some((r) => r.ruling || (r.isPlayer && r.served));
  return box;
}
