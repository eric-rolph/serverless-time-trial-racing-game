// The page classifies impacts and places emitters. The worklet imports
// the same IDs and release times. Keep the measured envelopes and both
// synths in the audio thread so a page load never has to decode them.
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
export { clamp as clampNum, num as finiteNumber };

// What was hit
const S = Object.freeze({
  CONCRETE: 0, RAIL: 1, TYRES: 2, TREE: 3, ROCK: 4, FOAM: 5, PLASTIC: 6, RV: 7, TRUCK: 8, VEHICLE: 9, TENT: 10,
  TABLE: 11, GRILL: 12, BOOTH: 13, STAND: 14, FENCE: 15, SIGN: 16, RESTROOM: 17, TOWER: 18, CAR: 19, GROUND: 20,
});

const TAGS = new Map(Object.entries({
  concrete: S.CONCRETE, wall: S.CONCRETE, pit_wall: S.CONCRETE, building: S.CONCRETE,
  armco: S.RAIL, rail: S.RAIL, guardrail: S.RAIL, barrier: S.RAIL, steel: S.RAIL,
  tyres: S.TYRES, tires: S.TYRES, tyre_stack: S.TYRES, rubber: S.TYRES,
  tree: S.TREE, wood: S.TREE, rock: S.ROCK, boulder: S.ROCK,
  foam_board: S.FOAM, foam: S.FOAM, brake_board: S.FOAM,
  flex_bollard: S.PLASTIC, pit_bollard: S.PLASTIC, plastic: S.PLASTIC, cone: S.PLASTIC,
  coach: S.RV, rv: S.RV, caravan: S.RV,
  truck: S.TRUCK, food_truck: S.TRUCK, tv_truck: S.TRUCK, rescue_truck: S.TRUCK, crane_truck: S.TRUCK,
  pickup: S.VEHICLE, parked_car: S.VEHICLE, ambulance: S.VEHICLE, medical_car: S.VEHICLE,
  fire_pickup: S.VEHICLE, course_car: S.VEHICLE, vehicle: S.VEHICLE, van: S.VEHICLE,
  tent: S.TENT, small_tent: S.TENT, awning: S.TENT, gazebo: S.TENT, umbrella_table: S.TENT, umbrella: S.TENT,
  table: S.TABLE, prep_table: S.TABLE, serving_table: S.TABLE, camp_chair: S.TABLE, cooler: S.TABLE, bin: S.TABLE,
  moped: S.VEHICLE, bike: S.SIGN, telly: S.PLASTIC, planter: S.TABLE, hammock: S.SIGN, log: S.TREE, paddling_pool: S.TENT, firebowl: S.GRILL,
  grill: S.GRILL, booth: S.BOOTH, merch: S.BOOTH, stand: S.STAND, stand_panel: S.STAND, bleacher: S.STAND, terrace: S.STAND,
  fence: S.FENCE, catch_fence: S.FENCE, rope_post: S.SIGN, sign: S.SIGN, flag_pole: S.SIGN, camp_flagpole: S.SIGN,
  windsock: S.SIGN, marshal_post: S.SIGN, post: S.SIGN,
  restroom: S.RESTROOM, jumbotron: S.TOWER, floodlight: S.TOWER, gantry: S.TOWER, tower: S.TOWER,
  car: S.CAR, ground: S.GROUND, roof: S.GROUND,
}));
// audio.impact() material codes 0..6 (rubber, steel, concrete, wood, rock, foam, plastic)
const MATERIAL_STRUCT = [S.TYRES, S.RAIL, S.CONCRETE, S.TREE, S.ROCK, S.FOAM, S.PLASTIC];

/** Number of the struck-object class for a collider tag, or a fallback from its material code. */
export function crashStruct(tag, material = 2) {
  const s = typeof tag === "string" ? TAGS.get(tag) : undefined;
  if (s !== undefined) return s;
  return MATERIAL_STRUCT[clamp(Math.round(num(material, 2)), 0, 6)];
}

export { S as CRASH_STRUCT };

/** Output buses: 0 is the stereo bus of the player's own car, 1..3 are mono and get placed in the world. */
export const CRASH_BUSES = 4;

