import { RecordingBanks } from "./recording-banks.js";
import { FIELD } from "./field-catalog.js";
import { FieldVoice, SoundBarriers, clamp, inside, side } from "./field-sound.js";
import { RecordedRivals } from "./recorded-rivals.js";

const APPLAUSE = ["s_ovation_1", "s_ovation_2"];
const CHEER = ["s_cheer_1", "s_cheer_3"];
const RESPONSES = {
  start: CHEER, overtake: CHEER, lead: ["s_p1_2"], sector: APPLAUSE, pb: APPLAUSE,
  salute: CHEER, victory: APPLAUSE, finish: APPLAUSE, beat_ghost: CHEER, record: ["s_record_1"],
  gasp: ["s_gasp_2", "s_ooh_3", "s_surprise_1"], ooh: ["s_ooh_1", "s_ooh_3"],
  dismay: ["s_groan_1", "s_worry_1"], panic: ["s_panic_1"], relief: ["s_relief_2", "s_relief_1"],
};
const BOOTH = {
  start: ["v_announcer_lights", "v_booth_off_b"], lead: ["v_booth_change"],
  change: ["v_booth_change"], last: ["v_announcer_last"], flag: ["v_booth_flag"],
};
const POST = { yellow: ["v_marshal_flag"], evacuate: ["v_marshal_back"] };
const FAN = {
  overtake: ["v_fan_east_go"], quick: ["v_fan_west_speed"],
  unharmed: ["v_fan_east_ok"], contact: ["v_fan_west_contact"],
};
const WORDS = new Set(["launch", "post", "booth", "support"]);
const CARS = new Set(["power", "rush", "spray"]);
const ORDER = ["power", "ovation", "react", "applause", "post", "launch", "rush", "spray", "booth", "turnstiles", "support"];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const valid = p => p && Number.isFinite(p.x + p.y + p.z);

function closestPlace(list, ear, event, pa, radius, out, except = null, current = null) {
  let best = Infinity, found = null;
  for (const p of list) {
    if (pa && !p.pa || p === except) continue;
    // A public-address horn stays fixed, whereas fans can be anywhere
    // along the stand. Respond at the end that saw the incident.
    const along = pa ? 0 : clamp((event.x - p.x) * p.rx + (event.z - p.z) * p.rz, -p.half, p.half);
    const x = p.x + p.rx * along + p.fx * p.back, z = p.z + p.rz * along + p.fz * p.back;
    const y = p.y + (pa ? 3 : 0);
    const d = (ear.x - x) ** 2 + (ear.z - z) ** 2 + (ear.y - y) ** 2;
    if (d >= radius * radius) continue;
    const saw = (event.x - x) ** 2 + (event.z - z) ** 2;
    if (!pa && event !== ear && saw > 78 ** 2) continue;
    const score = (d + (pa ? 0 : .72 * saw)) * (p === current ? .74 : 1);
    if (score >= best) continue;
    best = score; found = p;
    out.x = x; out.y = y; out.z = z;
  }
  return found;
}

/** World sounds only. A missed event has no download callback that could play it later. */
export class TracksideRecordings {
  constructor(audio, options) {
    this.audio = audio;
    this.options = options;
    this.rivals = new RecordedRivals();
    this.places = this.posts = [];
    this.shots = [];
    this.last = new Map();
    this.next = new Map();
    this.here = {};
    this.near = {};
    this.unlocked = this.full = this.race = false;
    this.warmAt = this.speakAt = this.reactAt = this.panicAfter = 0;
  }

  world(colliders) {
    this.walls = colliders;
    this.barriers = null;
  }

  layout(places, posts, actors, flagMarshal) {
    this.clear();
    this.places = places;
    this.posts = posts || [];
    this.actors = actors;
    this.flagMarshal = flagMarshal;
    this.hasPA = places.some(p => p.pa);
  }

  get spoken() {
    return this.full && this.audio.mix.engineer > 0 && this.audio.scene !== "replay";
  }

  get audible() {
    const a = this.audio;
    return this.unlocked && a.audible && a.mix.master > 0 && !a.still && a._pose.set &&
      (a.scene === "grid" || a.scene === "drive" || a.scene === "replay");
  }

