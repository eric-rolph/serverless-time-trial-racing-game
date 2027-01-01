// The tyre worklet owns grip and the 42 cm kerb teeth. These microphones
// add just the material the loaded wheel is rolling through.
import { FieldVoice, clamp, inside } from "./field-sound.js";
import { RecordingBanks } from "./recording-banks.js";
import { SURFACES } from "./surface-catalog.js";
import { Runoff } from "./surface-geometry.js";
import { TYRE_R } from "./car-size.js";

// Each loop lives in its own bank so that a dry day needs no water and
// street circuits don't download loose stones. Levels are per wheel.
const ROLL = {
  grass:  { id: "l_grass_b",   level: 1.03, hz: 3300 },
  gravel: { id: "l_gravel_a",  level: .58, hz: 5600 },
  sand:   { id: "l_sand_a",    level: 1.12, hz: 3500, highpass: 165 },
  paving: { id: "l_roadrough_b", level: .62, hz: 2250 },
  kerb:   { id: "l_kerb_b",    level: .78, hz: 2100, highpass: 87 },
  wet:    { id: "l_rain_a",    level: .40, hz: 6100 },
  mud:    { id: "l_mud_b",     level: .32, hz: 3200 },
  asphalt: { id: "l_roadmid_b", level: .19, hz: 1800, highpass: 135 },
};
const SOD = ["s_sod_1","s_sod_2"], GRIT = ["s_gravelhit_1","s_gravelhit_3","s_gravelhit_2"];
const DUST = ["s_ground_1"], KERB = ["s_kerbin_1","s_kerbin_3"], DROP = ["s_kerbout_2"];
const LAND = ["s_bump_1","s_bump_2"], WATER = ["pool_1","pool_2","pool_3","pool_4"];
const PAN = [-.82, .82, -.69, .69], RATE = [1, 1.027, .929, .954];

class Wheel {
  constructor(c) {
    this.c = c;
    this.reset(0);
  }

  reset(t) {
    this.solid?.stop(t);
    this.water?.stop(t);
    this.solid = this.water = null;
    this.last = this.edge = "";
    this.air = null;
    this.pool = this.travel = this.count = this.kerbCount = 0;
    this.next = -Infinity;
    this.loaded = this.splashed = false;
  }

  // The raised ribs can unload the same tyre dozens of times a second.
  // Mute each gap without spinning up another source on every tooth.
  lift(t, dt) {
    if (this.air !== null) this.air += dt;
    if (this.loaded) {
      this.solid?.level.gain.setTargetAtTime(0, t, .004);
      this.water?.level.gain.setTargetAtTime(0, t, .004);
    }
    if (this.air > .10) {
      this.solid?.stop(t);
      this.water?.stop(t);
      this.solid = this.water = null;
      this.pool = 0;
      this.splashed = false;
    }
    this.loaded = false;
  }

  // Crossfade to a different material. Keep the same source and playhead
  // while speed, slip, load and the amount of tread on that surface vary.
  roll(layer, key, owner, t, level, rate, tone) {
    const def = ROLL[key];
    let voice = this[layer];
    // Let a warning mute the road grain without restarting all four
    // playheads when the driver releases the brake.
    if (voice && (voice.id !== def?.id || (level < .0001 && key !== "asphalt"))) {
      voice.stop(t, .012);
      this[layer] = voice = null;
    }
    if (!def || (!voice && level < .0001)) return false;
    if (!voice) {
      const cut = owner.banks.clip(def.id);
      if (!cut) return false;
      // Decorrelate the axles without a pitch LFO or restarting every lap
      // at the same audible accent.
      // A rib can leave the recording's useful pitch range several
      // times per pass. Do not move the rain playhead or the next stone.
      const take = key === "asphalt" ? 0 : key === "kerb" ? ++this.kerbCount : ++this.count;
      const offset = ((.31 * this.c + .618 * take) % 1) * cut.duration;
      const a = owner.audio;
      this[layer] = voice = new FieldVoice(a.ctx, a.channels.road, cut,
        { loop: true, rate, offset, highpass: def.highpass ?? 45 });
    }
    const pan = owner.width * PAN[this.c], hz = def.hz * tone;
    // A brief lift mutes the recording without stopping it.
    // Restore its gain on touchdown even at the previous load.
    if (this.loaded && voice.lastPan === pan && voice.lastRate === rate &&
        voice.lastHz === hz && voice.roadLevel === level) return true;
    voice.roadLevel = level;
    voice.place(t, level * def.level, pan, hz, rate, level ? .021 : .006);
    return true;
  }
}

