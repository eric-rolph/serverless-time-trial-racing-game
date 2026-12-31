/**
 * The other cars, made from the player's own engine model.
 *
 * One file, three places: the page (RivalField), a worker that renders the engine loops once, and an audio worklet
 * that plays every car in one node. Nothing is downloaded; the loops stay in memory (about 4 MB).
 *
 * A loop holds a whole number of engine cycles, evenly spaced in crank angle, so neighbouring engine speeds can be
 * crossfaded at the same crank angle without beating. Direction is a small head model (delay between the ears, shadow
 * of the head), which needs no panner nodes and no automation: one message a frame carries the whole field.
 */

import { Breeze, roadBounce, cycleHz } from "./sound-math.js";
import { soundRpm } from "./sound-rpm.js";
export { cycleHz };

/** How far other cars can be heard, in metres: one constant for the race, the replay and the sound. */
export const RIVAL_HEAR_M = 350;
/** Beyond this the cars melt into one distant field. */
export const RIVAL_PACK_M = 150;
export const RIVAL_NEAR_M = 7;

export const LOOP_RATE = 48000;
// Bake steady loads just below the cut. Higher live speeds keep advancing the
// crank at their own rate, using the top loop for its tone.
export const LOOP_RPM = Object.freeze([900, 1900, 2900, 3900, 4700, 5400, 6000, 6600, 7000, 7400].map(soundRpm));
const LOOP_REDLINE = soundRpm(7500);
export const MAX_CARS = 10;
const LOOP_SEC = 0.9;
const LOADS = Object.freeze([1, 0]);

const FIELDS = Object.freeze(["on", "rpm", "pitch", "load", "gain", "cut", "near", "az", "air", "airHz", "screech",
  "screechHz", "spray", "tilt", "shift", "pop", "popLevel", "start", "bounce"]);
const NF = FIELDS.length;
const F = Object.freeze(Object.fromEntries(FIELDS.map((k, i) => [k, i])));
export const CAR_FIELDS = F;
export const CAR_STRIDE = NF;

const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const finite = (v, d = 0) => (Number.isFinite(v) ? v : d);
const fade = (x, a, b) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };



/** Level by distance: as in open air, 1/r from 7 m; over the last 100 m it sinks by another 35 dB into nothing. */
export const rivalGain = (dist) => (dist >= RIVAL_HEAR_M ? 0
  : Math.min(1, RIVAL_NEAR_M / Math.hypot(dist, 3)) * Math.exp(-0.0403 * Math.max(0, dist - (RIVAL_HEAR_M - 100))));
/** Air swallows the high notes first: 12 kHz beside the listener, 2.5 kHz at 300 m. */
export const airCutoff = (dist) => clamp(12000 * Math.exp(-Math.max(0, dist - RIVAL_NEAR_M) / 187), 2000, 12000);

function hash(id, fallback = 0) {
  const s = String(id ?? `#${fallback}`);
  let h = 2166136261 >>> 0;
  for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13;
  return h >>> 0;
}

/** Each car has its own tone and starting phase at the same crank speed. */
export function rivalVoiceOf(id, fallback = 0) {
  const h = hash(id, fallback);
  return { tilt: (((h >>> 10) & 1023) / 1023) * 2 - 1, start: (h >>> 20) / 4096 };
}

/** The player's own engine, or the older one where that does not load. */
// The player already loads this file by its versioned worklet address.
// Reuse that response in the loop worker and its main-thread fallback.
// Keep the older motor bundled in case the worklet file is unavailable.
const engineModel = () => import(new URL("./engine-voice.js", import.meta.url).href)
  .then(m => m.EngineVoice).catch(() => import("./combustion.js").then(m => m.Combustion));

// ---------------------------------------------------------------------------------------------------------------------
// Rendering the loops (worker, or the page in small slices when there is no worker)

/**
 * Renders all loops with one engine, stepping through the engine speeds. A generator: every `next()` is well under a
 * millisecond of work. Returns the bank {rate, rpm, cycles, power, coast}.
 */