/** Emitter kinds in the order of their numbers; 0 is silence. */
export const TRACKSIDE_KINDS = Object.freeze([
  "", "siren", "diesel", "fire", "extinguisher", "crane", "beeper", "applause_driver", "grill", "broom", "radio", "drone",
]);
const K = Object.freeze({
  SIREN: 1, DIESEL: 2, FIRE: 3, EXTINGUISHER: 4, CRANE: 5, BEEPER: 6, APPLAUSE: 7, GRILL: 8, BROOM: 9, RADIO: 10, DRONE: 11,
});
export const TRACKSIDE_VOICES = 8;
// A voice stays reserved until the corresponding release has finished.
const GATE_OUT = [0.05, 0.16, 0.5, 0.7, 0.09, 0.2, 0.03, 0.5, 0.5, 0.12, 0.6, 0.5];
export { K as TRACKSIDE_ID, GATE_OUT };

// By kind: how much it matters when voices run out, the distance (m) at which it is at full level, how far it
// is worth a voice at all, and how many of it may sound together.
const PRIORITY = [0, 1, 0.8, 0.95, 1, 0.85, 0.7, 0.9, 0.35, 0.5, 0.4, 0.6];
const REF_M = [1, 15, 6.5, 7, 6, 7, 7, 9, 2.4, 4, 3.6, 5.5];
const REACH_M = [1, 1100, 300, 240, 170, 220, 280, 240, 50, 80, 75, 210];
const CAP = [0, 2, 3, 2, 2, 1, 2, 1, 2, 1, 1, 1];
const PEOPLE = [0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0]; // follow the crowd slider
const KIND_NUMBER = new Map(TRACKSIDE_KINDS.map((name, i) => [name, i]).filter(([name]) => name));
const MAX_PICKS = 24;
const SOUND_SPEED = 343;

/**
 * Hands the few voices to the emitters that matter most, frame after frame, without allocating.
 * An emitter keeps its voice until something clearly more important needs it, so nothing flickers.
 */
export class VoiceAllocator {
  constructor(voices = TRACKSIDE_VOICES) {
    this.slots = Array.from({ length: voices }, () => ({
      src: null, kind: 0, x: 0, y: 0, z: 0, dist: 0, slope: 0, level: 0, rate: 0, pitch: 1, cut: 18000,
      seed: 0, fresh: false, freeAt: 0, still: 0, px: 0, pz: 0, mode: -1, quiet: 0,
    }));
    this.pick = new Array(MAX_PICKS).fill(null);
    this.score = new Float64Array(MAX_PICKS);
    this.index = new Int32Array(MAX_PICKS);
    this.dists = new Float64Array(MAX_PICKS);
    this.n = 0;
    this.used = new Int32Array(TRACKSIDE_KINDS.length);
    this.serial = 0;
  }