export class SurfaceRecordings {
  constructor(audio, options) {
    this.audio = audio;
    this.options = options;
    this.wheels = [new Wheel(0), new Wheel(1), new Wheel(2), new Wheel(3)];
    this.off = new Float32Array(4);
    this.kerb = new Uint8Array(4);
    this.grit = new Float32Array(4);
    this.pool = new Float32Array(4);
    this.paving = new Float32Array(4);
    this.soil = new Float32Array(2);
    this.spray = new Float32Array(2);
    this.bow = new Float64Array(2);
    this.pickup = new Float32Array(4);
    this.next = new Map();
    this.shots = [];
    this.clear();
  }

  world(track, runoff, mask) {
    this.close();
    this.map = track ? new Runoff(runoff) : null;
    this.hasGravel = !runoff?.paveAt && (!!runoff?.gravel || !!mask?.some(Boolean));
  }

  clear() {
    const t = this.audio.ctx?.currentTime ?? 0;
    if (this.map) this.map.station = -1;
    for (const w of this.wheels) w.reset(t);
    for (const v of this.shots) v.stop(t);
    this.shots.length = 0;
    this.next.clear();
    this.soil.fill(1);
    this.spray.fill(1);
    this.bow.fill(-Infinity);
    this.pickup.fill(0);
    this.balance = 0;
    this.last = this.tick = -Infinity;
  }

  close() {
    this.clear();
    this.banks?.close();
    this.banks = null;
  }

  get audible() {
    const a = this.audio;
    return a.trackside?.unlocked && a.audible && a.mix.master > 0 && a.mix.road > 0 && !a.still &&
      (a.scene === "drive" || a.scene === "replay" || a.scene === "grid");
  }

  sync() {
    if (!this.banks) return;
    const a = this.audio;
    if (a.muted || !a.mix.master || !a.mix.road || this.banks.ctx !== a.ctx || a.ctx.state === "closed") this.close();
    else if (!this.audible) this.clear();
  }

  watch(t) {
    if (this.last !== -Infinity && t - this.last > .20) this.clear();
  }

  warm(t, wet) {
    const ctx = this.audio.ctx;
    if (!this.audible || !ctx.decodeAudioData) return;
    if (!this.banks) {
      const device = globalThis.navigator;
      const compact = this.options?.compact ?? (device?.deviceMemory <= 2 || device?.connection?.saveData);
      const limit = (compact ? 12 : 20) * 1024 * 1024;
      // A dry start can turn wet. Water can reclaim the optional asphalt
      // allocation without evicting a kerb or verge bank.
      const pinned = Object.keys(SURFACES).filter(k => k !== "asphalt");
      this.banks = new RecordingBanks(ctx, "/surfaces/", SURFACES, { ...this.options, pinned, limit, parallel: 1 });
      this.asphaltBytes = Math.ceil((SURFACES.asphalt.frames/48000 + .005) * ctx.sampleRate) * 8;
      this.free = limit;
      this.allowed = [];
      this.warmAt = this.rain = -1;
    }
    const rain = wet > .02;
    if (rain !== this.rain) {
      this.rain = rain;
      const town = this.map?.paveAt, desert = this.map?.desert;
      // Reserve the core banks first, even at 96 kHz. A missing layer
      // leaves its procedural voice intact.
      for (const key of ["edge", rain && "wet", town && "paving", desert ? "sand" : "grass",
        this.hasGravel && "gravel", "kerb", rain && !desert && "mud"]) {
        if (!key || this.allowed.includes(key)) continue;
        const size = Math.ceil((SURFACES[key].frames/48000 + .005) * ctx.sampleRate) * 8;
        if (size > this.free) continue;
        this.allowed.push(key);
        this.free -= size;
      }
    }
    if (t < this.warmAt || this.banks.active) return;
    this.warmAt = t + .32;
    for (const key of this.allowed) {
      if (this.banks.cache.has(key) || this.banks.retry.get(key) > t) continue;
      this.banks.warm(key);
      return;
    }
    if (!rain && this.map && this.asphaltBytes <= this.free && !this.banks.cache.has("asphalt"))
      this.banks.warm("asphalt");
  }

