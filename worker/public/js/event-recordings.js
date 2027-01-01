// Short attacks only. Continuous synthesis owns the pitch, sustained load and release.
import { RecordingBanks } from "./recording-banks.js";
import { FieldVoice, clamp, inside, side } from "./field-sound.js";
import { CRASH_STRUCT as S } from "./incident-audio.js";
import { EVENTS } from "./event-catalog.js";

const surfaces = new Map([
  [S.TREE, "tree"], [S.ROCK, "rock"], [S.FOAM, "foam"], [S.PLASTIC, "plastic"],
  [S.RV, "rv"], [S.TRUCK, "truck"], [S.VEHICLE, "vehicle"], [S.TENT, "tent"],
  [S.TABLE, "table"], [S.GRILL, "grillhit"], [S.BOOTH, "booth"], [S.STAND, "stand"],
  [S.FENCE, "fence"], [S.SIGN, "sign"], [S.RESTROOM, "restroom"], [S.TOWER, "tower"],
]);
const parts = {
  nose_cone: "nose", front_wing_l: "endplate", front_wing_r: "endplate",
  rear_wing: "rearwing", mirror_l: "mirror", mirror_r: "mirror", diffuser: "floorbreak",
};
const responses = {
  start: "cheer", overtake: "cheer", lead: "p1", sector: "clap", pb: "whistle",
  finish: "ovation", beat_ghost: "cheer", record: "record", gasp: "gasp surprise",
  ooh: "ooh", dismay: "groan worry", relief: "relief",
};
const signals = {
  ready: "ready", go: "go", purple: "best", green: "better", slow: "slower",
  pit_speeding: "warn", invalid: "warn", pit_confirm: "pitconfirm",
  radioin: "radioin", radioout: "radioout", klaxon: "klaxon",
};
const families = new Map();
for (const bank of Object.values(EVENTS)) {
  for (const id of Object.keys(bank.clips)) {
    const family = id.slice(2, id.lastIndexOf("_"));
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(id);
  }
}
const order = ["signals", "drive", "rotors", "damage", "objects", "stands"];
const wait = [0, .25, .55, 1.4, 2.3, 3.2];
const pan = [-.68, .68, -.51, .51];
// If the voice budget is tight, give a new lock priority over a recovery.
const wheelSounds = ["lockchirp", "spinstart", "turnchirp", "slidesnap", "recover"];

export class EventRecordings {
  constructor(audio, options = {}) {
    this.audio = audio;
    this.options = options;
    this.voices = [];
    this.sliding = new Uint8Array(4);
    this.wheelShots = new Array(4);
    this.wheelStrength = new Float64Array(4);
    this.next = new Map();
    this.after = new Map();
    this.retry = new Map();
    this.clear();
  }

  get audible() {
    const a = this.audio;
    return a.trackside?.unlocked && a.audible && !a.muted && !a.still && a.mix.master > 0 &&
      (a.scene === "drive" || a.scene === "grid") && a.score !== "incident" &&
      !globalThis.navigator?.connection?.saveData;
  }

  clear(cancelLoads = true) {
    for (const v of this.voices) v.stop(this.banks?.ctx.currentTime ?? 0);
    this.voices.length = 0;
    this.after.clear();
    this.sliding.fill(0);
    this.wheelShots.fill("");
    this.primed = this.braking = this.heavy = this.marble = this.failed = false;
    this.coast = this.cool = 0;
    if (!cancelLoads) return;
    this.since = null;
    if (this.banks) for (const key of this.banks.jobs.keys()) {
      this.banks.cancel(key);
      this.retry.delete(key);
    }
  }

  sync() {
    const a = this.audio;
    if (this.banks && (a.muted || !a.mix.master || this.banks.ctx !== a.ctx || a.ctx.state === "closed")) {
      this.clear();
      this.banks.close();
      this.banks = null;
      this.retry.clear();
    }
    if (!this.audible) this.clear();
    else if (a.ctx?.state !== "closed") this.watch(a.ctx?.currentTime);
  }