  _slotOf(e) {
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i].src === e) return this.slots[i];
    return null;
  }

  _offer(e, x, y, z) {
    this.serial++;
    if (!e || !e.active || !Number.isFinite(e.x) || !Number.isFinite(e.y) || !Number.isFinite(e.z)) return;
    const kind = KIND_NUMBER.get(e.kind) || 0;
    if (kind === 0) return;
    const own = this._slotOf(e);
    // A shut-off nozzle keeps its voice for a moment: the next spray follows soon
    if (!(e.level > 0.004) && !own) return;
    const d = Math.hypot(e.x - x, e.y - y, e.z - z);
    if (d > REACH_M[kind] * (own ? 1.1 : 1)) return;
    let s = PRIORITY[kind] * Math.sqrt(Math.min(1, REF_M[kind] / Math.max(1, d))) * (0.5 + 0.5 * Math.min(1, num(e.level, 0)));
    if (own && own.kind === kind) s = s * 1.35 + 0.02;
    if (this.n === MAX_PICKS && s <= this.score[MAX_PICKS - 1]) return;
    let i = this.n < MAX_PICKS ? this.n++ : MAX_PICKS - 1;
    for (; i > 0 && this.score[i - 1] < s; i--) {
      this.score[i] = this.score[i - 1]; this.pick[i] = this.pick[i - 1]; this.index[i] = this.index[i - 1]; this.dists[i] = this.dists[i - 1];
    }
    this.score[i] = s; this.pick[i] = e; this.index[i] = this.serial; this.dists[i] = d;
  }

  _walk(list, x, y, z) {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (Array.isArray(e)) this._walk(e, x, y, z); else this._offer(e, x, y, z);
    }
  }

  /** `list`: emitters, or arrays of emitters. (x, y, z) is the ear, `now` a clock in seconds, `people` 0..1 the crowd slider. */
  update(list, x, y, z, now, dt, people = 1) {
    this.n = 0; this.serial = 0;
    if (list) this._walk(list, x, y, z);
    // Best first, within the cap of each kind; everything past the number of voices goes without
    this.used.fill(0);
    let room = this.slots.length;
    for (let i = 0; i < this.n; i++) {
      const kind = KIND_NUMBER.get(this.pick[i].kind);
      if (room <= 0 || this.used[kind] >= CAP[kind]) { this.pick[i] = null; continue; }
      this.used[kind]++; room--;
    }
    for (let j = 0; j < this.slots.length; j++) {
      const s = this.slots[j];
      if (!s.src) continue;
      let kept = -1;
      for (let i = 0; i < this.n; i++) if (this.pick[i] === s.src) { kept = i; break; }
      const jumped = kept >= 0 && Math.hypot(s.src.x - s.x, s.src.z - s.z) > 30; // the pooled record now stands for something else
      if (kept < 0 || jumped || KIND_NUMBER.get(s.src.kind) !== s.kind) {
        s.src = null; s.level = 0; s.freeAt = now + GATE_OUT[s.kind] + 0.06;
        continue;
      }
      this._follow(s, s.src, this.dists[kept], now, dt, people);
      this.pick[kept] = null;
    }
    for (let i = 0; i < this.n; i++) {
      const e = this.pick[i];
      if (!e) continue;
      this.pick[i] = null;
      let slot = null;
      for (let j = 0; j < this.slots.length; j++) if (!this.slots[j].src && now >= this.slots[j].freeAt) { slot = this.slots[j]; break; }
      if (!slot) continue;
      const kind = KIND_NUMBER.get(e.kind);
      slot.src = e; slot.kind = kind; slot.fresh = true; slot.seed = 11 + this.index[i] * 37;
      slot.x = slot.px = e.x; slot.z = slot.pz = e.z; slot.y = e.y;
      slot.dist = this.dists[i]; slot.slope = 0; slot.still = 0; slot.pitch = 1; slot.mode = -1;
      this._follow(slot, e, slot.dist, now, dt, people);
    }
  }

  _follow(s, e, dist, now, dt, people) {
    const step = Math.max(1e-3, dt);
    // Doppler from the change of distance; a camera cut is not motion
    const v = (dist - s.dist) / step;
    if (Math.abs(v) < 130) s.slope += (v - s.slope) * (1 - Math.exp(-step / 0.09));
    s.dist = dist;
    s.pitch = clamp(SOUND_SPEED / (SOUND_SPEED + s.slope), 0.78, 1.28);
    s.cut = clamp(21000 / (1 + dist / 55), 1400, 18000);
    let level = clamp(num(e.level), 0, 1), rate = num(e.rate, 0);
    if (s.kind === K.SIREN) {
      // Two vehicles never carry the same siren; and nobody leaves it howling once they have pulled up
      if (s.mode < 0) {
        s.mode = rate >= 1.5 ? Math.min(3, Math.round(rate)) : 0;
        for (const o of this.slots) if (o !== s && o.src && o.kind === K.SIREN && o.mode === s.mode) s.mode = s.mode === 0 ? 2 : 0;
      }
      rate = s.mode;
      const speed = Math.hypot(e.x - s.px, e.z - s.pz) / step;
      s.still = speed < 2 ? s.still + step : 0;
      if (s.still > 1.6) level = 0;
    }
    // Parked beside a wreck for a minute or two, an idling truck must not fill the whole scene
    if (s.kind === K.DIESEL) level *= 0.5 + 0.5 * clamp((rate - 0.5) / 0.4, 0, 1);
    s.px = e.x; s.pz = e.z;
    s.x = e.x; s.y = e.y; s.z = e.z;
    if (PEOPLE[s.kind]) level *= people * people;
    // Fade in from the edge of its reach instead of switching on
    level *= clamp((REACH_M[s.kind] - dist) / (REACH_M[s.kind] * 0.2), 0, 1);
    s.level = level; s.rate = rate;
  }

  release(now) {
    for (const s of this.slots) if (s.src) { s.src = null; s.level = 0; s.freeAt = now + GATE_OUT[s.kind] + 0.06; }
  }
}

