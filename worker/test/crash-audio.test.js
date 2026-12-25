import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CRASH_BUSES, CRASH_STRUCT as S, CrashSynth, crashStruct, TRACKSIDE_KINDS, TRACKSIDE_VOICES, TracksideSynth, VoiceAllocator,
} from "../public/js/crash-audio.js";
import { EngineAudio } from "../public/js/audio.js";

// Crashes, wreckage and the crews beside the track. Nobody can listen in a test, so these measure instead.

const SR = 48000;
const KIND = Object.fromEntries(TRACKSIDE_KINDS.map((k, i) => [k || "off", i]));

/** Render `seconds` of a CrashSynth; `at` = [[second, fn(synth)]...]. Returns the buses [L, R, w1, w2, w3]. */
function crash(seconds, at, { sr = SR, block = 128, synth = new CrashSynth(sr) } = {}) {
  const n = Math.round(seconds * sr), outs = Array.from({ length: CRASH_BUSES + 1 }, () => new Float32Array(n));
  const todo = at.map(([t, fn]) => ({ i: Math.round((t * sr) / 128) * 128, fn }));
  for (let i = 0; i < n; i += block) {
    for (const e of todo) if (e.fn && i >= e.i) { e.fn(synth); e.fn = null; }
    const m = Math.min(block, n - i);
    synth.render(outs.map((o) => o.subarray(i, i + m)), m);
  }
  outs.synth = synth;
  return outs;
}

function voice(kind, seconds, { level = () => 1, rate = () => 1, pitch = 1, cut = 18000, sr = SR, block = 128, seed = 7 } = {}) {
  const s = new TracksideSynth(sr), n = Math.round(seconds * sr), out = new Float32Array(n);
  s.setKind(0, kind, seed);
  for (let i = 0; i < n; i += block) {
    const m = Math.min(block, n - i);
    s.setVoice(0, level(i / sr), rate(i / sr), pitch, cut);
    s.render([out.subarray(i, i + m)], m);
  }
  return out;
}

const slice = (b, a, z, sr = SR) => b.subarray(Math.round(a * sr), Math.round(z * sr));
const rms = (b) => { let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i]; return Math.sqrt(s / b.length); };
const peak = (b) => { let p = 0; for (let i = 0; i < b.length; i++) p = Math.max(p, Math.abs(b[i])); return p; };
const finite = (b) => { for (let i = 0; i < b.length; i++) if (!Number.isFinite(b[i])) return false; return true; };
/** Largest second difference: a click is a corner in the waveform. */
const corner = (b, a, z) => { let m = 0; for (let i = Math.max(2, a); i < z; i++) m = Math.max(m, Math.abs(b[i] - 2 * b[i - 1] + b[i - 2])); return m; };

function goertzel(buf, hz, sr = SR) {
  const w = (2 * Math.PI * hz) / sr, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const s = buf[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (buf.length - 1))) + c * s1 - s2;
    s2 = s1; s1 = s;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / buf.length;
}

/** Share of the energy above `hz` (one-pole split). */
function bright(buf, hz, sr = SR) {
  const k = 1 - Math.exp((-2 * Math.PI * hz) / sr);
  let lp = 0, hi = 0, all = 0;
  for (let i = 0; i < buf.length; i++) { lp += (buf[i] - lp) * k; const h = buf[i] - lp; hi += h * h; all += buf[i] * buf[i]; }
  return hi / (all + 1e-20);
}

/** Seconds from the start of the hit until the level stays below `db` under the loudest 10 ms. */
function lasts(buf, from, db, sr = SR) {
  const h = Math.round(sr * 0.01), e = [];
  for (let i = Math.round(from * sr); i + h <= buf.length; i += h) e.push(rms(buf.subarray(i, i + h)));
  const floor = Math.max(...e) * 10 ** (db / 20);
  let last = 0;
  e.forEach((v, i) => { if (v > floor) last = i; });
  return last * 0.01;
}

/** How strongly single tones stand out between 150 Hz and 3 kHz: ringing metal is high, rubble is low. */
function tonality(buf) {
  const v = [];
  for (let hz = 150; hz < 3000; hz *= 1.02) v.push(goertzel(buf, hz));
  v.sort((a, b) => b - a);
  return v[0] / v[v.length >> 1];
}