  watch(t) {
    if (!this.audible) {
      if (this.since != null) this.clear();
      return;
    }
    const a = this.audio, ctx = a.ctx;
    if (!ctx?.decodeAudioData) return;
    this.since ??= t;
    if (!this.banks) {
      this.compact = this.options.compact ?? (globalThis.navigator?.deviceMemory <= 4 || a.quality >= 2);
      let decoder = ctx;
      if (ctx.sampleRate > 48000) {
        try { decoder = new OfflineAudioContext(2, 1, 48000); } catch { return; }
      }
      this.banks = new RecordingBanks(ctx, "/events/", EVENTS, {
        decoder, ...this.options, parallel: 1, limit: (this.compact ? 8 : 28) * 1048576,
      });
    }
    if (this.banks.active || this.banks.jobs.size) return;
    for (let i = 0; i < (this.compact || a.quality >= 2 ? 3 : order.length); i++) {
      if (t - this.since < wait[i] || (i >= 2 && a.scene !== "drive")) break;
      const key = order[i];
      if (key === "stands" && (!a.mix.crowd || !a.trackside.places?.length)) continue;
      if (key === "rotors" && !a.mix.tires && !a.mix.road) continue;
      if (key === "drive" && !a.mix.gears && !a.mix.exhaust && !(a.mix.road && inside(a._lastCam))) continue;
      if (this.banks.cache.has(key) || t < this.retry.get(key)) continue;
      this.retry.set(key, t + 18);
      this.banks.warm(key);
      break;
    }
  }

  pick(family, tier) {
    const ids = families.get(family);
    if (!ids || !this.banks) return null;
    const n = tier ?? this.next.get(family) ?? 0;
    const clip = this.banks.clip(ids[n % ids.length]);
    if (clip && tier == null) this.next.set(family, n + 1);
    return clip;
  }

  // Trackside still chooses an occupied stand and handles propagation, hush and crowd mix.
  crowd(kind) {
    if (!this.audible || !this.banks?.cache.has("stands") || !Object.hasOwn(responses, kind)) return;
    const count = this.next.get(kind + ":stand") ?? 0;
    this.next.set(kind + ":stand", count + 1);
    if (!(count & 1)) return;
    const names = responses[kind].split(" ");
    return this.pick(names[(count >> 1) % names.length]);
  }

  hit(name, bus, level, p = 0, gap = .14, tier, delay = 0) {
    const a = this.audio;
    if (!this.audible || !this.banks || !bus || !(level > .001) || a._lastCam === "tv") return;
    const t = a.ctx.currentTime;
    if (t < this.after.get(name)) return;
    const list = this.voices;
    for (let i = list.length - 1; i >= 0; i--) if (!list[i].on) list.splice(i, 1);
    if (list.length >= (a.quality || this.compact ? 3 : 5)) return;
    // Water changes the rubber contact, not the cooldown or stereo position.
    // Keep a single lock slot across the wet/dry crossover.
    const family = name === "lockchirp" && a._wet > .35 ? "wetlock" : name;
    const clip = this.pick(family, tier);
    if (!clip) return;
    const driver = inside(a._lastCam);
    // Keep the first grip warning clear of coincident gear changes or shift cuts.
    let trim = a._activeRadioVoiceSrc || a._radioDuckActive ? .34 : 1;
    if (clip.key === "drive" && a._cornerBite) {
      for (let i = 0; i < 4; i++) {
        if (a._cornerBite[i] > .15 || a._cornerLocks[i] > .1) { trim *= .46; break; }
      }
    }
    const peel = name === "tearoff";
    const voice = new FieldVoice(a.ctx, bus, clip, { delay, highpass: peel ? 260 : 65 });
    voice.place(t, level * trim, clamp(Number.isFinite(p) ? p : 0, -.95, .95),
      peel ? 10500 : name === "release" ? 2400 : driver && bus !== a.radioOut ? 4700 : 8200, 1, .001);
    if (peel && voice.pan) {
      // Match the left-to-right ridge on the visor without drawing
      // attention away from a wheel at either side of the car.
      voice.pan.pan.setTargetAtTime(.36, t + .019, .068);
    }
    list.push(voice);
    this.after.set(name, t + gap);
  }

  tearOff() {
    const a = this.audio;
    if (a.scene !== "drive" || !inside(a._lastCam) || !a.mix.road) return;
    // A dry film peel, heard inside the helmet. The same 220 ms
    // window as the wipe. Never queue a missed cue for later.
    // The fine snap can disappear under spray. Use the raspier
    // pull there, without consuming the next dry variation.
    this.hit("tearoff", a.channels?.road, .94, -.32, .22, a._wet > .35 ? 0 : undefined);
  }