export function* renderRivalLoops(Engine, rate = LOOP_RATE) {
  const block = 64, pipe = new Float32Array(block), inlet = new Float32Array(block), aux = new Float32Array(block);
  const rpm = new Float32Array(1), load = new Float32Array(1), gear = new Float32Array(1), speed = new Float32Array(1);
  const brake = new Float32Array(1);
  const extras = { gear, speed, redline: [LOOP_REDLINE], engineBrake: brake, deploy:[0], recover:[0] };
  const bank = { rate, rpm: LOOP_RPM.slice(), cycles: [], power: [], coast: [] };
  for (const pedal of LOADS) {
    const engine = new Engine(rate);
    engine.even = true;
    // What stands between the tailpipe and somebody at the side of the track: warmth, bite, no rumble below 40 Hz
    let hp = 0, hpX = 0, body = 0, dull = 0, dark = 0, crank = 0, turns = 0, ringL = 0, ringB = 0;
    const kBody = 1 - Math.exp(-2 * Math.PI * 240 / rate), kDark = 1 - Math.exp(-2 * Math.PI * 8200 / rate), kDull = 1 - Math.exp(-2 * Math.PI * 1000 / rate), kRing = 2 * Math.sin(Math.PI * 600 / rate);
    const step = () => {
      engine.render(pipe, inlet, rpm, load, extras, aux);
      if (engine.crankDeg < crank) turns++;
      crank = engine.crankDeg;
      return turns + crank / 720;
    };
    for (let j = 0; j < LOOP_RPM.length; j++) {
      rpm[0] = LOOP_RPM[j]; load[0] = pedal; brake[0] = pedal ? 0 : 0.35;
      gear[0] = Math.min(6, 1 + Math.floor(j * 0.6)); speed[0] = 6 + j * 7;
      const settle = Math.ceil((j ? 0.28 : 0.5) * rate / block);
      for (let b = 0; b < settle; b++) { step(); if ((b & 7) === 7) yield; }
      const f = cycleHz(LOOP_RPM[j]), cycles = Math.max(8, Math.round(LOOP_SEC * f)), seam = 3;
      const need = Math.ceil((cycles + seam + 3) / f * rate / block) + 2;
      const raw = new Float32Array(need * block), at = new Float64Array(need + 1);
      at[0] = turns + crank / 720;
      for (let b = 0; b < need; b++) {
        at[b + 1] = step();
        for (let i = 0; i < block; i++) {
          const x = Math.tanh(3 * (0.62 * pipe[i] + 0.30 * inlet[i] + 0.035 * aux[i]));
          hp = 0.995 * (hp + x - hpX); hpX = x;
          body += kBody * (hp - body);
          dull += kDull * (hp - dull);
          ringL += kRing * ringB; ringB += kRing * (hp - ringL - 0.9 * ringB); // the pipe rings near 600 Hz, and one loud line alone is a siren
          dark += kDark * (hp - 0.72 * ringB + 1.4 * (hp - dull) + 0.6 * body - dark); // the bite that is heard over the own engine
          raw[b * block + i] = dark;
        }
        if ((b & 7) === 7) yield;
      }
      // Even steps in crank angle, starting on a whole cycle
      const first = Math.ceil(at[0]), size = Math.round(cycles / f * rate), out = new Float32Array(size);
      const lap = Math.round(size * seam / cycles);
      let b = 0;
      const sample = (cyc) => {
        while (b > 0 && at[b] > cyc) b--;
        while (b < need - 1 && at[b + 1] <= cyc) b++;
        const x = (b + (cyc - at[b]) / Math.max(1e-9, at[b + 1] - at[b])) * block, i = Math.min(raw.length - 2, Math.max(0, Math.floor(x)));
        return raw[i] + (raw[i + 1] - raw[i]) * (x - i);
      };
      for (let m = 0; m < size; m++) out[m] = sample(first + m * cycles / size);
      b = need - 1;
      // The end runs into the start without a step, and without a swell: under load both halves are nearly the same
      // wave, off it they are not, so the level of the sum follows from how alike they are
      const tail = new Float32Array(lap);
      let aa = 1e-9, bb = 1e-9, ab = 0;
      for (let m = lap - 1; m >= 0; m--) {
        const x = out[m], y = tail[m] = sample(first + cycles + m * cycles / size);
        aa += x * x; bb += y * y; ab += x * y;
      }
      const alike = clamp(ab / Math.sqrt(aa * bb));
      for (let m = 0; m < lap; m++) {
        const w = m / lap, v = 1 - w;
        out[m] = (out[m] * w + tail[m] * v) / Math.sqrt(w * w + v * v + 2 * w * v * alike);
      }
      let e = 0;
      for (let m = 0; m < size; m++) e += out[m] * out[m];
      const k = 0.25 / Math.max(1e-4, Math.sqrt(e / size));
      // A bank with a different firing rate can beat against the case.
      // Gently level the full-load loop over one complete crank cycle.
      // Wrap the window so it cannot leave a gain step at the join.
      if (pedal) {
        const w = Math.round(size / cycles);
        let q = 0;
        for (let m = 0; m < size + w; m++) {
          q += out[m % size]**2;
          if (m >= w) {
            q -= out[m-w]**2;
            raw[(m-(w>>1))%size] = .5 + .5*Math.sqrt(e*w/size/(q+1e-8));
          }
        }
      }
      for (let m = 0; m < size; m++) out[m] *= pedal ? k*raw[m] : k;
      if (pedal) bank.cycles.push(cycles);
      (pedal ? bank.power : bank.coast).push(out);
      yield;
    }
  }
  return bank;
}