describe("crashStruct", () => {
  it("knows every tag of the world's colliders and layout", () => {
    const tags = {
      coach: S.RV, awning: S.TENT, pickup: S.VEHICLE, grill: S.GRILL, prep_table: S.TABLE, serving_table: S.TABLE, cooler: S.TABLE,
      table: S.TABLE, camp_chair: S.TABLE, gazebo: S.TENT, camp_flagpole: S.SIGN, bin: S.TABLE, rope_post: S.SIGN, tent: S.TENT,
      booth: S.BOOTH, food_truck: S.TRUCK, tv_truck: S.TRUCK, restroom: S.RESTROOM, umbrella_table: S.TENT, medical_car: S.VEHICLE,
      ambulance: S.VEHICLE, fire_pickup: S.VEHICLE, course_car: S.VEHICLE, jumbotron: S.TOWER, parked_car: S.VEHICLE, small_tent: S.TENT,
      stand_panel: S.STAND, floodlight: S.TOWER, marshal_post: S.SIGN, flag_pole: S.SIGN, windsock: S.SIGN, foam_board: S.FOAM,
      flex_bollard: S.PLASTIC, pit_bollard: S.PLASTIC, moped: S.VEHICLE, bike: S.SIGN, telly: S.PLASTIC, planter: S.TABLE,
      tyres: S.TYRES, hammock: S.SIGN, log: S.TREE, paddling_pool: S.TENT, firebowl: S.GRILL,
    };
    for (const [tag, want] of Object.entries(tags)) expect(crashStruct(tag, 0), tag).toBe(want);
  });

  it("falls back to the material when there is no tag", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((m) => crashStruct(null, m)))
      .toEqual([S.TYRES, S.RAIL, S.CONCRETE, S.TREE, S.ROCK, S.FOAM, S.PLASTIC]);
    expect(crashStruct("no such thing", 1)).toBe(S.RAIL);
    expect(crashStruct(undefined, NaN)).toBe(S.CONCRETE);
  });
});

