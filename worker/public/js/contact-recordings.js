// Recordings share the impact limiter, reflections, radio priority and master
// mute. The existing material synth still supplies the chassis and cold starts.
import { RecordingBanks } from "./recording-banks.js";
import { FieldVoice, clamp, inside, side } from "./field-sound.js";
import { CONTACTS } from "./contact-catalog.js";
import { ContactWalls, contactSpeed, isPanelRub } from "./contact-motion.js";

const ORDER = Object.keys(CONTACTS);
const family = (name, count) => Array.from({ length: count }, (_, i) => name + "_" + (i+1));
const TAP = family("kiss", 8), TANGLE = family("tangle", 4);
const LIGHT = ["s_touch_1", "s_touch_3"], FIRM = ["s_touch_2", "s_touch_1", "s_touch_3"];
const SURFACES = {
  1: { start: family("rail", 5), roll: family("rail_loop", 2), level: .44 },
  2: { start: family("wall", 5), roll: family("wall_loop", 2), level: .45,
    highpass: 280, presence: { hz: 1900, q: .8, db: 10.5 } },
  9: { start: family("panel", 4), roll: family("panel_loop", 2), level: .44,
    highpass: 130, presence: { hz: 1130, q: 1.0, db: 6 } },
};
// Start in a stretch of friction. Offsets in seconds skip either a quiet
// lead-in or a baked-in knock. Level trims keep the same slip comparable
// across takes. For loops, this only changes where the first pass begins.
const RUB_TAKES = {
  rail_5: { offset: .32 },
  wall_1: { offset: 2.46, trim: .65 },
  wall_2: { offset: 2.5 },
  wall_3: { offset: .10, trim: 1.9 },
  wall_4: { offset: .12, trim: 1.4 },
  wall_5: { offset: .24, trim: .61 },
  panel_1: { offset: .80 },
  panel_2: { offset: 1.1 },
  panel_3: { offset: .74, trim: .63 },
  panel_4: { offset: 1.16 },
  wall_loop_1: { offset: 1.3, trim: .73 },
  wall_loop_2: { offset: 1.60 },
  panel_loop_1: { offset: 1.8 },
  panel_loop_2: { offset: 2.12, trim: .72 },
};
const HIT = [family("s_tyrestack", 2), family("s_armco", 2), family("s_concrete", 2)];
const WHEEL = family("s_wheelbounce", 2), METAL = family("s_bolts", 2), SPLINTER = family("s_shard", 2);
// A single bolts or shard recording already contains a string of smaller
// bounces. Leave space for its tail before repeating the same material.
const BOUNCE_GAP = [.22, .41, .34];
const CARBON = ["s_sidepod_1", "s_sidepod_3"];
const valid = x => Number.isFinite(x) && x > 0;

// Integrating load over the impact gives impulse. The square root of
// impulse times normal closing speed follows the energy of the blow.
// Tangential slip is handled separately, never as a harder initial hit.
export function hitStrength(speed, impulse) {
  if (!valid(speed)) return 0;
  const j = Number.isFinite(impulse) ? clamp(impulse, 0, 60000) : 540 * speed;
  return clamp(Math.sqrt(j * speed) / 490);
}

export class ContactRecordings {
  constructor(audio, options) {
    this.audio = audio;
    this.options = options;
    this.next = new Map();
    this.shots = [];
    this.bounceAt = new Float64Array(3);
    this.rub = {};
    this.clear();
  }

  world(colliders, props) {
    this.clear();
    this.walls = colliders?.length || props?.length ? new ContactWalls(colliders, props) : null;
  }

  get audible() {
    const a = this.audio;
    return a.trackside?.unlocked && a.audible && a.mix.master > 0 && !a.still &&
      (a.scene === "drive" || a.scene === "grid" || a.scene === "replay");
  }

  sync() {
    if (!this.banks) return;
    const a = this.audio;
    if (!this.audible) this.clear();
    if (a.muted || !a.mix.master || this.banks.ctx !== a.ctx || a.ctx.state === "closed") {
      this.clear();
      this.banks.close();
      this.banks = null;
    }
  }

  clear() {
    const t = this.audio.ctx?.currentTime ?? 0;
    this.release(t);
    for (const v of this.shots) v.stop(t);
    this.shots.length = 0;
    this.lastHit = this.lastRub = this.lastDebris = this.lastFrame = -Infinity;
    this.bounceAt.fill(-Infinity);
    this.recentKind = this.lastKind = -1;
    this.next.clear();
    this.warmAt = 0;
  }

  // A single decode at a time, behind the trusted gesture used by the field
  // microphones. Never let warming a large bank evict a more important hit.
  warm(t) {
    if (!this.banks) {
      const { ctx } = this.audio, device = globalThis.navigator;
      if (!ctx.decodeAudioData) return;
      const compact = this.options?.compact ?? (device?.deviceMemory <= 2 || device?.connection?.saveData);
      const limit = (compact ? 13 : 25) * 1024 * 1024;
      this.banks = new RecordingBanks(ctx, "/contacts/", CONTACTS, { ...this.options, limit, parallel: 1 });
      this.allowed = [];
      let free = limit;
      for (const key of ORDER) {
        const bytes = Math.ceil((CONTACTS[key].frames / 48000 + .005) * ctx.sampleRate) * 8;
        if (bytes > free) continue;
        this.allowed.push(key);
        free -= bytes;
      }
    }
    if (t < this.warmAt) return;
    this.warmAt = t + .22;
    for (const key of this.allowed) {
      if (this.banks.cache.has(key) || this.banks.jobs.has(key) || this.banks.retry.get(key) > t) continue;
      this.banks.warm(key);
      break;
    }
  }