// ---------------------------------------------------------------------------------------------------------------------
// Playing them (audio thread)

const HEAD_S = 0.0875 / 343; // half a head, in seconds of sound
const HEAD_W = 2 * 343 / 0.0875;

/** Delay and shadow of one ear for a source at `angle` from that ear's side (Brown and Duda's sphere). */
function earOf(angle, out, at) {
  const a = Math.abs(angle);
  out[at] = HEAD_S * (a < Math.PI / 2 ? 1 - Math.cos(a) : 1 + a - Math.PI / 2);
  out[at + 1] = 1.05 + 0.95 * Math.cos(Math.min(Math.PI, a * 1.2));
}

class CarVoice {
  constructor(rate) {
    this.rate = rate;
    this.on = false;
    this.cycle = 0;
    this.now = new Float32Array(NF);
    this.want = new Float32Array(NF);
    this.shift = 0; this.shiftSeq = 0; this.relight = 0;
    this.popEnv = 0; this.popSeq = 0; this.popHz = 600;
    this.lp1 = 0; this.lp2 = 0; this.tiltLp = 0;
    this.bpA = 0; this.bpB = 0; this.airA = 0; this.airB = 0; this.popA = 0; this.popB = 0; this.sprLo = 0; this.sprHi = 0;
    this.line = new Float32Array(128); this.w = 0;
    this.road = new Float32Array(256); this.rw = 0; this.roadLp = 0; // the same sound once more, by way of the road
    this.ears = new Float32Array(4); this.ear0 = new Float32Array(4); // [delay, shadow] left, right
    this.shL = 0; this.shR = 0; this.shXL = 0; this.shXR = 0;
  }

  begin(src, o) {
    this.now.set(src.subarray(o, o + NF)); this.want.set(this.now);
    this.now[F.gain] = 0; this.now[F.air] = 0; this.now[F.spray] = 0; this.now[F.screech] = 0;
    this.cycle = this.now[F.start] * 97; this.shiftSeq = this.want[F.shift]; this.popSeq = this.want[F.pop];
    this.shift = this.popEnv = this.relight = 0;
    this.line.fill(0); this.road.fill(0); this.roadLp = 0;
    this.lp1 = this.lp2 = this.tiltLp = this.bpA = this.bpB = this.airA = this.airB = this.popA = this.popB = this.sprLo = this.sprHi = 0;
    this.shL = this.shR = this.shXL = this.shXR = 0;
    this.on = true;
    this.placeEars(this.now[F.az], false);
    this.ear0.set(this.ears);
  }

  placeEars(az, flat) {
    if (flat) { // loudspeakers: level only, a delay would colour the sound
      const p = (Math.sin(az) * 0.8 + 1) * Math.PI / 4;
      this.ears[0] = this.ears[2] = 0; this.ears[1] = Math.cos(p) * 1.42; this.ears[3] = Math.sin(p) * 1.42;
      return;
    }
    let l = az + Math.PI / 2, r = az - Math.PI / 2;
    if (l > Math.PI) l -= 2 * Math.PI;
    if (r < -Math.PI) r += 2 * Math.PI;
    earOf(l, this.ears, 0); earOf(r, this.ears, 2);
  }
}

/** All cars of a race in one stereo signal. Pure arithmetic: the same class runs in the worklet and in the tests. */
export class RivalSynth {
  constructor(rate) {
    this.rate = Math.max(8000, finite(rate, 48000));
    this.bank = null;
    this.cars = Array.from({ length: MAX_CARS }, () => new CarVoice(this.rate));
    this.flat = false;
    this.seed = 0x1f123bb5;
    this.packL = new Float32Array(4); this.packR = new Float32Array(4);
    const s = this.rate / 48000;
    this.apL = [331, 547, 887].map((n) => new Float32Array(Math.round(n * s)));
    this.apR = [373, 601, 829].map((n) => new Float32Array(Math.round(n * s)));
    this.apAt = new Int32Array(6);
    this.packLive = 0;
    this.active = 0;
  }

  setLoops(bank) { this.bank = bank && bank.power?.length ? bank : null; }

  /** `data`: CAR_STRIDE numbers per car, see CAR_FIELDS. A slot whose `on` changes to another number is another car. */
  setCars(data, flat = false) {
    this.flat = !!flat;
    for (let c = 0; c < MAX_CARS; c++) {
      const v = this.cars[c], o = c * NF, on = data[o + F.on];
      if (!on) { v.want[F.on] = 0; v.want[F.gain] = v.want[F.air] = v.want[F.spray] = v.want[F.screech] = 0; continue; }
      if (!v.on || v.want[F.on] !== on) v.begin(data, o);
      else for (let k = 0; k < NF; k++) v.want[k] = data[o + k];
    }
  }

  noise() {
    let s = this.seed; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.seed = s;
    return (s | 0) * 4.656612873077393e-10;
  }