describe("CrashSynth", () => {
  it("is exactly silent at rest and again when a crash is over", () => {
    const o = crash(9, [[0.5, (s) => s.hit(S.RAIL, 1.2, 50, 0, 0)]]);
    expect(peak(slice(o[0], 0, 0.49))).toBe(0);
    expect(peak(slice(o[0], 0.5, 1))).toBeGreaterThan(0.5);
    expect(peak(slice(o[0], 8, 9))).toBe(0);
    expect(o.synth.asleep).toBe(true);
    expect([o.synth.pLive, o.synth.bLive, o.synth.lLive]).toEqual([0, 0, 0]);
  });

  it("stays finite and inside full scale for everything one can hit, at any strength", () => {
    for (const struct of Object.values(S)) {
      for (const sev of [0.05, 0.5, 1.5]) {
        const o = crash(0.7, [[0, (s) => { s.hit(struct, sev, 60, 0, 0.4); s.collapse(struct, sev, 1); }]]);
        for (const b of o) { expect(finite(b)).toBe(true); expect(peak(b)).toBeLessThanOrEqual(1); }
        expect(peak(o[0]), `struct ${struct} sev ${sev}`).toBeGreaterThan(0.02);
        expect(peak(o[2]), `struct ${struct} sev ${sev}`).toBeGreaterThan(sev > 0.1 ? 0.01 : 0);
      }
    }
    const junk = crash(0.3, [[0, (s) => { s.hit(NaN, NaN, NaN, 0, NaN); s.hit(S.RV, Infinity, -5, 0, NaN); s.tail(NaN); s.collapse(S.RV, -1); }]]);
    for (const b of junk) expect(finite(b)).toBe(true);
  });

  it("does not depend on the size of the blocks it is asked for", () => {
    const at = [[0, (s) => s.hit(S.RV, 1.1, 40, 0, 0.2)], [0.4 - (0.4 % (128 / SR)), (s) => s.collapse(S.STAND, 1, 2)]];
    const a = crash(1.2, at, { block: 128 }), b = crash(1.2, at, { block: 32 });
    for (let c = 0; c < a.length; c++) expect(a[c]).toEqual(b[c]);
  });

  it("starts hard: the loudest instant comes within 60 ms and stands far above the tail", () => {
    const o = crash(5, [[0.1, (s) => s.hit(S.CONCRETE, 1.2, 50, 0, 0)]])[0];
    const from = Math.floor((0.1 * SR) / 128) * 128;
    let rise = 0;
    while (Math.abs(o[from + rise]) < 0.5) rise++;
    expect(rise / SR).toBeLessThan(0.004);
    expect(rms(slice(o, 0.1, 0.16))).toBeGreaterThan(8 * rms(slice(o, 1.1, 3)));
    const db = 20 * Math.log10(peak(o) / rms(slice(o, 0.1, 5)));
    expect(db).toBeGreaterThan(12); // the reference recording has 16
    expect(db).toBeLessThan(24);
  });

  it("gets another character, not only more level, as crashes get worse", () => {
    const [tap, mid, big] = [0.18, 0.6, 1.2].map((sev) => crash(6, [[0, (s) => s.hit(S.CONCRETE, sev, sev < 0.3 ? 8 : 40, 0, 0)]])[0]); // (a tap at speed also brushes along)
    expect(lasts(tap, 0, -40)).toBeLessThan(0.8); // a knock, its rattle and what the wall throws back
    expect(lasts(mid, 0, -40)).toBeGreaterThan(0.5);
    expect(lasts(big, 0, -40)).toBeGreaterThan(2);   // two to four seconds of things settling
    expect(lasts(big, 0, -40)).toBeLessThan(4.6);
    // The crush after the first blow: nothing after a tap, a long grind after a big one
    const crush = (b) => rms(slice(b, 0.08, 0.3)) / rms(slice(b, 0, 0.05));
    expect(crush(tap)).toBeLessThan(0.2);
    expect(crush(big)).toBeGreaterThan(3 * crush(tap));
    // and a deeper body under it
    const deep = (b) => (goertzel(slice(b, 0, 0.35), 45) + goertzel(slice(b, 0, 0.35), 60)) / rms(slice(b, 0, 0.05));
    expect(deep(big)).toBeGreaterThan(1.5 * deep(tap));
  });

  it("has the body of a real crash: full level for a tenth of a second, every octave in it, nothing that whistles", () => {
    // measured from nine recordings (crash-shapes.js): 100 to 150 ms after the contact they have lost 1 to 7 dB, after 0.6 s 12 to 26
    const level = (b, from, to) => 20 * Math.log10(rms(slice(b, from, to)));
    for (const [struct, sev] of [[S.CONCRETE, 1.2], [S.RAIL, 1], [S.CAR, 0.9], [S.TYRES, 1]]) {
      for (let seed = 1; seed < 4; seed++) {
        const o = crash(1.4, [[0, (s) => s.hit(struct, sev, 50, 0, 0, 0, seed)]])[0], top = level(o, 0.01, 0.1);
        expect(level(o, 0.1, 0.15) - top, `struct ${struct}`).toBeGreaterThan(-9);
        expect(level(o, 0.55, 0.7) - top, `struct ${struct}`).toBeLessThan(-6);
        const b = slice(o, 0, 0.17), all = rms(b) ** 2;
        const parts = [[0, 180], [180, 700], [700, 2800]].map(([lo, hi]) => (lo ? bright(b, lo) : 1) - bright(b, hi)); // shares of the power
        for (const p of parts) expect(p, `struct ${struct} ${parts}`).toBeGreaterThan(0.04);
        expect(all).toBeGreaterThan(0);
        expect(tonality(slice(o, 0.12, 0.7)), `struct ${struct}`).toBeLessThan(12);
      }
    }
  });

  it("is a blow in the bones from inside the car", () => {
    const of = (inside) => crash(0.4, [[0, (s) => s.hit(S.CONCRETE, 1.1, 50, 0, 0, 0, 5, inside)]])[0];
    expect(bright(of(true), 1500)).toBeLessThan(0.7 * bright(of(false), 1500));
  });

  it("sounds like what was hit", () => {
    const of = (struct, sev = 1) => crash(3, [[0, (s) => s.hit(struct, sev, 40, 0, 0)]])[0];
    const rail = slice(of(S.RAIL), 0.12, 0.7), wall = slice(of(S.CONCRETE), 0.12, 0.7);
    expect(tonality(rail)).toBeLessThan(9); // but a rail is bolted down: it does not chime (it did, at 20 and more)
    // On its own bus the struck thing speaks without the car: cloth is light, a stand is heavy, glass is bright
    const own = (struct) => crash(3, [[0, (s) => s.collapse(struct, 1, 1)]])[2];
    const low = (b) => 1 - bright(slice(b, 0, 1), 160);
    expect(low(own(S.STAND))).toBeGreaterThan(1.4 * low(own(S.TENT)));
    expect(bright(slice(own(S.RV), 0.3, 1.3), 3000)).toBeGreaterThan(1.5 * bright(slice(own(S.TYRES), 0.3, 1.3), 3000));
    expect(rms(own(S.TENT))).toBeLessThan(rms(own(S.STAND)));
    // A foam board is a pop at any speed
    expect(lasts(of(S.FOAM, 1.3), 0, -30)).toBeLessThan(1);
  });

  it("never repeats itself, and one long accident does not start over at each contact", () => {
    const s = new CrashSynth(SR);
    const a = crash(0.4, [[0, (x) => x.hit(S.RAIL, 0.9, 40, 0, 0)]], { synth: s })[0];
    crash(8, [], { synth: s });
    const b = crash(0.4, [[0, (x) => x.hit(S.RAIL, 0.9, 40, 0, 0)]], { synth: s })[0];
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
    expect(Math.abs(ab) / Math.sqrt(aa * bb)).toBeLessThan(0.6);
    expect(Math.abs(20 * Math.log10(Math.sqrt(bb / aa)))).toBeLessThan(4); // but it is as loud
    const one = crash(3, [[0, (x) => x.hit(S.RAIL, 1, 40, 0, 0)]])[0];
    const many = crash(3, [0, 0.05, 0.1, 0.15, 0.2, 0.25].map((t) => [t, (x) => x.hit(S.RAIL, 1, 40, 0, 0)]))[0];
    expect(rms(many)).toBeLessThan(2.2 * rms(one));
  });

  it("puts wrecks elsewhere on their own buses, after the time the sound takes to arrive", () => {
    const o = crash(2, [[0, (s) => s.collapse(S.TENT, 1, 2, 0, 0.5)]]);
    expect(peak(o[0]) + peak(o[1]) + peak(o[2]) + peak(o[4])).toBe(0);
    expect(peak(slice(o[3], 0, 0.49))).toBe(0);
    expect(peak(slice(o[3], 0.49, 1))).toBeGreaterThan(0.05);
  });

  it("fades out within 20 ms on a reset and is ready for the next crash", () => {
    const s = new CrashSynth(SR), t = 0.25;
    const o = crash(1, [[0, (x) => x.hit(S.RV, 1.2, 40, 0, 0)], [t, (x) => x.release()]], { synth: s })[0];
    const i = Math.round((t * SR) / 128) * 128;
    expect(corner(o, i, i + 960)).toBeLessThan(1.2 * corner(o, i - 4800, i));
    expect(peak(o.subarray(i + 960))).toBe(0);
    expect(s.asleep).toBe(true);
    expect(peak(crash(0.2, [[0, (x) => x.hit(S.RV, 1.2, 40, 0, 0)]], { synth: s })[0])).toBeGreaterThan(0.5);
  });

  it("is as loud at every sample rate", () => {
    const level = [32000, 44100, 48000, 96000].map((sr) => rms(slice(crash(1, [[0, (s) => s.hit(S.CONCRETE, 1, 40, 0, 0)]], { sr })[0], 0, 0.5, sr)));
    expect(Math.max(...level) / Math.min(...level)).toBeLessThan(1.35);
  });
});

