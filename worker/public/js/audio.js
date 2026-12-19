// The AR-01's sound is synthesized entirely from the live drivetrain and hubs.
// Local synthesis only. The audio clock never drives the simulation.
import { Combustion } from "./combustion.js";
import { BrakeSynth } from "./brakes.js";
import { driverWheelIndices } from "./telemetry.js";

const MASTER = 0.78;
export const MIX = Object.freeze({master: 0.8, exhaust: 0.9, intake: 0.84, gears: 0.68, tires: 0.83, road: 0.74});
const PEAK_ANGLE = 0.136;
const PEAK_RATIO = 0.12;
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(v, hi));
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
function fade(x, low, high) {
  const a = clamp((x - low) / (high - low));
  return a * a * (3 - 2 * a);
}

// On origins without AudioWorklet, loop a pair of synchronized, locally
// synthesized takes. Crossfade the splice to avoid a click on every repeat.
function fallbackEngine(ctx, pipe, intake) {
  const length = Math.round(ctx.sampleRate * 0.8);
  const overlap = Math.round(ctx.sampleRate * 0.04);
  const a = new Float32Array(length + overlap), b = new Float32Array(a.length);
  new Combustion(ctx.sampleRate).render(a, b, [3600], [0.64]);
  return [pipe, intake].map((out, index) => {
    const samples = index === 0 ? a : b;
    const src = ctx.createBufferSource();
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = i < overlap ? samples[i + length] + (samples[i] - samples[i + length]) * i / overlap : samples[i];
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

function gain(ctx, level = 0) {
  const node = ctx.createGain();
  node.gain.value = level;
  return node;
}

function filter(ctx, type, hz, q) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = hz;
  node.Q.value = q;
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
  for (const [sec, pan, maxLevel] of [[.0048, -0.88, 0.34], [.0056, 0.88, 0.34]]) {
    const delay = ctx.createDelay(.02);
    delay.delayTime.value = sec;
    const g = gain(ctx, 0);
    const side = ctx.createStereoPanner();
    side.pan.value = pan;
    wallBody.connect(delay).connect(g).connect(side).connect(to);
    slapTaps.push({ delay: delay.delayTime, gain: g.gain, baseSec: sec, maxLevel, pan });
  }
  return { bodyFreq: body.frequency, bodyQ: body.Q, taps, slapTaps };
}

// Give each contact patch a different offset in the same noise buffer.
// Duplicating a mono noise source at either pan position would collapse to mono.
function noiseVoice(ctx, buffer, destination, offset, hz, q) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  const bp = filter(ctx, "bandpass", hz, q);
  const level = gain(ctx);
  src.connect(bp).connect(level).connect(destination);
  src.start(0, offset);
  return { frequency: bp.frequency, level: level.gain };
}

function target(param, value, now, time = 0.035) {
  let v = Number.isFinite(value) ? value : (Number.isFinite(param.defaultValue) ? param.defaultValue : 0);
  if (Number.isFinite(param.minValue) && v < param.minValue) v = param.minValue;
  if (Number.isFinite(param.maxValue) && v > param.maxValue) v = param.maxValue;
  param.setTargetAtTime(v, now, time);
}

function setParam(params, name, value, now, time = 0.02) {
  const p = params.get(name);
  if (p) target(p, value, now, time);
}

function transient(ctx, source, destination, t, level, duration, offset = 0, extraNode = null) {
  const envelope = gain(ctx);
  envelope.gain.setValueAtTime(0, t);
  envelope.gain.linearRampToValueAtTime(level, t + 0.002);
  envelope.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  source.connect(envelope).connect(destination);
  source.start(t, offset);
  source.stop(t + duration + 0.004);
  source.onended = () => {
    source.disconnect();
    envelope.disconnect();
    extraNode?.disconnect();
  };
}

export class EngineAudio {
  constructor(mix = {}) {
    this.mix = {...MIX};
    this.setMix(mix);
    this.ctx = null;
    this.muted = false;
    this.prevComp = new Float32Array(4);
    this.brakeHeat = new Float32Array([0.18, 0.18, 0.14, 0.14]);
    this._cornerSlips = new Float32Array(4);
    this._cornerLoads = new Float32Array(4);
    this._cornerLocks = new Float32Array(4);
    this._cornerPreLocks = new Float32Array(4);
    this._cornerRolls = new Float32Array(4);
    this._cornerComps = new Float32Array(4);
    this._cornerTemps = new Float32Array([80, 80, 80, 80]);
    this.kerbThudAfter = new Float64Array(2);
    this.resetMotion();
  }

  setMix(changes) {
    for (const key of Object.keys(MIX)) {
      if (!Number.isFinite(changes?.[key])) continue;
      this.mix[key] = clamp(changes[key]);
      if (this.channels) target(this.channels[key].gain, this.mix[key], this.ctx.currentTime, 0.016);
    }
  }

  resetMotion() {
    this.prevGear = null;
    this.liftArmed = false;
    this.popAfter = this.blipEnd = 0;
    this.brakePopAfter = 0;
    this.kerbThudAfter[0] = 0;
    this.kerbThudAfter[1] = 0;
    this.wasDriving = false;
    this.prevTick = null;
  }

  /** Created lazily on a user gesture. The session owns suspend/resume. */
  start() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    const ctx = this.ctx = new AudioContext();
    const t = ctx.currentTime;
    this.bus = ctx.createDynamicsCompressor();
    this.bus.threshold.value = -12;
    this.bus.knee.value = 10;
    this.bus.ratio.value = 5;
    this.bus.attack.value = 0.004;
    this.bus.release.value = 0.12;
    this.master = gain(ctx);
    const ch = this.channels = {};
    for (const key of Object.keys(MIX)) ch[key] = gain(ctx, this.mix[key]);
    this.bus.connect(this.master).connect(ch.master).connect(ctx.destination);
    const vehicle = gain(ctx, 1);
    this.distanceGain = vehicle.gain;
    this.playback = gain(ctx, 1);
    vehicle.connect(this.playback).connect(this.bus);
    for (const key of ["gears","tires","road"]) ch[key].connect(vehicle);

    this.engineDuck = gain(ctx, 1);
    const pipe = filter(ctx, "highpass", 46, 0.7);
    const body = filter(ctx, "peaking", 118, 0.94);
    body.gain.value = 4;
    const drive = gain(ctx, 0.8);
    const saturate = ctx.createWaveShaper();
    saturate.curve = Float32Array.from({ length: 2049 }, (_, i) => {
      const x = i / 1024 - 1;
      return Math.tanh(1.85 * (x + 0.15 * x * x));
    });
    saturate.oversample = "2x";
    const cutoff = filter(ctx, "lowpass", 900, 0.4);
    const pipeLevel = gain(ctx, 0.15);
    pipe.connect(body).connect(drive).connect(saturate)
      .connect(cutoff).connect(pipeLevel).connect(ch.exhaust).connect(this.engineDuck);
    this.drive = drive.gain;
    this.cutoff = cutoff.frequency;
    this.pipeLevel = pipeLevel.gain;
    const runner = filter(ctx, "bandpass", 760, 0.95);
    const induction = gain(ctx);
    runner.connect(induction).connect(ch.intake).connect(this.engineDuck);
    this.induction = induction.gain;
    this.runner = runner.frequency;
    this.revTarget = 900;
    this.loadTarget = 0;
    this.brakeBus = gain(ctx, 1);
    this.brakeBus.connect(ch.tires);
    this.brakeFallbackGate = gain(ctx, 0);
    this.brakeFallbackGate.connect(ch.tires);
    const hasWorklet = !!(ctx.audioWorklet && typeof AudioWorkletNode !== "undefined");
    this.tiresFallbackGate = gain(ctx, hasWorklet ? 0 : 1);
    this.tiresFallbackGate.connect(ch.tires);
    this.roadFallbackGate = gain(ctx, hasWorklet ? 0 : 1);
    this.roadFallbackGate.connect(ch.road);
    this.ready = this.connectEngine(
      pipe, runner, this.brakeBus, this.brakeFallbackGate,
      ch.tires, ch.road, this.tiresFallbackGate, this.roadFallbackGate
    );

    // Keep the rev cut at audio rate even at low display frame rates.
    const chop = ctx.createOscillator();
    chop.frequency.value = 15;
    chop.start(t);
    const depth = gain(ctx);
    const limiter = gain(ctx, 1);
    this.engineDuck.connect(limiter).connect(vehicle);
    chop.connect(depth).connect(limiter.gain);
    this.limiter = limiter.gain;
    this.depth = depth.gain;

    this.wallRefl = reflections(ctx, limiter, vehicle);

    // Multi-harmonic straight-cut sequential gearbox whine (1x + 2x tooth mesh
    // + 0.5x diff pinion) through a resonant aluminum-casing bandpass (1.6-4.0 kHz)
    // with distinct drive vs overrun coast whine timbre.
    const gearBody = filter(ctx, "bandpass", 2200, 1.45);
    const gearLevel = gain(ctx);
    gearBody.connect(gearLevel).connect(ch.gears);

    const gear1 = ctx.createOscillator();
    gear1.type = "triangle";
    gear1.frequency.value = 260;
    gear1.start(t);
    const gear1Gain = gain(ctx, 0.85);
    gear1.connect(gear1Gain).connect(gearBody);

    const gear2 = ctx.createOscillator();
    gear2.type = "sine";
    gear2.frequency.value = 520;
    gear2.start(t);
    const gear2Gain = gain(ctx, 0.24);
    gear2.connect(gear2Gain).connect(gearBody);

    const gearPinion = ctx.createOscillator();
    gearPinion.type = "triangle";
    gearPinion.frequency.value = 130;
    gearPinion.start(t);
    const gearPinionGain = gain(ctx, 0.36);
    gearPinion.connect(gearPinionGain).connect(gearBody);

    this.gearPitch = gear1.frequency;
    this.gear2Pitch = gear2.frequency;
    this.gear2Level = gear2Gain.gain;
    this.gearPinionPitch = gearPinion.frequency;
    this.gearBodyFreq = gearBody.frequency;
    this.gearBodyQ = gearBody.Q;
    this.gearLevel = gearLevel.gain;

    const buffer = this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

    this.wind = noiseVoice(ctx, buffer, this.roadFallbackGate, 0, 560, 0.65);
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
      const lfo = ctx.createOscillator();
      lfo.frequency.value = i === 0 ? 4.3 : 5.9;
      lfo.start(t);
      const lfoDepth = gain(ctx, 0.24);
      lfo.connect(lfoDepth).connect(mod.gain);
      mod.connect(dest);
      return noiseVoice(ctx, buffer, mod, 0.37 + i * 1.26, 380 + i * 55, 0.72);
    });
    this.roadGrain = noiseVoice(ctx, buffer, this.roadFallbackGate, 0.19, 215, 0.85);
    this.gravel = noiseVoice(ctx, buffer, this.roadFallbackGate, 0.25, 320, 0.85);
    // Titanium skid-block floor-scrape resonant dual-band metallic hiss on high-speed bottom-out
    this.floorScrapeLo = noiseVoice(ctx, buffer, ch.road, 1.92, 2600, 3.4);
    this.floorScrapeHi = noiseVoice(ctx, buffer, ch.road, 2.37, 4750, 2.6);
    // Telemetry-synced fallback brake bands (gated to 0 whenever ar01-brakes AudioWorklet is live)
    this.brakes = noiseVoice(ctx, buffer, this.brakeFallbackGate, 0.44, 3720, 14);
    this.brakePad = noiseVoice(ctx, buffer, this.brakeFallbackGate, 0.58, 1280, 1.35);
    this.spray = noiseVoice(ctx, buffer, this.roadFallbackGate, 0.73, 2100, 0.58);
    this.rain = [-0.62, 0.62].map((pan, i) => {
      let dest = this.roadFallbackGate;
      if (ctx.createStereoPanner) {
        const side = ctx.createStereoPanner();
        side.pan.value = pan;
        side.connect(this.roadFallbackGate);
        dest = side;
      }
      return noiseVoice(ctx, buffer, dest, 0.11 + i * 0.53, 2150 + i * 240, 0.45);
    });
    this.roadStereo = [-0.65, 0.65].map(pan => {
      if (!ctx.createStereoPanner) return ch.road;
      const side = ctx.createStereoPanner();
      side.pan.value = pan;
      side.connect(ch.road);
      return side;
    });
    // Speed-coupled stereo FIA sawtooth kerb rumble-strip tooth flutter (fallback path)
    const kerbLfo = ctx.createOscillator();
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
      return noiseVoice(ctx, buffer, mod, 0.81 + side * 0.67, 260, 1.55);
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
    const shudderLfo = ctx.createOscillator();
    shudderLfo.frequency.value = 21;
    shudderLfo.start(t);
    this.shudderFreq = shudderLfo.frequency;
    const shudderLfo2 = ctx.createOscillator();
    shudderLfo2.frequency.value = 29;
    shudderLfo2.start(t);
    this.shudderFreq2 = shudderLfo2.frequency;

    // Shared organic FM warble & flat-spot carcass-hop LFOs for screaming locked racing slicks
    const lockFm1 = ctx.createOscillator();
    lockFm1.frequency.value = 6.4;
    lockFm1.start(t);
    const lockFm2 = ctx.createOscillator();
    lockFm2.type = "triangle";
    lockFm2.frequency.value = 14.3;
    lockFm2.start(t);
    const lockHopLfo = ctx.createOscillator();
    lockHopLfo.frequency.value = 22;
    lockHopLfo.start(t);
    this.lockHopFreq = lockHopLfo.frequency;
    const lockHopLfo2 = ctx.createOscillator();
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
    this.tires = Array.from({ length: 4 }, (_, i) => {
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
      const tear1 = noiseVoice(ctx, buffer, tearDrive, offset + 0.31, front ? 1320 : 1020, 8.8);
      const tear2 = noiseVoice(ctx, buffer, tearDrive, offset + 0.39, front ? 2280 : 1780, 7.6);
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
      const tearRip = noiseVoice(ctx, buffer, tearLP, offset + 0.43, front ? 3950 : 3200, 2.4);
      const tearHopMod = gain(ctx, 1);
      const tearHopDepth = gain(ctx, 0);
      const tearHopDepth2 = gain(ctx, 0);
      lockHopLfo.connect(tearHopDepth).connect(tearHopMod.gain);
      lockHopLfo2.connect(tearHopDepth2).connect(tearHopMod.gain);
      const tearOut = gain(ctx, 0);
      tearDrive.connect(tearShaper).connect(tearLP).connect(tearHopMod).connect(tearOut).connect(lockPan);

      // Flat-spot carcass hammer (tight vulcanized rubber slap + restrained sub-throb AM-gated by hop)
      const throbOsc = ctx.createOscillator();
      throbOsc.type = "triangle";
      throbOsc.frequency.value = front ? 56 : 48;
      throbOsc.start(t);
      const throbLP = filter(ctx, "lowpass", 135, 1.15);
      const throbSubGain = gain(ctx, 0.62);
      const throbMix = gain(ctx, 1);
      throbOsc.connect(throbLP).connect(throbSubGain).connect(throbMix);
      const throbSlap = noiseVoice(ctx, buffer, throbMix, offset + 0.51, front ? 155 : 122, 2.2);
      const throbHopMod = gain(ctx, 1);
      const throbHopDepth = gain(ctx, 0);
      lockHopLfo.connect(throbHopDepth).connect(throbHopMod.gain);
      const throbOut = gain(ctx, 0);
      throbMix.connect(throbHopMod).connect(throbOut).connect(lockPan);

      return {
        rub: noiseVoice(ctx, buffer, contactDest, offset, 650, 1.25),
        bite: noiseVoice(ctx, buffer, contactDest, offset + 0.07, front ? 1060 : 520, front ? 2.8 : 2.3),
        howl: noiseVoice(ctx, buffer, channel, offset + 0.14, 1500, 7.2),
        howl2: noiseVoice(ctx, buffer, channel, offset + 0.21, 2180, 5.8),
        bump: noiseVoice(ctx, buffer, channel, offset + 0.28, front ? 124 : 98, 1.45),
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
        rumble: 0,
      };
    });
    this.master.gain.linearRampToValueAtTime(this.muted ? 0 : MASTER, t + 0.35);
  }

  async connectEngine(pipe, intake, brakeDest, brakeFallbackGate, tiresDest, roadDest, tiresFallbackGate, roadFallbackGate) {
    const ctx = this.ctx;
    let builtFallbackEngine = false;
    let connectedBrakes = false;
    let connectedTiresRoad = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      const [engRes, brkRes, trRes] = await Promise.allSettled([
        ctx.audioWorklet.addModule(new URL("./combustion.js", import.meta.url)),
        ctx.audioWorklet.addModule(new URL("./brakes.js", import.meta.url)),
        ctx.audioWorklet.addModule(new URL("./tires-road.js", import.meta.url)),
      ]);
      if (ctx.state === "closed") return;
      if (engRes.status === "fulfilled") {
        try {
          const src = new AudioWorkletNode(ctx, "ar01-four", {
            numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [1, 1],
            parameterData: {rpm: this.revTarget, load: this.loadTarget},
          });
          src.connect(pipe, 0);
          src.connect(intake, 1);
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
          brakeFallbackGate.gain.value = 0;
          try { brakeFallbackGate.disconnect(); } catch {}
          connectedBrakes = true;
        } catch {
          /* fall through to synthesized brake loop */
        }
      }
      if (trRes.status === "fulfilled") {
        try {
          const tNode = new AudioWorkletNode(ctx, "ar01-tires-road", {
            numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2],
          });
          tNode.connect(tiresDest, 0);
          tNode.connect(roadDest, 1);
          this.tiresRoadWorklet = tNode;
          tiresFallbackGate.gain.value = 0;
          roadFallbackGate.gain.value = 0;
          try { tiresFallbackGate.disconnect(); } catch {}
          try { roadFallbackGate.disconnect(); } catch {}
          connectedTiresRoad = true;
        } catch {
          /* fall through to legacy BiquadFilter tire/road fallback */
        }
      }
    } else if (ctx.state !== "closed") {
      this.playbackRates = fallbackEngine(ctx, pipe, intake);
      builtFallbackEngine = true;
    }
    if (!connectedTiresRoad && ctx.state !== "closed") {
      target(tiresFallbackGate.gain, 1, ctx.currentTime, 0.02);
      target(roadFallbackGate.gain, 1, ctx.currentTime, 0.02);
    }
    if (!connectedBrakes && ctx.state !== "closed") {
      // Yield across a macrotask between fallbackEngine & fallbackBrakes so main-thread
      // frame pacing never stalls on headless/non-worklet audio startup.
      if (builtFallbackEngine) await new Promise((r) => setTimeout(r, 0));
      if (ctx.state === "closed") return;
      this.brakeLoop = fallbackBrakes(ctx, brakeDest);
      target(brakeFallbackGate.gain, 0.28, ctx.currentTime, 0.02);
    }
  }

  // Silence the car in a still frame, keeping the player's mute and mixer
  // settings untouched. This also avoids revving through an edit or seek.
  setStill(value) {
    if (!this.ctx || this.still === value) return;
    this.still = value;
    this.resetMotion();
    target(this.playback.gain, value ? 0 : 1, this.ctx.currentTime, 0.012);
  }

  toggleMute() {
    this.muted = !this.muted;
    this.resetMotion();
    if (this.ctx) {
      const t = this.ctx.currentTime;
      const level = this.master.gain;
      if (level.cancelAndHoldAtTime) level.cancelAndHoldAtTime(t);
      else {
        const current = level.value;
        level.cancelScheduledValues(t);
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
    return !!this.ctx && !this.muted && this.ctx.state === "running";
  }

  beep(freq, ms, type = "square", volume = 0.15) {
    if (!this.audible) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = clamp(finite(freq, 440), 35, 6000);
    transient(this.ctx, osc, this.bus, this.ctx.currentTime, clamp(finite(volume), 0, 0.3),
      clamp(finite(ms) / 1000, 0.01, 1));
  }

  burst(frequency, level, duration, q = 1, delay = 0, destination = this.bus) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuf;
    const bp = filter(ctx, "bandpass", frequency, q);
    bp.connect(destination);
    transient(ctx, source, bp, ctx.currentTime + delay, level, duration, Math.random() * 2, bp);
  }

  // The exhaust and transmission also excite the body with a brief,
  // pitched impulse. A downward sweep keeps the hit distinct from a beep.
  knock(hz, amp, seconds, destination) {
    const ctx = this.ctx;
    const source = ctx.createOscillator();
    const t = ctx.currentTime;
    source.frequency.setValueAtTime(hz, t);
    source.frequency.exponentialRampToValueAtTime(0.43 * hz, t + seconds);
    transient(ctx, source, destination, t, amp, seconds);
  }

  impact(severity) {
    if (!this.audible || !(severity > 0)) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const amp = 0.48 * clamp(severity);
    this.burst(1850, amp, 0.16, 0.72, 0, this.channels.road);
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(82, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.19);
    transient(ctx, osc, this.channels.road, t, amp * 0.8, 0.23);
  }

  // sim.gear() changes at engagement, after the physics cut. Punctuate
  // engagement with a short torque dip and two dog-ring knocks.
  shiftCut(isDownshift = false) {
    if (!this.audible) return;
    const t = this.ctx.currentTime;
    const duck = this.engineDuck.gain;
    duck.cancelScheduledValues(t);
    duck.setValueAtTime(duck.value, t);
    duck.linearRampToValueAtTime(isDownshift ? 0.48 : 0.18, t + 0.005);
    duck.linearRampToValueAtTime(1, t + (isDownshift ? 0.034 : 0.056));
    this.knock(136, isDownshift ? 0.34 : 0.47, 0.12, this.channels.gears);
    this.burst(830, 0.48, 0.064, 0.9, 0, this.channels.gears);
    this.burst(235, 0.82, 0.12, 1.3, 0.014, this.channels.gears);
    if (isDownshift) this.burst(490, 0.45, 0.095, 0.85, 0.03, this.channels.gears);
    this.popAfter = t + 0.15;
    this.blipEnd = isDownshift ? t + 0.108 : 0;
  }

  /** Observe the current frame. The audio clock is independent of sim ticks. */
  update(state, throttle, sim = null, dtMs = 16.7, idle = false, offTrack = false,
         brake = 0, camera = "chase", wetness = 0, eye = null, rate = 1, brakeHeat = null, wallProx = 0) {
    if (!this.audible) {
      this.resetMotion();
      return;
    }
    const t = this.ctx.currentTime;
    const dt = clamp(finite(dtMs, 16.7), 2, 150);
    const playbackRate = clamp(finite(rate, 1), 0.2, 2.5);
    if (idle || state.tick < this.prevTick) {
      this.resetMotion();
      this.brakeHeat[0] = this.brakeHeat[1] = 0.18;
      this.brakeHeat[2] = this.brakeHeat[3] = 0.14;
    }
    this.prevTick = state.tick;
    const cockpit = camera === "cockpit";
    const speed = idle ? 0 : clamp(finite(state.speed), 0, 130);
    const speedNorm = clamp(speed / 72, 0, 1.16);
    const moving = fade(speed, 1, 8);
    throttle = idle ? 0 : clamp(finite(throttle));
    brake = idle ? 0 : clamp(finite(brake));

    const gear = idle ? null : sim?.gear?.();
    const reported = idle ? 900 : sim?.rpm?.();
    const rpm = clamp(finite(reported, 900 + speed * 260 + throttle * 600), 900, 8500);
    const rev = clamp((rpm - 900) / 6600);
    if (gear != null && this.prevGear != null && gear !== this.prevGear && playbackRate <= 1.5) {
      this.shiftCut(gear > 0 && gear < this.prevGear);
    }
    this.prevGear = gear;

    // A trailing throttle holds exhaust energy only briefly. A sustained
    // coast must never sound like a succession of gear changes.
    if (throttle > 0.56 && rpm > 4200) this.liftArmed = true;
    if (this.liftArmed && (throttle < 0.16 || rpm < 4000)) {
      if (rpm >= 4000 && t >= this.popAfter && playbackRate <= 1.5) {
        this.knock(163, 0.34 * rev, 0.15, this.channels.exhaust);
        this.burst(330, 0.83 * rev, 0.14, 1.1, 0, this.channels.exhaust);
        if (rpm > 6000) this.burst(720, 0.42 * rev, 0.076, 0.74, 0.089, this.channels.exhaust);
        this.popAfter = t + 0.24;
      }
      this.liftArmed = false;
    }
    // Subtle stochastic hot-header overrun crackles during heavy off-throttle braking
    if (!idle && brake > 0.28 && throttle < 0.08 && rpm > 3600 && speed > 14 &&
        t >= this.brakePopAfter && t >= this.popAfter && playbackRate <= 1.5) {
      const burble = (0.14 + 0.16 * rev) * clamp(brake, 0.3, 1);
      this.burst(285 + (state.tick % 9) * 18, burble, 0.068, 1.35, 0, this.channels.exhaust);
      if (rpm > 5200 && (state.tick & 1)) {
        this.burst(620 + (state.tick % 7) * 24, burble * 0.52, 0.048, 0.95, 0.055, this.channels.exhaust);
      }
      this.brakePopAfter = t + 0.22 + ((state.tick * 37) % 100) * 0.0022;
    }

    // A trackside pass uses the instantaneous radial velocity, avoiding
    // spurious pitch changes when the TV director switches camera stations.
    let pitch = 1, distance = 1;
    if (camera === "tv" && !idle && eye && state.pos && state.linVel) {
      const dx = eye.x - state.pos[0], dy = eye.y - state.pos[1], dz = eye.z - state.pos[2];
      distance = Math.max(1, finite(Math.hypot(dx, dy, dz)));
      const v = state.linVel;
      const toward = finite((dx * v[0] + dy * v[1] + dz * v[2]) / distance);
      pitch = 343 / (343 - clamp(toward, -90, 90));
    }
    target(this.distanceGain, Math.min(1, Math.sqrt(14 / distance)), t, 0.05);
    // A short throttle blip accompanies the rev match on engagement.
    const opening = Math.max(throttle, 0.74 * clamp((this.blipEnd - t) / 0.086));
    this.revTarget = clamp(rpm * pitch * playbackRate, 600, 11500);
    this.loadTarget = opening;
    if (this.engine) {
      target(this.engine.parameters.get("rpm"), this.revTarget, t, 0.017);
      target(this.engine.parameters.get("load"), opening, t, 0.025);
    } else if (this.playbackRates) {
      for (const r of this.playbackRates) target(r, this.revTarget / 3600, t, 0.017);
    }
    const load = Math.sqrt(opening);
    const overrun = (1 - load) * fade(rpm, 2100, 5000);
    const tcam = camera === "tcam";
    target(this.drive, 0.63 + 0.53 * load + 0.1 * rev, t);
    target(this.cutoff, (1000 + 1750 * load + 1720 * rev) * (cockpit ? 0.53 : tcam ? 0.80 : 1), t);
    target(this.pipeLevel, (0.115 + 0.165 * load + 0.04 * rev - 0.04 * overrun) * (cockpit ? 0.74 : camera === "bumper" ? 0.56 : tcam ? 0.90 : 1), t);
    target(this.runner, 610 + rev * 530, t);
    target(this.induction, (cockpit ? 0.53 : tcam ? 0.50 : camera === "bumper" ? 0.48 : 0.30) * load * (0.43 + rev), t);
    // Keep limiter + depth === 1; sine-wave AM chop runs ONLY in fallback-loop mode
    // (live Combustion AudioWorklet owns cylinder-by-cylinder ignition cuts with zero double-chop).
    const cut = this.engine ? 0 : 0.43 * fade(rpm, 7420, 7500) * fade(throttle, 0.25, 0.75);
    target(this.limiter, 1 - cut, t, 0.007);
    target(this.depth, cut, t, 0.007);

    // Dynamic trackside wall / pit-wall / start-gantry metallic slap-echo reflections:
    // Fixed delay times eliminate pitch-bending warble; gains crossfade smoothly with proximity.
    if (this.wallRefl) {
      let proxL = 0, proxR = 0, proxTop = 0;
      if (typeof wallProx === "number") {
        proxL = proxR = clamp(finite(wallProx));
      } else if (wallProx && typeof wallProx === "object") {
        proxL = clamp(finite(wallProx.left));
        proxR = clamp(finite(wallProx.right));
        proxTop = clamp(finite(wallProx.overhead));
      }
      const wallGainScale = (idle || camera === "tv") ? 0 : (cockpit ? 0.68 : 1);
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
          target(tap.gain, tap.maxLevel * prox, t, 0.04);
        }
      }
    }

    const shaftHz = speed / (2 * Math.PI * 0.33);
    const nyqCap = (this.ctx.sampleRate || 44100) * 0.42;
    // Straight-cut dogbox kinematics: input-shaft tooth mesh follows engine RPM (giving
    // authentic ~25% shift pitch steps), while final-drive pinion follows wheel speed continuously.
    const teeth = 21;
    const meshHz = clamp(Math.max(40, (rpm / 60) * teeth * pitch * playbackRate), 40, nyqCap * 0.48);
    const pinionHz = clamp(Math.max(30, shaftHz * 36 * pitch * playbackRate), 30, nyqCap * 0.45);
    target(this.gearPitch, meshHz, t, 0.02);
    if (this.gear2Pitch) target(this.gear2Pitch, clamp(meshHz * 2, 80, nyqCap), t, 0.02);
    if (this.gearPinionPitch) target(this.gearPinionPitch, pinionHz, t, 0.02);
    if (this.gearBodyFreq) {
      const bodyHz = clamp(meshHz * 1.35 + 450 * overrun, 900, 3800);
      target(this.gearBodyFreq, bodyHz, t, 0.035);
      target(this.gearBodyQ, 1.35 + 0.85 * overrun, t, 0.04);
    }
    if (this.gear2Level) target(this.gear2Level, 0.22 + 0.14 * load + 0.26 * overrun, t, 0.03);
    target(this.gearLevel, moving * (0.024 + 0.032 * load + 0.040 * overrun)
      * (cockpit ? 1.05 : tcam ? 0.78 : 0.58), t);
    const wet = clamp(finite(wetness));
    if (!this.tiresRoadWorklet) {
      const monoWindTrim = 1 - 0.30 * fade(speed, 36, 74);
      target(this.wind.level, speedNorm * (0.3 + 0.7 * speedNorm) * monoWindTrim * (cockpit ? 0.24 : camera === "bumper" ? 0.55 : tcam ? 0.28 : camera === "tv" ? 0.05 : 0.32), t, 0.08);
      target(this.wind.frequency, 280 + 680 * speedNorm, t, 0.08);
      // Stereo open-cockpit helmet wind buffeting (> 130 km/h so slow coasting stays stereo-clean)
      if (this.windStereo) {
        const helmetWind = fade(speed, 36, 74) * (cockpit ? 0.14 : tcam ? 0.12 : camera === "bumper" ? 0.24 : camera === "tv" ? 0 : 0.10);
        const yawBias = clamp(finite(state.wheels?.[0]?.slipAngle) * 1.4, -0.35, 0.35);
        target(this.windStereo[0].level, helmetWind * (1 + yawBias), t, 0.06);
        target(this.windStereo[1].level, helmetWind * (1 - yawBias), t, 0.06);
        target(this.windStereo[0].frequency, 360 + 620 * speedNorm, t, 0.08);
        target(this.windStereo[1].frequency, 415 + 680 * speedNorm, t, 0.08);
      }
      // Subtle chassis-transmitted asphalt grain & braking floor-load rumble in cockpit view
      target(this.roadGrain.level, moving * speedNorm * (cockpit ? (0.036 + 0.032 * brake) : 0.012 * brake) * (offTrack ? 0.3 : 1), t, 0.05);
      target(this.roadGrain.frequency, 170 + 135 * speedNorm - 35 * brake, t, 0.05);
      const rainLevel = wet > 0.35 ? fade(wet, 0.35, 0.9) * (cockpit ? 0.028 : 0.056) : 0;
      for (let i = 0; i < this.rain.length; i++) {
        target(this.rain[i].level, rainLevel, t, 0.12);
        target(this.rain[i].frequency, (cockpit ? 980 : 2100) + i * 210 + speedNorm * (cockpit ? 300 : 450), t, 0.12);
      }
      target(this.spray.level, wet * moving * (0.04 + 0.22 * speedNorm) * (cockpit ? 0.24 : 0.78), t, 0.08);
      target(this.spray.frequency, (cockpit ? 980 + 820 * speedNorm : 1600 + 2100 * speedNorm), t, 0.08);
      target(this.gravel.level, offTrack ? 0.24 * moving * clamp(speed / 25) : 0, t);
      target(this.gravel.frequency, 190 + speed * 6.5, t);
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
    const cornerRolls = this._cornerRolls;
    const cornerTemps = this._cornerTemps;
    const threshLo = wet > 0.35 ? 0.055 : 0.075;
    const threshHi = wet > 0.35 ? 0.16 : 0.21;
    const lockLo = wet > 0.35 ? 0.18 : 0.24;
    const dtSec = dt * 0.001;
    for (let c = 0; c < 4; c++) {
      const idx = order?.[c] ?? c;
      const w = state.wheels[idx];
      const front = c < 2;
      const lat = finite(w.slipAngle) / PEAK_ANGLE;
      const sr = finite(w.slipRatio);
      const sl = Math.hypot(lat, sr / PEAK_RATIO);
      cornerSlips[c] = clamp(sl, 0, 4);
      cornerLoads[c] = clamp(finite(w.compression) / (front ? 0.046 : 0.057), 0, 1.35);
      cornerRolls[c] = clamp(1 + sr, 0, 1);
      const lk = fade(-sr, lockLo, 0.72);
      cornerLocks[c] = lk;
      cornerPreLocks[c] = fade(-sr, threshLo, threshHi) * (1 - lk);
      cornerTemps[c] = clamp(finite(sim?.tireTemp?.(idx), 80), 20, 140);
      if (brakeHeat && Number.isFinite(brakeHeat[idx])) {
        this.brakeHeat[c] = clamp(brakeHeat[idx], 0, 1);
      } else {
        const heatIn = brake * speed * cornerRolls[c] * (front ? 0.011 : 0.0065) * dtSec;
        const coolOut = this.brakeHeat[c] * (0.14 + speed * 0.0045 + wet * 0.22) * dtSec;
        this.brakeHeat[c] = clamp(this.brakeHeat[c] + heatIn - coolOut, 0.08, 1);
      }
      if (front) frontPeak = Math.max(frontPeak, sl);
      else rearPeak = Math.max(rearPeak, sl);
    }

    // Physical stereo carbon-ceramic braking synthesis (ar01-brakes AudioWorklet + loop fallback).
    const frontRoll = 0.5 * (cornerRolls[0] + cornerRolls[1]);
    const brakeSurface = (offTrack ? 0.25 : 1) * frontRoll;
    const brakeMoving = fade(speed, 0.4, 6);
    const doppler = clamp(pitch * playbackRate, 0.6, 1.5);
    const cockpitBlend = cockpit ? 1 : tcam ? 0.35 : 0;
    if (this.brakeWorklet) {
      const bp = this.brakeWorklet.parameters;
      setParam(bp, "brake", brake, t, 0.008);
      setParam(bp, "speed", speed, t, 0.016);
      setParam(bp, "rollL", cornerRolls[0], t, 0.010);
      setParam(bp, "rollR", cornerRolls[1], t, 0.010);
      setParam(bp, "loadL", cornerLoads[0], t, 0.016);
      setParam(bp, "loadR", cornerLoads[1], t, 0.016);
      setParam(bp, "heatL", this.brakeHeat[0], t, 0.04);
      setParam(bp, "heatR", this.brakeHeat[1], t, 0.04);
      setParam(bp, "preLockL", cornerPreLocks[0], t, 0.012);
      setParam(bp, "preLockR", cornerPreLocks[1], t, 0.012);
      setParam(bp, "wetness", wet, t, 0.06);
      setParam(bp, "surface", offTrack ? 0.25 : 1, t, 0.02);
      setParam(bp, "cockpit", cockpitBlend, t, 0.03);
      setParam(bp, "doppler", doppler, t, 0.02);
    } else {
      if (this.brakeLoop) {
        target(this.brakeLoop.rate, clamp((0.86 + speed / 220) * pitch * playbackRate, 0.72, 1.32), t, 0.02);
        target(this.brakeLoop.cutoff, cockpit ? 3600 : 11200, t, 0.03);
        target(this.brakeLoop.level, 0.95 * brakeMoving * Math.pow(brake, 0.78) * brakeSurface, t, 0.015);
      }
      // Telemetry-coupled fallback brake voices (skipped when ar01-brakes worklet is live!)
      const frontHeat = 0.5 * (this.brakeHeat[0] + this.brakeHeat[1]);
      target(this.brakes.level, 0.088 * brakeMoving * brake * (0.45 + 0.55 * fade(brake, 0.12, 0.8)) * brakeSurface, t, 0.017);
      target(this.brakes.frequency, (3680 + brake * 95 - frontHeat * 110) * clamp(pitch * playbackRate, 0.6, 1.5), t);
      target(this.brakePad.level, 0.072 * brakeMoving * fade(brake, 0.03, 0.55) * (0.55 + 0.45 * speedNorm) * brakeSurface, t, 0.016);
      target(this.brakePad.frequency, 920 + speed * 12 + brake * 320, t);
    }

    // Speed-coupled organic dual-LFO threshold shudder & locked-slick carcass hop frequencies (fallback only)
    if (!this.tiresRoadWorklet) {
      const shHz = clamp(15.5 + speed * 0.24, 14, 33);
      if (this.shudderFreq) target(this.shudderFreq, shHz, t, 0.03);
      if (this.shudderFreq2) target(this.shudderFreq2, shHz * 1.37, t, 0.03);
      const hopHz = clamp(19 + speed * 0.36, 16, 44);
      if (this.lockHopFreq) target(this.lockHopFreq, hopHz, t, 0.025);
      if (this.lockHopFreq2) target(this.lockHopFreq2, hopHz * 1.43, t, 0.025);
    }

    const understeerBias = fade(frontPeak - rearPeak, 0.08, 0.45);
    const oversteerBias = fade(rearPeak - frontPeak, 0.08, 0.45);
    let maxComp = 0;
    for (let corner = 0; corner < 4; corner++) {
      const index = order?.[corner] ?? corner;
      const wheel = state.wheels[index];
      const voice = this.tires[corner];
      const front = corner < 2;
      const comp = finite(wheel.compression);
      this._cornerComps[corner] = comp;
      if (comp > maxComp) maxComp = comp;
      const load = cornerLoads[corner];
      const compRate = this.wasDriving ? Math.abs(comp - this.prevComp[index]) * 1000 / dt : 0;
      this.prevComp[index] = comp;
      const tooth = this.wasDriving ? fade(compRate, 0.22, 1.35) : 0;
      voice.rumble = this.wasDriving
        ? Math.max(voice.rumble * Math.exp(-dt / 52), tooth) : 0;

      if (!this.tiresRoadWorklet) {
        const slipRatio = finite(wheel.slipRatio);
        const slip = cornerSlips[corner];
        const lock = fade(-slipRatio, lockLo, 0.72);
        const preLock = cornerPreLocks[corner];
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
        target(voice.bite.level, grip * Math.max(biteEnv, front ? 0.72 * preLock : 0) * (front ? 0.155 : 0.135) * axleEmphasis * (1 - 0.42 * wet * (1 - 0.4 * preLock)), t, 0.016);
        target(voice.bite.frequency, (front ? 1020 + 260 * scrub + 160 * understeerBias - 260 * preLock : 495 + 190 * scrub - 75 * oversteerBias) + speed * 2.5, t);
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
          target(lt.tearRip.frequency, (front ? 3950 : 3200) + speed * 10, t, 0.016);
          target(lt.tearRip.level, lock > 0.01 ? 0.36 * tearSpeed * (1 - 0.25 * cockpit) : 0, t, 0.014);
          target(lt.fm1, lock * 68, t, 0.018);
          target(lt.fm2, lock * 95, t, 0.018);
          target(lt.hop1, lock * 0.24, t, 0.016);
          target(lt.hop2, lock * 0.13, t, 0.016);
          target(lt.cutoff, cockpit ? 5600 : 7400, t, 0.03);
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
    // Speed-coupled stereo kerb rumble-strip tooth flutter (0.34 m FIA tooth pitch)
    // Weighted by left/right wheel compression asymmetry so symmetrical tarmac crests
    // trigger voice.bump without fake kerb buzz.
    const compAsym = Math.abs((this._cornerComps[0] + this._cornerComps[2]) - (this._cornerComps[1] + this._cornerComps[3]));
    const asymWeight = fade(compAsym, 0.008, 0.032);
    const leftRumble = Math.max(this.tires[0].rumble, this.tires[2].rumble);
    const rightRumble = Math.max(this.tires[1].rumble, this.tires[3].rumble);
    if (!this.tiresRoadWorklet && this.kerbToothFreq && this.kerbFlutter) {
      target(this.kerbToothFreq, clamp(speed / 0.34, 14, 145), t, 0.02);
      const kerbGate = moving * fade(speed, 7, 20) * (offTrack ? 0.2 : 1) * (cockpit ? 0.14 : 0.09) * asymWeight;
      const kerbHz = clamp(210 + speed * 5.2, 180, 720);
      target(this.kerbFlutter[0].frequency, kerbHz, t, 0.015);
      target(this.kerbFlutter[1].frequency, kerbHz * 1.04, t, 0.015);
      target(this.kerbFlutter[0].level, leftRumble > 0.08 ? kerbGate * leftRumble : 0, t, 0.012);
      target(this.kerbFlutter[1].level, rightRumble > 0.08 ? kerbGate * rightRumble : 0, t, 0.012);
    }
    // Drive sample-accurate stereo physical tires & road surface AudioWorklet (ar01-tires-road)
    if (this.tiresRoadWorklet) {
      const tp = this.tiresRoadWorklet.parameters;
      const kerbLVal = leftRumble > 0.08 ? clamp(leftRumble * asymWeight * (offTrack ? 0.2 : 1), 0, 1) : 0;
      const kerbRVal = rightRumble > 0.08 ? clamp(rightRumble * asymWeight * (offTrack ? 0.2 : 1), 0, 1) : 0;
      const bumpLVal = clamp(leftRumble * (1 - asymWeight * 0.7), 0, 1);
      const bumpRVal = clamp(rightRumble * (1 - asymWeight * 0.7), 0, 1);
      const camWind = cockpit ? 0.78 : camera === "bumper" ? 1.55 : tcam ? 0.90 : camera === "tv" ? 0.18 : 1.0;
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
      setParam(tp, "preLockFL", cornerPreLocks[0], t, 0.012);
      setParam(tp, "preLockFR", cornerPreLocks[1], t, 0.012);
      setParam(tp, "tempF", 0.5 * (cornerTemps[0] + cornerTemps[1]), t, 0.08);
      setParam(tp, "tempR", 0.5 * (cornerTemps[2] + cornerTemps[3]), t, 0.08);
      setParam(tp, "kerbL", kerbLVal, t, 0.012);
      setParam(tp, "kerbR", kerbRVal, t, 0.012);
      setParam(tp, "bumpL", bumpLVal, t, 0.016);
      setParam(tp, "bumpR", bumpRVal, t, 0.016);
      setParam(tp, "offTrack", offTrack ? 1 : 0, t, 0.025);
      setParam(tp, "wetness", wet, t, 0.06);
      setParam(tp, "brake", brake, t, 0.014);
      setParam(tp, "cockpit", cockpit ? 1 : tcam ? 0.45 : 0, t, 0.03);
      setParam(tp, "camWind", camWind, t, 0.04);
      setParam(tp, "yaw", yawVal, t, 0.04);
      setParam(tp, "doppler", doppler, t, 0.02);
    }
    // Titanium skid-block floor-scrape synced with high-speed bottom-out sparks
    if (this.floorScrapeLo && this.floorScrapeHi) {
      const scrapeEnv = !idle && !offTrack ? fade(maxComp, 0.098, 0.130) * fade(speed, 40, 60) : 0;
      target(this.floorScrapeLo.frequency, clamp(2450 + speed * 14, 2400, 4200), t, 0.014);
      target(this.floorScrapeLo.level, 0.095 * scrapeEnv * (cockpit ? 0.85 : 1), t, 0.012);
      target(this.floorScrapeHi.frequency, clamp(4300 + speed * 22, 4200, 7400), t, 0.014);
      target(this.floorScrapeHi.level, 0.068 * scrapeEnv * (cockpit ? 0.72 : 1), t, 0.012);
    }
    this.wasDriving = !idle;
  }
}