  // Allocate in a fixed priority order at the actual decode rate. On
  // constrained devices sacrifice extra ambience first. Never refill an
  // evicted loop on every frame, even at 96 kHz.
  open() {
    const a = this.audio, ctx = a.ctx;
    if (!this.audible || !ctx.decodeAudioData || !a.mix.crowd && !a.mix.rivals) return false;
    if (this.banks) return true;
    const device = globalThis.navigator;
    this.compact = this.options?.compact ?? (device?.deviceMemory <= 2 || !!device?.connection?.saveData);
    const limit = (this.compact ? 15 : 24) * 1024 * 1024;
    // Loading a 48 kHz source on a 96 kHz output used twice the RAM and
    // silently crowded applause out of both budgets. Decode once at a
    // bounded rate. Playback, scheduling and Doppler stay on the live clock.
    let decoder = this.options?.decoder;
    const rate = this.compact ? 32000 : 44100;
    if (!decoder && ctx.sampleRate > rate) {
      try { decoder = new OfflineAudioContext(2, 1, rate); } catch { /* budget at the device rate */ }
    }
    if (!decoder?.decodeAudioData || !(decoder.sampleRate > 0)) decoder = ctx;
    this.banks = new RecordingBanks(ctx, "/field/", FIELD, { ...this.options, decoder, parallel: 1, limit });
    this.allowed = new Set();
    let free = limit;
    for (const key of ORDER) {
      const size = Math.ceil((FIELD[key].frames / 48000 + .005) * decoder.sampleRate) * 8;
      if (size > free) continue;
      this.allowed.add(key);
      free -= size;
    }
    this.crowdOut = ctx.createGain();
    this.carOut = ctx.createGain();
    this.crowdOut.connect(a.channels.crowd);
    this.carOut.connect(a.rivalOut);
    this.warmAt = this.duckLevel = -1;
    return true;
  }

  sync() {
    const a = this.audio, t = a.ctx?.currentTime ?? 0;
    if (!this.banks) return;
    if (a.muted || !a.mix.master || !a.mix.crowd && !a.mix.rivals ||
        a.ctx !== this.banks.ctx || a.ctx.state === "closed") {
      this.clear();
      this.banks.close();
      this.banks = null;
      this.crowdOut.disconnect();
      this.carOut.disconnect();
      return;
    }
    // A mixer change can disable just one family. Keep unrelated
    // downloads, decoded banks and playing sources intact.
    for (const key of this.banks.jobs.keys()) {
      const disabled = CARS.has(key) ? !a.mix.rivals : !a.mix.crowd || WORDS.has(key) && !this.spoken;
      if (disabled) this.banks.cancel(key);
    }
    // Results keep the gameplay bus open for the flag and applause.
    // Keep their tails, but never start new calls or keep loops running there.
    if (a.scene === "results" && !a.still) {
      this.rivals.clear(t);
      this.bed?.stop(t);
      this.bed = null;
    } else if (!this.audible) this.clear();
    if (!a.mix.rivals) this.rivals.clear(t);
    if (!a.mix.crowd) this.clearCrowd();
    if (!this.spoken) this.stopSpeech();
    this.warmAt = 0;
  }

  clearCrowd() {
    const t = this.audio.ctx?.currentTime ?? 0;
    this.bed?.stop(t);
    this.bed = null;
    for (const v of this.shots) v.stop(t);
    this.shots.length = 0;
    this.speakAt = this.reactAt = this.warmAt = this.panicAfter = 0;
  }

  clear() {
    const a = this.audio;
    this.clearCrowd();
    this.rivals.clear(a.ctx?.currentTime ?? 0);
    this.duckLevel = this.background = -1;
    if (this.banks && a.crowdBus) a.crowdBus.gain.setTargetAtTime(1, a.ctx.currentTime, .04);
  }

  alarm() {
    for (const v of this.shots) if (!v.danger) v.stop(this.audio.ctx.currentTime);
    this.reactAt = 0;
  }

  stopSpeech() {
    for (const v of this.shots) if (v.words) v.stop(this.audio.ctx.currentTime);
  }

  warm(key, priority) {
    const b = this.banks;
    if (this.allowed.has(key) && !b.cache.has(key) && !b.jobs.has(key)) b.warm(key, priority);
  }