describe("TracksideSynth", () => {
  it("plays every kind when its level opens and is exactly silent when it is closed", () => {
    for (let k = 1; k < TRACKSIDE_KINDS.length; k++) {
      const o = voice(k, 3, { level: (t) => (t > 0.5 && t < 1.9 ? 1 : 0) });
      expect(finite(o)).toBe(true);
      expect(peak(slice(o, 0, 0.49)), TRACKSIDE_KINDS[k]).toBe(0);
      const loud = 20 * Math.log10(rms(slice(o, 0.8, 1.9)));
      expect(loud, TRACKSIDE_KINDS[k]).toBeGreaterThan(-26);
      expect(loud, TRACKSIDE_KINDS[k]).toBeLessThan(-9);
      expect(peak(o)).toBeLessThanOrEqual(1);
      expect(peak(slice(o, 2.75, 3)), TRACKSIDE_KINDS[k]).toBe(0);
    }
  });

  it("opens, closes and changes jobs without a click", () => {
    for (const k of [KIND.siren, KIND.diesel, KIND.crane, KIND.beeper, KIND.radio, KIND.extinguisher]) {
      const o = voice(k, 3, { level: (t) => (t > 0.2 && t < 2.013 ? 1 : 0), rate: () => 0.6 });
      const steady = corner(o, SR, 2 * SR);
      expect(corner(o, 0, SR * 0.5), TRACKSIDE_KINDS[k]).toBeLessThan(1.35 * steady);
      expect(corner(o, 2 * SR, 3 * SR), TRACKSIDE_KINDS[k]).toBeLessThan(1.35 * steady);
    }
    const s = new TracksideSynth(SR), n = 1.5 * SR, o = new Float32Array(n);
    s.setKind(0, KIND.siren, 3);
    for (let i = 0; i < n; i += 128) {
      if (i === 384 * 128) s.setKind(0, KIND.diesel, 4);
      s.setVoice(0, 1, 0, 1, 18000);
      s.render([o.subarray(i, Math.min(n, i + 128))], Math.min(128, n - i));
    }
    expect(corner(o, 384 * 128, n)).toBeLessThan(corner(o, 0.3 * SR, 384 * 128));
  });

  it("gives the two sirens their own tune, and moves them with the Doppler shift", () => {
    const hilo = voice(KIND.siren, 2.4, { rate: () => 1 });
    // 420 and 560 Hz by turns, each vehicle a few percent off
    const best = (b, lo, hi) => { let v = 0, f = 0; for (let hz = lo; hz <= hi; hz += 2) { const g = goertzel(b, hz); if (g > v) { v = g; f = hz; } } return f; };
    const low = best(slice(hilo, 0.1, 0.5), 380, 640), high = best(slice(hilo, 0.65, 1.05), 380, 640);
    expect(low).toBeGreaterThan(400); expect(low).toBeLessThan(440);
    expect(high / low).toBeCloseTo(560 / 420, 1);
    expect(best(slice(hilo, 1.2, 1.6), 380, 640)).toBeCloseTo(low, -1);
    const closing = voice(KIND.siren, 0.6, { rate: () => 1, pitch: 1.13 });
    expect(best(slice(closing, 0.1, 0.5), 380, 640) / low).toBeCloseTo(1.13, 1);
    const wail = voice(KIND.siren, 3, { rate: () => 2 });
    const start = best(slice(wail, 0.05, 0.25), 500, 950), top = best(slice(wail, 1.1, 1.3), 950, 1600), end = best(slice(wail, 2.75, 2.95), 500, 950);
    expect(top).toBeGreaterThan(1.7 * start);
    expect(end).toBeLessThan(0.6 * top);
  });

  it("revs a diesel with the inertia of a flywheel", () => {
    const o = voice(KIND.diesel, 6, { rate: (t) => (t < 2 ? 0.5 : 1.1) });
    const fires = (b) => { // firing rate from the envelope of the exhaust
      let v = 0, f = 0;
      for (let hz = 18; hz < 100; hz += 0.5) { const g = goertzel(b, hz); if (g > v) { v = g; f = hz; } }
      return f;
    };
    const idle = fires(slice(o, 0.8, 1.9)), revs = fires(slice(o, 4.6, 5.9));
    expect(idle).toBeGreaterThan(24); expect(idle).toBeLessThan(56); // 27 Hz firing or its first overtone
    expect(revs).toBeGreaterThan(74); expect(revs).toBeLessThan(92); // 84 Hz at 2530 rpm
    expect(rms(slice(o, 4.6, 5.9))).toBeGreaterThan(1.15 * rms(slice(o, 0.8, 1.9)));
  });

  it("beeps half a second on and half off", () => {
    const o = voice(KIND.beeper, 3.2);
    for (const t of [0, 1, 2]) {
      expect(rms(slice(o, t + 0.1, t + 0.45))).toBeGreaterThan(0.1);
      expect(peak(slice(o, t + 0.56, t + 0.95))).toBeLessThan(1e-3);
    }
  });

  it("hisses with each spray of an extinguisher, open within 40 ms", () => {
    const o = voice(KIND.extinguisher, 3, { level: (t) => ((t > 0.5 && t < 1.2) || (t > 1.8 && t < 2.4) ? 1 : 0) });
    for (const t of [0.5, 1.8]) expect(rms(slice(o, t + 0.04, t + 0.1))).toBeGreaterThan(0.6 * rms(slice(o, t + 0.2, t + 0.5)));
    expect(peak(slice(o, 1.4, 1.79))).toBeLessThan(1e-3);
    expect(bright(slice(o, 0.6, 1.1), 1800)).toBeGreaterThan(0.6);
  });

  it("makes a small fire small: softer, and with fewer cracks", () => {
    const big = voice(KIND.fire, 4), small = voice(KIND.fire, 4, { level: () => 0.2 });
    expect(rms(slice(small, 1, 4))).toBeLessThan(0.6 * rms(slice(big, 1, 4)));
  });

  it("does not depend on the block size, and is as loud at every sample rate", () => {
    for (let k = 1; k < TRACKSIDE_KINDS.length; k++) {
      const a = voice(k, 0.6, { block: 128 }), b = voice(k, 0.6, { block: 32 });
      expect(a, TRACKSIDE_KINDS[k]).toEqual(b);
      const level = [44100, 48000, 96000].map((sr) => rms(slice(voice(k, 2.5, { sr }), 0.5, 2.5, sr)));
      expect(Math.max(...level) / Math.min(...level), TRACKSIDE_KINDS[k]).toBeLessThan(1.5);
    }
  });

  it("keeps voices apart: one closing or opening does not touch another", () => {
    const run = (extra) => {
      const s = new TracksideSynth(SR), out = Array.from({ length: TRACKSIDE_VOICES }, () => new Float32Array(SR));
      s.setKind(2, KIND.siren, 9);
      if (extra) { s.setKind(0, KIND.beeper, 1); s.setKind(7, KIND.extinguisher, 2); }
      for (let i = 0; i < SR; i += 128) {
        const m = Math.min(128, SR - i);
        s.setVoice(2, 1, 2, 1, 18000);
        if (extra) { s.setVoice(0, i < 24000 ? 1 : 0, 1, 1, 18000); s.setVoice(7, 1, 1, 1, 18000); }
        s.render(out.map((o) => o.subarray(i, i + m)), m);
      }
      return out;
    };
    const alone = run(false), busy = run(true);
    expect(busy[2]).toEqual(alone[2]);
    expect(rms(busy[0])).toBeGreaterThan(0.05); expect(rms(busy[7])).toBeGreaterThan(0.05);
    for (const v of [1, 3, 4, 5, 6]) expect(peak(busy[v])).toBe(0);
  });
});

