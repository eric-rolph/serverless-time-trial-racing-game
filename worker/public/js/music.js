// Four original pieces for the menus, the grid, the result and the replay, played by a small synthesizer in the audio
// thread. No recordings, nothing to download but this file, and it is only asked for when music is on.
// Each piece is written down in PIECES: chords, a bass line, a figure, a tune and the drums, in layers that come and go.

const TAU = Math.PI * 2;
const hz = (note) => 440 * 2 ** ((note - 69) / 12);
const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);

// Notes are MIDI numbers, one step is a sixteenth, "." is silence, "-" holds. `form` says for every four bars which layers
// play: p pad, b bass, d drums, a figure, l tune, h only the hats. After the last part it starts over.
const row = (s) => s.trim().split(/\s+/);
export const PIECES = Object.freeze({
  // Night over the paddock: calm, minor, always moving a little
  menu: {
    bpm: 92, gain: 1.0, swing: 0.05,
    chords: [[50, 57, 60, 65, 72], [46, 58, 62, 65, 69], [53, 57, 60, 67, 72], [48, 55, 64, 67, 74]], bars: 2,
    bass: row("0 . . 0 . . 0 . . . 12 . 0 . 7 ."),
    figure: row("0 2 4 3 1 2 4 2 3 1 4 2 0 3 2 4"), figureUp: 12,
    tune: [row("77 - - - - - 76 - 74 - - - - - . ."), row("72 - - - . . 74 - 69 - - - - - - -"), row("70 - - - - - 72 - 74 - - - 77 - - -"), row("76 - - - - - - - . . . . 74 - 72 -"),
      row("74 - - - - - . . 72 - 69 - - - . ."), row("67 - - - 69 - - - 72 - - - - - . ."), row("67 - - - - - 64 - 67 - - - 72 - - -"), row("74 - - - - - - - - - . . . . . .")],
    kick: row("x . . . . . . . x . . x . . . ."), snare: row(". . . . x . . . . . . . x . . ."), hat: row("x . x x x . x . x . x x x . x o"),
    form: ["p", "pa", "pab", "pabh", "pabd", "pabdl", "pabdl", "pal"], bright: 0.42, echo: 0.42, room: 0.5,
  },
  // Before the lights: one note that will not let go, more of everything every four bars
  grid: {
    bpm: 126, gain: 0.95, swing: 0,
    chords: [[52, 59, 64, 66, 71], [52, 60, 64, 67, 71], [52, 57, 64, 69, 72], [52, 59, 63, 66, 69]], bars: 2,
    bass: row("0 0 12 0 0 0 12 0 0 0 12 0 0 10 12 7"),
    figure: row("0 . 2 . 3 . 2 . 4 . 2 . 3 . 1 ."), figureUp: 12,
    tune: [row("76 - - - - - - - - - - - 78 - 79 -"), row("78 - - - - - - - 71 - - - - - - -"), row("79 - - - - - - - - - - - 78 - 76 -"), row("74 - - - - - - - 71 - - - - - - -"),
      row("76 - - - - - 74 - 72 - - - 74 - 76 -"), row("76 - - - - - - - 72 - - - 69 - - -"), row("71 - - - - - - - - - - - 75 - 78 -"), row("78 - - - 81 - 78 - 75 - - - - - - -")],
    kick: row("x . . . x . . . x . . . x . . ."), snare: row(". . . . x . . . . . . . x . . x"), hat: row(". . x . . . x . . . x . . . x x"),
    form: ["pb", "pbh", "pbah", "pbad", "pbadl", "pbad"], bright: 0.5, echo: 0.3, room: 0.34,
  },
  // The board is up: major, open, room to breathe
  results: {
    bpm: 100, gain: 1.0, swing: 0.04,
    chords: [[55, 62, 67, 71, 74], [50, 62, 66, 69, 74], [52, 59, 67, 71, 74], [48, 60, 67, 71, 74]], bars: 1,
    bass: row("0 . . . 0 . 0 . . . 7 . 12 . 7 ."),
    figure: row("4 . 2 3 . 1 2 . 4 . 3 1 . 2 3 ."), figureUp: 12,
    tune: [row("74 - - - 71 - - - 74 - 79 - - - . ."), row("78 - - - 74 - - - - - . . 69 - 71 -"), row("71 - - - - - 74 - 76 - - - 74 - . ."), row("72 - - - 71 - 67 - - - - - - - . .")],
    kick: row("x . . . . . x . x . . . . . . ."), snare: row(". . . . x . . . . . . . x . . ."), hat: row("x . x . x . x . x . x . x . x o"),
    form: ["pa", "pab", "pabd", "pabdl", "pabdl", "pbd", "pabdl", "pa"], bright: 0.55, echo: 0.36, room: 0.42,
  },
  // Watching it again: a loose groove that stays out of the way of the cars
  replay: {
    bpm: 108, gain: 0.95, swing: 0.10,
    chords: [[45, 60, 64, 67, 71], [50, 60, 65, 69, 72], [43, 59, 62, 65, 69], [40, 59, 62, 67, 71]], bars: 1,
    bass: row("0 . . 0 . 0 12 . . 10 . 0 . . 7 10"),
    figure: row(". . 3 . . 4 . 2 . . 3 . . 1 . 4"), figureUp: 0,
    tune: [row("76 - - 74 - - 72 - . . 69 - - - . ."), row("72 - - - . . 69 - 65 - - - . . . ."), row("74 - - 72 - - 71 - . . 67 - - - . ."), row("71 - - - - - . . 74 - 76 - 74 - 71 -")],
    kick: row("x . . x . . x . . x . . . . . ."), snare: row(". . . . x . . o . . . . x . . ."), hat: row("x o x . x o x . x . x o x . x ."),
    form: ["pb", "pbh", "pbd", "pbda", "pbdal", "pbdal", "pbda", "pbh"], bright: 0.5, echo: 0.26, room: 0.3,
  },
});