  preload(list, wet) {
    const a = this.audio, ear = a._pose, crowd = a.mix.crowd > 0;
    const racing = this.race && a.scene !== "replay";
    // The solo countdown has no field or PA start. Keep the cold download
    // path clear until the player is driving, then bring the stands in by
    // distance, in stages. A new countdown re-arms the gate. Opponents,
    // race starts and replay cuts always follow their own preload policy.
    if (!racing && !list?.length && a.scene === "grid") {
      this.soloSince = null;
      return;
    }
    let elapsed = Infinity;
    if (!racing && !list?.length && a.scene === "drive" && this.soloSince !== undefined) {
      this.soloSince ??= a.ctx.currentTime;
      elapsed = a.ctx.currentTime - this.soloSince;
      if (elapsed < .6) return;
    } else this.soloSince = undefined;
    if (racing && a.scene === "grid" && crowd && this.spoken && this.hasPA) this.warm("launch", 9);
    if (a.mix.rivals && (list?.length || racing && a.scene === "grid")) {
      this.warm("power", 7);
      this.warm(wet > .35 ? "spray" : "rush", 5);
    }
    if (!crowd || a.scene === "replay") return;
    if (this.spoken && !this.banks.cache.has("post") && this.marshal(ear, this.near, 175)) this.warm("post", 4);
    if (!closestPlace(this.places, ear, ear, false, 180, this.near)) return;
    if (elapsed >= 1) this.warm("react", 4);
    if (a.quality < 2) this.warm("turnstiles", 3);
    if (elapsed >= 1.4) this.warm("applause", 2);
    if (racing && a.scene === "drive") this.warm("ovation", 1);
    if (this.spoken) {
      if (racing && this.hasPA) this.warm("booth", 2);
      if (elapsed >= 1.8) this.warm("support", 1);
    }
  }

  pick(ids) {
    const i = this.next.get(ids) ?? Math.floor(Math.random() * ids.length);
    const clip = this.banks.clip(ids[i]);
    if (clip) this.next.set(ids, (i + 1) % ids.length);
    return clip;
  }

  play(cut, car, options) {
    return new FieldVoice(this.audio.ctx, car ? this.carOut : this.crowdOut, cut, options);
  }

  // The intercom owns speech. Make room for the brief loaded-wheel attack
  // on the same frame, then let scenery back in more slowly.
  duck(radio) {
    if (!this.banks) return;
    if (radio) this.stopSpeech();
    const a = this.audio, t = a.ctx.currentTime, slip = a._cornerBite;
    const biting = Math.max(slip[0], slip[1], slip[2], slip[3]) > .045;
    const amount = radio ? .16 : biting ? .28 : 1;
    const background = this.bed || this.shots.length ? .35 * (radio ? .36 : biting ? .66 : 1) : 1;
    if (this.duckLevel !== amount) {
      const tau = this.duckLevel < 0 || amount < this.duckLevel ? .009 : .12;
      this.carOut.gain.setTargetAtTime(amount, t, tau);
      this.crowdOut.gain.setTargetAtTime(amount, t, tau);
      this.duckLevel = amount;
    }
    if (this.background !== background) {
      a.crowdBus.gain.setTargetAtTime(background, t, .04);
      this.background = background;
    }
  }

  marshal(pos, out, radius = 42, flag = false) {
    // A flag belongs at its staffed post. Alarms may also come from a
    // responder at the scene. Do not speak from an abandoned platform.
    if (!flag && this.actors?.nearestMarshal?.(pos.x, pos.z, radius, out)) return valid(out);
    if (this.flagMarshal) return this.flagMarshal(pos.x, pos.z, radius, out) && valid(out);
    if (flag && this.actors?.nearestMarshal?.(pos.x, pos.z, radius, out)) return valid(out);
    let best = radius * radius, point;
    for (const site of this.posts) {
      const p = site.p;
      const d = (p[0] - pos.x) ** 2 + (p[2] - pos.z) ** 2;
      if (d < best) { best = d; point = p; }
    }
    if (!point) return false;
    out.x = point[0]; out.y = point[1] + 1.65; out.z = point[2];
    return true;
  }