describe("a voice that carried another sound before", () => {
  // The radio writes a random tune, so it is left out as the second sound
  const kinds = TRACKSIDE_KINDS.map((k, i) => i).filter((i) => i > 0);
  const listen = (s, seconds) => {
    const n = Math.round(seconds * SR), out = new Float32Array(n);
    for (let i = 0; i < n; i += 128) {
      const m = Math.min(128, n - i);
      s.setVoice(0, 1, 1, 1, 18000);
      s.render([out.subarray(i, i + m)], m);
    }
    return out;
  };
  it.each(kinds.filter((k) => k !== KIND.radio).map((k) => [TRACKSIDE_KINDS[k], k]))("%s sounds as it does on a fresh one", (_, second) => {
    const fresh = new TracksideSynth(SR);
    fresh.setKind(0, second, 7);
    const want = listen(fresh, 2.5);
    for (const first of kinds) {
      if (first === second) continue;
      const s = new TracksideSynth(SR);
      s.setKind(0, first, 7); listen(s, 1.5);
      s.setKind(0, second, 7);
      const got = listen(s, 3.1).subarray(Math.round(0.6 * SR)); // the old sound closes first, within 0.5 s
      expect(20 * Math.log10(rms(got) / rms(want)), `${TRACKSIDE_KINDS[first]} before it`).toBeLessThan(2.5);
      expect(peak(got)).toBeLessThan(peak(want) * 1.35);
    }
  });
});