/** Bends of a saw at its edge, so that it does not ring in the top octaves. */
function edge(p, d) { if (p < d) { p /= d; return p + p - p * p - 1; } if (p > 1 - d) { p = (p - 1) / d; return p * p + p + p + 1; } return 0; }

export class MusicSynth {
  constructor(rate) {
    this.rate = rate;
    this.seed = 0x2545f491;
    this.pad = Array.from({ length: 5 }, (_, i) => ({ f: 0, goal: 0, a: (i * 0.37) % 1, b: (i * 0.61 + 0.2) % 1, c: (i * 0.17 + 0.5) % 1 }));
    this.plucks = Array.from({ length: 8 }, () => ({ f: 0, p: 0, q: 0, env: 0, dec: 0, lp: 0, pan: 0, amp: 0 }));
    this.bass = { f: 0, goal: 0, p: 0, s: 0, env: 0, on: 0, ic1: 0, ic2: 0, open: 0 };
    this.lead = { f: 0, goal: 0, p: 0, env: 0, on: 0, lp: 0, vib: 0 };
    this.kick = { t: 9, p: 0 }; this.snare = { t: 9, lp: 0, bp: 0, p: 0, g: 0 }; this.hat = { t: 9, hp: 0, len: 0.03, g: 0 };
    this.level = { p: 0, b: 0, d: 0, h: 0, a: 0, l: 0 }; this.goal = { p: 0, b: 0, d: 0, h: 0, a: 0, l: 0 };
    this.padLp = [0, 0, 0, 0];
    this.echo = [new Float32Array(Math.ceil(rate * 1.2)), new Float32Array(Math.ceil(rate * 1.2))]; this.echoAt = 0; this.echoLp = [0, 0];
    this.lines = [0.0431, 0.0533, 0.0617, 0.0719].map((s) => new Float32Array(Math.round(s * rate))); this.lineAt = [0, 0, 0, 0]; this.lineLp = [0, 0, 0, 0];
    this.duck = 1; this.gate = 0; this.want = 0; this.next = null; this.name = null;
    this.calm = 0; this.calmGoal = 0;
    this.setGate = 1 - Math.exp(-1 / (0.05 * rate));
    this.slow = 1 - Math.exp(-1 / (0.6 * rate));
    this.i = 0; this.plucked = 0;
  }

