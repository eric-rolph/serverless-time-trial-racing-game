// The AR-01 follows the live drivetrain and hubs. The wheels, nearby traffic,
// spectators and body contact can also play recorded sounds.
import { TracksideRecordings } from "./trackside-recordings.js";
import { ContactRecordings } from "./contact-recordings.js";
import { PANEL_DAMAGE_SPEED, isPanelRub } from "./contact-motion.js";
import { SurfaceRecordings } from "./surface-recordings.js";
import { ServiceRecordings } from "./service-recordings.js";
import { EventRecordings } from "./event-recordings.js";
import { airCutoff, RivalField, RIVAL_HEAR_M } from "./rival-loops.js";
import { Combustion, GEAR_RATIOS, gearTeeth } from "./combustion.js";
import { BrakeSynth } from "./brakes.js";
import { CrowdCheerSynth, CrowdPlaces, crowdPlaces } from "./crowd-audio.js";
import { crashStruct, IncidentAudio } from "./crash-audio.js";
import { buildAcoustics, EchoField, wheelSurfaces } from "./acoustics.js";
import { Breeze, roadBounce } from "./sound-math.js";
import { ContactAudio, travelSlip } from "./wheel-contact.js";
import { driverWheelIndices } from "./telemetry.js";

// A browser without sound (or with it switched off) still gets the race
const MUTE = typeof window !== "undefined" && typeof AudioContext === "undefined";

export { RIVAL_HEAR_M };
const MASTER = 0.78;
export const MIX = Object.freeze({master: 0.8, exhaust: 0.9, intake: 0.84, gears: 0.68, tires: 0.92, road: 0.78, crowd: 0.85,
  rivals: 0.9, engineer: 0.85, music: 0.5});
// Levels of the mix, in one place. There is no compressor over the mix: a shout, a crash or a rival may stand out.
const LEVEL = Object.freeze({
  own: 0.62,     // exhaust, intake and turbo at the source (-4 dB)
  sum: 0.44,     // cars and crowd into the sum (-7 dB), which leaves 12 dB of room above full throttle
  impact: 0.95,  // a crash is the loudest thing in the game
  rivals: 1.05,
  voice: 0.72,   // radio, start lights and warnings
});
const WHEEL_M = 0.33; // radius of a tyre
/** A trackside microphone hears a car at this distance at full level. */
const TV_NEAR_M = 12;
const SURF = ["surfFL", "surfFR", "surfRL", "surfRR"];
const KERB = ["kerbFL", "kerbFR", "kerbRL", "kerbRR"];
const RIB = ["ribHzFL", "ribHzFR", "ribHzRL", "ribHzRR"];
const RIB_START = ["ribStartFL", "ribStartFR", "ribStartRL", "ribStartRR"];
const SEAT_DB = { cockpit: 0, tcam: 1.5, bumper: 5, tv: 7 };
/** What can be heard in each scene: the car and the world, the quiet circuit behind the menus. */
const SCENES = Object.freeze({
  menu: [0, 2.6], pause: [0, 2.2], results: [1, 1.8], grid: [1, 0], drive: [1, 0], replay: [1, 0],
});
const MENU_EAR = { set: false, x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1, rx: 1, ry: 0, rz: 0 };
const MENU_CAR = { id: "menu", dist: 200, rpm: 5000, throttle: 1, gear: 4, speed: 60, pan: 0, doppler: 1 };
const MENU_CARS = [MENU_CAR];
const FADE = 0.05; // time constant: 95 % after 150 ms
const DOZE_S = 10; // so long without a sound, and the audio engine is put to sleep
const roadLoadFailed = e => e?.name === "AbortError" || e?.name === "NetworkError";
const dB = (v) => Math.pow(10, v / 20);
export const CRASH_MATERIAL = Object.freeze({
  RUBBER: 0,
  STEEL: 1,
  CONCRETE: 2,
  WOOD: 3,
  ROCK: 4,
  FOAM: 5,
  PLASTIC: 6,
});
const IMPACT_PROFILES = Object.freeze([
  // 0: RUBBER (tire stack) — deep weighted rubber carcass thud + pneumatic slap + rebound, zero metallic ring
  Object.freeze({ bodyStart: 108, bodyEnd: 54, bodyDur: 0.065, bodyGain: 0.28, bodyType: "triangle", crunch: 0.42, maxDur: 0.48 }),
  // 1: STEEL (Armco / pole / gantry) — heavy chassis crush + inharmonic Armco crumple/clang + decelerating rail shudders
  Object.freeze({ bodyStart: 124, bodyEnd: 62, bodyDur: 0.062, bodyGain: 0.30, bodyType: "triangle", crunch: 0.96, maxDur: 0.78 }),
  // 2: CONCRETE (wall / building) — massive dead dry masonry slam + shock crack + discrete falling rubble chunks
  Object.freeze({ bodyStart: 132, bodyEnd: 58, bodyDur: 0.065, bodyGain: 0.32, bodyType: "triangle", crunch: 1.0, maxDur: 0.72 }),
  // 3: WOOD (tree trunk) — hollow woody trunk thud + explosive hardwood timber-splinter cracks + light flutter canopy & twigs
  Object.freeze({ bodyStart: 142, bodyEnd: 88, bodyDur: 0.058, bodyGain: 0.26, bodyType: "triangle", crunch: 0.82, maxDur: 0.62 }),
  // 4: ROCK (Moab canyon boulder) — heavy chassis crush + brittle granite fracture + stone-chip scatter
  Object.freeze({ bodyStart: 136, bodyEnd: 64, bodyDur: 0.062, bodyGain: 0.30, bodyType: "triangle", crunch: 0.96, maxDur: 0.52 }),
  // 5: FOAM (brake board) — ultra-brief <= 68 ms dry polystyrene pop-crunch, zero sub-bass
  Object.freeze({ bodyStart: 185, bodyEnd: 135, bodyDur: 0.042, bodyGain: 0.22, bodyType: "triangle", crunch: 0.0, maxDur: 0.068 }),
  // 6: PLASTIC (apex bollard) — short < 55 ms dead hollow polyurethane knock, zero boing
  Object.freeze({ bodyStart: 192, bodyEnd: 148, bodyDur: 0.044, bodyGain: 0.26, bodyType: "triangle", crunch: 0.0, maxDur: 0.054 }),
]);
// Tightly damped inharmonic Armco plate modes (75–165 ms; driven through asymmetric metalClip + FM)
const STEEL_MODES = Object.freeze([
  Object.freeze([312, 0.156, 0.28]),
  Object.freeze([748, 0.126, 0.24]),
  Object.freeze([1495, 0.098, 0.19]),
  Object.freeze([2680, 0.076, 0.14]),
]);
// Brief damped forged-titanium bolt-shear & upright fracture modes (< 90 ms; driven through metalClip)
const WHEEL_SHEAR_MODES = Object.freeze([
  Object.freeze([640, 0.086, 0.26]),
  Object.freeze([1480, 0.070, 0.21]),
  Object.freeze([2890, 0.054, 0.16]),
]);
// Hollow metallic wheel-rim & wishbone suspension clang modes on heavy steel/concrete impacts
const WHEEL_RIM_MODES = Object.freeze([
  Object.freeze([420,  0.132, 0.24]),
  Object.freeze([785,  0.106, 0.21]),
  Object.freeze([1310, 0.084, 0.17]),
  Object.freeze([2190, 0.064, 0.13]),
]);
// How the car's bodywork dulls the world outside, by camera: [low-pass Hz, level]
const OUTSIDE = Object.freeze({
  cockpit: Object.freeze([3600, 0.74]), helmet: Object.freeze([2700, 0.62]), tcam: Object.freeze([11000, 0.94]),
});
const OUTSIDE_OPEN = Object.freeze([20000, 1]);
const PEAK_ANGLE = 0.136;
const PEAK_RATIO = 0.12;
// Keep the extra presence from the wet cockpit audition on these five takes only.
const RADIO_PRESENCE = new Set(["v_strategy_box_soft", "v_strategy_box_medium",
  "v_stint_leader", "v_stint_leader_b", "v_engineer_deploy_ready"]);
// Case resonance for reverse and eight forward gears. Above sixth follow the change
// in mesh frequency from the 20-tooth driver to 21 and 23 teeth.
const GEAR_CASE_HZ = Object.freeze([760, 820, 980, 1140, 1320, 1520, 1740, 1830, 2000]);

// Match sRearMeanOmega in vehicle.c. The differential averages signed
// shaft speeds, even during a spin or while the tyres leave the ground.
// Old recordings lack the live wheel sample. Keep their previous cue.
function rearShaft(state, rotors, detached) {
  if (!Number.isInteger(state.tick) || state.tick < 0 || rotors?.tick !== state.tick) return NaN;
  const rrOff = (detached & 4) || state.wheels[2]?.detached;
  const rlOff = (detached & 8) || state.wheels[3]?.detached;
  const rr = rrOff ? 0 : rotors.omega?.[2], rl = rlOff ? 0 : rotors.omega?.[3];
  if (!Number.isFinite(rr) || !Number.isFinite(rl)) return NaN;
  return Math.abs(rr + rl) * (rrOff || rlOff ? 1 : .5);
}
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(v, hi));
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
const nyquistCap = (ctx) => clamp(finite(ctx?.sampleRate, 44100) * 0.45, 2000, 22000);
const clampHz = (hz, lo, hi, nyq) => clamp(hz, Math.min(lo, nyq), Math.min(hi, nyq));
// What is known about a parameter: its limits, how fine a step is worth sending, and the last goal it was given.
function about(param) {
  let c = param._about;
  if (!c) {
    const lo = Number.isFinite(param.minValue) ? param.minValue : -Infinity, hi = Number.isFinite(param.maxValue) ? param.maxValue : Infinity;
    c = { lo, hi, base: Number.isFinite(param.defaultValue) ? param.defaultValue : 0, fine: hi - lo < 1000 ? (hi - lo) * 0.0025 : 1e-5, at: NaN };
    param._about = c;
  }
  return c;
}
function clampParam(param, value, lo = -Infinity, hi = Infinity) {
  const c = param ? about(param) : null;
  let v = Number.isFinite(value) ? value : c ? c.base : 0;
  if (v < lo) v = lo;
  if (v > hi) v = hi;
  if (c && v < c.lo) v = c.lo;
  if (c && v > c.hi) v = c.hi;
  return v;
}
function setParamAt(param, value, time, lo = -Infinity, hi = Infinity) {
  about(param).at = NaN;
  param.setValueAtTime(clampParam(param, value, lo, hi), Math.max(0, finite(time, 0)));
}
function rampLin(param, value, time, lo = -Infinity, hi = Infinity) {
  about(param).at = NaN;
  param.linearRampToValueAtTime(clampParam(param, value, lo, hi), Math.max(0, finite(time, 0)));
}
function rampExp(param, value, time, lo = 0.0001, hi = Infinity) {
  about(param).at = NaN;
  param.exponentialRampToValueAtTime(clampParam(param, value, Math.max(0.0001, lo), hi), Math.max(0, finite(time, 0)));
}
function fade(x, low, high) {
  const a = clamp((x - low) / (high - low));
  return a * a * (3 - 2 * a);
}

function hashRivalId(id, fallbackIdx = 0) {
  if (typeof id === "number" && Number.isFinite(id)) {
    let h = Math.imul((id | 0) ^ 0x9e3779b1, 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
    return h >>> 0;
  }
  if (typeof id === "string" && id.length > 0) {
    let h = 2166136261 >>> 0;
    for (let k = 0; k < id.length; k++) {
      h ^= id.charCodeAt(k);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }
  return Math.imul((fallbackIdx + 1) ^ 0x45d9f3b, 0x27d4eb2d) >>> 0;
}

// On origins without AudioWorklet, loop a pair of synchronized, locally
// synthesized takes. Crossfade the splice to avoid a click on every repeat.
function fallbackEngine(ctx, pipe, intake) {
  const length = Math.round(ctx.sampleRate * 0.8);
  const overlap = Math.round(ctx.sampleRate * 0.04);
  const total = length + overlap;
  const a = new Float32Array(total), b = new Float32Array(total);
  const rpmMod = new Float32Array(total);
  const loadMod = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const ph = (i / length) * Math.PI * 2;
    rpmMod[i] = 3600 + 28 * Math.sin(ph);
    loadMod[i] = 0.50 + 0.06 * Math.sin(ph * 2);
  }
  new Combustion(ctx.sampleRate).render(a, b, rpmMod, loadMod);
  // Normalize pre-rendered fallback loop RMS so coast vs braking balance matches worklet mode
  let sumA = 0;
  for (let i = 0; i < length; i++) sumA += a[i] * a[i];
  const rmsA = Math.sqrt(sumA / Math.max(1, length));
  const scaleA = rmsA > 0.05 ? clamp(0.18 / rmsA, 0.32, 1.25) : 1;
  return [pipe, intake].map((out, index) => {
    const samples = index === 0 ? a : b;
    const gainNorm = index === 0 ? scaleA : 1;
    const src = ctx.createBufferSource();
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const s = i < overlap ? samples[i + length] + (samples[i] - samples[i + length]) * i / overlap : samples[i];
      data[i] = s * gainNorm;
    }
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = 0.25;
    src.connect(out);
    src.start();
    return src.playbackRate;
  });
}

// On origins without AudioWorklet, pre-render a seamless stereo carbon-ceramic
// braking bed from BrakeSynth so fallback origins keep realistic rotor & pad timbre.
function fallbackBrakes(ctx, destination) {
  const length = Math.round(ctx.sampleRate * 0.55);
  const overlap = Math.round(ctx.sampleRate * 0.04);
  const total = length + overlap;
  const rawL = new Float32Array(total), rawR = new Float32Array(total);
  const synth = new BrakeSynth(ctx.sampleRate);
  // Warm up transient & modal states before capturing the loop bed
  const warmL = new Float32Array(Math.round(ctx.sampleRate * 0.10));
  const warmR = new Float32Array(warmL.length);
  const params = {
    brake: [0.68], speed: [32], rollL: [0.95], rollR: [0.95],
    loadL: [1.0], loadR: [1.0], heatL: [0.48], heatR: [0.48],
    preLockL: [0], preLockR: [0], wetness: [0], surface: [1],
    cockpit: [0.3], doppler: [1],
  };
  synth.render(warmL, warmR, params);
  synth.render(rawL, rawR, params);
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  const outL = buf.getChannelData(0);
  const outR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
  for (let i = 0; i < length; i++) {
    if (i < overlap) {
      const a = (i / overlap) * Math.PI * 0.5;
      const gIn = Math.sin(a), gOut = Math.cos(a);
      outL[i] = rawL[i + length] * gOut + rawL[i] * gIn;
      if (outR) outR[i] = rawR[i + length] * gOut + rawR[i] * gIn;
    } else {
      outL[i] = rawL[i];
      if (outR) outR[i] = rawR[i];
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.playbackRate.value = 1;
  const bp = filter(ctx, "lowpass", 6500, 0.707);
  const level = gain(ctx, 0);
  src.connect(bp).connect(level).connect(destination);
  src.start();
  return { rate: src.playbackRate, cutoff: bp.frequency, level: level.gain };
}

// On origins without AudioWorklet, pre-render a seamless stereo grandstand roar + applause
// bed from CrowdCheerSynth so fallback origins keep realistic crowd atmosphere.
function fallbackCrowd(ctx, destination) {
  const length = Math.round(ctx.sampleRate * 1.1);
  const overlap = Math.round(ctx.sampleRate * 0.08);
  const total = length + overlap;
  const rawL = new Float32Array(total), rawR = new Float32Array(total);
  const synth = new CrowdCheerSynth(ctx.sampleRate);
  const warmN = Math.round(ctx.sampleRate * 0.25);
  const warmL = new Float32Array(warmN), warmR = new Float32Array(warmN);
  const p = { excite: [0.75], burst: [0.45], applause: [0.85], horn: [0], proximity: [0.9], pan: [0], cockpit: [0], doppler: [1] };
  synth.render(warmL, warmR, p);
  synth.render(rawL, rawR, p);
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  const outL = buf.getChannelData(0);
  const outR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
  for (let i = 0; i < length; i++) {
    if (i < overlap) {
      const a = (i / overlap) * Math.PI * 0.5;
      const gIn = Math.sin(a), gOut = Math.cos(a);
      outL[i] = rawL[i + length] * gOut + rawL[i] * gIn;
      if (outR) outR[i] = rawR[i + length] * gOut + rawR[i] * gIn;
    } else {
      outL[i] = rawL[i];
      if (outR) outR[i] = rawR[i];
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const lp = filter(ctx, "lowpass", 4800, 0.72);
  const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  const level = gain(ctx, 0);
  if (pan) src.connect(lp).connect(pan).connect(level).connect(destination);
  else src.connect(lp).connect(level).connect(destination);
  src.start();
  return { cutoff: lp.frequency, pan: pan?.pan ?? null, level: level.gain };
}

function gain(ctx, level = 0) {
  const node = ctx.createGain();
  node.gain.value = clampParam(node.gain, level, 0, 4);
  return node;
}

function filter(ctx, type, hz, q) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  // Following a moving filter sample by sample means a new sine and cosine for each: once per block is as smooth to the
  // ear and costs a fraction
  if (node.frequency.automationRate) node.frequency.automationRate = node.Q.automationRate = node.gain.automationRate = "k-rate";
  node.frequency.value = clampParam(node.frequency, hz, 10, nyquistCap(ctx));
  node.Q.value = clampParam(node.Q, q, 0.001, 40);
  return node;
}

// Short, asymmetric fixed-delay reflections add width while keeping the direct
// exhaust centered (zero delay-time modulation -> zero Doppler pitch warble).
// Two dedicated short metallic wall-slap taps crossfade smoothly in gain with
// trackside barrier / pit-wall / start-gantry proximity.
function reflections(ctx, from, to) {
  if (!ctx.createDelay || !ctx.createStereoPanner) return null;
  const body = filter(ctx, "bandpass", 950, 0.66);
  from.connect(body);
  const taps = [];
  for (const [sec, pan, level] of [[.009,-.82,.23],[.014,.83,.22],[.032,.58,.11],[.041,-.57,.09]]) {
    const delay = ctx.createDelay(.06);
    delay.delayTime.value = sec;
    const g = gain(ctx, level);
    const side = ctx.createStereoPanner();
    side.pan.value = pan;
    body.connect(delay).connect(g).connect(side).connect(to);
    taps.push({ delay: delay.delayTime, gain: g.gain, baseSec: sec, baseLevel: level, pan });
  }
  const wallBody = filter(ctx, "bandpass", 1800, 0.9);
  from.connect(wallBody);
  const slapTaps = [];
  for (const [sec, pan, maxLevel] of [[.0048, -0.88, 0.56], [.0056, 0.88, 0.56]]) {
    const delay = ctx.createDelay(.02);
    delay.delayTime.value = sec;
    const g = gain(ctx, 0);
    const side = ctx.createStereoPanner();
    side.pan.value = pan;
    wallBody.connect(delay).connect(g).connect(side).connect(to);
    slapTaps.push({ delay: delay.delayTime, gain: g.gain, baseSec: sec, maxLevel, pan });
  }
  return { bodyFreq: body.frequency, bodyQ: body.Q, wallBodyFreq: wallBody.frequency, taps, slapTaps };
}

/**
 * Pre-bake procedural stereo Impulse Responses ONCE at audio boot (zero mid-drive allocs):
 *   - Cockpit Carbon-Monocoque IR (~72 ms): tight dry carbon-tub & helmet early reflections.
 *   - Open-Air Trackside Circuit IR (~310 ms): asphalt/barrier/grandstand open-air acoustic space.
 * Gracefully returns null on minimal unit-test mock AudioContexts without createConvolver.
 */
function createAcousticSpaces(ctx, vehicleOut, impactOut) {
  if (typeof ctx.createConvolver !== "function") return null;
  const sr = clamp(finite(ctx.sampleRate, 48000), 8000, 192000);

  const bakeIR = (durSec, earlyMs, decaySec, dampHz, seedInit) => {
    const len = Math.max(256, Math.round(sr * durSec));
    const buf = ctx.createBuffer(2, len, sr);
    let s = seedInit >>> 0;
    const rand = () => {
      s ^= (s << 13) >>> 0; s ^= s >>> 17; s ^= (s << 5) >>> 0;
      return ((s >>> 0) / 2147483648) - 1;
    };
    const lpA = 1 - Math.exp(-2 * Math.PI * dampHz / sr);
    const hpA = 1 - Math.exp(-2 * Math.PI * 110 / sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let lp = 0, hp = 0;
      // Diffuse tail with smooth air-absorption rolloff
      for (let i = 0; i < len; i++) {
        const tSec = i / sr;
        const env = Math.exp(-tSec / decaySec) * Math.min(1, tSec / 0.004);
        const w = rand() * env;
        lp += (w - lp) * lpA;
        hp += (lp - hp) * hpA;
        data[i] = (lp - hp) * 0.28;
      }
      // Distinct physical early reflection taps (asymmetric L/R for realistic stereo width!)
      for (let k = 0; k < earlyMs.length; k++) {
        const [ms, ampL, ampR] = earlyMs[k];
        const idx = Math.min(len - 2, Math.max(1, Math.round((ms * 0.001) * sr)));
        const amp = ch === 0 ? ampL : ampR;
        data[idx] += amp;
        data[idx + 1] += amp * 0.45;
      }
      // Normalize peak cleanly
      let peak = 1e-5;
      for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(data[i]));
      const norm = 0.62 / peak;
      for (let i = 0; i < len; i++) data[i] *= norm;
    }
    return buf;
  };

  // 1. Carbon-monocoque cockpit early reflection cabinet (~72 ms)
  const cockConv = ctx.createConvolver();
  cockConv.normalize = false;
  cockConv.buffer = bakeIR(0.072, [
    [2.6, 0.55, 0.22], [3.8, 0.20, 0.52],
    [7.4, 0.36, 0.18], [9.1, 0.16, 0.34],
    [15.2, 0.22, 0.14], [19.8, 0.12, 0.20],
  ], 0.024, 2400, 0x51a7c3d1);
  const cockHp = filter(ctx, "highpass", 130, 0.707);
  const cockSend = gain(ctx, 0);
  vehicleOut.connect(cockHp).connect(cockConv).connect(cockSend);

  // 2. Open-air circuit trackside & barrier acoustic reflection space (~310 ms)
  const trackConv = ctx.createConvolver();
  trackConv.normalize = false;
  trackConv.buffer = bakeIR(0.310, [
    [11.5, 0.52, 0.18], [16.2, 0.16, 0.48],
    [29.0, 0.30, 0.22], [43.5, 0.18, 0.28],
    [68.0, 0.14, 0.12], [94.0, 0.09, 0.11],
  ], 0.095, 3100, 0x9e3779b9);
  const trackHp = filter(ctx, "highpass", 150, 0.707);
  const trackSend = gain(ctx, 0.08);
  const impactSend = gain(ctx, 0.36);
  vehicleOut.connect(trackHp);
  impactOut.connect(impactSend).connect(trackHp);
  trackHp.connect(trackConv).connect(trackSend);

  return { cockGain: cockSend.gain, trackGain: trackSend.gain, trackIn: trackHp, cockSend, trackSend };
}

// Give each contact patch a different offset in the same noise buffer.
// Duplicating a mono noise source at either pan position would collapse to mono.
function noiseVoice(ctx, buffer, destination, offset, hz, q, sources) {
  const src = ctx.createBufferSource();
  sources?.push(src);
  src.buffer = buffer;
  src.loop = true;
  const bp = filter(ctx, "bandpass", hz, q);
  const level = gain(ctx);
  src.connect(bp).connect(level).connect(destination);
  src.start(0, offset);
  return { frequency: bp.frequency, level: level.gain };
}

/** Drops what is planned for a parameter; the next target() is sent whatever its value. */
function cancel(param, t) { about(param).at = NaN; param.cancelScheduledValues?.(t); }
/** The same, but stays at the value of this moment. */
function hold(param, t, lo = -1e6, hi = 1e6) {
  about(param).at = NaN;
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else {
    const v = clamp(param.value, lo, hi);
    cancel(param, t);
    param.setValueAtTime(v, t);
  }
}
/** Glides to `value`. A change under half a percent (`tol`) of the last goal is not worth a message to the audio thread. */
function target(param, value, now, time = 0.035, tol = 0.005) {
  const v = clampParam(param, value), c = param._about;
  if (v === c.at || (v !== 0 && Math.abs(v - c.at) <= Math.max(tol * Math.abs(c.at), tol < 0.004 ? 0 : c.fine))) return;
  c.at = v;
  param.setTargetAtTime(v, Math.max(0, finite(now, 0)), Math.max(0.001, finite(time, 0.035)));
}

function discrete(param,value,t) {
  if (!param) return;
  const state=about(param);
  if (state.at===value) return;
  setParamAt(param,value,t);
  state.at=value;
}

function setParam(params, name, value, now, time = 0.02, tol = 0.005) {
  const map = params._byName || (params._byName = Object.create(null)), p = map[name] || (map[name] = params.get(name));
  if (p) target(p, value, now, time, tol);
}

/**
 * A group of sources that hangs in the graph only while it is wanted. Behind a loose gain nothing is computed: no
 * source, no filter, not even a worklet. (A worklet that is itself unplugged runs on.)
 */
class Branch {
  constructor(out, dest) { this.out = out; this.dest = dest; this.on = false; this.until = -1; }
  /** Wanted now and for `seconds` more. */
  wake(t, seconds = 2) {
    if (t + seconds > this.until) this.until = t + seconds;
    if (!this.on) { this.on = true; this.out.connect(this.dest); }
  }
  rest(t) {
    if (this.on && t > this.until) { this.on = false; this.out.disconnect(this.dest); }
  }
}

function transient(ctx, source, destination, t, level, duration, offset = 0, extraNode = null) {
  const peak = clamp(finite(level, 0), 0, 2);
  if (!(peak > 0.0002)) {
    extraNode?.disconnect();
    return;
  }
  const start = Math.max(0, finite(t, ctx.currentTime));
  const dur = clamp(finite(duration, 0.05), 0.012, 2);
  const attack = Math.min(0.002, dur * 0.3);
  const envelope = gain(ctx);
  setParamAt(envelope.gain, 0, start, 0, 2);
  rampLin(envelope.gain, peak, start + attack, 0.0002, 2);
  rampExp(envelope.gain, 0.0001, start + dur, 0.0001, 2);
  source.connect(envelope).connect(destination);
  if (offset > 0) source.start(start, offset);
  else source.start(start);
  source.stop(start + dur + 0.004);
  source.onended = () => {
    source.disconnect();
    envelope.disconnect();
    extraNode?.disconnect();
  };
}

function disconnectEventBus(bus) {
  if (!bus) return;
  if (bus.panner) bus.panner.disconnect();
  if (bus.metalMix) bus.metalMix.disconnect();
  if (bus.metalL) bus.metalL.disconnect();
  if (bus.metalR) bus.metalR.disconnect();
  if (bus.crushMix) bus.crushMix.disconnect();
  if (bus.crushL) bus.crushL.disconnect();
  if (bus.crushR) bus.crushR.disconnect();
  if (bus.extraMod) bus.extraMod.disconnect();
  if (bus.slotArr && bus.slot >= 0 && bus.slotArr[bus.slot] === bus.slotEnd) {
    bus.slotArr[bus.slot] = 0;
  }
}

function releaseEventVoice(bus, source, envelope, extraNode = null) {
  source.disconnect();
  envelope.disconnect();
  extraNode?.disconnect();
  if (bus && --bus.count <= 0) {
    disconnectEventBus(bus);
  }
}

function shapedOsc(ctx, bus, type, startHz, endHz, t, level, duration, attack = 0.002, destOverride = null) {
  const peak = clamp(finite(level, 0), 0, 1.5);
  if (!(peak > 0.0002)) return;
  const start = Math.max(0, finite(t, ctx.currentTime));
  const dur = clamp(finite(duration, 0.08), 0.012, 1.2);
  const atk = Math.min(clamp(finite(attack, 0.002), 0.001, 0.02), dur * 0.35);
  const nyq = nyquistCap(ctx);
  const f0 = clamp(finite(startHz, 120), 20, nyq);
  const f1 = clamp(finite(endHz, f0), 20, nyq);
  const osc = ctx.createOscillator();
  osc.type = type;
  setParamAt(osc.frequency, f0, start, 20, nyq);
  if (Math.abs(f1 - f0) > 0.5) rampExp(osc.frequency, f1, start + dur, 20, nyq);
  const env = gain(ctx);
  setParamAt(env.gain, 0, start, 0, 2);
  rampLin(env.gain, peak, start + atk, 0.0002, 2);
  rampExp(env.gain, 0.0001, start + dur, 0.0001, 2);
  osc.connect(env).connect(destOverride || bus.dest);
  bus.count++;
  osc.start(start);
  osc.stop(start + dur + 0.004);
  osc.onended = () => releaseEventVoice(bus, osc, env);
}

function shapedFmOsc(ctx, bus, dest, type, startHz, endHz, modRatio, modIndexHz, modDur, t, level, duration, attack = 0.0015) {
  const peak = clamp(finite(level, 0), 0, 1.5);
  if (!(peak > 0.0002)) return;
  const start = Math.max(0, finite(t, ctx.currentTime));
  const dur = clamp(finite(duration, 0.12), 0.012, 1.2);
  const atk = Math.min(clamp(finite(attack, 0.0015), 0.001, 0.02), dur * 0.35);
  const nyq = nyquistCap(ctx);
  const f0 = clamp(finite(startHz, 310), 20, nyq);
  const f1 = clamp(finite(endHz, f0), 20, nyq);
  const carrier = ctx.createOscillator();
  carrier.type = type;
  setParamAt(carrier.frequency, f0, start, 20, nyq);
  if (Math.abs(f1 - f0) > 0.5) rampExp(carrier.frequency, f1, start + dur, 20, nyq);

  // Brief inharmonic FM modulator bursts jagged sheet-metal sidebands on attack
  const mDur = clamp(finite(modDur, 0.045), 0.015, Math.min(0.12, dur));
  const mHz = clamp(f0 * finite(modRatio, 2.73), 30, nyq);
  const mIdx = clamp(finite(modIndexHz, f0 * 2.4), 10, Math.max(10, nyq * 0.35));
  const mod = ctx.createOscillator();
  mod.type = "sine";
  setParamAt(mod.frequency, mHz, start, 20, nyq);
  const fmGain = gain(ctx);
  setParamAt(fmGain.gain, mIdx, start, 0.1, nyq * 0.4);
  rampExp(fmGain.gain, 0.5, start + mDur, 0.1, nyq * 0.4);
  mod.connect(fmGain).connect(carrier.frequency);
  mod.start(start);
  mod.stop(start + mDur + 0.004);
  mod.onended = () => {
    mod.disconnect();
    fmGain.disconnect();
  };

  const env = gain(ctx);
  setParamAt(env.gain, 0, start, 0, 2);
  rampLin(env.gain, peak, start + atk, 0.0002, 2);
  rampExp(env.gain, 0.0001, start + dur, 0.0001, 2);
  carrier.connect(env).connect(dest || bus.dest);
  bus.count++;
  carrier.start(start);
  carrier.stop(start + dur + 0.004);
  carrier.onended = () => releaseEventVoice(bus, carrier, env);
}

function shapedNoise(ctx, buffer, bus, hz, q, t, level, duration, offset, attack = 0.002, destOverride = null, holdFrac = 0, holdLvl = 0.62) {
  const peak = clamp(finite(level, 0), 0, 1.5);
  if (!(peak > 0.0002)) return;
  const start = Math.max(0, finite(t, ctx.currentTime));
  const dur = clamp(finite(duration, 0.06), 0.006, 2.2);
  const atk = Math.min(clamp(finite(attack, 0.002), 0.001, 0.12), dur * 0.35);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  const bp = filter(ctx, "bandpass", hz, q);
  const env = gain(ctx);
  setParamAt(env.gain, 0, start, 0, 2);
  rampLin(env.gain, peak, start + atk, 0.0002, 2);
  if (holdFrac > 0.02 && dur > 0.025) {
    const holdT = Math.min(start + dur * 0.75, Math.max(start + atk + 0.002, start + dur * clamp(holdFrac, 0.05, 0.55)));
    rampLin(env.gain, peak * clamp(holdLvl, 0.15, 0.95), holdT, 0.0002, 2);
  }
  rampExp(env.gain, 0.0001, start + dur, 0.0001, 2);
  src.connect(bp).connect(env).connect(destOverride || bus.dest);
  bus.count++;
  const safeOff = ((finite(offset, 0) % 1.8) + 1.8) % 1.8;
  src.start(start, safeOff);
  src.stop(start + dur + 0.004);
  src.onended = () => releaseEventVoice(bus, src, env, bp);
}

function shapedFlutterNoise(ctx, buffer, bus, hz, q, t, level, duration, offset, attack = 0.035) {
  const peak = clamp(finite(level, 0), 0, 1.5);
  if (!(peak > 0.0002)) return;
  const start = Math.max(0, finite(t, ctx.currentTime));
  const dur = clamp(finite(duration, 0.5), 0.12, 1.5);
  const atk = Math.min(clamp(finite(attack, 0.035), 0.002, 0.10), dur * 0.25);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  const bp = filter(ctx, "bandpass", hz, q);
  const env = gain(ctx);
  setParamAt(env.gain, 0, start, 0, 2);
  rampLin(env.gain, peak, start + atk, 0.0002, 2);
  rampLin(env.gain, peak * 0.42, start + dur * 0.28, 0.0002, 2);
  rampLin(env.gain, peak * 0.86, start + dur * 0.46, 0.0002, 2);
  rampLin(env.gain, peak * 0.34, start + dur * 0.68, 0.0002, 2);
  rampLin(env.gain, peak * 0.56, start + dur * 0.80, 0.0002, 2);
  rampExp(env.gain, 0.0001, start + dur, 0.0001, 2);
  src.connect(bp).connect(env).connect(bus.dest);
  bus.count++;
  const safeOff = ((finite(offset, 0) % 1.8) + 1.8) % 1.8;
  src.start(start, safeOff);
  src.stop(start + dur + 0.004);
  src.onended = () => releaseEventVoice(bus, src, env, bp);
}

export class EngineAudio {
  constructor(mix = {}) {
    this.mix = {...MIX};
    this.setMix(mix);
    this.ctx = null;
    this.muted = false;
    this._built = false;
    this._branches = [];
    this._restAfter = 0;
    this._wet = 0;
    this._giveWay = 0;
    this.scene = this.score = "drive";
    this._auto = true;       // until the game names its scenes, they follow from setStill()
    this._driven = false;
    this._open = 1;          // whether the game itself is let through
    this._onScene = [];
    this._quietSince = -1;
    this._dozing = false;
    this._load = { from: 0, wall: 0, floor: Infinity, last: NaN, hits: [], changed: 0, under: -1 };
    this.listening = "headphones";
    this._lap = { t: 0, x: 0, rpm: 5200, gear: 3 };
    this._track = null;      // the circuit and what stands beside it: setSurroundings()
    this._profile = null;
    this._gravel = null;
    this._under = new Float32Array(4); this._onKerb = new Float32Array(4);
    this._kerbHit = new Float32Array(4);
    this._ribHz = new Float32Array(4).fill(-1);
    this._ribSign = new Int8Array(4);
    this.echo = null;
    this._light = 0; // 0 everything, 1 fewer cars placed, 2 no rooms and echoes: see _watchLoad()
    this._teeth = gearTeeth();
    this._ratios = GEAR_RATIOS;
    this._air = new Breeze(7);
    this._lastRpm = this._blip = this._gripAt = this._cutAt = this._cutGear = 0; this._cutting = false; // see _hearShift()
    this._field = new RivalField(); // the other cars
    this.trackside = new TracksideRecordings(this);
    this.contacts = new ContactRecordings(this);
    this.surfaces = new SurfaceRecordings(this);
    this.service = new ServiceRecordings(this);
    this.events = new EventRecordings(this);
    this._nearRival = Infinity;
    this.tires = [{ rumble: 0 }, { rumble: 0 }, { rumble: 0 }, { rumble: 0 }]; // voices are added without a worklet
    this.prevComp = new Float32Array(4);
    this.brakeHeat = new Float32Array([0.18, 0.18, 0.14, 0.14]);
    this._cornerSlips = new Float32Array(4);
    this._cornerLoads = new Float32Array(4);
    this._cornerLocks = new Float32Array(4);
    this._cornerPreLocks = new Float32Array(4);
    this._cornerBite = new Float32Array(4);
    this._contactAudio = new ContactAudio();
    this._cornerRolls = new Float32Array(4);
    this._cornerComps = new Float32Array(4);
    this._cornerDComps = new Float32Array(4);
    this._cornerTemps = new Float32Array([80, 80, 80, 80]);
    this._marbleLevel = 0;
    this.kerbThudAfter = new Float64Array(2);
    // Pre-allocated crash / detach / debris rate-limiting & voice-cap buffers (zero hot-loop allocs)
    this._impactSlots = new Float64Array(6);
    this._impactMatAfter = new Float64Array(7);
    this._detachSlots = new Float64Array(4);
    this._detachAfter = new Float64Array(2);
    this._debrisSlots = new Float64Array(4);
    this._debrisAfter = 0;
    this._blowoutAfter = 0;
    this._sparkTickAfter = 0;
    this._steamSputterAfter = 0;
    this._fireCrackleAfter = 0;
    this._noiseSalt = 0;
    this._damageScrape = 0;
    this._damageRadiator = 0;
    this._damageEngine = 0;
    this._damageSpeed = 0;
    this._scrapeActive = false;
    this._steamActive = false;
    this._fireActive = false;
    this._scrapeZeroPending = false;
    this._steamZeroPending = false;
    this._fireZeroPending = false;
    this._misfirePhase = 0;
    this._stall = 0; // seconds a broken engine has stood still
    this._misfireMul = 1;
    this._misfirePopAfter = 0;
    this._crowdBurst = 0;
    this._crowdBurstApplause = 0;
    this._crowdBurstDecay = 0.45;
    this._crowdHornTimer = 0;
    this._crowdHornLevel = 0;
    this._crowdBurstPan = 0;
    this._crowdVisual = 0;
    // Negative / surprise crowd reactions (gasp, dismay, panic) + rhythmic chant bed
    this._crowdGasp = 0;
    this._crowdDismay = 0;
    this._crowdPanic = 0;
    this._crowdChant = 0;
    this._crowdChantHold = 0;
    this._crowdReactPan = 0;
    this._crowdShock = 0;
    this._crowdGaspKick = false;
    this._crowdDismayKick = false;
    this._radioPreviewOpen = false;
    this._prevSpeed = 0;
    this._decelG = 0;
    this._shiftLash = 0;
    this._prevOpening = 0;
    this.lastPopIntensity = 0;
    this._exhaustPopAfter = 0;
    this._gridRpm = 900;
    this._gridLimDrop = false;
    this._radioClickAfter = 0;
    this._prevDrsOpen = false;
    this._drsClickAfter = 0;
    this._shiftPipArmed = true;
    this._shiftPipAfter = 0;
    this._overRevPipAfter = 0;
    this._shiftPipGear = null;
    this._radioDuckActive = false;
    this._carContactAfter = 0;
    this._pitCrowdDipEnd = 0;
    this._cornerGunAfter = new Float64Array(4);
    this._pitKlaxonAfter = 0;
    this._radioChimeAfter = 0;
    this._rainDropAfter = new Float64Array(2);
    this._rainPatterActive = false;
    this._lx = 0;
    this._ly = 0;
    this._lz = 0;
    this._lfx = 0;
    this._lfy = 0;
    this._lfz = -1;
    this._lux = 0;
    this._luy = 1;
    this._luz = 0;
    this._lrx = 1;
    this._lry = 0;
    this._lrz = 0;
    this._listenerSet = false;
    this._pose = { set: false, x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1, rx: 1, ry: 0, rz: 0 };
    this._ear = { x: 0, y: 0, z: 0 };
    this._ownHitAt = -1;
    this.incident = null; // crash and trackside processors, once their module has loaded
    this.places = null;   // the stands, banks and camps nearby, heard from where they are
    this._crowdZones = null;
    this._campRadios = [];
    this._emitterLists = [null, this._campRadios];
    this._crowdMood = { hush: 0, worry: 0, hushFrom: -1, hushTo: -1, glad: 0, gladIn: 0, gladLeft: 0, gladPan: 0, gladPos: null };
    this.resetMotion();
  }

  setMix(changes) {
    for (const key of Object.keys(MIX)) {
      if (!Number.isFinite(changes?.[key])) continue;
      this.mix[key] = clamp(changes[key]);
      if (this.channels?.[key]) target(this.channels[key].gain, this.mix[key], this.ctx.currentTime, 0.016);
    }
    this.trackside?.sync();
    this.contacts?.sync();
    this.surfaces?.sync();
    this.service?.sync();
  }

  /** Ratios by gear, reverse first, as the drivetrain has them: the gear whine follows. */
  setGearRatios(ratios) { this._teeth = gearTeeth(ratios); this._ratios = ratios; }

  /**
   * The finished circuit: from here the echoes know the walls and the tyres the ground. `gravelMask` has two values per
   * station of the centre line (left, right), 1 for gravel; `roofs` are gantries and bridges that nothing can hit.
   */
  setSurroundings(track, colliders = null, { gravelMask = null, roofs = null, runoff = null } = {}) {
    this._track = track || null;
    this._gravel = gravelMask;
    this._profile = track ? buildAcoustics(track, colliders, roofs) : null;
    this.trackside.world(track ? colliders : null);
    this.contacts.world(track ? colliders : null, track?.props);
    this.surfaces.world(track, runoff ?? undefined, gravelMask);
    this._ribSign.fill(2); // force a fresh start or a clear on the next update
    if (this.echo) this.echo.at = -1;
  }

  /** `keepIncident`: a car that merely stands still must not cut off the wreck settling around it. */
  resetMotion(keepRivals = false, keepIncident = false) {
    this.detail?.clear();
    this.surfaces.clear();
    this.service.clear();
    this.events.clear();
    if (!keepIncident) {
      this.incident?.clear();
      this.trackside.clear();
      this.contacts.clear();
    }
    this.prevGear = null;
    this.liftArmed = false;
    this.popAfter = this.blipEnd = 0;
    this.brakePopAfter = 0;
    this.lastPopIntensity = 0;
    this._lastRpm = this._blip = this._gripAt = 0; this._cutting = false;
    this._exhaustPopAfter = 0;
    this._gridRpm = 900;
    this._gridLimDrop = false;
    this.kerbThudAfter[0] = 0;
    this.kerbThudAfter[1] = 0;
    this.wasDriving = false;
    this.prevTick = null;
    this._impactSlots.fill(0);
    this._impactMatAfter.fill(0);
    this._detachSlots.fill(0);
    this._detachAfter.fill(0);
    this._debrisSlots.fill(0);
    this._debrisAfter = 0;
    this._blowoutAfter = 0;
    this._sparkTickAfter = 0;
    if (!keepIncident) this._steamSputterAfter = this._fireCrackleAfter = 0; // cleared every frame they would buzz
    this._cornerDComps.fill(0);
    this._cornerLocks.fill(0);
    this._ribSign.fill(2);
    this._marbleLevel = 0;
    this._misfirePhase = 0;
    this._misfireMul = 1;
    this._misfirePopAfter = 0;
    this._prevSpeed = 0;
    this._decelG = 0;
    this._shiftLash = 0;
    this._prevOpening = 0;
    this._prevDrsOpen = false;
    this._drsClickAfter = 0;
    this._shiftPipArmed = true;
    this._shiftPipAfter = 0;
    this._overRevPipAfter = 0;
    this._shiftPipGear = null;
    this._carContactAfter = 0;
    this._cornerGunAfter.fill(0);
    this._pitKlaxonAfter = 0;
    this._radioChimeAfter = 0;
    this._rainDropAfter.fill(0);
    this._rainPatterActive = false;
    // A motion reset (idle, camera cut or rewind) can land mid-call.
    // Keep the intercom's priority until the owner releases it.
    if (!this._activeRadioVoiceSrc && !keepIncident) this._radioDuckActive = false;
    if (!this._radioDuckActive && this.ctx && this.radioDuck) {
      target(this.radioDuck.gain, 1, this.ctx.currentTime, 0.025);
      if (this.standDuck) target(this.standDuck.gain, 1, this.ctx.currentTime, .09);
      if (this.musicDuck) target(this.musicDuck.gain, 1, this.ctx.currentTime, .09);
      if (this.tyreRadio) target(this.tyreRadio.gain, 1, this.ctx.currentTime, 0.025);
    }
    if (!keepIncident) this.setDamageState(0, 0, 0, 0, false);
    if (!keepRivals) this.updateRivals(null, 0, true);
    if (this.ctx && this.wallAir) {
      const t = this.ctx.currentTime;
      target(this.wallAir[0].level, 0, t, 0.03);
      target(this.wallAir[1].level, 0, t, 0.03);
    }
    if (this.ctx && this.circuitAir) {
      target(this.circuitAir.level, 0, this.ctx.currentTime, 0.04);
    }
    if (this.engineSlow) target(this.engineSlow.gain, 1, this.ctx.currentTime, 0.1);
    if (this.ctx && this.tvWhoosh) {
      target(this.tvWhoosh.level, 0, this.ctx.currentTime, 0.03);
    }
    if (this.ctx && this.vehiclePan) {
      target(this.vehiclePan.pan, 0, this.ctx.currentTime, 0.03);
    }
    if (this.ctx && this.klaxonEnv) {
      const t = this.ctx.currentTime;
      cancel(this.klaxonEnv, t);
      setParamAt(this.klaxonEnv, 0, t, 0, 1);
    }
    if (this.ctx && this.rfChimeEnv1 && this.rfChimeEnv2) {
      const t = this.ctx.currentTime;
      cancel(this.rfChimeEnv1, t);
      cancel(this.rfChimeEnv2, t);
      setParamAt(this.rfChimeEnv1, 0, t, 0, 1);
      setParamAt(this.rfChimeEnv2, 0, t, 0, 1);
    }
    if (this.ctx && this.rainPatter) {
      const t = this.ctx.currentTime;
      for (let i = 0; i < this.rainPatter.length; i++) {
        const rp = this.rainPatter[i];
        cancel(rp.env, t);
        setParamAt(rp.env, 0, t, 0, 1);
        target(rp.bedGain, 0, t, 0.03);
      }
    }
  }

  /**
   * Builds the whole sound while the game loads, in slices of a few milliseconds. Nothing sounds until resume(), so the
   * first click has nothing left to do but let the clock run.
   */
  prepare() {
    if (MUTE) return Promise.resolve(false);
    if (this._prepared || (this._built && this.ready)) return this._prepared || this.ready;
    this._create();
    if (this.ctx.state === "running" && !this._awake) this.ctx.suspend().catch(() => {});
    return (this._prepared = (async () => {
      while (!this._built) {
        this._work(4);
        await new Promise((r) => setTimeout(r, 0));
      }
      await this.ready;
    })());
  }

  /** For the first click and every return to the game. */
  resume() {
    if (MUTE) return;
    this._awake = true;
    if (!this.ctx) this.prepare();
    this._wake();
  }

  /** resume(), but without a prepare() before it everything is built at once. */
  start() {
    if (MUTE) return;
    this._awake = true;
    if (!this.ctx) this._create();
    if (!this._built && !this._prepared) this._work(Infinity);
    this._wake();
  }

  _wake() {
    this._dozing = false;
    this._quietSince = -1;
    this._load.last = NaN;
    if (!this.ctx || this.ctx.state === "closed" || !this._awake) return;
    // Optional timbre layer. A cold or missing module leaves the existing graph intact.
    if (!this.detailReady && this.ctx.createStereoPanner) {
      this.detailReady = import(new URL("./sound-detail.js", import.meta.url).href)
        .then(({Detail}) => this.detail = new Detail(this)).catch(() => null);
    }
    if (this._faded && this.toLimiter) {
      this._faded = false;
      cancel(this.toLimiter.gain, this.ctx.currentTime);
      target(this.toLimiter.gain, 0.25, this.ctx.currentTime, 0.03);
    }
    if (this.ctx.state !== "running") this.ctx.resume().catch(() => {});
    if (!this._timer) { this._timer = setInterval(() => this._tick(), 50); this._timer.unref?.(); }
  }

  /** Fades out within 80 ms and stops the audio engine: for a hidden tab. resume() brings it back. */
  sleep() {
    this.trackside.clear();
    this.contacts.clear();
    this.detail?.clear();
    this.surfaces.clear();
    this.service.clear();
    this.events.clear();
    clearInterval(this._timer); this._timer = 0;
    if (!this.ctx || this.ctx.state !== "running") return Promise.resolve();
    const g = this.toLimiter?.gain;
    if (g) { hold(g, this.ctx.currentTime); target(g, 0, this.ctx.currentTime, 0.02); }
    this._asleep = (this._asleep || 0) + 1;
    const turn = this._asleep;
    this._faded = true;
    return new Promise((done) => setTimeout(() => {
      if (turn === this._asleep && !this._timer) this.ctx.suspend().catch(() => {});
      done();
    }, 80));
  }

  _create() {
    this.ctx = new AudioContext();
    this._job = this._build();
  }

  _work(ms) {
    const until = performance.now() + ms;
    while (!this._built && performance.now() < until) if (this._job.next().done) { this._built = true; this._job = null; }
  }

  /** The graph. Every `yield` ends a piece of work short enough to fit between two frames. */
  *_build() {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this.master = gain(ctx);
    const ch = this.channels = {};
    for (const key of Object.keys(MIX)) ch[key] = gain(ctx, this.mix[key]);
    // Only a limiter stands behind the mix. It is transparent up to -4.4 dB, which nothing but a crash goes beyond,
    // and rounds off softly below -1 dB true peak.
    const masterLimit = ctx.createWaveShaper();
    masterLimit.curve = Float32Array.from({ length: 4097 }, (_, i) => {
      const x = (i / 2048 - 1) * 4, ax = Math.abs(x);
      return ax <= 0.6 ? x : Math.sign(x) * (0.6 + 0.24 * Math.tanh((ax - 0.6) / 0.24));
    });
    masterLimit.oversample = "2x";
    // The resampling filter of the limiter rings a little on a full-scale crash: a plain ceiling catches it
    const ceiling = ctx.createWaveShaper();
    ceiling.curve = Float32Array.from({ length: 2049 }, (_, i) => clamp(i / 1024 - 1, -0.87, 0.87));
    // A shaper only knows -1..1: with a quarter in front its curve covers four times full scale
    this.toLimiter = gain(ctx, 0.25);
    this.bus = gain(ctx, LEVEL.sum);
    this.bus.connect(this.master).connect(ch.master).connect(this.toLimiter).connect(masterLimit).connect(ceiling).connect(ctx.destination);
    this.masterOut = ceiling;
    // For the night: quiet parts up, loud ones and the lowest octaves down
    const nightShelf = filter(ctx, "lowshelf", 130, 0.7);
    nightShelf.gain.value = -9;
    this.nightIn = gain(ctx, 1);
    this.nightOut = gain(ctx, 0);
    if (ctx.createDynamicsCompressor) {
      const press = ctx.createDynamicsCompressor();
      press.threshold.value = -34; press.knee.value = 14; press.ratio.value = 6; press.attack.value = 0.004; press.release.value = 0.28;
      this.nightIn.connect(nightShelf).connect(press).connect(this.nightOut);
    } else this.nightIn.connect(nightShelf).connect(this.nightOut);
    // Music comes in at -16.5 LUFS and leaves at -24 with its slider in the middle. Menu sounds have their level already.
    this.musicOut = gain(ctx, 0);
    this.musicDuck = gain(ctx, 1);
    this.musicOut.connect(this.musicDuck).connect(ch.music).connect(this.master);
    this.uiOut = gain(ctx, 1 / (MASTER * MIX.master));
    this.uiOut.connect(this.master);
    // Behind the menus: the crowd from far off, a breeze and a car somewhere on the circuit
    this.menuAir = gain(ctx, 0);
    this.menuBranch = this._branch(this.menuAir, this.master);
    const vehicle = gain(ctx, 1);
    this.distanceGain = vehicle.gain;
    this.distanceFilter = filter(ctx, "lowpass", nyquistCap(ctx), 0.68);
    this.cameraBodyEq = filter(ctx, "peaking", 170, 0.85);
    this.cameraBodyEq.gain.value = 0;
    this.cameraAirShelf = filter(ctx, "highshelf", 3400, 0.707);
    this.cameraAirShelf.gain.value = 0;
    this.vehiclePan = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    this.playback = gain(ctx, 1);
    this.radioDuck = gain(ctx, 1);
    const vehiclePostEq = this.vehiclePan
      ? vehicle.connect(this.distanceFilter).connect(this.cameraBodyEq).connect(this.cameraAirShelf).connect(this.vehiclePan)
      : vehicle.connect(this.distanceFilter).connect(this.cameraBodyEq).connect(this.cameraAirShelf);
    vehiclePostEq.connect(this.playback);
    // Beside the track the road throws the sound back once more. Between the seats of the own car it does not matter.
    this.roadEcho = null;
    if (ctx.createDelay) {
      const later = ctx.createDelay(0.02), off = gain(ctx, 0);
      this.roadBranch = this._branch(off, this.vehiclePan || this.playback);
      this.cameraAirShelf.connect(later).connect(off);
      this.roadEcho = { later: later.delayTime, level: off.gain };
    }
    // While the car is silent (menus, a still picture) the whole of it hangs loose and costs nothing
    this.ownBranch = this._branch(this.playback, this.radioDuck);
    this.ownBranch.wake(t);
    // The car itself, against the open country around it (its reverberation is taken off before this)
    this.ownDirect = gain(ctx, 1);
    this.radioDuck.connect(this.ownDirect).connect(this.bus);
    yield;
    // Four groups: the own power unit, tyres and wind, the world around, and the voices in the ear
    this.engineBus = gain(ctx, 1);
    this.engineSlow = gain(ctx, 1); // gives way to the tyres at the limit and to a car alongside
    this.engineBus.connect(this.engineSlow).connect(vehicle);
    this.tyreBus = gain(ctx, 1);
    this.tyreBus.connect(vehicle);
    this.ownSource = gain(ctx, LEVEL.own);
    this.ownSource.connect(this.engineBus);
    ch.gears.connect(this.engineBus);
    ch.tires.connect(this.tyreBus);
    this.roadWeather = gain(ctx, 1);
    ch.road.connect(this.roadWeather).connect(this.tyreBus);

    // Dedicated soft-clipped impact & damage bus (independent of Road & wind slider,
    // routed into master mute + master mix chain so setMuted/mix.master/setStill silence cleanly).
    this.impactBus = gain(ctx, 1);
    const impactClip = this.impactClip = ctx.createWaveShaper();
    const impK = 1.45;
    const invImpTanh = 1 / Math.tanh(impK);
    impactClip.curve = Float32Array.from({ length: 1024 }, (_, i) => {
      const x = (i * 2) / 1023 - 1;
      return Math.tanh(x * impK) * invImpTanh;
    });
    impactClip.oversample = "2x";
    const impactOut = gain(ctx, 1.26);
    this.impactGate = gain(ctx, 1);
    this.impactRadio = gain(ctx, 1);
    this.impactPresence = filter(ctx, "highshelf", 800, 0.7);
    this.impactBus.connect(impactClip).connect(impactOut).connect(this.impactPresence).connect(this.impactRadio).connect(this.impactGate)
      .connect(gain(ctx, LEVEL.impact)).connect(this.master);

    // Pre-allocated shared harsh asymmetric sheet-metal WaveShaper(s) (hot crumpled sheet-metal drive, zero per-impact allocs)
    const metalCurve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      const driven = x * 4.4 + 0.56 * x * x - 0.42 * x * x * x;
      return clamp(Math.tanh(driven) - 0.18 * Math.sin(x * Math.PI * 1.75) * Math.abs(x), -1, 1);
    });
    const makeMetalShaper = (dest) => {
      const shaper = ctx.createWaveShaper();
      shaper.curve = metalCurve;
      shaper.oversample = "2x";
      const dcBlock = filter(ctx, "highpass", 45, 0.707);
      const trim = gain(ctx, 0.76);
      shaper.connect(dcBlock).connect(trim).connect(dest);
      return shaper;
    };
    this.metalClip = makeMetalShaper(this.impactBus);
    if (ctx.createStereoPanner) {
      const mpL = ctx.createStereoPanner();
      mpL.pan.value = -0.85;
      mpL.connect(this.impactBus);
      const mpR = ctx.createStereoPanner();
      mpR.pan.value = 0.85;
      mpR.connect(this.impactBus);
      this.metalClipL = makeMetalShaper(mpL);
      this.metalClipR = makeMetalShaper(mpR);
    } else {
      this.metalClipL = null;
      this.metalClipR = null;
    }

    yield;
    // Pre-allocated heavy warm low-end chassis-crush saturator (38–150 Hz deceleration slam, zero per-impact allocs)
    const crushCurve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return clamp(Math.tanh(x * 2.5 + 0.24 * x * x), -1, 1);
    });
    const makeCrushShaper = (dest) => {
      const shaper = ctx.createWaveShaper();
      shaper.curve = crushCurve;
      shaper.oversample = "2x";
      const dcBlock = filter(ctx, "highpass", 26, 0.707);
      const trim = gain(ctx, 0.88);
      shaper.connect(dcBlock).connect(trim).connect(dest);
      return shaper;
    };
    this.chassisClip = makeCrushShaper(this.impactBus);
    if (ctx.createStereoPanner) {
      const cpL = ctx.createStereoPanner();
      cpL.pan.value = -0.68;
      cpL.connect(this.impactBus);
      const cpR = ctx.createStereoPanner();
      cpR.pan.value = 0.68;
      cpR.connect(this.impactBus);
      this.chassisClipL = makeCrushShaper(cpL);
      this.chassisClipR = makeCrushShaper(cpR);
    } else {
      this.chassisClipL = null;
      this.chassisClipR = null;
    }

    yield;
    this.engineDuck = gain(ctx, 1);
    const pipe = filter(ctx, "highpass", 34, 0.707);
    const drive = gain(ctx, 0.62);
    const saturate = ctx.createWaveShaper();
    const invSatNorm = 1 / Math.tanh(1.55 * 1.14);
    saturate.curve = Float32Array.from({ length: 2049 }, (_, i) => {
      const x = i / 1024 - 1;
      return Math.tanh(1.55 * (x + 0.14 * x * x)) * invSatNorm;
    });
    saturate.oversample = "2x";
    const postSatDC = filter(ctx, "highpass", 28, 0.707);
    const body = filter(ctx, "peaking", 148, 0.82);
    body.gain.value = 1.6;
    const pipePresence = filter(ctx, "peaking", 1050, 0.72);
    pipePresence.gain.value = 1.8;
    const cutoff = filter(ctx, "lowpass", 2600, 0.58);
    const pipeLevel = gain(ctx, 0.15);
    pipe.connect(drive).connect(saturate).connect(postSatDC)
      .connect(body).connect(pipePresence).connect(cutoff)
      .connect(pipeLevel).connect(ch.exhaust).connect(this.engineDuck);
    this.exhaustFormantIn = body;
    this.pipeBodyFreq = body.frequency;
    this.pipeBodyGain = body.gain;
    this.pipePresenceFreq = pipePresence.frequency;
    this.pipePresenceGain = pipePresence.gain;
    this.drive = drive.gain;
    this.cutoff = cutoff.frequency;
    this.pipeLevel = pipeLevel.gain;
    // Wideband pressurized overhead carbon-snorkel airbox strip (`inlet`, Output 1)
    const intakeIn = gain(ctx, 1);
    const intakeHp = filter(ctx, "highpass", 48, 0.707);
    const airboxLow = filter(ctx, "peaking", 142, 0.88);
    airboxLow.gain.value = 1.2;
    const runner = filter(ctx, "peaking", 560, 0.78);
    runner.gain.value = 2.6;
    const intakeLp = filter(ctx, "lowpass", 7600, 0.68);
    const induction = gain(ctx);
    intakeIn.connect(intakeHp).connect(airboxLow).connect(runner).connect(intakeLp).connect(induction);
    induction.connect(ch.intake).connect(this.engineDuck);
    this.induction = induction.gain;
    this.runner = runner.frequency;
    this.intakeCutoff = intakeLp.frequency;
    this.airboxLowFreq = airboxLow.frequency;
    // Always-alive Power Unit auxiliary strip (`aux`, Output 2):
    // turbocharger compressor blade-pass whistle & surge flutter, 350 kW MGU-K deploy/regen SiC
    // inverter whine, 500-bar piezo direct-injection ticks & pneumatic nitrogen valvetrain chatter.
    // Bypasses `this.induction` so subtle idle, lift-off & braking layers stay alive at throttle = 0.
    const auxIn = gain(ctx, 1);
    const auxHp = filter(ctx, "highpass", 95, 0.707);
    const auxPeak = filter(ctx, "peaking", 3500, 0.82);
    auxPeak.gain.value = 1.2;
    const auxLp = filter(ctx, "lowpass", 10200, 0.70);
    const auxLevel = gain(ctx, 0.32);
    auxIn.connect(auxHp).connect(auxPeak).connect(auxLp).connect(auxLevel).connect(ch.intake);
    this.auxPeakFreq = auxPeak.frequency;
    this.auxPeakGain = auxPeak.gain;
    this.auxCutoff = auxLp.frequency;
    this.auxLevel = auxLevel.gain;
    this._lastCam = "chase";
    this.revTarget = 900;
    this.loadTarget = 0;
    this.brakeBus = gain(ctx, 1.38);
    const brakeTrim = gain(ctx, 0.36); // the engine and its downshifts lead in a braking zone, the discs growl below
    brakeTrim.connect(ch.tires);
    this.brakeBranch = this._branch(this.brakeBus, brakeTrim);
    this.tyreTrim = gain(ctx, 1.4); // the engine fills the middle of the spectrum: a tyre has to speak up to warn in time
    // The intercom ducks the car by 4 dB. Preserve the loaded contact
    // sound while letting engine, wind, road and brake noise recede.
    this.tyreRadio = gain(ctx, 1);
    this.tyreTrim.connect(this.tyreRadio).connect(ch.tires);
    this.brakeFallbackGate = gain(ctx, 0);
    this.brakeFallbackGate.connect(ch.tires);
    this.crowdBus = gain(ctx, 1);
    this.crowdGate = gain(ctx, 1);
    this.standDuck = gain(ctx, 1);
    this.terrace = gain(ctx, 1);
    this.crowdBus.connect(this.standDuck).connect(ch.crowd).connect(this.terrace).connect(this.crowdGate).connect(this.bus);
    ch.crowd.connect(filter(ctx, "lowpass", 950, 0.6)).connect(gain(ctx, 0.20)).connect(this.menuAir);
    yield;

    // The other cars: own level, not touched by the player's exhaust, engine duck or camera distance
    this.rivalOut = gain(ctx, LEVEL.rivals);
    this.rivalOut.connect(ch.rivals).connect(this.playback);
    ch.rivals.connect(gain(ctx, 0.55)).connect(this.menuAir);
    this.rivalBus = gain(ctx, 1); // where the stand-ins of _buildRivalVoices() play
    this.rivalHp = filter(ctx, "highpass", 95, 0.707);
    this.rivalMudCut = filter(ctx, "peaking", 260, 1.05);
    this.rivalMudCut.gain.value = -2.2;
    this.rivalBus.connect(this.rivalHp).connect(this.rivalMudCut);
    this.standInBranch = this._branch(this.rivalMudCut, ch.rivals);

    // Everything placed in the scene that is not a racing car: sirens, crews, camps, wrecks. One low-pass and
    // level stand for the cockpit around the listener.
    this.crashOwn = gain(ctx, .51);
    const crashCabin = filter(ctx, "highshelf", 1650, .7);
    crashCabin.gain.value = -3.5;
    this.crashOwn.connect(crashCabin).connect(this.impactBus);
    this.worldBus = gain(ctx, 1);
    this.worldAir = filter(ctx, "lowpass", OUTSIDE_OPEN[0], 0.6);
    this.worldLevel = gain(ctx, 1);
    this.worldBus.connect(this.worldAir).connect(this.worldLevel).connect(this.playback);

    const hasWorklet = !!(ctx.audioWorklet && typeof AudioWorkletNode !== "undefined");
    yield;
    this.tiresFallbackGate = gain(ctx, hasWorklet ? 0 : 1);
    this.tiresFallbackGate.connect(this.tyreRadio);
    this.roadFallbackGate = gain(ctx, hasWorklet ? 0 : 1);
    this.roadFallbackGate.connect(ch.road);
    this.ready = this.connectEngine(
      hasWorklet, pipe, intakeIn, this.brakeBus, this.brakeFallbackGate,
      this.tyreTrim, ch.road, this.tiresFallbackGate, this.roadFallbackGate, this.crowdBus, auxIn
    );

    // Keep the rev cut at audio rate even at low display frame rates.
    const chop = ctx.createOscillator();
    chop.frequency.value = 15;
    chop.start(t);
    this.chopFreq = chop.frequency;
    const depth = gain(ctx);
    const limiter = gain(ctx, 1);
    this.engineDuck.connect(limiter).connect(this.ownSource);
    chop.connect(depth).connect(limiter.gain);
    this.limiter = limiter.gain;
    this.depth = depth.gain;

    this.wallRefl = reflections(ctx, limiter, this.ownSource);
    yield;
    this.spaces = createAcousticSpaces(ctx, this.radioDuck, impactOut);
    if (this.spaces) {
      yield;
      if (ctx.createDelay) this.echo = new EchoField(ctx, this.radioDuck, this.ownDirect);
      this.cockBranch = this._branch(this.spaces.cockSend, this.bus);
      this.trackBranch = this._branch(this.spaces.trackSend, this.bus);
    }
    if (this.spaces) this.worldLevel.connect(gain(ctx, 0.8)).connect(this.spaces.trackIn);

    yield;
    // Multi-harmonic straight-cut sequential dogbox whine (1x + 2x + 3x tooth mesh
    // + 0.5x diff pinion + broadband tooth-mesh grit) with pre-shaper shaft-order
    // eccentricity AM through asymmetric tooth-mesh shaping & stationary
    // magnesium-casing formants (drive vs coast flank).
    const gearAmMod = gain(ctx, 1.0);
    const gearShaftLfo = ctx.createOscillator();
    gearShaftLfo.type = "sine";
    gearShaftLfo.frequency.value = 40;
    gearShaftLfo.start(t);
    const gearShaftDepth = gain(ctx, 0.30);
    gearShaftLfo.connect(gearShaftDepth).connect(gearAmMod.gain);
    // No gear runs perfectly round: each turn of the shaft pulls the note a little up and down
    const gearRunOut = gain(ctx, 89);
    gearShaftLfo.connect(gearRunOut);

    const gearShaper = ctx.createWaveShaper();
    gearShaper.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return Math.tanh(1.85 * (x + 0.26 * x * x));
    });
    gearShaper.oversample = "2x";
    const gearBody = filter(ctx, "bandpass", 1340, 1.32);
    const gearCasePeak = filter(ctx, "peaking", 2150, 1.5);
    gearCasePeak.gain.value = 1.2;
    this.gearCaseFreq = gearCasePeak.frequency;
    this.gearCaseGain = gearCasePeak.gain;
    const gearWarmLp = filter(ctx, "lowpass", 5200, 0.72);
    const gearLevel = gain(ctx);
    gearAmMod.connect(gearShaper).connect(gearBody).connect(gearCasePeak).connect(gearWarmLp).connect(gearLevel).connect(ch.gears);

    const gear1 = ctx.createOscillator();
    gear1.type = "triangle";
    gear1.frequency.value = 260;
    gear1.start(t);
    if (gear1.detune) gearRunOut.connect(gear1.detune);
    const gear1Gain = gain(ctx, 0.66);
    gear1.connect(gear1Gain).connect(gearAmMod);

    const gear2 = ctx.createOscillator();
    gear2.type = "sine";
    gear2.frequency.value = 520;
    gear2.start(t);
    if (gear2.detune) gearRunOut.connect(gear2.detune);
    const gear2Gain = gain(ctx, 0.22);
    gear2.connect(gear2Gain).connect(gearAmMod);

    const gear3 = ctx.createOscillator();
    gear3.type = "sine";
    gear3.frequency.value = 780;
    gear3.start(t);
    const gear3Gain = gain(ctx, 0.05);
    gear3.connect(gear3Gain).connect(gearAmMod);

    const gearPinion = ctx.createOscillator();
    gearPinion.type = "triangle";
    gearPinion.frequency.value = 130;
    gearPinion.start(t);
    const gearPinionGain = gain(ctx, 0.58);
    gearPinion.connect(gearPinionGain).connect(gearAmMod);

    this.gearPitch = gear1.frequency;
    this.gear2Pitch = gear2.frequency;
    this.gear2Level = gear2Gain.gain;
    this.gear3Pitch = gear3.frequency;
    this.gear3Level = gear3Gain.gain;
    this.gearShaftFreq = gearShaftLfo.frequency;
    this.gearPinionPitch = gearPinion.frequency;
    this.gearBodyFreq = gearBody.frequency;
    this.gearBodyQ = gearBody.Q;
    this.gearLevel = gearLevel.gain;

    yield;
    // Wind and breeze run on these for minutes. Two seconds going round can be heard, seven cannot.
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 5, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    // Seeded xorshift32 white noise: identical texture every session, so mixes and
    // offline audio regressions are reproducible (perceptually the same as Math.random()).
    let noiseSeed = 0x9e3779b9;
    for (let i = 0; i < samples.length; i++) {
      noiseSeed ^= noiseSeed << 13; noiseSeed ^= noiseSeed >>> 17; noiseSeed ^= noiseSeed << 5;
      samples[i] = ((noiseSeed >>> 0) / 4294967296) * 2 - 1;
      if ((i & 32767) === 32767) yield;
    }
    this.noiseBuf = buffer;
    this._noiseReady?.();
    this._noiseReady = null;

    // Pre-baked pink-tilted & sparse composite-fracture buffers for organic crashes,
    // metallic tarmac scraping, and pressurized radiator steam (created once; zero drive allocs).
    const dmgLen = Math.max(1024, Math.round(ctx.sampleRate * 2));
    const pinkBuf = this.pinkBuf = ctx.createBuffer(1, Math.max(1024, Math.round(ctx.sampleRate * 7)), ctx.sampleRate);
    const pink = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, ps = 0x51a7c3d1;
    for (let i = 0; i < pink.length; i++) {
      ps ^= ps << 13; ps ^= ps >>> 17; ps ^= ps << 5;
      const w = ((ps >>> 0) / 2147483648) - 1;
      b0 = 0.99765 * b0 + w * 0.0990460;
      b1 = 0.96300 * b1 + w * 0.2965164;
      b2 = 0.57000 * b2 + w * 1.0526913;
      pink[i] = clamp((b0 + b1 + b2 + w * 0.1848) * 0.22, -1, 1);
      if ((i & 16383) === 16383) yield;
    }
    const crackleBuf = this.crackleBuf = ctx.createBuffer(1, dmgLen, ctx.sampleRate);
    const crackle = crackleBuf.getChannelData(0);
    let snap = 0, micro = 0, lp = 0, cs = 0x9e3779b9;
    for (let i = 0; i < crackle.length; i++) {
      cs ^= cs << 13; cs ^= cs >>> 17; cs ^= cs << 5;
      const w = ((cs >>> 0) / 2147483648) - 1;
      const aw = Math.abs(w);
      // Multi-scale brittle carbon-fiber laminate fracture snaps + ragged composite tearing
      const impulse = aw > 0.79 ? Math.sign(w) * Math.pow((aw - 0.79) / 0.21, 1.45) * 1.05 : 0;
      const shardTick = aw > 0.92 ? Math.sign(w) * 1.15 : 0;
      snap = snap * 0.64 + impulse;
      micro = micro * 0.34 + shardTick;
      lp = lp * 0.60 + w * 0.40;
      crackle[i] = clamp(snap * 0.66 + micro * 0.46 + lp * 0.28, -1, 1);
      if ((i & 16383) === 16383) yield;
    }

    // Subtle oil-damped straight-cut tooth-mesh mechanical texture fed upstream of gearShaper (zero harsh 3.1 kHz crackle buzz!)
    const gearGritSrc = ctx.createBufferSource();
    gearGritSrc.buffer = pinkBuf;
    gearGritSrc.loop = true;
    const gearGritBp = filter(ctx, "bandpass", 1750, 1.35);
    const gearGritGain = gain(ctx, 0.34);
    gearGritSrc.connect(gearGritBp).connect(gearGritGain).connect(gearAmMod);
    // The rattle of the teeth, in time with the shaft
    const gearRattle = gain(ctx, 1.9);
    gearShaftDepth.connect(gearRattle.gain);
    gearGritSrc.connect(filter(ctx, "bandpass", 2700, 0.8)).connect(gearRattle).connect(gearWarmLp);
    gearGritSrc.start(t, 0.17);

    // Pre-allocated zero-GC RF-Companded In-Ear Cockpit Radio, Helmet Upshift Pip & Race Control Cue strip
    // Routed via narrowband 300 Hz HP -> 3100 Hz LP -> soft-clip compander -> radioPan -> radioGate -> master
    // (bypasses vehicle compressor, cleanly silenced by toggleMute / mix.master / setStill).
    {
      this.radioGate = gain(ctx, 1);
      this.radioGate.connect(gain(ctx, LEVEL.voice)).connect(this.master);
      this.radioOut = gain(ctx, 1);
      this.radioOut.connect(ch.engineer).connect(this.radioGate);
      const cues = gain(ctx, 1);
      const radioSum = this.radioSum = gain(ctx, 1);
      this.radioBranch = this._branch(radioSum, this.radioOut);
      this.cueBranch = this._branch(cues, this.radioGate);
      this.radioPan = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
      const radioPanDest = this.radioPan ? (this.radioPan.connect(radioSum), this.radioPan) : radioSum;
      const radioBus = this.radioBus = gain(ctx, 1);
      const radioHp = filter(ctx, "highpass", 300, 0.707);
      const radioLp = filter(ctx, "lowpass", 3100, 0.78);
      const radioComp = this.radioComp = ctx.createWaveShaper();
      const invRadioNorm = 1 / Math.tanh(2.03);
      radioComp.curve = Float32Array.from({ length: 1025 }, (_, i) => {
        const x = i / 512 - 1;
        return clamp(Math.tanh(x * 1.95 + 0.08 * x * x * x) * invRadioNorm, -1, 1);
      });
      radioComp.oversample = "2x";
      radioBus.connect(radioHp).connect(radioLp).connect(radioComp).connect(radioPanDest);
      this.radioHp = radioHp;
      this.radioLp = radioLp;

      // Broadcast-grade intercom headset voice bus for SOTA neural TTS:
      // keeps warm human emotion & breath crystal-clear (165–6200 Hz) while gently blending
      // 14% RF compander presence so it sits naturally inside the cockpit soundscape.
      const radioVoiceBus = this.radioVoiceBus = gain(ctx, 1.16);
      const voiceHp = filter(ctx, "highpass", 165, 0.707);
      const voiceLp = filter(ctx, "lowpass", 6200, 0.72);
      const voicePresence = filter(ctx, "peaking", 2250, 1.05);
      voicePresence.gain.value = 1.8;
      this.radioPresence = voicePresence.gain;
      const voiceClean = gain(ctx, 0.88);
      const voiceRfSend = gain(ctx, 0.14);
      radioVoiceBus.connect(voiceHp).connect(voiceLp).connect(voicePresence);
      voicePresence.connect(voiceClean).connect(radioPanDest);
      voicePresence.connect(voiceRfSend).connect(radioBus);
      this._activeRadioVoiceSrc = null;

      // Pre-allocated zero-GC RF pit-wall alert chimes (VSC, DRS beep, pit-confirm double-chirp)
      // strictly filtered through 350–2900 Hz RF bandpass into radioBus -> radioComp soft-clip saturation!
      const rfAlertHp = filter(ctx, "highpass", 350, 0.707);
      const rfAlertLp = filter(ctx, "lowpass", 2900, 0.80);
      rfAlertHp.connect(rfAlertLp).connect(radioBus);
      const rfChimeOsc1 = ctx.createOscillator();
      rfChimeOsc1.type = "sine";
      rfChimeOsc1.frequency.value = 1480;
      const rfChimeEnv1 = gain(ctx, 0);
      rfChimeOsc1.connect(rfChimeEnv1).connect(rfAlertHp);
      rfChimeOsc1.start(t);
      const rfChimeOsc2 = ctx.createOscillator();
      rfChimeOsc2.type = "triangle";
      rfChimeOsc2.frequency.value = 1960;
      const rfChimeEnv2 = gain(ctx, 0);
      rfChimeOsc2.connect(rfChimeEnv2).connect(rfAlertHp);
      rfChimeOsc2.start(t);
      this.rfChimeFreq1 = rfChimeOsc1.frequency;
      this.rfChimeEnv1 = rfChimeEnv1.gain;
      this.rfChimeFreq2 = rfChimeOsc2.frequency;
      this.rfChimeEnv2 = rfChimeEnv2.gain;

      yield;
      const radioNoiseSrc = ctx.createBufferSource();
      radioNoiseSrc.buffer = buffer;
      radioNoiseSrc.loop = true;
      const radioBp = filter(ctx, "bandpass", 1820, 2.4);
      const radioNoiseEnv = gain(ctx, 0);
      radioNoiseSrc.connect(radioBp).connect(radioNoiseEnv).connect(radioBus);
      radioNoiseSrc.start(t, 0.67);
      const radioOsc = ctx.createOscillator();
      radioOsc.type = "sine";
      radioOsc.frequency.value = 1780;
      const radioToneEnv = gain(ctx, 0);
      radioOsc.connect(radioToneEnv).connect(radioBus);
      radioOsc.start(t);
      this.radioNoiseEnv = radioNoiseEnv.gain;
      this.radioNoiseFreq = radioBp.frequency;
      this.radioToneFreq = radioOsc.frequency;
      this.radioToneEnv = radioToneEnv.gain;

      // Zero-alloc pre-allocated cockpit/T-cam helmet upshift, over-rev & DRS double-chirp oscillator
      const shiftPipOsc = ctx.createOscillator();
      shiftPipOsc.type = "sine";
      shiftPipOsc.frequency.value = 2520;
      const shiftPipEnv = gain(ctx, 0);
      shiftPipOsc.connect(shiftPipEnv).connect(cues);
      shiftPipOsc.start(t);
      this.shiftPipFreq = shiftPipOsc.frequency;
      this.shiftPipEnv = shiftPipEnv.gain;

      // Zero-alloc pre-allocated dual-harmonic 5-red-light & telemetry chime voices -> radioGate -> master
      const cueOsc1 = ctx.createOscillator();
      cueOsc1.type = "sine";
      cueOsc1.frequency.value = 494;
      const cueEnv1 = gain(ctx, 0);
      cueOsc1.connect(cueEnv1).connect(cues);
      cueOsc1.start(t);

      const cueOsc2 = ctx.createOscillator();
      cueOsc2.type = "triangle";
      cueOsc2.frequency.value = 988;
      const cueEnv2 = gain(ctx, 0);
      cueOsc2.connect(cueEnv2).connect(cues);
      cueOsc2.start(t);

      this.cueOsc1Freq = cueOsc1.frequency;
      this.cueOsc1Env = cueEnv1.gain;
      this.cueOsc2Freq = cueOsc2.frequency;
      this.cueOsc2Env = cueEnv2.gain;

      // Pre-allocated zero-GC Pit-Lane Entry Warning Klaxon (680 Hz / 860 Hz dual-tone brassy horn
      // routed through direct dry path + trackside open-air reverb when available).
      const klaxonOscA = ctx.createOscillator();
      klaxonOscA.type = "sawtooth";
      klaxonOscA.frequency.value = 680;
      const klaxonOscB = ctx.createOscillator();
      klaxonOscB.type = "sawtooth";
      klaxonOscB.frequency.value = 860;
      const klaxonTrimA = gain(ctx, 0.54);
      const klaxonTrimB = gain(ctx, 0.46);
      const klaxonHornBp = filter(ctx, "bandpass", 1120, 1.35);
      const klaxonEnv = gain(ctx, 0);
      klaxonOscA.connect(klaxonTrimA).connect(klaxonHornBp);
      klaxonOscB.connect(klaxonTrimB).connect(klaxonHornBp);
      this.klaxonBranch = this._branch(klaxonHornBp, klaxonEnv);
      const klaxonDry = gain(ctx, 0.72);
      klaxonEnv.connect(klaxonDry).connect(this.impactGate);
      if (this.spaces?.trackIn) {
        const klaxonWet = gain(ctx, 0.58);
        klaxonEnv.connect(klaxonWet).connect(this.spaces.trackIn);
      }
      klaxonOscA.start(t);
      klaxonOscB.start(t);
      this.klaxonOscAFreq = klaxonOscA.frequency;
      this.klaxonOscBFreq = klaxonOscB.frequency;
      this.klaxonEnv = klaxonEnv.gain;
    }

    yield;
    // High-speed pit-wall / barrier / start-gantry stereo aerodynamic pressure whoosh (uses pinkBuf)
    this.wallAir = null;
    if (typeof ctx.createStereoPanner === "function") {
      const walls = gain(ctx, 1);
      this.wallBranch = this._branch(walls, ch.road);
      const makeWallWhoosh = (panVal, offSec) => {
        const src = ctx.createBufferSource();
        src.buffer = pinkBuf;
        src.loop = true;
        const bp = filter(ctx, "bandpass", 520, 0.85);
        const g = gain(ctx, 0);
        const p = ctx.createStereoPanner();
        p.pan.value = panVal;
        src.connect(bp).connect(g).connect(p).connect(walls);
        src.start(t, offSec);
        return { level: g.gain, freq: bp.frequency };
      };
      this.wallAir = [makeWallWhoosh(-0.86, 0.19), makeWallWhoosh(0.86, 1.07)];
    }

    // Subtle open-air circuit atmosphere breeze bed (gentle outdoor breath on grid / pit lane; 0 at speed or muted)
    {
      const ambSrc = ctx.createBufferSource();
      ambSrc.buffer = pinkBuf;
      ambSrc.loop = true;
      const ambBp = filter(ctx, "bandpass", 320, 0.62);
      const ambG = gain(ctx, 0);
      ambSrc.connect(ambBp).connect(ambG);
      this.airBranch = this._branch(ambG, ch.road);
      ambSrc.start(t, 0.43);
      this.circuitAir = { level: ambG.gain, freq: ambBp.frequency };
      const breeze = filter(ctx, "bandpass", 240, 0.5);
      this.menuBreeze = { level: gain(ctx, 0.035), freq: breeze.frequency };
      ambSrc.connect(breeze).connect(this.menuBreeze.level).connect(this.menuAir);
    }

    // Pre-allocated Player Broadcast TV Aerodynamic Flyby Shock-Whoosh (routed through vehiclePan -> playback; 0 outside TV)
    {
      const tvWhooshSrc = ctx.createBufferSource();
      tvWhooshSrc.buffer = pinkBuf;
      tvWhooshSrc.loop = true;
      const tvWhooshBp = filter(ctx, "bandpass", 420, 0.82);
      const tvWhooshGain = gain(ctx, 0);
      tvWhooshSrc.connect(tvWhooshBp).connect(tvWhooshGain);
      this.whooshBranch = this._branch(tvWhooshGain, this.vehiclePan || this.playback);
      tvWhooshSrc.start(t, 0.89);
      this.tvWhoosh = { level: tvWhooshGain.gain, freq: tvWhooshBp.frequency };
    }

    yield;
    // Persistent continuous damage channels routed to dedicated impactBus (muted at gain 0 during clean laps):
    // 1. Gritty Metallic Floor / Broken-Hub Tarmac Scrape:
    //    speed-pitched crackleBuf + subtle pinkBuf + speed-coupled sawtooth drag rasp -> asymmetric
    //    scrapeRasp -> sharp 3-band metallic resonance (620 / 1680 / 3400 Hz) -> aggregate-grit AM LFO
    //    (16–48 Hz, depth 0.20) -> scrapeMaster (0 when pristine) -> impactBus
    const scrapeMaster = gain(ctx, 0);
    this.scrapeBranch = this._branch(scrapeMaster, this.impactBus);
    const scrapeAmGain = gain(ctx, 0.80);
    scrapeAmGain.connect(scrapeMaster);
    const scrapeLfo1 = ctx.createOscillator();
    scrapeLfo1.type = "triangle";
    scrapeLfo1.frequency.value = 24;
    scrapeLfo1.start(t);
    const scrapeLfo2 = ctx.createOscillator();
    scrapeLfo2.type = "sine";
    scrapeLfo2.frequency.value = 35.3;
    scrapeLfo2.start(t);
    scrapeLfo1.connect(gain(ctx, 0.13)).connect(scrapeAmGain.gain);
    scrapeLfo2.connect(gain(ctx, 0.07)).connect(scrapeAmGain.gain);

    const scrapeRasp = this.scrapeRasp = ctx.createWaveShaper();
    scrapeRasp.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return clamp(Math.tanh(x * 2.8 + 0.38 * x * x), -1, 1);
    });
    scrapeRasp.oversample = "2x";
    const scrapeCrackleSrc = ctx.createBufferSource();
    scrapeCrackleSrc.buffer = crackleBuf;
    scrapeCrackleSrc.loop = true;
    scrapeCrackleSrc.playbackRate.value = 1;
    scrapeCrackleSrc.connect(gain(ctx, 0.92)).connect(scrapeRasp);
    scrapeCrackleSrc.start(t, 0.19);
    const scrapePinkSrc = ctx.createBufferSource();
    scrapePinkSrc.buffer = pinkBuf;
    scrapePinkSrc.loop = true;
    scrapePinkSrc.connect(gain(ctx, 0.24)).connect(scrapeRasp);
    scrapePinkSrc.start(t, 0.61);
    const scrapeRaspOsc = ctx.createOscillator();
    scrapeRaspOsc.type = "sawtooth";
    scrapeRaspOsc.frequency.value = 105;
    scrapeRaspOsc.connect(gain(ctx, 0.12)).connect(scrapeRasp);
    scrapeRaspOsc.start(t);

    const scrapeLo = filter(ctx, "bandpass", 620, 3.8);
    const scrapeMid = filter(ctx, "bandpass", 1680, 5.4);
    const scrapeHi = filter(ctx, "bandpass", 3400, 4.6);
    scrapeRasp.connect(scrapeLo).connect(gain(ctx, 0.62)).connect(scrapeAmGain);
    scrapeRasp.connect(scrapeMid).connect(gain(ctx, 0.56)).connect(scrapeAmGain);
    scrapeRasp.connect(scrapeHi).connect(gain(ctx, 0.44)).connect(scrapeAmGain);
    this.scrapeGain = scrapeMaster.gain;
    this.scrapeRate = scrapeCrackleSrc.playbackRate;
    this.scrapeRaspFreq = scrapeRaspOsc.frequency;
    this.scrapeLfoFreq = scrapeLfo1.frequency;
    this.scrapeLfoFreq2 = scrapeLfo2.frequency;
    this.scrapeBands = [scrapeLo, scrapeMid, scrapeHi];

    // 2. Pressurized Radiator Coolant Steam Hiss:
    //    focused pressurized-nozzle hiss: white noise -> 3200 Hz HPF + 5400 Hz Q=1.1 peaking shimmer
    //    -> 8200 Hz exterior / 6200 Hz cockpit Q=0.75 LPF (kills raw 24 kHz TV white noise!) -> valve micro-flutter
    const steamMaster = gain(ctx, 0);
    this.steamBranch = this._branch(steamMaster, this.impactBus);
    const steamAmGain = gain(ctx, 0.88);
    steamAmGain.connect(steamMaster);
    const steamLfo1 = ctx.createOscillator();
    steamLfo1.type = "sine";
    steamLfo1.frequency.value = 1.45;
    steamLfo1.start(t);
    const steamLfo2 = ctx.createOscillator();
    steamLfo2.type = "triangle";
    steamLfo2.frequency.value = 3.44;
    steamLfo2.start(t);
    steamLfo1.connect(gain(ctx, 0.075)).connect(steamAmGain.gain);
    steamLfo2.connect(gain(ctx, 0.045)).connect(steamAmGain.gain);

    const steamSrc = ctx.createBufferSource();
    steamSrc.buffer = buffer;
    steamSrc.loop = true;
    const steamHp = filter(ctx, "highpass", 3200, 0.85);
    const steamPeak = filter(ctx, "peaking", 5400, 1.1);
    steamPeak.gain.value = 2.2;
    const steamLp = filter(ctx, "lowpass", 8200, 0.75);
    steamSrc.connect(steamHp).connect(steamPeak).connect(steamLp).connect(steamAmGain);
    steamSrc.start(t, 1.13);
    this.steamGain = steamMaster.gain;
    this.steamFilter = steamHp;
    this.steamShimmer = steamPeak;
    this.steamLp = steamLp;
    this.steamLfoFreq = steamLfo1.frequency;
    this.steamLfoFreq2 = steamLfo2.frequency;

    yield;
    // 3. Engine-Bay Fire: bold lapping turbulent flame-roar bed (85 / 195 / 380 Hz pinkBuf -> warm soft saturation
    //    -> deeper 3-osc non-harmonic billow mod 1.6/3.7/6.8 Hz, depth 0.55 around 0.62)
    //    + restrained crackle/hiss bed + crisp oil/wire combustion crackles — strictly 0 when engDmg <= 0.70
    const fireMaster = gain(ctx, 0);
    this.fireBranch = this._branch(fireMaster, this.impactBus);
    const fireFlickerMod = gain(ctx, 0.62);
    fireFlickerMod.connect(fireMaster);
    const fireLfo1 = ctx.createOscillator();
    fireLfo1.type = "sine";
    fireLfo1.frequency.value = 1.6;
    fireLfo1.start(t);
    const fireLfo2 = ctx.createOscillator();
    fireLfo2.type = "triangle";
    fireLfo2.frequency.value = 3.7;
    fireLfo2.start(t);
    const fireLfo3 = ctx.createOscillator();
    fireLfo3.type = "sine";
    fireLfo3.frequency.value = 6.8;
    fireLfo3.start(t);
    fireLfo1.connect(gain(ctx, 0.25)).connect(fireFlickerMod.gain);
    fireLfo2.connect(gain(ctx, 0.18)).connect(fireFlickerMod.gain);
    fireLfo3.connect(gain(ctx, 0.12)).connect(fireFlickerMod.gain);

    const fireSat = ctx.createWaveShaper();
    fireSat.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return clamp(Math.tanh(x * 1.9 + 0.22 * x * x), -1, 1);
    });
    fireSat.oversample = "2x";
    const fireDc = filter(ctx, "highpass", 32, 0.707);
    fireSat.connect(fireDc).connect(fireFlickerMod);

    const fireSubSrc = ctx.createBufferSource();
    fireSubSrc.buffer = pinkBuf;
    fireSubSrc.loop = true;
    const fireSubBp = filter(ctx, "bandpass", 85, 0.85);
    fireSubSrc.connect(fireSubBp).connect(gain(ctx, 2.45)).connect(fireSat);
    fireSubSrc.start(t, 0.11);

    const fireRoarSrc = ctx.createBufferSource();
    fireRoarSrc.buffer = pinkBuf;
    fireRoarSrc.loop = true;
    const fireRoarBp = filter(ctx, "bandpass", 195, 0.88);
    fireRoarSrc.connect(fireRoarBp).connect(gain(ctx, 2.15)).connect(fireSat);
    fireRoarSrc.start(t, 0.73);

    const fireWhooshSrc = ctx.createBufferSource();
    fireWhooshSrc.buffer = pinkBuf;
    fireWhooshSrc.loop = true;
    const fireWhooshBp = filter(ctx, "bandpass", 380, 0.92);
    fireWhooshSrc.connect(fireWhooshBp).connect(gain(ctx, 1.25)).connect(fireSat);
    fireWhooshSrc.start(t, 1.37);

    const fireCrackleSrc = ctx.createBufferSource();
    fireCrackleSrc.buffer = crackleBuf;
    fireCrackleSrc.loop = true;
    const fireBp = filter(ctx, "bandpass", 1750, 1.05);
    fireCrackleSrc.connect(fireBp).connect(gain(ctx, 1.30)).connect(fireMaster);
    fireCrackleSrc.start(t, 0.43);
    const fireHissSrc = ctx.createBufferSource();
    fireHissSrc.buffer = crackleBuf;
    fireHissSrc.loop = true;
    const fireHp = filter(ctx, "highpass", 2850, 0.85);
    fireHissSrc.connect(fireHp).connect(gain(ctx, 0.38)).connect(fireMaster);
    fireHissSrc.start(t, 1.19);
    this.fireGain = fireMaster.gain;
    this.fireFilter = fireBp;
    this.fireRoarFilter = fireRoarBp;
    this.fireSubFilter = fireSubBp;
    this.fireLfoFreq = fireLfo1.frequency;
    this.fireLfoFreq2 = fireLfo2.frequency;
    this.fireLfoFreq3 = fireLfo3.frequency;

    yield;
    // Titanium skid-block floor & kerb-spark crackle dual-band metallic hiss (strictly routed to ch.road)
    const scrapes = gain(ctx, 1);
    this.floorBranch = this._branch(scrapes, ch.road);
    this.floorScrapeLo = noiseVoice(ctx, crackleBuf, scrapes, 0.42, 2600, 3.0);
    this.floorScrapeHi = noiseVoice(ctx, crackleBuf, scrapes, 1.17, 4750, 2.4);
    // Pre-allocated stereo Wet Helmet / Carbon Chassis Raindrop Impulse Patter layer (1.8–4.8 kHz; strictly 0 gain when dry!).
    // Routed directly to ch.road so cockpit & helmet visor pelting stays alive alongside ar01-tires-road AudioWorklet.
    const drops = gain(ctx, 1);
    this.dropBranch = this._branch(drops, ch.road);
    this.rainPatter = [-0.68, 0.68].map((panVal, i) => {
      let dest = drops;
      if (typeof ctx.createStereoPanner === "function") {
        const side = ctx.createStereoPanner();
        side.pan.value = panVal;
        side.connect(drops);
        dest = side;
      }
      const dropSrc = ctx.createBufferSource();
      dropSrc.buffer = crackleBuf;
      dropSrc.loop = true;
      const dropBp = filter(ctx, "bandpass", 2600 + i * 480, 2.6);
      const dropEnv = gain(ctx, 0);
      dropSrc.connect(dropBp).connect(dropEnv).connect(dest);
      dropSrc.start(t, 0.23 + i * 0.79);

      const bedSrc = ctx.createBufferSource();
      bedSrc.buffer = crackleBuf;
      bedSrc.loop = true;
      const bedBp = filter(ctx, "bandpass", 2950 + i * 420, 1.55);
      const bedGain = gain(ctx, 0);
      bedSrc.connect(bedBp).connect(bedGain).connect(dest);
      bedSrc.start(t, 0.61 + i * 0.83);

      return { env: dropEnv.gain, freq: dropBp.frequency, bedGain: bedGain.gain, bedFreq: bedBp.frequency };
    });
    this.roadStereo = [-0.65, 0.65].map(pan => {
      if (!ctx.createStereoPanner) return ch.road;
      const side = ctx.createStereoPanner();
      side.pan.value = pan;
      side.connect(ch.road);
      return side;
    });
    if (!hasWorklet) { this._buildRoadVoices(); this._buildBrakeVoices(); }
    yield;
    this.master.gain.linearRampToValueAtTime(this.muted ? 0 : MASTER, ctx.currentTime + 0.35);
    if (this._listenerSet) {
      this.setListenerPose(
        this._lx, this._ly, this._lz,
        this._lfx, this._lfy, this._lfz,
        this._lux, this._luy, this._luz,
      );
    }
    this._built = true;
    if (this.listening !== "headphones") this.setListening(this.listening);
    if (this.still) { this.still = false; this.setStill(true); }
    this._applyScene(0.001);
  }

  /** Puts to sleep what has not been asked for lately. */
  _rest(t) {
    if (t < this._restAfter && t > this._restAfter - 1) return;
    this._restAfter = t + 0.2;
    for (const b of this._branches) b.rest(t);
    this._field.idle(t);
  }

  /** Something that sleeps while it is not needed; see Branch. */
  _branch(out, dest) {
    const b = new Branch(out, dest);
    this._branches.push(b);
    return b;
  }

  /** Tyres, road and weather from filtered noise, for browsers without an audio worklet. */
  _buildRoadVoices(sources) {
    const ctx = this.ctx, t = ctx.currentTime, buffer = this.noiseBuf;
    // Only a temporary fallback needs to retain its scheduled sources.
    const noise = (dest, offset, hz, q) => noiseVoice(ctx, buffer, dest, offset, hz, q, sources);
    const oscillator = () => {
      const lfo = ctx.createOscillator();
      sources?.push(lfo);
      return lfo;
    };
    this.wind = noise(this.roadFallbackGate, 0, 560, 0.65);
    // Stereo open-cockpit helmet wind buffeting (> 130 km/h) with independent L/R turbulence LFOs
    this.windStereo = [-0.76, 0.76].map((pan, i) => {
      let dest = this.roadFallbackGate;
      if (ctx.createStereoPanner) {
        const side = ctx.createStereoPanner();
        side.pan.value = pan;
        side.connect(this.roadFallbackGate);
        dest = side;
      }
      const mod = gain(ctx, 0.76);
      const lfo = oscillator();
      lfo.frequency.value = i === 0 ? 4.3 : 5.9;
      lfo.start(t);
      const lfoDepth = gain(ctx, 0.24);
      lfo.connect(lfoDepth).connect(mod.gain);
      mod.connect(dest);
      return noise(mod, 0.37 + i * 1.26, 380 + i * 55, 0.72);
    });
    this.roadGrain = noise(this.roadFallbackGate, 0.19, 215, 0.85);
    this.gravel = noise(this.roadFallbackGate, 0.25, 320, 0.85);
    this.spray = noise(this.roadFallbackGate, 0.73, 2100, 0.58);
    this.rain = [-0.62, 0.62].map((pan, i) => {
      let dest = this.roadFallbackGate;
      if (ctx.createStereoPanner) {
        const side = ctx.createStereoPanner();
        side.pan.value = pan;
        side.connect(this.roadFallbackGate);
        dest = side;
      }
      return noise(dest, 0.11 + i * 0.53, 2150 + i * 240, 0.45);
    });
    // Speed-coupled stereo sawtooth kerb rumble-strip tooth flutter (fallback path)
    const kerbLfo = oscillator();
    kerbLfo.type = "triangle";
    kerbLfo.frequency.value = 48;
    kerbLfo.start(t);
    this.kerbToothFreq = kerbLfo.frequency;
    this.kerbFlutter = [-0.65, 0.65].map((pan, side) => {
      let dest = this.roadFallbackGate;
      if (ctx.createStereoPanner) {
        const kp = ctx.createStereoPanner();
        kp.pan.value = pan;
        kp.connect(this.roadFallbackGate);
        dest = kp;
      }
      const mod = gain(ctx, 0.58);
      const lfoDepth = gain(ctx, 0.42);
      kerbLfo.connect(lfoDepth).connect(mod.gain);
      mod.connect(dest);
      return noise(mod, 0.81 + side * 0.67, 260, 1.55);
    });
    const stereo = [-0.69, 0.69].map(pan => {
      if (!ctx.createStereoPanner) return this.tiresFallbackGate;
      const side = ctx.createStereoPanner();
      side.pan.value = pan;
      side.connect(this.tiresFallbackGate);
      return side;
    });
    // Dual inharmonic speed-coupled LFOs for organic front threshold-braking tread-block
    // shudder (eliminates sterile single-frequency tremolo buzz while remaining audio-rate).
    const shudderLfo = oscillator();
    shudderLfo.frequency.value = 21;
    shudderLfo.start(t);
    this.shudderFreq = shudderLfo.frequency;
    const shudderLfo2 = oscillator();
    shudderLfo2.frequency.value = 29;
    shudderLfo2.start(t);
    this.shudderFreq2 = shudderLfo2.frequency;

    // Shared organic FM warble & flat-spot carcass-hop LFOs for screaming locked racing slicks
    const lockFm1 = oscillator();
    lockFm1.frequency.value = 6.4;
    lockFm1.start(t);
    const lockFm2 = oscillator();
    lockFm2.type = "triangle";
    lockFm2.frequency.value = 14.3;
    lockFm2.start(t);
    const lockHopLfo = oscillator();
    lockHopLfo.frequency.value = 22;
    lockHopLfo.start(t);
    this.lockHopFreq = lockHopLfo.frequency;
    const lockHopLfo2 = oscillator();
    lockHopLfo2.type = "triangle";
    lockHopLfo2.frequency.value = 31.5;
    lockHopLfo2.start(t);
    this.lockHopFreq2 = lockHopLfo2.frequency;

    const lockTearCurve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return Math.tanh(1.95 * (x + 0.16 * x * x));
    });

    // Voice order is always driver-relative FL, FR, RL, RR.
    // Distinct front/rear pre-limit bite bands (1060 Hz front vs 520 Hz rear)
    // let drivers hear understeer vs oversteer buildup before full squeal.
    this.tires = this.tires.map((old, i) => {
      const front = i < 2;
      const channel = stereo[i % 2];
      const offset = 1 + i * 0.47;
      let contactDest = channel;
      let shudder = null;
      let shudder2 = null;
      if (front) {
        const shudderMod = gain(ctx, 1);
        const shudderDepth = gain(ctx, 0);
        const shudderDepth2 = gain(ctx, 0);
        shudderMod.connect(channel);
        shudderLfo.connect(shudderDepth).connect(shudderMod.gain);
        shudderLfo2.connect(shudderDepth2).connect(shudderMod.gain);
        contactDest = shudderMod;
        shudder = shudderDepth.gain;
        shudder2 = shudderDepth2.gain;
      }

      // Cohesive stereo locked-slick howling rubber tear & vulcanized flat-spot hammer per corner
      let lockPan = channel;
      if (ctx.createStereoPanner) {
        const lp = ctx.createStereoPanner();
        lp.pan.value = (i % 2 === 0 ? -1 : 1) * (front ? 0.68 : 0.60);
        lp.connect(this.tiresFallbackGate);
        lockPan = lp;
      }
      const tearDrive = gain(ctx, 1);
      // Resonant screaming slick rubber modes BEFORE gentle asymmetric saturation (never fuzzy static!)
      const tear1 = noise(tearDrive, offset + 0.31, front ? 1320 : 1020, 8.8);
      const tear2 = noise(tearDrive, offset + 0.39, front ? 2280 : 1780, 7.6);
      const fmDepth1 = gain(ctx, 0);
      const fmDepth2 = gain(ctx, 0);
      lockFm1.connect(fmDepth1);
      fmDepth1.connect(tear1.frequency);
      fmDepth1.connect(tear2.frequency);
      lockFm2.connect(fmDepth2).connect(tear2.frequency);
      const tearShaper = ctx.createWaveShaper();
      tearShaper.curve = lockTearCurve;
      tearShaper.oversample = "2x";
      const tearLP = filter(ctx, "lowpass", 6400, 0.707);
      // Route high asphalt rubber-smoke rip AFTER shaper so it stays crisp and never clips into fuzz!
      const tearRip = noise(tearLP, offset + 0.43, front ? 3950 : 3200, 2.4);
      const tearHopMod = gain(ctx, 1);
      const tearHopDepth = gain(ctx, 0);
      const tearHopDepth2 = gain(ctx, 0);
      lockHopLfo.connect(tearHopDepth).connect(tearHopMod.gain);
      lockHopLfo2.connect(tearHopDepth2).connect(tearHopMod.gain);
      const tearOut = gain(ctx, 0);
      tearDrive.connect(tearShaper).connect(tearLP).connect(tearHopMod).connect(tearOut).connect(lockPan);

      // Flat-spot carcass hammer (tight vulcanized rubber slap + restrained sub-throb AM-gated by hop)
      const throbOsc = oscillator();
      throbOsc.type = "triangle";
      throbOsc.frequency.value = front ? 56 : 48;
      throbOsc.start(t);
      const throbLP = filter(ctx, "lowpass", 135, 1.15);
      const throbSubGain = gain(ctx, 0.62);
      const throbMix = gain(ctx, 1);
      throbOsc.connect(throbLP).connect(throbSubGain).connect(throbMix);
      const throbSlap = noise(throbMix, offset + 0.51, front ? 155 : 122, 2.2);
      const throbHopMod = gain(ctx, 1);
      const throbHopDepth = gain(ctx, 0);
      lockHopLfo.connect(throbHopDepth).connect(throbHopMod.gain);
      const throbOut = gain(ctx, 0);
      throbMix.connect(throbHopMod).connect(throbOut).connect(lockPan);

      return {
        rub: noise(contactDest, offset, 650, 1.25),
        bite: noise(contactDest, offset + 0.07, front ? 1060 : 520, front ? 2.8 : 2.3),
        howl: noise(channel, offset + 0.14, 1500, 7.2),
        howl2: noise(channel, offset + 0.21, 2180, 5.8),
        bump: noise(channel, offset + 0.28, front ? 124 : 98, 1.45),
        lockTear: {
          tear1, tear2, tearRip,
          fm1: fmDepth1.gain, fm2: fmDepth2.gain,
          hop1: tearHopDepth.gain, hop2: tearHopDepth2.gain,
          level: tearOut.gain, cutoff: tearLP.frequency,
        },
        lockThrob: {
          freq: throbOsc.frequency, slap: throbSlap,
          hop: throbHopDepth.gain, level: throbOut.gain,
        },
        shudder,
        shudder2,
        rumble: old.rumble,
      };
    });
  }

  _buildBrakeVoices() {
    const ctx = this.ctx, buffer = this.noiseBuf;
    // Telemetry-synced fallback brake bands (gated to 0 whenever ar01-brakes AudioWorklet is live)
    this.brakes = noiseVoice(ctx, buffer, this.brakeFallbackGate, 0.44, 3720, 14);
    this.brakePad = noiseVoice(ctx, buffer, this.brakeFallbackGate, 0.58, 1280, 1.35);
  }

  /** The other cars from oscillators: heard until their engine loops are ready, or where there is no audio worklet. */
  get rivalVoices() { return this._rivalVoices || (this._built ? this._buildRivalVoices() : null); }

  _buildRivalVoices() {
    const ctx = this.ctx, t = ctx.currentTime, pinkBuf = this.pinkBuf, crackleBuf = this.crackleBuf;
    // 6-voice 3D HRTF spatialized AI rival 1.6L V6 turbo-hybrid waveguide-shaped race-engine + MGU-K + overrun burble + combustion grit + Doppler passing air-whoosh (0 gain in Time Trial!).
    const invRivalNorm = 1 / Math.tanh(2.55 * 1.32);
    const rivalClipCurve = Float32Array.from({ length: 2049 }, (_, i) => {
      const x = i / 1024 - 1;
      // Asymmetric 1.6L V6 firing-order saturation: warm 2nd-order spine (+0.32 x^2),
      // crisp 3rd-order collector bite (-0.12 x^3), and subtle 6th-order harmonic shimmer
      const shaped = x + 0.32 * x * x - 0.12 * x * x * x + 0.06 * Math.sin(x * Math.PI * 2.0) * (x * x);
      return clamp(Math.tanh(2.55 * shaped) * invRivalNorm, -1, 1);
    });
    this._rivalVoices = [];
    for (let rv = 0; rv < 6; rv++) {
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      const oscC = ctx.createOscillator();
      const oscD = ctx.createOscillator();
      const oscE = ctx.createOscillator();
      oscA.type = "sawtooth";
      oscB.type = "sawtooth";
      oscC.type = "triangle";
      oscD.type = "triangle";
      oscE.type = "triangle";
      oscA.frequency.value = 225 + rv * 10; // 3rd order (V6 firing fundamental)
      oscB.frequency.value = 450 + rv * 20; // 6th order (2x firing harmonic)
      oscC.frequency.value = 338 + rv * 15; // 4.5th order (cross-bank beat)
      oscD.frequency.value = 112 + rv * 5;  // 1.5th order (single-bank chest)
      oscE.frequency.value = 150 + rv * 7;  // 2nd order (crank harmonic spine)
      const mixA = gain(ctx, 0.68);
      const mixB = gain(ctx, 0.56);
      const mixC = gain(ctx, 0.34);
      const mixD = gain(ctx, 0.28);
      const mixE = gain(ctx, 0.36);
      const drive = gain(ctx, 0.85);
      const shaper = ctx.createWaveShaper();
      shaper.curve = rivalClipCurve;
      shaper.oversample = "2x";
      const body = filter(ctx, "peaking", 190 + rv * 8, 1.0);
      body.gain.value = 5.2;
      const tailpipe = filter(ctx, "peaking", 540 + rv * 28, 2.2);
      tailpipe.gain.value = 4.6;
      const bp = filter(ctx, "bandpass", 920, 0.78);
      const lp = filter(ctx, "lowpass", 4400, 0.70);
      const shiftDuck = gain(ctx, 1);
      const vol = gain(ctx, 0);
      let panner3d = null;
      let pan = null;
      if (typeof ctx.createPanner === "function") {
        panner3d = ctx.createPanner();
        panner3d.panningModel = "HRTF";
        panner3d.distanceModel = "inverse";
        panner3d.refDistance = 7;
        panner3d.rolloffFactor = 1.15;
        panner3d.maxDistance = 260;
        panner3d.coneInnerAngle = 360;
        panner3d.coneOuterAngle = 360;
        panner3d.coneOuterGain = 1;
        panner3d.connect(this.rivalBus);
      } else if (typeof ctx.createStereoPanner === "function") {
        pan = ctx.createStereoPanner();
        pan.connect(this.rivalBus);
      }
      const vDest = panner3d || pan || this.rivalBus;
      oscA.connect(mixA).connect(drive);
      oscB.connect(mixB).connect(drive);
      oscC.connect(mixC).connect(drive);
      oscD.connect(mixD).connect(drive);
      oscE.connect(mixE).connect(drive);
      drive.connect(shaper);
      shaper.connect(body).connect(tailpipe).connect(bp).connect(lp).connect(shiftDuck).connect(vol);
      vol.connect(vDest);
      // Pre-allocated 2026 hybrid turbo compressor whistle / MGU-K braking regen whine oscillator
      const hybridOsc = ctx.createOscillator();
      hybridOsc.type = "sine";
      hybridOsc.frequency.value = 2400 + rv * 140;
      const hybridGain = gain(ctx, 0);
      hybridOsc.connect(hybridGain).connect(vDest);
      oscA.start(t);
      oscB.start(t);
      oscC.start(t);
      oscD.start(t);
      oscE.start(t);
      hybridOsc.start(t);
      this.rivalVoices.push({
        oscA, oscB, oscC, oscD, oscE, drive, shaper, body, tailpipe, bp, lp, shiftDuck, vol, pan, panner3d,
        hybridOsc, hybridGain,
        airGain: null, airFreq: null, gritGain: null, gritLowGain: null, gritFreq: null,
        burbleGain: null, burbleFreq: null,
        popEnv: null, popFreq: null, popAfter: 0, popping: false,
        lockGain: null, lockFreq: null,
        prevGear: null, prevRpm: 0, prevThrottle: 0, prevTime: 0, burbleEnv: 0,
        prevPosX: 0, prevPosY: 0, prevPosZ: 0, hasPrevPos: false,
        id: null,
      });
    }
    // Wire combustion grit injection, load-dependent overrun burble, 3D-localized zero-alloc exhaust pops, and passing aero whoosh onto AI rival voices
    for (let rv = 0; rv < this.rivalVoices.length; rv++) {
      const v = this.rivalVoices[rv];
      const vDest = v.panner3d || v.pan || this.rivalBus;

      const airSrc = ctx.createBufferSource();
      airSrc.buffer = pinkBuf;
      airSrc.loop = true;
      const airBp = filter(ctx, "bandpass", 480, 0.85);
      const airG = gain(ctx, 0);
      airSrc.connect(airBp).connect(airG).connect(vDest);
      airSrc.start(t, (rv * 0.43) % 1.8);
      v.airGain = airG.gain;
      v.airFreq = airBp.frequency;

      // Pre-baked crackleBuf & pinkBuf combustion grit fed into rival's shaper (scaled by load in updateRivals)
      const gritSrc = ctx.createBufferSource();
      gritSrc.buffer = crackleBuf;
      gritSrc.loop = true;
      const gritBp = filter(ctx, "bandpass", 950 + rv * 40, 1.15);
      const gritG = gain(ctx, 0);
      gritSrc.connect(gritBp).connect(gritG).connect(v.shaper);
      gritSrc.start(t, (rv * 0.29 + 0.11) % 1.8);

      const gritLowSrc = ctx.createBufferSource();
      gritLowSrc.buffer = pinkBuf;
      gritLowSrc.loop = true;
      const gritLowBp = filter(ctx, "bandpass", 260 + rv * 18, 0.95);
      const gritLowG = gain(ctx, 0);
      gritLowSrc.connect(gritLowBp).connect(gritLowG).connect(v.shaper);
      gritLowSrc.start(t, (rv * 0.37 + 0.53) % 1.8);

      v.gritGain = gritG.gain;
      v.gritLowGain = gritLowG.gain;
      v.gritFreq = gritBp.frequency;

      // Pre-allocated lift-off overrun burble/crackle bed (routed through rival's resonant tailpipe/shaper)
      const burbleSrc = ctx.createBufferSource();
      burbleSrc.buffer = crackleBuf;
      burbleSrc.loop = true;
      const burbleBp = filter(ctx, "bandpass", 460 + rv * 32, 1.65);
      const burbleG = gain(ctx, 0);
      burbleSrc.connect(burbleBp).connect(burbleG).connect(vDest);
      burbleSrc.start(t, (rv * 0.41 + 0.63) % 1.8);
      v.burbleGain = burbleG.gain;
      v.burbleFreq = burbleBp.frequency;

      // Pre-allocated pan/3D-localized rival exhaust pop channel (zero runtime allocations!)
      const popSrc = ctx.createBufferSource();
      popSrc.buffer = crackleBuf;
      popSrc.loop = true;
      const popBp = filter(ctx, "bandpass", 580 + rv * 35, 1.35);
      const popG = gain(ctx, 0);
      popSrc.connect(popBp).connect(popG).connect(vDest);
      popSrc.start(t, (rv * 0.31 + 0.87) % 1.8);
      v.popEnv = popG.gain;
      v.popFreq = popBp.frequency;

      // Top 2 nearest rival slots: pre-allocated rival tire-lockup & carbon brake screech (zero runtime allocs!)
      if (rv < 2) {
        const lockSrc = ctx.createBufferSource();
        lockSrc.buffer = crackleBuf;
        lockSrc.loop = true;
        const lockBp = filter(ctx, "bandpass", 1680 + rv * 190, 5.8);
        const lockG = gain(ctx, 0);
        lockSrc.connect(lockBp).connect(lockG).connect(vDest);
        lockSrc.start(t, (rv * 0.47 + 0.21) % 1.8);
        v.lockGain = lockG.gain;
        v.lockFreq = lockBp.frequency;
      }
    }

    // Pre-allocated stereo pack-roar chorus voice on rivalBus (activates when >= 3 rivals are within 35 m)
    {
      const makePackSide = (panVal, offA, offB, fLo, fHi) => {
        const sLo = ctx.createBufferSource();
        sLo.buffer = pinkBuf;
        sLo.loop = true;
        const bpLo = filter(ctx, "bandpass", fLo, 0.85);
        const sHi = ctx.createBufferSource();
        sHi.buffer = crackleBuf;
        sHi.loop = true;
        const bpHi = filter(ctx, "bandpass", fHi, 1.05);
        const hiTrim = gain(ctx, 0.42);
        const g = gain(ctx, 0);
        if (typeof ctx.createStereoPanner === "function") {
          const p = ctx.createStereoPanner();
          p.pan.value = panVal;
          sLo.connect(bpLo).connect(g);
          sHi.connect(bpHi).connect(hiTrim).connect(g);
          g.connect(p).connect(this.rivalBus);
        } else {
          sLo.connect(bpLo).connect(g);
          sHi.connect(bpHi).connect(hiTrim).connect(g);
          g.connect(this.rivalBus);
        }
        sLo.start(t, offA);
        sHi.start(t, offB);
        return { gain: g.gain, freqLo: bpLo.frequency, freqHi: bpHi.frequency };
      };
      this.packRoar = [
        makePackSide(-0.68, 0.23, 0.71, 340, 960),
        makePackSide(0.68, 1.09, 1.41, 385, 1080),
      ];
    }

    return this._rivalVoices;
  }

  async connectEngine(hasWorklet, pipe, intake, brakeDest, brakeFallbackGate, tiresDest, roadDest, tiresFallbackGate, roadFallbackGate, crowdDest, auxDest = null) {
    const ctx = this.ctx;
    const roadURL = hasWorklet ? new URL("./tires-road.js", import.meta.url) : null;
    let builtFallbackEngine = false;
    let connectedBrakes = false;
    let connectedTiresRoad = false;
    let retryRoad = false;
    let connectedCrowd = false;
    if (hasWorklet) {
      const [engRes, brkRes, trRes, crRes, crashRes] = await Promise.allSettled([
        ctx.audioWorklet.addModule(new URL("./engine-voice.js", import.meta.url)).then(() => { this._voice = true; })
          .catch(() => ctx.audioWorklet.addModule(new URL("./combustion.js", import.meta.url))),
        ctx.audioWorklet.addModule(new URL("./brakes.js", import.meta.url)),
        ctx.audioWorklet.addModule(roadURL, { credentials: "omit" }),
        ctx.audioWorklet.addModule(new URL("./crowd-audio.js", import.meta.url)),
        ctx.audioWorklet.addModule(new URL("./crash-audio.js", import.meta.url)),
      ]);
      if (ctx.state === "closed") return;
      if (engRes.status === "fulfilled") {
        try {
          const src = new AudioWorkletNode(ctx, "ar01-four", {
            numberOfInputs: 0, numberOfOutputs: 3, outputChannelCount: [1, 1, 1],
            parameterData: {rpm: this.revTarget, load: this.loadTarget},
          });
          src.connect(pipe, 0);
          src.connect(intake, 1);
          if (auxDest) src.connect(auxDest, 2);
          this.engine = src;
        } catch {
          this.playbackRates = fallbackEngine(ctx, pipe, intake);
          builtFallbackEngine = true;
        }
      } else {
        this.playbackRates = fallbackEngine(ctx, pipe, intake);
        builtFallbackEngine = true;
      }
      if (brkRes.status === "fulfilled") {
        try {
          const bNode = new AudioWorkletNode(ctx, "ar01-brakes", {
            numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
          });
          bNode.connect(brakeDest);
          this.brakeWorklet = bNode;
          connectedBrakes = true;
        } catch {
          /* fall through to synthesized brake loop */
        }
      }
      if (trRes.status === "fulfilled") connectedTiresRoad = this._connectRoad(tiresDest, roadDest);
      else retryRoad = roadLoadFailed(trRes.reason);
      if (crRes.status === "fulfilled" && crowdDest) {
        try {
          const cNode = new AudioWorkletNode(ctx, "ar01-crowd", {
            numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
          });
          cNode.connect(crowdDest);
          this.crowdWorklet = cNode;
          connectedCrowd = true;
          if (typeof ctx.createPanner === "function") {
            this.places = new CrowdPlaces(ctx, crowdDest);
            this.places.setPlaces(this._crowdZones);
          }
        } catch {
          /* fall through to synthesized crowd loop */
        }
      }
      if (this._prepared) await new Promise((r) => setTimeout(r, 0));
      if (crashRes.status === "fulfilled" && typeof ctx.createPanner === "function") {
        try {
          this.incident = new IncidentAudio(ctx, this.crashOwn, this.worldBus);
        } catch {
          /* impact() keeps its node graph, the crews stay silent */
        }
      }
    } else if (ctx.state !== "closed") {
      this.playbackRates = fallbackEngine(ctx, pipe, intake);
      builtFallbackEngine = true;
    }
    // A cached error can arrive before prepare() has even created the noise
    // buffer. Starting a looping source with a null buffer leaves it silent.
    if (hasWorklet && (!connectedTiresRoad || !connectedBrakes) && !this.noiseBuf && this._job)
      await new Promise(resolve => { this._noiseReady = resolve; });
    if (ctx.state === "closed" || this.ctx !== ctx) return;
    if (!connectedTiresRoad) {
      const sources = retryRoad ? [] : null;
      if (hasWorklet) this._buildRoadVoices(sources);
      target(tiresFallbackGate.gain, 1, ctx.currentTime, 0.02);
      target(roadFallbackGate.gain, 1, ctx.currentTime, 0.02);
      if (retryRoad) this._roadRetry = { ctx, url: roadURL, sources, at: ctx.currentTime + 1, attempt: 0 };
    }
    if (!connectedBrakes) {
      // Yield across a macrotask between fallbackEngine & fallbackBrakes so main-thread
      // frame pacing never stalls on headless/non-worklet audio startup.
      if (builtFallbackEngine) await new Promise((r) => setTimeout(r, 0));
      if (ctx.state === "closed") return;
      if (hasWorklet) this._buildBrakeVoices();
      this.brakeLoop = fallbackBrakes(ctx, brakeDest);
      target(brakeFallbackGate.gain, 0.28, ctx.currentTime, 0.02);
    }
    if (!connectedCrowd && crowdDest && ctx.state !== "closed") {
      await new Promise((r) => setTimeout(r, 0));
      if (ctx.state === "closed") return;
      this.crowdLoop = fallbackCrowd(ctx, crowdDest);
    }
    this.rivalsReady = hasWorklet ? this._field.load(ctx, this.rivalOut) : Promise.resolve(false);
  }

  async _retryRoad(retry) {
    retry.at = Infinity; // at most one pending request, never on the ready path
    // Both the worklet module map and HTTP cache can remember the 404.
    // Keep the same versioned file. A fragment alone still hits the HTTP cache.
    const url = new URL(retry.url);
    url.searchParams.set("retry", String(++retry.attempt));
    let again = false;
    try {
      await retry.ctx.audioWorklet.addModule(url, { credentials: "omit" });
      retry.loaded = true; // hand off only when we have a fresh audible frame
    } catch (e) {
      again = retry.attempt < 2 && roadLoadFailed(e);
    }
    if (retry !== this._roadRetry) return;
    if (retry.ctx !== this.ctx || retry.ctx.state === "closed") this._roadRetry = null;
    else if (again) retry.at = retry.ctx.currentTime + 4;
    else if (!retry.loaded) this._roadRetry = null;
  }

  _connectRoad(tiresDest, roadDest, sources) {
    const ctx = this.ctx;
    let node;
    try {
      node = new AudioWorkletNode(ctx, "ar01-tires-road", {
        numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2],
      });
      const tires = sources ? gain(ctx, 0) : tiresDest;
      const road = sources ? gain(ctx, 0) : roadDest;
      node.connect(tires, 0);
      node.connect(road, 1);
      if (sources) {
        tires.connect(tiresDest);
        road.connect(roadDest);
        // Bring back grip detail promptly. The wet road adds much more
        // spray energy, so let it settle separately from the tyre cue.
        const t = ctx.currentTime, tireEnd = t + .07;
        const roadEnd = tireEnd + .35 * this._wet;
        const ramp = (gate, value, end) => {
          // Holding an earlier fade-in target can cut the signal short.
          gate.gain.setValueAtTime(1 - value, t);
          gate.gain.linearRampToValueAtTime(value, end);
        };
        ramp(tires, 1, tireEnd);
        ramp(this.tiresFallbackGate, 0, tireEnd);
        ramp(road, 1, roadEnd);
        ramp(this.roadFallbackGate, 0, roadEnd);
        for (const source of sources) source.stop(roadEnd);
        // Release the old filters. The live kerb calculation still needs
        // the last four independent rumble amounts on the worklet path.
        this.tires = this.tires.map(({ rumble }) => ({ rumble }));
        this.wind = this.windStereo = this.roadGrain = this.gravel = this.spray = this.rain = null;
        this.kerbToothFreq = this.kerbFlutter = null;
        this.shudderFreq = this.shudderFreq2 = this.lockHopFreq = this.lockHopFreq2 = null;
      }
      this.tiresRoadWorklet = node;
      return true;
    } catch {
      node?.disconnect();
      return false;
    }
  }

  // Silence the car in a still frame, keeping the player's mute and mixer
  // settings untouched. This also avoids revving through an edit or seek.
  setStill(value) {
    if (!this._built) { this.still = value; return; }
    const t = this.ctx.currentTime;
    if (this.still === value) return this._rest(t);
    this.still = value;
    if (this._auto) {
      this._driven ||= !value;
      this._enter(value ? (this._driven ? "pause" : "menu") : "drive");
    }
    this.resetMotion();
    this._applyScene(0.02);
  }

  /** Lets the car, the crowd and the radio through, or not: they are silent in a still picture and behind the menus. */
  _applyScene(tau) {
    if (!this.playback) return;
    const t = this.ctx.currentTime, game = SCENES[this.scene][0], air = this._menuLevel(), open = this.still ? 0 : game;
    // Silence the bus too. An old cue or a delayed worklet message must
    // never leak into an incident, the lights or a technical replay.
    const gain = this.musicOut.gain;
    const level = this.score === "drive" || this.score === "incident" ? 0 : 1.35;
    if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(t);
    else {
      const value = gain.value;
      gain.cancelScheduledValues(t);
      gain.setValueAtTime(value, t);
    }
    gain.linearRampToValueAtTime(level, t + (level ? .12 : .018));
    this.ownBranch.wake(t, 0.5);
    cancel(this.playback.gain, t);
    target(this.playback.gain, open, t, tau);
    // Leave the finish film, crowd and radio intact. A frozen classification
    // can still receive idle updates while the driver reads the result.
    this._classified = this.scene === "results" && ["victory","results","retirement"].includes(this.score);
    target(this.ownSource.gain, this._classified || this._stall > .4 ? 0 : LEVEL.own, t, .052);
    const speaking = open > 0 && this._radioDuckActive;
    target(this.radioDuck.gain, speaking ? 0.63 : 1, t, tau);
    target(this.standDuck.gain, speaking ? .57 : 1, t, tau);
    target(this.musicDuck.gain, speaking ? .36 : 1, t, tau);
    if (this.tyreRadio) target(this.tyreRadio.gain, speaking ? this._tyreRadioGain() : 1, t, tau);
    target(this.impactGate.gain, open, t, tau);
    if (this._pitCrowdDipEnd > t) {
      cancel(this.crowdGate.gain, t);
      this._pitCrowdDipEnd = 0;
    }
    target(this.crowdGate.gain, open, t, tau);
    if (this.radioGate) target(this.radioGate.gain, open, t, tau);
    if (open !== this._open && !open) this._field.update(null, "chase", this._pose, t, 0);
    this._open = open;
    this.trackside.sync();
    this.contacts.sync();
    this.surfaces.sync();
    this.service.sync();
    this.events.sync();
    if (air) this.menuBranch.wake(t);
    target(this.menuAir.gain, air, t, air ? Math.max(tau, 0.25) : FADE);
  }

  /**
   * "menu", "grid", "drive", "pause", "results" or "replay". Everything changes over within 150 ms; behind the menus the
   * circuit goes on in the distance. Returns to where it was with the next call.
   */
  setScene(name, score = name) {
    this._auto = false;
    this._enter(name, score);
  }

  playControl(kind, side = 0) {
    return this.detail?.controls.play(kind, side) ?? false;
  }

  // Don't add a fictional passing car and cheering behind a stopped race.
  _menuLevel() { return this.score === "incident" ? 0 : SCENES[this.scene][1]; }

  _enter(name, score = name) {
    if (!SCENES[name] || (name === this.scene && score === this.score)) return;
    if (name === "replay" || this.scene === "replay") {
      this.detail?.clear();
      this.trackside.clear();
      this.contacts.clear();
      this.surfaces.clear();
      this.service.clear();
      this.events.clear();
    }
    this.scene = name;
    this.score = score;
    if (this._dozing) this._wake();
    this._quietSince = -1;
    if (this._built) this._applyScene(FADE);
    for (const f of this._onScene) f(name, score);
  }

  /** Calls `f(scene, score)` now and with every change. */
  onScene(f) { this._onScene.push(f); f(this.scene, this.score); }

  /** Twenty times a second, also while no frame is drawn. */
  _tick() {
    if (!this._built || this.ctx.state !== "running") return;
    const t = this.ctx.currentTime;
    if (this._roadRetry?.at <= t && !this.muted && this.mix.master > 0 && !this._faded)
      this._retryRoad(this._roadRetry);
    if (this._menuLevel() > 0 && !this.muted) { this.menuBranch.wake(t); this._circuitBehindMenu(t); }
    this._rest(t);
    this._watchLoad(t);
    this.contacts.watch(t);
    this.surfaces.watch(t);
    this.events.watch(t);
    // Silence costs nothing: ten seconds of it and the audio engine stops
    const heard = !this.muted && this.mix.master > 0 && (this._open > 0 || (this._menuLevel() > 0 && this.mix.crowd > 0) || this.musicOn);
    if (heard) this._quietSince = -1;
    else if (this._quietSince < 0) this._quietSince = t;
    else if (t - this._quietSince > DOZE_S) { this._dozing = true; this.ctx.suspend().catch(() => {}); }
  }

  /** One car on a practice lap, 130 to 340 m away, a breeze that comes and goes, and the crowd if the game does not drive it. */
  _circuitBehindMenu(t) {
    const lap = this._lap, dt = clamp(t - lap.t, 0, 0.1);
    lap.t = t;
    if (this.menuBreeze) target(this.menuBreeze.level.gain, 0.03 + 0.014 * Math.sin(t * 0.31) + 0.009 * Math.sin(t * 0.83 + 1), t, 0.4);
    if (this.crowdWorklet && !(t - this._crowdAt < 0.5)) {
      const p = this.crowdWorklet.parameters;
      setParam(p, "excite", 0.30 + 0.10 * Math.sin(t * 0.17), t, 0.5);
      setParam(p, "applause", 0.05, t, 0.5);
      setParam(p, "proximity", 0.35, t, 0.5);
    }
    if (this._open > 0 || this._light > 1) return;
    lap.x = (lap.x + dt / 47) % 1; // a lap takes 47 s
    const a = lap.x * Math.PI * 2, corner = Math.max(0, Math.sin(a * 5 + 0.7)), speed = 78 - 46 * corner * corner;
    const gear = clamp(Math.round(1.4 + speed / 15), 2, 8), low = (gear - 1.9) * 15, rpm = 4300 + 2700 * clamp((speed - low) / 17);
    lap.rpm += (rpm - lap.rpm) * (gear === lap.gear ? 1 - Math.exp(-dt * 6) : 1);
    lap.gear = gear;
    const x = 215 * Math.cos(a), z = 90 + 235 * Math.sin(a), dist = Math.hypot(x, z), rate = speed * (-x * Math.sin(a) + z * Math.cos(a)) / Math.max(1, dist);
    MENU_CAR.dist = Math.max(130, dist); MENU_CAR.rpm = lap.rpm; MENU_CAR.gear = gear; MENU_CAR.speed = speed;
    MENU_CAR.throttle = Math.cos(a * 5 + 0.7) < 0 || corner === 0 ? 0.95 : 0.1; MENU_CAR.pan = x / Math.max(1, dist); MENU_CAR.doppler = 343 / (343 + clamp(rate, -90, 90));
    this._field.update(MENU_CARS, "chase", MENU_EAR, t, 0);
  }

  /** 0 full, 1 medium (fewer cars placed one by one), 2 light (also no rooms and echoes). */
  setQuality(step) {
    this._light = clamp(step | 0, 0, 2);
    this._field.maxNear = [8, 4, 2][this._light];
  }
  get quality() { return this._light; }

  /**
   * Notices when the audio thread cannot keep up: its clock then falls behind the wall clock for good. Three seconds with
   * dropouts within ten, and the sound does with less.
   */
  _watchLoad(t) {
    const w = this._load, now = performance.now() / 1000, stats = this.ctx.playbackStats;
    w.floor = Math.min(w.floor, now - t);
    if (now - w.from < 1) return;
    const events = stats ? finite(stats.underrunEvents, finite(stats.fallbackFramesEvents, -1)) : -1;
    const late = events >= 0 ? w.under >= 0 && events > w.under : w.floor - w.last > 0.012;
    w.under = events; w.last = w.floor; w.floor = Infinity; w.from = now;
    if (late) w.hits.push(now);
    while (w.hits.length && now - w.hits[0] > 10) w.hits.shift();
    if (w.hits.length >= 3 && this._light < 2 && now - w.changed > 10) {
      w.hits.length = 0; w.changed = now;
      this.setQuality(this._light + 1);
    }
  }

  /** "headphones" (each car where it is), "speakers" (no head in between) or "night" (nothing loud, nothing deep). */
  setListening(how) {
    this.listening = how === "speakers" || how === "night" ? how : "headphones";
    this._field.flat = this.listening === "speakers";
    if (!this.nightIn || !this.channels) return;
    const t = this.ctx.currentTime, master = this.channels.master, night = this.listening === "night";
    if (night === !!this._nightOn) return;
    this._nightOn = night;
    if (night) {
      master.connect(this.nightIn); this.nightOut.connect(this.toLimiter);
      target(this.nightOut.gain, .71, t, 0.03);
      master.disconnect(this.toLimiter);
    } else {
      master.connect(this.toLimiter);
      master.disconnect(this.nightIn); this.nightOut.disconnect();
      this.nightOut.gain.value = 0;
    }
  }

  /**
   * Trigger a crowd reaction from the stands. Cheer kinds: record, beat_ghost, overtake_p1, overtake,
   * pb, start, sector, lead (player takes the lead), finish (scaled by intensity; >= 1.05 adds a chant).
   * Reaction kinds: gasp (sharp intake + falling "ooh" on a crash), dismay (descending "aww" groan),
   * panic (screams for a crash into a stand), chant (rhythmic clap/"HEY" bed for big moments).
   * Quieter ones from the places nearby only: ooh, scream, worry (murmuring turns anxious), relief (a breath out,
   * then applause without horns).
   * `pan` is the event's world-space direction relative to the listener's right vector (-1..1). `pos` {x,y,z}, when
   * known, makes those nearest to it the loudest.
   */
  triggerCrowdCheer(kind = "beat_ghost", intensity = 1.0, pan = 0, pos = null) {
    const k = clamp(finite(intensity, 1.0), 0.1, 1.4);
    const p = clamp(finite(pan, 0), -0.9, 0.9);
    const near = this.audible && !this.still ? this.places : null;
    if (pos) this.trackside.event(kind, pos, k);
    if (kind === "ooh") { near?.event("ooh", 0.8 * k, pos, 70); return; }
    if (kind === "scream") { near?.event("scream", k, pos, 80); return; }
    if (kind === "worry") { this._crowdMood.worry = Math.max(this._crowdMood.worry, Math.min(1, k)); return; }
    if (kind === "relief") {
      const mood = this._crowdMood;
      mood.worry = 0; mood.hushFrom = mood.hushTo = -1;
      near?.event("relief", k, pos, 120);
      this._crowdBurst = Math.max(this._crowdBurst, 0.4 * k);
      this._crowdBurstApplause = Math.max(this._crowdBurstApplause, 0.9 * k);
      this._crowdBurstDecay = 0.3;
      this._crowdBurstPan = p;
      return;
    }
    near?.event(kind === "gasp" ? "gasp" : kind === "dismay" ? "aww" : kind === "panic" ? "scream" : kind === "chant" ? "shout" : "cheer",
      kind === "sector" ? 0.4 * k : 0.85 * k, pos, kind === "panic" ? 80 : 130);
    if (kind === "panic") near?.event("gasp", 0.8 * k, pos, 110);
    if (kind === "gasp") {
      this._crowdGasp = Math.max(this._crowdGasp * 0.5, Math.min(1.4, 0.95 * k));
      this._crowdGaspKick = true;
      this._crowdReactPan = p;
      this._crowdShock = Math.max(this._crowdShock, Math.min(1, 0.85 * k));
      return;
    }
    if (kind === "dismay") {
      this._crowdDismay = Math.max(this._crowdDismay * 0.5, Math.min(1.4, 0.9 * k));
      this._crowdDismayKick = true;
      this._crowdReactPan = p;
      return;
    }
    if (kind === "panic") {
      this._crowdPanic = Math.max(this._crowdPanic, Math.min(1.4, 1.0 * k));
      if (this._crowdGasp < 0.5) {
        this._crowdGasp = Math.min(1.4, 0.85 * k);
        this._crowdGaspKick = true;
      }
      this._crowdReactPan = p;
      this._crowdShock = Math.max(this._crowdShock, Math.min(1, k));
      return;
    }
    if (kind === "chant") {
      this._crowdChant = Math.max(this._crowdChant, Math.min(1.1, 0.85 * k));
      this._crowdChantHold = Math.max(this._crowdChantHold, 6.0);
      return;
    }
    let burst = 0.55 * k;
    let applause = 0.50 * k;
    let decay = 0.55;
    let horn = 0;
    if (kind === "record") {
      burst = Math.min(1.42, 1.32 * k);
      applause = Math.min(1.18, 1.12 * k);
      decay = 0.34;
      horn = 0.95;
    } else if (kind === "beat_ghost") {
      burst = Math.min(1.35, 1.18 * k);
      applause = Math.min(1.12, 1.04 * k);
      decay = 0.39;
      horn = 0.80;
    } else if (kind === "overtake_p1") {
      burst = Math.min(1.32, 1.15 * k);
      applause = Math.min(1.10, 1.02 * k);
      decay = 0.42;
      horn = 0.72;
    } else if (kind === "overtake") {
      burst = Math.min(1.02, 0.78 * k);
      applause = Math.min(0.92, 0.72 * k);
      decay = 0.56;
      horn = 0;
    } else if (kind === "pb") {
      burst = Math.min(1.15, 0.92 * k);
      applause = Math.min(1.0, 0.86 * k);
      decay = 0.44;
      horn = 0;
    } else if (kind === "start") {
      burst = Math.min(1.30, 1.12 * k);
      applause = Math.min(1.08, 0.94 * k);
      decay = 0.44;
      horn = 0.65;
    } else if (kind === "sector") {
      burst = Math.min(0.85, 0.58 * k);
      applause = Math.min(0.70, 0.44 * k);
      decay = 0.95;
      horn = 0;
    } else if (kind === "lead") {
      burst = Math.min(1.40, 1.24 * k);
      applause = Math.min(1.12, 1.04 * k);
      decay = 0.38;
      horn = 0.85;
    } else if (kind === "finish" || kind === "victory") {
      burst = Math.min(1.42, 1.02 * k);
      applause = Math.min(1.18, 0.95 * k);
      decay = k >= 1.0 ? 0.26 : 0.48;
      horn = k >= 1.0 ? 0.95 : 0;
      if (k >= 1.05) {
        this._crowdChant = Math.max(this._crowdChant, Math.min(1.1, 0.7 * k));
        this._crowdChantHold = Math.max(this._crowdChantHold, 5.0);
      }
    } else {
      burst = Math.min(0.75, 0.46 * k);
      applause = Math.min(0.75, 0.54 * k);
      decay = 0.62;
      horn = 0;
    }
    this._crowdBurst = Math.max(this._crowdBurst, burst);
    this._crowdBurstApplause = Math.max(this._crowdBurstApplause, applause);
    this._crowdBurstDecay = Math.min(this._crowdBurstDecay, decay);
    this._crowdBurstPan = p;
    if (horn > 0) {
      this._crowdHornTimer = 0.22;
      this._crowdHornLevel = Math.max(this._crowdHornLevel, horn);
    }
    this._crowdVisual = Math.max(this._crowdVisual, clamp(burst * 1.08, 0, 1.45));
  }

  /**
   * Where people watch from: the zones of buildCrowdZones() (crowd-react.js), once per track; null for none.
   * Gives stands, banks, fan zones and camps their own voices from their own directions, and camps a radio.
   */
  setCrowdZones(zones, posts = null, actors = null, flagMarshal = null) {
    this._crowdZones = crowdPlaces(zones);
    this.trackside.layout(this._crowdZones, posts, actors, flagMarshal);
    this.places?.setPlaces(this._crowdZones);
    this._campRadios.length = 0;
    const camps = this._crowdZones.filter((p) => p.camp);
    // Every other camp has the radio on
    camps.forEach((c, i) => { if (i % 2 === 0) this._campRadios.push({ active: true, kind: "radio", x: c.x + 1.5, y: c.y - 0.3, z: c.z - 1, level: 1, rate: 0 }); });
  }

  // Pull down celebration without killing an alarm, a gasp or the hush
  // that a serious incident leaves behind.
  stopCelebration() {
    this.trackside.alarm();
    this._crowdBurst = this._crowdBurstApplause = this._crowdChant = this._crowdChantHold = 0;
    this._crowdHornTimer = this._crowdHornLevel = this._crowdVisual = 0;
    this._crowdMood.gladLeft = 0;
  }

  /**
   * The crowd sees a crash, by GRADE (crowd-react.js): 0 heads turn, 1 a gasp, 2 a gasp and then silence, 3 screams.
   * `pos` {x,y,z}: those nearest are loudest. After 2 and 3 the crowd stays hushed until crowdRelief(), or for 25 s,
   * unless updateCrowd() is given a `hush` of its own.
   */
  crowdIncident(grade, pos = null, pan = 0) {
    const g = Math.round(finite(grade, -1));
    if (g < 0) return;
    const m = this._crowdMood, t = this.ctx ? this.ctx.currentTime : 0;
    if (g === 0) { this.triggerCrowdCheer("ooh", .4, pan, pos); return; }
    if (g === 1) { this.triggerCrowdCheer("gasp", 0.7, pan, pos); return; }
    this.stopCelebration();
    if (g === 2) {
      this.triggerCrowdCheer("gasp", 1.05, pan, pos);
    } else {
      this.triggerCrowdCheer("panic", 1.2, pan, pos);
      this.trackside.event("evacuate", pos);
    }
    m.worry = 1;
    m.hushFrom = t + (g === 2 ? 2 : 4.2);
    m.hushTo = t + 27;
  }

  /** The driver is out and waves: breath comes back, then applause. No horns, nobody is celebrating. */
  crowdRelief(intensity = 1, pan = 0, pos = null, glad = 0) {
    this.triggerCrowdCheer("relief", intensity, pan, pos);
    if (glad > 0) this.trackside.event("unharmed", pos);
    // Nothing is wrong with him: after the breath out comes the cheer, from those who can see him first
    if (glad > 0) { const m = this._crowdMood; m.gladIn = 0.7; m.glad = clamp(finite(glad, 1), 0, 1); m.gladPan = pan; m.gladLeft = 4; m.gladPos = pos; }
  }

  _stepGlad(dt) {
    const m = this._crowdMood;
    if (!(m.gladLeft > 0)) return;
    if (m.worry > 0.5 || m.hushFrom >= 0) { m.gladLeft = 0; return; } // the next accident
    if ((m.gladIn -= dt) > 0) return;
    const first = m.gladLeft === 4, k = m.glad * (first ? 1 : 0.8 - 0.12 * (4 - m.gladLeft));
    this.places?.event("cheer", 1.15 * k, m.gladPos, 170);
    if (first) {
      this._crowdBurst = Math.max(this._crowdBurst, 0.95 * k); this._crowdBurstApplause = Math.max(this._crowdBurstApplause, 0.95 * k);
      this._crowdBurstDecay = 0.22; this._crowdBurstPan = clamp(finite(m.gladPan, 0), -0.9, 0.9);
    }
    m.gladLeft--; m.gladIn = 0.9 + 0.7 * Math.random();
  }

  /** Smoothly clear active crowd celebration bursts (on restart, replay entry, or menu exit). */
  stopCrowdCheer() {
    this.trackside.clearCrowd();
    const mood = this._crowdMood;
    mood.hush = mood.worry = mood.gladLeft = 0; mood.hushFrom = mood.hushTo = -1;
    this.places?.clear();
    this._crowdBurst = 0;
    this._crowdBurstApplause = 0;
    this._crowdBurstDecay = 0.45;
    this._crowdHornTimer = 0;
    this._crowdHornLevel = 0;
    this._crowdVisual = 0;
    this._crowdGasp = 0;
    this._crowdDismay = 0;
    this._crowdPanic = 0;
    this._crowdChant = 0;
    this._crowdChantHold = 0;
    this._crowdShock = 0;
    this._crowdGaspKick = false;
    this._crowdDismayKick = false;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.crowdWorklet) {
      const p = this.crowdWorklet.parameters;
      setParam(p, "excite", 0, t, 0.04);
      setParam(p, "burst", 0, t, 0.04);
      setParam(p, "applause", 0, t, 0.04);
      setParam(p, "horn", 0, t, 0.02);
      setParam(p, "gasp", 0, t, 0.04);
      setParam(p, "dismay", 0, t, 0.04);
      setParam(p, "panic", 0, t, 0.04);
      setParam(p, "chant", 0, t, 0.04);
    }
    if (this.crowdLoop) target(this.crowdLoop.level, 0, t, 0.04);
  }

  /**
   * Zero-allocation 3D Web Audio listener pose sync (supports modern AudioParam
   * positionX/forwardX/upX and legacy setPosition/setOrientation with safe try/catch).
   */
  setListenerPose(posX, posY, posZ, fwdX, fwdY, fwdZ, upX = 0, upY = 1, upZ = 0) {
    const px = finite(posX, 0);
    const py = finite(posY, 0);
    const pz = finite(posZ, 0);
    let fx = finite(fwdX, 0), fy = finite(fwdY, 0), fz = finite(fwdZ, -1);
    const fLen = Math.hypot(fx, fy, fz);
    if (fLen > 1e-5) { fx /= fLen; fy /= fLen; fz /= fLen; }
    else { fx = 0; fy = 0; fz = -1; }
    let ux = finite(upX, 0), uy = finite(upY, 1), uz = finite(upZ, 0);
    const uLen = Math.hypot(ux, uy, uz);
    if (uLen > 1e-5) { ux /= uLen; uy /= uLen; uz /= uLen; }
    else { ux = 0; uy = 1; uz = 0; }
    // Right-handed listener right vector: right = normalize(fwd x up)
    let rx = fy * uz - fz * uy;
    let ry = fz * ux - fx * uz;
    let rz = fx * uy - fy * ux;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen > 1e-5) { rx /= rLen; ry /= rLen; rz /= rLen; }
    else { rx = 1; ry = 0; rz = 0; }

    const wasSet = this._listenerSet;
    const jumpDist = wasSet ? Math.hypot(px - this._lx, py - this._ly, pz - this._lz) : Infinity;
    if (wasSet && jumpDist > 25) {
      this.trackside.clear();
      this.contacts.clear();
      this.surfaces.clear();
      this.service.clear();
      // A camera cut resets spatial voices. Keep the race's in-flight bank downloads.
      this.events.clear(false);
    }
    this._lx = px; this._ly = py; this._lz = pz;
    this._lfx = fx; this._lfy = fy; this._lfz = fz;
    this._lux = ux; this._luy = uy; this._luz = uz;
    this._lrx = rx; this._lry = ry; this._lrz = rz;
    this._listenerSet = true;
    const pose = this._pose;
    pose.set = true; pose.x = px; pose.y = py; pose.z = pz;
    pose.fx = fx; pose.fy = fy; pose.fz = fz; pose.rx = rx; pose.ry = ry; pose.rz = rz;

    const L = this.ctx?.listener;
    if (!L) return;
    const t = this.ctx.currentTime;
    const snap = !wasSet || jumpDist > 25;
    try {
      if (L.positionX && typeof L.positionX.setValueAtTime === "function") {
        if (snap) {
          cancel(L.positionX, t);
          cancel(L.positionY, t);
          cancel(L.positionZ, t);
          setParamAt(L.positionX, px, t);
          setParamAt(L.positionY, py, t);
          setParamAt(L.positionZ, pz, t);
        } else {
          target(L.positionX, px, t, 0.015);
          target(L.positionY, py, t, 0.015);
          target(L.positionZ, pz, t, 0.015);
        }
      } else if (typeof L.setPosition === "function") {
        L.setPosition(px, py, pz);
      }
      if (L.forwardX && typeof L.forwardX.setValueAtTime === "function"
          && L.upX && typeof L.upX.setValueAtTime === "function") {
        if (snap) {
          cancel(L.forwardX, t);
          cancel(L.forwardY, t);
          cancel(L.forwardZ, t);
          cancel(L.upX, t);
          cancel(L.upY, t);
          cancel(L.upZ, t);
          setParamAt(L.forwardX, fx, t);
          setParamAt(L.forwardY, fy, t);
          setParamAt(L.forwardZ, fz, t);
          setParamAt(L.upX, ux, t);
          setParamAt(L.upY, uy, t);
          setParamAt(L.upZ, uz, t);
        } else {
          target(L.forwardX, fx, t, 0.015);
          target(L.forwardY, fy, t, 0.015);
          target(L.forwardZ, fz, t, 0.015);
          target(L.upX, ux, t, 0.015);
          target(L.upY, uy, t, 0.015);
          target(L.upZ, uz, t, 0.015);
        }
      } else if (typeof L.setOrientation === "function") {
        L.setOrientation(fx, fy, fz, ux, uy, uz);
      }
    } catch { /* guard browser/mock AudioListener quirks */ }
  }

  /**
   * Sounds of the crews and camps, once a frame. `list` holds pooled emitters `{active, kind, x, y, z, level, rate}`
   * or arrays of them; nothing is copied or kept but the reference. `listener` ({x,y,z}) defaults to the camera of
   * setListenerPose(). Kinds and what `rate` means:
   *   siren (0..1 two-tone, 2 wail, 3 yelp; a second siren picks another type, a parked one falls silent),
   *   diesel (to 0.5 idle, 1.1 full revs), fire, extinguisher, crane (0..1 speed of the boom), beeper and broom (tempo,
   *   1 = normal), applause_driver, grill, radio.
   * `level` 0..1 opens and closes the sound without a click; for a fire it is also the size of the flames.
   */
  setWorldEmitters(list, listener = null) {
    if (!this.incident || !this.audible || this.still) return;
    const own = listener && Number.isFinite(listener.x);
    this._emitterLists[0] = list;
    this.incident.emitters(
      this._emitterLists, own ? listener.x : this._lx, own ? listener.y : this._ly, own ? listener.z : this._lz,
      clamp(this.mix.crowd / MIX.crowd),
    );
  }

  _readPos(pos) {
    const e = this._ear;
    if (Array.isArray(pos)) { e.x = pos[0]; e.y = pos[1]; e.z = pos[2]; }
    else if (pos) { e.x = pos.x; e.y = pos.y; e.z = pos.z; }
    return !!pos && Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.z) ? e : null;
  }

  _worldEvent(kind, tag, severity, pos, speed, delay = 0) {
    const sev = clamp(finite(severity, 0), 0, 1.5);
    if (!this.audible || this.still || !(sev > 0.02)) return;
    const p = this._readPos(pos);
    const struct = crashStruct(tag, 2);
    if (kind !== "tail") this.events.object(struct, tag, sev, 0, p, kind === "collapse");
    const t = this.ctx.currentTime;
    if (this.incident) {
      if (!p) {
        if (kind === "tail") this.incident.ownTail(struct, sev, delay);
        else this.incident.hit(struct, sev, speed, 0, this._lastCam === "cockpit" || this._lastCam === "helmet");
        return;
      }
      // The player's own crash into the same thing already carries part of its voice
      const near = Math.hypot(p.x - this._lx, p.y - this._ly, p.z - this._lz) < 25;
      const k = kind === "collapse" && near && t - this._ownHitAt < 0.4 ? 0.6 : 1;
      this.incident.at(kind, struct, sev * k, speed, p.x, p.y, p.z, this._lx, this._ly, this._lz, delay);
      return;
    }
    if (kind === "tail") return;
    let level = 1, pan = 0;
    if (p) {
      const dx = p.x - this._lx, dy = p.y - this._ly, dz = p.z - this._lz, d = Math.hypot(dx, dy, dz);
      level = Math.min(1, 14 / Math.max(1, d));
      pan = clamp((dx * this._lrx + dy * this._lry + dz * this._lrz) / Math.max(1, d), -0.85, 0.85);
    }
    if (sev * level > 0.04) this.impact(sev * level, 2, speed, pan);
  }

  /**
   * Something that is not the player's car breaks at `pos` ({x,y,z} or [x,y,z]): a coach, tent, booth, table, grill,
   * stand, fence or sign. `tag` is the collider or layout tag. Severity 0..1.5.
   */
  structureCrash(tag, severity, pos) { this._worldEvent("collapse", tag, severity, pos, 20); }

  /** Another car crashes at `pos` into something with this tag ("armco", "concrete", "car" ...). */
  worldCrash(tag, severity, pos, speed = 30) { this._worldEvent("hit", tag, severity, pos, finite(speed, 30)); }

  /**
   * Two to four seconds of settling metal, falling glass, a rolling wheel, drips and ticks at `pos` (null = around the
   * player). Hard impact()s bring their own; calling this as well only tops it up.
   */
  crashTail(severity, pos = null, tag = "concrete") { this._worldEvent("tail", tag, severity, pos, 0, 0.1); }

  /**
   * The other cars, once a frame: every car within RIVAL_HEAR_M, nearest first or not. Pooled objects
   * {id, dist, rpm, gear, throttle, brake, speed, doppler, pan, lockup, pop, x, y, z}; null silences them.
   */
  updateRivals(nearest = null, camera = 0, reset = false) {
    if (!this._built || (!this._open && this._menuLevel())) return; // behind the menus one car laps on its own
    const t = this.ctx.currentTime, list = nearest && nearest.length ? nearest : null;
    const view = typeof camera === "string" ? camera : camera > 0.5 ? "cockpit" : "chase";
    if (!reset) this.trackside.update(list, view, t, this._wet);
    else this.trackside.rivals.clear(t);
    this._nearRival = this._field.update(list, view, this._pose, t, this._wet, this.trackside);
    const standIn = !this._field.ready && list; // once the loops are there the stand-ins fade out and sleep for good
    if (standIn) this.standInBranch.wake(t);
    if (standIn || this.standInBranch.on) this._updateRivalVoices(standIn ? nearest : null, camera);
  }

  _updateRivalVoices(nearest = null, cameraArg = 0) {
    const t = this.ctx.currentTime;
    const nyq = nyquistCap(this.ctx);
    const isStr = typeof cameraArg === "string";
    const isTv = isStr && cameraArg === "tv";
    const isCockpitCam = isStr && (cameraArg === "cockpit" || cameraArg === "helmet");
    const blend = !isStr ? clamp(finite(cameraArg, 0), 0, 1) : (isCockpitCam ? 1 : 0);
    let volMul, lpMul;
    if (!isStr || isCockpitCam) {
      volMul = 1 - 0.38 * blend;
      lpMul = 1 - 0.44 * blend;
    } else if (cameraArg === "tcam") {
      volMul = 0.92;
      lpMul = 0.90;
    } else if (cameraArg === "bumper") {
      volMul = 0.95;
      lpMul = 0.95;
    } else if (isTv) {
      volMul = 1.08;
      lpMul = 1.0;
    } else {
      volMul = 1.04;
      lpMul = 1.06;
    }
    const maxDist = isTv ? 118 : 62;
    const dopLo = isTv ? 0.72 : 0.78;
    const dopHi = isTv ? 1.32 : 1.26;
    let packCount = 0;
    let packRpmSum = 0;
    let packProxSum = 0;
    for (let i = 0; i < this.rivalVoices.length; i++) {
      const v = this.rivalVoices[i];
      const r = nearest && i < nearest.length ? nearest[i] : null;
      if (!r || !Number.isFinite(r.dist) || r.dist > maxDist) {
        target(v.vol.gain, 0, t, 0.06);
        if (v.hybridGain) target(v.hybridGain.gain, 0, t, 0.05);
        if (v.lockGain) target(v.lockGain, 0, t, 0.04);
        if (v.airGain) target(v.airGain, 0, t, 0.06);
        if (v.gritGain) target(v.gritGain, 0, t, 0.06);
        if (v.gritLowGain) target(v.gritLowGain, 0, t, 0.06);
        if (v.burbleGain) target(v.burbleGain, 0, t, 0.05);
        if (v.popEnv) target(v.popEnv, 0, t, 0.02);
        v.prevGear = null;
        v.prevRpm = 0;
        v.prevThrottle = 0;
        v.prevTime = 0;
        v.burbleEnv = 0;
        v.hasPrevPos = false;
        v.id = null;
        v.popAfter = 0;
        v.popping = false;
        continue;
      }
      const prox = isTv
        ? clamp(1 / (1 + Math.max(0, r.dist - 5.5) / 16.0), 0, 1) * fade(118 - r.dist, 0, 18)
        : Math.pow(clamp(1 - r.dist / maxDist, 0, 1), 1.55);
      const doppler = clamp(finite(r.doppler, 1), dopLo, dopHi) * clamp(finite(r.rate, 1), .2, 2.5);
      const rpm = clamp(finite(r.rpm, 3200), 900, 8200);
      const load = clamp(finite(r.throttle, 0.5), 0.08, 1);
      const rBrake = clamp(finite(r.brake, 0), 0, 1);
      // Real rival speed for passing air-whoosh (defaults to 0 so parked cars NEVER emit phantom whoosh!)
      const rSpeed = clamp(finite(r.speed, 0), 0, 120);
      if (r.dist <= 35) {
        packCount++;
        packRpmSum += rpm;
        packProxSum += prox;
      }
      // Stable r.id hash personality detune & five kinds of engine
      // (deep and gritty, sharp, singing upper-mid, industrial, deep thump)
      const idHash = hashRivalId(r.id, i);
      const mfgIdx = idHash % 5;
      const detune = 1 + (((idHash % 41) - 20) * 0.0009);
      const tbR = clamp((rpm - 900) / 6700, 0, 1.15);
      const f1RpmR = 4050 + 9650 * Math.pow(tbR, 0.96);
      const fBank = clampHz((f1RpmR / 60) * 3.0 * doppler * detune, 110, 960, nyq);
      const mfgBp = [920, 1380, 1240, 1080, 840][mfgIdx];
      const mfgTailHz = [480, 620, 580, 530, 450][mfgIdx];
      target(v.oscA.frequency, fBank, t, 0.028);
      target(v.oscB.frequency, clampHz(fBank * 2.003, 220, 1920, nyq), t, 0.028);
      if (v.oscC) target(v.oscC.frequency, clampHz(fBank * 1.502, 160, 1440, nyq), t, 0.028);
      if (v.oscD) target(v.oscD.frequency, clampHz(fBank * 0.498, 55, 480, nyq), t, 0.028);
      if (v.oscE) target(v.oscE.frequency, clampHz(fBank * 0.667, 70, 640, nyq), t, 0.028);
      if (v.drive) target(v.drive.gain, clamp(0.58 + 0.56 * load, 0.35, 1.35), t, 0.030);
      if (v.tailpipe) {
        const tailBase = clamp(mfgTailHz + 175 * clamp(tbR, 0, 1) + 55 * load, 420, 850);
        target(v.tailpipe.frequency, clampHz(tailBase * doppler, 340, 1120, nyq), t, 0.036);
      }
      target(v.bp.frequency, clampHz((mfgBp + 280 * load) * doppler, 320, 4600, nyq), t, 0.036);
      const lpHz = isTv
        ? clampHz((15500 * Math.exp(-Math.max(0, r.dist - 6) / 38) + 900) * lpMul, 750, 7400, nyq)
        : clampHz((1650 + 4800 * prox) * lpMul, 650, 7200, nyq);
      const blocked = this.trackside.barriers?.blocked(this._pose, r);
      target(v.lp.frequency, blocked ? .24 * lpHz : lpHz, t, 0.045);

      // Extract optional world-space (x, y, z) coordinates for 3D HRTF PannerNode spatialization
      let hasWorldPos = false;
      let rx = 0, ry = 0, rz = 0;
      if (Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.z)) {
        rx = r.x; ry = r.y; rz = r.z; hasWorldPos = true;
      } else if (r.pos) {
        const px = Array.isArray(r.pos) ? r.pos[0] : r.pos.x;
        const py = Array.isArray(r.pos) ? r.pos[1] : r.pos.y;
        const pz = Array.isArray(r.pos) ? r.pos[2] : r.pos.z;
        if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
          rx = px; ry = py; rz = pz; hasWorldPos = true;
        }
      }
      const use3dWorldAtten = !!(v.panner3d && hasWorldPos && this._listenerSet);
      const effProx = (blocked ? .42 : 1) * (use3dWorldAtten
        ? fade(maxDist - r.dist, 0, isTv ? 20 : 12) * (0.85 + 0.15 * prox)
        : prox);

      // Load-dependent overrun exhaust crackle & lift-off burble when rival RPM drops rapidly
      const rId = r.id ?? i;
      const sameRival = v.id === rId;
      if (!sameRival) { v.burbleEnv = 0; v.popAfter = 0; v.popping = false; }
      const dtR = (sameRival && v.prevTime > 0 && t > v.prevTime) ? clamp(t - v.prevTime, 0.004, 0.15) : 0.016;
      const rpmDropRate = (sameRival && v.prevRpm > 0) ? (v.prevRpm - rpm) / dtR : 0;
      const liftOff = sameRival && v.prevThrottle > 0.50 && load < 0.24 && rpm > 3400;
      const rapidDecel = sameRival && rpmDropRate > 950 && load < 0.36 && rpm > 2500 && rSpeed > 8;
      if (liftOff || rapidDecel) {
        const burstDrive = clamp(Math.max(liftOff ? 0.72 : 0, (rpmDropRate - 700) / 2800) * (1 - load), 0, 1);
        v.burbleEnv = Math.max(v.burbleEnv, burstDrive);
      } else {
        v.burbleEnv *= Math.exp(-dtR / 0.20);
        if (v.burbleEnv < 0.005) v.burbleEnv = 0;
      }

      // Pre-baked crackleBuf / pinkBuf combustion grit fed into rival's shaper scaled by load (+ warm burble bottom)
      if (v.gritGain) target(v.gritGain, 0.08 + 0.34 * load + 0.10 * v.burbleEnv, t, 0.035);
      if (v.gritLowGain) target(v.gritLowGain, 0.06 + 0.22 * load + 0.16 * v.burbleEnv, t, 0.035);
      if (v.gritFreq) target(v.gritFreq, clampHz(fBank * (2.2 + 0.6 * load), 380, 3200, nyq), t, 0.04);
      if (v.burbleGain && v.burbleFreq) {
        const burbleAmp = v.burbleEnv > 0.02
          ? clamp(effProx * v.burbleEnv * 0.24 * volMul * (0.55 + 0.45 * lpMul), 0, 0.34)
          : 0;
        const burbleHz = clampHz((420 + 360 * clamp(tbR, 0, 1) + mfgIdx * 28) * doppler, 320, 1350, nyq);
        target(v.burbleFreq, burbleHz, t, 0.025);
        target(v.burbleGain, burbleAmp, t, 0.022);
      }
      // Manufacturer-tinted 2026 turbo compressor whistle (2100–5200 Hz * doppler) crossfading into MGU-K braking regen whine (680–1950 Hz * doppler)
      if (v.hybridOsc && v.hybridGain) {
        const mfgTurboMul = [0.96, 1.08, 1.04, 1.00, 0.92][mfgIdx];
        const regenEnv = rBrake > 0.35 && rSpeed > 16
          ? fade(rBrake, 0.35, 0.85) * fade(rSpeed, 16, 48)
          : 0;
        const turboEnv = fade(load, 0.25, 0.92) * fade(rpm, 3200, 7000) * (1 - regenEnv);
        const turboHz = (2100 + 3100 * clamp(tbR, 0, 1) * (0.72 + 0.28 * load)) * mfgTurboMul * doppler;
        const regenHz = (680 + 1270 * clamp((rSpeed - 16) / 56, 0, 1)) * (0.94 + 0.03 * mfgIdx) * doppler;
        const hybridHz = regenEnv > 0.15
          ? clampHz(turboHz + (regenHz - turboHz) * regenEnv, 480, 7200, nyq)
          : clampHz(turboHz, 1200, 7200, nyq);
        const hybridAmp = effProx * (turboEnv * 0.038 + regenEnv * 0.052) * volMul * (0.45 + 0.55 * lpMul);
        target(v.hybridOsc.frequency, hybridHz, t, 0.030);
        target(v.hybridGain.gain, clamp(hybridAmp, 0, 0.14), t, 0.032);
      }
      // Same trigger as the loop renderer. Heavy braking alone is not a tyre lock.
      if (v.lockGain && v.lockFreq) {
        const lock = clamp(finite(r.lockup, 0), 0, 1) * fade(rSpeed, 1, 9);
        const screechAmp = clamp(effProx * lock * .22 * volMul * (.5 + .5 * lpMul), 0, .34);
        const baseScreechHz = 1280 + 820 * clamp(rSpeed / 65, 0, 1) + mfgIdx * 36;
        target(v.lockFreq, clampHz(baseScreechHz * doppler, 900, 4200, nyq), t, 0.025);
        target(v.lockGain, screechAmp, t, 0.024);
      }
      // Only an upshift cuts the engine. Infer one from RPM only for a
      // legacy car that sends no gear and is still pulling under load.
      const rGear = Number.isFinite(r.gear) ? (r.gear | 0) : null;
      const gearChanged = sameRival && rGear > 0 && v.prevGear > 0 && rGear !== v.prevGear;
      const rpmDropped = sameRival && rGear == null && v.prevGear == null && v.prevRpm - rpm > 850
        && rSpeed > 12 && load > .55 && v.prevThrottle > .4 && rBrake < .1;
      if (v.shiftDuck && ((gearChanged && rGear > v.prevGear) || rpmDropped)) {
        const d = v.shiftDuck.gain;
        hold(d, t);
        rampLin(d, 0.64, t + 0.005, 0, 1);
        rampLin(d, 1.0, t + 0.024, 0, 1);
        if (load > 0.55 && v.popEnv && v.popFreq && this.audible && t >= v.popAfter) {
          v.popAfter = t + 0.10;
          const crackPeak = clamp(effProx * 0.24 * load * volMul, 0.015, 0.34);
          const crackHz = clampHz((620 + (idHash % 7) * 52) * doppler, 340, 2100, nyq);
          cancel(v.popEnv, t);
          setParamAt(v.popFreq, crackHz, t, 20, nyq);
          setParamAt(v.popEnv, 0, t, 0, 1);
          rampLin(v.popEnv, crackPeak, t + 0.002, 0, 1);
          rampLin(v.popEnv, 0, t + 0.030, 0, 1);
        }
      }
      v.id = rId;
      v.prevGear = rGear;
      v.prevRpm = rpm;
      v.prevThrottle = load;
      v.prevTime = t;
      target(v.vol.gain, effProx * (0.115 + 0.145 * load) * volMul * this.trackside.rivals.motorLevel(r.id), t, 0.040);
      // A sustained overrun feeds the burble but is not a succession of impacts.
      const rPop = finite(r.pop, 0);
      const effPop = Math.max(rPop, liftOff ? .7 : 0);
      const trigger = effPop > .25 && (!v.popping || gearChanged);
      v.popping = effPop > .25;
      if (trigger && v.popEnv && v.popFreq && this.audible && t >= v.popAfter) {
        const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
        v.popAfter = t + (rPop > 0.25 ? 0.14 : 0.075 + (salt % 5) * 0.012);
        const popPeak = clamp(effProx * effPop * 0.46 * volMul, 0.02, 0.65);
        const popHz = clampHz((420 + ((idHash + salt) % 9) * 54) * doppler, 280, 1850, nyq);
        cancel(v.popEnv, t);
        setParamAt(v.popFreq, popHz, t, 20, nyq);
        setParamAt(v.popEnv, 0, t, 0, 1);
        rampLin(v.popEnv, popPeak, t + 0.002, 0, 1);
        rampLin(v.popEnv, 0, t + (rPop > 0.25 ? 0.058 : 0.038), 0, 1);
      }
      if (v.airGain && v.airFreq) {
        const dopBoost = 0.42 + 0.58 * clamp(Math.abs(doppler - 1) / 0.14, 0, 1);
        const brakeAir = rBrake > 0.55 ? fade(rBrake, 0.55, 0.95) * fade(rSpeed, 14, 48) * 0.085 : 0;
        const airProx = use3dWorldAtten
          ? fade(maxDist - r.dist, 0, 20) * (isTv ? Math.pow(clamp(1 - (r.dist - 4) / 26, 0, 1), 1.0) : prox)
          : (isTv ? Math.pow(clamp(1 - (r.dist - 4) / 26, 0, 1), 1.65) : prox * prox);
        const whoosh = rSpeed > 0.5
          ? (airProx * fade(rSpeed, 14, 58) * 0.34 * dopBoost + effProx * brakeAir) * volMul
          : 0;
        const brakeShift = rBrake > 0.55 ? 1 + 0.42 * fade(rBrake, 0.55, 0.95) : 1;
        target(v.airGain, whoosh, t, 0.03);
        target(v.airFreq, clampHz((320 + rSpeed * 9.5) * doppler * brakeShift, 240, 2200, nyq), t, 0.03);
      }
      if (v.panner3d) {
        let px = rx, py = ry, pz = rz;
        if (!use3dWorldAtten) {
          // Listener-relative HRTF azimuth projection at refDistance = 7 m (unity distance gain, full binaural width)
          const pAz = clamp(finite(r.pan, 0), -0.95, 0.95);
          const fAz = Math.sqrt(Math.max(0.04, 1 - pAz * pAz));
          px = this._lx + (this._lrx * pAz + this._lfx * fAz) * 7;
          py = this._ly + (this._lry * pAz + this._lfy * fAz) * 7;
          pz = this._lz + (this._lrz * pAz + this._lfz * fAz) * 7;
        }
        const snapPos = !sameRival || !v.hasPrevPos
          || Math.hypot(px - v.prevPosX, py - v.prevPosY, pz - v.prevPosZ) > 25;
        v.prevPosX = px; v.prevPosY = py; v.prevPosZ = pz; v.hasPrevPos = true;
        try {
          const p3 = v.panner3d;
          if (p3.positionX && typeof p3.positionX.setValueAtTime === "function") {
            if (snapPos) {
              cancel(p3.positionX, t);
              cancel(p3.positionY, t);
              cancel(p3.positionZ, t);
              setParamAt(p3.positionX, px, t);
              setParamAt(p3.positionY, py, t);
              setParamAt(p3.positionZ, pz, t);
            } else {
              target(p3.positionX, px, t, 0.020);
              target(p3.positionY, py, t, 0.020);
              target(p3.positionZ, pz, t, 0.020);
            }
          } else if (typeof p3.setPosition === "function") {
            p3.setPosition(px, py, pz);
          }
        } catch { /* guard mock/browser PannerNode quirks */ }
      } else if (v.pan) {
        target(v.pan.pan, clamp(finite(r.pan, 0), -0.92, 0.92), t, 0.038);
      }
    }
    // Pre-allocated subtle stereo pack-roar chorus voice when >= 3 rivals are within 35 m
    if (this.packRoar) {
      if (packCount >= 3) {
        const avgRev = clamp((packRpmSum / packCount - 900) / 6600, 0, 1);
        const avgProx = clamp(packProxSum / packCount, 0.15, 1.0);
        const packLvl = clamp(0.11 * clamp((packCount - 2) / 4, 0.28, 1.0) * avgProx * volMul, 0, 0.18);
        const loHz = clampHz(240 + 260 * avgRev, 180, 900, nyq);
        const hiHz = clampHz(720 + 980 * avgRev, 420, 2600, nyq);
        target(this.packRoar[0].gain, packLvl, t, 0.08);
        target(this.packRoar[1].gain, packLvl, t, 0.08);
        target(this.packRoar[0].freqLo, loHz, t, 0.08);
        target(this.packRoar[1].freqLo, clampHz(loHz * 1.12, 180, 1000, nyq), t, 0.08);
        target(this.packRoar[0].freqHi, hiHz, t, 0.08);
        target(this.packRoar[1].freqHi, clampHz(hiHz * 1.10, 420, 2900, nyq), t, 0.08);
      } else {
        target(this.packRoar[0].gain, 0, t, 0.08);
        target(this.packRoar[1].gain, 0, t, 0.08);
      }
    }
  }

  // Keep individual warnings audible over speech. Once multiple locked tyres
  // overlap, their sustained rasp can duck with the car. Restore the warning
  // gain for a fresh bite or pre-lock signal on any other contact patch.
  _tyreRadioGain() {
    let locks = 0, warning = 0;
    for (let i = 0; i < 4; i++) {
      locks += this._cornerLocks[i];
      warning = Math.max(warning, this._cornerBite[i], this._cornerPreLocks[i]);
    }
    return 1.47 - .47 * fade(locks, 1, 2) * (1 - fade(warning, 0, .08));
  }

  /**
   * Duck the car while preserving tyre feedback and world-space hazards.
   */
  setRadioDuck(active = false) {
    const on = Boolean(active);
    this._radioDuckActive = on;
    this.trackside?.duck(on);
    if (!this.ctx || !this.radioDuck) return;
    const t = this.ctx.currentTime;
    target(this.radioDuck.gain, on ? 0.63 : 1.0, t, on ? 0.035 : 0.095);
    if (this.standDuck) target(this.standDuck.gain, on ? .57 : 1, t, on ? .03 : .28);
    if (this.musicDuck) target(this.musicDuck.gain, on ? .36 : 1, t, on ? .032 : .34);
    if (this.tyreRadio) target(this.tyreRadio.gain, on ? this._tyreRadioGain() : 1, t, on ? 0.05 : 0.07);
  }

  /**
   * Authentic In-Ear Cockpit Radio PTT Squelch & Directional Spotter / Engineer audio cues.
   * Strictly zero-allocation (drives pre-allocated radio strip routed directly to master) and safe
   * when muted, unstarted, or on mono AudioContexts without StereoPannerNode.
   * Optional 2nd arg `opts`: cue string (`"car_left"|"car_right"|"three_wide"|"yellow_ahead"|
   * `"clear_left"|"clear_right"|"engineer"|"pit-crew"|"final_lap"`) or `{ code, source, pan }`.
   */
  playRadioClick(opening = true, opts = null) {
    // Never un-duck the car bus while a neural engineer line is still playing (pit-crew banners
    // and other closing clicks can land mid-sentence).
    if (!opening && !this._activeRadioVoiceSrc) this.setRadioDuck(false);
    if (!this.audible || !this.ctx || !this.radioNoiseEnv || !this.radioToneEnv) return;
    if (opening) this.setRadioDuck(true);
    const t = this.ctx.currentTime;
    if (t < this._radioClickAfter) return;
    this.radioBranch?.wake(t, 1);
    this._radioClickAfter = t + 0.035;
    this.events.signal(opening ? "radioin" : "radioout");
    const nyq = nyquistCap(this.ctx);
    const nEnv = this.radioNoiseEnv;
    const tEnv = this.radioToneEnv;
    const nFreq = this.radioNoiseFreq;
    const tFreq = this.radioToneFreq;
    const code = typeof opts === "string"
      ? opts
      : (typeof opts?.code === "string" && opts.code) ? opts.code : (typeof opts?.source === "string" ? opts.source : "");
    let panVal = 0;
    if (opts && typeof opts === "object" && Number.isFinite(opts.pan)) {
      panVal = clamp(opts.pan, -0.9, 0.9);
    } else if (code === "car_left" || code === "clear_left") {
      panVal = -0.82;
    } else if (code === "car_right" || code === "clear_right") {
      panVal = 0.82;
    }
    if (this.radioPan) setParamAt(this.radioPan.pan, panVal, t, -1, 1);

    cancel(nEnv, t);
    cancel(tEnv, t);
    cancel(tFreq, t);
    if (!opening) {
      // Crisp 2-stage closing PTT squelch ("KSSHT": initial RF carrier snap + trailing squelch tail)
      setParamAt(nFreq, clampHz(2280, 400, 3200, nyq), t, 20, nyq);
      rampExp(nFreq, clampHz(1480, 400, 3200, nyq), t + 0.044, 20, nyq);
      setParamAt(nEnv, 0, t, 0, 1);
      rampLin(nEnv, 0.16, t + 0.002, 0, 1);
      rampLin(nEnv, 0.035, t + 0.012, 0, 1);
      rampLin(nEnv, 0.105, t + 0.017, 0, 1);
      rampLin(nEnv, 0, t + 0.046, 0, 1);
      setParamAt(tFreq, clampHz(1480, 400, 3200, nyq), t, 20, nyq);
      rampExp(tFreq, clampHz(1180, 400, 3200, nyq), t + 0.020, 20, nyq);
      setParamAt(tEnv, 0, t, 0, 1);
      rampLin(tEnv, 0.072, t + 0.002, 0, 1);
      rampLin(tEnv, 0, t + 0.022, 0, 1);
      return;
    }

    if (code === "car_left" || code === "car_right") {
      // Directional L/R in-ear radar double-pip + 2-stage RF squelch
      setParamAt(nFreq, clampHz(2180, 400, 3200, nyq), t, 20, nyq);
      rampExp(nFreq, clampHz(1760, 400, 3200, nyq), t + 0.052, 20, nyq);
      setParamAt(nEnv, 0, t, 0, 1);
      rampLin(nEnv, 0.155, t + 0.002, 0, 1);
      rampLin(nEnv, 0.038, t + 0.011, 0, 1);
      rampLin(nEnv, 0.095, t + 0.018, 0, 1);
      rampLin(nEnv, 0, t + 0.052, 0, 1);
      const pipHz = clampHz(1580, 400, 3200, nyq);
      setParamAt(tFreq, pipHz, t, 20, nyq);
      setParamAt(tEnv, 0, t, 0, 1);
      rampLin(tEnv, 0.145, t + 0.002, 0, 1);
      rampLin(tEnv, 0, t + 0.032, 0, 1);
      setParamAt(tEnv, 0, t + 0.048, 0, 1);
      rampLin(tEnv, 0.145, t + 0.050, 0, 1);
      rampLin(tEnv, 0, t + 0.082, 0, 1);
    } else if (code === "three_wide" || code === "yellow_ahead") {
      // Urgent centered triple-pulse alert + 2-stage RF squelch
      setParamAt(nFreq, clampHz(2340, 400, 3400, nyq), t, 20, nyq);
      rampExp(nFreq, clampHz(1880, 400, 3400, nyq), t + 0.058, 20, nyq);
      setParamAt(nEnv, 0, t, 0, 1);
      rampLin(nEnv, 0.165, t + 0.002, 0, 1);
      rampLin(nEnv, 0.045, t + 0.012, 0, 1);
      rampLin(nEnv, 0.105, t + 0.020, 0, 1);
      rampLin(nEnv, 0, t + 0.058, 0, 1);
      const alertHz = clampHz(code === "yellow_ahead" ? 2240 : 2060, 400, 3600, nyq);
      setParamAt(tFreq, alertHz, t, 20, nyq);
      setParamAt(tEnv, 0, t, 0, 1);
      for (let k = 0; k < 3; k++) {
        const s0 = t + k * 0.048;
        setParamAt(tEnv, 0, s0, 0, 1);
        rampLin(tEnv, 0.16, s0 + 0.002, 0, 1);
        rampLin(tEnv, 0, s0 + 0.030, 0, 1);
      }
    } else if (code === "clear_left" || code === "clear_right") {
      // Clean directional rising confirmation pip
      setParamAt(nFreq, clampHz(1760, 400, 3200, nyq), t, 20, nyq);
      setParamAt(nEnv, 0, t, 0, 1);
      rampLin(nEnv, 0.115, t + 0.002, 0, 1);
      rampLin(nEnv, 0.032, t + 0.010, 0, 1);
      rampLin(nEnv, 0.068, t + 0.016, 0, 1);
      rampLin(nEnv, 0, t + 0.036, 0, 1);
      setParamAt(tFreq, clampHz(1180, 400, 3200, nyq), t, 20, nyq);
      rampExp(tFreq, clampHz(1480, 400, 3200, nyq), t + 0.034, 20, nyq);
      setParamAt(tEnv, 0, t, 0, 1);
      rampLin(tEnv, 0.115, t + 0.002, 0, 1);
      rampLin(tEnv, 0, t + 0.038, 0, 1);
    } else if (
      code === "engineer" || code === "pit-crew" || code === "pit-control" || code === "final_lap"
      || code === "cloudflare-workers-ai" || code === "deterministic-fallback" || code === "local-offline-fallback"
    ) {
      // Authentic pit-wall two-tone "BEEP-BEEP" + 2-stage "KSSHT" PTT squelch
      setParamAt(nFreq, clampHz(2240, 400, 3200, nyq), t, 20, nyq);
      rampExp(nFreq, clampHz(1680, 400, 3200, nyq), t + 0.058, 20, nyq);
      setParamAt(nEnv, 0, t, 0, 1);
      rampLin(nEnv, 0.16, t + 0.002, 0, 1);
      rampLin(nEnv, 0.042, t + 0.011, 0, 1);
      rampLin(nEnv, 0.10, t + 0.018, 0, 1);
      rampLin(nEnv, 0, t + 0.058, 0, 1);
      setParamAt(tFreq, clampHz(1680, 400, 3400, nyq), t, 20, nyq);
      setParamAt(tEnv, 0, t, 0, 1);
      rampLin(tEnv, 0.145, t + 0.002, 0, 1);
      rampLin(tEnv, 0, t + 0.040, 0, 1);
      setParamAt(tFreq, clampHz(2080, 400, 3600, nyq), t + 0.054, 20, nyq);
      setParamAt(tEnv, 0, t + 0.054, 0, 1);
      rampLin(tEnv, 0.145, t + 0.056, 0, 1);
      rampLin(tEnv, 0, t + 0.100, 0, 1);
    } else {
      // Default boosted opening 2-stage "KSSHT" PTT squelch click
      setParamAt(nFreq, clampHz(2180, 400, 3200, nyq), t, 20, nyq);
      rampExp(nFreq, clampHz(1620, 400, 3200, nyq), t + 0.052, 20, nyq);
      setParamAt(nEnv, 0, t, 0, 1);
      rampLin(nEnv, 0.155, t + 0.002, 0, 1);
      rampLin(nEnv, 0.040, t + 0.011, 0, 1);
      rampLin(nEnv, 0.095, t + 0.018, 0, 1);
      rampLin(nEnv, 0, t + 0.052, 0, 1);
      setParamAt(tFreq, clampHz(1740, 400, 3200, nyq), t, 20, nyq);
      rampExp(tFreq, clampHz(1960, 400, 3200, nyq), t + 0.022, 20, nyq);
      setParamAt(tEnv, 0, t, 0, 1);
      rampLin(tEnv, 0.105, t + 0.002, 0, 1);
      rampLin(tEnv, 0, t + 0.026, 0, 1);
    }
  }

  /**
   * Pre-allocated 5-Red-Light broadcast countdown pod tones & Lights-Out release chime.
   * Zero allocations, strictly scheduled on ctx.currentTime, triggers crowd start roar on Lights-Out!
   */
  playStartLight(podNum = 1, isLightsOut = false) {
    if (!this.audible || !this.ctx || !this.cueOsc1Env || !this.cueOsc2Env) return;
    const t = this.ctx.currentTime;
    const nyq = nyquistCap(this.ctx);
    this.cueBranch?.wake(t, 1.5);
    this.events.signal(isLightsOut ? "go" : "ready");
    const e1 = this.cueOsc1Env, f1 = this.cueOsc1Freq;
    const e2 = this.cueOsc2Env, f2 = this.cueOsc2Freq;
    cancel(e1, t);
    cancel(f1, t);
    cancel(e2, t);
    cancel(f2, t);

    if (isLightsOut) {
      // Resonant Lights-Out release chime (988 Hz + 1480 Hz fifth) + stadium start roar
      setParamAt(f1, clampHz(988, 120, 4000, nyq), t, 20, nyq);
      setParamAt(f2, clampHz(1480, 120, 4800, nyq), t, 20, nyq);
      setParamAt(e1, 0, t, 0, 1);
      rampLin(e1, 0.22, t + 0.004, 0, 1);
      rampLin(e1, 0.14, t + 0.095, 0, 1);
      rampLin(e1, 0, t + 0.25, 0, 1);
      setParamAt(e2, 0, t, 0, 1);
      rampLin(e2, 0.145, t + 0.004, 0, 1);
      rampLin(e2, 0.085, t + 0.105, 0, 1);
      rampLin(e2, 0, t + 0.27, 0, 1);
      this.triggerCrowdCheer("start", 1.0, 0);
      return;
    }

    const pod = clamp(Math.round(finite(podNum, 1)), 1, 5);
    const pod5 = pod === 5;
    const dur = pod5 ? 0.130 : 0.115;
    const g1 = 0.145 + (pod - 1) * 0.010 + (pod5 ? 0.032 : 0);
    const g2 = 0.044 + (pod - 1) * 0.008 + (pod5 ? 0.036 : 0);
    setParamAt(f1, clampHz(494, 120, 4000, nyq), t, 20, nyq);
    setParamAt(f2, clampHz(988, 120, 4800, nyq), t, 20, nyq);
    setParamAt(e1, 0, t, 0, 1);
    rampLin(e1, g1, t + 0.003, 0, 1);
    rampLin(e1, g1 * 0.84, t + dur * 0.78, 0, 1);
    rampLin(e1, 0, t + dur, 0, 1);
    setParamAt(e2, 0, t, 0, 1);
    rampLin(e2, g2, t + 0.003, 0, 1);
    rampLin(e2, g2 * 0.78, t + dur * 0.76, 0, 1);
    rampLin(e2, 0, t + dur, 0, 1);
  }

  /**
   * Zero-alloc procedural RF pit-wall alert chimes routed through 350–2900 Hz RF bandpass
   * into `this.radioBus` -> `radioComp` soft-clip saturation.
   * Supported kinds: "vsc" | "flag" | "drs" | "pit_confirm" | "box" | "stay_out" | "query".
   */
  playRadioChime(kind = "pit_confirm") {
    if (!this.audible || !this.ctx || !this.rfChimeEnv1 || !this.rfChimeEnv2) return;
    const t = this.ctx.currentTime;
    if (t < this._radioChimeAfter) return;
    this.radioBranch?.wake(t, 1);
    this._radioChimeAfter = t + 0.04;
    if (kind === "pit_confirm") this.events.signal(kind);
    const nyq = nyquistCap(this.ctx);
    const e1 = this.rfChimeEnv1, f1 = this.rfChimeFreq1;
    const e2 = this.rfChimeEnv2, f2 = this.rfChimeFreq2;
    cancel(e1, t);
    cancel(f1, t);
    cancel(e2, t);
    cancel(f2, t);
    setParamAt(e1, 0, t, 0, 1);
    setParamAt(e2, 0, t, 0, 1);

    const pulse = (hzA, hzB, off, dur, gA, gB = 0) => {
      const s = t + off;
      setParamAt(f1, clampHz(hzA, 350, 2900, nyq), s, 20, nyq);
      setParamAt(e1, 0, s, 0, 1);
      rampLin(e1, gA, s + 0.003, 0, 1);
      rampLin(e1, 0, s + dur, 0, 1);
      if (gB > 0 && hzB > 0) {
        setParamAt(f2, clampHz(hzB, 350, 2900, nyq), s, 20, nyq);
        setParamAt(e2, 0, s, 0, 1);
        rampLin(e2, gB, s + 0.003, 0, 1);
        rampLin(e2, 0, s + dur, 0, 1);
      }
    };

    switch (kind) {
      case "vsc":
      case "flag":
        // Urgent VSC / flag RF 3-pulse warning chime
        pulse(1180, 1770, 0.000, 0.055, 0.145, 0.065);
        pulse(880, 1320, 0.068, 0.055, 0.140, 0.060);
        pulse(1180, 1770, 0.136, 0.075, 0.155, 0.070);
        break;
      case "drs":
        // Crisp RF cockpit DRS beep
        pulse(2120, 0, 0.000, 0.032, 0.125, 0);
        pulse(2580, 0, 0.042, 0.042, 0.135, 0);
        break;
      case "stay_out":
        // Calm descending stay-out RF acknowledgement chirp
        pulse(1480, 0, 0.000, 0.038, 0.120, 0);
        pulse(1120, 0, 0.048, 0.050, 0.115, 0);
        break;
      case "query":
      case "strategy":
        // Driver quick-radio response RF chirp
        pulse(1620, 0, 0.000, 0.034, 0.115, 0);
        pulse(2040, 0, 0.044, 0.044, 0.125, 0);
        break;
      case "pit_confirm":
      case "box":
      default:
        // Authentic pit-confirm RF double-chirp
        pulse(1480, 2220, 0.000, 0.044, 0.135, 0.055);
        pulse(1960, 2640, 0.056, 0.058, 0.145, 0.060);
        break;
    }
  }

  _protectSpotter(active) {
    if (!this.ctx || !this.impactRadio) return;
    const t = this.ctx.currentTime, tau = active ? 0.007 : 0.38;
    target(this.impactRadio.gain, active ? 0.50 : 1, t, tau);
    target(this.impactPresence.gain, active ? -10 : 0, t, tau);
  }

  /** Stop the current intercom transmission, including a preview. */
  stopRadioVoice() {
    const src = this._activeRadioVoiceSrc;
    this._activeRadioVoiceSrc = null;
    if (src) this._protectSpotter(false);
    // A preempted/stopped preview line never fires onended (it is nulled below), so close the
    // radio gate here or it would stay open while the session is still.
    if (this._radioPreviewOpen) {
      this._radioPreviewOpen = false;
      if (this.still && this.radioGate && this.ctx) {
        target(this.radioGate.gain, 0, this.ctx.currentTime, 0.015);
      }
    }
    if (!src) return;
    try {
      src.onended = null;
      src.stop();
    } catch { /* ignore already-stopped BufferSource */ }
    try { src.disconnect(); } catch { /* ignore */ }
  }

  /**
   * Play one pre-cut recording or a whole dynamic answer through the intercom.
   * Automatically preempts any active voice buffer and respects mute/still/spatial pan.
   */
  playRadioVoiceBuffer(audioBuffer, opts = null) {
    if (!audioBuffer || !this.audible || !this.ctx || !this.radioVoiceBus) return false;
    if (typeof this.ctx.createBufferSource !== "function" || (this.still && !opts?.preview)) return false;
    const sliced = opts?.offset !== undefined || opts?.duration !== undefined;
    const offset = opts?.offset ?? 0, duration = opts?.duration ?? audioBuffer.duration;
    if (sliced && (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(duration) || duration <= 0 ||
        offset + duration > audioBuffer.duration + 0.005)) return false;
    this.stopRadioVoice();
    try {
      const t = Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : 0;
      const panVal = (opts && Number.isFinite(opts.pan)) ? clamp(opts.pan, -0.9, 0.9) : 0;
      if (this.radioPan) setParamAt(this.radioPan.pan, panVal, t, -1, 1);
      // A player-triggered preview (engineer toggled ON from a paused menu) briefly opens the
      // radio gate that setStill() closed, then closes it again once the line finishes.
      const previewOpen = Boolean(opts?.preview) && this.still && this.radioGate;
      // A rapid succession of impacts can cover the only word naming a
      // side. Make a brief space in the direct hits for urgent speech.
      if (opts?.urgent) this._protectSpotter(true);
      if (previewOpen) target(this.radioGate.gain, 1, t, 0.015);
      this._radioPreviewOpen = Boolean(previewOpen);
      this.radioBranch?.wake(t, finite(duration, 20) + 1);
      const src = this.ctx.createBufferSource();
      src.buffer = audioBuffer;
      // Reset this shared filter even when a dynamic answer or warning interrupts a call.
      if (this.radioPresence) setParamAt(this.radioPresence, RADIO_PRESENCE.has(opts?.recording) ? 4.3 : 1.8, t);
      src.connect(this.radioVoiceBus);
      this._activeRadioVoiceSrc = src;
      src.onended = () => {
        if (this._activeRadioVoiceSrc !== src) return;
        this._activeRadioVoiceSrc = null;
        try { src.disconnect(); } catch { /* ignore */ }
        if (opts?.urgent) this._protectSpotter(false);
        if (previewOpen) this._radioPreviewOpen = false;
        if (previewOpen && this.still && this.radioGate && this.ctx) {
          target(this.radioGate.gain, 0, this.ctx.currentTime, 0.015);
        }
        opts?.onEnded?.();
      };
      if (sliced) src.start(t, offset, duration);
      else src.start(t);
      return true;
    } catch (err) {
      this.stopRadioVoice();
      this._protectSpotter(false);
      opts?.onError?.(err);
      return false;
    }
  }

  /** A short tone in the ear, from the side it is about (-1 left, 1 right). It does not wait for a line that is being spoken. */
  playRadioCue(buffer, pan = 0) {
    if (!buffer || !this.audible || !this.radioSum) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    let out = src;
    if (this.ctx.createStereoPanner) { out = this.ctx.createStereoPanner(); out.pan.value = clamp(finite(pan), -1, 1); src.connect(out); }
    out.connect(this.radioSum);
    this.radioBranch.wake(this.ctx.currentTime, buffer.duration + 1);
    src.onended = () => { try { out.disconnect(); src.disconnect(); } catch { /* the context is closed */ } };
    src.start();
    return true;
  }

  /**
   * Zero-alloc pit-lane arrival warning klaxon (680 Hz / 860 Hz dual-tone brassy horn
   * filtered through trackside reverb when entering the pit speed-limit zone).
   */
  playPitKlaxon() {
    if (!this.audible || !this.ctx || !this.klaxonEnv) return;
    const t = this.ctx.currentTime;
    if (t < this._pitKlaxonAfter) return;
    this._pitKlaxonAfter = t + 1.2;
    this.events.signal("klaxon");
    this.klaxonBranch?.wake(t, 1);
    this.trackBranch?.wake(t, 1.5);
    const nyq = nyquistCap(this.ctx);
    const env = this.klaxonEnv;
    const fA = this.klaxonOscAFreq;
    const fB = this.klaxonOscBFreq;
    cancel(env, t);
    if (fA) cancel(fA, t);
    if (fB) cancel(fB, t);
    // Slight brassy electro-pneumatic pitch settle on each horn blast (680 Hz / 860 Hz)
    if (fA) {
      setParamAt(fA, clampHz(686, 200, 3000, nyq), t, 20, nyq);
      rampExp(fA, clampHz(680, 200, 3000, nyq), t + 0.030, 20, nyq);
      setParamAt(fA, clampHz(686, 200, 3000, nyq), t + 0.340, 20, nyq);
      rampExp(fA, clampHz(680, 200, 3000, nyq), t + 0.370, 20, nyq);
    }
    if (fB) {
      setParamAt(fB, clampHz(868, 200, 3600, nyq), t, 20, nyq);
      rampExp(fB, clampHz(860, 200, 3600, nyq), t + 0.030, 20, nyq);
      setParamAt(fB, clampHz(868, 200, 3600, nyq), t + 0.340, 20, nyq);
      rampExp(fB, clampHz(860, 200, 3600, nyq), t + 0.370, 20, nyq);
    }
    // Dual-pulse pit-wall arrival klaxon ("HONK — HONK")
    setParamAt(env, 0, t, 0, 1);
    rampLin(env, 0.24, t + 0.008, 0, 1);
    rampLin(env, 0.22, t + 0.210, 0, 1);
    rampLin(env, 0, t + 0.255, 0, 1);
    setParamAt(env, 0, t + 0.340, 0, 1);
    rampLin(env, 0.24, t + 0.348, 0, 1);
    rampLin(env, 0.22, t + 0.580, 0, 1);
    rampLin(env, 0, t + 0.630, 0, 1);
  }

  playVisorTear() {
    this.events.tearOff();
  }

  /**
   * Sample-accurate zero-alloc telemetry chimes scheduled strictly via ctx.currentTime offsets (zero setTimeout).
   * Supported kinds: "purple" | "green" | "slow" | "invalid" | "drs_open" | "drs_close" | "pit_limiter".
   */
  playTelemetryChime(kind = "green") {
    if (!this.audible || !this.ctx || !this.cueOsc1Env || !this.cueOsc2Env) return;
    const t = this.ctx.currentTime;
    const nyq = nyquistCap(this.ctx);
    this.cueBranch?.wake(t, 1.5);
    this.events.signal(kind);
    const e1 = this.cueOsc1Env, f1 = this.cueOsc1Freq;
    const e2 = this.cueOsc2Env, f2 = this.cueOsc2Freq;
    cancel(e1, t);
    cancel(f1, t);
    cancel(e2, t);
    cancel(f2, t);
    setParamAt(e1, 0, t, 0, 1);
    setParamAt(e2, 0, t, 0, 1);

    const note = (hzA, hzB, off, dur, gA, gB = 0) => {
      const s = t + off;
      setParamAt(f1, clampHz(hzA, 80, 5200, nyq), s, 20, nyq);
      setParamAt(e1, 0, s, 0, 1);
      rampLin(e1, gA, s + 0.003, 0, 1);
      rampLin(e1, 0, s + dur, 0, 1);
      if (gB > 0) {
        setParamAt(f2, clampHz(hzB, 80, 6200, nyq), s, 20, nyq);
        setParamAt(e2, 0, s, 0, 1);
        rampLin(e2, gB, s + 0.003, 0, 1);
        rampLin(e2, 0, s + dur, 0, 1);
      }
    };

    switch (kind) {
      case "purple":
        note(1046, 1568, 0.000, 0.058, 0.135, 0.055);
        note(1318, 1976, 0.064, 0.062, 0.145, 0.065);
        note(1568, 2349, 0.132, 0.145, 0.165, 0.085);
        break;
      case "green":
        note(880, 1320, 0.000, 0.058, 0.125, 0.045);
        note(1174, 1760, 0.066, 0.115, 0.145, 0.060);
        break;
      case "slow":
        note(660, 0, 0.000, 0.055, 0.105, 0);
        note(524, 0, 0.064, 0.095, 0.095, 0);
        break;
      case "invalid":
        note(370, 392, 0.000, 0.072, 0.140, 0.110);
        note(330, 350, 0.092, 0.105, 0.145, 0.115);
        break;
      case "drs_open":
        note(2180, 0, 0.000, 0.036, 0.115, 0);
        note(2760, 0, 0.046, 0.044, 0.128, 0);
        break;
      case "drs_close":
        setParamAt(f1, clampHz(2180, 80, 5200, nyq), t, 20, nyq);
        rampExp(f1, clampHz(1540, 80, 5200, nyq), t + 0.052, 20, nyq);
        setParamAt(e1, 0, t, 0, 1);
        rampLin(e1, 0.105, t + 0.003, 0, 1);
        rampLin(e1, 0, t + 0.056, 0, 1);
        break;
      case "pit_limiter":
        note(1640, 2460, 0.000, 0.045, 0.125, 0.055);
        note(1640, 2460, 0.062, 0.052, 0.125, 0.055);
        break;
      case "pit_speeding":
        note(1980, 2970, 0.000, 0.048, 0.165, 0.085);
        note(1480, 2220, 0.062, 0.048, 0.165, 0.085);
        note(1980, 2970, 0.124, 0.068, 0.175, 0.095);
        break;
      default:
        note(880, 1320, 0.000, 0.065, 0.11, 0.04);
        break;
    }
  }

  /**
   * Trigger a collector exhaust overrun pop/backfire and expose its intensity on
   * `this.lastPopIntensity` so app.js / effects.js sync blue-orange flames 1:1 with audio bangs!
   */
  triggerExhaustPop(intensity = 0.75) {
    const amp = clamp(finite(intensity, 0), 0, 1.5);
    if (!(amp > 0.02) || !this.audible || !this.ctx || !this.channels?.exhaust) return 0;
    const t = this.ctx.currentTime;
    if (t < this._exhaustPopAfter) return this.lastPopIntensity;
    this._exhaustPopAfter = t + 0.055;
    this.lastPopIntensity = Math.max(this.lastPopIntensity, amp);
    const workletTrim = this.engine ? 0.65 : 1.0;
    const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
    const hz = 290 + (salt % 11) * 22;
    this.burst(hz, clamp(0.46 * amp * workletTrim, 0.05, 0.85), 0.072, 1.15, 0, this.channels.exhaust);
    if (amp > 0.45) {
      this.knock(152 + (salt % 7) * 8, clamp(0.24 * amp * workletTrim, 0.04, 0.40), 0.095, this.channels.exhaust);
    }
    return amp;
  }

  /** Per-frame zero-allocation stadium crowd audio & visual cheer energy update. */
  updateCrowd(opts = null, dtSec = 0.016) {
    const dt = clamp(finite(dtSec, 0.016), 0.001, 0.1);
    if (this._crowdBurst > 0.001) {
      this._crowdBurst *= Math.exp(-this._crowdBurstDecay * dt);
      if (this._crowdBurst < 0.004) {
        this._crowdBurst = 0;
        this._crowdBurstDecay = 0.45;
      }
    }
    if (this._crowdBurstApplause > 0.001) {
      this._crowdBurstApplause *= Math.exp(-Math.max(0.28, this._crowdBurstDecay * 0.85) * dt);
      if (this._crowdBurstApplause < 0.004) this._crowdBurstApplause = 0;
    }
    let hornNow = 0;
    if (this._crowdHornTimer > 0) {
      hornNow = this._crowdHornLevel;
      this._crowdHornTimer -= dt;
      if (this._crowdHornTimer <= 0) {
        this._crowdHornTimer = 0;
        this._crowdHornLevel = 0;
      }
    }
    // Reaction envelopes: gasp ~1.3 s, dismay ~1.7 s, panic ~3 s, chant held then ~1.2 s release
    if (this._crowdGasp > 0) {
      this._crowdGasp *= Math.exp(-0.75 * dt);
      if (this._crowdGasp < 0.01) this._crowdGasp = 0;
    }
    if (this._crowdDismay > 0) {
      this._crowdDismay *= Math.exp(-0.6 * dt);
      if (this._crowdDismay < 0.01) this._crowdDismay = 0;
    }
    if (this._crowdPanic > 0) {
      this._crowdPanic *= Math.exp(-0.32 * dt);
      if (this._crowdPanic < 0.01) this._crowdPanic = 0;
    }
    if (this._crowdChantHold > 0) {
      this._crowdChantHold = Math.max(0, this._crowdChantHold - dt);
    } else if (this._crowdChant > 0) {
      this._crowdChant *= Math.exp(-0.8 * dt);
      if (this._crowdChant < 0.01) this._crowdChant = 0;
    }
    if (this._crowdShock > 0) {
      this._crowdShock *= Math.exp(-1.6 * dt);
      if (this._crowdShock < 0.005) this._crowdShock = 0;
    }

    const active = !!opts && !opts.silent;
    // A stunned crowd. crowd-life's own `hush` decides when there is one; otherwise crowdIncident()'s timing does
    this._stepGlad(clamp(finite(dtSec, 0.016), 0, 0.1));
    const mood = this._crowdMood, clock = this.ctx ? this.ctx.currentTime : 0;
    const wantHush = Number.isFinite(opts?.hush) ? clamp(opts.hush, 0, 1) : clock >= mood.hushFrom && clock < mood.hushTo ? 1 : 0;
    mood.hush += (wantHush - mood.hush) * (1 - Math.exp(-dt / (wantHush > mood.hush ? 0.7 : 1.6)));
    if (mood.hush < 0.002 && wantHush === 0) mood.hush = 0;
    if (mood.worry > 0 && !(mood.hushTo > clock) && wantHush === 0) mood.worry = Math.max(0, mood.worry - dt / 14);
    const talk = 1 - mood.hush;
    const gasp = active ? clamp(this._crowdGasp, 0, 1.4) : 0;
    const dismay = active ? clamp(this._crowdDismay, 0, 1.4) : 0;
    const panic = active ? clamp(this._crowdPanic, 0, 1.4) : 0;
    const chant = active ? clamp(Math.max(this._crowdChant, finite(opts.chant, 0)), 0, 1.1) * talk : 0;
    // A collective gasp hushes the roar for a beat before the "ooh"
    const hush = 1 - 0.45 * Math.min(1, gasp) - 0.2 * Math.min(1, dismay);
    const excite = active ? clamp(finite(opts.excite, 0) * hush * (1 - 0.95 * mood.hush), 0, 1.15) : 0;
    const applause = clamp((active ? finite(opts.applause, 0) * talk : 0) + this._crowdBurstApplause, 0, 1.2);
    const burst = clamp(this._crowdBurst, 0, 1.45);
    const prox = clamp(finite(opts?.proximity, burst > 0.05 ? 0.92 : 0.5), 0, 1);
    const react = Math.max(gasp, dismay, panic);
    if (this.detail) {
      this.detail.sky.stands = active ? prox : 0;
      this.detail.sky.standPan = clamp(finite(opts?.pan), -1, 1);
    }
    const basePan = burst > 0.12 ? this._crowdBurstPan * 0.65 + finite(opts?.pan, 0) * 0.35 : finite(opts?.pan, 0);
    const pan = clamp(react > 0.12 ? this._crowdReactPan * 0.6 + basePan * 0.4 : basePan, -1, 1);
    const cockpit = clamp(finite(opts?.cockpit, 0), 0, 1);
    const doppler = clamp(finite(opts?.doppler, 1), 0.88, 1.12);

    const visualTarget = clamp(excite * 0.85 + burst * 1.12, 0, 1.45);
    this._crowdVisual += (visualTarget - this._crowdVisual) * (1 - Math.exp(-(visualTarget > this._crowdVisual ? 8.5 : 2.6) * dt));

    this._crowdAt = clock;
    if (!this.ctx || !this.audible) {
      this._crowdGaspKick = false;
      this._crowdDismayKick = false;
      return this._crowdVisual;
    }
    const t = this.ctx.currentTime;
    // A fixed broadcast microphone keeps the nearby stand when the
    // car has moved away. It still yields immediately to the intercom.
    const local = this._lastCam === "tv" && active && !this._radioDuckActive ? prox * talk : 0;
    target(this.terrace.gain, 1 + local * (.52 + .52*applause), t, local ? .24 : .035);
    if (this.places && !this.still) {
      const stir = Math.max(excite, 0.7 * burst);
      this.places.update(this._lx, this._ly, this._lz,
        active ? clamp(0.62 + 0.35 * stir, 0, 1) * (1 - 0.93 * mood.hush) : 0, Math.max(mood.worry, mood.hush),
        clamp(applause * 0.9, 0, 1), clamp((stir - 0.3) * 1.1, 0, 1) * talk, cockpit);
      for (const radio of this._campRadios) radio.level = 1 - mood.hush;
    }
    if (this.crowdWorklet) {
      const p = this.crowdWorklet.parameters;
      setParam(p, "excite", excite, t, 0.08);
      setParam(p, "burst", burst, t, 0.05);
      setParam(p, "applause", applause, t, 0.07);
      setParam(p, "horn", hornNow, t, 0.012);
      setParam(p, "proximity", prox, t, 0.09);
      setParam(p, "pan", pan, t, 0.08);
      setParam(p, "cockpit", cockpit, t, 0.06);
      setParam(p, "doppler", doppler, t, 0.06);
      // Fresh gasp / groan: dip the param to 0 for a few ms so the worklet sees a new rising edge
      const pg = p.get("gasp");
      if (pg && this._crowdGaspKick && gasp > 0.1) {
        setParamAt(pg, 0, t);
        target(pg, gasp, t + 0.008, 0.006);
      } else if (pg) {
        target(pg, gasp, t, 0.03);
      }
      const pd = p.get("dismay");
      if (pd && this._crowdDismayKick && dismay > 0.1) {
        setParamAt(pd, 0, t);
        target(pd, dismay, t + 0.008, 0.01);
      } else if (pd) {
        target(pd, dismay, t, 0.05);
      }
      setParam(p, "panic", panic, t, 0.08);
      setParam(p, "chant", chant, t, 0.15);
    } else if (this.crowdLoop) {
      // Graceful no-AudioWorklet fallback: reactions swell/darken the pre-rendered roar bed
      const lvl = clamp(
        (excite * 0.52 + burst * 0.78 + applause * 0.18 + gasp * 0.22 + dismay * 0.12 + panic * 0.30 + chant * 0.26)
          * (0.30 + 0.70 * prox) * (1 - 0.38 * cockpit),
        0, 0.92,
      );
      const cut = (2400 + 3800 * prox + 1800 * panic - 900 * dismay) * (1 - 0.55 * cockpit);
      target(this.crowdLoop.level, lvl, t, 0.07);
      target(this.crowdLoop.cutoff, clampHz(cut, 350, 7500, nyquistCap(this.ctx)), t, 0.08);
      if (this.crowdLoop.pan) target(this.crowdLoop.pan, pan * 0.55, t, 0.08);
    }
    this._crowdGaspKick = false;
    this._crowdDismayKick = false;
    return this._crowdVisual;
  }

  toggleMute() {
    this.muted = !this.muted;
    this.trackside.sync();
    this.contacts.sync();
    this.surfaces.sync();
    this.service.sync();
    this.events.sync();
    if (!this.muted && this._dozing) this._wake();
    this.resetMotion();
    if (this.ctx) {
      const t = this.ctx.currentTime;
      const level = this.master.gain;
      if (level.cancelAndHoldAtTime) level.cancelAndHoldAtTime(t);
      else {
        const current = level.value;
        cancel(level, t);
        level.setValueAtTime(current, t);
      }
      const end = this.muted ? 0 : MASTER;
      const tau = this.muted ? 0.004 : 0.018;
      level.setTargetAtTime(end, t, tau);
      level.setValueAtTime(end, t + 6 * tau);
    }
    return this.muted;
  }

  get audible() {
    return this._built && !this.muted && this.ctx.state === "running";
  }

  beep(freq, ms, type = "square", volume = 0.15) {
    if (!this.audible) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = clampParam(osc.frequency, freq, 35, Math.min(6000, nyquistCap(this.ctx)));
    transient(this.ctx, osc, this.bus, this.ctx.currentTime, clamp(finite(volume), 0, 0.3),
      clamp(finite(ms) / 1000, 0.01, 1));
  }

  burst(frequency, level, duration, q = 1, delay = 0, destination = this.bus) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuf;
    source.loop = true;
    const bp = filter(ctx, "bandpass", frequency, q);
    bp.connect(destination);
    transient(ctx, source, bp, ctx.currentTime + delay, level, duration, Math.random() * 1.8, bp);
  }

  // The exhaust and transmission also excite the body with a brief,
  // pitched impulse. A downward sweep keeps the hit distinct from a beep.
  knock(hz, amp, seconds, destination) {
    const ctx = this.ctx;
    const source = ctx.createOscillator();
    const t = ctx.currentTime;
    const nyq = nyquistCap(ctx);
    const f0 = clamp(finite(hz, 120), 20, nyq);
    const dur = clamp(finite(seconds, 0.08), 0.012, 1);
    setParamAt(source.frequency, f0, t, 20, nyq);
    rampExp(source.frequency, clamp(0.43 * f0, 20, nyq), t + dur, 20, nyq);
    transient(ctx, source, destination, t, amp, dur);
  }

  _nextOffset() {
    this._noiseSalt = (this._noiseSalt + 1) & 1023;
    return (this._noiseSalt * 0.6180339887) % 1.8;
  }

  _claimSlot(slots, now, duration) {
    let free = -1;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i] <= now || slots[i] > now + 3.0) {
        free = i;
        break;
      }
    }
    if (free >= 0) slots[free] = now + duration;
    return free;
  }

  _makeEventBus(pan, destination, slotArr = null, slot = -1, slotEnd = 0, maxPan = 0.85) {
    const ctx = this.ctx;
    const clampedPan = clamp(finite(pan, 0), -maxPan, maxPan);
    if (!ctx.createStereoPanner) {
      return {
        dest: destination, panner: null, metalMix: null, metalL: null, metalR: null,
        crushMix: null, crushL: null, crushR: null, extraMod: null,
        count: 0, slotArr, slot, slotEnd,
      };
    }
    const panner = ctx.createStereoPanner();
    panner.pan.value = clampParam(panner.pan, clampedPan, -1, 1);
    panner.connect(destination);
    return {
      dest: panner, panner, metalMix: null, metalL: null, metalR: null,
      crushMix: null, crushL: null, crushR: null, extraMod: null,
      count: 0, slotArr, slot, slotEnd,
    };
  }

  _makeMetalSend(bus, pan) {
    const ctx = this.ctx;
    const mix = gain(ctx, 1);
    bus.metalMix = mix;
    const p = clamp(finite(pan, 0), -0.85, 0.85);
    if (this.metalClipL && this.metalClipR && Math.abs(p) >= 0.04) {
      const norm = (p / 0.85 + 1) * 0.5;
      const gL = gain(ctx, Math.cos(norm * Math.PI * 0.5));
      const gR = gain(ctx, Math.sin(norm * Math.PI * 0.5));
      mix.connect(gL).connect(this.metalClipL);
      mix.connect(gR).connect(this.metalClipR);
      bus.metalL = gL;
      bus.metalR = gR;
    } else {
      mix.connect(this.metalClip || bus.dest);
    }
    return mix;
  }

  _makeCrushSend(bus, pan) {
    const ctx = this.ctx;
    const mix = gain(ctx, 1);
    bus.crushMix = mix;
    const p = clamp(finite(pan, 0), -0.85, 0.85);
    if (this.chassisClipL && this.chassisClipR && Math.abs(p) >= 0.04) {
      const norm = (p / 0.85 + 1) * 0.5;
      const gL = gain(ctx, Math.cos(norm * Math.PI * 0.5));
      const gR = gain(ctx, Math.sin(norm * Math.PI * 0.5));
      mix.connect(gL).connect(this.chassisClipL);
      mix.connect(gR).connect(this.chassisClipR);
      bus.crushL = gL;
      bus.crushR = gR;
    } else {
      mix.connect(this.chassisClip || bus.dest);
    }
    return mix;
  }

  /** A heavy blow masks the engine for a moment. */
  _duckEngine(dip, seconds, t) {
    if (!this.engineDuck) return;
    const duck = this.engineDuck.gain;
    hold(duck, t, 0, 1);
    rampLin(duck, clamp(dip, 0.5, 1), t + 0.004, 0, 1);
    rampLin(duck, 1, t + seconds, 0, 1);
  }

  // Both the live sim and the world log store the same normal impulse. Feed
  // even a gentle rub through here, before the visual damage cooldown.
  vehicleImpact(hit, severity, state, other, tag, contactTime) {
    if (!this.audible || this.still || (hit.flags & 16)) return;
    let pan = clamp(-finite(hit.localPos?.[0]) * .85, -.85, .85);
    let mix = this.contacts.impact(hit, state, other, pan, contactTime);
    const car = hit.colliderKind === 9, speed = hit.approachSpeed;
    if (!mix || (car && speed < .5)) return;
    if (this._lastCam === "tv" && this._pose?.set && hit.worldPos) {
      // Keep the chassis and the recorded strike on the same side of
      // the microphone, including when the requested recording is cold.
      const p = hit.worldPos;
      this.contacts.locate(pan, p[0], p[1], p[2]);
      pan = this.contacts.pan;
      mix *= this.contacts.power;
    }
    if (car && speed < 10) this.playCarContact(severity * mix, speed, pan, isPanelRub(hit));
    else this.impact(severity, hit.material, speed, pan, car ? "car" : tag || null, mix);
  }

  /**
   * Material-aware multi-layer vehicle crash synthesis (100% backward compatible with `impact(severity)`).
   * Material codes: 0=RUBBER, 1=STEEL, 2=CONCRETE, 3=WOOD, 4=ROCK, 5=FOAM, 6=PLASTIC. `tag` names the struck object
   * ("coach", "tent", "stand" ...) where the material alone would say too little.
   */
  impact(severity, material = 2, speed = 15, pan = 0, tag = null, dry = 1) {
    const sev = clamp(finite(severity, 0), 0, 1);
    if (!this.audible || !(sev > 0)) return;
    this.trackBranch?.wake(this.ctx.currentTime, 2);
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const rawMat = Math.round(finite(material, 2));
    const mat = rawMat >= 0 && rawMat <= 6 ? rawMat : 2;
    // Per-material 35 ms debounce + max 6 concurrent transient crash bursts
    if (t < this._impactMatAfter[mat]) return;
    this.events.object(crashStruct(tag, mat), tag, sev, pan, null, false, dry);
    if (this.incident) {
      this._impactMatAfter[mat] = t + 0.035;
      this._ownHitAt = t;
      const fast = clamp(finite(speed, 15), 0, 130);
      this.incident.hit(crashStruct(tag, mat), dry * sev * (0.86 + 0.5 * clamp(fast / 50)), fast, clamp(finite(pan, 0), -0.85, 0.85),
        this._lastCam === "cockpit" || this._lastCam === "helmet");
      if (mat <= 4 && sev > 0.48) this._duckEngine(1 - 0.42 * clamp((sev - 0.45) / 0.55, 0.25, 1), 0.16 + 0.22 * sev, t);
      return;
    }
    const prof = IMPACT_PROFILES[mat];
    const slot = this._claimSlot(this._impactSlots, t, prof.maxDur);
    if (slot < 0) return;
    this._impactMatAfter[mat] = t + 0.035;

    const spd = clamp(finite(speed, 15), 0, 130);
    const spdNorm = clamp(spd / 45, 0, 1);
    const speedScale = 0.74 + 0.40 * spdNorm;
    const energy = Math.pow(sev, 0.76);
    const amp = dry * energy * speedScale;
    const bus = this._makeEventBus(pan, this.impactBus, this._impactSlots, slot, t + prof.maxDur, 0.85);
    const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
    const detune = 0.97 + ((salt * 19) % 7) * 0.01; // ±3% organic pitch variation

    // Layer 1 — Massive Broadband Saturated Chassis Crush Core (trimmed brief triangle body + heavy 38–220 Hz crushSend + 1 ms decel crack)
    const bodyMax = mat === 3 ? 0.066 : mat === 5 ? 0.050 : mat === 6 ? 0.048 : 0.068;
    const bodyDur = clamp(prof.bodyDur * (0.88 + 0.14 * sev), 0.032, bodyMax);
    const bodyStart = prof.bodyStart * (0.95 + 0.10 * clamp(spd / 60, 0, 1));
    shapedOsc(ctx, bus, prof.bodyType, bodyStart, prof.bodyEnd, t, prof.bodyGain * amp, bodyDur, 0.0012);
    // Momentary physical shock-wave duck on massive non-frangible hits so the crash slam dominates the soundstage!
    if (mat <= 4 && sev > 0.48 && this.engineDuck) {
      const duck = this.engineDuck.gain;
      hold(duck, t);
      const dip = clamp(1 - 0.42 * clamp((sev - 0.45) / 0.55, 0.25, 1), 0.52, 0.90);
      rampLin(duck, dip, t + 0.004, 0, 1);
      rampLin(duck, 1, t + 0.125, 0, 1);
    }
    let crushSend = null;
    if (mat <= 4) {
      crushSend = this._makeCrushSend(bus, pan);
      // Deep felt 38–92 Hz vehicular frame & air-pressure deceleration slam (broadband pinkBuf into crushSend)
      const subDur = clamp((mat === 2 ? 0.34 : mat === 3 ? 0.26 : 0.30) * (0.88 + 0.16 * sev), 0.20, 0.36);
      shapedNoise(ctx, this.pinkBuf, bus, (mat === 2 ? 52 : 60) * detune, 0.80, t,
        (mat === 2 ? 1.15 : 1.08) * amp, subDur, this._nextOffset(), 0.001, crushSend, 0.40, 0.70);
      // Heavy 102–220 Hz carbon-monocoque survival-cell structural crunch boom
      const midSlamDur = clamp(0.26 * (0.88 + 0.16 * sev), 0.18, 0.30);
      shapedNoise(ctx, this.pinkBuf, bus, 136 * (2 - detune), 0.86, t,
        0.98 * amp, midSlamDur, this._nextOffset(), 0.001, crushSend, 0.34, 0.64);
      shapedNoise(ctx, this.crackleBuf, bus, 184 * detune, 0.90, t,
        0.82 * amp, 0.11, this._nextOffset(), 0.001, crushSend, 0.28, 0.58);
      // Razor-sharp 1 ms supersonic deceleration shock crack at t = 0
      shapedNoise(ctx, this.crackleBuf, bus, 1240 * detune, 0.92, t,
        0.78 * amp, 0.012, this._nextOffset(), 0.001, crushSend);
    }

    // Layer 2 — Cascading Multi-Stage Carbon-Fiber & Bodywork Shatter Crunch (0.0–0.42 s, 5–7 overlapping bursts)
    const crunchW = prof.crunch;
    if (crunchW > 0.01 && sev > 0.08) {
      const cAmp = crunchW * amp;
      // 7 staggered ragged composite-delamination & fiberglass/carbon shatter bursts (0, 14, 34, 65, 115, 195, 290 ms)
      shapedNoise(ctx, this.crackleBuf, bus, (460 + 210 * spdNorm) * detune, 1.0, t,
        0.66 * cAmp, clamp(0.125 + 0.048 * sev, 0.095, 0.175), this._nextOffset(), 0.0012, null, 0.32, 0.64);
      shapedNoise(ctx, this.crackleBuf, bus, 1180 * (2 - detune), 1.30, t + 0.014,
        0.60 * cAmp, clamp(0.135 + 0.050 * sev, 0.105, 0.185), this._nextOffset(), 0.0015, null, 0.32, 0.62);
      if (sev > 0.16) {
        const sScale = clamp((sev - 0.12) / 0.88, 0.32, 1) * cAmp;
        shapedNoise(ctx, this.crackleBuf, bus, 2180 * detune, 1.45, t + 0.034,
          0.56 * sScale, clamp(0.140 + 0.052 * sev, 0.110, 0.195), this._nextOffset(), 0.0015, null, 0.32, 0.60);
        shapedNoise(ctx, this.crackleBuf, bus, 760 * (2 - detune), 1.15, t + 0.065,
          0.54 * sScale, clamp(0.155 + 0.055 * sev, 0.120, 0.210), this._nextOffset(), 0.0018, null, 0.34, 0.60);
        if (sev > 0.24 && crunchW > 0.25) {
          shapedNoise(ctx, this.crackleBuf, bus, 3250 * detune, 1.60, t + 0.115,
            0.50 * sScale, clamp(0.155 + 0.055 * sev, 0.120, 0.210), this._nextOffset(), 0.0018, null, 0.34, 0.58);
          shapedNoise(ctx, this.crackleBuf, bus, 1540 * (2 - detune), 1.40, t + 0.195,
            0.46 * sScale, clamp(0.165 + 0.055 * sev, 0.130, 0.220), this._nextOffset(), 0.002, null, 0.34, 0.56);
          if (sev > 0.35) {
            shapedNoise(ctx, this.crackleBuf, bus, 2720 * detune, 1.65, t + 0.290,
              0.40 * sScale, clamp(0.160 + 0.050 * sev, 0.125, 0.210), this._nextOffset(), 0.002, null, 0.32, 0.54);
          }
        }
      }
      // Dry Rifle-Crack Carbon-Fiber Composite Fracture (ultra-fast < 2 ms brittle delamination snaps, 1.4–4.8 kHz)
      if (sev > 0.30 && crunchW > 0.25) {
        const cfScale = clamp((sev - 0.30) / 0.70, 0.28, 1.0) * cAmp;
        shapedNoise(ctx, this.crackleBuf, bus, 1560 * detune, 2.2, t,
          0.76 * cfScale, 0.019, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 2940 * (2 - detune), 2.7, t + 0.005,
          0.70 * cfScale, 0.022, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 4350 * detune, 3.0, t + 0.012,
          0.58 * cfScale, 0.020, this._nextOffset(), 0.001);
      }
      // Polycarbonate Windscreen / Visor Crack Snap on severe solid impacts (STEEL/CONCRETE/WOOD/ROCK)
      if (sev > 0.55 && mat >= 1 && mat <= 4) {
        const glassAmp = clamp((sev - 0.55) / 0.45, 0.28, 1.0) * amp;
        shapedNoise(ctx, this.crackleBuf, bus, 3850 * detune, 4.8, t + 0.003,
          0.46 * glassAmp, 0.018, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.noiseBuf, bus, 5950 * (2 - detune), 5.6, t + 0.016,
          0.32 * glassAmp, 0.016, this._nextOffset(), 0.001);
      }
    }

    // Shared metalSend created lazily once if steel or heavy wheel-rim clang needs it
    let metalSend = null;

    // Layer 3 — Material-Specific Acoustic Signature (0..6, instantly recognizable blind)
    switch (mat) {
      case 0: // RUBBER (tire stack): pneumatic carcass slap (360–920 Hz) + deep weighted compression + t+0.055s rebound
        shapedNoise(ctx, this.noiseBuf, bus, 620 * detune, 1.1, t,
          0.66 * amp, 0.014, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.pinkBuf, bus, 158 * detune, 1.35, t + 0.002,
          0.62 * amp, 0.23, this._nextOffset(), 0.003, crushSend, 0.28, 0.62);
        shapedOsc(ctx, bus, "triangle", 92 * detune, 52, t + 0.055, 0.28 * amp, 0.11, 0.003);
        shapedNoise(ctx, this.pinkBuf, bus, 210 * detune, 1.3, t + 0.055,
          0.42 * amp, 0.135, this._nextOffset(), 0.003, crushSend, 0.22, 0.55);
        break;

      case 1: { // STEEL (Armco Guardrail): sheet-metal slap + hotter inharmonic FM crumple/clang + 4 decelerating guardrail shudders (0.06–0.75 s)
        // Broadband corrugated sheet-metal slap in the first 22 ms (550–1200 Hz + 2.2–4.0 kHz)
        shapedNoise(ctx, this.noiseBuf, bus, 860 * detune, 1.15, t,
          0.68 * amp, 0.021, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 3050 * (2 - detune), 1.35, t,
          0.60 * amp, 0.020, this._nextOffset(), 0.001);
        // Primary nonlinear FM plate modes at t === t0 (4 plate modes + 1 FM mod = 5 oscs, 75–165 ms) driven hot into metalSend
        metalSend = this._makeMetalSend(bus, pan);
        const leadMode = STEEL_MODES[0];
        const leadHz = leadMode[0] * detune;
        const leadDur = clamp(leadMode[1] * (0.88 + 0.14 * sev), 0.075, 0.165);
        const fmDur = clamp(0.036 + 0.018 * sev, 0.035, 0.055);
        shapedFmOsc(ctx, bus, metalSend, "sawtooth", leadHz, leadHz * 0.92, 2.73,
          leadHz * 3.6, fmDur, t, leadMode[2] * 1.18 * amp, leadDur, 0.0012);
        for (let i = 1; i < STEEL_MODES.length; i++) {
          const mode = STEEL_MODES[i];
          const hz = mode[0] * (i & 1 ? (2 - detune) : detune);
          const dur = clamp(mode[1] * (0.88 + 0.14 * sev), 0.075, 0.165);
          shapedOsc(ctx, bus, i === 1 ? "sawtooth" : "triangle", hz, hz * 0.94, t,
            mode[2] * 1.08 * amp, dur, 0.0012, metalSend);
        }
        // Secondary Armco rail/post crumple modes driven with inharmonic FM (sheet-metal crumple/clang instead of clean chord!)
        shapedFmOsc(ctx, bus, metalSend, "sawtooth", 216 * detune, 186 * detune, 2.39,
          560, 0.072, t + 0.008, 0.44 * amp, clamp(0.28 + 0.12 * sev, 0.24, 0.40), 0.0015);
        shapedFmOsc(ctx, bus, metalSend, "triangle", 522 * (2 - detune), 478 * (2 - detune), 2.61,
          720, 0.058, t + 0.009, 0.34 * amp, clamp(0.22 + 0.10 * sev, 0.20, 0.34), 0.0015);
        shapedFmOsc(ctx, bus, metalSend, "triangle", 895 * detune, 835 * detune, 3.17,
          1080, 0.048, t + 0.010, 0.26 * amp, clamp(0.18 + 0.08 * sev, 0.16, 0.28), 0.0015);
        // Staggered secondary metal-buckle/creak transient at t + 0.018 s (±4 ms jitter)
        const buckleDelay = 0.014 + ((salt * 13) % 9) * 0.001;
        shapedOsc(ctx, bus, "sawtooth", 420 * detune, 195 * detune, t + buckleDelay,
          0.32 * amp, 0.15, 0.0015, metalSend);
        shapedNoise(ctx, this.crackleBuf, bus, 1680 * detune, 2.0, t + buckleDelay,
          0.52 * amp, 0.11, this._nextOffset(), 0.0015, metalSend, 0.24, 0.56);
        // 4 staggered decelerating metallic Armco guardrail shudders across 0.06–0.75 s
        const shudderTimes = [0.062, 0.168, 0.320, 0.525];
        const shudderHz = [315, 740, 495, 860];
        const shudderDurs = [0.105, 0.135, 0.165, 0.195];
        for (let k = 0; k < 4; k++) {
          const hS = ((((salt + k * 41) * 2654435761) >>> 0) / 4294967296);
          const sTime = t + shudderTimes[k] + (hS - 0.5) * 0.022;
          const sFreq = shudderHz[k] * (0.94 + hS * 0.12) * (k & 1 ? (2 - detune) : detune);
          const sDec = Math.pow(0.76, k);
          shapedNoise(ctx, this.crackleBuf, bus, sFreq, 2.4 + (k & 1) * 0.7, sTime,
            0.72 * amp * sDec, shudderDurs[k], this._nextOffset(), 0.004, metalSend, 0.30, 0.54);
        }
        break;
      }

      case 2: { // CONCRETE: dead dry solid masonry slam + sharp 0–14 ms masonry shock crack + 6 short discrete falling rubble/carbon chunks (0.06–0.68 s)
        shapedOsc(ctx, bus, "triangle", 168 * detune, 84 * detune, t, 0.20 * amp, 0.066, 0.0015);
        shapedNoise(ctx, this.pinkBuf, bus, 72 * detune, 1.0, t,
          0.80 * amp, clamp(0.28 + 0.08 * sev, 0.24, 0.36), this._nextOffset(), 0.0015, crushSend, 0.36, 0.66);
        shapedNoise(ctx, this.pinkBuf, bus, 146 * (2 - detune), 1.15, t,
          0.66 * amp, 0.22, this._nextOffset(), 0.0015, crushSend, 0.30, 0.60);
        // Sharp 0–14 ms dry masonry shock crack (750–2800 Hz)
        shapedNoise(ctx, this.crackleBuf, bus, 1080 * detune, 1.10, t,
          0.74 * amp, 0.013, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.noiseBuf, bus, 2240 * (2 - detune), 1.25, t + 0.001,
          0.58 * amp, 0.014, this._nextOffset(), 0.001);
        // 6 short discrete falling masonry rubble & carbon chunks (18–45 ms staggered across 0.06–0.68 s; zero smooth static bed!)
        const rubbleT = [0.062, 0.115, 0.165, 0.248, 0.392, 0.585];
        const rubbleHz = [1480, 2380, 960, 1920, 2680, 1320];
        for (let k = 0; k < 6; k++) {
          const hR = ((((salt + k * 67) * 2654435761) >>> 0) / 4294967296);
          const hR2 = ((((salt + k * 89 + 13) * 1597334677) >>> 0) / 4294967296);
          const rDelay = rubbleT[k] + (k < 3 ? (hR - 0.5) * 0.012 : (hR - 0.5) * 0.028);
          const rDur = 0.019 + hR2 * 0.024; // 19–43 ms crisp discrete chunks
          const rFreq = rubbleHz[k] * (0.90 + hR * 0.20) * (k & 1 ? (2 - detune) : detune);
          const rDec = Math.pow(0.84, k);
          shapedNoise(ctx, k % 3 === 0 ? this.noiseBuf : this.crackleBuf, bus, rFreq, 1.85 + hR2 * 1.15,
            t + rDelay, 0.54 * amp * rDec, rDur, this._nextOffset(), 0.0012);
        }
        break;
      }

      case 3: // WOOD (hardwood tree trunk): hollow woody trunk thud (95–165 Hz, 0.09 s) + 6 explosive hardwood timber-splinter cracks + light flutter leafy rustle & dry twig snaps
        // Hollow woody trunk thud (95–165 Hz, 0.09 s) via pinkBuf into crushSend (zero extra studio-tom osc!)
        shapedNoise(ctx, this.pinkBuf, bus, 132 * detune, 2.2, t,
          0.92 * amp, 0.090, this._nextOffset(), 0.0012, crushSend, 0.24, 0.58);
        // 6 staggered explosive hardwood timber-splinter cracks (340 / 580 / 940 / 1450 / 2100 / 1180 Hz, woody Q 3.2–4.8, 18–48 ms across 0–145 ms)
        shapedNoise(ctx, this.crackleBuf, bus, 340 * detune, 3.2, t,
          0.78 * amp, 0.046, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 580 * (2 - detune), 3.6, t + 0.014,
          0.76 * amp, 0.040, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 940 * detune, 4.0, t + 0.032,
          0.72 * amp, 0.034, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 1450 * (2 - detune), 4.4, t + 0.062,
          0.66 * amp, 0.028, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 2100 * detune, 4.8, t + 0.098,
          0.58 * amp, 0.024, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 1180 * (2 - detune), 4.2, t + 0.138,
          0.48 * amp, 0.020, this._nextOffset(), 0.001);
        // Lighter -6 dB (0.28 / 0.24) flutter-modulated overhead leafy foliage rustle (2.4–5.0 kHz)
        shapedFlutterNoise(ctx, this.noiseBuf, bus, 2650 * detune, 1.05, t + 0.048,
          0.28 * amp, clamp(0.46 + 0.20 * sev, 0.42, 0.66), this._nextOffset(), 0.036);
        shapedFlutterNoise(ctx, this.crackleBuf, bus, 4350 * (2 - detune), 1.15, t + 0.105,
          0.24 * amp, clamp(0.50 + 0.20 * sev, 0.44, 0.70), this._nextOffset(), 0.042);
        // 3 crisp dry overhead twig snaps (3.4–4.6 kHz, 10 ms)
        shapedNoise(ctx, this.crackleBuf, bus, 3480 * detune, 3.8, t + 0.078,
          0.44 * amp, 0.010, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 4120 * (2 - detune), 4.2, t + 0.172,
          0.38 * amp, 0.010, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 4560 * detune, 4.0, t + 0.290,
          0.30 * amp, 0.010, this._nextOffset(), 0.001);
        break;

      case 4: // ROCK (Moab Canyon): hard dry brittle granite crack (680–1450 Hz) + 2.4–5.4 kHz stone-chip scatter
        shapedNoise(ctx, this.crackleBuf, bus, 1040 * detune, 1.45, t,
          0.74 * amp, 0.068, this._nextOffset(), 0.001, null, 0.20, 0.55);
        shapedNoise(ctx, this.noiseBuf, bus, 760 * (2 - detune), 1.65, t,
          0.52 * amp, 0.048, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 2780 * detune, 2.8, t + 0.022,
          0.48 * amp, 0.042, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 3950 * (2 - detune), 3.1, t + 0.058,
          0.40 * amp, 0.038, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 4880 * detune, 3.2, t + 0.108,
          0.34 * amp, 0.034, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 3320 * (2 - detune), 2.9, t + 0.155,
          0.28 * amp, 0.032, this._nextOffset(), 0.001);
        break;

      case 5: // FOAM (brake board): crisp <= 68 ms dry polystyrene crunch-pop (900–2600 Hz), zero sub-bass
        shapedNoise(ctx, this.crackleBuf, bus, 1280 * detune, 1.45, t,
          0.56 * amp, 0.052, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.crackleBuf, bus, 2320 * (2 - detune), 1.6, t + 0.004,
          0.44 * amp, 0.042, this._nextOffset(), 0.001);
        break;

      case 6: // PLASTIC (apex bollard): short < 55 ms dead hollow polyurethane thwack (750–1550 Hz), zero boing
        shapedNoise(ctx, this.crackleBuf, bus, 1080 * detune, 1.85, t,
          0.58 * amp, 0.036, this._nextOffset(), 0.001);
        shapedNoise(ctx, this.noiseBuf, bus, 1420 * (2 - detune), 2.1, t,
          0.34 * amp, 0.022, this._nextOffset(), 0.001);
        break;
    }

    // Layer 3b — Hollow Metallic Wheel-Rim & Suspension Clang (full on STEEL; -10 dB subdued on CONCRETE so masonry stays dead & dry!)
    if (sev > 0.40 && (mat === 1 || mat === 2)) {
      if (!metalSend) metalSend = this._makeMetalSend(bus, pan);
      const rimAmp = clamp((sev - 0.40) / 0.60, 0.25, 1.0) * amp;
      const rimScale = mat === 2 ? 0.30 : 1.12;
      const rimStart = t + 0.005;
      for (let i = 0; i < WHEEL_RIM_MODES.length; i++) {
        const m = WHEEL_RIM_MODES[i];
        const rHz = m[0] * (i & 1 ? (2 - detune) : detune);
        const rDur = clamp(m[1] * (mat === 2 ? 0.72 : (1.15 + 0.25 * sev)), 0.055, 0.21);
        shapedOsc(ctx, bus, i < 2 ? "triangle" : "sine", rHz, rHz * 0.96, rimStart,
          m[2] * rimAmp * rimScale, rDur, 0.0012, metalSend);
      }
    }

    // Layer 4 — Secondary Loose-Metal, Armco & Carbon-Debris Settling Rattles (staggered bounces across 0.24–0.92 s)
    // Concrete already emits 6 discrete falling rubble chunks spanning 0.06–0.68 s (keeping total 0.18–0.95 s tail bursts cleanly balanced at 5).
    if (sev > 0.35 && mat <= 4 && mat !== 2) {
      const settleCount = 3 + (sev > 0.65 ? 1 : 0);
      const settleAmp = clamp((sev - 0.35) / 0.65, 0.28, 1.0) * amp;
      let delay = 0.24 + ((salt * 11) % 7) * 0.012;
      for (let k = 0; k < settleCount; k++) {
        const h1 = ((((salt + k * 53) * 2654435761) >>> 0) / 4294967296);
        const h2 = ((((salt + k * 97 + 19) * 1597334677) >>> 0) / 4294967296);
        const dec = Math.pow(0.78, k);
        const sHz = (mat === 0 ? 460 + h1 * 900 : mat === 1 ? 520 + h1 * 1800 : 1650 + h1 * 3000) * detune;
        const sDur = (mat === 1 ? 0.11 : 0.036) + h2 * 0.038;
        // Alternate heavy steel settling clinks across pre-allocated L/R metal clips (zero panner allocs!)
        const useMetalSide = mat === 1 && this.metalClipL && this.metalClipR;
        const sDest = useMetalSide ? ((k & 1) ? this.metalClipR : this.metalClipL) : bus.dest;
        shapedNoise(ctx, this.crackleBuf, bus, sHz, (mat === 1 ? 2.8 : 2.4) + h2 * 1.2, t + delay,
          (mat === 1 ? 0.48 : 0.34) * settleAmp * dec, sDur, this._nextOffset(), 0.0012, sDest, mat === 1 ? 0.28 : 0, 0.55);
        delay = Math.min(0.92, delay + 0.14 + h1 * 0.14);
      }
    }

    if (bus.count === 0) disconnectEventBus(bus);
  }

  /**
   * Dedicated Formula carbon-on-carbon & wheel-to-wheel contact audio (leaves `impact(sev, 0..6)` 100% unchanged!).
   *   - `lightRub` (`approachSpeed < 4.6 m/s`): vulcanized tire-on-tire rubber chirp/thump (130->68 Hz triangle +
   *     580–1150 Hz short rubber scuff) + dry hollow carbon-monocoque knock (340 Hz, Q=2.4, 28 ms) — ZERO Armco clang!
   *   - Heavy shunt (`>= 4.6 m/s`): monocoque crush (`crushSend`) + dry brittle carbon-fiber laminate rifle-cracks
   *     (1.5 / 2.9 / 4.4 kHz `crackleBuf` snaps) + short titanium suspension snap + brief carbon shard skitter!
   */
  playCarContact(severity = 0.5, approachSpeed = 3.0, pan = 0, lightRub = false) {
    const sev = clamp(finite(severity, 0), 0, 1);
    if (!this.audible || !(sev > 0) || !this.impactBus) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    if (t < this._carContactAfter) return;
    const spd = clamp(finite(approachSpeed, 3.0), 0, 80);
    const isLightRub = Boolean(lightRub) || spd < PANEL_DAMAGE_SPEED;
    const maxDur = isLightRub ? 0.12 : 0.42;
    const slot = this._claimSlot(this._impactSlots, t, maxDur);
    if (slot < 0) return;
    this._carContactAfter = t + 0.040;

    const nyq = nyquistCap(ctx);
    const bus = this._makeEventBus(pan, this.impactBus, this._impactSlots, slot, t + maxDur, 0.85);
    const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
    const detune = 0.96 + ((salt * 19) % 9) * 0.01;
    const amp = Math.pow(sev, 0.72) * (0.72 + 0.38 * clamp(spd / 16, 0, 1));

    if (isLightRub) {
      // Vulcanized tire-on-tire rubber chirp/thump (130 -> 68 Hz damped triangle + 580–1150 Hz short rubber scuff)
      shapedOsc(ctx, bus, "triangle", 130 * detune, 68 * detune, t, 0.46 * amp, 0.056, 0.0015);
      shapedNoise(ctx, this.pinkBuf, bus, clampHz((580 + ((salt * 31) % 240)) * detune, 420, 1400, nyq), 1.45,
        t, 0.42 * amp, 0.052, this._nextOffset(), 0.002);
      shapedNoise(ctx, this.noiseBuf, bus, clampHz((860 + ((salt * 47) % 290)) * (2 - detune), 580, 1600, nyq), 2.1,
        t + 0.004, 0.34 * amp, 0.044, this._nextOffset(), 0.002);
      // Dry hollow carbon-monocoque knock (340 Hz, Q = 2.4, 28 ms) — ZERO Armco metal clang, ZERO guardrail shudder!
      shapedNoise(ctx, this.crackleBuf, bus, clampHz(340 * detune, 220, 620, nyq), 2.4,
        t, 0.48 * amp, 0.028, this._nextOffset(), 0.001);
      shapedOsc(ctx, bus, "triangle", 340 * detune, 235 * detune, t, 0.24 * amp, 0.028, 0.001);
    } else {
      // Heavy Formula shunt: survival-cell monocoque crush via pre-allocated crushSend
      const crushSend = this._makeCrushSend(bus, pan);
      shapedOsc(ctx, bus, "triangle", 128 * detune, 58 * detune, t, 0.36 * amp, 0.062, 0.0012);
      shapedNoise(ctx, this.pinkBuf, bus, 62 * detune, 0.88, t,
        1.04 * amp, clamp(0.22 + 0.08 * sev, 0.18, 0.30), this._nextOffset(), 0.001, crushSend, 0.34, 0.64);
      shapedNoise(ctx, this.pinkBuf, bus, 148 * (2 - detune), 0.95, t,
        0.92 * amp, 0.20, this._nextOffset(), 0.001, crushSend, 0.30, 0.60);
      // Dry brittle carbon-fiber laminate rifle-cracks (1.5 / 2.9 / 4.4 kHz crackleBuf snaps)
      shapedNoise(ctx, this.crackleBuf, bus, clampHz(1500 * detune, 800, 3200, nyq), 2.2,
        t, 0.82 * amp, 0.022, this._nextOffset(), 0.001);
      shapedNoise(ctx, this.crackleBuf, bus, clampHz(2900 * (2 - detune), 1200, 4800, nyq), 2.6,
        t + 0.005, 0.74 * amp, 0.024, this._nextOffset(), 0.001);
      shapedNoise(ctx, this.crackleBuf, bus, clampHz(4400 * detune, 1800, 6400, nyq), 2.9,
        t + 0.011, 0.62 * amp, 0.020, this._nextOffset(), 0.001);
      // Short titanium wishbone/suspension snap (brief crisp transient — NO long Armco gong/shudder!)
      shapedOsc(ctx, bus, "triangle", clampHz(640 * detune, 300, 1200, nyq), clampHz(440 * detune, 200, 900, nyq),
        t + 0.003, 0.30 * amp, 0.048, 0.0012);
      shapedNoise(ctx, this.crackleBuf, bus, clampHz(2180 * detune, 1000, 4200, nyq), 3.2,
        t + 0.004, 0.54 * amp, 0.032, this._nextOffset(), 0.001);
      // Brief carbon shard skitter across asphalt (3 staggered crisp taps)
      const skitterT = [0.068, 0.145, 0.245];
      const skitterHz = [2050, 3150, 2620];
      for (let k = 0; k < 3; k++) {
        const dec = Math.pow(0.74, k);
        shapedNoise(ctx, this.crackleBuf, bus, clampHz(skitterHz[k] * (k & 1 ? (2 - detune) : detune), 1000, 5200, nyq),
          2.6, t + skitterT[k], 0.38 * amp * dec, 0.024, this._nextOffset(), 0.001);
      }
      // Momentary subtle shock duck on severe shunts
      if (sev > 0.55 && this.engineDuck) {
        const duck = this.engineDuck.gain;
        hold(duck, t);
        const dip = clamp(1 - 0.34 * clamp((sev - 0.50) / 0.50, 0.2, 1), 0.62, 0.92);
        rampLin(duck, dip, t + 0.004, 0, 1);
        rampLin(duck, 1, t + 0.105, 0, 1);
      }
    }

    if (bus.count === 0) disconnectEventBus(bus);
  }

  /**
   * Pressurized tire-blowout synthesis: deep rubber-carcass rupture BANG (55–180 Hz heavy thump + sharp
   * sidewall tear snap) followed by an organic continuous pneumatic vent (0.004–0.32 s explosive sweep
   * 7.2 -> 1.9 kHz decaying over 0.95–1.35 s, ZERO periodic AM tremolo!) + 6–9 discrete decelerating
   * shredded rubber-carcass wheel-arch slaps (115–380 Hz, 18–32 ms across t+0.11..1.35 s).
   */
  playTireBlowout(pan = 0, intensity = 1) {
    const amp = clamp(finite(intensity, 1), 0, 1.5);
    if (!this.audible || !(amp > 0.01)) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    if (t < this._blowoutAfter) return;
    this._blowoutAfter = t + 0.12;
    this.events.blowout(pan, amp);

    const nyq = nyquistCap(ctx);
    const bus = this._makeEventBus(pan, this.impactBus, null, -1, 0, 0.85);
    const crushSend = this._makeCrushSend(bus, pan);
    const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
    const detune = 0.96 + ((salt * 17) % 9) * 0.01;
    const scale = clamp(amp, 0.15, 1.25);

    // 1. Deep pressurized rubber-carcass rupture BANG (55–180 Hz heavy thump + sharp sidewall tear snap)
    shapedOsc(ctx, bus, "triangle", 128 * detune, 48 * detune, t, 0.56 * scale, 0.125, 0.001);
    shapedNoise(ctx, this.pinkBuf, bus, 74 * detune, 1.0, t, 0.86 * scale, 0.22, this._nextOffset(), 0.001, crushSend, 0.28, 0.62);
    shapedNoise(ctx, this.pinkBuf, bus, 148 * (2 - detune), 1.1, t, 0.72 * scale, 0.16, this._nextOffset(), 0.001, crushSend, 0.24, 0.56);
    shapedNoise(ctx, this.crackleBuf, bus, 480 * detune, 1.25, t, 0.58 * scale, 0.062, this._nextOffset(), 0.001, null, 0.20, 0.55);
    shapedNoise(ctx, this.crackleBuf, bus, 1780 * detune, 1.55, t, 0.78 * scale, 0.038, this._nextOffset(), 0.001);
    shapedNoise(ctx, this.crackleBuf, bus, 3450 * (2 - detune), 1.9, t + 0.002, 0.48 * scale, 0.024, this._nextOffset(), 0.001);

    // 2. Organic continuous high-pressure pneumatic vent (routed directly to bus.dest — ZERO robotic AM chopping!)
    //    Explosive initial vent 0.004–0.32 s sweeping 7.2 -> 1.9 kHz (Q 0.85 -> 1.5), decaying organically over 0.95–1.35 s
    const hissStart = t + 0.004;
    const hissDur = clamp(0.98 + 0.30 * clamp(amp, 0, 1), 0.95, 1.35);
    const ventEnd = hissStart + 0.32;

    const hissSrc = ctx.createBufferSource();
    hissSrc.buffer = this.noiseBuf;
    hissSrc.loop = true;
    const hissStartHz = clampHz(7200 * detune, 2400, 7800, nyq);
    const hissVentHz = clampHz(1900 * detune, 1100, 2600, nyq);
    const hissTailHz = clampHz(1520 * detune, 900, 2200, nyq);
    const hissBp = filter(ctx, "bandpass", hissStartHz, 0.85);
    setParamAt(hissBp.frequency, hissStartHz, hissStart, 20, nyq);
    rampExp(hissBp.frequency, hissVentHz, ventEnd, 20, nyq);
    rampExp(hissBp.frequency, hissTailHz, hissStart + hissDur, 20, nyq);
    setParamAt(hissBp.Q, 0.85, hissStart, 0.1, 20);
    rampLin(hissBp.Q, 1.5, ventEnd, 0.1, 20);
    const hissEnv = gain(ctx);
    setParamAt(hissEnv.gain, 0, hissStart, 0, 2);
    rampLin(hissEnv.gain, 0.50 * scale, hissStart + 0.005, 0.0002, 2);
    rampLin(hissEnv.gain, 0.28 * scale, ventEnd, 0.0002, 2);
    rampExp(hissEnv.gain, 0.0001, hissStart + hissDur, 0.0001, 2);
    hissSrc.connect(hissBp).connect(hissEnv).connect(bus.dest);
    bus.count++;
    hissSrc.start(hissStart, this._nextOffset());
    hissSrc.stop(hissStart + hissDur + 0.004);
    hissSrc.onended = () => releaseEventVoice(bus, hissSrc, hissEnv, hissBp);

    // Secondary lower-pressure pneumatic nozzle rush (swept 3.2 -> 1.35 kHz directly to bus.dest)
    const jetSrc = ctx.createBufferSource();
    jetSrc.buffer = this.pinkBuf;
    jetSrc.loop = true;
    const jetDur = hissDur * 0.90;
    const jetBp = filter(ctx, "bandpass", clampHz(3200 * (2 - detune), 1200, 4200, nyq), 0.90);
    setParamAt(jetBp.frequency, clampHz(3200 * (2 - detune), 1200, 4200, nyq), hissStart, 20, nyq);
    rampExp(jetBp.frequency, clampHz(1350 * (2 - detune), 750, 2200, nyq), hissStart + jetDur, 20, nyq);
    const jetEnv = gain(ctx);
    setParamAt(jetEnv.gain, 0, hissStart, 0, 2);
    rampLin(jetEnv.gain, 0.34 * scale, hissStart + 0.008, 0.0002, 2);
    rampLin(jetEnv.gain, 0.17 * scale, ventEnd, 0.0002, 2);
    rampExp(jetEnv.gain, 0.0001, hissStart + jetDur, 0.0001, 2);
    jetSrc.connect(jetBp).connect(jetEnv).connect(bus.dest);
    bus.count++;
    jetSrc.start(hissStart, this._nextOffset());
    jetSrc.stop(hissStart + jetDur + 0.004);
    jetSrc.onended = () => releaseEventVoice(bus, jetSrc, jetEnv, jetBp);

    // 3. Separate shredded rubber-carcass flaps: 8 discrete decelerating low-mid wheel-arch rubber slaps
    //    (115–380 Hz, 18–32 ms pinkBuf + crackleBuf thwaps staggered t+0.11..1.35 s, widening 0.085 -> 0.19 s ±15% jitter)
    let flapOffset = 0.11;
    const flapCount = 8;
    for (let k = 0; k < flapCount; k++) {
      if (flapOffset > 1.34) break;
      const frac = k / (flapCount - 1);
      const h1 = ((((salt + k * 59 + 7) * 2654435761) >>> 0) / 4294967296);
      const h2 = ((((salt + k * 83 + 29) * 1597334677) >>> 0) / 4294967296);
      const flapDec = Math.pow(0.87, k);
      const flapTime = t + flapOffset;
      const bodyHz = clampHz((130 + h1 * 95) * (1 - 0.12 * frac) * detune, 115, 245, nyq);
      const slapHz = clampHz((235 + h2 * 145) * (1 - 0.10 * frac) * (2 - detune), 195, 380, nyq);
      const bodyDur = 0.022 + h2 * 0.010; // 22–32 ms
      const slapDur = 0.018 + h1 * 0.012; // 18–30 ms
      shapedNoise(ctx, this.pinkBuf, bus, bodyHz, 1.55 + h2 * 0.65, flapTime,
        (0.36 + 0.10 * h2) * scale * flapDec, bodyDur, this._nextOffset(), 0.0015);
      shapedNoise(ctx, this.crackleBuf, bus, slapHz, 1.65 + h1 * 0.75, flapTime + 0.001,
        (0.30 + 0.10 * h1) * scale * flapDec, slapDur, this._nextOffset(), 0.001);
      const baseGap = 0.085 + (0.19 - 0.085) * frac;
      const jitter = 0.85 + h1 * 0.30; // ±15% organic jitter
      flapOffset += baseGap * jitter;
    }

    if (bus.count === 0) disconnectEventBus(bus);
  }

  /**
   * Carbon-composite structural fracture CRACK-RIP (or violent forged-titanium bolt-shear
   * & hollow magnesium-wheel drop thump for wheels), pan-localized cleanly left/right.
   */
  partDetach(partKind = "wing", pan = 0) {
    if (!this.audible) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const kind = typeof partKind === "string" ? partKind.toLowerCase() : "";
    const isWheel = kind.includes("wheel") || kind.includes("hub") || kind.includes("upright");
    const isLarge = kind.includes("wing") || kind.includes("nose") || kind.includes("sidepod") || kind.includes("diffuser");
    const cat = isWheel ? 1 : 0;
    if (t < this._detachAfter[cat]) return;
    const dur = isWheel ? 0.16 : 0.14;
    const slot = this._claimSlot(this._detachSlots, t, dur);
    if (slot < 0) return;
    this._detachAfter[cat] = t + 0.040;
    this.events.detach(kind, pan);

    const bus = this._makeEventBus(pan, this.impactBus, this._detachSlots, slot, t + dur, 0.85);
    const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
    const detune = 0.95 + ((salt * 17) % 11) * 0.01;
    const scale = isLarge ? 1.0 : 0.88;

    // 1. Crisp 18 ms structural carbon-fiber fracture SNAP
    shapedNoise(ctx, this.crackleBuf, bus, (isWheel ? 2250 : 2420) * detune, 1.50, t,
      0.78 * scale, 0.019, this._nextOffset(), 0.001);
    shapedOsc(ctx, bus, "triangle", 390 * detune, 140, t, 0.42 * scale, 0.020, 0.001);

    // 2. 125 ms tearing composite delamination rattle
    shapedNoise(ctx, this.crackleBuf, bus, (isLarge ? 1180 : 1480) * detune, 1.42, t + 0.009,
      0.60 * scale, 0.125, this._nextOffset(), 0.0015);
    shapedNoise(ctx, this.pinkBuf, bus, 2950 * (2 - detune), 1.85, t + 0.032,
      0.34 * scale, 0.088, this._nextOffset(), 0.0025);

    // 3. Wheel detach: violent forged-titanium bolt snap (1.8–4.8 kHz) + brief FM shear screech (< 90 ms)
    //    + heavy hollow magnesium-wheel drop thump (95–155 Hz)
    if (isWheel) {
      // Heavy hollow magnesium-wheel / upright drop thump (95–155 Hz)
      shapedOsc(ctx, bus, "triangle", 148 * detune, 96 * detune, t, 0.74, 0.118, 0.0015);
      shapedNoise(ctx, this.pinkBuf, bus, 210 * detune, 1.55, t + 0.003, 0.54, 0.092, this._nextOffset(), 0.002);
      // Violent forged-titanium bolt snap (1.8–4.8 kHz cracked transient)
      shapedNoise(ctx, this.crackleBuf, bus, 2650 * detune, 1.32, t, 0.88, 0.024, this._nextOffset(), 0.001);
      shapedNoise(ctx, this.noiseBuf, bus, 4150 * (2 - detune), 1.55, t + 0.002, 0.62, 0.020, this._nextOffset(), 0.001);
      // Brief FM metallic shear screech (< 90 ms) driven through shared asymmetric metalClip
      const metalSend = this._makeMetalSend(bus, pan);
      const lead = WHEEL_SHEAR_MODES[0];
      const leadHz = lead[0] * detune;
      shapedFmOsc(ctx, bus, metalSend, "triangle", leadHz, leadHz * 0.84, 2.73,
        leadHz * 2.3, 0.044, t, lead[2], lead[1], 0.0012);
      for (let i = 1; i < WHEEL_SHEAR_MODES.length; i++) {
        const mode = WHEEL_SHEAR_MODES[i];
        const hz = mode[0] * (i & 1 ? (2 - detune) : detune);
        shapedOsc(ctx, bus, "triangle", hz, hz * 0.90, t, mode[2], mode[1], 0.0012, metalSend);
      }
    }

    if (bus.count === 0) disconnectEventBus(bus);
  }

  /**
   * Lightweight, rate-limited (max 1 every 45 ms) high-presence (+5 dB) stereo clatter/skitter
   * when detached wings, wheels, bollards, or tires bounce across the asphalt.
   */
  debrisBounce(intensity, material = 1, pan = 0, wing = false) {
    const amp = clamp(finite(intensity, 0), 0, 1);
    if (!this.audible || !(amp > 0.02)) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    if (t < this._debrisAfter) return;
    this.events.bounce(wing, amp, pan);
    const rawMat = Math.round(finite(material, 1));
    const mat = rawMat >= 0 && rawMat <= 6 ? rawMat : 1;
    const slotDur = mat === 0 ? 0.055 : 0.050;
    const slot = this._claimSlot(this._debrisSlots, t, slotDur);
    if (slot < 0) return;
    this._debrisAfter = t + 0.045;
    if (this.contacts.debris(amp, mat, finite(pan))) return;

    const bus = this._makeEventBus(pan, this.impactBus, this._debrisSlots, slot, t + slotDur, 0.9);
    const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
    const jitter = 0.75 + ((salt * 37) % 51) * 0.01; // ±25% organic pitch variation

    if (mat === 0) {
      // RUBBER (loose tire/wheel): punchy hollow vulcanized rubber bounce clack (22–48 ms)
      shapedOsc(ctx, bus, "triangle", 128 * jitter, 72 * jitter, t, 0.48 * amp, 0.044, 0.0015);
      shapedNoise(ctx, this.pinkBuf, bus, 360 * jitter, 1.6, t, 0.42 * amp, 0.032, this._nextOffset(), 0.0015);
    } else if (mat === 5 || mat === 6) {
      // FOAM / PLASTIC (brake board / apex bollard): crisp hollow plastic/EPS tock (22–38 ms)
      const f0 = (mat === 5 ? 340 : 285) * jitter;
      shapedOsc(ctx, bus, "triangle", f0, f0 * 0.76, t, 0.34 * amp, mat === 5 ? 0.026 : 0.034, 0.0012);
      shapedNoise(ctx, this.crackleBuf, bus, 1480 * jitter, 2.2, t, 0.42 * amp, 0.024, this._nextOffset(), 0.0012);
    } else if (mat === 3) {
      // WOOD: crisp dry hollow timber clack (28–38 ms)
      shapedOsc(ctx, bus, "triangle", 235 * jitter, 175 * jitter, t, 0.36 * amp, 0.034, 0.0012);
      shapedNoise(ctx, this.crackleBuf, bus, 1180 * jitter, 2.1, t, 0.42 * amp, 0.028, this._nextOffset(), 0.0012);
    } else {
      // CARBON / TITANIUM / STEEL / CONCRETE / ROCK: crisp plate clack + asymmetric micro-skitter double-tap
      shapedNoise(ctx, this.crackleBuf, bus, 1920 * jitter, 1.85, t, 0.68 * amp, 0.032, this._nextOffset(), 0.001);
      shapedOsc(ctx, bus, "triangle", 580 * jitter, 420 * jitter, t, 0.20 * amp, 0.028, 0.001);
      const tapDelay = 0.011 + ((salt * 19) % 13) * 0.001; // 11–23 ms asymmetric micro-skitter tap
      const tapHz = (2550 + ((salt * 43) % 1500)) * jitter;
      shapedNoise(ctx, this.crackleBuf, bus, tapHz, 2.4, t + tapDelay, 0.42 * amp, 0.022, this._nextOffset(), 0.001);
      if (amp > 0.25) {
        const tap2Delay = tapDelay + 0.012 + ((salt * 11) % 10) * 0.001;
        shapedNoise(ctx, this.crackleBuf, bus, 3480 * jitter, 2.6, t + tap2Delay, 0.30 * amp, 0.016, this._nextOffset(), 0.001);
      }
    }

    if (bus.count === 0) disconnectEventBus(bus);
  }

  /**
   * Zero-allocation continuous damage audio driver: gritty metallic tarmac scrape + spark micro-ticks,
   * pressurized pulsing radiator coolant steam (> 0.35) + wet sputters, and engine misfire state (> 0.50).
   */
  setDamageState(scrape = 0, radiator = 0, engine = 0, speed = 0, cockpit = false) {
    const s = clamp(finite(scrape, 0), 0, 1);
    const rad = clamp(finite(radiator, 0), 0, 1);
    const eng = clamp(finite(engine, 0), 0, 1);
    const spd = clamp(finite(speed, 0), 0, 130);
    this.events.damage(s, rad, eng, spd);
    this._damageScrape = s;
    this._damageRadiator = rad;
    this._damageEngine = eng;
    this._damageSpeed = spd;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (!this.audible) {
      if (this.scrapeGain && this._scrapeActive) {
        target(this.scrapeGain, 0, t, 0.012);
        setParamAt(this.scrapeGain, 0, t + 0.072, 0, 2);
        this._scrapeActive = false;
        this._scrapeZeroPending = true;
      }
      if (this.steamGain && this._steamActive) {
        target(this.steamGain, 0, t, 0.012);
        setParamAt(this.steamGain, 0, t + 0.072, 0, 2);
        this._steamActive = false;
        this._steamZeroPending = true;
      }
      if (this.fireGain && this._fireActive) {
        target(this.fireGain, 0, t, 0.012);
        setParamAt(this.fireGain, 0, t + 0.072, 0, 2);
        this._fireActive = false;
        this._fireZeroPending = true;
      }
      return;
    }
    const nyq = nyquistCap(this.ctx);
    const cockAmt = typeof cockpit === "number" ? clamp(finite(cockpit, 0), 0, 1) : (cockpit ? 1 : 0);
    // 1. Gritty metallic tarmac scrape (speed-pitched crackleBuf + 620/1680/3400 Hz bands + 16–48 Hz grit LFO)
    if (this.scrapeGain && this.scrapeBands) {
      const movingGate = fade(spd, 0.5, 5.5);
      const spdNorm = clamp(spd / 55, 0, 1.35);
      const scrapeLevel = s > 0.005 && movingGate > 0
        ? clamp(0.34 * Math.pow(s, 0.82) * movingGate * (0.48 + 0.52 * spdNorm) * (1 - 0.18 * cockAmt), 0, 0.50)
        : 0;
      if (scrapeLevel > 0) {
        if (this._scrapeZeroPending) {
          hold(this.scrapeGain, t);
          this._scrapeZeroPending = false;
        }
        target(this.scrapeGain, scrapeLevel, t, 0.025);
        if (this.scrapeRate) target(this.scrapeRate, clamp(0.68 + spd * 0.024, 0.55, 2.4), t, 0.03);
        if (this.scrapeRaspFreq) target(this.scrapeRaspFreq, clampHz(105 + spd * 1.8, 95, 260, nyq), t, 0.03);
        const gritHz = clamp(16 + spd * 0.52, 16, 48);
        if (this.scrapeLfoFreq) target(this.scrapeLfoFreq, gritHz, t, 0.03);
        if (this.scrapeLfoFreq2) target(this.scrapeLfoFreq2, clamp(gritHz * 1.47, 22, 68), t, 0.03);
        target(this.scrapeBands[0].frequency, clampHz(620 + spd * 6.5, 560, 1250, nyq), t, 0.03);
        target(this.scrapeBands[1].frequency, clampHz(1680 + spd * 15.0, 1500, 3200, nyq), t, 0.03);
        target(this.scrapeBands[2].frequency, clampHz(3400 + spd * 26.0, 3000, 6400, nyq), t, 0.03);
        this._scrapeActive = true;
        this.scrapeBranch?.wake(t, 0.6);
        // Sporadic crisp HF spark/grit micro-ticks (4.2–7.6 kHz, 8–16 ms, throttled 45–110 ms)
        if (scrapeLevel > 0.12 && spd > 5 && t >= this._sparkTickAfter) {
          const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
          const h1 = ((salt * 2654435761) >>> 0) / 4294967296;
          const h2 = (((salt + 31) * 1597334677) >>> 0) / 4294967296;
          const tickHz = clampHz(4200 + h1 * 3400, 4200, 7600, nyq);
          const tickDur = 0.008 + h2 * 0.008;
          const tickPan = (h2 * 2 - 1) * 0.62;
          const tickLvl = clamp((0.22 + 0.24 * clamp(scrapeLevel / 0.5, 0, 1)) * (1 - 0.22 * cockAmt), 0.05, 0.48);
          const tickBus = this._makeEventBus(tickPan, this.impactBus, null, -1, 0, 0.85);
          shapedNoise(this.ctx, this.crackleBuf, tickBus, tickHz, 3.2, t, tickLvl, tickDur, this._nextOffset(), 0.001);
          if (tickBus.count === 0) disconnectEventBus(tickBus);
          this._sparkTickAfter = t + 0.045 + h1 * 0.065;
        }
      } else if (this._scrapeActive) {
        target(this.scrapeGain, 0, t, 0.025);
        setParamAt(this.scrapeGain, 0, t + 0.15, 0, 2);
        this._scrapeActive = false;
        this._scrapeZeroPending = true;
      }
    }
    // 2. Pressurized radiator coolant steam (focused band-limited nozzle hiss; strictly 0 when radiatorDamage <= 0.35)
    if (this.steamGain && this.steamFilter) {
      const radEnv = rad > 0.35 ? fade(rad, 0.35, 1.0) : 0;
      const steamLevel = radEnv > 0 ? clamp(0.048 * radEnv * (1 - 0.16 * cockAmt), 0, 0.08) : 0;
      if (steamLevel > 0) {
        if (this._steamZeroPending) {
          hold(this.steamGain, t);
          this._steamZeroPending = false;
        }
        target(this.steamGain, steamLevel, t, 0.06);
        const steamHpHz = clampHz((3200 - 250 * cockAmt) + radEnv * 750, 2800, 4150, nyq);
        target(this.steamFilter.frequency, steamHpHz, t, 0.08);
        if (this.steamShimmer) {
          const shimHz = clampHz((5400 - 550 * cockAmt) + radEnv * 650, 4400, 6800, nyq);
          target(this.steamShimmer.frequency, shimHz, t, 0.08);
        }
        if (this.steamLp) {
          const lpHz = clampHz(8200 - 2000 * cockAmt, 3500, 9000, nyq);
          target(this.steamLp.frequency, lpHz, t, 0.08);
        }
        const valveHz = clamp(1.15 + radEnv * 0.75, 1.15, 2.0);
        if (this.steamLfoFreq) target(this.steamLfoFreq, valveHz, t, 0.08);
        if (this.steamLfoFreq2) target(this.steamLfoFreq2, clamp(valveHz * 2.37, 2.6, 4.9), t, 0.08);
        this._steamActive = true;
        this.steamBranch?.wake(t, 0.6);
        // Bold wet radiator boil-over sputter bursts (1.1–3.4 kHz, 0.32–0.44 peak, 65–160 ms cadence)
        if (radEnv > 0.20 && t >= this._steamSputterAfter) {
          const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
          const h1 = ((salt * 2246822519) >>> 0) / 4294967296;
          const h2 = (((salt + 17) * 3266489917) >>> 0) / 4294967296;
          const spHz = clampHz(1100 + h1 * 2300, 1100, 3400, nyq);
          const spDur = 0.022 + h2 * 0.032;
          const spPan = (h2 * 2 - 1) * 0.32;
          const spLvl = clamp((0.32 + 0.12 * h1) * radEnv * (1 - 0.15 * cockAmt), 0.10, 0.44);
          const spBus = this._makeEventBus(spPan, this.impactBus, null, -1, 0, 0.85);
          shapedNoise(this.ctx, this.crackleBuf, spBus, spHz, 2.0 + h2 * 0.8, t, spLvl, spDur, this._nextOffset(), 0.0015);
          if (radEnv > 0.45 && h2 > 0.45) {
            const sp2Hz = clampHz(1300 + h2 * 1800, 1100, 3400, nyq);
            shapedNoise(this.ctx, this.crackleBuf, spBus, sp2Hz, 2.2, t + 0.018 + h1 * 0.024,
              spLvl * 0.72, 0.016 + h1 * 0.020, this._nextOffset(), 0.0015);
          }
          if (spBus.count === 0) disconnectEventBus(spBus);
          this._steamSputterAfter = t + 0.065 + h1 * 0.095;
        }
      } else if (this._steamActive) {
        target(this.steamGain, 0, t, 0.06);
        setParamAt(this.steamGain, 0, t + 0.36, 0, 2);
        this._steamActive = false;
        this._steamZeroPending = true;
      }
    }
    // 3. Engine-Bay Fire: bold lapping turbulent flame roar (85/195/380 Hz) + punching oil/wire crackles & flame-lick pops
    //    Strictly 0 when engDmg <= 0.70.
    if (this.fireGain && this.fireFilter) {
      const fireEnv = eng > 0.70 ? fade(eng, 0.70, 1.0) : 0;
      const fireLevel = fireEnv > 0 ? clamp(0.34 * fireEnv * (1 - 0.12 * cockAmt), 0, 0.38) : 0;
      if (fireLevel > 0) {
        if (this._fireZeroPending) {
          hold(this.fireGain, t);
          this._fireZeroPending = false;
        }
        target(this.fireGain, fireLevel, t, 0.06);
        target(this.fireFilter.frequency, clampHz((1750 - 230 * cockAmt) + fireEnv * 580, 1100, 2800, nyq), t, 0.08);
        if (this.fireRoarFilter) {
          target(this.fireRoarFilter.frequency, clampHz(180 + fireEnv * 45, 95, 250, nyq), t, 0.08);
        }
        if (this.fireSubFilter) {
          target(this.fireSubFilter.frequency, clampHz(78 + fireEnv * 22, 65, 115, nyq), t, 0.08);
        }
        if (this.fireLfoFreq) target(this.fireLfoFreq, clamp(1.5 + fireEnv * 0.6, 1.2, 2.4), t, 0.08);
        if (this.fireLfoFreq2) target(this.fireLfoFreq2, clamp(3.5 + fireEnv * 1.1, 3.0, 5.2), t, 0.08);
        if (this.fireLfoFreq3) target(this.fireLfoFreq3, clamp(6.4 + fireEnv * 1.8, 5.5, 9.0), t, 0.08);
        this._fireActive = true;
        this.fireBranch?.wake(t, 0.6);
        // Bold discrete oil/wire combustion crackles (1.8–4.8 kHz snaps) & mid-body flame-lick pops (650–1300 Hz), 28–78 ms cadence
        if (fireEnv > 0.12 && t >= this._fireCrackleAfter) {
          const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
          const h1 = ((salt * 2654435761) >>> 0) / 4294967296;
          const h2 = (((salt + 23) * 1597334677) >>> 0) / 4294967296;
          const fHz = clampHz(1800 + h1 * 3000, 1800, 4800, nyq);
          const fDur = 0.007 + h2 * 0.011;
          const fPan = (h2 * 2 - 1) * 0.32;
          const fLvl = clamp((0.62 + 0.23 * h1) * fireEnv * (1 - 0.12 * cockAmt), 0.18, 0.85);
          const fBus = this._makeEventBus(fPan, this.impactBus, null, -1, 0, 0.85);
          shapedNoise(this.ctx, this.crackleBuf, fBus, fHz, 2.0 + h2 * 1.3, t, fLvl, fDur, this._nextOffset(), 0.001);
          // Mid-body 650–1300 Hz oil/fuel flame-lick flare pop
          if (h2 > 0.32) {
            const flareHz = clampHz(650 + h2 * 650, 650, 1300, nyq);
            shapedNoise(this.ctx, this.pinkBuf, fBus, flareHz, 1.6 + h1 * 0.9, t + 0.002,
              fLvl * 0.80, 0.015 + h1 * 0.018, this._nextOffset(), 0.0015);
          }
          // Clustered secondary rapid snap
          if (fireEnv > 0.30 && h1 > 0.36) {
            const f2Hz = clampHz(2200 + h2 * 2600, 1800, 4800, nyq);
            shapedNoise(this.ctx, this.crackleBuf, fBus, f2Hz, 2.4 + h1 * 1.2, t + 0.010 + h2 * 0.018,
              fLvl * 0.78, 0.006 + h1 * 0.009, this._nextOffset(), 0.001);
          }
          if (fBus.count === 0) disconnectEventBus(fBus);
          this._fireCrackleAfter = t + 0.028 + h1 * 0.050;
        }
      } else if (this._fireActive) {
        target(this.fireGain, 0, t, 0.06);
        setParamAt(this.fireGain, 0, t + 0.36, 0, 2);
        this._fireActive = false;
        this._fireZeroPending = true;
      }
    }
  }

  /**
   * The kernel reports the outgoing gear during a shift. Listen for the
   * falling crank speed during a 70 ms upshift and the rise over the last
   * 60 ms of a downshift. The actual gear change triggers the engagement.
   */
  _hearShift(state, rpm, gear, throttle, dtSec, t, pairRpm) {
    const last = this._lastRpm;
    this._lastRpm = rpm;
    const rise = (rpm - last) / Math.max(0.2, dtSec * 60);
    const drive = (Math.abs(finite(state.speed)) * (throttle > 0.3 ? 1.03 : 1) * 9.5493) / WHEEL_M; // under power the tyres creep by 3 %
    const held = (g) => clamp(drive * this._ratios[g], 900, 15000);
    if (!(gear >= 1) || !(last > 0) || drive < 60) { this._cutting = false; this._blip = 0; return rpm; }
    // Catching a slide or releasing the rear brakes can change RPM as
    // quickly as a shift. When crank and selected pair still agree to
    // one rpm, the tyres explain the change. NaN keeps the replay estimate.
    const coupled = Math.abs(pairRpm - rpm) <= 1;
    const up = this.engine?.parameters?.get?.("upshift");
    if (this._cutting) {
      if (gear !== this._cutGear || throttle < 0.3 || rise > -40 || t - this._cutAt > 0.12) { // a wheel that finds grip again also slows the engine, for one frame
        this._cutting = false;
        if (gear > this._cutGear) this._gripAt = t;
        else if (up) { hold(up, t); rampLin(up, 0, t + 0.004, 0, 1); }
      }
    } else if (!coupled && gear < this._ratios.length - 1 && throttle > 0.5 && rpm > 3500 && rise < -58 && last < 1.07 * held(gear) && !(t - this._gripAt < 0.35)) {
      this._cutting = true; this._cutGear = gear; this._cutAt = t;
      if (up) { hold(up, t); setParamAt(up, 1, t, 0, 1); }
    }
    const rev = (!coupled || gear < this.prevGear) && throttle < 0.3 && rise > 90 &&
      rpm > 2500 && rpm < 1.02 * held(Math.max(1, gear - 1));
    this._blip = rev ? 0.85 : this._blip > 0.05 ? this._blip * Math.exp(-dtSec / 0.02) : 0;
    if (this._cutting) return Math.max(rpm * 0.8, Math.min(rpm, held(gear + 1)));
    if (coupled) return rpm;
    const slip = 1 - clamp((t - this._gripAt - 0.16) / 0.08); // from here on the kernel has caught up
    return this._gripAt > 0 && slip > 0 && throttle > 0.3 && rpm > held(gear) ? rpm + (held(gear) - rpm) * slip : rpm;
  }

  // 8-speed Seamless-Shift Gearbox (SSG): millisecond torque-overlap upshift
  // micro-crack, crisp carbon-fiber paddle switch double-click, and compressed rev-matched downshift bark.
  shiftCut(isDownshift = false) {
    if (!this.audible) return;
    const t = this.ctx.currentTime;
    const duck = this.engineDuck.gain;
    hold(duck, t, 0, 1);
    const cam = this._lastCam || "chase";
    const paddleMul = (cam === "cockpit" || cam === "helmet") ? 1.0 : cam === "tcam" ? 0.72 : cam === "bumper" ? 0.35 : 0.18;
    const fromG = Number.isFinite(this._shiftFromGear) ? this._shiftFromGear : -1;
    const toG = Number.isFinite(this._shiftToGear) ? this._shiftToGear : -1;
    const isNeutralToFirst = !isDownshift && fromG === 0 && toG === 1;
    const hiGearNorm = toG >= 1 ? clamp((toG - 1) / 5, 0, 1) : 0.4;
    // Millisecond torque-overlap dip (wider 24 ms on 1->2 down to tight 14 ms on 5->6; pneumatic N->1st engagement bite)
    const dipDur = isNeutralToFirst ? 0.028 : isDownshift ? 0.020 : (0.024 - 0.010 * hiGearNorm);
    const cutDone = !isDownshift && t > 0 && this._gripAt === t; // the cut is over: only the spark comes back
    rampLin(duck, cutDone ? .9 : isNeutralToFirst ? .78 : isDownshift ? .72 : (.32 + .08 * hiGearNorm), t + .002, 0, 1);
    if (!cutDone && !isNeutralToFirst && !isDownshift)
      rampLin(duck, .46, t + dipDur * .72, 0, 1);
    rampLin(duck, 1, t + (cutDone ? 0.006 : dipDur), 0, 1);
    // Dry carbon-fiber magnetic paddle switch double-click (tactile "tck!" in Cockpit & T-Cam, softened out of harsh >6 kHz range!)
    this.burst(isDownshift ? 3200 : 3550, 0.62 * paddleMul, 0.012, 3.2, 0, this.channels.gears);
    this.burst(isDownshift ? 4800 : 5200, 0.34 * paddleMul, 0.010, 2.6, 0.0022, this.channels.gears);
    this.burst(1850, 0.38 * paddleMul, 0.012, 2.4, 0.001, this.channels.gears);
    // Compact pneumatic barrel actuator thump & dog-ring engagement (distinct heavy N->1st mechanical KLUNK!)
    this.knock(isNeutralToFirst ? 148 : 178, isNeutralToFirst ? 0.42 : (isDownshift ? 0.22 : 0.19), isNeutralToFirst ? 0.036 : 0.024, this.channels.gears);
    this.burst(isNeutralToFirst ? 760 : (isDownshift ? 1180 : 1480), isNeutralToFirst ? 0.46 : (isDownshift ? 0.30 : 0.34), 0.016, 1.75, 0.001, this.channels.gears);
    this.burst(isDownshift ? 2450 : 2300, 0.20, 0.012, 2.4, 0.002, this.channels.gears);
    const exhaustCrackDest = this.exhaustFormantIn || this.channels.exhaust;
    if (isDownshift) {
      // Organic rev-match V6 throttle-blip bark (pitch warms smoothly down from 6->5 down to 2->1!)
      const sb = this.engine?.parameters?.get?.("shiftBlip");
      if (sb) {
        hold(sb, t);
        setParamAt(sb, 1.0, t, 0, 1);
        setParamAt(sb, 1.0, t + 0.026, 0, 1);
        rampLin(sb, 0.0, t + 0.048, 0, 1);
      }
      const blipTrim = this.engine ? 0.24 : 1.0;
      const downBodyHz = 360 + 180 * hiGearNorm;
      this.burst(downBodyHz, 0.48 * blipTrim, 0.032, 1.05, 0.006, exhaustCrackDest);
      this.burst(downBodyHz * 2.35, 0.36 * blipTrim, 0.024, 1.25, 0.005, exhaustCrackDest);
    } else if (!isNeutralToFirst) {
      // Seamless upshift ignition-cut + warm pressurized relight BRAP! (deeper punch in 1->2, crisper in 5->6)
      const up = this.engine?.parameters?.get?.("upshift");
      if (up) {
        hold(up, t);
        if (cutDone) rampLin(up, 0.0, t + 0.004, 0, 1);
        else {
          setParamAt(up, 1.0, t, 0, 1);
          setParamAt(up, 1.0, t + dipDur, 0, 1);
          rampLin(up, 0.0, t + dipDur + 0.014, 0, 1);
        }
      }
      const relOff = cutDone ? 0.004 : Math.max(0.011, dipDur - 0.004);
      this.burst(215 + 45 * hiGearNorm, 0.62 - 0.12 * hiGearNorm, 0.030, 1.05, relOff, exhaustCrackDest);
      this.burst(720 + 140 * hiGearNorm, 0.68, 0.022, 1.25, relOff, exhaustCrackDest);
      this.burst(1280 + 180 * hiGearNorm, 0.52, 0.018, 1.30, relOff, exhaustCrackDest);
    }
    this.popAfter = t + (isDownshift ? 0.058 : 0.10);
    this.blipEnd = isDownshift ? t + 0.038 : 0;
    this._shiftLash = isDownshift ? 0.72 : 0.80;
    if (!isDownshift) this.lastPopIntensity = Math.max(this.lastPopIntensity, 0.38);
  }

  /**
   * Observe the current frame. The audio clock is independent of sim ticks.
   * Optional 15th argument `extras` carries zero-GC physics extensions (all optional):
   *   { tireUtil, tireLoad, latOffset, trackHalfWidth, brakeHeat, absActive, absEnabled,
   *     handbrake, draftLevel, pitLimiter, allowRevOnGrid, gridRev, gridRpm, drs, camVel, camRight }
   */
  update(state, throttle, sim = null, dtMs = 16.7, idle = false, offTrack = false,
         brake = 0, camera = "chase", wetness = 0, eye = null, rate = 1, brakeHeat = null, wallProx = 0,
         damageAudio = null, extras = null) {
    if (!this.audible) {
      if (!this._unheard) this.resetMotion(false, true);
      this._unheard = true;
      return;
    }
    this._unheard = false;
    const t = this.ctx.currentTime;
    this.incident?.watch(t);
    this.ownBranch.wake(t, 1);
    this._rest(t);
    const dt = clamp(finite(dtMs, 16.7), 2, 150);
    const dtSec = dt * 0.001;
    const playbackRate = clamp(finite(rate, 1), 0.2, 2.5);
    const allowRevOnGrid = !!(idle && (extras?.allowRevOnGrid || extras?.gridRev));
    if (allowRevOnGrid) {
      if (this.wasDriving || (this.prevTick !== null && state.tick < this.prevTick)) {
        this.resetMotion(true); // keep rival voices alive during standing-start grid revs!
        this.brakeHeat[0] = this.brakeHeat[1] = 0.18;
        this.brakeHeat[2] = this.brakeHeat[3] = 0.14;
      }
    } else if (idle || state.tick < this.prevTick) {
      this.resetMotion(false, !(this.prevTick !== null && state.tick < this.prevTick));
      this.brakeHeat[0] = this.brakeHeat[1] = 0.18;
      this.brakeHeat[2] = this.brakeHeat[3] = 0.14;
    }
    this.prevTick = state.tick;
    const prevCam = this._lastCam;
    this._lastCam = camera;
    if (this.worldAir && camera !== this._outsideCam) {
      this._outsideCam = camera;
      const [hz, level] = OUTSIDE[camera] || OUTSIDE_OPEN;
      target(this.worldAir.frequency, Math.min(hz, nyquistCap(this.ctx)), t, 0.04);
      target(this.worldLevel.gain, level, t, 0.04);
    }
    const isHelmet = camera === "helmet";
    const cockpit = camera === "cockpit" || isHelmet;
    const tcam = camera === "tcam";
    const bumper = camera === "bumper";
    const tv = camera === "tv";
    const speed = idle ? 0 : clamp(finite(state.speed), 0, 130);
    this.contacts.update(idle || extras?.contactState === null ? null : extras?.contactState ?? state,
      t, playbackRate, extras?.contactTime);
    if (!idle && damageAudio && typeof damageAudio === "object") {
      this.setDamageState(
        damageAudio.scrapeIntensity,
        damageAudio.radiatorDamage,
        damageAudio.engineDamage,
        speed,
        cockpit ? 1 : tcam ? 0.35 : 0
      );
    }
    if (this.lastPopIntensity > 0) {
      this.lastPopIntensity *= Math.exp(-dtSec / 0.065);
      if (this.lastPopIntensity < 0.01) this.lastPopIntensity = 0;
    }
    const speedNorm = clamp(speed / 72, 0, 1.16);
    const moving = fade(speed, 1, 8);
    throttle = (idle && !allowRevOnGrid) ? 0 : clamp(finite(throttle));
    brake = idle ? 0 : clamp(finite(brake));
    if (allowRevOnGrid) offTrack = false;

    const gear = idle ? (allowRevOnGrid ? (sim?.gear?.() ?? 1) : null) : sim?.gear?.();
    const redline = clamp(finite(extras?.redlineRpm, 7500), 5000, 14000);
    const scale = redline / 7500;
    let reported;
    if (allowRevOnGrid) {
      const simRpm = sim?.rpm?.();
      if (Number.isFinite(extras?.gridRpm)) {
        this._gridRpm = clamp(extras.gridRpm, 900, redline + 700);
      } else if (Number.isFinite(simRpm) && simRpm > 1050) {
        this._gridRpm = simRpm;
      } else {
        const tgtRpm = 940 + throttle * (redline - 740);
        const tau = tgtRpm > this._gridRpm ? 0.072 : 0.22;
        if (this._gridLimDrop) {
          this._gridRpm -= 5800 * dtSec;
          if (this._gridRpm <= redline - 220 || throttle <= 0.72) {
            this._gridLimDrop = false;
          }
        } else {
          this._gridRpm += (tgtRpm - this._gridRpm) * (1 - Math.exp(-dtSec / tau));
          if (this._gridRpm >= redline + 40 && throttle > 0.72) {
            this._gridRpm = redline + 40;
            this._gridLimDrop = true;
          }
        }
      }
      reported = this._gridRpm;
    } else {
      reported = idle ? 900 : sim?.rpm?.();
      this._gridRpm = finite(reported, 900);
    }
    const rpm = clamp(finite(reported, 900 + speed * 260 + throttle * 600), 900, redline + 1000);
    const rev = clamp((rpm - 900) / (redline - 900));
    // Reuse the gearbox sample for shift prediction. It belongs to this
    // physics tick, including the player's final-drive adjustment.
    const rotors = extras?.rotors;
    const detached = ((extras?.partFlags ?? sim?.partFlags?.() ?? 0) >>> 10) & 15;
    const gIdx = (gear != null && gear >= 0 && gear < this._ratios.length) ? (gear | 0) : -1;
    // AR-01 reverse is -9 in vehicle.c. The forward table starts in first.
    const ratio = gIdx === 0 && this._ratios === GEAR_RATIOS ? 9 : Math.abs(this._ratios[gIdx]);
    const gearScale = Number.isInteger(extras?.gearing) && Math.abs(extras.gearing) <= 3
      ? 1 + .02 * extras.gearing : 1;
    const rearOmega = rearShaft(state, rotors, detached);
    const tracked = Number.isFinite(rearOmega) && Number.isFinite(ratio) && ratio > 0;
    const shaftHz = tracked ? rearOmega / (2 * Math.PI) : speed / (2 * Math.PI * WHEEL_M);
    const measuredPairHz = tracked ? shaftHz * ratio * gearScale : NaN;
    const turning = playbackRate <= 1.5 && !idle && !allowRevOnGrid
      ? this._hearShift(state, rpm, gear, throttle, dtSec, t, measuredPairHz * 60) : rpm;
    if (!allowRevOnGrid && gear != null && this.prevGear != null && gear !== this.prevGear && playbackRate <= 1.5) {
      this._shiftFromGear = this.prevGear;
      this._shiftToGear = gear;
      if (!idle) this.events.shift(this.prevGear, gear, throttle, rpm);
      // Zero is reverse while driving. The countdown also reports zero, but
      // its release and a loaded change back to first still need the launch cue.
      const selectReverse = this.prevGear === 1 && gear === 0;
      const selectFirst = this.wasDriving && this.prevGear === 0 && gear === 1 &&
        speed < 1 && rpm <= 1100 && throttle <= .1;
      if (selectReverse || selectFirst) {
        // The engine worklet already sounds the case. Keep the selector on
        // the gear channel without adding a racing ignition cut and relight.
        this.burst(1180, .12, .016, 1.75, .001, this.channels.gears);
        if (!this.engine) this.knock(178, .12, .024, this.channels.gears);
      } else {
        if (this.prevGear > 0 && gear > 0) this.playControl("paddle",gear > this.prevGear ? 1 : -1);
        this.shiftCut(gear > 0 && gear < this.prevGear);
      }
    }
    this.prevGear = allowRevOnGrid ? 0 : gear;

    // A trailing throttle holds exhaust energy only briefly. A sustained
    // coast must never sound like a succession of gear changes.
    const exhaustPopDest = this.exhaustFormantIn || this.channels.exhaust;
    if (throttle > 0.56 && rpm > 4200) this.liftArmed = true;
    if (this.liftArmed && (throttle < 0.16 || rpm < 4000)) {
      if (rpm >= 4000 && t >= this.popAfter && playbackRate <= 1.5) {
        const liftTrim = (this.engine ? 0.30 : 1.0) * 1.35;
        this.knock(163, 0.34 * rev * liftTrim, 0.15, exhaustPopDest);
        this.burst(330, 0.83 * rev * liftTrim, 0.14, 1.1, 0, exhaustPopDest);
        if (rpm > 6000) this.burst(720, 0.42 * rev * liftTrim, 0.076, 0.74, 0.089, exhaustPopDest);
        this.lastPopIntensity = Math.max(this.lastPopIntensity, clamp(0.55 + 0.45 * rev, 0, 1.25));
        this.popAfter = t + 0.24;
        if (!idle) this.events.lift(rpm, rev);
      }
      this.liftArmed = false;
    }
    // Subtle stochastic hot-header overrun crackles during heavy off-throttle braking
    // (tempered when live ar01-four waveguide worklet synthesizes internal collector crackles)
    if (!idle && brake > 0.28 && throttle < 0.08 && rpm > 3600 && speed > 14 &&
        t >= this.brakePopAfter && t >= this.popAfter && playbackRate <= 1.5) {
      const workletTrim = (this.engine ? 0.55 : 1.0) * 1.35;
      const burble = (0.14 + 0.16 * rev) * clamp(brake, 0.3, 1) * workletTrim;
      this.burst(285 + (state.tick % 9) * 18, burble, 0.068, 1.35, 0, exhaustPopDest);
      if (rpm > 5200 && (state.tick & 1)) {
        this.burst(620 + (state.tick % 7) * 24, burble * 0.52, 0.048, 0.95, 0.055, exhaustPopDest);
      }
      this.lastPopIntensity = Math.max(this.lastPopIntensity, clamp(burble * 2.5, 0.28, 1.05));
      this.brakePopAfter = t + 0.18 + ((state.tick * 37) % 100) * 0.0018;
    }
    if (!idle && rpm > redline - 80 && throttle > 0.25) {
      this.lastPopIntensity = Math.max(this.lastPopIntensity, 0.38 * fade(rpm, redline - 80, redline + 20));
    }

    // A trackside broadcast pass uses instantaneous relative radial velocity (car vs camera),
    // inverse-distance rolloff, exponential air-absorption LPF, Left->Center->Right stereo pan,
    // approaching/receding directivity, valley reverb bloom, and close-pass shock-whoosh.
    const nyq = nyquistCap(this.ctx);
    let pitch = 1, distance = 1, toward = 0, tvPan = 0;
    const hasTvGeom = tv && !idle && eye && state.pos;
    if (hasTvGeom) {
      const dx = eye.x - state.pos[0], dy = eye.y - state.pos[1], dz = eye.z - state.pos[2];
      distance = Math.max(1, finite(Math.hypot(dx, dy, dz)));
      if (state.linVel) {
        const v = state.linVel;
        const camVel = extras?.camVel;
        const vRelX = finite(v[0]) - (camVel ? finite(camVel.x) : 0);
        const vRelY = finite(v[1]) - (camVel ? finite(camVel.y) : 0);
        const vRelZ = finite(v[2]) - (camVel ? finite(camVel.z) : 0);
        toward = finite((dx * vRelX + dy * vRelY + dz * vRelZ) / distance);
        pitch = 343 / (343 - clamp(toward, -95, 95));
        const camRight = extras?.camRight;
        if (camRight) {
          const rx = finite(camRight.x), ry = finite(camRight.y), rz = finite(camRight.z);
          tvPan = clamp(finite(((-dx) * rx + (-dy) * ry + (-dz) * rz) / Math.max(3.0, distance)), -0.92, 0.92);
        }
      }
    }
    // No delay for the way of the sound: held at the value of the camera cut it made the car loudest 70 m past the camera
    // Level by distance as in open air. A trackside microphone is set for a car about 14 m away.
    // Hot air and wind between the car and the microphone never stand still: the farther away, the more the sound sways
    const sway = tv ? 0.15 + 3.2 * clamp(distance / 170) : 0;
    if (tv) this._air.step(dtSec);
    const distGain = tv ? Math.min(1, TV_NEAR_M / distance) * dB(sway * this._air.a) : 1.0;
    const distNorm = tv ? clamp((distance - 5.5) / 110, 0, 1) : 0;
    const tvRecede = tv ? fade(-toward, -6, 20) : 0;
    // The tail pipe points backwards. Of a car that comes one hears the turbo, the gears and the tyres, of one that goes the exhaust
    const facing = hasTvGeom && speed > 8 ? clamp(toward / speed, -1, 1) : 0, front = fade(facing, 0, 0.9), rear = fade(-facing, 0, 0.8);
    if (this.roadEcho) {
      if (hasTvGeom) {
        this.roadBranch.wake(t, 1);
        target(this.roadEcho.later, roadBounce(distance, eye.y - state.pos[1] + 0.35), t, 0.02, 0.002);
      }
      target(this.roadEcho.level, hasTvGeom ? 0.72 : 0, t, 0.04);
    }
    target(this.distanceGain, this.carDead ? 0 : distGain, t, 0.025);
    // A broken engine does not idle on in a wreck: it dies within a moment, and comes back when the car can still go
    const broken = this._damageEngine >= 0.69 && speed < 1 && (idle || !(throttle > 0.08));
    this._stall = broken ? this._stall + dtSec : 0;
    target(this.ownSource.gain, this._classified || this._stall > 0.4 ? 0 : LEVEL.own, t, this._stall > 0.4 ? 0.2 : 0.04);
    if (this.distanceFilter) {
      const airAbsHz = tv ? clampHz(1.4 * airCutoff(distance), 1150, 17500, nyq) : nyq;
      target(this.distanceFilter.frequency, airAbsHz, t, 0.04);
    }
    if (this.vehiclePan) {
      target(this.vehiclePan.pan, tv ? tvPan : 0, t, 0.03);
    }
    if (this.cameraBodyEq) {
      const camBodyHz = cockpit ? 105 : tcam ? 125 : bumper ? 145 : tv ? 135 : 118;
      const camBodyDb = cockpit ? 4.3 : tcam ? 0.6 : bumper ? -2.2 : tv ? (0.5 * tvRecede - 1.2 * distNorm) : 2.0;
      target(this.cameraBodyEq.frequency, clampHz(camBodyHz, 80, 400, nyq), t, 0.04);
      target(this.cameraBodyEq.gain, clamp(camBodyDb, -12, 12), t, 0.04);
    }
    if (this.cameraAirShelf) {
      const camShelfHz = cockpit ? 5400 : tcam ? 3800 : bumper ? 3800 : tv ? 3600 : 4200;
      const camShelfDb = cockpit ? -4.7 : tcam ? 1.6 : bumper ? 2.4 : tv ? (1.2 * (1 - distNorm) + 1.8 * rear - 3.5 * front + 1.3 * sway * this._air.b) : 3.4;
      target(this.cameraAirShelf.frequency, clampHz(camShelfHz, 1200, 6000, nyq), t, 0.04);
      target(this.cameraAirShelf.gain, clamp(camShelfDb, -12, 12), t, 0.04);
    }
    if (this.tvWhoosh) {
      if (hasTvGeom && speed > 14) {
        const nearPass = Math.pow(clamp(1 - (distance - 4) / 22, 0, 1), 1.75);
        const wakeBoost = 0.85 + 0.20 * fade(-toward, -10, 18);
        const whooshLvl = nearPass * fade(speed, 14, 62) * 0.32 * wakeBoost;
        const whooshHz = clampHz((310 + speed * 9.5) * pitch, 220, 2400, nyq);
        if (whooshLvl > 0.001) this.whooshBranch.wake(t, 0.5);
        target(this.tvWhoosh.level, whooshLvl, t, 0.025);
        target(this.tvWhoosh.freq, whooshHz, t, 0.025);
      } else {
        target(this.tvWhoosh.level, 0, t, 0.03);
      }
    }
    // Crisp quadratic auto-blip decay so overrun crackles unblock promptly on trailing throttle
    const blipRem = clamp((this.blipEnd - t) / 0.044);
    const opening = this._cutting ? throttle : Math.max(throttle, 0.82 * blipRem * blipRem, this._blip);
    // Approach and replay speed bend the pitch only. The engine is told its true speed, or it would hit its limiter.
    const pitchAll = clamp(pitch * playbackRate, 0.15, 3.5);
    this.revTarget = clamp(turning * pitchAll, 600, 24000);
    const prevLoadTgt = this.loadTarget;
    this.loadTarget = opening;
    if (this.engine) {
      const ep = this.engine.parameters;
      // The backup processor has a fixed 7500 limiter. Translate its
      // controls and undo the translation at its acoustic clock only.
      const backup = this._voice || scale === 1 ? 1 : scale;
      if (ep.get("redline")) discrete(ep.get("redline"), redline, t);
      setParam(ep, "rpm", turning / backup, t, 0.017, 0.001);
      setParam(ep, "pitchFactor", pitchAll * backup, t, 0.020, 0.001);
      setParam(ep, "load", opening, t, opening < prevLoadTgt ? 0.014 : 0.022);
    } else if (this.playbackRates) {
      for (const r of this.playbackRates) target(r, this.revTarget / 3600, t, 0.017, 0.001);
    }
    const load = Math.pow(opening, 0.78);
    const overrun = (1 - load) * fade(rpm, 2100, 5000);
    const pitLim = !idle && extras?.pitLimiter ? clamp(Number(extras.pitLimiter), 0, 1) : 0;
    // Deterministic engine-damage misfire sputter & muffled exhaust coughs when engineDamage > 0.50
    let misfireMul = 1;
    if (!idle && this._damageEngine > 0.50 && rpm > 1200) {
      const engSev = clamp((this._damageEngine - 0.50) / 0.50, 0, 1);
      const prevStep = Math.floor(this._misfirePhase);
      this._misfirePhase += dtSec * (8.0 + 11.0 * rev + 6.5 * engSev);
      const step = Math.floor(this._misfirePhase);
      const h = (((step * 2654435761) >>> 0) / 4294967296);
      const prob = 0.18 + 0.42 * engSev;
      if (h < prob) {
        const frac = this._misfirePhase - step;
        const pulse = Math.sin(clamp(frac, 0, 1) * Math.PI);
        misfireMul = clamp(1 - engSev * (0.28 + 0.36 * pulse), 0.36, 1);
        if (step !== prevStep && h < prob * 0.45 && t >= this._misfirePopAfter && playbackRate <= 1.5) {
          this.burst(245 + (step % 7) * 26, 0.22 * engSev * (0.45 + 0.55 * rev), 0.062, 1.3, 0, this.channels.exhaust);
          this._misfirePopAfter = t + 0.18 + (step % 5) * 0.025;
        }
      }
    }
    this._misfireMul = misfireMul;
    const camDriveOff = cockpit ? -0.08 : bumper ? -0.06 : (!tcam && !tv) ? 0.12 : 0;
    const camBodyGainOff = cockpit ? 0.2 : tcam ? 0.0 : bumper ? -1.2 : tv ? (1.5 * tvRecede) : 1.5;
    const camPresGainOff = cockpit ? -3.0 : tcam ? 0.4 : bumper ? -1.6 : tv ? (1.6 * rear - 3.4 * front) : 2.4;
    const camCutoffMul = cockpit ? .56 : tcam ? .88 : bumper ? .66 : tv ? clamp(pitch, .78, 1.28) : .95;
    const camPipeMul = (cockpit ? .65 : tcam ? .86 : bumper ? .50 : tv ? (.83 + .24 * tvRecede) : .97)
      * (1 + .42 * fade(1-playbackRate, 0, .6) + (cockpit ? .32 * clamp(finite(extras?.weather?.waterDepth, finite(wetness))) : 0));
    const camIndBase = cockpit ? 0.95 : tcam ? 0.84 : bumper ? 0.72 : tv ? (0.40 - 0.12 * tvRecede) : 0.24;
    const camIntakeHz = cockpit ? 6400 : tcam ? 7800 : bumper ? 7000 : tv ? (7800 * clamp(pitch, 0.80, 1.24)) : 8000;
    const idleBoost = 1 - fade(rpm, 1020, 1720);
    target(this.drive, Math.max(0.2, 0.42 + 0.34 * load + 0.12 * rev + 0.22 * overrun + 0.12 * idleBoost + camDriveOff), t);
    if (this.pipeBodyFreq && this.pipeBodyGain) {
      target(this.pipeBodyFreq, clampHz((148 + 16 * load + 58 * overrun) * pitch, 55, 360, nyq), t, 0.03);
      target(this.pipeBodyGain, 1.2 + 1.4 * load + 3.6 * overrun + camBodyGainOff, t, 0.03);
    }
    if (this.pipePresenceFreq && this.pipePresenceGain) {
      target(this.pipePresenceFreq, clampHz((920 + 260 * load) * pitch, 280, 4400, nyq), t, 0.03);
      target(this.pipePresenceGain, 1.0 + 2.4 * load + 0.9 * rev - 0.4 * overrun + camPresGainOff, t, 0.03);
    }
    target(this.cutoff, clamp((2450 + 3850 * load + 4150 * rev * (0.58 + 0.42 * load) + 1500 * overrun) * camCutoffMul, 40, nyq), t);
    // The loops that stand in for the engine are even in level: idle and overrun need less help, full load more
    const loop = !this.engine, pipeOverrun = loop ? overrun * 0.22 : overrun, pipeIdle = loop ? idleBoost * 0.17 : idleBoost;
    const pull = loop ? 1 + 0.9 * load : 1;
    target(this.pipeLevel, (0.145 + 0.205 * load + 0.056 * rev + 0.58 * pipeOverrun + 0.40 * pipeIdle) * pull * camPipeMul * misfireMul, t);
    target(this.runner, clamp((560 + 140 * load) * pitch, 40, nyq), t);
    if (this.intakeCutoff) target(this.intakeCutoff, clampHz(camIntakeHz, 800, 9600, nyq), t, 0.04);
    if (this.airboxLowFreq) target(this.airboxLowFreq, clampHz((142 + 18 * load) * pitch, 65, 580, nyq), t, 0.03);
    target(this.induction, camIndBase * load * (0.45 + rev) * pull * (0.65 + 0.35 * misfireMul), t);
    // Camera-voiced Output 2 (`aux`): sits organically beneath the soaring V6 roar & straight-cut gearbox whine!
    if (this.auxLevel) {
      const camAuxMul = cockpit ? 0.34 : tcam ? 0.30 : bumper ? 0.22 : tv ? (0.34 + 0.26 * front - 0.18 * tvRecede) : 0.20;
      const camAuxPeak = cockpit ? 0.4 : tcam ? 1.0 : bumper ? 0.4 : tv ? (1.2 * (1 - tvRecede)) : 0.2;
      const camAuxLp = cockpit ? 8200 : tcam ? 9800 : bumper ? 9200 : tv ? (9800 * clamp(pitch, 0.78, 1.26)) : 9600;
      target(this.auxLevel, camAuxMul * (0.75 + 0.25 * misfireMul), t, 0.03);
      if (this.auxPeakFreq) target(this.auxPeakFreq, clampHz(3500 * pitch, 1400, 5800, nyq), t, 0.04);
      if (this.auxPeakGain) target(this.auxPeakGain, clamp(camAuxPeak, -6, 6), t, 0.04);
      if (this.auxCutoff) target(this.auxCutoff, clampHz(camAuxLp, 1800, 11000, nyq), t, 0.04);
    }
    // Keep limiter + depth === 1; sine-wave AM chop runs ONLY in fallback-loop mode
    // (live Combustion AudioWorklet owns cylinder-by-cylinder rev-limiter & pit-limiter cuts with zero double-chop).
    const pitCut = pitLim > 0.25 ? 0.46 * pitLim * fade(throttle, 0.05, 0.25) : 0;
    const cut = this.engine ? 0 : Math.max(0.43 * fade(rpm, redline - 80, redline) * fade(throttle, 0.25, 0.75), pitCut);
    if (this.chopFreq) target(this.chopFreq, pitCut > 0 ? 16.5 : 15, t, 0.015);
    target(this.limiter, 1 - cut, t, 0.007);
    target(this.depth, cut, t, 0.007);

    // Dynamic trackside wall / pit-wall / start-gantry metallic slap-echo reflections,
    // high-speed barrier aerodynamic air-whoosh, and pre-baked cockpit/trackside IR convolution.
    let proxL = 0, proxR = 0, proxTop = 0, proxTopDop = 1;
    if (typeof wallProx === "number") {
      proxL = proxR = clamp(finite(wallProx));
    } else if (wallProx && typeof wallProx === "object") {
      proxL = clamp(finite(wallProx.left));
      proxR = clamp(finite(wallProx.right));
      proxTop = clamp(finite(wallProx.overhead));
      if (Number.isFinite(wallProx.overheadDoppler)) {
        proxTopDop = clamp(wallProx.overheadDoppler, 0.72, 1.35);
      }
    }
    let closed = 0;
    // The broadcast reflection folds a panned stereo car into one damped
    // return. Match the receding tail, keeping direct level and delay intact.
    if (this.echo && this._profile && hasTvGeom && this._light < 2) this.echo.pass(this._profile, state.pos, eye, extras?.camRight, 2.28, t);
    else if (this.echo && this._profile) {
      const p = this._pose, vx = finite(state.linVel?.[0]), vz = finite(state.linVel?.[2]), level = tv || this._light > 1 || (idle && !allowRevOnGrid) ? 0 : cockpit ? 0.55 : tcam ? 0.8 : 1;
      proxTop = Math.max(proxTop, 0.8 * this.echo.update(this._profile, state.pos, p.set ? p.fx : vx, p.set ? p.fz : vz, level, t));
      closed = this.echo.closed;
    }
    if (this.wallRefl) {
      const wallGainScale = ((idle && !allowRevOnGrid) || camera === "tv") ? 0 : (cockpit ? 0.68 : 1);
      if (this.wallRefl.wallBodyFreq) {
        target(this.wallRefl.wallBodyFreq, clampHz((1280 + 1450 * rev) * (proxTop > 0.05 ? proxTopDop : 1), 600, 3800, nyq), t, 0.035);
      }
      const taps = this.wallRefl.taps;
      for (let i = 0; i < taps.length; i++) {
        const tap = taps[i];
        const sideProx = (tap.pan < 0 ? proxL : proxR) * wallGainScale;
        const topProx = proxTop * wallGainScale;
        const lvl = tap.baseLevel * (1 + 0.35 * sideProx + 0.25 * topProx);
        target(tap.gain, lvl, t, 0.04);
      }
      const slapTaps = this.wallRefl.slapTaps;
      if (slapTaps) {
        for (let i = 0; i < slapTaps.length; i++) {
          const tap = slapTaps[i];
          const sideProx = (tap.pan < 0 ? proxL : proxR) * wallGainScale;
          const topProx = proxTop * wallGainScale;
          const prox = clamp(sideProx + 0.55 * topProx);
          target(tap.gain, this._profile ? 0 : tap.maxLevel * prox, t, 0.04);
        }
      }
    }
    if (this.wallAir) {
      const wSp = idle || camera === "tv" ? 0 : Math.pow(fade(speed, 16, 68), 1.65) * (cockpit ? 0.28 : 0.36);
      const wHz = clampHz((340 + speed * 11.5) * (proxTop > 0.05 ? proxTopDop : 1), 260, 1850, nyq);
      if (wSp > 0.002 && proxL + proxR + proxTop > 0.02) this.wallBranch.wake(t);
      target(this.wallAir[0].level, wSp * clamp(proxL + 0.65 * proxTop, 0, 1), t, 0.03);
      target(this.wallAir[1].level, wSp * clamp(proxR + 0.65 * proxTop, 0, 1), t, 0.03);
      target(this.wallAir[0].freq, wHz, t, 0.04);
      target(this.wallAir[1].freq, clampHz(wHz * 1.04, 260, 1850, nyq), t, 0.04);
    }
    if (this.spaces) {
      const wallMax = Math.max(proxL, proxR, proxTop);
      const cockSend = cockpit ? 0.21 : tcam ? 0.075 : bumper ? 0.014 : tv ? 0.004 : 0.012;
      const trackSend = tv
        ? (0.045 + 0.13 * Math.pow(distNorm, 0.72)) // the space answers 13 dB louder than it is asked: at 100 m the echo comes close to the car itself, no more
        : closed > 0.3 ? 0 // between hard walls that room has taken over: never three at once
        : (cockpit ? 0.03 : tcam ? 0.053 : bumper ? 0.052 : 0.061) * (this._profile ? 1 - closed : 1 + 0.55 * wallMax);
      if (cockSend > 0.02 && this._light < 2) this.cockBranch.wake(t);
      if (this._light < 2 && trackSend > 0) this.trackBranch.wake(t);
      target(this.spaces.cockGain, cockSend, t, 0.06);
      target(this.spaces.trackGain, trackSend, t, 0.06);
    }
    // Match perceived level after the camera filters. Keep this on the dry
    // vehicle and rival path, even when convolution isn't available. Leave
    // impact headroom, intercom, menu and stand levels independent.
    target(this.ownDirect.gain, cockpit ? 1.78 : tcam ? 1.82 : bumper ? 1.85 : tv ? 1 : 1.55, t, 0.06);
    if (this.circuitAir) {
      // Whisper-quiet outdoor raceway breeze on grid / pit lane; ducks cleanly at racing speed
      const calm = 1 - fade(speed, 6, 26);
      const ambLvl = (cockpit ? 0.004 : 0.008) * calm;
      if (ambLvl > 1e-4) this.airBranch.wake(t);
      target(this.circuitAir.level, ambLvl, t, 0.18);
      target(this.circuitAir.freq, clampHz(260 + 80 * Math.sin(t * 0.45), 180, 420, nyq), t, 0.25);
    }

    const nyqCap = Math.min(nyq, (this.ctx.sampleRate || 44100) * 0.42);
    const teeth = this._teeth[gIdx >= 0 ? gIdx : this._teeth.length - 1];
    // The engine can run ahead of its clutch. Follow the selected pair
    // until the new gear engages, leaving the crank and cut independent.
    const pairHz = tracked ? measuredPairHz : turning / 60;
    const meshHz = clamp(pairHz * teeth * pitchAll, 40, nyqCap * 0.48);
    const pinionHz = clamp(shaftHz * 36 * pitchAll, 30, nyqCap * 0.45);
    target(this.gearPitch, meshHz, t, 0.02, 0.001);
    if (this.gear2Pitch) target(this.gear2Pitch, clamp(meshHz * 2, 80, nyqCap), t, 0.02, 0.001);
    if (this.gear3Pitch) target(this.gear3Pitch, clamp(meshHz * 3, 120, nyqCap), t, 0.02, 0.001);
    if (this.gearPinionPitch) target(this.gearPinionPitch, pinionHz, t, 0.02, 0.001);
    if (this.gearShaftFreq) target(this.gearShaftFreq, clampHz((tracked ? pairHz : rpm / 60) * pitchAll, 12, 220, nyq), t, 0.025);
    if (this.gearBodyFreq) {
      const caseBase = GEAR_CASE_HZ[gIdx] ?? 1340;
      target(this.gearBodyFreq, clampHz(caseBase + 90 * load - 110 * overrun, 880, 2100, nyq), t, 0.035);
      target(this.gearBodyQ, 1.32, t, 0.04);
    }
    if (this.gearCaseFreq) {
      // In the cockpit the upper gears sit directly under this resonance.
      // Soften that band without attenuating a shift or changing pitch.
      const closeMesh = cockpit ? fade(gIdx, 4, 6) : 0;
      target(this.gearCaseGain, 1.2 - (5.4 + 2.2 * overrun) * closeMesh, t, .10);
      target(this.gearCaseFreq, clampHz(2150 + 120 * load - 160 * overrun, 900, 2900, nyq), t, 0.04);
    }
    const g2HiTaper = 1 - 0.45 * fade(meshHz * 2, 2200, 5200);
    const g3HiTaper = 1 - 0.62 * fade(meshHz * 3, 2200, 4800);
    if (this.gear2Level) target(this.gear2Level, (0.68 + 0.17 * load + 0.12 * overrun) * g2HiTaper, t, 0.03);
    if (this.gear3Level) target(this.gear3Level, (0.03 + 0.03 * load + 0.02 * overrun) * g3HiTaper, t, 0.03);
    const camGearMul = cockpit ? 3.0 : tcam ? 1.05 : bumper ? 0.56 : tv ? 0.48 + 0.9 * front : 0.46;
    const isNeutralGear = allowRevOnGrid || (idle && speed < 0.8) || (gear === 0 && speed < 1.2);
    const gearProgMul = gIdx >= 1 ? (0.86 + 0.07 * (gIdx - 1)) : 1.0;
    const meshing = tracked ? Math.min(moving, fade(rearOmega * WHEEL_M, .8, 2.8)) : moving;
    const meshLevel = meshing * (0.017 + 0.026 * load + 0.014 * overrun) * gearProgMul * camGearMul;

    // Unified shiftCueRpm (default 7180) & manual-shift over-rev 2950 Hz double-chirp warning
    const shiftCueRpm = clamp(finite(extras?.shiftCueRpm, 7180 * scale), 4000, redline + 700);
    const manualShift = !!extras?.manualShift;
    const wantShiftPipCam = cockpit || tcam || (manualShift && !tv);
    if (this.shiftPipEnv && this.shiftPipFreq && wantShiftPipCam && !idle && !allowRevOnGrid && playbackRate <= 1.5) {
      if (rpm < shiftCueRpm - 260 || (gear != null && gear !== this._shiftPipGear)) {
        this._shiftPipArmed = true;
      }
      if (manualShift && rpm >= redline - 120 && throttle > 0.45 && gear >= 1 && gear < this._ratios.length - 1 && t >= this._overRevPipAfter) {
        const pipEnv = this.shiftPipEnv;
        const pipFreq = this.shiftPipFreq;
        this.cueBranch?.wake(t, 1);
        const warnPeak = cockpit ? 0.11 : tcam ? 0.085 : 0.068;
        cancel(pipEnv, t);
        cancel(pipFreq, t);
        setParamAt(pipFreq, clampHz(2950, 800, 4500, nyq), t, 20, nyq);
        setParamAt(pipEnv, 0, t, 0, 1);
        rampLin(pipEnv, warnPeak, t + 0.002, 0, 1);
        rampLin(pipEnv, 0, t + 0.026, 0, 1);
        setParamAt(pipEnv, 0, t + 0.040, 0, 1);
        rampLin(pipEnv, warnPeak, t + 0.042, 0, 1);
        rampLin(pipEnv, 0, t + 0.068, 0, 1);
        this._overRevPipAfter = t + 0.22;
      } else if (this._shiftPipArmed && rpm >= shiftCueRpm && throttle > 0.6 && gear >= 1 && gear < this._ratios.length - 1 && t >= this._shiftPipAfter) {
        const pipEnv = this.shiftPipEnv;
        const pipFreq = this.shiftPipFreq;
        this.cueBranch?.wake(t, 1);
        cancel(pipEnv, t);
        cancel(pipFreq, t);
        setParamAt(pipFreq, clampHz(2520, 800, 4000, nyq), t, 20, nyq);
        setParamAt(pipEnv, 0, t, 0, 1);
        const pipPeak = cockpit ? 0.095 : tcam ? 0.072 : 0.055;
        rampLin(pipEnv, pipPeak, t + 0.002, 0, 1);
        rampLin(pipEnv, 0, t + 0.044, 0, 1);
        this._shiftPipArmed = false;
        this._shiftPipAfter = t + 0.24;
      }
      this._shiftPipGear = gear;
    }

    const wet = this._wet = clamp(finite(extras?.weather?.waterDepth, finite(wetness)));
    const falling = clamp(finite(extras?.weather?.rain, finite(wetness)));
    // Water noise approaches the motor level at speed. Ease the sustained
    // bed down in the cabin, leaving the four contact warnings alone.
    target(this.roadWeather.gain, 1 - (cockpit ? .57 : .28) * wet, t, .095);
    if (this._roadRetry?.loaded && !this._faded && this.mix.master > 0) {
      const retry = this._roadRetry;
      this._roadRetry = null;
      if (retry.ctx === this.ctx) this._connectRoad(this.tyreTrim, this.channels.road, retry.sources);
    }
    const roadVoices = !this.tiresRoadWorklet && !!this.wind;
    const draft = idle ? 0 : clamp(finite(extras?.draftLevel, 0), 0, 1);
    const draftPan = idle ? 0 : clamp(finite(extras?.draftPan, 0), -1, 1);
    const drsVal = idle ? 0 : clamp(extras?.drs ? Number(extras.drs) : 0, 0, 1);
    const drsOpenNow = drsVal > 0.5;
    if (this.wasDriving && !idle && playbackRate <= 1.5 && drsOpenNow !== this._prevDrsOpen && t >= this._drsClickAfter) {
      this._drsClickAfter = t + 0.14;
      const clickGain = cockpit ? 0.16 : tcam ? 0.13 : 0.095;
      if (drsOpenNow) {
        // Rising hydraulic carbon-flap actuation click
        this.burst(clampHz(1950, 400, 4500, nyq), clickGain, 0.022, 2.2, 0, this.channels.road);
        this.burst(clampHz(3450, 400, 5500, nyq), clickGain * 0.78, 0.018, 2.6, 0.014, this.channels.road);
        // Unmistakable in-ear DRS activation double-chirp (2180 -> 2760 Hz) in cockpit/tcam via pre-allocated shiftPip
        if ((cockpit || tcam) && this.shiftPipEnv && this.shiftPipFreq) {
          const pipEnv = this.shiftPipEnv;
          const pipFreq = this.shiftPipFreq;
          const pipPeak = cockpit ? 0.095 : 0.072;
          this.cueBranch?.wake(t, 1);
          cancel(pipEnv, t);
          cancel(pipFreq, t);
          setParamAt(pipFreq, clampHz(2180, 800, 4000, nyq), t, 20, nyq);
          setParamAt(pipEnv, 0, t, 0, 1);
          rampLin(pipEnv, pipPeak, t + 0.002, 0, 1);
          rampLin(pipEnv, 0, t + 0.032, 0, 1);
          setParamAt(pipFreq, clampHz(2760, 800, 4500, nyq), t + 0.046, 20, nyq);
          setParamAt(pipEnv, 0, t + 0.046, 0, 1);
          rampLin(pipEnv, pipPeak * 1.08, t + 0.048, 0, 1);
          rampLin(pipEnv, 0, t + 0.084, 0, 1);
        }
      } else {
        // Falling carbon-flap snap shut
        this.burst(clampHz(2900, 400, 5000, nyq), clickGain * 0.85, 0.018, 2.4, 0, this.channels.road);
        this.burst(clampHz(1220, 300, 3500, nyq), clickGain * 1.05, 0.028, 1.9, 0.012, this.channels.road);
      }
    }
    this._prevDrsOpen = drsOpenNow;
    if (roadVoices) {
      const draftFreqMul = 1 - 0.24 * draft;
      const monoWindTrim = 1 - 0.30 * fade(speed, 36, 74);
      target(this.wind.level, speedNorm * (0.3 + 0.7 * speedNorm) * monoWindTrim * (1 - 0.18 * draft) * (cockpit ? 0.21 : bumper ? 0.62 : tcam ? 0.28 : tv ? 0.02 : 0.35), t, 0.08);
      target(this.wind.frequency, (280 + 680 * speedNorm) * draftFreqMul, t, 0.08);
      // Stereo open-cockpit helmet wind buffeting (> 130 km/h so slow coasting stays stereo-clean)
      if (this.windStereo) {
        const helmetWind = fade(speed, 36, 74) * (1 + 0.35 * draft) * (cockpit ? 0.17 : tcam ? 0.125 : bumper ? 0.26 : tv ? 0 : 0.08);
        const yawBias = clamp(finite(state.wheels?.[0]?.slipAngle) * 1.4, -0.35, 0.35);
        target(this.windStereo[0].level, helmetWind * (1 + yawBias), t, 0.06);
        target(this.windStereo[1].level, helmetWind * (1 - yawBias), t, 0.06);
        target(this.windStereo[0].frequency, (360 + 620 * speedNorm) * draftFreqMul, t, 0.08);
        target(this.windStereo[1].frequency, (415 + 680 * speedNorm) * draftFreqMul, t, 0.08);
      }
      // Subtle chassis-transmitted asphalt grain & braking floor-load rumble in cockpit view
      target(this.roadGrain.level, moving * speedNorm * (cockpit ? (0.036 + 0.032 * brake) : 0.012 * brake) * (offTrack ? 0.3 : 1), t, 0.05);
      target(this.roadGrain.frequency, 170 + 135 * speedNorm - 35 * brake, t, 0.05);
      const rainLevel = falling > 0.35 ? fade(falling, 0.35, 0.9) * (cockpit ? 0.028 : 0.056) : 0;
      for (let i = 0; i < this.rain.length; i++) {
        target(this.rain[i].level, rainLevel, t, 0.12);
        target(this.rain[i].frequency, (cockpit ? 980 : 2100) + i * 210 + speedNorm * (cockpit ? 300 : 450), t, 0.12);
      }
      target(this.spray.frequency, (cockpit ? 980 + 820 * speedNorm : 1600 + 2100 * speedNorm), t, 0.08);
      target(this.gravel.frequency, 190 + speed * 6.5, t);
    }
    // Wet Helmet / Carbon Chassis Rain-Patter layer (1.8–4.8 kHz crisp filtered impulses + rooster-tail spray; 0 when dry!)
    if (this.rainPatter) {
      const rainCamW = isHelmet ? 1.0 : cockpit ? 0.88 : tcam ? 0.45 : bumper ? 0.32 : tv ? 0 : 0.14;
      if (falling > 0.02 && rainCamW > 0.01) {
        this._rainPatterActive = true;
        this.dropBranch.wake(t);
        const wetAmt = fade(falling, 0.02, 0.85);
        const roosterBoost = 1 + 0.85 * draft * fade(speed, 15, 55);
        const speedDensity = 0.35 + 0.65 * clamp(speed / 65, 0, 1);
        const bedLvl = clamp(wetAmt * rainCamW * (0.010 + 0.042 * speedNorm) * roosterBoost, 0, 0.11);
        for (let chIdx = 0; chIdx < this.rainPatter.length; chIdx++) {
          const rp = this.rainPatter[chIdx];
          target(rp.bedGain, bedLvl, t, 0.06);
          target(rp.bedFreq, clampHz(2250 + chIdx * 520 + speedNorm * 1450 + draft * 550, 1800, 4800, nyq), t, 0.06);
          if (t >= this._rainDropAfter[chIdx]) {
            const salt = (this._noiseSalt = (this._noiseSalt + 1) & 1023);
            const h1 = ((salt * 2654435761) >>> 0) / 4294967296;
            const h2 = (((salt + 31 + chIdx * 17) * 1597334677) >>> 0) / 4294967296;
            const dropHz = clampHz(1800 + h1 * 2400 + speedNorm * 600, 1800, 4800, nyq);
            const dropDur = 0.007 + h2 * 0.008;
            const dropPeak = clamp(wetAmt * rainCamW * (0.042 + 0.082 * speedDensity) * roosterBoost * (0.65 + 0.55 * h2), 0.005, 0.24);
            cancel(rp.env, t);
            setParamAt(rp.freq, dropHz, t, 20, nyq);
            setParamAt(rp.env, 0, t, 0, 1);
            rampLin(rp.env, dropPeak, t + 0.0015, 0, 1);
            rampLin(rp.env, 0, t + dropDur, 0, 1);
            const density = clamp(wetAmt * speedDensity * Math.min(1.4, roosterBoost), 0, 1);
            const baseGap = 0.036 + (1 - density) * 0.145;
            this._rainDropAfter[chIdx] = t + baseGap * (0.65 + h2 * 0.85);
          }
        }
      } else if (this._rainPatterActive) {
        for (let chIdx = 0; chIdx < this.rainPatter.length; chIdx++) {
          const rp = this.rainPatter[chIdx];
          cancel(rp.env, t);
          setParamAt(rp.env, 0, t, 0, 1);
          target(rp.bedGain, 0, t, 0.04);
        }
        this._rainPatterActive = false;
      }
    }

    // Separate loaded tires by side and axle. A locked tire makes a deeper
    // rasp than a lateral slide. Pre-limit rubber bite starts ~55% of peak grip
    // with distinct front (understeer) vs rear (oversteer) tonal balance.
    const order = state.quat && state.wheels[0]?.pos && state.wheels[1]?.pos
      ? driverWheelIndices(state) : null;
    // Measure front vs rear peak slip so axle-dominant slides stand out acoustically
    let frontPeak = 0, rearPeak = 0;
    const cornerSlips = this._cornerSlips;
    const cornerLoads = this._cornerLoads;
    const cornerLocks = this._cornerLocks;
    const cornerPreLocks = this._cornerPreLocks;
    const cornerBite = this._cornerBite;
    const absEnabled = extras?.absEnabled !== false;
    const absActive = !idle && absEnabled && !!extras?.absActive;
    const pressure = absActive ? clamp(finite(extras?.absRelief, 0)) : 0;
    const cornerRolls = this._cornerRolls;
    const cornerTemps = this._cornerTemps;
    const threshLo = wet > 0.35 ? 0.055 : 0.075;
    const threshHi = wet > 0.35 ? 0.16 : 0.21;
    const lockLo = wet > 0.35 ? 0.18 : 0.24;
    const hasLine = Number.isFinite(rotors?.pressure);
    const line = idle ? 0 : hasLine ? clamp(rotors.pressure) : brake;
    const heatSrc = rotors?.heat ?? brakeHeat ?? extras?.brakeHeat ?? null;
    const extTireUtil = extras?.tireUtil ?? null;
    const extTireLoad = extras?.tireLoad ?? null;
    for (let c = 0; c < 4; c++) {
      const idx = order?.[c] ?? c;
      const w = state.wheels[idx];
      const front = c < 2;
      const lat = finite(w.slipAngle) / PEAK_ANGLE;
      const sr = travelSlip(state, w);
      if (this.detail) this.detail.wheels[c].input.spin = clamp((sr-.085)/.48);
      let sl = Math.hypot(lat, sr / PEAK_RATIO);
      const utilVal = extTireUtil ? extTireUtil[idx] : sim?.tireUtilization?.(idx);
      if (Number.isFinite(utilVal) && utilVal > 0.42) {
        // High force alone need not mean sliding. Bring the load texture in
        // with measured slip, reaching full weight at the nominal peak.
        const support = fade(sl, 0, 1);
        sl = Math.max(sl, fade(utilVal, 0.42, 0.99) * 1.12 * support);
      }
      cornerSlips[c] = clamp(sl, 0, 4);
      const loadN = extTireLoad ? extTireLoad[idx] : sim?.tireLoad?.(idx);
      if (Number.isFinite(loadN)) {
        cornerLoads[c] = clamp(loadN / (front ? 1850 : 2100), 0, 1.35);
      } else {
        cornerLoads[c] = clamp(finite(w.compression) / (front ? 0.046 : 0.057), 0, 1.35);
      }
      cornerRolls[c] = clamp(1 + sr, 0, 1);
      // Use the individual contact patch. Coasting, free wheels and a stationary
      // pedal test cannot produce a brake warning. Let rear handbrake slip speak.
      const missing = w.detached || (detached & (1 << idx));
      // A loaded spring can outlive road contact on a crest. Only use
      // the four measured contact flags from this exact physics frame.
      const airborne = rotors?.tick === state.tick && rotors?.loaded?.[idx] === 0;
      if (!cornerLoads[c] || w.load === 0 || w.contact === false || missing || airborne) {
        cornerLoads[c] = cornerSlips[c] = 0;
      }
      const rolling = !idle && !missing && cornerLoads[c] > .03 && speed > 10 / 3.6;
      const resisting = line > .005 || (!front && !!extras?.handbrake);
      const lk = rolling ? fade(-sr, lockLo, 0.72) : 0;
      cornerLocks[c] = lk;
      cornerPreLocks[c] = rolling && resisting ? fade(-sr, threshLo, threshHi) * (1 - lk) : 0;
      // Use measured slip here, not the larger utilisation proxy. A loaded
      // tire can carry a lot of force in a bend without beginning to slide.
      const pre = cornerPreLocks[c];
      const stretch = fade(pre, .004, .085 - .048 * wet) * (1 - fade(pre, .28, .84));
      const brakeBite = stretch * (1 - .86 * pressure);
      const lateral = Math.abs(lat);
      this.events.wheel(c, rolling, lk, lateral, sr, speed, line, throttle, extras?.handbrake);
      const turnBite = .56 * fade(lateral, .58, .96) * (1 - fade(lateral, 1, 1.45));
      const driveBite = front ? 0 : .70 * fade(throttle, .06, .32) *
        fade(sr, threshLo, wet > .35 ? .095 : .13) * (1 - fade(sr, .14, .29));
      cornerBite[c] = rolling ? Math.max(brakeBite, turnBite, driveBite) * (1 - lk) *
        fade(cornerLoads[c], .03, .38) : 0;
      cornerTemps[c] = clamp(finite(extras?.tyres?.[idx]?.temperature, finite(sim?.tireTemp?.(idx), 80)), 20, 140);
      if (heatSrc && Number.isFinite(heatSrc[idx])) {
        this.brakeHeat[c] = clamp(heatSrc[idx], 0, 1);
      } else {
        const heatIn = line * speed * cornerRolls[c] * (front ? 0.011 : 0.0065) * dtSec;
        const coolOut = this.brakeHeat[c] * (0.14 + speed * 0.0045 + wet * 0.22) * dtSec;
        this.brakeHeat[c] = clamp(this.brakeHeat[c] + heatIn - coolOut, 0.08, 1);
      }
      if (front) frontPeak = Math.max(frontPeak, cornerSlips[c]);
      else rearPeak = Math.max(rearPeak, cornerSlips[c]);
    }

    this.events.playWheelAttacks();
    this.events.motion(t, speed, gear, throttle, line, idle, broken);
    // Keep the first bite intact. A pair of fully sliding tyres can
    // otherwise mask both the engine and the next wheel to break away.
    const saturated = fade(Math.max(frontPeak,rearPeak), 1.05, 1.8);
    let warning = 0;
    for (let c=0;c<4;c++) warning = Math.max(warning, cornerBite[c], cornerPreLocks[c]);
    target(this.tyreTrim.gain, 1.4 - (this.quality < 2 && this.detail?.motion?.buffer ? .84 : .69)*saturated*(1-fade(warning, .04, .24)), t, .046);
    if (this._radioDuckActive && this._open > 0 && this.tyreRadio)
      target(this.tyreRadio.gain, this._tyreRadioGain(), t, .04);

    // Physical stereo carbon-ceramic braking synthesis (ar01-brakes AudioWorklet + loop fallback).
    // The handbrake leaves the service line at zero. Wake the caliper for a
    // loaded rear lock even after a long coast. A free slide keeps its tyre rasp.
    const rearLockVal = line > .005 || extras?.handbrake ? Math.max(cornerLocks[2], cornerLocks[3]) : 0;
    if (this.brakeBus) {
      if (line > 0.005 || !this.brakeWorklet) this.brakeBranch.wake(t, 8); // the discs tick for a while as they cool
      else if (rearLockVal > 0) this.brakeBranch.wake(t, .5);
      const camBrakeBusGain = cockpit ? 1.12 : tcam ? 1.14 : bumper ? 1.60 : tv ? 1.04 : 0.98;
      target(this.brakeBus.gain, camBrakeBusGain, t, 0.04);
    }
    const frontRoll = 0.5 * (cornerRolls[0] + cornerRolls[1]);
    const brakeSurface = (offTrack ? 0.25 : 1) * frontRoll;
    const brakeMoving = fade(speed, 0.4, 6);
    const doppler = clamp(pitch * playbackRate, 0.6, 1.5);
    const cockpitBlend = cockpit ? 1 : tcam ? 0.35 : 0;
    const absEnVal = absEnabled ? 1 : 0;
    const stroke = clamp(Math.round(finite(extras?.absStroke,-1)),-1,65535);
    if (this.brakeWorklet) {
      const bp = this.brakeWorklet.parameters;
      setParam(bp, "brake", line, t, hasLine ? 0.002 : 0.008);
      setParam(bp, "speed", speed, t, 0.016);
      setParam(bp, "rollL", cornerRolls[0], t, 0.010);
      setParam(bp, "rollR", cornerRolls[1], t, 0.010);
      setParam(bp, "loadL", cornerLoads[0], t, 0.016);
      setParam(bp, "loadR", cornerLoads[1], t, 0.016);
      setParam(bp, "heatL", this.brakeHeat[0], t, 0.04);
      setParam(bp, "heatR", this.brakeHeat[1], t, 0.04);
      setParam(bp, "preLockL", cornerPreLocks[0], t, 0.006);
      setParam(bp, "preLockR", cornerPreLocks[1], t, 0.006);
      setParam(bp, "wetness", wet, t, 0.06);
      setParam(bp, "surface", offTrack ? 0.25 : 1, t, 0.02);
      setParam(bp, "cockpit", cockpitBlend, t, 0.03);
      setParam(bp, "doppler", doppler, t, 0.02);
      discrete(bp.get("absEnabled"),absEnVal,t);
      discrete(bp.get("absStroke"),stroke,t);
      discrete(bp.get("absRelief"),pressure,t);
      discrete(bp.get("absAxle"),finite(extras?.absAxle,0),t);
      setParam(bp, "rearLock", rearLockVal, t, 0.012);
    } else if (this.brakes) {
      if (this.brakeLoop) {
        target(this.brakeLoop.rate, clamp((0.86 + speed / 220) * pitch * playbackRate, 0.72, 1.32), t, 0.02);
        target(this.brakeLoop.cutoff, clampHz(cockpit ? 3600 : 11200, 40, 11200, nyq), t, 0.03);
        target(this.brakeLoop.level, 2.1 * brakeMoving * Math.pow(line, 0.78) * brakeSurface, t, 0.015);
      }
      // Telemetry-coupled fallback brake voices (skipped when ar01-brakes worklet is live!)
      const frontHeat = 0.5 * (this.brakeHeat[0] + this.brakeHeat[1]);
      target(this.brakes.level, 0.088 * brakeMoving * line * (0.45 + 0.55 * fade(line, 0.12, 0.8)) * brakeSurface, t, 0.017);
      target(this.brakes.frequency, clampHz((3680 + line * 95 - frontHeat * 110) * clamp(pitch * playbackRate, 0.6, 1.5), 40, 12000, nyq), t);
      target(this.brakePad.level, 0.072 * brakeMoving * fade(line, 0.03, 0.55) * (0.55 + 0.45 * speedNorm) * brakeSurface, t, 0.016);
      target(this.brakePad.frequency, clampHz(920 + speed * 12 + line * 320, 40, 12000, nyq), t);
    }

    // Speed-coupled organic dual-LFO threshold shudder & locked-slick carcass hop frequencies (fallback only)
    if (roadVoices) {
      const shHz = clamp(15.5 + speed * 0.24, 14, 33);
      if (this.shudderFreq) target(this.shudderFreq, shHz, t, 0.03);
      if (this.shudderFreq2) target(this.shudderFreq2, shHz * 1.37, t, 0.03);
      const hopHz = clamp(19 + speed * 0.36, 16, 44);
      if (this.lockHopFreq) target(this.lockHopFreq, hopHz, t, 0.025);
      if (this.lockHopFreq2) target(this.lockHopFreq2, hopHz * 1.43, t, 0.025);
    }

    // Pull only the sustained mesh whine back as the tire loads up. Its
    // upper partials can mask the front contact. The paddle still cuts through.
    const bite = Math.max(cornerBite[0], cornerBite[1], cornerBite[2], cornerBite[3]);
    target(this.gearLevel, isNeutralGear ? 0 : meshLevel * (1 - .40 * bite), t, .038);
    const understeerBias = fade(frontPeak - rearPeak, 0.08, 0.45);
    const oversteerBias = fade(rearPeak - frontPeak, 0.08, 0.45);
    let maxComp = 0;
    let maxPosDComp = 0;
    for (let corner = 0; corner < 4; corner++) {
      const index = order?.[corner] ?? corner;
      const wheel = state.wheels[index];
      const voice = this.tires[corner];
      const front = corner < 2;
      const comp = finite(wheel.compression);
      this._cornerComps[corner] = comp;
      if (comp > maxComp) maxComp = comp;
      const load = cornerLoads[corner];
      const rawDComp = this.wasDriving ? (comp - this.prevComp[index]) * 1000 / dt : 0;
      if (rawDComp > maxPosDComp) maxPosDComp = rawDComp;
      const compRate = Math.abs(rawDComp);
      this._cornerDComps[corner] = clamp(rawDComp, -5, 5);
      this.prevComp[index] = comp;
      const tooth = this.wasDriving ? fade(compRate, 0.22, 1.35) : 0;
      voice.rumble = this.wasDriving
        ? Math.max(voice.rumble * Math.exp(-dt / 52), tooth) : 0;

      if (roadVoices) {
        const slip = cornerSlips[corner];
        const lock = cornerLocks[corner];
        const preLock = cornerPreLocks[corner];
        const edge = cornerBite[corner];
        const temp = finite(sim?.tireTemp?.(index), 80);
        const grip = moving * load * (offTrack ? 0.28 : 1);
        if (voice.shudder) {
          const shAmp = moving * clamp(load, 0, 1) * (offTrack ? 0.28 : 1) * 0.22 * preLock;
          target(voice.shudder, shAmp, t, 0.014);
          if (voice.shudder2) target(voice.shudder2, shAmp * 0.48, t, 0.014);
        }
        const scrub = fade(slip, 0.37, 1.08);
        // Pre-limit rubber-bite band: speaks early (0.44 -> 1.02) right where trail-braking & apex balance live
        const biteEnv = fade(slip, 0.44, 1.02) * (1 - 0.32 * fade(slip, 1.15, 1.8));
        const axleEmphasis = front
          ? (1 + 0.32 * understeerBias + 0.55 * preLock)
          : (1 + 0.34 * oversteerBias);
        target(voice.rub.level, grip * (0.046 * speedNorm + scrub * (0.33 + 0.30 * lock) * (1 + (cockpit ? 0.06 : 0.24) * wet) + (front ? 0.16 * preLock : 0)), t, 0.020);
        target(voice.rub.frequency, (front ? 810 : 615) + 210 * scrub - 340 * lock - (front ? 140 * preLock : 0) + speed * 3 + wet * (cockpit ? (140 + 240 * scrub) : (320 + 480 * scrub)), t);
        target(voice.bite.level, grip * (Math.max(biteEnv, front ? 0.72 * preLock : 0) + edge * 1.62) * (front ? 0.155 : 0.135) * axleEmphasis * (1 - 0.42 * wet * (1 - 0.4 * preLock)), t, 0.016);
        target(voice.bite.frequency, (front ? 1020 + 260 * scrub + 160 * understeerBias - 260 * preLock : 495 + 190 * scrub - 75 * oversteerBias) + speed * 2.5 + (front ? 420 : -100) * edge, t);
        const tirePitch = (front ? 1520 : 1060) * clamp(1 - (temp - 80) * 0.003, 0.85, 1.12);
        target(voice.howl.frequency, tirePitch * (1 + 0.18 * scrub - 0.34 * lock), t);
        const howlEnv = grip * fade(slip, 0.84, 1.54) * (1 - 0.68 * wet);
        target(voice.howl.level, 0.46 * howlEnv * (1 + 0.48 * lock), t, 0.020);
        // Secondary upper rubber-slip harmonic for lateral slides & slip peaks
        target(voice.howl2.frequency, tirePitch * 1.44 * (1 + 0.12 * scrub - 0.28 * lock), t);
        target(voice.howl2.level, 0.22 * howlEnv * (0.35 + 0.85 * lock), t, 0.020);

        // Visceral locked racing-slick screaming rubber tear + tight vulcanized flat-spot hammer
        const lockDry = grip * lock * (1 - 0.52 * wet);
        const lt = voice.lockTear;
        if (lt) {
          const tearSpeed = 0.55 + 0.45 * speedNorm;
          const pitchDroop = 1 - 0.08 * lock;
          target(lt.tear1.frequency, ((front ? 1320 : 1020) + speed * 4.2) * pitchDroop, t, 0.016);
          target(lt.tear1.level, lock > 0.01 ? 1.85 * tearSpeed : 0, t, 0.014);
          target(lt.tear2.frequency, ((front ? 2280 : 1780) + speed * 6.8) * pitchDroop, t, 0.016);
          target(lt.tear2.level, lock > 0.01 ? 1.55 * tearSpeed : 0, t, 0.014);
          target(lt.tearRip.frequency, clampHz((front ? 3950 : 3200) + speed * 10, 40, 8000, nyq), t, 0.016);
          target(lt.tearRip.level, lock > 0.01 ? 0.36 * tearSpeed * (1 - 0.25 * cockpit) : 0, t, 0.014);
          target(lt.fm1, lock * 68, t, 0.018);
          target(lt.fm2, lock * 95, t, 0.018);
          target(lt.hop1, lock * 0.24, t, 0.016);
          target(lt.hop2, lock * 0.13, t, 0.016);
          target(lt.cutoff, clampHz(cockpit ? 5600 : 7400, 40, 7400, nyq), t, 0.03);
          target(lt.level, (front ? 0.38 : 0.25) * lockDry, t, 0.014);
        }
        const th = voice.lockThrob;
        if (th) {
          target(th.freq, (front ? 48 : 42) + clamp(speed * 0.34, 0, 22), t, 0.018);
          target(th.slap.frequency, (front ? 142 : 114) + clamp(speed * 0.85, 0, 44), t, 0.016);
          target(th.slap.level, lock > 0.01 ? 1.45 : 0, t, 0.014);
          target(th.hop, lock * 0.54, t, 0.014);
          target(th.level, (front ? 0.105 : 0.072) * lockDry * (0.78 + 0.42 * cockpit), t, 0.014);
        }

        // Add heavy tire-carcass compression sub-thrum during threshold braking & lockup
        const brakeCarcass = (front ? 0.30 * preLock + 0.58 * lock : 0.22 * lock) * clamp(brake, 0, 1) * (offTrack ? 0.25 : 1);
        const bumpLevel = Math.max(voice.rumble * (0.62 + 0.16 * tooth), brakeCarcass);
        target(voice.bump.frequency, (front ? 124 : 98) + clamp(speed * 0.72, 0, 48) + tooth * 34 + lock * 18, t, 0.012);
        target(voice.bump.level, moving * bumpLevel * (0.45 + 0.55 * clamp(load, 0, 1)), t, 0.012);
        const side = corner % 2;
        if (this.wasDriving && moving > 0.15 && playbackRate <= 1.5 && compRate > 0.85 && load > 0.25 && t >= this.kerbThudAfter[side]) {
          const thudAmp = clamp((compRate - 0.85) / 1.4, 0.15, 1) * clamp(load, 0.3, 1.1) * moving * (cockpit ? 0.28 : 0.20);
          this.knock(front ? 96 : 78, thudAmp, 0.068, this.roadStereo[side]);
          this.kerbThudAfter[side] = t + 0.055;
        }
      }
    }
    // The engine gives way slowly, by known causes and not by its own loudness: 3 dB for tyres at their limit, 2 dB for
    // a car alongside. What the driver has to hear then stands clear without being turned up.
    const giveWay = -3 * fade(Math.max(frontPeak, rearPeak), 0.5, 1) * moving - 2 * fade(18 - this._nearRival, 0, 4);
    const seat = cockpit ? SEAT_DB.cockpit : tcam ? SEAT_DB.tcam : bumper ? SEAT_DB.bumper : tv ? SEAT_DB.tv : 0; // every seat about equally loud
    // From the side of the track the tail pipe takes over from the intake; the sum of both must not grow, or the car
    // would be loudest when it has long gone past
    target(this.engineSlow.gain, dB(giveWay + seat - 3 * tvRecede), t, tv ? 0.03 : giveWay < this._giveWay ? 0.10 : 0.35, 0.01);
    this._giveWay = giveWay;
    // The oscillator fallback and the worklet use the same 0.42 m pitch.
    // Combine static L/R compression asymmetry with dynamic L/R rumble asymmetry so inside-apex
    // kerb strikes under cornering body roll still trigger cleanly while symmetrical 4-wheel crests stay 0!
    const leftRumble = Math.max(this.tires[0].rumble, this.tires[2].rumble);
    const rightRumble = Math.max(this.tires[1].rumble, this.tires[3].rumble);
    const compAsym = Math.abs((this._cornerComps[0] + this._cornerComps[2]) - (this._cornerComps[1] + this._cornerComps[3]));
    const rumbleAsym = fade(Math.abs(leftRumble - rightRumble), 0.12, 0.42);
    const asymWeight = Math.max(fade(compAsym, 0.008, 0.032), rumbleAsym);

    // Dynamic track <-> engine & track <-> brake telemetry coupling (zero-latency same-frame!)
    if (this.wasDriving && !idle && dtSec > 0.001) {
      const rawDecel = clamp((this._prevSpeed - speed) / (dtSec * 9.81), 0, 4);
      this._decelG = rawDecel * (brake > 0.05 ? 1 : 0.25);
    } else {
      this._decelG = 0;
    }
    this._prevSpeed = speed;
    this._shiftLash *= Math.exp(-dtSec / 0.055);
    if (this._shiftLash < 0.005) this._shiftLash = 0;

    if (this.engine) {
      const ep = this.engine.parameters;
      const idxRL = order?.[2] ?? 2;
      const idxRR = order?.[3] ?? 3;
      const posSpin = Math.max(0, cornerLoads[2] > 0 ? travelSlip(state, state.wheels[idxRL]) : 0,
        cornerLoads[3] > 0 ? travelSlip(state, state.wheels[idxRR]) : 0);
      const wheelSpin = idle ? 0 : clamp(fade(posSpin, 0.06, 0.36) * fade(opening, 0.15, 0.55), 0, 1);
      const rearBumpShock = this.wasDriving
        ? fade(Math.max(Math.abs(this._cornerDComps[2]), Math.abs(this._cornerDComps[3])), 0.75, 2.8) * fade(speed, 8, 25)
        : 0;
      const tipStepLash = this.wasDriving
        ? fade(Math.abs(opening - this._prevOpening), 0.35, 0.85) * fade(rpm, 1800, 4200) * 0.7
        : 0;
      const drivetrainLash = idle ? 0 : clamp(Math.max(this._shiftLash, rearBumpShock, tipStepLash), 0, 1);
      const engineBrake = idle ? 0 : clamp((1 - load) * fade(rpm, 2400, 5800) * (0.35 + 0.65 * clamp(brake + this._decelG * 0.25, 0, 1)), 0, 1);
      setParam(ep, "wheelSpin", wheelSpin, t, 0.015);
      setParam(ep, "drivetrainLash", drivetrainLash, t, 0.010);
      setParam(ep, "engineBrake", engineBrake, t, 0.020);
      setParam(ep, "pitLimiter", pitLim, t, 0.008);
      setParam(ep, "brake", idle ? 0 : brake, t, 0.015);
      setParam(ep, "speed", speed, t, 0.020);
      setParam(ep, "gear", (idle || allowRevOnGrid) ? 0 : clamp(finite(gear, 1), 0, 8), t, 0.010);
      const deployVal = idle ? 0 : (Number.isFinite(extras?.deploy) ? clamp(extras.deploy, 0, 1)
        : (typeof sim?.boost === "function" ? clamp(finite(sim.boost(), 0), 0, 1) : -1));
      const recoverVal = idle ? 0 : (Number.isFinite(extras?.recover) ? clamp(extras.recover, 0, 1)
        : (Number.isFinite(extras?.rotors?.recovery) ? clamp(extras.rotors.recovery, 0, 1) : -1));
      setParam(ep, "deploy", deployVal, t, 0.020);
      setParam(ep, "recover", recoverVal, t, 0.020);
      if (Number.isFinite(extras?.manifold)) setParam(ep, "manifold", clamp(extras.manifold, 0, 1), t, 0.015);
      if (Number.isFinite(extras?.vent)) setParam(ep, "vent", clamp(extras.vent, 0, 1), t, 0.012);
      setParam(ep, "camMode", cockpit ? 2 : tcam ? 1 : bumper ? 3 : tv ? 4 : 0, t, 0.030);
      setParam(ep, "tvRecede", 0.5 * tvRecede, t, 0.025);
    }
    this._prevOpening = opening;

    if (this.brakeWorklet) {
      const bp = this.brakeWorklet.parameters;
      const fIdxL = order?.[0] ?? 0;
      const fIdxR = order?.[1] ?? 1;
      const frontSlipAng = 0.5 * (finite(state.wheels[fIdxL]?.slipAngle) + finite(state.wheels[fIdxR]?.slipAngle));
      const loadDiff = cornerLoads[1] - cornerLoads[0];
      const steerNorm = idle ? 0 : clamp(frontSlipAng * 4.2 + loadDiff * 0.85, -1, 1);
      setParam(bp, "bumpL", this._cornerDComps[0], t, 0.008);
      setParam(bp, "bumpR", this._cornerDComps[1], t, 0.008);
      setParam(bp, "decel", this._decelG, t, 0.016);
      setParam(bp, "steer", steerNorm, t, 0.025);
    }
    // A bump on asphalt and a kerb strike are different sounds. Live cars
    // provide a per-wheel material. Recordings without it use track position.
    // Suspension asymmetry is only an estimate when both readings are absent.
    const kerb = this._onKerb.fill(0), hit = this._kerbHit;
    const pit = extras?.pitAsphalt === true;
    const mapped = !idle && !pit && this._track && state.pos;
    const ground = this.surfaces;
    const terrain = mapped ? wheelSurfaces(this._track, state, this._gravel, this._under, kerb, ground.map, wet) : null;
    const under = extras?.wheelSurfaces ?? terrain;
    // At 12 m/s the front tyre is already striking about 29 ribs per
    // second. Keep those hits legible through a second-gear chicane.
    const kerbGain = .9 * fade(speed, 2.5, 15);
    let loose = 0;
    for (let c = 0; c < 4; ++c) {
      const idx = order?.[c] ?? c;
      const surface = sim?.tireSurface?.(idx);
      const contact = !idle && !pit && cornerLoads[c] > .03;
      // A loaded tyre can reach the strip at walking speed, before the
      // gain of the rolling sound crosses its audible threshold.
      ground.kerb[c] = contact && surface === 1 ? 1 : 0;
      if (!contact) hit[c] = 0;
      else if (Number.isFinite(surface)) hit[c] = surface === 1 ? kerbGain : 0;
      else if (mapped) hit[c] = kerbGain * kerb[idx];
      else hit[c] = this.tires[c].rumble > .08 ? clamp(this.tires[c].rumble * asymWeight * (offTrack ? .2 : 1)) : 0;
      // The same driver-order rate feeds the recording and the worklet.
      // -1 means no geometry. Zero is a real crossing without repetition.
      this._ribHz[c] = hit[c] > 0 && mapped ? ground.map.ribHz[idx] : -1;
      const world = mapped && under === terrain;
      const value = clamp(finite(under?.[idx], surface === 2 || offTrack ? 1 : 0), 0, 2);
      ground.off[c] = !contact || surface === 1 ? 0 : world ? ground.map.off[idx] : Math.min(1, value);
      ground.grit[c] = world ? ground.map.stones[idx] : Math.max(0, value - 1);
      ground.paving[c] = world ? ground.map.town[idx] : 0;
      ground.pool[c] = mapped && contact ? ground.map.pool[idx] : 0;
      this.detail?.map(c, idx, state.wheels[idx], extras, sim, contact, kerbGain);
      loose += ground.off[c];
    }
    const kerbLVal = Math.max(hit[0], hit[2]), kerbRVal = Math.max(hit[1], hit[3]);
    const rolling = !idle && !pit && (mapped || under || loose || wet || kerbLVal || kerbRVal);
    ground.update(rolling ? state : null, order, rotors, speed, wet, pitchAll, t);
    if (!idle && !pit) this.detail?.drive(state, order, sim, extras, speed, wet, dtSec, playbackRate, cockpit, tv);
    else if (this.detail?.tick != null) this.detail.clear();
    if (roadVoices) {
      const spray = wet * moving * (.04 + .22 * speedNorm) * (cockpit ? .24 : .78);
      target(this.spray.level, spray * .5 * (ground.spray[0]+ground.spray[1]), t, .08);
      target(this.gravel.level, .24 * moving * clamp(speed/25) * .25 * loose * .5 * (ground.soil[0]+ground.soil[1]), t);
    }
    if (roadVoices && this.kerbToothFreq && this.kerbFlutter) {
      // The fallback has one shared oscillator. Weight it by the wheels
      // actually crossing ribs and keep a purely lateral crossing quiet.
      let frequency = 0, weight = 0, left = 0, right = 0;
      for (let c = 0; c < 4; c++) {
        const hz = this._ribHz[c] >= 0 ? this._ribHz[c] : speed / .42;
        const strength = hit[c] * fade(hz, 0, 8);
        frequency += strength * hz;
        weight += strength;
        if (c % 2) right = Math.max(right, strength);
        else left = Math.max(left, strength);
      }
      target(this.kerbToothFreq, clamp((weight ? frequency / weight : speed / .42) * pitchAll, 1, 250), t, 0.02);
      const kerbGate = moving * fade(speed, 7, 20) * (cockpit ? 0.14 : 0.09);
      const kerbHz = clamp(210 + speed * 5.2, 180, 720);
      target(this.kerbFlutter[0].frequency, kerbHz, t, 0.015);
      target(this.kerbFlutter[1].frequency, kerbHz * 1.04, t, 0.015);
      target(this.kerbFlutter[0].level, kerbGate * left, t, 0.012);
      target(this.kerbFlutter[1].level, kerbGate * right, t, 0.012);
    }
    // Use the rubber drawn on the asphalt if the circuit is available.
    // Older captures without positions retain the driver-offset estimate.
    if (idle || pit) {
      this._marbleLevel = 0;
    } else if (mapped) {
      this._marbleLevel = ground.marbles(order, speed, wet, dtSec * playbackRate);
    } else {
      let latOff = 0;
      if (Number.isFinite(extras?.latOffset)) {
        const hw = Number.isFinite(extras.trackHalfWidth) && extras.trackHalfWidth > 0.5 ? extras.trackHalfWidth : 1;
        latOff = Math.abs(extras.latOffset) / hw;
      } else if (Number.isFinite(state.latOffset)) {
        latOff = Math.abs(state.latOffset);
      } else if (Number.isFinite(state.trackOffset)) {
        latOff = Math.abs(state.trackOffset);
      }
      const offLinePickup = fade(latOff, 0.55, 0.92);
      const exitKerbPickup = asymWeight * Math.max(leftRumble, rightRumble) * 0.65;
      const slipPickup = fade(Math.max(frontPeak, rearPeak), 0.72, 1.45) * 0.48;
      const targetMarble = offTrack
        ? clamp(0.85 * moving, 0, 1)
        : clamp(Math.max(offLinePickup, exitKerbPickup, slipPickup) * moving, 0, 1);
      const decayTau = 2.4 - 0.85 * clamp(speedNorm, 0, 1);
      const decayed = this._marbleLevel * Math.exp(-dtSec / Math.max(0.6, decayTau));
      this._marbleLevel = clamp(Math.max(decayed, targetMarble), 0, 1);
    }

    // Drive sample-accurate stereo physical tires & road surface AudioWorklet (ar01-tires-road)
    if (this.tiresRoadWorklet) {
      const tp = this.tiresRoadWorklet.parameters;
      this._contactAudio.update(tp, idle ? null : extras?.wheelContact ?? null, order, t);
      const bumpLVal = clamp(leftRumble * (1 - asymWeight * 0.7), 0, 1);
      const bumpRVal = clamp(rightRumble * (1 - asymWeight * 0.7), 0, 1);
      const camWind = cockpit ? 0.72 : bumper ? 1.65 : tcam ? 0.92 : tv ? 0.06 : 1.0;
      const yawVal = clamp(finite(state.wheels?.[order?.[0] ?? 0]?.slipAngle) * 2.5, -1, 1);
      setParam(tp, "speed", speed, t, 0.016);
      setParam(tp, "slipFL", clamp(cornerSlips[0], 0, 4), t, 0.014);
      setParam(tp, "slipFR", clamp(cornerSlips[1], 0, 4), t, 0.014);
      setParam(tp, "slipRL", clamp(cornerSlips[2], 0, 4), t, 0.014);
      setParam(tp, "slipRR", clamp(cornerSlips[3], 0, 4), t, 0.014);
      setParam(tp, "loadFL", cornerLoads[0], t, 0.016);
      setParam(tp, "loadFR", cornerLoads[1], t, 0.016);
      setParam(tp, "loadRL", cornerLoads[2], t, 0.016);
      setParam(tp, "loadRR", cornerLoads[3], t, 0.016);
      setParam(tp, "lockFL", cornerLocks[0], t, 0.012);
      setParam(tp, "lockFR", cornerLocks[1], t, 0.012);
      setParam(tp, "lockRL", cornerLocks[2], t, 0.012);
      setParam(tp, "lockRR", cornerLocks[3], t, 0.012);
      setParam(tp, "preLockFL", cornerPreLocks[0], t, 0.006);
      setParam(tp, "preLockFR", cornerPreLocks[1], t, 0.006);
      setParam(tp, "preLockRL", cornerPreLocks[2], t, 0.006);
      setParam(tp, "preLockRR", cornerPreLocks[3], t, 0.006);
      setParam(tp, "biteFL", cornerBite[0], t, .006);
      setParam(tp, "biteFR", cornerBite[1], t, .006);
      setParam(tp, "biteRL", cornerBite[2], t, .006);
      setParam(tp, "biteRR", cornerBite[3], t, .006);
      setParam(tp, "tempFL", cornerTemps[0], t, 0.08);
      setParam(tp, "tempFR", cornerTemps[1], t, 0.08);
      setParam(tp, "tempRL", cornerTemps[2], t, 0.08);
      setParam(tp, "tempRR", cornerTemps[3], t, 0.08);
      setParam(tp, "tempF", 0.5 * (cornerTemps[0] + cornerTemps[1]), t, 0.08);
      setParam(tp, "tempR", 0.5 * (cornerTemps[2] + cornerTemps[3]), t, 0.08);
      setParam(tp, "bumpL", bumpLVal, t, 0.016);
      setParam(tp, "bumpR", bumpRVal, t, 0.016);
      setParam(tp, "offTrack", offTrack ? 1 : 0, t, 0.025);
      // What every wheel stands on: 0 road, 1 grass, 2 gravel. Without that, the whole car is on grass or not.
      setParam(tp, "soilL", ground.soil[0], t, .018);
      setParam(tp, "soilR", ground.soil[1], t, .018);
      setParam(tp, "sprayL", ground.spray[0], t, .018);
      setParam(tp, "sprayR", ground.spray[1], t, .018);
      setParam(tp, "kerbL", kerbLVal, t, .012);
      setParam(tp, "kerbR", kerbRVal, t, .012);
      for (let c = 0; c < 4; c++) {
        const idx = order?.[c] ?? c;
        // The rib tapers across the shoulder. Keep the .02 worklet gate
        // and physical entry intact, reducing only the repeated impulse.
        const strength = this._ribHz[c] > 0 && hit[c] > .03
          ? .03 + (hit[c]-.03) * (.30 + .70 * Math.sqrt(ground.map.ribDepth[idx])) : hit[c];
        discrete(tp.get(KERB[c]), strength, t);
        discrete(tp.get(RIB[c]), this._ribHz[c] < 0 ? -1 : Math.min(1500, this._ribHz[c] * pitchAll), t);
        // Seed once on entry or change of direction. Keep the worklet's
        // phase continuous under Doppler, instead of resetting each frame.
        const sign = this._ribHz[c] > 0 ? ground.map.ribSign[idx] : 0;
        if (sign !== this._ribSign[c]) {
          const start = tp.get(RIB_START[c]), phase = sign ? ground.map.ribPhase[idx] : -1;
          // Replaying the same seek can give the exact same phase. Leave
          // the lower cycle unchanged and signal a new edge with +2.
          discrete(start, sign && start?._about?.at === phase ? 2 + phase : phase, t);
          this._ribSign[c] = sign;
        }
        setParam(tp, SURF[c], ground.off[c] * (1 + ground.grit[c]), t, .004);
      }
      setParam(tp, "wetness", wet, t, 0.06);
      setParam(tp, "brake", brake, t, 0.014);
      setParam(tp, "cockpit", cockpit ? 1 : tcam ? 0.45 : 0, t, 0.03);
      setParam(tp, "camWind", camWind, t, 0.04);
      setParam(tp, "yaw", yawVal, t, 0.04);
      setParam(tp, "doppler", doppler, t, 0.02);
      setParam(tp, "dCompFL", this._cornerDComps[0], t, 0.008);
      setParam(tp, "dCompFR", this._cornerDComps[1], t, 0.008);
      setParam(tp, "dCompRL", this._cornerDComps[2], t, 0.008);
      setParam(tp, "dCompRR", this._cornerDComps[3], t, 0.008);
      setParam(tp, "marble", this._marbleLevel, t, 0.04);
      setParam(tp, "marblePan", mapped ? ground.balance : 0, t, .022);
      setParam(tp, "draft", draft, t, 0.05);
      setParam(tp, "draftPan", draftPan, t, 0.05);
      setParam(tp, "drs", drsVal, t, 0.04);
    }
    // Titanium skid-block floor-scrape & kerb-launch spark crackle synced 1:1 with bottoming & kerb impacts (ch.road)
    if (this.floorScrapeLo && this.floorScrapeHi) {
      const bottomEnv = !idle && !offTrack ? fade(maxComp, 0.098, 0.130) * fade(speed, 40, 60) : 0;
      const kerbSparkEnv = (!idle && !offTrack && speed > 26 && maxPosDComp > 0.72 && maxComp > 0.035)
        ? fade(maxPosDComp, 0.72, 2.2) * fade(speed, 26, 48) * fade(maxComp, 0.035, 0.082)
        : 0;
      const scrapeEnv = Math.max(bottomEnv, kerbSparkEnv);
      if (scrapeEnv > 0) this.floorBranch.wake(t, 0.5);
      target(this.floorScrapeLo.frequency, clampHz(2450 + speed * 14, 2400, 4200, nyq), t, 0.014);
      target(this.floorScrapeLo.level, 0.26 * scrapeEnv * (cockpit ? 0.88 : 1), t, 0.012);
      target(this.floorScrapeHi.frequency, clampHz(4300 + speed * 22, 4200, 7400, nyq), t, 0.014);
      target(this.floorScrapeHi.level, 0.20 * scrapeEnv * (cockpit ? 0.76 : 1), t, 0.012);
    }
    this.wasDriving = !idle;
  }

  /**
   * Full durationSec-scaled 4-corner twin-hammer pneumatic Formula pit-stop choreography:
   *   1. Front & rear quick-jack lift clanks (0.04 s / 0.11 s)
   *   2. 4 staggered stereo wheel-gun nut-OFF bursts (FL/FR/RL/RR: 55 Hz twin-hammer AM stutter
   *      + rising breakaway air-turbine whine + 10-bar nitrogen dump hiss)
   *   3. 4 tire-pull & fresh-slick hub-spline seat thumps
   *   4. 4 staggered nut-ON bursts (high-RPM free-spin -> 1200 Nm torque-lock pitch drop!)
   *   5. Quick-jack hydraulic release snap & 4-corner chassis drop thump right before exit!
   * Live stops drive the guns and jack from service progress. Traffic can freeze the jack
   * for an arbitrary time, so defer the entire release until playPitDrop().
   */
  playPitService(durationSec = 3.2, cockpit = false, skipWheelGuns = false, deferDrop = false) {
    if (!this.audible || !this.ctx || !this.impactBus) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const nyq = nyquistCap(ctx);
    const dur = clamp(finite(durationSec, 3.2), 1.8, 5.6);
    const scale = dur / 3.2;
    const isCockpit = Boolean(cockpit);
    const skipGuns = Boolean(skipWheelGuns);

    // Gentle -4 dB (0.63) crowd sidechain dip during service so wheel guns pop crisply
    if (this.crowdGate && !this.still) {
      const cg = this.crowdGate.gain;
      if (cg.cancelAndHoldAtTime) cg.cancelAndHoldAtTime(t);
      else {
        cancel(cg, t);
        setParamAt(cg, cg.value, t, 0, 2);
      }
      rampLin(cg, 0.63, t + 0.08, 0, 2);
      rampLin(cg, 0.63, t + Math.max(0.25, dur - 0.12), 0, 2);
      rampLin(cg, 1.0, t + dur + 0.18, 0, 2);
      this._pitCrowdDipEnd = t + dur + 0.20;
    }

    // 1. Front & rear quick-jack lift clanks (t + 0.04 s front, t + 0.11 s rear)
    this.service.hit("up", 0, isCockpit, t + .04, -.08);
    this.service.hit("rear", 2, isCockpit, t + .11, .08);
    const frontJackBus = this._makeEventBus(-0.08, this.impactBus, null, -1, 0, 0.65);
    shapedNoise(ctx, this.pinkBuf, frontJackBus, 168, 1.85, t + 0.04, 0.42, 0.085, this._nextOffset(), 0.002);
    shapedNoise(ctx, this.crackleBuf, frontJackBus, 1560, 3.4, t + 0.045, 0.28, 0.042, this._nextOffset(), 0.001);
    if (frontJackBus.count === 0) disconnectEventBus(frontJackBus);

    const rearJackBus = this._makeEventBus(0.08, this.impactBus, null, -1, 0, 0.65);
    shapedNoise(ctx, this.pinkBuf, rearJackBus, 122, 1.75, t + 0.11, 0.46, 0.095, this._nextOffset(), 0.002);
    shapedNoise(ctx, this.crackleBuf, rearJackBus, 1280, 3.1, t + 0.115, 0.26, 0.048, this._nextOffset(), 0.001);
    if (rearJackBus.count === 0) disconnectEventBus(rearJackBus);

    // 2. 4 staggered stereo corners: FL, FR, RL, RR
    const corners = [
      { pan: -0.82, offT: 0.22, pullT: 0.68, seatT: 1.12, onT: 1.58 },
      { pan:  0.82, offT: 0.29, pullT: 0.76, seatT: 1.21, onT: 1.67 },
      { pan: -0.68, offT: 0.36, pullT: 0.84, seatT: 1.30, onT: 1.75 },
      { pan:  0.68, offT: 0.43, pullT: 0.92, seatT: 1.38, onT: 1.84 },
    ];
    const gunOffLen = clamp(0.24 * scale, 0.15, 0.34);
    const gunOnLen = clamp(0.28 * scale, 0.18, 0.38);
    const dropT = t + Math.max(1.38, dur - 0.24);

    for (let c = 0; c < corners.length; c++) {
      const cn = corners[c];
      // Nut-OFF burst (skipped when frame-synced playCornerWheelGun owns wheel-gun bursts)
      if (!skipGuns) {
        this._pitGun(c, false, isCockpit, cn.pan, 1, t + cn.offT * scale, gunOffLen);
      }

      // The player stop follows the same per-wheel progress as the crew.
      // Preserve the standalone demonstration without a service clock.
      if (!(skipGuns && deferDrop)) {
        this.playWheelHub(c, false, isCockpit, t + cn.pullT * scale);
        this.playWheelHub(c, true, isCockpit, t + cn.seatT * scale);
      }

      // Nut-ON burst (clamped cleanly before chassis drop!)
      if (!skipGuns) {
        const onStart = Math.min(t + cn.onT * scale, dropT - gunOnLen - 0.08);
        this._pitGun(c, true, isCockpit, cn.pan, 1, Math.max(t + .55, onStart), gunOnLen);
      }
    }

    if (!deferDrop) this.playPitDrop(isCockpit, dropT - 0.055);
  }

  _toolBus(pan, scale) {
    if (scale >= .999) return this._makeEventBus(pan, this.impactBus);
    const trim = gain(this.ctx, scale);
    trim.connect(this.impactBus);
    const bus = this._makeEventBus(pan, trim);
    bus.extraMod = trim;
    return bus;
  }

  // Pull the old wheel or seat a fresh one at the instant the crew
  // reaches the hub, even on a long repair or a delayed release.
  playWheelHub(c, fitted, cockpit = false, at = this.ctx?.currentTime, position = null) {
    if (!this.audible || !this.impactBus || !Number.isInteger(c) || c < 0 || c > 3) return;
    const ctx = this.ctx;
    const pan = this.service.place(c, cockpit, position, c < 2 ? .82 : .68);
    const scale = this.service.gain;
    const warm = this.service.hit(fitted ? "fit" : "pull", c, cockpit, at, pan, scale);
    const bus = this._toolBus(pan, scale * (warm ? .83 : 1));
    if (fitted) {
      shapedOsc(ctx, bus, "triangle", 142 + c * 6, 76, at, .22, .075, .002);
      shapedNoise(ctx, this.crackleBuf, bus, clampHz(1120 + c * 85, 600, 3200, nyquistCap(ctx)), 2.3,
        at, .24, .036, this._nextOffset(), .001);
    } else shapedNoise(ctx, this.pinkBuf, bus, 165 + c * 12, 1.5, at, .24, .068, this._nextOffset(), .004);
    if (bus.count === 0) disconnectEventBus(bus);
  }

  playRepair(name, cockpit, position, carrier = 0) {
    if (!this.audible || !this.impactBus) return;
    const step = name === "step";
    const pan = this.service.place(carrier, cockpit, position, step ? .28 : 0);
    this.service.hit(name, carrier, cockpit, this.ctx.currentTime, pan,
      this.service.gain * (step && carrier > 1 ? .62 : 1));
  }

  // The hydraulic release leads axle touchdown. Keep that spacing even after a long hold.
  playPitDrop(isCockpit = false, snapT = this.ctx?.currentTime) {
    if (!this.audible || !this.ctx || !this.impactBus) return;
    const ctx = this.ctx;
    const nyq = nyquistCap(ctx);
    const dropT = snapT + 0.055;
    this.service.hit("down", 0, isCockpit, dropT, 0);
    const dropBus = this._makeEventBus(0, this.impactBus, null, -1, 0, 0.72);
    shapedNoise(ctx, this.crackleBuf, dropBus, clampHz(2250, 800, 4200, nyq), 2.8, snapT, 0.28, 0.032, this._nextOffset(), 0.001);
    shapedNoise(ctx, this.noiseBuf, dropBus, clampHz(3400, 1200, 4800, nyq), 1.3, snapT + 0.004, 0.14, 0.048, this._nextOffset(), 0.002);
    // Front axle touchdown
    shapedOsc(ctx, dropBus, "triangle", 116, 46, dropT, 0.34, 0.125, 0.002);
    shapedNoise(ctx, this.pinkBuf, dropBus, 88, 1.3, dropT, 0.50, 0.135, this._nextOffset(), 0.002);
    // Rear axle touchdown (+32 ms)
    shapedOsc(ctx, dropBus, "triangle", 96, 42, dropT + 0.032, 0.30, 0.135, 0.002);
    shapedNoise(ctx, this.pinkBuf, dropBus, 74, 1.25, dropT + 0.032, 0.48, 0.145, this._nextOffset(), 0.002);
    shapedNoise(ctx, this.crackleBuf, dropBus, 860, 2.6, dropT + 0.014, 0.22, 0.055, this._nextOffset(), 0.001);
    // Overhead nitrogen boom / air-hose retract hiss as car drops onto asphalt
    shapedNoise(ctx, this.noiseBuf, dropBus, clampHz(isCockpit ? 2400 : 4600, 1000, 6400, nyq), 1.15,
      dropT + 0.025, isCockpit ? 0.08 : 0.13, 0.16, this._nextOffset(), 0.006);
    if (dropBus.count === 0) disconnectEventBus(dropBus);
  }

  /**
   * 4-Corner Pit-Stop Wheel-Gun Sync (`0=FL, 1=FR, 2=RL, 3=RR`) panning left/right stereo
   * (`-0.65 / +0.65`) with high-RPM pneumatic titanium rattle + metallic 1200 Nm torque-click.
   * Optional 2nd arg `opts`: `{ isNutOn = true, cockpit = false, duration = 0.26 }`.
   */
  playCornerWheelGun(cornerIdx = 0, opts = null) {
    if (!this.audible || !this.ctx || !this.impactBus) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const idx = clamp(Math.round(finite(cornerIdx, 0)), 0, 3);
    if (t < this._cornerGunAfter[idx]) return;
    this._cornerGunAfter[idx] = t + 0.08;

    const isNutOn = opts && typeof opts === "object" && "isNutOn" in opts ? Boolean(opts.isNutOn) : true;
    const isCockpit = opts && typeof opts === "object" ? Boolean(opts.cockpit) : (this._lastCam === "cockpit" || this._lastCam === "helmet");
    const len = clamp(finite(opts?.duration, isNutOn ? 0.26 : 0.22), 0.055, 0.48);
    const panVal = this.service.place(idx, isCockpit, opts?.position, .65);
    this._pitGun(idx, isNutOn, isCockpit, panVal, this.service.gain, t, len);
  }

  _pitGun(idx, isNutOn, isCockpit, panVal, scale, t, len) {
    const ctx = this.ctx, nyq = nyquistCap(ctx);
    const warm = this.service.hit(isNutOn ? "lock" : "open", idx, isCockpit, t, panVal, scale, len);
    // As the socket takes the torque, the air motor is loaded and
    // the hammering dominates. Stagger each housing's pitch and stop.
    const baseHz = [1420, 1580, 1320, 1510][idx] + (isNutOn ? 90 : 0);
    const housingCutHz = clampHz(isCockpit ? 2400 : 4400, 900, 6000, nyq);

    const wBus = this._toolBus(panVal, scale * (warm ? .65 : 1));
    const amGain = gain(ctx, 0.72);
    amGain.connect(wBus.dest);
    const housingLp = filter(ctx, "lowpass", housingCutHz, 1.4);
    housingLp.connect(amGain);

    // 1. Crisp 10 ms titanium center-lock socket engagement click
    shapedNoise(ctx, this.crackleBuf, wBus, clampHz(isCockpit ? 2300 : 3450, 900, 5200, nyq), 3.8,
      t, isCockpit ? 0.20 : 0.26, 0.011, this._nextOffset(), 0.001);

    // 2. Twin-hammer pneumatic 56 Hz AM rattle modulator
    const hammerOsc = ctx.createOscillator();
    hammerOsc.type = "triangle";
    const hammer = (isNutOn ? 51 : 56) + idx * 1.8;
    setParamAt(hammerOsc.frequency, hammer, t, 20, nyq);
    rampLin(hammerOsc.frequency, hammer * (isNutOn ? .58 : 1.2), t + len, 20, nyq);
    const hammerDepth = gain(ctx, .51);
    hammerOsc.connect(hammerDepth).connect(amGain.gain);
    wBus.count++;
    hammerOsc.start(t);
    hammerOsc.stop(t + len + 0.008);
    hammerOsc.onended = () => {
      hammerDepth.disconnect();
      housingLp.disconnect();
      releaseEventVoice(wBus, hammerOsc, amGain);
    };

    // 3. High-RPM pneumatic air-turbine whine + 0.5x sub-harmonic
    const turbOsc = ctx.createOscillator();
    turbOsc.type = "sawtooth";
    const subOsc = ctx.createOscillator();
    subOsc.type = "triangle";
    const f0 = clampHz(isNutOn ? baseHz * 1.24 : baseHz * 0.88, 400, 4800, nyq);
    const fMid = clampHz(isNutOn ? baseHz * 1.28 : baseHz * 1.18, 400, 4800, nyq);
    const fEnd = clampHz(isNutOn ? baseHz * .68 : baseHz * 1.22, 300, 4800, nyq);
    setParamAt(turbOsc.frequency, f0, t, 20, nyq);
    setParamAt(subOsc.frequency, clampHz(f0 * 0.5, 120, 2400, nyq), t, 20, nyq);
    const lockT = t + len * (.50 + idx * .037);
    if (isNutOn) {
      rampExp(turbOsc.frequency, fMid, lockT, 20, nyq);
      rampExp(turbOsc.frequency, fEnd, t + len, 20, nyq);
      rampExp(subOsc.frequency, clampHz(fMid * 0.5, 120, 2400, nyq), lockT, 20, nyq);
      rampExp(subOsc.frequency, clampHz(fEnd * 0.5, 120, 2400, nyq), t + len, 20, nyq);
      // 1200 Nm metallic torque-click & anvil lock clack
      shapedNoise(ctx, this.crackleBuf, wBus, clampHz(2650 + idx * 140, 1200, 5200, nyq), 4.5, lockT,
        0.38, 0.022, this._nextOffset(), 0.001);
      shapedNoise(ctx, this.crackleBuf, wBus, clampHz(baseHz * 0.92, 600, 4200, nyq), 2.8, lockT,
        0.32, Math.max(0.05, len * 0.36), this._nextOffset(), 0.0015, amGain);
    } else {
      rampExp(turbOsc.frequency, fEnd, t + len, 20, nyq);
      rampExp(subOsc.frequency, clampHz(fEnd * 0.5, 120, 2400, nyq), t + len, 20, nyq);
    }
    const turbEnv = gain(ctx);
    setParamAt(turbEnv.gain, 0, t, 0, 2);
    const motor = warm ? .009 : .016;
    rampLin(turbEnv.gain, motor, t + .008, .0002, 2);
    rampLin(turbEnv.gain, motor * .86, isNutOn ? lockT : t + len * .78, .0002, 2);
    rampExp(turbEnv.gain, .0001, isNutOn ? lockT + .018 : t + len, .0001, 2);
    turbOsc.connect(turbEnv).connect(housingLp);
    wBus.count++;
    turbOsc.start(t);
    turbOsc.stop(t + len + 0.004);
    turbOsc.onended = () => releaseEventVoice(wBus, turbOsc, turbEnv);

    const subEnv = gain(ctx);
    setParamAt(subEnv.gain, 0, t, 0, 2);
    rampLin(subEnv.gain, warm ? .016 : .025, t + .008, .0002, 2);
    rampExp(subEnv.gain, 0.0001, t + len, 0.0001, 2);
    subOsc.connect(subEnv).connect(housingLp);
    wBus.count++;
    subOsc.start(t);
    subOsc.stop(t + len + 0.004);
    subOsc.onended = () => releaseEventVoice(wBus, subOsc, subEnv);

    // The impact housing also carries a broader, lower vibration.
    shapedNoise(ctx, this.pinkBuf, wBus, 380 + idx * 38, 1.7,
      t, warm ? .45 : .72, len * .96, this._nextOffset(), .004, amGain, .55, .79);
    shapedNoise(ctx, this.noiseBuf, wBus, .84 * baseHz, 2.5,
      t, warm ? .16 : .52, len, this._nextOffset(), .005, amGain, .54, .9);
    // 4. Pneumatic titanium rattle & 10-bar compressed nitrogen release hiss
    shapedNoise(ctx, this.crackleBuf, wBus, clampHz(baseHz * 1.42, 800, 5200, nyq), 2.2,
      t, warm ? .16 : .34, len, this._nextOffset(), .005, amGain, .48, .75);
    shapedNoise(ctx, this.noiseBuf, wBus, clampHz(isCockpit ? 2400 : 3950, 1400, 5200, nyq), 1.05,
      t + len * 0.82, 0.16, 0.090, this._nextOffset(), 0.003);
  }
}
