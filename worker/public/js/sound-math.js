// Two crank revolutions per four-stroke cycle. Share this clock across the
// local power unit, rival loops, backup worklet and simple oscillator fallback.
export const cycleHz = rpm => rpm/120;

// Arithmetic that the engine, the tyres and the brakes share. A file of its own, because each of the three goes to the
// audio thread by itself: a synth inside another one's bundle would try to register twice. At the end what the way through
// the open air does to a sound: the own car and the others need the same.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Sine and tanh are called some fifty times for every sample. These are three times as fast and right to 1 in 9000.
const SIN = Float64Array.from({ length: 4098 }, (_, i) => Math.sin((i / 4096) * Math.PI * 2));
const SIN_K = 4096 / (Math.PI * 2);
export function sin(x) {
  const t = x * SIN_K, f = Math.floor(t), i = f & 4095;
  return SIN[i] + (SIN[i + 1] - SIN[i]) * (t - f);
}
export function tanh(x) {
  if (x > 4.9) return 1;
  if (x < -4.9) return -1;
  const q = x * x;
  return (x * (135135 + q * (17325 + q * (378 + q)))) / (135135 + q * (62370 + q * (3150 + 28 * q)));
}

const TAPS = 14;

/**
 * Lets a synth work at about 32 kHz whatever the sound card runs at, and brings its channels back up with a short
 * filter. The engine, tyre and brake models hold nothing above 11 kHz, so nothing is lost but a third of the work (two
 * thirds with a 96 kHz card).
 */
export class LowRate {
  constructor(cardRate, channels) {
    const r = cardRate / 32000;
    [this.up, this.down] = r < 1.3 ? [1, 1] : r < 2.3 ? [3, 2] : r < 4.5 ? [3, 1] : [6, 1];
    /** The rate the synth has to be built for. */
    this.rate = cardRate * this.down / this.up;
    this.channels = channels;
    this.at = 0; // where the next output lies between two inputs, in steps of 1/up
    this.size = 0;
    // One windowed sinc per position between two samples: flat to 11 kHz, 60 dB down from 21 kHz on
    this.fir = new Float32Array(this.up * TAPS);
    for (let p = 0; p < this.up; p++) {
      let sum = 0;
      for (let k = 0; k < TAPS; k++) {
        const x = k - (TAPS / 2 - 1) - p / this.up, w = 0.5 + 0.5 * Math.cos(Math.PI * clamp(x / (TAPS / 2), -1, 1));
        const h = (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w;
        this.fir[p * TAPS + k] = h; sum += h;
      }
      for (let k = 0; k < TAPS; k++) this.fir[p * TAPS + k] /= sum;
    }
  }

  _fit(n) {
    this.size = n;
    const most = Math.ceil((n * this.down) / this.up) + 1;
    this.line = Array.from({ length: this.channels }, () => new Float32Array(TAPS + most));
    this.views = Array.from({ length: most + 1 }, (_, m) => this.line.map((l) => l.subarray(TAPS, TAPS + m)));
    this.ramp = Array.from({ length: most + 1 }, (_, m) => new Float32Array(m));
  }

  /** How many low-rate samples the next `n` output samples need. */
  need(n) {
    if (n !== this.size) this._fit(n);
    return Math.floor((this.at + n * this.down) / this.up);
  }

  /** The arrays for the synth to fill, one per channel, `m` = need(n) long. */
  inputs(m) { return this.views[m]; }

  /** An audio-rate parameter at the low rate. */
  param(values, m) {
    if (values.length === 1 || this.up === 1) return values;
    const out = this.ramp[m], step = this.up === 1 ? 1 : this.up / this.down, last = values.length - 1;
    out.length && (out[0] = values[0]);
    for (let i = 1; i < m; i++) { const x = Math.min(last, i * step), a = x | 0, b = a < last ? a + 1 : a; out[i] = values[a] + (values[b] - values[a]) * (x - a); }
    return out;
  }

  /** After the synth has filled inputs(m): the same sound at the rate of the card. */
  output(outs, m) {
    const { up, down, fir } = this, n = outs[0].length;
    let end = this.at;
    for (let c = 0; c < this.channels; c++) {
      const x = this.line[c], out = outs[c];
      if (up === 1) { if (out) out.set(this.views[m][c]); continue; }
      let p = this.at, i = 0;
      if (out) for (let s = 0; s < n; s++) {
        let y = 0;
        for (let k = 0, h = p * TAPS; k < TAPS; k++) y += x[i + k] * fir[h + k];
        out[s] = y;
        p += down;
        while (p >= up) { p -= up; i++; }
      }
      x.copyWithin(0, m, m + TAPS);
    }
    if (up > 1) end = this.at + n * down - m * up;
    this.at = up === 1 ? 0 : end;
  }
}

/** Slow restless weather between a source and the ear: about -1..1, new every quarter of a second. One object a source. */
export class Breeze {
  constructor(seed = 1) { this.seed = (Math.imul(seed + 1, 0x9e3779b1) >>> 0) || 1; this.a = 0; this.b = 0; }
  _luck() { let s = this.seed; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.seed = s >>> 0; return this.seed / 2147483648 - 1; }
  step(dt) {
    const k = clamp(dt || 0, 0, 0.1) / 0.16, kick = Math.sqrt(3 * k);
    this.a = clamp(this.a * (1 - k) + kick * 0.62 * this._luck(), -2, 2); // the whole sound
    this.b = clamp(this.b * (1 - k) + kick * 0.62 * this._luck(), -2, 2); // its high notes, which suffer more
  }
}

/**
 * How much later the sound comes that touches the road on its way from the tail pipe to a microphone: metres apart, the
 * height of the microphone over that road. The two meet and take whole notes out of each other; the gap wanders down
 * while a car comes near and up again when it has gone.
 */
export function roadBounce(metres, high) {
  const from = 0.45, ear = clamp(high || 2, 0.4, 30), flat2 = Math.max(1, metres * metres - (ear - from) ** 2);
  return (Math.sqrt(flat2 + (ear + from) ** 2) - Math.sqrt(flat2 + (ear - from) ** 2)) / 343;
}