  /** Changes to a piece (null stops), within 150 ms; `calm` leaves only pad and figure, softly. */
  play(name, calm = false) {
    this.calmGoal = calm ? 1 : 0;
    if (name === (this.next ?? this.name) && (name === null || this.want === 1)) return;
    if (name === null || !PIECES[name]) { this.want = 0; this.next = null; this.stopping = true; return; }
    this.stopping = false;
    if (name === this.name) { this.want = 1; this.next = null; return; }
    this.next = name; this.want = 0;
    if (this.gate < 1e-3) this._begin();
  }

  _begin() {
    this.name = this.next; this.next = null; this.want = 1; this.calm = this.calmGoal;
    const p = this.piece = PIECES[this.name];
    this.step = -1; this.left = 0; this.stepLen = (60 / p.bpm / 4) * this.rate;
    for (const k in this.level) this.level[k] = this.goal[k] = 0;
    for (const v of this.plucks) v.env = 0;
    this.bass.env = this.bass.on = this.lead.env = this.lead.on = 0;
    for (const e of this.echo) e.fill(0);
    for (const l of this.lines) l.fill(0);
  }

  _step() {
    const p = this.piece, s = ++this.step, in16 = s & 15, bar = s >> 4, part = p.form[(bar >> 2) % p.form.length], chord = p.chords[Math.floor(bar / p.bars) % p.chords.length];
    this.left += this.stepLen * (in16 & 1 ? 1 - p.swing : 1 + p.swing);
    if (in16 === 0) {
      for (const k in this.goal) this.goal[k] = part.includes(k) || (k === "h" && part.includes("d")) ? 1 : 0;
      if (s === 0) { this.level.p = 0.2; }
      for (let i = 0; i < 5; i++) { this.pad[i].goal = hz(chord[i] + (i === 0 ? 12 : 0)); if (s === 0) this.pad[i].f = this.pad[i].goal; }
    }
    const b = p.bass[in16]; // from E1 up: lower notes only shake
    if (b !== ".") { this.bass.goal = hz(chord[0] - (chord[0] > 51 ? 24 : 12) + Number(b)); if (this.bass.env < 0.01) this.bass.f = this.bass.goal; this.bass.on = this.stepLen * 1.5; this.bass.open = 1; }
    const f = p.figure[in16];
    if (f !== ".") {
      const v = this.plucks[this.plucked = (this.plucked + 1) & 7];
      v.f = hz(chord[Number(f)] + p.figureUp + (chord[Number(f)] < 60 ? 12 : 0)); v.env = 1; v.p = 0; v.q = 0.3; v.lp = 0;
      v.dec = Math.exp(-1 / ((0.16 + 0.10 * p.room) * this.rate)); v.amp = in16 % 4 === 0 ? 1 : 0.68; v.pan = (this.plucked & 1 ? 1 : -1) * 0.55;
    }
    const line = p.tune[bar % p.tune.length][in16];
    if (line === ".") this.lead.on = 0;
    else if (line !== "-") { this.lead.goal = hz(Number(line)); if (this.lead.env < 0.02) this.lead.f = this.lead.goal; this.lead.on = 1; this.lead.vib = 0; }
    if (p.kick[in16] === "x") { this.kick.t = 0; this.kick.p = 0; }
    if (p.snare[in16] !== ".") { this.snare.t = 0; this.snare.g = p.snare[in16] === "x" ? 1 : 0.35; }
    if (p.hat[in16] !== ".") { this.hat.t = 0; this.hat.len = p.hat[in16] === "o" ? 0.11 : 0.026; this.hat.g = in16 % 4 === 2 ? 1 : 0.62; }
    // A fill on the last beat of every eighth bar
    if ((bar & 7) === 7 && in16 >= 12 && this.goal.d) { this.snare.t = 0; this.snare.g = 0.4 + 0.15 * (in16 - 12); }
  }