  render(outL, outR) {
    const n = outL.length;
    outL.fill(0); outR.fill(0);
    const bank = this.bank;
    this.active = 0;
    if (!bank) return;
    const rate = this.rate, dt = n / rate, inv = 1 / n;
    const kPitch = 1 - Math.exp(-dt / 0.022), kLoad = 1 - Math.exp(-dt / 0.030), kGain = 1 - Math.exp(-dt / 0.055), kNear = 1 - Math.exp(-dt / 0.100);
    let pack = 0;
    for (let c = 0; c < MAX_CARS; c++) {
      const v = this.cars[c];
      if (!v.on) continue;
      const now = v.now, want = v.want;
      if (want[F.gain] === 0 && now[F.gain] < 2e-5 && now[F.air] < 2e-5 && now[F.spray] < 2e-5) {
        now[F.gain] = 0;
        if (!want[F.on]) v.on = false;
        continue;
      }
      this.active++;
      const rpm0 = now[F.rpm], pitch0 = now[F.pitch], load0 = now[F.load], gain0 = now[F.gain], near0 = now[F.near];
      const bounce0 = now[F.bounce] * rate;
      now[F.bounce] += (want[F.bounce] - now[F.bounce]) * kPitch;
      const bounce1 = Math.min(now[F.bounce] * rate, 250), road = v.road;
      const air0 = now[F.air], spray0 = now[F.spray], scr0 = now[F.screech];
      now[F.rpm] += (want[F.rpm] - rpm0) * kPitch; now[F.pitch] += (want[F.pitch] - pitch0) * kPitch;
      now[F.load] += (want[F.load] - load0) * kLoad; now[F.gain] += (want[F.gain] - gain0) * kGain;
      now[F.near] += (want[F.near] - near0) * kNear; now[F.cut] += (want[F.cut] - now[F.cut]) * kGain;
      now[F.air] += (want[F.air] - air0) * kGain; now[F.airHz] += (want[F.airHz] - now[F.airHz]) * kGain;
      now[F.spray] += (want[F.spray] - spray0) * kGain; now[F.screech] += (want[F.screech] - scr0) * kGain;
      let da = want[F.az] - now[F.az];
      if (da > Math.PI) da -= 2 * Math.PI; else if (da < -Math.PI) da += 2 * Math.PI;
      let az = now[F.az] + da * kPitch;
      if (az > Math.PI) az -= 2 * Math.PI; else if (az < -Math.PI) az += 2 * Math.PI;
      now[F.az] = az;
      v.ear0.set(v.ears);
      v.placeEars(az, this.flat);
      if (want[F.shift] !== v.shiftSeq) { v.shiftSeq = want[F.shift]; v.shift = 1; }
      if (want[F.pop] !== v.popSeq) { v.popSeq = want[F.pop]; v.popEnv = Math.max(v.popEnv, want[F.popLevel]); v.popHz = 420 + 380 * (0.5 + 0.5 * this.noise()); }

      // Two neighbouring engine speeds, two loads
      const list = bank.rpm;
      const rpm1 = now[F.rpm];
      let j = 0;
      while (j < list.length - 2 && rpm1 >= list[j + 1]) j++;
      const mix0 = clamp((rpm0 - list[j]) / (list[j + 1] - list[j])), mix1 = clamp((rpm1 - list[j]) / (list[j + 1] - list[j]));
      const pa = bank.power[j], ca = bank.coast[j], pb = bank.power[j + 1], cb = bank.coast[j + 1];
      const na = pa.length, nb = pb.length, za = 1 / bank.cycles[j], zb = 1 / bank.cycles[j + 1];
      const inc0 = cycleHz(rpm0) * pitch0 / rate, inc1 = cycleHz(rpm1) * now[F.pitch] / rate;
      const lev = (r, l) => (0.55 + 0.45 * clamp((r - LOOP_RPM[0]) / (LOOP_REDLINE - LOOP_RPM[0]))) * (0.40 + 0.60 * l);
      const lev0 = lev(rpm0, load0), lev1 = lev(rpm1, now[F.load]);
      const kCut = 1 - Math.exp(-2 * Math.PI * Math.min(now[F.cut], rate * 0.42) / rate), kTilt = 1 - Math.exp(-2 * Math.PI * 1400 / rate);
      const tilt = Math.pow(10, (5.5 + now[F.tilt] * 2) / 20) - 1; // a car seen from outside is brighter than its exhaust alone
      const fAir = 2 * Math.sin(Math.PI * Math.min(now[F.airHz], rate * 0.16) / rate), fScr = 2 * Math.sin(Math.PI * Math.min(now[F.screechHz], rate * 0.16) / rate);
      const fPop = 2 * Math.sin(Math.PI * v.popHz / rate), kSprLo = 1 - Math.exp(-2 * Math.PI * 320 / rate), kSprHi = 1 - Math.exp(-2 * Math.PI * Math.min(4200, now[F.cut]) / rate);
      const kShift = Math.exp(-1 / (0.016 * rate)), kPop = Math.exp(-1 / (0.020 * rate));
      const airOn = air0 > 1e-5 || now[F.air] > 1e-5, sprOn = spray0 > 1e-5 || now[F.spray] > 1e-5, scrOn = scr0 > 1e-5 || now[F.screech] > 1e-5;
      const line = v.line, dL0 = v.ear0[0] * rate, dL1 = v.ears[0] * rate, dR0 = v.ear0[2] * rate, dR1 = v.ears[2] * rate;
      const wK = HEAD_W / rate, den = 1 / (1 + 0.5 * wK), a1 = (1 - 0.5 * wK) * den;
      const toPack = near0 < 0.999 || now[F.near] < 0.999;
      const pp = (Math.sin(az) * 0.85 + 1) * Math.PI / 4, pkL = Math.cos(pp), pkR = Math.sin(pp);
      let cyc = v.cycle;
      for (let i = 0; i < n; i++) {
        const u = i * inv;
        cyc += inc0 + (inc1 - inc0) * u;
        let xa = cyc * za; xa = (xa - Math.floor(xa)) * na;
        let xb = cyc * zb; xb = (xb - Math.floor(xb)) * nb;
        const ia = xa | 0, ib = xb | 0, fa = xa - ia, fb = xb - ib, ia1 = ia + 1 >= na ? 0 : ia + 1, ib1 = ib + 1 >= nb ? 0 : ib + 1;
        const l = load0 + (now[F.load] - load0) * u, m = mix0 + (mix1 - mix0) * u;
        const sa = (pa[ia] + (pa[ia1] - pa[ia]) * fa) * l + (ca[ia] + (ca[ia1] - ca[ia]) * fa) * (1 - l);
        const sb = (pb[ib] + (pb[ib1] - pb[ib]) * fb) * l + (cb[ib] + (cb[ib1] - cb[ib]) * fb) * (1 - l);
        let y = (sa + (sb - sa) * m) * (lev0 + (lev1 - lev0) * u);
        if (v.shift > 1e-3) { y *= 1 - 0.72 * v.shift; v.shift *= kShift; if (v.shift <= 1e-3) { v.popEnv = Math.max(v.popEnv, 0.30 * l); v.popHz = 760; } }
        v.tiltLp += kTilt * (y - v.tiltLp);
        y += (y - v.tiltLp) * tilt;
        if (v.popEnv > 1e-4) {
          const x = this.noise() * v.popEnv - v.popB - v.popA * 0.8;
          v.popA += fPop * x; v.popB += fPop * v.popA; v.popEnv *= kPop;
          y += v.popA * 0.75;
        }
        y *= gain0 + (now[F.gain] - gain0) * u;
        if (airOn) {
          const x = this.noise() - v.airB - v.airA * 1.15;
          v.airA += fAir * x; v.airB += fAir * v.airA;
          y += v.airA * (air0 + (now[F.air] - air0) * u);
        }
        if (scrOn) {
          const x = this.noise() - v.bpB - v.bpA * 0.16;
          v.bpA += fScr * x; v.bpB += fScr * v.bpA;
          y += v.bpA * 0.34 * (scr0 + (now[F.screech] - scr0) * u);
        }
        v.lp1 += kCut * (y - v.lp1); v.lp2 += kCut * (v.lp1 - v.lp2);
        let s = v.lp2;
        if (sprOn) { // the wall of water behind a car: broad, close, not dulled by the air
          v.sprHi += kSprHi * (this.noise() - v.sprHi); v.sprLo += kSprLo * (v.sprHi - v.sprLo);
          s += (v.sprHi - v.sprLo) * (spray0 + (now[F.spray] - spray0) * u);
        }
        if (bounce1 > 0.01) { // road and direct sound take notes out of each other
          const g = bounce0 + (bounce1 - bounce0) * u, ig = g | 0, a = road[(v.rw - ig) & 255];
          v.rw = (v.rw + 1) & 255; road[v.rw] = s;
          const b = road[(v.rw - ig) & 255];
          v.roadLp += 0.6 * (b + (a - b) * (g - ig) - v.roadLp);
          s = (s + 0.72 * v.roadLp) * 0.82;
        }
        if (toPack) { // the blurred field and the single car do not add up in step: share the power, not the level
          const near = clamp(near0 + (now[F.near] - near0) * u), q = s * Math.sqrt(1 - near);
          this._packIn(i, q * pkL, q * pkR, n); s *= Math.sqrt(near);
        }
        const w = v.w = (v.w + 1) & 127;
        line[w] = s;
        const dl = dL0 + (dL1 - dL0) * u, dr = dR0 + (dR1 - dR0) * u, il = dl | 0, ir = dr | 0;
        const el = line[(w - il) & 127] * (1 - dl + il) + line[(w - il - 1) & 127] * (dl - il);
        const er = line[(w - ir) & 127] * (1 - dr + ir) + line[(w - ir - 1) & 127] * (dr - ir);
        const aL = v.ear0[1] + (v.ears[1] - v.ear0[1]) * u, aR = v.ear0[3] + (v.ears[3] - v.ear0[3]) * u;
        if (this.flat) { outL[i] += el * aL * 0.71; outR[i] += er * aR * 0.71; continue; }
        // Shadow of the head: level 1 for the low notes, `alpha` for the high ones
        const yl = ((aL + 0.5 * wK) * el + (0.5 * wK - aL) * v.shXL) * den + a1 * v.shL;
        const yr = ((aR + 0.5 * wK) * er + (0.5 * wK - aR) * v.shXR) * den + a1 * v.shR;
        v.shXL = el; v.shXR = er; v.shL = yl; v.shR = yr;
        outL[i] += yl * 0.71; outR[i] += yr * 0.71;
      }
      v.cycle = cyc;
      if (Math.abs(v.lp1) + Math.abs(v.airA) + Math.abs(v.bpA) < 1e-15) v.lp1 = v.lp2 = v.airA = v.airB = v.bpA = v.bpB = v.popA = v.popB = 0;
      if (toPack) pack = 1;
    }
    if (pack) this.packLive = 12; // the smear rings on a little after the last car has left it
    if (this.packLive > 0) { this.packLive -= dt * 10; this._packOut(outL, outR, n); }
  }