describe("a reset just as the last crash dies away", () => {
  it("leaves the next crash at full strength", () => {
    const step = (s) => { const o = Array.from({ length: CRASH_BUSES + 1 }, () => new Float32Array(128)); s.render(o, 128); return o[0]; };
    const second = (s) => { s.hit(S.RAIL, 1.2, 40, 0, 0); let e = 0; for (let i = 0; i < 190; i++) e += rms(step(s)) ** 2; return Math.sqrt(e / 190); };
    const quiet = new CrashSynth(SR); // how many blocks a light knock lasts until nothing is left in the filters
    quiet.hit(S.RAIL, 0.3, 8, 0, 0);
    let last = 0; while (!quiet.asleep && last < 4000) { step(quiet); last++; }
    expect(last).toBeLessThan(4000);
    const want = second(quiet);
    for (let k = Math.max(1, last - 12); k <= last + 2; k++) {
      const s = new CrashSynth(SR);
      s.hit(S.RAIL, 0.3, 8, 0, 0);
      for (let i = 0; i < k; i++) step(s);
      s.release();
      for (let i = 0; i < 12; i++) step(s);
      expect(s.fading, `released after block ${k} of ${last}`).toBe(false);
      expect(20 * Math.log10(second(s) / want)).toBeGreaterThan(-1.5);
    }
  });
});

describe("VoiceAllocator", () => {
  const em = (kind, x, over = {}) => ({ active: true, kind, x, y: 0, z: 0, level: 1, rate: 1, ...over });
  const run = (a, list, seconds, { t0 = 0, move = null, ear = [0, 0, 0] } = {}) => {
    for (let i = 1; i <= seconds * 60; i++) { move?.(i / 60); a.update(list, ...ear, t0 + i / 60, 1 / 60); }
  };
  const playing = (a) => a.slots.filter((s) => s.src).map((s) => TRACKSIDE_KINDS[s.kind]).sort();

  it("takes nested lists, skips what is off or nonsense, and never exceeds the cap of a kind", () => {
    const a = new VoiceAllocator();
    run(a, [[em("fire", 5), em("diesel", 5, { active: false }), em("kazoo", 1), em("diesel", NaN), null], [[em("crane", 9)]],
      Array.from({ length: 9 }, (_, i) => em("diesel", 10 + i))], 0.2);
    expect(playing(a)).toEqual(["crane", "diesel", "diesel", "diesel", "fire"]);
    run(a, null, 0.1, { t0: 1 });
    expect(playing(a)).toEqual([]);
  });

  it("gives the voices to what matters most and does not flicker between equals", () => {
    const a = new VoiceAllocator(2);
    const near = em("fire", 20), grill = em("grill", 4), diesel = em("diesel", 30), list = [grill, diesel, near];
    run(a, list, 0.5);
    expect(playing(a)).toEqual(["diesel", "fire"]);
    const b = new VoiceAllocator(1), one = em("diesel", 20), two = em("diesel", 20.5);
    let changes = 0, last = null;
    run(b, [one, two], 3, { move: (t) => { one.x = 20 + Math.sin(t * 9); if (b.slots[0].src !== last) { last = b.slots[0].src; changes++; } } });
    expect(changes).toBeLessThanOrEqual(2);
  });

  it("hands a voice on only after the old sound has closed", () => {
    const a = new VoiceAllocator(1), siren = em("siren", 40, { z: 0 }), fire = em("fire", 5);
    run(a, [siren], 0.2, { move: (t) => { siren.x = 40 - t * 20; } });
    expect(playing(a)).toEqual(["siren"]);
    siren.active = false;
    a.update([siren, fire], 0, 0, 0, 0.21, 0.01);
    expect(playing(a)).toEqual([]);
    run(a, [siren, fire], 0.4, { t0: 0.21 });
    expect(playing(a)).toEqual(["fire"]);
  });

  it("never lets two vehicles carry the same siren, and quiets one that has parked", () => {
    const a = new VoiceAllocator(), p = em("siren", 100), q = em("siren", 120);
    run(a, [p, q], 1, { move: () => { p.x -= 0.4; q.x -= 0.4; } });
    const s = a.slots.filter((o) => o.src);
    expect(new Set(s.map((o) => o.rate)).size).toBe(2);
    expect(s.every((o) => o.level > 0.9)).toBe(true);
    run(a, [p, q], 2, { t0: 1, move: () => { q.x -= 0.4; } });
    expect(a.slots.find((o) => o.src === p).level).toBe(0);
    expect(a.slots.find((o) => o.src === q).level).toBeGreaterThan(0.9);
  });

  it("raises the pitch of what comes closer, drops it afterwards, and ignores a camera cut", () => {
    const a = new VoiceAllocator(), car = em("diesel", -100, { z: 4 });
    run(a, [car], 1.5, { move: () => { car.x += 0.5; } }); // 30 m/s towards the ear
    expect(a.slots[0].pitch).toBeCloseTo(343 / (343 - 30), 2);
    run(a, [car], 4, { t0: 1.5, move: () => { car.x += 0.5; } });
    expect(a.slots[0].pitch).toBeCloseTo(343 / (343 + 30), 2);
    const before = a.slots[0].pitch;
    a.update([car], 90, 0, 0, 5.52, 1 / 60);
    expect(Math.abs(a.slots[0].pitch - before)).toBeLessThan(0.02);
  });

  it("lets a parked truck idle in the background", () => {
    const a = new VoiceAllocator(), truck = em("diesel", 8, { rate: 0.5 });
    run(a, [truck], 0.5);
    expect(a.slots[0].level).toBeCloseTo(0.5, 2);
    truck.rate = 1;
    run(a, [truck], 0.1, { t0: 0.5 });
    expect(a.slots[0].level).toBeCloseTo(1, 2);
  });

  it("dulls what is far away and leaves people's sounds to the crowd slider", () => {
    const a = new VoiceAllocator(), far = em("diesel", 200), clap = em("applause_driver", 10);
    for (let i = 1; i < 30; i++) a.update([far, clap], 0, 0, 0, i / 60, 1 / 60, 0.5);
    const s = (e) => a.slots.find((o) => o.src === e);
    expect(s(far).cut).toBeLessThan(6000);
    expect(s(clap).cut).toBeGreaterThan(15000);
    expect(s(clap).level).toBeCloseTo(0.25, 2);
  });
});