  _noise() { let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x; return x / 2147483648; }

  render(L, R) {
    const n = L.length, dt = 1 / this.rate;
    if (this.gate < 1e-4 && this.want === 0 && !this.next) { L.fill(0); if (R !== L) R.fill(0); this.gate = 0; if (this.stopping) this.name = null; return false; }
    if (!this.piece) this._begin();
    const slow = this.slow * n;
    for (const k in this.level) this.level[k] += (this.goal[k] - this.level[k]) * Math.min(1, slow);
    this.calm += (this.calmGoal - this.calm) * Math.min(1, slow * 1.5);
    const p = this.piece, lv = this.level, calm = this.calm, busy = 1 - calm;
    const phase = (this.i / this.rate) * TAU, cut = 1 - Math.exp(-TAU * (700 + 4200 * p.bright * (0.6 + 0.4 * Math.sin(phase * 0.053)) * (1 - 0.6 * calm)) * dt);
    const padG = 0.050 * lv.p, figG = 0.105 * lv.a * (1 - 0.35 * calm), bassG = 0.20 * lv.b * busy, leadG = 0.088 * lv.l * busy, drumG = lv.d * busy, hatG = 0.15 * lv.h * busy;
    const echoLen = Math.min(this.echo[0].length - 1, Math.round(this.stepLen * 3)), lineK = 1 - Math.exp(-TAU * 3600 * dt), glide = 1 - Math.exp(-dt / 0.03), padGlide = 1 - Math.exp(-dt / 0.12);
    for (let i = 0; i < n; i++) {
      if (--this.left <= 0) this._step();
      // Pad: three saws a note, one left, one right, one in the middle
      let pl = 0, pr = 0;
      for (let k = 0; k < 5; k++) {
        const v = this.pad[k]; v.f += (v.goal - v.f) * padGlide;
        const d0 = v.f * dt, d1 = d0 * 1.0046, d2 = d0 * 0.9957;
        v.a += d0; if (v.a >= 1) v.a--; v.b += d1; if (v.b >= 1) v.b--; v.c += d2; if (v.c >= 1) v.c--;
        const m = (2 * v.a - 1 - edge(v.a, d0)) * 0.6;
        pl += 2 * v.b - 1 - edge(v.b, d1) + m; pr += 2 * v.c - 1 - edge(v.c, d2) + m;
      }
      const q = this.padLp;
      q[0] += (pl - q[0]) * cut; q[1] += (q[0] - q[1]) * cut; q[2] += (pr - q[2]) * cut; q[3] += (q[2] - q[3]) * cut;
      // Kick, and the breath it leaves to everything else
      const kd = this.kick; let drum = 0;
      if (kd.t < 0.4) { kd.p += (46 + 120 * Math.exp(-kd.t * 34)) * dt; drum = Math.sin(TAU * kd.p) * Math.exp(-kd.t * 9.5) * Math.min(1, kd.t * 900) * 0.42; kd.t += dt; }
      const pump = 1 - 0.32 * drumG * Math.exp(-kd.t * 8) * (kd.t < 0.4 ? 1 : 0);
      const sn = this.snare; let clap = 0;
      if (sn.t < 0.3) {
        const w = this._noise(); sn.lp += (w - sn.lp) * 0.42; sn.bp += (sn.lp - sn.bp) * 0.12; sn.p += 186 * dt;
        clap = ((sn.lp - sn.bp) * Math.exp(-sn.t * 17) * 0.46 + Math.sin(TAU * sn.p) * Math.exp(-sn.t * 30) * 0.15) * sn.g; sn.t += dt;
      }
      const ht = this.hat; let hat = 0;
      if (ht.t < 0.3) { const w = this._noise(); ht.hp += (w - ht.hp) * 0.55; hat = (w - ht.hp) * Math.exp(-ht.t / ht.len) * ht.g; ht.t += dt; }
      // Bass: saw and a sine an octave under the cut-off, through a filter that opens with each note
      const bs = this.bass; bs.f += (bs.goal - bs.f) * glide;
      if (bs.on > 0) { bs.on--; bs.env += (1 - bs.env) * 0.02; } else bs.env *= 1 - 22 * dt;
      bs.open *= 1 - 9 * dt;
      const bd = bs.f * dt; bs.p += bd; if (bs.p >= 1) bs.p--;
      const g = Math.tan(Math.PI * Math.min(0.2, (150 + 900 * bs.open) * dt)), k1 = 1 / 1.1, den = 1 / (1 + g * (g + k1));
      const v0 = 2 * bs.p - 1 - edge(bs.p, bd), v1 = (bs.ic1 + g * (v0 - bs.ic2)) * den, v2 = bs.ic2 + g * v1; bs.ic1 = 2 * v1 - bs.ic1; bs.ic2 = 2 * v2 - bs.ic2;
      const bass = Math.tanh((v2 * 0.9 + 0.5 * Math.sin(TAU * bs.p)) * 1.3) * bs.env * bassG * pump;
      // Figure: short plucked notes, left and right in turn
      let fl = 0, fr = 0;
      for (let k = 0; k < 8; k++) {
        const v = this.plucks[k]; if (v.env < 1e-3) continue;
        const d = v.f * dt; v.p += d; if (v.p >= 1) v.p--; v.q += d * 1.006; if (v.q >= 1) v.q--;
        const x = (4 * Math.abs(v.p - 0.5) - 1) * 0.7 + (2 * v.q - 1 - edge(v.q, d)) * 0.42;
        v.lp += (x - v.lp) * Math.min(0.9, TAU * (700 + 7000 * v.env * v.env * (0.5 + p.bright) * (1 - 0.5 * calm)) * dt); v.env *= v.dec;
        const y = v.lp * v.env * v.amp; fl += y * (0.5 - 0.5 * v.pan); fr += y * (0.5 + 0.5 * v.pan);
      }
      // Tune: a round voice with a late vibrato
      const ld = this.lead; ld.vib = Math.min(1, ld.vib + 1.3 * dt);
      ld.f += (ld.goal - ld.f) * glide * 1.6; ld.env += ((ld.on ? 1 : 0) - ld.env) * (ld.on ? 14 : 7) * dt;
      ld.p += ld.f * (1 + 0.0045 * ld.vib * Math.sin(phase * 5.2 + i * dt * TAU * 5.2)) * dt; if (ld.p >= 1) ld.p--;
      const sq = Math.tanh(Math.sin(TAU * ld.p) * 1.9) + 0.22 * Math.sin(2 * TAU * ld.p); ld.lp += (sq - ld.lp) * 0.38;
      const lead = ld.lp * ld.env * leadG;
      // Echo on the figure and the tune, three sixteenths apart, from side to side
      const e = this.echo, at = this.echoAt, back = at - echoLen < 0 ? at - echoLen + e[0].length : at - echoLen, el = e[0][back], er = e[1][back];
      this.echoLp[0] += (el - this.echoLp[0]) * 0.32; this.echoLp[1] += (er - this.echoLp[1]) * 0.32;
      e[0][at] = fr * figG * 0.8 + lead * 0.7 + this.echoLp[1] * p.echo; e[1][at] = fl * figG * 0.8 + this.echoLp[0] * p.echo;
      if (++this.echoAt >= e[0].length) this.echoAt = 0;
      const dryL = q[1] * padG * pump + fl * figG + lead * 0.8 + el * 0.62, dryR = q[3] * padG * pump + fr * figG + lead * 0.8 + er * 0.62;
      // Room: four lines that feed each other
      const ln = this.lines, la = this.lineAt, lp = this.lineLp, a = ln[0][la[0]], b = ln[1][la[1]], c = ln[2][la[2]], d = ln[3][la[3]], h = 0.40;
      lp[0] += (a - lp[0]) * lineK; lp[1] += (b - lp[1]) * lineK; lp[2] += (c - lp[2]) * lineK; lp[3] += (d - lp[3]) * lineK;
      const sum = lp[0] + lp[1] + lp[2] + lp[3], inL = dryL + clap * drumG * 0.5, inR = dryR + clap * drumG * 0.5;
      ln[0][la[0]] = inL + (sum - 2 * lp[0]) * h; ln[1][la[1]] = inR + (sum - 2 * lp[1]) * h; ln[2][la[2]] = inL + (sum - 2 * lp[2]) * -h; ln[3][la[3]] = inR + (sum - 2 * lp[3]) * h;
      for (let k = 0; k < 4; k++) if (++la[k] >= ln[k].length) la[k] = 0;
      this.gate += (this.want - this.gate) * this.setGate;
      const mid = bass + (drum + clap) * drumG, out = this.gate * p.gain * 1.25;
      L[i] = Math.tanh((dryL + mid + hat * hatG * 0.8 + (a + c) * 0.36 * p.room) * out);
      const right = Math.tanh((dryR + mid + hat * hatG + (b + d) * 0.36 * p.room) * out);
      if (R === L) L[i] = 0.5 * (L[i] + right); else R[i] = right;
    }
    this.i += n;
    if (this.next && this.gate < 0.02) this._begin();
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

// What plays in which scene, and whether only its quiet half
const SCENE_MUSIC = Object.freeze({ menu: ["menu", false], pause: ["menu", true], grid: ["grid", false], results: ["results", false], replay: ["replay", false], drive: [null, false] });

export class Music {
  /** `out` is where the music goes in the graph of `ctx`. */
  constructor(ctx, out) { this.ctx = ctx; this.out = out; this.node = null; this.wired = false; }

  async load() {
    if (!this.ctx.audioWorklet || typeof AudioWorkletNode === "undefined") return false;
    await this.ctx.audioWorklet.addModule(new URL("./music.js", import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, "ar01-music", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.loose = this.ctx.createGain(); // behind an unplugged gain the worklet rests
    this.node.connect(this.loose);
    if (this.scene) this.setScene(this.scene);
    return true;
  }

  /** Returns whether something plays there. */
  setScene(scene) {
    this.scene = scene;
    const [name, calm] = this.on === false ? [null, false] : SCENE_MUSIC[scene] ?? [null, false];
    if (!this.node) return !!name;
    clearTimeout(this.off);
    if (name && !this.wired) { this.wired = true; this.loose.connect(this.out); }
    if (!name) this.off = setTimeout(() => { if (this.wired) { this.wired = false; this.loose.disconnect(); } }, 1000);
    this.node.port.postMessage({ name, calm });
    return !!name;
  }
  setOn(on) { this.on = !!on; if (this.scene) this.setScene(this.scene); }
}

if (typeof registerProcessor === "function" && typeof AudioWorkletProcessor === "function") {
  registerProcessor("ar01-music", class extends AudioWorkletProcessor {
    synth = new MusicSynth(sampleRate);
    constructor() { super(); this.port.onmessage = (e) => this.synth.play(e.data.name, e.data.calm); }
    process(_, outputs) { const o = outputs[0]; this.synth.render(o[0], o[1] ?? o[0]); return true; }
  });
}