  shot(w, ids, t, amount, rate, hz) {
    if (t < w.next || amount < .005) return false;
    const index = this.next.get(ids) ?? 0;
    const cut = this.banks.clip(ids[index]);
    if (!cut) return false;
    this.next.set(ids, (index+1) % ids.length);
    w.next = t + .14;
    for (let i = this.shots.length-1; i >= 0; --i) if (!this.shots[i].on) this.shots.splice(i, 1);
    if (this.shots.length >= 5) this.shots.shift().stop(t);
    const a = this.audio;
    const v = new FieldVoice(a.ctx, a.channels.road, cut, { rate, highpass: 49 });
    v.place(t, amount, this.width * PAN[w.c], hz, 0, .009);
    this.shots.push(v);
    return true;
  }

  // A fresh strike comes from under the patch. Rubber already in the
  // tread keeps shedding on clean asphalt over the kernel's rolling
  // distance. Only use the short estimate for tracks without that data.
  marbles(order, speed, wet, dt, road = null) {
    const a = this.audio, keep = road ? 0 : Math.exp(-dt * Math.max(2.4, speed / 7.5));
    for (let c = 0; c < 4; c++) {
      const load = a._cornerLoads[c], idx = order?.[c] ?? c;
      if (load <= .03 || this.off[c] || this.kerb[c] || a._kerbHit[c]) {
        this.pickup[c] = 0;
        continue;
      }
      const under = road ? clamp(1.25 * road.loose[idx]) : this.map.rubber[idx];
      const pressure = .29 + .18*clamp(load) + .26*clamp(a._cornerSlips[c]);
      const carried = road?.carried?.[idx] ?? 0;
      const strike = Math.max(under, .90 * carried) * pressure * (1 - .7 * wet);
      this.pickup[c] = Math.max(strike, this.pickup[c] * keep);
    }
    const left = Math.max(this.pickup[0],this.pickup[2]), right = Math.max(this.pickup[1],this.pickup[3]);
    const amount = Math.max(left,right);
    this.balance = amount ? (right-left)/amount : 0;
    return amount;
  }