  // Advance only on a ready take. No callback can replay an old collision.
  pick(ids) {
    let index = this.next.get(ids) ?? 0;
    for (let i = 0; i < ids.length; i++) {
      const cut = this.banks.clip(ids[index]);
      index = (index + 1) % ids.length;
      if (cut) {
        this.next.set(ids, index);
        return cut;
      }
    }
    return null;
  }

  // A TV listener can be on the opposite side of the car. In a cockpit
  // keep the driver-relative sign even when looking out of the side window.
  locate(pan, x, y, z) {
    const a = this.audio, ear = a._pose;
    this.pan = clamp(pan, -.88, .88);
    // A close external camera has an open exhaust and no cabin attenuation.
    // Keep the small transients intelligible there without raising TV levels.
    this.power = a._lastCam === "chase" || a._lastCam === "tcam" ? 1.48 : 1;
    this.cut = inside(a._lastCam) ? 6800 : 12400;
    if (a._lastCam !== "tv" || !ear?.set || !Number.isFinite(x+y+z)) return;
    const d = Math.hypot(x-ear.x, y-ear.y, z-ear.z);
    this.pan = side(ear, x, y, z, d);
    this.power = clamp(14 / Math.max(1, d));
    this.cut /= 1 + d/95;
  }

  shot(cut, t, gain, rate, delay = 0, rise = .005) {
    if (!cut || this.power < .035) return false;
    for (let i = this.shots.length - 1; i >= 0; --i) if (!this.shots[i].on) this.shots.splice(i, 1);
    if (this.shots.length >= 6) this.shots.shift().stop(t);
    const a = this.audio;
    const voice = new FieldVoice(a.ctx, a.impactBus, cut, { rate, delay, highpass: 38 });
    voice.place(t, gain * this.power, this.pan, this.cut, 0, rise);
    this.shots.push(voice);
    return true;
  }

  // Return the amount of the existing impact to retain. Light car contacts
  // use the measured relative speed even when they do not make a new knock.
  impact(hit, state, other, pan, contactTime) {
    if (!this.banks || !this.audible) return 1;
    const kind = hit.colliderKind, t = this.audio.ctx.currentTime;
    if ((!HIT[kind] && kind !== 9) || (hit.flags & 16)) return 1;
    const at = hit.worldPos || [], speed = hit.approachSpeed;
    // Replay may deliver two hits in one frame or take 110 ms to advance
    // 11 ticks at quarter speed. Compare their recorded times. The audio
    // clock still schedules voices and detects a stalled frame.
    const when = contactTime ?? t;
    const rub = isPanelRub(hit);
    const leaning = kind === 9 && when - this.lastRub < .08 && this.rub.id === hit.colliderId;
    if (kind === 9) {
      const slip = contactSpeed(hit, state, other), r = this.rub;
      // One glancing impulse can include a tangential component even when
      // the cars immediately separate. Wait for continuing contact.
      if (!leaning || !(slip > 2) || !(r.speed > 2)) r.since = when;
      r.held = when > r.since;
      r.x = at[0]; r.y = at[1]; r.z = at[2]; r.pan = pan;
      r.id = hit.colliderId; r.kind = 9; r.speed = slip;
      this.lastRub = when;
    } else if (kind === 1 || kind === 2) {
      this.recentKind = kind;
      this.wallAt = when;
    }
    const strength = hitStrength(speed, hit.impulse);
    if (!strength || speed < .5) return 0;
    // The solver can report small normal impulses every tick during one
    // sideswipe. Refresh the slip above, without turning pressure into knocks.
    if (kind === this.lastKind && this.lastSide * pan >= 0 &&
        (when - this.lastHit < .13 || (leaning && rub)) && strength < this.lastStrength * 1.6) return 0;
    this.lastHit = when;
    this.lastSide = pan;
    this.lastKind = kind;
    this.lastStrength = strength;
    this.locate(pan, at[0], at[1], at[2]);
    const rate = 1.07 - .15 * strength;
    if (kind === 9) {
      if (rub) {
        // Let the lighter front end ring higher than the engine end.
        const front = clamp((hit.localPos?.[2] || 0) / 1.35, -1, 1);
        this.cut = Math.min(this.cut, 2600 + 520 * front);
        // In the car the loaded engine can mask a tap as drive resumes.
        // Give the body more room than the bright initial clack.
        const load = inside(this.audio._lastCam) ? clamp(((this.audio.loadTarget || 0) - .4) * 2) : 0;
        const force = Math.sqrt(strength);
        if (!this.shot(this.pick(TAP), t, (.194 + .74 * force) * (1 + .22 * load), .76 * rate + .082 * front)) return 1;
        if (speed > 1.1) {
          const body = this.pick(strength >= .13 ? FIRM : LIGHT);
          // The second take has a heavier, later thud. Keep it short.
          const late = body?.id === "s_touch_2";
          this.cut = 640 + 180 * front;
          this.shot(body, t, (.074 + .36 * force) * (late ? .87 : 1) * (1 + .47 * load),
            (late ? 1.12 : .88) + .095 * front - .36 * strength);
        }
        return .60;
      }
      if (speed >= 10) this.cut = Math.min(this.cut, 5200);
      if (!this.shot(this.pick(TANGLE), t, .55 + .60 * strength, rate)) return 1;
      const body = speed >= 13 && Math.abs(hit.localPos?.[2]) > 1.4 ? this.banks.clip("s_punt_2")
        : speed < 7 ? this.banks.clip("s_touch_1") : this.pick(CARBON);
      this.shot(body, t, .39 + .62 * strength, rate, .028);
      return speed < 10 ? .43 : .115;
    }
    // Let the recorded structure carry the crush. The smaller underlying
    // knock keeps the instant chassis response without a second explosion.
    return this.shot(this.pick(HIT[kind]), t, .24 + .85 * Math.sqrt(strength), rate) ? .115 : 1;
  }

