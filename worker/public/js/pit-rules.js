// What a race asks of everybody in the pits, and what it costs when it is not done.
//
//   free    nothing
//   gp      as in a Grand Prix: two kinds of dry tyre, one of them named before the race. Whoever has driven on wet
//           tyres is free of it. Otherwise disqualified; 30 seconds if the race was stopped and not started again.
//   stops   the game's own option, no rule of Formula 1: so many tyre changes, 30 seconds for each that is missing.
//           Not asked when the race is stopped.
//
// A red flag ends a race here, it is never started again. A tyre fitted while it is stopped would count as a kind
// (fitTyre), as in the real rules, but never as a stop.
import { isLong } from "./race-length.js";

export const KIND = Object.freeze({ S: 1, M: 2, H: 4, W: 8 });
/** The kinds named for the race, two at most. One of them has to be used. */
export const NAMED = Object.freeze(["M", "H"]);
export const STOP_PENALTY_SEC = 30;
export const RED_PENALTY_SEC = 30;
const WORD = { S: "soft", M: "medium", H: "hard", W: "wet" };
const DRY = ["S", "M", "H"];
const count = (used) => DRY.reduce((n, k) => n + (used & KIND[k] ? 1 : 0), 0);
const either = (kinds) => kinds.map((k) => WORD[k]).join(" or ");

/** As many stops as a race of this length can sensibly ask for. */
export const mostStops = (laps) => Math.max(0, Math.min(3, Math.floor((laps - 1) / 3)));
/** What a length starts with: the Grand Prix distances their rules, the sprint and the short races none. */
export const usualRule = (length) => isLong(length) && length !== "sprint" ? "gp" : "free";

/** The rule of a race. `choice`: null for the usual one, "free", "gp" or the number of stops. */
export function pitRule(choice, length, laps) {
  const want = choice ?? usualRule(length), stops = Math.min(Number(want) || 0, mostStops(laps));
  if (laps < 5 || want === "free") return { kind: "free", stops: 0, named: [] };
  return stops ? { kind: "stops", stops, named: [] } : { kind: want === "gp" ? "gp" : "free", stops: 0, named: want === "gp" ? [...NAMED] : [] };
}

/** Do the tyres used so far (a sum of KIND) fulfil the rule? */
export function kindsDone(rule, used) {
  if (rule.kind !== "gp" || used & KIND.W) return true;
  return count(used) >= 2 && rule.named.some((k) => used & KIND[k]);
}
/** The tyres that would fulfil it at the next stop. */
export const wanted = (rule, used) => kindsDone(rule, used) ? [] : DRY.filter((k) => kindsDone(rule, used | KIND[k]));
/** Stops that are still needed. */
export function stopsDue(rule, used, stops) {
  if (rule.kind === "stops") return Math.max(0, rule.stops - stops);
  return kindsDone(rule, used) ? 0 : wanted(rule, used).length ? 1 : 2;
}

/** At the flag: null, or { disqualified, seconds, reason }. `red`: the race was stopped for good. */
export function verdict(rule, used, stops, red = false) {
  const due = stopsDue(rule, used, stops);
  if (!due) return null;
  if (rule.kind === "stops") {
    return red ? null : { disqualified: false, seconds: due * STOP_PENALTY_SEC,
      reason: `${due} required ${due === 1 ? "stop" : "stops"} missing: ${due * STOP_PENALTY_SEC} seconds added.` };
  }
  const only = DRY.filter((k) => used & KIND[k]), why = `only ${either(only)} tyres used, two kinds were needed`;
  return red ? { disqualified: false, seconds: RED_PENALTY_SEC, reason: `Race stopped with ${why}: ${RED_PENALTY_SEC} seconds added.` }
    : { disqualified: true, seconds: 0, reason: `Disqualified: ${why}.` };
}

/** What the race setup says before the start. */
export function ruleWords(rule, wet = false) {
  if (rule.kind === "gp") {
    return wet ? "Two kinds of tyre are not asked for in a wet race."
      : `Use at least two kinds of dry tyre, ${either(rule.named)} among them. If you do not, you are disqualified.`;
  }
  if (rule.kind === "stops") return `The game's own rule: change tyres at least ${rule.stops === 1 ? "once" : rule.stops === 2 ? "twice" : "three times"}. Each missing stop adds ${STOP_PENALTY_SEC} seconds.`;
  return "Stop when you like, or not at all.";
}

/** The line on the strategy page. `next`: the tyre chosen for the next stop. */
export function dutyWords(rule, used, stops, laps, next = "") {
  const due = stopsDue(rule, used, stops);
  if (rule.kind === "free") return "";
  if (!due) return rule.kind === "gp" && used & KIND.W ? "Pit rules: not asked after wet tyres" : "Pit rules: done";
  const by = `by the end of lap ${laps - due}`;
  if (rule.kind === "stops") return due === 1 ? `Still needed: 1 stop, ${by}` : `Still needed: ${due} stops, the next ${by}`;
  const want = wanted(rule, used);
  return `Still needed: ${either(want)} tyres, ${by}` + (next && next !== "W" && want.length && !want.includes(next) ? `. ${WORD[next][0].toUpperCase()}${WORD[next].slice(1)} does not count` : "");
}

/** The engineer's part: at most three reminders, and a word when it is done. */
export class PitDuty {
  constructor() { this.reset(); }
  reset() { this.said = 0; this.open = false; }

  /** After every lap and every stop: what he says now, or "". `lap`: the one under way, `laps`: of the race. */
  say(rule, used, stops, lap, laps) {
    const due = stopsDue(rule, used, stops);
    if (!due) {
      const was = this.open;
      this.open = false;
      return !was ? "" : rule.kind === "gp" ? "That covers the tyre rule." : "That was the last stop you needed.";
    }
    this.open = true;
    const last = laps - due, left = last - lap; // laps in which he can still come in
    const level = left <= 0 ? 3 : left <= Math.min(5, Math.ceil(laps / 8)) ? 2 : lap >= 0.5 * laps ? 1 : 0;
    if (level <= this.said || left < 0) return "";
    this.said = level;
    const what = rule.kind === "stops" ? `${due} more ${due === 1 ? "stop" : "stops"}` : `${either(wanted(rule, used))} tyres`;
    const cost = rule.kind === "stops" ? "or it costs thirty seconds" : "or we are disqualified";
    return level === 3 ? `Last chance. Box this lap for ${rule.kind === "stops" ? "new" : either(wanted(rule, used))} tyres, ${cost}.`
      : level === 2 ? `We still need ${what}. Come in by lap ${last}, ${cost}.`
        : `Remember the pit rules: we still need ${what}, by lap ${last}.`;
  }
}
