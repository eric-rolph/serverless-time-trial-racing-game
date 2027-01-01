// A driver's rating from verified ranked laps, on any circuit, against the house lap of that circuit. It asks for no
// other drivers, so it is as right with three of them as with three thousand. The referee and the page both use it.
export const RATED_FROM = 3; // circuits before there is a rating
export const RATED_LAST = 6; // the newest circuits that count, as many as a season has
export const RATED_BEST = 4; // of those, the best ones
/** Lowest rating of divisions 1, 2 and 3: on average the time of the gold, silver and bronze medal. */
export const DIVISIONS = Object.freeze([943, 870, 769]);

/** `results`: { period, ms, reference }, one or more for each circuit. { rating, division } are null before the third circuit. */
export function ratingOf(results) {
  const best = new Map();
  for (const { period, ms, reference } of results ?? []) {
    if (!(ms > 0) || !(reference > 0) || !Number.isInteger(period)) continue;
    best.set(period, Math.max(best.get(period) ?? 0, 1000 * reference / ms));
  }
  const circuits = best.size;
  if (circuits < RATED_FROM) return { rating: null, division: null, circuits };
  const last = [...best].sort((a, b) => b[0] - a[0]).slice(0, RATED_LAST).map(([, score]) => score).sort((a, b) => b - a).slice(0, RATED_BEST);
  const rating = Math.round(last.reduce((a, b) => a + b, 0) / last.length), at = DIVISIONS.findIndex((from) => rating >= from);
  return { rating, division: at < 0 ? DIVISIONS.length + 1 : at + 1, circuits };
}
