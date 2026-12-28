// A short tool texture on top of the motor, hammer and chassis response.
// Use the same listener and the same limiter as the rest of the car.
import { RecordingBanks } from "./recording-banks.js";
import { FieldVoice, clamp, side } from "./field-sound.js";
import { SERVICE } from "./service-catalog.js";

const tools = {
  open: ["s_gunoff_1", "s_gunoff_2", "s_gunoff_3"],
  lock: ["s_gunon_3", "s_gunon_1", "s_gunon_4"],
  pull: ["s_wheeloff_1", "s_wheeloff_3"],
  fit: ["s_wheelon_1", "s_wheelon_3"],
  detach: ["s_noseoff_1", "s_noseoff_3"], seat: ["s_noseon_4", "s_noseon_2"],
  fasten: ["s_torque_2", "s_torque_1"], step: ["s_pitstep_1", "s_pitstep_3"],
  up: ["s_jackup_1"], rear: ["s_rearjack_2"], down: ["s_jackdrop_4"],
};
const level = { open: .37, lock: .33, pull: .21, fit: .26, up: .36, rear: .32, down: .53,
  detach: .49, seat: .51, step: .074, fasten: .41 };
const pitch = [.996, 1.031, .953, 1.015];

export class ServiceRecordings {
  constructor(audio, options) {
    this.audio = audio;
    this.options = options;
    this.next = {};
    this.voices = [];
    this.entered = false;
  }

  get audible() {
    const a = this.audio;
    return a.trackside?.unlocked && a.audible && !a.still && a.mix.master > 0 && a.scene === "drive";
  }

  // The stop still works on a cold cache. Nothing scheduled here is
  // played later when a file finally arrives.
  approach(inLane) {
    if (this.banks && this.banks.ctx !== this.audio.ctx) this.sync();
    if (!inLane || !this.audible || globalThis.navigator?.connection?.saveData) {
      this.entered = false;
      return;
    }
    if (this.entered) return;
    this.entered = true;
    return this.prepare();
  }

  prepare() {
    const a = this.audio;
    if (!this.audible || !a.ctx?.decodeAudioData || globalThis.navigator?.connection?.saveData) return;
    this.banks ??= new RecordingBanks(a.ctx, "/pit/", SERVICE,
      { ...this.options, parallel: 1, limit: 4 * 1024 * 1024 });
    return this.banks.warm("service");
  }

  clear() {
    for (const voice of this.voices) voice.stop(this.banks?.ctx.currentTime ?? this.audio.ctx?.currentTime ?? 0);
    this.voices.length = 0;
  }

  sync() {
    const a = this.audio;
    if (!this.banks) return;
    if (!this.audible || this.banks.ctx !== a.ctx) {
      this.entered = false;
      this.clear();
    }
    if (a.muted || !a.mix.master || this.banks.ctx !== a.ctx || a.ctx.state === "closed") {
      this.banks.close();
      this.banks = null;
    }
  }

  // The driver hears the corners from their seat. For an external mic,
  // localize both the recorded impact and the synthetic mechanism by hub.
  place(k, inside, position, width) {
    const ear = this.audio._pose;
    this.gain = 1;
    this.pan = (k & 1 ? 1 : -1) * width;
    if (!inside && ear?.set && position && Number.isFinite(position.x + position.y + position.z)) {
      const { x, y, z } = position;
      const d = Math.hypot(x - ear.x, y - ear.y, z - ear.z);
      this.pan = side(ear, x, y, z, d);
      this.gain = clamp(5 / Math.max(5, d), .04, 1);
    }
    return this.pan;
  }

  hit(name, k, cockpit, at, pan, scale = 1, length = 0) {
    if (!this.banks || this.banks.ctx !== this.audio.ctx || !this.audible) return false;
    if (!Object.hasOwn(tools, name) || !Number.isInteger(k) || k < 0 || k > 3) return false;
    const ids = tools[name], i = this.next[name] ?? 0;
    const clip = this.banks.clip(ids[i]);
    if (!clip) return false;
    const a = this.audio, t = a.ctx.currentTime;
    for (let j = this.voices.length - 1; j >= 0; --j)
      if (!this.voices[j].on || this.voices[j].end <= t) this.voices.splice(j, 1);
    if (this.voices.length >= 10) return false;
    const tool = name === "open" || name === "lock";
    const rate = (name === "step" ? .91 + k * .059 : pitch[k]) * (tool ? clamp(clip.duration / length, .92, 1.15) : 1);
    const voice = new FieldVoice(a.ctx, a.impactBus, clip,
      { highpass: tool ? 260 : 58, rate, delay: Math.max(0, at - t) });
    voice.place(at, level[name] * scale * (cockpit ? .76 : 1), pan,
      cockpit ? 2920 : 7300, rate, .0015);
    // If a short stop caught the gun midway through its burst, fade the
    // sample as the mechanic pulls the socket back off the wheel.
    if (tool && length > 0)
      voice.level.gain.setTargetAtTime(0, at + Math.max(.03, length - .018), .005);
    this.next[name] = (i + 1) % ids.length;
    voice.end = Math.max(t, at) + clip.duration / rate;
    this.voices.push(voice);
    return true;
  }
}
