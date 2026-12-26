// A car just behind the line can sit there for several seconds. The last
// half of the track cannot be its first forward split. Use the same rule
// in the clock and on the progress strip, even when a car rolls backwards.
export function timingProgress(progress, cursor, beforeGrid) {
  return beforeGrid || (cursor === 0 && progress > 0.5) ? 0 : progress;
}

// A flying lap and a standing-start time trial have different references.
// Keep a grid's clock in memory for one start. No storage keys or lap proof.
export class RaceTiming {
  constructor() {
    this.last = this.best = null;
    this.peak = 0;
    this.sectors = [];
    this.lastSplit = null;
    this.minis = [];
    this.startLap();
  }

  // Hold the reference from the start of this lap. Painting sector two
  // must not compare a new best in sector one to its just-updated time.
  startLap() {
    this.prior = this.sectors.slice();
    this.purple = [];
  }

  lap(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.last = ms;
    this.best = Math.min(ms, this.best ?? Infinity);
  }

  split(index, ticks, previousFastest = null) {
    if (Number.isInteger(ticks) && ticks > 0 && index >= 0) {
      const ref = this.prior[index];
      this.lastSplit = { index, ticks, difference: ref > 0 ? ticks - ref : null };
      if (previousFastest !== null) this.purple[index] = previousFastest;
      this.sectors[index] = Math.min(ticks, this.sectors[index] ?? Infinity);
    }
  }

  mini(index, ticks) {
    const previous = this.minis[index];
    if (!previous || ticks < previous) this.minis[index] = ticks;
    return !previous || ticks === previous ? "done" : ticks < previous ? "faster" : "slower";
  }

  // Use the two finish-line ticks. The current lap timer rolls to zero
  // after a crossing and cannot give the previous lap on every frame.
  crossing(ticks, cuts, count, tickMs) {
    if (!(ticks > 0)) return;
    this.lap(Math.round(ticks * tickMs));
    if (cuts.length !== count - 1) return;
    this.split(cuts.length, ticks - (cuts.at(-1) ?? 0));
  }
}
