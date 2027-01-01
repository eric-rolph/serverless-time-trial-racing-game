// What the player sees and hears of the pit rules during a race and on the result page.
import { PitDuty, dutyWords, stopsDue } from "./pit-rules.js";

const KIND_NAME = { S: "Soft", M: "Medium", H: "Hard", W: "Wet" };
const el = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });

/** The set the crew lays out first: one that counts for the rules. */
export const firstChoice = (race) => race.playerCompound === "H" ? "M" : race.planned ? "H" : "M";

/** The line on the strategy page. */
export function showDuty(line, race, next) {
  const text = race ? dutyWords(race.rule, race.playerKinds, race.playerPitStops, race.lapsExpected(), next) : "";
  line.hidden = !text;
  if (line.textContent !== text) line.textContent = text;
  line.classList.toggle("open", Boolean(race && text && stopsDue(race.rule, race.playerKinds, race.playerPitStops)));
}

/** The engineer: a word in time, not one on every lap. `tell(text, urgent)` */
export class DutyRadio {
  constructor(tell) { this.duty = new PitDuty(); this.tell = tell; }
  reset() { this.duty.reset(); }
  check(race) {
    if (race.phase !== "racing" || race._leaderHome) return;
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
      chip.title = `${KIND_NAME[s.kind]}, ${laps} ${laps === 1 ? "lap" : "laps"}`;
      chip.prepend(el("b", "", s.kind), " ");
      sets.append(chip);
    });
    line.append(el("span", "ttWho", r.isPlayer ? "You" : r.code), sets);
    if (r.ruling) line.append(el("small", "ttWhy", r.ruling));
    list.append(line);
  }
  box.open = rows.some((r) => r.ruling);
  return box;
}
