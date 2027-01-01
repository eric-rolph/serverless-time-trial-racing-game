// The road that changes (docs/DRIVING-NEXT.md §9, package 6), for the game around the kernel: which circuits have one,
// and where the rivals of a local race drove.
//
// The kernel alone knows the road: a grid of rubber, marbles and dust that it starts from the track file and changes
// with every tyre that passes. Ranked laps have only the player's car on it. In a local race the page reports the
// rivals (RoadPasses), and keeps each report with the tick before which it was made: the race's inputs and these
// reports together give the same road again, cell for cell (applyPasses).

/** Feature bit of a circuit whose road changes (physics/include/sim/sim.h, SIM_FEATURE_ROADSTATE). */
export const ROAD_STATE_BIT = 32;
export const hasRoadState = (sim) => ((sim?.features?.() ?? 0) & ROAD_STATE_BIT) !== 0;

const ROWS = 8;          // one report per 20 m and rival
const FIELDS = 6;        // tick, row, rows, from, to, work
const MAX_REPORTS = 400_000; // about three hours of a full field; 24 bytes each

/** What the two tyres of one side of a car slide into the road (J per metre): little when rolling, more the harder
 *  the car corners or brakes (m/s²). Fitted to the guide's own laps in the kernel: 30 on a straight, 150 at 1.7 g,
 *  230 at 2.2 g, 340 at 2.7 g, 510 at 3.4 g (the kernel's: 30, 154 to 172, 192 to 356, 207 to 248, 384 to 592). */
export const passWork = (side, along) => Math.min(2000, 30 + 0.42 * (side * side + along * along));

/** The reports of one race, in the order the kernel got them. */
export class RoadPasses {
  constructor() { this.reset(); }

  reset() {
    this.count = 0;
    this._on = null;
    this._log = this._log ?? new Int32Array(FIELDS * 4096);
    this._last = [];
  }

  /** Every rival of an AIRaceManager that is on the road, once per tick and after the kernel's step: each car is looked
   *  at every eighth tick. Does nothing on a circuit whose road never changes. */
  field(sim, tick, race) {
    if (!(this._on ??= hasRoadState(sim))) return;
    const { S, totalLen, kappa } = race.geom;
    for (let i = tick & 7; i < race.cars.length; i += 8) {
      const c = race.cars[i];
      if (c.retired || c.pitPhase !== "track" || !(c.v > 3)) continue;
      const s = c.s / totalLen * S;
      this.drive(sim, tick, i, S, s, c.lat, c.v * c.v * kappa[Math.floor(s) % S], c.ax);
    }
  }

  /** Car `i` is at centreline station `s` (samples, with its fraction), `lateral` m left of the centreline, with
   *  `side` and `along` m/s² of acceleration. Reports once it has covered another 20 m. Call between two steps. */
  drive(sim, tick, i, samples, s, lateral, side, along) {
    const row = ((Math.floor(s) % samples) + samples) % samples, last = this._last[i] ??= { row: -1, lateral: 0, work: 0, n: 0 };
    const gone = last.row < 0 ? samples : (row - last.row + samples) % samples;
    if (gone > 2 * ROWS) { last.row = row; last.lateral = lateral; last.work = last.n = 0; return; } // new, in the pits or put back on the road
    last.work += passWork(side, along); last.n++;
    if (gone < ROWS) return;
    this.add(sim, tick, last.row, gone, Math.round(100 * last.lateral), Math.round(100 * lateral), Math.round(last.work / last.n));
    last.row = row; last.lateral = lateral; last.work = last.n = 0;
  }

  add(sim, tick, row, rows, from, to, work) {
    if (this.count >= MAX_REPORTS || !sim.roadPass(row, rows, from, to, work)) return;
    if (FIELDS * (this.count + 1) > this._log.length) { const more = new Int32Array(2 * this._log.length); more.set(this._log); this._log = more; }
    this._log.set([tick, row, rows, from, to, work], FIELDS * this.count++);
  }

  /** For the race's record: a copy, six numbers a report. */
  toArray() { return this._log.slice(0, FIELDS * this.count); }
}

/** Gives the reports made before step `tick` to the kernel again; returns where to go on. */
export function applyPasses(sim, log, tick, at = 0) {
  for (; at < log.length && log[at] <= tick; at += FIELDS) sim.roadPass(log[at + 1], log[at + 2], log[at + 3], log[at + 4], log[at + 5]);
  return at;
}

// A narrow pair of tracks at a rejoin can fit entirely between the
// rubber samples. Preserve the strongest deposit inside each smaller
// interval. Interpolate laterally first, so two sides never add up.
function deposit(grid, first, end, col, t) {
  let value = 0;
  for (let row = first; row < end; row++) {
    const i = 120 * row + 3 * col + 2;
    value = Math.max(value, grid[i] * (1 - t) + grid[i + 3] * t);
  }
  return Math.round(255 * value);
}

/** The kernel's grid as a picture of `w` places along the lap by `h` across the road from edge to edge: red is the rubber
 *  laid since the start (`fresh` holds that, -1 = not read yet), blue the marbles as they lie. `half`: half the road's
 *  width at each place along (m). Paints the places from `from` on, every `step`-th. When supplied, `fine`
 *  is the second half of the same texture. Keep its soil independent of the drying and brake channels. */
export function paintRoad(grid, samples, half, fresh, out, w, h, from = 0, step = 1, fine = null) {
  for (let x = from; x < w; x += step) {
    const row = 120 * Math.min(samples - 1, Math.floor((x + 0.5) / w * samples)), scale = 40 / (2 * half[x] + 6);
    const start = Math.floor(x * samples / w);
    const mid = Math.floor((3 * x + 1) * samples / (3 * w));
    const late = Math.floor((3 * x + 2) * samples / (3 * w));
    const end = Math.floor((x + 1) * samples / w);
    for (let y = 0; y < h; y++) {
      const c = (2 * half[x] * (y + 0.5) / h + 3) * scale - 0.5, k = Math.floor(c), t = c - k, a = row + 3 * k, o = y * w + x;
      const rubber = grid[a] * (1 - t) + grid[a + 3] * t, loose = grid[a + 1] * (1 - t) + grid[a + 4] * t;
      if (fresh[o] < 0) fresh[o] = rubber;
      out[4 * o] = Math.max(0, Math.min(255, 255 * 6 * (rubber - fresh[o])));
      out[4 * o + 2] = Math.min(255, 255 * 1.7 * loose);
      if (fine) {
        // RGB are consecutive positions. Copy R into the previous
        // texel's alpha so linear interpolation needs just one lookup,
        // including at the finish line and between partial updates.
        const prev = x ? o - 1 : o + w - 1;
        fine[4 * prev + 3] = fine[4 * o] = deposit(grid, start, Math.max(mid, start + 1), k, t);
        fine[4 * o + 1] = deposit(grid, mid, Math.max(late, mid + 1), k, t);
        fine[4 * o + 2] = deposit(grid, late, Math.max(end, late + 1), k, t);
      }
    }
  }
}
