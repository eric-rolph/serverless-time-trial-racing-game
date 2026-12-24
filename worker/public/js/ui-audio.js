// The small sounds of the menus and of a lap: ten of them, made from code, each at most 120 ms long.

const TAU = Math.PI * 2;
// Each sound is a list of parts: [start ms, length ms, Hz from, Hz to, level, kind]. "tone" rings, "tick" is a dry knock.
const SOUNDS = Object.freeze({
  focus: [[0, 14, 1900, 1700, 0.8, "tick"], [0, 26, 1240, 1200, 0.35, "tone"]],
  click: [[0, 9, 2600, 1500, 1, "tick"], [0, 48, 640, 560, 0.8, "tone"], [0, 34, 1530, 1470, 0.35, "tone"]],
  back: [[0, 9, 1800, 1100, 0.8, "tick"], [0, 62, 560, 410, 0.9, "tone"]],
  toggle: [[0, 8, 2800, 1900, 0.9, "tick"], [28, 9, 3300, 2400, 0.8, "tick"], [28, 44, 980, 960, 0.5, "tone"]],
  error: [[0, 46, 196, 178, 1, "buzz"], [62, 58, 176, 156, 1, "buzz"]],
  start: [[0, 12, 2200, 900, 1, "tick"], [0, 112, 330, 660, 0.9, "tone"], [18, 100, 660, 1320, 0.45, "tone"]],
  sectorBetter: [[0, 56, 880, 880, 0.8, "tone"], [50, 70, 1320, 1320, 0.9, "tone"]],
  sectorWorse: [[0, 56, 659, 659, 0.8, "tone"], [50, 70, 494, 494, 0.9, "tone"]],
  best: [[0, 44, 988, 988, 0.7, "tone"], [34, 46, 1318, 1318, 0.8, "tone"], [68, 52, 1976, 1976, 0.8, "tone"]],
  warning: [[0, 42, 1046, 1046, 1, "tone"], [0, 42, 1568, 1568, 0.4, "tone"], [70, 48, 1046, 1046, 1, "tone"], [70, 48, 1568, 1568, 0.4, "tone"]],
});
export const UI_SOUNDS = Object.freeze(Object.keys(SOUNDS));
const LOUDNESS = -30; // LUFS, measured over the 400 ms a short sound is heard in

