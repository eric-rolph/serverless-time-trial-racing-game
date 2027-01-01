// How long a race is. The short ones count laps. The long ones have a distance, as in the real rules: as many whole
// laps as it takes to get past it. The leader gets the flag early when the time is up: one more lap after the one
// that is being driven then.

const HOUR = 3_600_000;
/** `metres` has to be exceeded. `limitMs`: two hours for a Grand Prix, one for the sprint. */
export const LONG_RACES = Object.freeze({
  sprint: Object.freeze({ name: "Sprint", metres: 100_000, limitMs: HOUR }),
  quarter: Object.freeze({ name: "Quarter Grand Prix", metres: 76_250, limitMs: 2 * HOUR }),
  half: Object.freeze({ name: "Half Grand Prix", metres: 152_500, limitMs: 2 * HOUR }),
  full: Object.freeze({ name: "Grand Prix", metres: 305_000, limitMs: 2 * HOUR }),
});
export const isLong = (length) => Object.hasOwn(LONG_RACES, length);

/** Laps of a race: a number as it is, a long race by the length of the circuit (m). */
export function lapsOf(length, lapMetres) {
  if (isLong(length)) return lapMetres > 0 ? Math.floor(LONG_RACES[length].metres / lapMetres) + 1 : 1;
  return Math.max(1, Math.min(20, Number(length) || 3));
}

/** Race time after which the leader gets his last lap; Infinity for a short race. */
export const limitOf = (length) => isLong(length) ? LONG_RACES[length].limitMs : Infinity;

/** The pace of a race against one fast lap: saving the car, traffic and used tyres (tools/long-race.mjs measures it). */
const RACE_PACE = 1.03;
/** About how long it takes, in ms. `lapMs`: a fast lap of the field. */
export function estimateMs(length, laps, lapMs, stops = 0, stopSec = 12) {
  const all = laps * lapMs * RACE_PACE + stops * stopSec * 1000, limit = limitOf(length);
  // The lap under way is finished, and one more follows.
  return all > limit ? { ms: limit + 1.5 * lapMs, cut: true } : { ms: all, cut: false };
}

/** "about 1 h 35 min": five minutes either way is as well as anybody can know it. */
export function aboutTime(ms) {
  const min = ms / 60_000;
  if (min < 20) return `about ${Math.max(1, Math.round(min))} min`;
  const five = 5 * Math.round(min / 5), h = Math.floor(five / 60), m = five % 60;
  return h ? `about ${h} h${m ? ` ${m} min` : ""}` : `about ${m} min`;
}

/** "74 laps, 308 km, about 1 h 35 min" */
export function lengthWords(length, laps, lapMetres, estimate) {
  const km = laps * lapMetres / 1000, time = aboutTime(estimate.ms);
  return `${isLong(length) ? `${LONG_RACES[length].name}: ` : ""}${laps} laps, ${km < 20 ? km.toFixed(1) : Math.round(km)} km, ${time}` +
    (estimate.cut ? `. Slower cars see the flag after ${limitOf(length) / HOUR === 1 ? "one hour" : "two hours"} and a last lap` : "");
}

/** A race time: 24:31.082, and 1:38:31.1 from an hour on. */
export function longTime(ms) {
  const long = ms >= 3_600_000, t = Math.max(0, long ? 100 * Math.round(ms / 100) : Math.round(ms || 0)), two = (n, len = 2) => String(n).padStart(len, "0");
  const h = Math.floor(t / 3_600_000), m = Math.floor(t / 60_000) % 60;
  return `${h ? `${h}:${two(m)}` : m}:${two(Math.floor(t / 1000) % 60)}.${long ? t % 1000 / 100 : two(t % 1000, 3)}`;
}
