// An urgent warning falls back to one short panned tone when its recording is cold.
import { RadioRecordings } from "./radio-recordings.js";
import { AdviceRecordings } from "./advice-recordings.js";
import { shortLoudness } from "./ui-audio.js";

/** Offline clients without a voice library still have the cue synthesizer. */
export const RADIO_MODES = Object.freeze([
  ["full", "Spotter + engineer"], ["spotter", "Spotter only"], ["text", "Text only"], ["off", "Off"],
]);
export const LATE_S = 1.5; // a warning older than this is wrong by now
const LOUDNESS = -13; // LUFS in 400 ms before the radio, which takes off 8 dB. All within 1 LU

// Notes in Hz and their length in ms. Two rising notes: a car is there. Falling: it is gone.
const CUES = Object.freeze({
  car: [[740, 60], [988, 80]],
  still: [[988, 70]],
  both: [[740, 50], [988, 50], [740, 50], [988, 60]],
  clear: [[988, 60], [659, 90]],
  danger: [[1175, 55], [0, 25], [1175, 55], [0, 25], [1175, 70]],
  caution: [[784, 90], [0, 30], [784, 90]],
  flag: [[587, 70], [880, 110]],
  pit: [[523, 70], [659, 70], [523, 90]],
  note: [[880, 70]],
});
const RULES = [
  [/clear|gone|past/, "clear"], [/three|both|middle/, "both"], [/still|hold/, "still"],
  [/crash|wheel_lost|spin|stopp|debris|danger|avoid|brake/, "danger"], [/yellow|caution|safety|red_|incident|slow|limit|track/, "caution"],
  [/blue|green|last|final|flag|white/, "flag"], [/box|pit|lane/, "pit"], [/left|right|inside|outside|alongside|car|look/, "car"],
];

/** The tone for any line id, e.g. "car_left", "clear-right", "yellow". */
export function cueFor(id) {
  const s = String(id).toLowerCase();
  for (const [rule, cue] of RULES) if (rule.test(s)) return cue;
  return "note";
}
/** -1 left, 1 right, 0 straight ahead: from `side` ("left", "right" or a number) or from the id. */
export function sideOf(id, side) {
  if (Number.isFinite(side)) return Math.max(-1, Math.min(1, side));
  const s = `${side ?? ""} ${id}`.toLowerCase();
  return /left/.test(s) ? -1 : /right/.test(s) ? 1 : 0;
}

export function renderCue(name, rate) {
  const notes = CUES[name] ?? CUES.note, n = Math.ceil((notes.reduce((s, [, ms]) => s + ms, 0) / 1000 + 0.02) * rate), out = new Float32Array(n);
  let at = 0;
  for (const [hz, ms] of notes) {
    const m = Math.round((ms / 1000) * rate);
    if (hz) for (let i = 0; i < m && at + i < n; i++) {
      const env = Math.min(1, i / (rate * 0.003)) * Math.min(1, (m - i) / (rate * 0.012)), p = (2 * Math.PI * hz * i) / rate;
      out[at + i] = env * (Math.sin(p) + 0.32 * Math.sin(2 * p) + 0.12 * Math.sin(3 * p));
    }
    at += m;
  }
  const g = 10 ** ((LOUDNESS - shortLoudness(out, rate)) / 20);
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

export class VoiceClips {
  constructor(clips = null, advice = null) { this.advice = advice; this.audio = null; this.mode = "text"; this.clips = clips; this.asked = new Map(); this._heard = []; }

  connect(audio) { this.audio = audio; return this; }
  /** The modes a player can pick now. */
  get choices() { return RADIO_MODES.filter(([m]) => m !== "spotter" || this.clips); }
  /** Whether lines may be spoken, written, or neither. */
  get speaks() { return this.mode === "full" || (this.mode === "spotter" && !!this.clips); }
  get writes() { return this.mode !== "off"; }
  setMode(mode) {
    this.mode = this.choices.some(([m]) => m === mode) ? mode : "text";
    this.sync();
    for (const f of this._heard) f(this.mode);
  }
  onMode(f) { this._heard.push(f); f(this.mode); }

  unlock() {
    if (this.clips) this.clips.unlocked = true;
    this.sync();
  }
  session(race) {
    this.asked.clear();
    if (this.clips) this.clips.race = race;
    // Prepare the fallback tones before the lights. The first warning
    // otherwise synthesizes and measures the whole set mid-frame.
    const a = this.audio;
    if (race && this.mode !== "off" && a?.audible && a.mix?.master !== 0 && a.mix?.engineer !== 0) this.load();
    this.sync();
  }
  sync() {
    this.clips?.sync?.(this.audio, this.mode);
    this.advice?.sync(this.audio, this.mode, this.clips);
  }
  select(ev) {
    const a = this.audio;
    if (!a?.audible || a.mix?.master === 0 || a.mix?.engineer === 0 || a.scene === "replay") return false;
    const advice = this.mode === "full" && !a.muted && a.score !== "incident" ? this.advice : null;
    const original = this.clips?.select?.(ev, this.mode, !!advice) ?? null;
    if (original === false || !advice) return original;
    const selected = advice.select(ev, original) ?? original;
    if (selected === original) original?.advance?.();
    return selected;
  }

  /** Makes the tones. Nothing is requested from anywhere. */
  load() {
    const ctx = this.audio?.ctx;
    if (!ctx || (this.buffers && this.rate === ctx.sampleRate)) return Promise.resolve(!!this.buffers);
    this.rate = ctx.sampleRate; this.buffers = {};
    for (const name in CUES) { const x = renderCue(name, ctx.sampleRate), b = ctx.createBuffer(1, x.length, ctx.sampleRate); b.getChannelData(0).set(x); this.buffers[name] = b; }
    return Promise.resolve(true);
  }

  /** Every line has at least its tone. */
  has() { return true; }

  /**
   * At the moment of the event. The tone sounds in the next audio block. `true` means that nothing has to be said any
   * more, `false` that the voice may follow. Asked twice for the same event it sounds once.
   */
  play(id, side) {
    const t = now(), again = t - (this.asked.get(id) ?? -9) < 0.25;
    if (!again) this.asked.set(id, t);
    if (this.mode === "off") return true;
    if (!again && this.audio?.ctx) {
      this.load();
      this.audio.playRadioCue?.(this.buffers[cueFor(id)], 0.8 * sideOf(id, side));
    }
    return this.mode !== "full";
  }

  /** Whether a spoken answer for this line may still be played. Lines that were never urgent always may. */
  accept(id, askedAt = this.asked.get(id)) { return askedAt === undefined || now() - askedAt <= LATE_S; }
}
const now = () => (typeof performance === "object" ? performance.now() : Date.now()) / 1000;

export const voiceClips = new VoiceClips(new RadioRecordings(), new AdviceRecordings());
