// The road of a race as it looked at any moment the replay can show: rubber, marbles, dust, the dry line, brake marks.
// Every four seconds it copies the small picture the road is painted with (128 KB at most). Only the pictures the
// rolling replay and the incident clips can still ask for are kept: about 80, or 10 MB, however long the race is.
const EVERY = 4; // seconds

export class RoadTape {
  constructor() { this._at = []; this._pictures = []; this._spare = []; }

  get size() { return this._at.length; }

  reset() {
    this._spare.push(...this._pictures);
    this._at.length = this._pictures.length = 0;
  }

  /** Call as often as you like. `windows()`: [from, to] in seconds, the times that can still be watched. */
  record(at, picture, windows) {
    if (!picture || at < this._at.at(-1) + EVERY) return;
    this._prune(windows());
    let copy = this._spare.pop();
    if (copy?.length !== picture.length) copy = new Uint8Array(picture.length);
    copy.set(picture);
    this._at.push(at); this._pictures.push(copy);
  }

  _prune(windows) {
    const at = this._at;
    let n = 0;
    for (let i = 0; i < at.length; i++) {
      // A picture serves the time up to its neighbours on both sides; the newest still waits for the next one
      const from = at[i - 1] ?? -Infinity, to = at[i + 1] ?? Infinity;
      if (windows.some(([a, b]) => to >= a && from <= b)) { at[n] = at[i]; this._pictures[n++] = this._pictures[i]; }
      else this._spare.push(this._pictures[i]);
    }
    at.length = this._pictures.length = n;
  }

  /** Paints the road of second `time` into `out`. `now`: the road after the last picture, { at, picture }. */
  show(time, out, now = null) {
    const at = this._at;
    let i = at.length - 1;
    while (i >= 0 && at[i] > time) i--;
    const next = i + 1 < at.length ? { at: at[i + 1], picture: this._pictures[i + 1] } : now;
    const a = i < 0 ? next?.picture : this._pictures[i], b = next?.picture ?? a;
    if (!a || a.length !== out.length || b.length !== out.length) return false;
    const t = a === b || next.at <= at[i] ? 0 : Math.min(1, (time - at[i]) / (next.at - at[i]));
    if (t === 0) out.set(a);
    else for (let k = 0; k < out.length; k++) out[k] = a[k] + (b[k] - a[k]) * t + 0.5;
    return true;
  }
}