/** Loudness of a short mono sound over a window of 400 ms, as the broadcast standard weighs it. */
export function shortLoudness(x, rate) {
  // High shelf and high-pass of ITU-R BS.1770, worked out for any sample rate
  let k = Math.tan((Math.PI * 1681.974) / rate), q = 0.7071752, vh = 10 ** (3.99984 / 20), vb = vh ** 0.4996667741545416, a0 = 1 + k / q + k * k;
  const b = [(vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0], a = [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  k = Math.tan((Math.PI * 38.13547) / rate); q = 0.5003270; a0 = 1 + k / q + k * k;
  const c = [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0, sum = 0;
  const win = Math.round(rate * 0.4), n = Math.max(x.length, win), hist = new Float64Array(n);
  let most = 0;
  for (let i = 0; i < n; i++) {
    const s = i < x.length ? x[i] : 0, y = b[0] * s + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    x2 = x1; x1 = s; y2 = y1; y1 = y;
    const v = y - 2 * u1 + u2 - c[0] * v1 - c[1] * v2;
    u2 = u1; u1 = y; v2 = v1; v1 = v;
    hist[i] = v * v; sum += v * v; if (i >= win) sum -= hist[i - win];
    if (sum > most) most = sum;
  }
  return -0.691 + 10 * Math.log10((2 * most) / win + 1e-12); // on both channels
}

/** One sound as samples, at the same loudness as all the others. */
export function renderUiSound(name, rate, loudness = LOUDNESS) {
  const parts = SOUNDS[name];
  if (!parts) return null;
  const n = Math.ceil((Math.max(...parts.map(([at, len]) => at + len)) / 1000) * rate), out = new Float32Array(n);
  let seed = 0x1f35a7bd;
  for (const [at, len, f0, f1, level, kind] of parts) {
    const from = Math.round((at / 1000) * rate), m = Math.min(n - from, Math.round((len / 1000) * rate));
    let ph = 0, lp = 0, hp = 0;
    for (let i = 0; i < m; i++) {
      const u = i / m, f = f0 * (f1 / f0) ** u;
      ph += f / rate;
      const open = Math.min(1, i / (rate * 0.0012)), close = Math.min(1, (m - i) / (rate * 0.004));
      let v;
      if (kind === "tick") {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        const k = Math.min(0.9, (TAU * f) / rate);
        lp += (seed / 2147483648 - lp) * k; hp += (lp - hp) * k * 0.35;
        v = (lp - hp) * 1.8 * Math.exp(-6 * u);
      } else if (kind === "buzz") {
        v = Math.tanh(2.4 * Math.sin(TAU * ph) + 0.6 * Math.sin(2 * TAU * ph)) * 0.5 * (1 - 0.4 * u);
      } else v = (Math.sin(TAU * ph) + 0.16 * Math.sin(2 * TAU * ph) * Math.exp(-3 * u)) * Math.exp(-3.4 * u);
      out[from + i] += v * level * open * close;
    }
  }
  const g = 10 ** ((loudness - shortLoudness(out, rate)) / 20);
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

const PRESSABLE = 'button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"], [data-sound]';
const BACK = /(^|[^a-z])(back|close|cancel|done|leave|quit)/i, START = /^(drive|start|race|play|go|resume)/i;

/** Which sound belongs to an element. `data-sound` on it decides, or "none" keeps it quiet. */
export function soundFor(el) {
  const own = el.dataset?.sound;
  if (own) return own === "none" ? null : own;
  const name = `${el.id || ""} ${el.className?.baseVal ?? el.className ?? ""} ${el.getAttribute?.("aria-label") ?? ""}`;
  if (BACK.test(name)) return "back";
  if (START.test(el.id || "")) return "start";
  if (el.getAttribute?.("aria-pressed") != null || el.getAttribute?.("role") === "switch") return "toggle";
  return "click";
}

export class UiAudio {
  constructor() { this.audio = null; this.on = true; this.buffers = null; this._sliderAfter = 0; this._last = ""; this._lastAt = -1; }

  /** `audio` is the EngineAudio of the game. */
  connect(audio) { this.audio = audio; return this; }

  setOn(on) { this.on = !!on; }

  _load(ctx) {
    this.buffers = {};
    for (const name of UI_SOUNDS) {
      const x = renderUiSound(name, ctx.sampleRate), b = ctx.createBuffer(1, x.length, ctx.sampleRate);
      b.getChannelData(0).set(x);
      this.buffers[name] = b;
    }
    this.rate = ctx.sampleRate;
  }

  /** Plays one of UI_SOUNDS. Returns false when nothing sounds. */
  play(name) {
    const a = this.audio, ctx = a?.ctx;
    if (!this.on || !ctx || !a.uiOut || a.muted || !SOUNDS[name]) return false;
    if (ctx.state !== "running") { // the first click of all: sound it once the clock runs, if that is soon
      if (this._waiting || ctx.state === "closed" || !a._awake) return false;
      const asked = performance.now();
      this._waiting = true;
      ctx.resume?.().then(() => { this._waiting = false; if (performance.now() - asked < 400) this.play(name); }, () => { this._waiting = false; });
      return true;
    }
    if (!this.buffers || this.rate !== ctx.sampleRate) this._load(ctx);
    const t = ctx.currentTime;
    if (name === this._last && t - this._lastAt < 0.035) return false;
    this._last = name; this._lastAt = t;
    const src = ctx.createBufferSource();
    src.buffer = this.buffers[name];
    src.connect(a.uiOut);
    src.start();
    return true;
  }

  /** One set of listeners for the whole page; buttons that appear later need nothing. */
  attach(root = document) {
    if (this._root) return;
    this._root = root;
    root.addEventListener("click", (e) => {
      const el = e.target?.closest?.(PRESSABLE);
      if (el && !el.disabled && el.getAttribute("aria-disabled") !== "true") { const s = soundFor(el); if (s) this.play(s); }
    }, { capture: true, passive: true });
    root.addEventListener("change", (e) => {
      const el = e.target;
      if (el?.matches?.('input[type="checkbox"], input[type="radio"], select')) { const s = el.dataset.sound ?? "toggle"; if (s !== "none") this.play(s); }
    }, { capture: true, passive: true });
    root.addEventListener("input", (e) => {
      if (e.target?.type !== "range" || performance.now() < this._sliderAfter) return;
      this._sliderAfter = performance.now() + 70;
      this.play("focus");
    }, { capture: true, passive: true });
    // Moving with keys or a pad is heard, a mouse passing over is not
    root.addEventListener("focusin", (e) => {
      const el = e.target;
      if (el?.matches?.(`${PRESSABLE}, input, select`) && el.matches(":focus-visible")) this.play("focus");
    }, { capture: true, passive: true });
    root.addEventListener("invalid", () => this.play("error"), { capture: true, passive: true });
  }
}

export const uiAudio = new UiAudio();