  debris(intensity, material, pan) {
    if (!this.banks || !this.audible || intensity < .085 || !HIT[material]) return false;
    const t = this.audio.ctx.currentTime;
    if (t - this.lastDebris < .145 || t - this.bounceAt[material] < BOUNCE_GAP[material]) return true;
    this.locate(pan);
    this.cut = Math.min(this.cut, material === 0 ? 4200 : 2350);
    const ids = material === 0 ? WHEEL : material === 1 ? METAL : SPLINTER;
    const heard = this.shot(this.pick(ids), t, .105 + .39 * intensity, .96 - .22 * intensity,
      0, material === 0 ? .006 : .023);
    if (heard) this.lastDebris = this.bounceAt[material] = t;
    return heard;
  }

  release(t, decay = .014) {
    this.edge?.stop(t, decay);
    this.loop?.stop(t, decay);
    this.loop = this.edge = null;
    this.kind = 0;
  }

  watch(t) {
    if (this.kind && t - this.lastFrame > .20) this.release(t);
  }

  abrasion(surface, rate, loop) {
    const cut = this.pick(loop ? surface.roll : surface.start);
    if (!cut) return null;
    const { ctx, impactBus } = this.audio;
    const { highpass, presence } = surface;
    const take = RUB_TAKES[cut.id];
    const voice = new FieldVoice(ctx, impactBus, cut, { rate, offset: take?.offset, loop, highpass, presence });
    voice.trim = take?.trim ?? 1;
    return voice;
  }

  update(state, t, playbackRate = 1, contactTime = t) {
    if (!this.audible) {
      if (this.kind || this.shots.length) this.clear();
      return;
    }
    this.warm(t);
    if (!this.banks) return;
    this.lastFrame = t;
    const wall = this.walls?.slide(state, this.kind || (contactTime - this.wallAt < .07 ? this.recentKind : 0));
    const r = wall || (contactTime - this.lastRub < .08 && this.rub.held && this.rub.speed > 2 ? this.rub : null);
    if (!r) {
      // Let a sustained scrape ring out briefly on separation. A camera cut,
      // stalled frame or change of contact side still drops the old voice.
      if (this.kind) this.release(t, this.releaseTau);
      return;
    }
    if (this.kind !== r.kind || this.hand * r.pan < -.2) {
      this.release(t);
      this.kind = r.kind;
      this.hand = r.pan;
      this.since = contactTime;
      this.releaseTau = .014;
    }
    const age = contactTime - this.since;
    if (age < .022) return;
    const surface = SURFACES[r.kind], a = this.audio;
    this.locate(r.pan, r.x, r.y, r.z);
    const speed = clamp((r.speed - 2) / (r.kind === 9 ? 9 : 43));
    const rate = clamp((.72 + .54 * speed) * playbackRate, .44, 1.7);
    this.releaseTau = .014 + (.009 + .012 * speed) * clamp(age / .38);
    const bite = a._cornerBite;
    const warning = bite && Math.max(bite[0], bite[1], bite[2], bite[3]) > .045;
    const gain = this.power * surface.level * Math.sqrt(speed) * (warning ? .49 : 1);
    if (age < .42 && !this.edge) this.edge = this.abrasion(surface, rate, false);
    if (age >= .18 && !this.loop) this.loop = this.abrasion(surface, rate, true);
    const mix = this.loop ? clamp((age - .18) / .20) : 0;
    this.edge?.place(t, gain * this.edge.trim * Math.sqrt(1-mix), this.pan, this.cut, rate);
    this.loop?.place(t, gain * this.loop.trim * Math.sqrt(mix), this.pan, this.cut, rate);
    if (this.edge && age >= .42) {
      this.edge.stop(t);
      this.edge = null;
    }
  }
}