  event(kind, pos, amount = 1) {
    const a = this.audio;
    if (!this.banks || !this.audible || !a.mix.crowd || a.scene === "replay" || !valid(pos)) return;
    const t = a.ctx.currentTime, ear = a._pose, p = this.here;
    const danger = kind === "panic" || kind === "evacuate" || kind === "yellow";
    const serious = a._crowdMood.hush > .28 || a._crowdMood.worry > .65;
    if (serious && !danger && kind !== "relief" && kind !== "unharmed") return;
    if (kind === "yellow" && this.shots.some(v => v.on && v.id === "v_marshal_back")) return;
    if (danger) this.alarm();
    // A flying final sector and the flag can be less than one ordinary
    // reaction apart. A win can replace that cheer, never an alarm.
    const win = kind === "victory";
    const salute = kind === "salute";
    if ((win || salute) && !this.race) return;
    if (win && this.shots.some(v => v.on && v.win)) return;
    if (RESPONSES[kind] && (danger || win ? t >= this.panicAfter : t >= this.reactAt)) {
      const stand = closestPlace(this.places, ear, pos, false, 110, p);
      if (stand) {
        const clip = win ? this.banks.clip("s_ovation_win") ?? this.pick(APPLAUSE) ?? this.pick(CHEER)
          : a.events?.crowd(kind) ?? this.pick(RESPONSES[kind]);
        if (clip) {
          const strength = clamp(amount, .15, 1.2) * clamp(Math.sqrt(stand.size / 80), .31, 1);
          if (win) {
            for (const v of this.shots) if (v.on && !v.words && !v.danger) v.stop(t, .055);
          }
          const range = win ? 86 : salute ? 68 : 54;
          this.shot(clip, p, t, strength / (1 + (distance(p, pos) / range) ** 2), false, false, danger, 0, win, salute);
          // A second section can join a big reaction a few beats later.
          // Give it another take, and leave room for the PA or one person.
          if (!win && !salute && strength > .8 && !this.compact && !a.quality && RESPONSES[kind].length > 1) {
            const next = closestPlace(this.places, ear, pos, false, 90, this.near, stand);
            if (next && next.size >= 36 && distance(p, this.near) > 18) {
              const variants = RESPONSES[kind];
              const second = this.banks.clip(variants[this.next.get(variants)]);
              if (second) this.shot(second, this.near, t, .46 * strength, false, false, danger, .17);
            }
          }
          this.reactAt = t + (win ? 4.2 : .74);
          if (danger) this.panicAfter = t + 1.6;
        }
      }
    }
    if (!this.spoken || a._radioDuckActive || a._activeRadioVoiceSrc) return;
    if (!danger && t < this.speakAt && (kind !== "flag" || this.shots.some(v => v.on && v.words))) return;
    const pa = BOOTH[kind], post = POST[kind], ids = pa || post || FAN[kind];
    if (!ids || pa && !this.race) return;
    if (post) {
      if (!this.marshal(pos, p, 42, kind === "yellow") || distance(p, ear) > 42) return;
    } else if (!closestPlace(this.places, ear, pos, !!pa, pa ? 125 : 49, p)) return;
    const clip = this.pick(ids);
    if (!clip || t - (this.last.get(clip.id) ?? -60) < (post ? 8 : 25)) return;
    // A parked microphone can hear a complete fan remark. Don't start
    // one if a moving listener will already be outside the stand by the
    // final word. The nearby unvoiced reaction still belongs to this pass.
    const velocity = this.listenerVelocity;
    if (!pa && !post && valid(velocity)) {
      const end = clip.duration + .27 + distance(ear, p) / 343;
      if (Math.hypot(ear.x + end * velocity.x - p.x, ear.y + end * velocity.y - p.y,
        ear.z + end * velocity.z - p.z) > 50) return;
    }
    this.stopSpeech();
    this.shot(clip, p, t, 1, true, !!pa, danger);
    this.speakAt = t + clip.duration + (pa ? 3 : 5);
    this.last.set(clip.id, t);
  }