// ---------------------------------------------------------------- wiring

class Param {
  value = 0;
  cancelScheduledValues() {}
  setValueAtTime(v) { expect(Number.isFinite(v)).toBe(true); this.value = v; }
  setTargetAtTime(v) { this.setValueAtTime(v); }
  linearRampToValueAtTime(v) { this.setValueAtTime(v); }
  exponentialRampToValueAtTime(v) { this.setValueAtTime(v); }
}
let made = 0;
function node() {
  made++;
  return {
    outs: 0, connect(t) { this.outs++; return t; }, disconnect() { this.outs = 0; }, start() {}, stop() {},
    frequency: new Param(), gain: new Param(), Q: new Param(), pan: new Param(), playbackRate: new Param(), delayTime: new Param(),
    positionX: new Param(), positionY: new Param(), positionZ: new Param(),
  };
}
class Context {
  currentTime = 1; sampleRate = SR; state = "running"; destination = node();
  audioWorklet = { addModule: vi.fn(async () => {}) };
  createBuffer = (_, n) => ({ getChannelData: () => new Float32Array(n) });
  createDynamicsCompressor = () => ({ ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} });
  resume = vi.fn(async () => {});
}
for (const k of ["BufferSource", "Gain", "WaveShaper", "BiquadFilter", "Oscillator", "StereoPanner", "Delay", "Panner"]) Context.prototype["create" + k] = node;

