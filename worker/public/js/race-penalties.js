// Penalties that are served in the pits, and what they cost when they are not.
//
//   5 or 10 seconds   standing at the box before anybody touches the car, at the next stop, behind the safety car too.
//                     Whoever stops no more gets them added to his time: it costs the same.
//   drive-through     through the pit lane without stopping
//   stop and go       ten seconds at the box, no work on the car
//
// The last two have to be served within the next two full laps. Laps behind a safety car do not count, and nobody
// can serve them there unless he was in the pit lane already. Given in the last three laps, or still open at the flag,
// they cost 20 and 30 seconds. Whoever ignores one pays twice that.
//
// This is how long races and races with pit rules do it. In the short ones nobody has to stop, and the way through the
// pits would cost four times the five seconds: there the time is added at the end, as it always was.
//
// The account of a driver is part of his file with the stewards: `seconds` is what would be added to his time if the race
// ended now, with `held` and `orders` in it. So everybody serves or is charged, whatever happens.

export const STAND_SEC = 10, LINES = 2, LAST_LAPS = 3;
export const AT_END = Object.freeze({ through: 20, stopgo: 30 });
export const IGNORED = Object.freeze({ through: 40, stopgo: 60 });
const NAME = { through: "drive-through", stopgo: "stop and go" };

/** What a file with the stewards needs for it. */
export const account = () => ({ seconds: 0, held: 0, orders: [], served: 0, lane: false });

/** Seconds to stand at the next stop. */
export function hold(f, seconds) { f.held += seconds; f.seconds += seconds; }
/** A drive-through or a stop and go. True when it still has to be served; `late`: it is too late for that. */
export function order(f, kind, late) {
  f.seconds += AT_END[kind];
  if (!late) f.orders.push({ kind, lines: 0 });
  return !late;
}
/** Is a penalty of the last three laps of the race? */
export const tooLate = (lap, laps) => lap > laps - LAST_LAPS;

/** He drives into the pit lane. What he may serve there is settled now. */
export function intoLane(f, neutral) { f.lane = !neutral; }

/** He crosses the line on the track, not in the pit lane. Returns the order he has ignored, or null. */
export function overLine(f, neutral) {
  if (neutral) return null;
  for (const o of f.orders) o.lines++;
  const i = f.orders.findIndex((o) => o.lines > LINES);
  if (i < 0) return null;
  const [o] = f.orders.splice(i, 1);
  f.seconds += IGNORED[o.kind] - AT_END[o.kind];
  return o.kind;
}

/** What he has to serve first, or null: { kind, lines }. */
export const due = (f) => f.orders[0] ?? null;
/** The last lap in which he can come in, when he is in `lap` now. */
export const byLap = (f, lap) => lap + LINES - f.orders[0].lines;

/** How long he stands at the box before the crew may touch the car, and whether it may afterwards. */
export function atBox(f) {
  const go = f.lane && f.orders[0]?.kind === "stopgo";
  return { sec: f.held + (go ? STAND_SEC : 0), work: !go };
}
/** That is done. */
export function stood(f, { work }) {
  f.seconds -= f.held;
  f.served += f.held;
  f.held = 0;
  if (!work) settle(f);
}
/** He has gone through the pit lane without stopping. */
export function wentThrough(f) {
  if (!f.lane || f.orders[0]?.kind !== "through") return false;
  settle(f);
  return true;
}
function settle(f) {
  const o = f.orders.shift();
  f.seconds -= AT_END[o.kind];
  f.served += AT_END[o.kind];
}

// ---------------------------------------------------------------- words
/** How a decision goes on after the offence: " 5 seconds, served at the next stop." */
export const heldWords = (seconds) => `${seconds} seconds, served at the next stop or added at the end.`;
export const orderWords = (kind, lap) => kind === "through" ? `drive-through, by the end of lap ${lap}.` : `stop and go, by the end of lap ${lap}.`;

/** The line on the strategy page; "" when nothing is open. */
export function owedWords(f, lap) {
  const o = due(f), held = f.held ? `${f.held} s at your next stop, before the work on the car` : "";
  if (!o) return held && `Penalty: ${held}`;
  const by = `by the end of lap ${byLap(f, lap)}`;
  return (o.kind === "through" ? `Penalty: drive through the pit lane without stopping, ${by}` : `Penalty: stand ${STAND_SEC} s in your box, no work on the car, ${by}`) +
    (held ? `. And ${held}` : "");
}
/** The field of the wheel display: eleven characters at most. */
export function wheelWords(f, lap) {
  const o = due(f);
  return o ? `${o.kind === "through" ? "THRU" : "STOP 10"} L${byLap(f, lap)}` : f.held ? `BOX +${f.held} S` : "";
}
/** For the result: what came of his penalties. */
export function accountWords(f) {
  const added = f.seconds, out = [];
  if (f.served) out.push("Penalty served in the pits.");
  if (added) out.push(`${added} seconds of penalties added to the time.`);
  return out.join(" ");
}

/** The engineer's part: how to serve it, one reminder, and a word when it is done. */
export class PenaltyRadio {
  constructor() { this.reset(); }
  reset() { this.seen = 0; this.held = 0; this.order = ""; this.last = false; this.boxed = false; }

  /** Now and then, and at every stop. `told`: the stewards have just said it in full; `boxing`: he is on his way in. */
  say(f, lap, { told = false, boxing = false } = {}) {
    const o = due(f), kind = o?.kind ?? "", done = f.served > this.seen, was = this.held, had = this.order;
    this.seen = f.served; this.held = f.held; this.order = kind;
    if (kind !== had) this.last = false;
    if (f.held !== was) this.boxed = false;
    if (done) return kind ? `That one is served. Still to do: ${NAME[kind]} by lap ${byLap(f, lap)}.` : f.held ? "" : "Penalty served.";
    if (kind && !had && !told) return `We have a ${NAME[kind]}. Come in by lap ${byLap(f, lap)}.`;
    if (kind && had && !this.last && byLap(f, lap) <= lap) {
      this.last = true;
      return `Serve the ${NAME[kind]} now, this lap. ${IGNORED[kind]} seconds if we do not.`;
    }
    if (f.held > was && !told) return `${f.held} seconds penalty. We serve it at the next stop, before the tyres.`;
    if (f.held && boxing && !this.boxed) { this.boxed = true; return `${f.held} seconds penalty first, then the tyres. Stay on the brake.`; }
    return "";
  }
}