  signal(kind) {
    const a = this.audio;
    if (kind === "drs_open" || kind === "drs_close") {
      const open = kind === "drs_open";
      this.hit(open ? "wingopen" : "wingshut", a.channels?.gears, .21);
      if (open && inside(a._lastCam)) this.hit("frontaero", a.channels?.gears, .09, 0, .4, undefined, .04);
      return;
    }
    if (!Object.hasOwn(signals, kind)) return;
    const radio = kind === "pit_confirm" || kind === "radioin" || kind === "radioout";
    if (radio && !a.mix.engineer) return;
    this.hit(signals[kind], radio ? a.radioOut : kind === "klaxon" ? a.impactGate : a.radioGate,
      radio ? .09 : .13, 0, kind === "warn" ? .8 : .12);
  }

  shift(from, to, throttle, rpm) {
    if (from === 1 && to === 0) {
      if (inside(this.audio._lastCam)) this.hit("paddle", this.audio.channels.gears, .10, .08, .075);
      return;
    }
    if (to < 1 || from < 0 || from === to || (!from && to !== 1)) return;
    const a = this.audio, ch = a.channels;
    this.hit(!from ? "first" : from < to ? "shiftup" : "shiftdown", ch.gears, .24, 0, .075);
    if (inside(a._lastCam)) this.hit("paddle", ch.gears, .10, .08, .075);
    if (from > to) this.hit("blip", ch.exhaust, .19);
    else if (from && throttle > .62 && rpm > 5100) this.hit("cut", ch.exhaust, .16);
  }

  // Use the same loaded FL/FR/RL/RR samples as the continuous tyre worklet.
  // Ignore initial state, free wheels, ordinary onset and changes within a skid.
  wheel(i, loaded, lock, lateral, ratio, speed, brake, throttle, handbrake = false) {
    if (!this.primed || !loaded || speed < 3) { this.sliding[i] = 0; return; }
    if (this.sliding[i]) {
      if (lock < .08 && lateral < .72 && Math.abs(ratio) < .085) {
        this.sliding[i] = 0;
        if (speed > 6) {
          this.wheelShots[i] = "recover";
          this.wheelStrength[i] = 1;
        }
      }
      return;
    }
    const name = (brake > .07 || i > 1 && handbrake) && lock > .40 ? "lockchirp" :
      i > 1 && throttle > .30 && ratio > .23 ? "spinstart" :
      lateral > 1.45 ? (i > 1 ? "slidesnap" : "turnchirp") : "";
    if (name) {
      this.sliding[i] = 1;
      this.wheelShots[i] = name;
      this.wheelStrength[i] = name === "lockchirp" ? lock : name === "spinstart" ? ratio : lateral;
    }
  }

  // Resolve each shared recording before its cooldown starts. Balance the
  // sides independently of axle width so equally strong diagonals centre.
  playWheelAttacks() {
    const shots = this.wheelShots;
    if (!shots[0] && !shots[1] && !shots[2] && !shots[3]) return;
    for (let k = 0; k < wheelSounds.length; k++) {
      const name = wheelSounds[k];
      let left = 0, right = 0, width = 0;
      for (let i = 0; i < 4; i++) {
        if (shots[i] !== name) continue;
        shots[i] = "";
        const weight = this.wheelStrength[i];
        if (i & 1) right += weight;
        else left += weight;
        width += weight * Math.abs(pan[i]);
      }
      const total = left + right;
      if (!total) continue;
      const position = (right - left) / total * (width / total);
      const recovery = name === "recover";
      this.hit(name, this.audio.channels.tires, recovery ? .12 : .15, position, recovery ? .38 : .30);
    }
  }