async function engine({ worklet = true } = {}) {
  const posts = {};
  vi.stubGlobal("AudioWorkletNode", class {
    constructor(_, name) {
      const log = posts[name] = [];
      this.port = { postMessage: (m) => log.push(m) };
      const map = new Map();
      this.parameters = { get: (k) => { if (!map.has(k)) map.set(k, new Param()); return map.get(k); } };
    }
    connect(t) { return t; }
    disconnect() {}
  });
  vi.stubGlobal("AudioContext", Context);
  const audio = new EngineAudio();
  if (!worklet) vi.stubGlobal("AudioContext", class extends Context { audioWorklet = undefined; });
  audio.start();
  await audio.ready;
  audio.setListenerPose(0, 1, 0, 0, 0, -1);
  return { audio, posts, crash: posts["ar01-crash"], crews: posts["ar01-trackside"] };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("EngineAudio incidents", () => {
  it("sends the player's own crash to the crash synth, by tag when there is one", async () => {
    const { audio, crash: log } = await engine();
    audio.impact(1, 1, 50, 0.4, "coach");
    const hit = log.filter((m) => m.k === "hit");
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ struct: S.RV, bus: 0, pan: 0.4, at: 1 });
    expect(hit[0].sev).toBeGreaterThan(1);
    audio.impact(1, 1, 50, 0.4, "coach"); // within 35 ms
    expect(log.filter((m) => m.k === "hit")).toHaveLength(1);
    audio.ctx.currentTime = 2;
    audio.impact(0.3, 1);
    expect(log.at(-1)).toMatchObject({ k: "hit", struct: S.RAIL });
  });

  it("places wrecks, keeps one place on one bus, and lets distant ones arrive late and dull", async () => {
    const { audio, crash: log } = await engine();
    audio.structureCrash("tent", 1, { x: 100, y: 0, z: 0 });
    audio.crashTail(1, [101, 0, 2]);
    audio.worldCrash("armco", 1, { x: -20, y: 0, z: 0 }, 40);
    const ev = log.filter((m) => m.k !== "air");
    expect(ev.map((m) => m.k)).toEqual(["collapse", "tail", "hit"]);
    expect(ev[0].bus).toBe(ev[1].bus);
    expect(ev[2].bus).not.toBe(ev[0].bus);
    expect(ev[0].delay).toBeCloseTo(100 / 343, 1);
    expect(ev[2].delay).toBeCloseTo(20 / 343, 1);
    const air = log.filter((m) => m.k === "air");
    expect(air[0].hz).toBeLessThan(air.at(-1).hz);
    const w = audio.incident.wrecks[ev[0].bus - 1].node;
    expect([w.positionX.value, w.positionZ.value]).toEqual([100, 0]);
    audio.crashTail(1); // no place: around the player
    expect(log.at(-1)).toMatchObject({ k: "tail", bus: 0 });
    for (const bad of [{ x: NaN, y: 0, z: 0 }]) expect(() => audio.structureCrash("tent", 1, bad)).not.toThrow();
    const count = log.length;
    audio.structureCrash("tent", 0, { x: 1, y: 0, z: 0 });
    audio.structureCrash("tent", NaN, { x: 1, y: 0, z: 0 });
    expect(log).toHaveLength(count);
  });

  it("is quieter about a thing the player has just hit himself", async () => {
    const { audio, crash: log } = await engine();
    audio.impact(1, 1, 40, 0, "coach");
    audio.structureCrash("coach", 1, { x: 3, y: 0, z: 0 });
    expect(log.at(-1).sev).toBeCloseTo(0.6, 5);
    audio.ctx.currentTime = 3;
    audio.structureCrash("coach", 1, { x: 3, y: 0, z: 0 });
    expect(log.at(-1).sev).toBeCloseTo(1, 5);
  });

  it("follows pooled emitters without making nodes, and lets go when nobody calls any more", async () => {
    const { audio, crews } = await engine();
    const truck = { active: true, kind: "diesel", x: 10, y: 0, z: 0, level: 1, rate: 1 };
    const pool = [[truck, { active: false, kind: "fire", x: 0, y: 0, z: 0, level: 0, rate: 0 }]];
    audio.setWorldEmitters(pool);
    audio.ctx.currentTime += 1 / 60;
    audio.setWorldEmitters(pool);
    expect(crews).toHaveLength(1);
    expect(crews[0]).toMatchObject({ v: 0, kind: KIND.diesel });
    const v = audio.incident.voices[0];
    expect(v.level.value).toBe(1); expect(v.node.outs).toBe(1);
    const before = made;
    for (let i = 0; i < 300; i++) {
      truck.x += 0.2; truck.active = i % 100 < 60;
      audio.ctx.currentTime += 1 / 60;
      audio.setWorldEmitters(pool);
    }
    expect(made).toBe(before);
    expect(v.node.positionX.value).toBeGreaterThan(20);
    truck.active = true;
    for (let i = 0; i < 60; i++) { audio.ctx.currentTime += 1 / 60; audio.setWorldEmitters(pool); }
    expect(audio.incident.voices.some((o) => o.kind !== 0)).toBe(true);
    audio.ctx.currentTime += 1;
    audio.incident.watch(audio.ctx.currentTime);
    expect(audio.incident.voices.every((o) => o.kind === 0)).toBe(true);
    for (let i = 0; i < 200; i++) { audio.ctx.currentTime += 1 / 60; audio.setWorldEmitters(null); }
    expect(audio.incident.voices.every((o) => o.node.outs === 0)).toBe(true); // silent panners cost nothing
  });

  it("lets a wreck settle while the car stands still, and stops everything on a restart", async () => {
    const { audio, crash: log } = await engine();
    const wheels = [0, 1, 2, 3].map(() => ({ compression: 0.05, slipRatio: 0, slipAngle: 0 }));
    const sim = { rpm: () => 900, gear: () => 1 };
    audio.update({ wheels, tick: 100, speed: 0 }, 0, sim, 16, true);
    audio.impact(1, 2, 40);
    log.length = 0;
    audio.update({ wheels, tick: 110, speed: 0 }, 0, sim, 16, true);
    expect(log.filter((m) => m.k === "clear")).toHaveLength(0);
    audio.update({ wheels, tick: 5, speed: 0 }, 0, sim, 16, false);
    expect(log.filter((m) => m.k === "clear")).toHaveLength(1);
  });

  it("still plays an impact, and nothing worse, where there are no worklets", async () => {
    const { audio } = await engine({ worklet: false });
    expect(audio.incident).toBe(null);
    const before = made;
    audio.structureCrash("coach", 1, { x: 5, y: 0, z: 0 });
    expect(made).toBeGreaterThan(before);
    expect(() => { audio.setWorldEmitters([]); audio.crashTail(1); audio.worldCrash("car", 1, null); audio.setCrowdZones(null); audio.crowdIncident(3); audio.crowdRelief(); }).not.toThrow();
  });
});
