/**
 * aftermath-audio.js — what is still to be heard after a very hard blow, and who keeps quiet about it.
 *
 *   const ear = new NarrowEar(audio);        audio.js, before or after it has been unlocked
 *   ear.update(after.out.narrow, dt, { alive, awake })       every frame; costs nothing while narrow is 0
 *   keepSolemn(after, { audio, engineer })   once: no cheering and no small talk on the radio while after.out.solemn
 *
 * The world goes dull and far away and what stays is somebody's own breath in a helmet and the wind. No heartbeat, no ringing,
 * no voice. Somebody who has died does not breathe: then there is only the wind.
 */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Loudness of the breath 0..1 at second t. In, a little pause, out, a longer pause; slow and shallow when unconscious. */
export function breathAt(t, awake = true) {
  const every = awake ? 3.1 : 5.6, x = (((t % every) + every) % every) / every, bump = (a, b) => (x > a && x < b ? Math.sin((Math.PI * (x - a)) / (b - a)) ** 2 : 0);
  return (awake ? 1 : 0.55) * (0.62 * bump(0, 0.34) + bump(0.4, 0.86));
}

export class NarrowEar {
  constructor(audio) { this.audio = audio; this.on = false; this.t = 0; this.level = 0; this.wasIn = false; }

  _build() {
    const { ctx, bus, master } = this.audio ?? {};
    if (!ctx || !bus?.disconnect || !master) return false;
    // Between everything out there and the ear. Radio and menu sounds have their own way and stay clear
    this.dull = ctx.createBiquadFilter(); this.dull.type = "lowpass"; this.dull.frequency.value = 20000; this.dull.Q.value = 0.5;
    this.far = ctx.createGain();
    try { bus.disconnect(master); } catch { return false; }
    bus.connect(this.dull); this.dull.connect(this.far); this.far.connect(master);
    const n = Math.floor(ctx.sampleRate * 2.7), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    let s = 0x5a17, low = 0;
    for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; const w = s / 2147483648 - 1; low += (w - low) * 0.35; d[i] = low; }
    for (let i = 0, f = Math.floor(ctx.sampleRate * 0.05); i < f; i++) { const k = i / f; d[i] = d[i] * k + d[n - f + i] * (1 - k); } // no click where it starts again
    const src = this.src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; src.loopEnd = (n - Math.floor(ctx.sampleRate * 0.05)) / ctx.sampleRate;
    const voice = (type, f, q) => { const b = ctx.createBiquadFilter(), g = ctx.createGain(); b.type = type; b.frequency.value = f; b.Q.value = q; g.gain.value = 0; src.connect(b); b.connect(g); g.connect(master); return [b, g]; };
    [this.mouth, this.breath] = voice("bandpass", 620, 0.9);
    [this.gust, this.wind] = voice("lowpass", 260, 0.4);
    src.start();
    return this.on = true;
  }

  update(narrow, dt, { alive = true, awake = true } = {}) {
    if (!(narrow > 0) && !this.wasIn) return;
    if (!this.on && !this._build()) return;
    this.wasIn = narrow > 0; this.t += dt;
    const k = clamp(narrow, 0, 1), now = this.audio.ctx.currentTime, set = (p, v, tau) => p.setTargetAtTime(v, now, tau), open = this.audio.muted ? 0 : 1;
    set(this.dull.frequency, 20000 * Math.pow(0.021, k), 0.08); // down to 420 Hz
    set(this.far.gain, 1 - 0.82 * k, 0.12);
    const b = alive ? breathAt(this.t, awake) : 0, inward = (this.t % (awake ? 3.1 : 5.6)) / (awake ? 3.1 : 5.6) < 0.37;
    set(this.mouth.frequency, inward ? 780 : 520, 0.1);
    set(this.breath.gain, 0.2 * k * b * open, 0.05);
    set(this.gust.frequency, 230 + 90 * Math.sin(this.t * 0.37) + 40 * Math.sin(this.t * 1.13), 0.3);
    set(this.wind.gain, 0.16 * k * open * (0.75 + 0.25 * Math.sin(this.t * 0.61)), 0.3);
  }
}

const CHEERFUL = new Set(["record", "beat_ghost", "overtake_p1", "overtake", "pb", "start", "sector", "lead", "finish", "chant", "relief", "applause"]);
/** What may still be said: what keeps people safe, and what is said on purpose. */
const SOBER = new Set(["red_flag", "crash", "yellow_flag", "yellow_ahead", "damage", "car_left", "car_right", "left", "right", "both", "three_wide", "unsafe_hold"]);
export const maySay = (code, category = "") => SOBER.has(code) || SOBER.has(category);

/**
 * One gate for all the places that cheer, tease or coach. Lines that belong to the accident carry `code: "crash"` or "red_flag".
 * Returns a function that takes the gate away again.
 */
export function keepSolemn(after, { audio = null, engineer = null } = {}) {
  const undo = [], hurt = () => after.out.solemn || after.out.cut || (after.you?.rank ?? 0) >= 2; // nobody is told to come in for repairs who cannot go on
  const wrap = (o, name, pass, quiet = () => after.out.solemn) => {
    const was = o?.[name]; if (typeof was !== "function") return;
    const own = Object.hasOwn(o, name);
    o[name] = function (...a) { return quiet(...a) && !pass(...a) ? null : was.apply(this, a); };
    undo.push(() => { if (own) o[name] = was; else delete o[name]; });
  };
  wrap(audio, "triggerCrowdCheer", (kind = "beat_ghost") => !CHEERFUL.has(kind));
  // Direct PA and spectator calls can bypass the cheer bus entirely.
  wrap(audio?.trackside, "event", kind => kind === "panic" || kind === "evacuate" || kind === "yellow");
  wrap(audio, "crowdRelief", () => false);
  // Parts break in the first tick of a blow, long before anybody knows how he is: the call about the car waits until it has been quiet for a moment
  let from = 0;
  const early = () => { const t = after.t ?? 0; if (after.recorder?.open) { from = t; return true; } return from > 0 && t >= from && t - from < 0.8; };
  wrap(engineer, "emit", (category, m, p, t, o) => { if (maySay(o?.code, category)) return true; if (category === "damage_box" && !hurt()) engineer._damageBoxLatched = false; return false; }, (category) => hurt() || category === "damage_box" && early());
  wrap(engineer, "emitExternal", (m, s, p, t, o) => maySay(o?.code), hurt);
  wrap(engineer, "submitSpotterEvent", (e) => maySay(e?.code));
  wrap(engineer, "notifySector", () => false);
  wrap(engineer, "notifyTrackRecord", () => false);
  return () => { for (const f of undo) f(); };
}
