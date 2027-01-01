// The length of a race, its pit rules and the first set of tyres on the race setup page. The short races look as they
// always did: what they have no use for stays hidden.
import { mostStops, pitRule, ruleWords } from "./pit-rules.js";
import { estimateMs, isLong, lapsOf, lengthWords } from "./race-length.js";

const $ = (id) => document.getElementById(id);
const press = (group, value) => {
  for (const b of group.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.val === String(value)));
};
const note = (el, text) => { el.hidden = !text; if (el.textContent !== text) el.textContent = text; };

/** `circuit`: { lapM, lapMs, wet }, or null while the page does not know it yet. */
export function syncRaceSetup(settings, circuit) {
  if (!$("rcLaps")) return;
  press($("rcLaps"), settings.laps);
  const long = isLong(settings.laps), known = circuit?.lapM > 0 && circuit.lapMs > 0;
  const laps = known ? lapsOf(settings.laps, circuit.lapM) : long ? 99 : lapsOf(settings.laps, 0);
  const rule = pitRule(settings.pitRules, settings.laps, laps);
  note($("rcLapsNote"), known ? lengthWords(settings.laps, laps, circuit.lapM, estimateMs(settings.laps, laps, circuit.lapMs, long ? 2 : 0)) : "");
  $("rcPitRow").hidden = laps < 5;
  press($("rcPitRules"), rule.kind === "stops" ? rule.stops : rule.kind);
  for (const b of $("rcPitRules").querySelectorAll("button")) b.hidden = Number(b.dataset.val) > mostStops(laps);
  note($("rcPitNote"), laps < 5 ? "" : ruleWords(rule, circuit?.wet));
  $("rcTyreRow").hidden = !long || Boolean(circuit?.wet);
  press($("rcTyre"), settings.startTyre);
}

/** `changed()`: store the settings and show the page again. */
export function wireRaceSetup(settings, changed) {
  const on = (id, take) => $(id)?.addEventListener("click", (e) => {
    const val = e.target.closest("button[data-val]")?.dataset.val;
    if (val) { take(val); changed(); }
  });
  on("rcLaps", (val) => {
    settings.laps = isLong(val) ? val : Number(val) || 3;
    settings.pitRules = null; // every length starts with its usual rule
  });
  on("rcPitRules", (val) => { settings.pitRules = val; });
  on("rcTyre", (val) => { settings.startTyre = val; });
}