function setNow(param, value) { if (param && Math.abs(param.value - value) > 1e-4 * (1 + Math.abs(value))) param.value = value; }

/**
 * The nodes around the two processors: a panner per voice, a panner per wreck. Built once; panners that have been
 * silent for a while are taken off the graph so they cost nothing. The owner feeds `world` through whatever the
 * listener sits inside.
 */
export class IncidentAudio {
  /** own = where the player's crash goes (stereo), world = everything placed in the scene. */
  constructor(ctx, own, world) {
    this.ctx = ctx;
    this.world = world;
    this.alloc = new VoiceAllocator();
    this.crash = new AudioWorkletNode(ctx, "ar01-crash", {
      numberOfInputs: 0, numberOfOutputs: CRASH_BUSES, outputChannelCount: [2, 1, 1, 1],
    });
    this.crash.connect(own, 0);
    this.trackside = new AudioWorkletNode(ctx, "ar01-trackside", {
      numberOfInputs: 0, numberOfOutputs: TRACKSIDE_VOICES, outputChannelCount: new Array(TRACKSIDE_VOICES).fill(1),
    });
    const p = this.trackside.parameters;
    this.voices = Array.from({ length: TRACKSIDE_VOICES }, (_, v) => {
      const place = this._place(8, 1);
      this.trackside.connect(place.node, v);
      return { ...place, kind: 0, level: p.get(`level${v}`), rate: p.get(`rate${v}`), pitch: p.get(`pitch${v}`), cut: p.get(`cut${v}`) };
    });
    this.wrecks = Array.from({ length: CRASH_BUSES - 1 }, (_, i) => {
      const place = this._place(16, 0.95);
      this.crash.connect(place.node, i + 1);
      return { ...place, x: 0, y: 0, z: 0, until: -1, sev: 0 };
    });
    this.lastNow = 0;
    this.seed = (Math.random() * 0xffff) | 0; // the first crash of a session is not always the same one
  }

  _place(ref, rolloff) {
    const node = this.ctx.createPanner();
    node.panningModel = "HRTF";
    node.distanceModel = "inverse";
    node.refDistance = ref; node.rolloffFactor = rolloff; node.maxDistance = 4000;
    return { node, on: false, offAt: 0, px: node.positionX, py: node.positionY, pz: node.positionZ };
  }

  _attach(o) { if (!o.on) { o.on = true; o.node.connect(this.world); } }
  _detach(o) { if (o.on) { o.on = false; o.node.disconnect(); } }

  _put(o, x, y, z, t, jump) {
    if (o.px) {
      if (jump) {
        o.px.cancelScheduledValues(t); o.py.cancelScheduledValues(t); o.pz.cancelScheduledValues(t);
        o.px.setValueAtTime(x, t); o.py.setValueAtTime(y, t); o.pz.setValueAtTime(z, t);
      } else {
        o.px.setTargetAtTime(x, t, 0.015); o.py.setTargetAtTime(y, t, 0.015); o.pz.setTargetAtTime(z, t, 0.015);
      }
    } else o.node.setPosition(x, y, z);
  }

  /** The player's own crash. `struct` from crashStruct(); severity 0..1.5. */
  hit(struct, sev, speed, pan, cockpit) {
    this._air(cockpit);
    this.crash.port.postMessage({ k: "hit", struct, sev, speed, inside: !!cockpit, bus: 0, pan, delay: 0, seed: this.seed = (this.seed + 1) & 0xffff, at: this.ctx.currentTime });
  }

  /** A longer tail around the player's own car. */
  ownTail(struct, sev, delay) {
    this.crash.port.postMessage({ k: "tail", struct, sev, speed: 0, bus: 0, pan: 0, delay, seed: this.seed = (this.seed + 1) & 0xffff, at: this.ctx.currentTime });
  }