  _packIn(i, l, r, n) {
    if (this.packL.length !== n) { this.packL = new Float32Array(n); this.packR = new Float32Array(n); }
    this.packL[i] += l; this.packR[i] += r;
  }

  /** The distant field: three short all-pass echoes a side blur the single cars into one. */
  _packOut(outL, outR, n) {
    if (this.packL.length !== n) return;
    for (let side = 0; side < 2; side++) {
      const buf = side ? this.packR : this.packL, out = side ? outR : outL, ap = side ? this.apR : this.apL;
      for (let a = 0; a < 3; a++) {
        const d = ap[a], len = d.length;
        let p = this.apAt[side * 3 + a];
        for (let i = 0; i < n; i++) {
          const z = d[p], x = buf[i] - 0.52 * z;
          d[p] = Math.abs(x) < 1e-18 ? 0 : x; buf[i] = z + 0.52 * x;
          if (++p >= len) p = 0;
        }
        this.apAt[side * 3 + a] = p;
      }
      for (let i = 0; i < n; i++) { out[i] += buf[i]; buf[i] = 0; }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The page's side

const CAMERA = Object.freeze({ cockpit: [0.80, 0.62], helmet: [0.70, 0.52], tcam: [0.95, 0.9], bumper: [0.97, 0.95], tv: [2, 1] });
const OPEN = Object.freeze([1, 1]);

/** Follows the cars around the listener and tells the worklet about them once a frame. */
export class RivalField {
  constructor() {
    this.node = null;
    this.ready = false;
    this.slots = Array.from({ length: MAX_CARS }, (_, i) => ({ id: null, serial: 0, seen: -1, gear: null, rpm: 0, load: 0, shift: 0, pop: 0, popAfter: 0, near: 1, voice: null, wind: new Breeze(i + 11) }));
    this.data = new Float32Array(MAX_CARS * NF + 2);
    this.serial = 0;
    this.quiet = true;
    this.lastHeard = -10;
    /** How many cars get their own place in the stereo image; the rest go to the distant field. */
    this.maxNear = 8;
    this.flat = false;
  }

  /**
   * Renders the loops in a worker (or here in slices of a few milliseconds), then builds the node. `dest` receives it.
   * Resolves to true when the cars can be played.
   */
  async load(ctx, dest) {
    if (this.loading) return this.loading;
    return (this.loading = (async () => {
      if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") return false;
      const own = new URL("./rival-loops.js", import.meta.url);
      await ctx.audioWorklet.addModule(own);
      const node = new AudioWorkletNode(ctx, "ar01-rivals", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      if (!node.port) return false;
      // A worklet that is unplugged runs on; behind a gain that hangs loose it sleeps
      this.out = ctx.createGain(); this.dest = dest; this.wired = false;
      node.connect(this.out);
      const bank = await this._bank(own);
      if (!bank || ctx.state === "closed") return false;
      node.port.postMessage({ loops: bank }, [...bank.power, ...bank.coast].map((a) => a.buffer));
      this.node = node; this.ready = true;
      return true;
    })().catch(() => false));
  }

  async _bank(url) {
    if (typeof Worker === "function") {
      try {
        return await new Promise((res, rej) => {
          const w = new Worker(url, { type: "module", name: "engine loops" });
          const end = (f, v) => { w.terminate(); f(v); };
          w.onmessage = (e) => end(res, e.data);
          w.onerror = (e) => { e.preventDefault?.(); end(rej, new Error("no worker")); };
          w.postMessage("render");
        });
      } catch { /* render here instead */ }
    }
    const job = renderRivalLoops(await engineModel());
    for (;;) {
      const until = performance.now() + 5;
      do { const s = job.next(); if (s.done) return s.value; } while (performance.now() < until);
      await new Promise((r) => setTimeout(r, 12));
    }
  }

  _slot(id, t) {
    let free = null;
    for (const s of this.slots) {
      if (s.id === id) return s;
      if (!free && (s.id === null || t - s.seen > 1)) free = s;
    }
    if (!free) return null;
    Object.assign(free, { id, serial: (this.serial = (this.serial % 60000) + 1), gear: null, rpm: 0, load: 0, near: 1, popAfter: 0, rush: 0, at: t, voice: rivalVoiceOf(id, this.serial) });
    return free;
  }

  /**
   * `list`: pooled cars {id, dist, rpm, throttle, brake, speed, gear, doppler, pan, lockup, pop, draft, x, y, z}.
   * `ear`: the listener {x, y, z, fx, fy, fz, rx, ry, rz}. `wet` 0..1. Returns the distance of the nearest car.
   */
  update(list, camera, ear, t, wet = 0, field = null) {
    const d = this.data, count = list ? list.length : 0;
    let nearest = Infinity, any = false;
    if (count) {
      const [level, tone] = CAMERA[camera] || OPEN, tv = camera === "tv";
      for (let i = 0; i < count; i++) {
        const r = list[i];
        if (!r || !Number.isFinite(r.dist) || r.dist >= RIVAL_HEAR_M) continue;
        const s = this._slot(r.id ?? i, t);
        if (!s) continue;
        s.seen = t;
        any = true;
        const dist = r.dist, o = (this.slots.indexOf(s)) * NF + 2;
        if (dist < nearest) nearest = dist;
        let closer = 0;
        for (let k = 0; k < count; k++) if (k !== i && list[k] && (list[k].dist < dist || (list[k].dist === dist && k < i))) closer++;
        s.near = dist < RIVAL_PACK_M * (s.near > 0.5 ? 1.05 : 0.95) && closer < this.maxNear + (s.near > 0.5 ? 1 : 0) ? 1 : 0;
        const rpm = finite(r.rpm, 3200), load = clamp(finite(r.throttle, 0.5)), speed = clamp(finite(r.speed), 0, 120), brake = clamp(finite(r.brake));
        const gear = Number.isFinite(r.gear) ? r.gear | 0 : null;
        if (s.gear > 0 && gear > 0 && gear !== s.gear) s.shift = (s.shift + 1) & 4095;
        const lift = s.load > 0.5 && load < 0.24 && rpm > 3600, pop = Math.max(finite(r.pop), lift ? 0.7 : 0);
        if (pop > 0.25 && t >= s.popAfter) { s.pop = (s.pop + 1) & 4095; s.popAfter = t + 0.11; d[o + F.popLevel] = clamp(pop); }
        s.gear = gear; s.rpm = rpm; s.load = load;
        const doppler = clamp(finite(r.doppler, 1), 0.7, 1.4);
        // What comes closer throws its sound ahead of itself, what leaves takes it along
        // Its tail pipe points backwards: a car that comes at the listener, or follows, is duller and softer than one that
        // drives away or ahead. 1 = its nose, -1 = its tail. Beside the track the way it moves tells, on the road the view.
        const p = r.pos, x = Number.isFinite(r.x) ? r.x : p ? p.x ?? p[0] : NaN, z = Number.isFinite(r.z) ? r.z : p ? p.z ?? p[2] : NaN, seen = ear.set && Number.isFinite(x) && Number.isFinite(z);
        const nose = tv ? (speed > 8 ? clamp(((1 - 1 / doppler) * 343) / speed, -1, 1) : 0) : seen ? clamp(-((x - ear.x) * ear.fx + (z - ear.z) * ear.fz) / Math.max(3, dist), -1, 1) : 0;
        s.wind.step(clamp(t - s.at, 0, 0.1));
        const sway = (tv ? 0.15 : 0) + 3.2 * clamp((dist - (tv ? 0 : 25)) / 170);
        const blocked = field?.barriers?.blocked(ear, r);
        const presence = clamp(finite(r.level, 1)) * (blocked ? .42 : 1);
        const gain = rivalGain(dist) * level * presence * Math.pow(doppler, 0.65) * Math.pow(10, (sway * s.wind.a - 1.8 * Math.max(0, nose)) / 20);
        // Rushing air of a car going past, and tyres of one that locks up beside you
        const close = clamp(1 - (dist - 3) / 30);
        s.rush = Math.max(clamp(Math.abs(doppler - 1) / 0.12), s.rush - clamp(t - s.at, 0, 0.1) * 1.5); s.at = t;
        const lock = Math.max(clamp(finite(r.lockup)), brake > 0.62 && speed > 18 ? 0.3 * fade(brake, 0.62, 0.96) : 0);
        d[o + F.on] = s.serial;
        d[o + F.rpm] = soundRpm(rpm);
        d[o + F.pitch] = doppler * clamp(finite(r.rate, 1), .2, 2.5);
        d[o + F.load] = load;
        d[o + F.gain] = gain * (field ? field.rivals.motorLevel(r.id) : 1);
        d[o + F.cut] = airCutoff(dist) * tone * (r.safety ? .62 : 1) * (blocked ? .22 : 1);
        d[o + F.near] = s.near;
        d[o + F.air] = presence * close * close * fade(speed, 12, 58) * (0.4 + 0.6 * s.rush) * 0.15 * level;
        d[o + F.airHz] = (320 + speed * 9.5) * d[o + F.pitch];
        d[o + F.screech] = lock * gain;
        d[o + F.screechHz] = (1500 + 700 * clamp(speed / 65)) * d[o + F.pitch];
        d[o + F.spray] = wet > 0.05 ? presence * wet * fade(speed, 10, 55) * Math.pow(clamp(1 - (dist - 6) / 36), 0.6) * 0.70 * level * (tv ? 0.6 : 1) : 0;
        d[o + F.tilt] = s.voice.tilt - 1.9 * Math.max(0, nose) + 0.5 * Math.max(0, -nose) + 0.5 * sway * s.wind.b;
        d[o + F.start] = s.voice.start;
        d[o + F.bounce] = tv ? roadBounce(dist, (seen && Number.isFinite(r.y) ? ear.y - r.y : 2.5) + 0.35) : 0;
        d[o + F.shift] = s.shift; d[o + F.pop] = s.pop;
        let side, ahead;
        if (seen) {
          const y = Number.isFinite(r.y) ? r.y : p ? p.y ?? p[1] : ear.y, dx = x - ear.x, dy = y - ear.y, dz = z - ear.z;
          side = dx * ear.rx + dy * ear.ry + dz * ear.rz; ahead = dx * ear.fx + dy * ear.fy + dz * ear.fz;
        } else { // only a side is known: assume the car is ahead
          side = clamp(finite(r.pan), -0.98, 0.98); ahead = Math.sqrt(1 - side * side);
        }
        // A TV shot follows the car with the lens. The stereo pair stays on the tripod.
        d[o + F.az] = tv && Number.isFinite(r.pan) ? Math.asin(clamp(r.pan, -.98, .98)) : Math.atan2(side, ahead);
      }
    }
    for (let k = 0; k < MAX_CARS; k++) { const s = this.slots[k]; if (s.id !== null && s.seen !== t) { d[k * NF + 2 + F.on] = 0; if (t - s.seen > 1) s.id = null; } }
    if (any) this.lastHeard = t;
    if (!this.node) return nearest;
    if (!any && this.quiet) return nearest;
    this.quiet = !any;
    this._wire(true);
    d[0] = t; d[1] = this.flat ? 1 : 0;
    this.node.port.postMessage(d);
    return nearest;
  }

  /** The node only hangs in the graph while there is something to hear, and two seconds longer. */
  idle(t) { if (this.wired && this.quiet && t - this.lastHeard > 2) this._wire(false); }

  _wire(on) {
    if (this.wired === on) return;
    this.wired = on;
    if (on) this.out.connect(this.dest); else this.out.disconnect();
  }
}

// ---------------------------------------------------------------------------------------------------------------------

if (typeof registerProcessor === "function" && typeof AudioWorkletProcessor === "function") {
  registerProcessor("ar01-rivals", class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.synth = new RivalSynth(sampleRate);
      this.queue = [];
      this.port.onmessage = (e) => {
        if (e.data?.loops) this.synth.setLoops(e.data.loops);
        else this.queue.push(e.data);
      };
    }

    process(_, outputs) {
      // A frame counts from its own time on, so an offline render follows the same course as live play
      const q = this.queue;
      while (q.length && q[0][0] <= currentTime + 0.001) { const d = q.shift(); this.synth.setCars(d.subarray(2), d[1] > 0.5); }
      const out = outputs[0];
      if (out.length > 1) this.synth.render(out[0], out[1]);
      return true;
    }
  });
} else if (typeof WorkerGlobalScope !== "undefined" && typeof document === "undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage = async (e) => {
    if (e.data !== "render") return;
    const job = renderRivalLoops(await engineModel());
    let s = job.next();
    while (!s.done) s = job.next();
    self.postMessage(s.value, [...s.value.power, ...s.value.coast].map((a) => a.buffer));
  };
}