  shot(clip, p, t, strength, words, pa, danger, lag = 0, win = false, salute = false) {
    const d = distance(p, this.audio._pose);
    const delay = lag + d / 343 + (danger ? .06 : .12 + Math.random() * .15);
    const rate = words ? 1 : .956 + .088 * Math.random();
    // One sentence and at most two short responses. A serious alarm
    // supersedes any celebration, including a delayed one.
    let responses = 0;
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const old = this.shots[i];
      if (!old.on || !words && !old.words && ++responses >= 2) {
        old.stop(t);
        this.shots.splice(i, 1);
      }
    }
    const v = this.play(clip, false, { delay, rate, highpass: pa ? 460 : words ? 145 : 110, stereo: win || salute });
    Object.assign(v, { x: p.x, y: p.y, z: p.z, words, pa, danger, strength, win, salute });
    this.shots.push(v);
    this.place(v, t);
  }

  place(v, t) {
    const ear = this.audio._pose, d = distance(v, ear), cockpit = inside(this.camera);
    // The whole grandstand is louder and carries further than one group.
    // The source stays at the stand as the car pulls away.
    const far = v.win ? 235 : v.pa ? 145 : v.words ? 62 : 125;
    if (d > far) { v.stop(t); return; }
    const ref = v.win ? 55 : v.salute ? 40 : v.pa ? 39 : v.words ? 21 : 25;
    // A whole section radiates along the straight. Let its applause fall
    // off more slowly than a point source, with a smooth exit at the end.
    const drop = Math.min(1, ref / Math.max(1, d));
    const gain = v.win ? Math.sqrt(drop) * clamp((far - d) / 60) : drop * clamp((far - d) / 22);
    // Keep the PA outside the driver's headset even beside the start line.
    // This affects announcements only. The grandstand cheer has its own mix.
    let scale = v.pa ? .82 : v.words ? 1.4 : .96;
    let pan = side(ear, v.x, v.y, v.z, d);
    if (v.win || v.salute) {
      // The moving mic hears a short swell before the stand falls behind.
      // Keep a fixed TV mic and a parked car out of the high-speed trim.
      const vel = this.listenerVelocity;
      const speed = vel ? Math.hypot(vel.x, vel.y, vel.z) : 0;
      const pass = clamp(((Number.isFinite(speed) ? speed : 0) - 10) / 30);
      scale = v.win ? 2.1 + .8 * pass : 1.5 + .8 * pass;
      pan *= .72 + .28 * clamp(d / 100);
    }
    const level = v.strength * gain * (cockpit ? .55 : 1) * scale;
    const hz = (v.pa ? 3600 : v.win ? 7800 : 10400) / (1 + d / 65) * (cockpit ? .58 : 1);
    v.place(t, level, pan, hz);
  }

  crowd(t) {
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const v = this.shots[i];
      if (!v.on) this.shots.splice(i, 1);
      else this.place(v, t);
    }
    const a = this.audio, ear = a._pose, p = this.near;
    // Adjacent banks often trade places by a metre. Keep the active
    // region until a better one is close, and let the same bed run on.
    const stand = a.scene !== "replay" && a.quality < 2 &&
      closestPlace(this.places, ear, ear, false, 85, p, null, this.bed?.stand);
    const id = stand && (stand.size >= 80 ? "l_hillside_a" : "l_fencecrowd_a");
    if (this.bed && this.bed.id !== id) {
      this.bed.stop(t, .045);
      this.bed = null;
    }
    if (!stand || !this.banks.cache.has("turnstiles")) return;
    if (!this.bed) {
      const cut = this.banks.clip(id);
      this.bed = this.play(cut, false, { loop: true, offset: Math.random() * cut.duration, rate: .96 + Math.random() * .08, highpass: 140 });
    }
    this.bed.stand = stand;
    const d = distance(ear, p);
    const gain = .43 * clamp(Math.sqrt(stand.size / 95), .31, 1) * clamp(21 / Math.max(1, d)) *
      clamp((85 - d) / 25) * (inside(this.camera) ? .43 : 1) * (1 - .96 * a._crowdMood.hush);
    this.bed.place(t, gain, side(ear, p.x, p.y, p.z, d), (inside(this.camera) ? 3250 : 9600) / (1 + d / 60), 0, .065);
  }

  update(list, camera, t, wet) {
    if (!this.open()) return;
    this.camera = camera;
    if (t >= this.warmAt) {
      this.preload(list, wet);
      this.warmAt = t + .28;
    }
    if (this.audio.mix.rivals) {
      if (list && this.walls?.length) this.barriers ??= new SoundBarriers(this.walls);
      this.rivals.update(this, list, camera, t, wet);
    }
    if (this.audio.mix.crowd) this.crowd(t);
    this.duck(this.audio._radioDuckActive || !!this.audio._activeRadioVoiceSrc);
  }
}