  update(state, order, rotors, speed, wet, pitch, t) {
    if (!this.audible || !state) {
      if (this.last !== -Infinity) this.clear();
      return;
    }
    this.warm(t, wet);
    if (!this.banks) return;
    const a = this.audio, delta = state.tick - this.tick;
    if (delta < 0 || delta > 100 || t - this.last > .20) this.clear();
    const continuous = this.last !== -Infinity;
    const dt = continuous ? clamp(delta / 400, 0, .15) : 0;
    this.last = t;
    this.tick = state.tick;
    this.width = a._lastCam === "tv" ? .12 : inside(a._lastCam) ? 1 : .84;
    const cockpit = inside(a._lastCam);
    let warning = 0, crossing = 0;
    for (let c = 0; c < 4; c++) {
      crossing = Math.max(crossing, this.off[c], a._kerbHit[c], this.kerb[c]);
      warning = Math.max(warning, a._cornerBite[c]*3, a._cornerPreLocks[c]*3, a._cornerLocks[c]*3,
        (a._cornerSlips[c]-.75)*1.8);
    }
    const priority = (1 - .57 * clamp(warning)) * (a._nearRival < 14 ? .77 : 1) * (a._radioDuckActive ? .7 : 1);
    const asphalt = wet <= .02 && speed > 2 && this.map?.station >= 0 && this.banks.cache.has("asphalt");
    const roadGain = priority * (1 - .8 * crossing);
    this.soil.fill(1);
    this.spray.fill(0);
    for (const w of this.wheels) {
      const c = w.c, side = c%2, idx = order?.[c] ?? c, tyre = state.wheels[idx];
      const load = a._cornerLoads[c];
      if (load <= .03) {
        w.lift(t, dt);
        continue;
      }
      const sr = clamp(tyre.slipRatio || 0, -1, 3);
      const omega = rotors?.tick === state.tick ? rotors.omega?.[idx] : null;
      const tread = Number.isFinite(omega) ? Math.abs(omega) * TYRE_R : speed * (1 + sr);
      const slip = clamp(Math.hypot(tread - speed, speed * (tyre.slipAngle || 0))/9);
      const travel = Math.min(.7*speed + .3*tread, 100);
      const moving = clamp((travel - .7)/5);
      const pressure = Math.sqrt(load) * moving;
      const pace = clamp(travel/52);
      const rate = clamp((.57 + .76*pace + .11*slip) * RATE[c] * pitch, .34, 1.85);
      const tone = (cockpit ? .78 : 1) * (.67 + .44*pace + .2*slip) * (c < 2 ? 1 : .85);
      const level = pressure * priority * (.39 + .70*pace + .25*slip);
      const shake = clamp(Math.abs(a._cornerDComps[c])/1.8);
      const off = this.off[c], gravel = this.grit[c], kerb = a._kerbHit[c];
      let material = "", cover = 0, solidRate = rate;
      if (kerb > .055) {
        material = "kerb";
        // The recording has 17.1 impacts/s. Crossfade to just the worklet
        // outside its useful pitch range. A lateral brush still gets its
        // entry hit below, even with no longitudinal rib motion at all.
        const mapped = a._ribHz[c] >= 0;
        const hz = mapped ? a._ribHz[c] : speed / .42;
        const ratio = hz * pitch / 17.1;
        solidRate = clamp(ratio, .54, 2.8);
        cover = kerb * Math.min(1, 20 / Math.max(1, .42*hz));
        if (mapped) cover *= clamp((ratio-.54)/.14) * clamp((2.8-ratio)/.30);
      } else if (off > .03) {
        material = this.paving[c] > .5 ? "paving" : gravel > (w.last === "gravel" ? .33 : .55) ? "gravel"
          : this.map?.desert ? "sand" : "grass";
        cover = off;
      }
      if (material === "sand") solidRate *= .94;
      // Keep the low scrape of dry grains distinct from spray. Opening
      // the cut on grass follows each loaded wheel pushing through stalks.
      const ripple = material === "grass" ? .92 + .62*shake : .96 + .27*shake;
      const brush = material === "grass" ? .75 + .41*shake + .35*slip + .2*pace : 1;
      // Only the mapped, turning contact gets an asphalt texture. Do not
      // count it as a verge transition or let it subtract from loose soil.
      let rolling = false;
      if (asphalt && tyre.pos && !kerb && !this.kerb[c] && !off) {
        const clear = 1 - clamp(Math.max(warning * 1.5, this.pickup[c], this.map.rubber[idx]));
        const roll = Math.min(speed,tread), run = clamp(roll/52);
        const grain = Math.sqrt(load) * clamp((roll-2)/7) * (.35 + .8*run + .38*Math.sqrt(shake));
        w.roll("solid", "asphalt", this, t, grain * roadGain * clear,
          clamp((.69 + .58*run) * RATE[c] * pitch, .34, 1.85), tone);
      } else {
        rolling = w.roll("solid", material, this, t, level * cover * ripple, solidRate, tone * brush);
      }
      if (rolling && material !== "kerb") {
        // Only trim this wheel's share of the existing stereo bed. Its
        // neighbour may be on a material that has not loaded yet.
        const trim = material === "gravel" ? .60 : material === "grass" ? .56 : .93;
        this.soil[side] -= trim * off / (this.off[side] + this.off[side+2]);
      }
      const pool = wet * this.pool[c];
      const mud = material === "grass" && cover > (w.water?.id === ROLL.mud.id ? .42 : .58);
      const water = mud ? .75*wet*cover : wet*(1-off);
      const spray = cockpit ? 1 : 1.28;
      const spraying = (water || pool || w.water) && w.roll("water", mud ? "mud" : "wet", this, t,
        level * (water + 1.25*pool) * spray, rate, tone);
      this.spray[side] += spraying ? .24 : .5;

      // Use measured time off the ground and the return of load. A seek,
      // a wheel briefly unloading in a bend or a stopped car can't land.
      const advance = travel * dt;
      const hit = clamp((.58 + .52*pace) * RATE[c] * pitch, .55, 1.5);
      const gain = pressure * priority * (.35 + .68*pace);
      // A brush of the tyre shoulder makes a little rolling noise. Only
      // play the transition once there is a real bite into the material.
      // A measured edge is independent of the speed fade on the loop.
      // Record it while stationary too, so accelerating along a strip
      // cannot create another entry halfway through it.
      const edge = this.kerb[c] ? "kerb" : cover > .30 || material === "kerb" ? material : cover < .08 ? "" : w.edge;
      if (continuous && moving > .3) {
        const impact = load > .85 || a._cornerDComps[c] > .6;
        // A lightly unloaded wheel can meet the kerb before a full
        // landing. This requires previously measured contact and a new
        // surface, so bouncing over successive teeth cannot retrigger.
        const shortHop = this.kerb[c] && impact && w.air > 0 && w.air <= .055;
        if (w.air > .055 && impact) {
          this.shot(w, LAND, t, gain * (.16 + .16*shake), hit, 1250);
        } else if (wet > .2 && w.pool > .42 && w.pool > pool && !w.splashed && speed > 10 && state.tick >= this.bow[side]) {
          // The front tyre clears a channel for the rear. Let the rear
          // still throw spray, with one bow wave per side and puddle.
          if (this.shot(w, WATER, t, gain * .63 * spray * w.pool, hit, 4900)) {
            a.events?.splash(side, spray * w.pool * priority);
            this.bow[side] = state.tick + 400 * (.10 + 2.6/speed);
          }
        } else if (edge !== w.edge && (w.loaded || shortHop)) {
          // The tub rings at a similar pitch even at a slow approach.
          // Leave the speed-dependent repetition to the rolling layer.
          if (edge === "kerb") this.shot(w, KERB, t, gain * (.53+.18*shake), clamp(.87*pitch, hit, 1.5), 3300);
          else if (edge === "gravel") this.shot(w, GRIT, t, gain * .27, hit, 5400);
          else if (edge === "grass") this.shot(w, SOD, t, gain * .63 * Math.sqrt(cover), hit, 3100);
          else if (edge === "sand") this.shot(w, DUST, t, gain * .39 * Math.sqrt(cover), hit, 1650);
          else if (w.edge === "kerb" && shake > .2) this.shot(w, DROP, t, gain * (.11 + .17*shake), hit, 1800);
        }
        if (material === "gravel") {
          w.travel += advance * (.75 + slip);
          if (w.travel > 23 && (shake > .18 || slip > .35)) {
            this.shot(w, GRIT, t, gain * (.08+.08*slip), hit, 4550);
            w.travel = -19 * ((++w.count * .618) % 1);
          }
        } else w.travel = 0;
      }
      w.air = 0;
      w.loaded = true;
      w.last = material;
      w.edge = edge;
      w.splashed = pool > .20 && (w.splashed || (w.pool > .42 && w.pool > pool));
      w.pool = pool;
    }
  }
}
