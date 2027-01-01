// The cup: the season of season.js among real drivers. Six circuits, the same points, but for the eight fastest
// verified ranked laps on each. The rounds of everybody are the same: six periods of the rotation, counted from its first.
import { byPoints, POINTS, ROUND_MS, SEASON_ROUNDS } from "./season.js";

export const cupOf = (period) => Math.floor(period / SEASON_ROUNDS);

/** `rounds`: { period, track, top: [{ player, name, ms }] }, the fastest first. An update of the car can split a round
 *  in two events; then the better of a driver's two places counts. */
export function cupTable(rounds) {
  const drivers = new Map();
  for (const { period, top } of [...rounds].sort((a, b) => a.period - b.period)) {
    for (const lap of top) {
      const place = 1 + top.filter((o) => o.ms < lap.ms).length;
      if (place > POINTS.length) continue;
      let d = drivers.get(lap.player);
      if (!d) drivers.set(lap.player, d = { player: lap.player, name: "", rounds: new Map() });
      d.name = lap.name;
      d.rounds.set(period, Math.min(place, d.rounds.get(period) ?? Infinity));
    }
  }
  const rows = [...drivers.values()].map((d) => {
    const places = [...d.rounds.values()].sort((a, b) => a - b);
    return { ...d, places, wins: places.filter((p) => p === 1).length, points: places.reduce((sum, p) => sum + POINTS[p - 1], 0) };
  });
  rows.sort(byPoints);
  // Who is level in everything shares the place
  rows.forEach((r, i) => { r.pos = i && !byPoints(rows[i - 1], r) ? rows[i - 1].pos : i + 1; });
  return rows;
}

/** What the driver page shows. `data`: the answer of /api/cup. `nameOf(track)`: the name of a circuit, or "". */
export function cupView(data, { player = "", nameOf = () => "" } = {}) {
  const first = data.cup * SEASON_ROUNDS, table = cupTable(data.rounds), before = cupTable(data.last ?? []);
  const rounds = Array.from({ length: SEASON_ROUNDS }, (_, i) => {
    const period = first + i, events = data.rounds.filter((r) => r.period === period && r.top.length);
    const now = period === data.period, mine = table.find((r) => r.player === player)?.rounds.get(period);
    const winners = table.filter((r) => r.rounds.get(period) === 1).map((r) => r.name);
    return {
      n: i + 1, state: now ? "open" : period > data.period ? "ahead" : events.length ? "done" : "missed", title: nameOf(events.at(-1)?.track ?? "") || `Round ${i + 1}`,
      text: period > data.period ? "To come" : !events.length ? (now ? "Now, no laps yet" : "No laps")
        : `${now ? "Now, " : ""}${mine ? `P${mine}, ${POINTS[mine - 1]} points` : `${winners.join(" and ")} ${now ? "leads" : "won"}`}`,
    };
  });
  return {
    from: first * ROUND_MS, to: (first + SEASON_ROUNDS) * ROUND_MS, round: data.period - first + 1, rounds,
    table: table.map((r) => ({ pos: r.pos, name: r.name, wins: r.wins, points: r.points, division: data.divisions?.[r.player] ?? null, you: r.player === player })),
    last: before.length ? { names: before.filter((r) => r.pos === 1).map((r) => r.name), points: before[0].points } : null,
  };
}