  /** From inside the car the bodywork takes the edge off the top. */
  _air(cockpit) {
    const hz = cockpit ? 8200 : 0;
    if (hz === this.ownAir) return;
    this.ownAir = hz;
    this.crash.port.postMessage({ k: "air", bus: 0, hz });
  }

  /** Something happening at a place in the world: "hit" (a car crashing there), "collapse" or "tail". */
  at(kind, struct, sev, speed, x, y, z, earX, earY, earZ, delay = 0) {
    const t = this.ctx.currentTime, d = Math.hypot(x - earX, y - earY, z - earZ);
    if (d > 900) return;
    // The same wreck keeps its place; otherwise a silent one; otherwise the one with least left to say
    let w = null;
    for (const o of this.wrecks) if (o.until > t && Math.hypot(x - o.x, z - o.z) < 14) { w = o; break; }
    const same = !!w;
    if (!w) for (const o of this.wrecks) if (!w || o.until < w.until) w = o;
    const bus = 1 + this.wrecks.indexOf(w);
    if (!same) { w.x = x; w.y = y; w.z = z; w.sev = 0; }
    w.sev = Math.max(w.sev, sev);
    w.until = Math.max(same ? w.until : 0, t + 1.2 + 4.2 * clamp(sev, 0, 1.2) + d / SOUND_SPEED);
    this._attach(w);
    this._put(w, w.x, w.y, w.z, t, !same);
    const port = this.crash.port;
    port.postMessage({ k: "air", bus, hz: clamp(21000 / (1 + d / 55), 1300, 18000) });
    port.postMessage({ k: kind, struct, sev, speed, bus, pan: 0, delay: delay + Math.min(0.8, d / SOUND_SPEED), seed: this.seed = (this.seed + 1) & 0xffff, at: t });
  }

  /** Once a frame. */
  emitters(list, x, y, z, people) {
    const t = this.ctx.currentTime, dt = clamp(t - this.lastNow, 0, 0.1);
    if (dt <= 0) return;
    this.lastNow = t;
    this.alloc.update(list, x, y, z, t, dt, people);
    for (let i = 0; i < this.voices.length; i++) {
      const s = this.alloc.slots[i], v = this.voices[i];
      if (s.src) {
        if (s.fresh) {
          s.fresh = false;
          v.kind = s.kind;
          v.node.refDistance = REF_M[s.kind];
          this._attach(v);
          this._put(v, s.x, s.y, s.z, t, true);
          v.level.value = s.level; v.rate.value = s.rate; v.pitch.value = s.pitch; v.cut.value = s.cut;
          this.trackside.port.postMessage({ v: i, kind: s.kind, seed: s.seed });
        } else this._put(v, s.x, s.y, s.z, t, false);
        setNow(v.level, s.level); setNow(v.rate, s.rate); setNow(v.pitch, s.pitch); setNow(v.cut, s.cut);
        v.offAt = t + 1.4;
      } else if (v.kind !== 0) {
        v.kind = 0;
        v.level.value = 0;
        this.trackside.port.postMessage({ v: i, kind: 0, seed: 1 });
        v.offAt = t + 1.4;
      } else if (v.on && t > v.offAt) this._detach(v);
    }
    for (let i = 0; i < this.wrecks.length; i++) if (this.wrecks[i].on && t > this.wrecks[i].until + 1.5) this._detach(this.wrecks[i]);
  }

  /** Voices do not hang on when nobody calls emitters() any more. */
  watch(t) { if (this.lastNow > 0 && t - this.lastNow > 0.5) this.emitters(null, 0, 0, 0, 1); }

  /** Reset, replay jump or leaving the race: everything stops within a few hundredths of a second. */
  clear() {
    const t = this.ctx.currentTime;
    this.crash.port.postMessage({ k: "clear" });
    for (const w of this.wrecks) { w.until = Math.min(w.until, t); w.sev = 0; }
    this.alloc.release(t);
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (v.kind === 0) continue;
      v.kind = 0; v.level.value = 0; v.offAt = t + 1.4;
      this.trackside.port.postMessage({ v: i, kind: 0, seed: 1 });
    }
  }
}