  motion(t, speed, gear, throttle, line, stopped, broken) {
    const a = this.audio, ch = a.channels;
    if (!this.audible || stopped || a._lastCam === "tv") {
      this.primed = false;
      this.sliding.fill(0);
      return;
    }
    const heat = Math.max(a.brakeHeat[0], a.brakeHeat[1], a.brakeHeat[2], a.brakeHeat[3]);
    if (this.primed && t - this.last < .35) {
      if (gear === 1 && speed >= 2 && this.speed < 2 && throttle > .1)
        this.hit(throttle > .72 ? "launch" : "clutch", ch.gears, .21, 0, 2);
      if (speed > 6 && gear > 0 && throttle > .55 && this.coast && t - this.coast > .18)
        this.hit("diffhit", ch.gears, .15, 0, .8);
      if (!this.braking && line > .12 && speed > 1) {
        this.hit("press", ch.tires, .12, 0, .38);
        if (speed > 9) this.hit("pad", ch.tires, .10, 0, .4, undefined, .025);
      }
      if (this.braking && line < .025) this.hit("release", ch.tires, .064, 0, .36);
      if (!this.heavy && line > .62 && speed > 10)
        this.hit(heat > .64 ? "bitesqueal" : "brakegrit", ch.tires, .105, 0, 1);
      if (line > .12 && this.speed > 2.5 && speed <= 2.5)
        this.hit("brakegroan", ch.tires, .17, 0, 1.5);
      if (speed < 1 && heat > .52 && heat < this.heat && t >= this.cool) {
        this.hit("hotclick", ch.tires, .085);
        this.cool = t + 2.7 + (1 - heat) * 3;
      }
      if (a._marbleLevel > .16 && !this.marble && speed > 5) this.hit("marble", ch.road, .17, 0, 1);
      if (broken && !this.failed) this.hit("spindown", ch.exhaust, .23, 0, 6);
    } else {
      this.coast = 0;
      this.braking = this.heavy = this.marble = false;
    }
    this.primed = true;
    this.coast = throttle < .1 && speed > 6 ? this.coast || t : 0;
    this.failed = broken;
    this.braking = line > .12 || this.braking && line >= .025;
    this.heavy = line > .62 || this.heavy && line >= .24;
    this.marble = a._marbleLevel > .16 || this.marble && a._marbleLevel >= .055;
    this.heat = heat;
    this.speed = speed;
    this.last = t;
  }

  splash(side, amount) {
    this.hit("sprayhit", this.audio.channels?.road, .18 * amount, side ? .6 : -.6, .24);
  }

  lift(rpm, rev) {
    if (rpm > 6000) this.hit("bang", this.audio.channels.exhaust, .16 * rev, 0, .48);
  }

  bounce(wing, amp, p) {
    if (wing) this.hit("wingbounce", this.audio.impactBus, .21 * amp, p, .15);
  }

  damage(s, rad, eng, speed) {
    const a = this.audio;
    if (s > .16 && a._damageScrape <= .16 && speed > 5) this.hit("bottom", a.channels?.road, .23, 0, .7);
    if (rad > .35 && a._damageRadiator <= .35) this.hit("pipe", a.impactBus, .24, 0, 4);
    if (eng > .70 && a._damageEngine <= .70) this.hit("blown", a.impactBus, .35, 0, 5);
    else if (eng > .50 && a._damageEngine <= .50) this.hit("misfire", a.channels?.exhaust, .24, 0, 1);
  }

  detach(kind, p) {
    const bus = this.audio.impactBus;
    if (kind.startsWith("wheel_")) {
      this.hit("wish", bus, .21, p);
      this.hit("hub", bus, .26, p, .14, undefined, .042);
    } else if (Object.hasOwn(parts, kind)) this.hit(parts[kind], bus, .28, p);
  }

  blowout(p, amp) {
    this.hit("blowout", this.audio.impactBus, .32 * amp, p);
    this.hit("leak", this.audio.channels?.tires, .18 * amp, p, .3, undefined, .095);
  }

  object(struct, tag, strength, p, pos, collapse = false, dry = 1) {
    const name = tag === "jumbotron" ? "screen" : surfaces.get(struct);
    if (!name || strength < .05) return;
    const a = this.audio, ear = a._pose;
    let d = 0;
    if (pos) {
      if (!ear?.set) return;
      d = Math.hypot(ear.x - pos.x, ear.y - pos.y, ear.z - pos.z);
      if (d > 85) return;
      p = side(ear, pos.x, pos.y, pos.z, d);
    }
    const tier = collapse || strength >= .9 ? 3 : strength >= .58 ? 2 : strength >= .26 ? 1 : 0;
    this.hit(name, a.impactBus, dry * (.08 + .31 * clamp(strength)) / (1 + (d / 18) ** 2),
      p, .19, tier, d / 343);
  }
}
