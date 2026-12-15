// The AR-01's sound is synthesized entirely from the live drivetrain and hubs.
// No samples, network, worklet or feedback into the physics loop.
import { driverWheelIndices } from "./telemetry.js";

const MASTER = 0.56;
const PEAK_ANGLE = 0.116;
const PEAK_RATIO = 0.10;
const GEAR_RATIOS = [9.8, 9.8, 7.9, 6.06, 4.77, 3.75, 2.95];
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(v, hi));
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
function fade(x, low, high) {
  const a = clamp((x - low) / (high - low));
  return a * a * (3 - 2 * a);
}

// One full four-stroke cycle. Four slightly different pressure pulses fire in
// two revolutions. Their harmonics stay phase-locked during fast RPM changes.
// The intake runners have a different pulse width and resonance from the pipe.
function combustionWave(ctx, intake) {
  const real = new Float32Array(129), imag = new Float32Array(129);
  const pulses = intake ? [0.91, 1, 0.81, 0.96] : [1, 0.84, 0.96, 0.87];
  for (let n = 1; n < real.length; n++) {
    const amplitude = 1 / (1 + (n / (intake ? 24 : 12)) ** 1.5);
    for (let c = 0; c < pulses.length; c++) {
      const phase = n * (c * Math.PI / 2 + (intake ? 0.14 : 0)) + Math.atan(n / 7);
      real[n] += pulses[c] * amplitude * Math.cos(phase);
      imag[n] += pulses[c] * amplitude * Math.sin(phase);
    }
  }
  return ctx.createPeriodicWave(real, imag);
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

function oscillator(ctx, type, hz, start) {
  const node = ctx.createOscillator();
  if (typeof type === "string") node.type = type;
  else node.setPeriodicWave(type);
  node.frequency.value = hz;
  node.start(start);
  return node;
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
  param.setTargetAtTime(value, now, time);
}

function transient(ctx, source, destination, t, level, duration, offset = 0) {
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
  };
}

export class EngineAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.prevComp = new Float32Array(4);
    this.resetMotion();
  }

  resetMotion() {
    this.prevGear = null;
    this.liftArmed = false;
    this.popAfter = 0;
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
    this.bus.connect(this.master).connect(ctx.destination);

    // Shared engine envelope so ignition cuts also affect resonant induction.
    this.engineDuck = gain(ctx, 1);
    const pipe = oscillator(ctx, combustionWave(ctx, false), 7.5, t);
    const intake = oscillator(ctx, combustionWave(ctx, true), 7.5, t);
    this.pipePitch = pipe.frequency;
    this.intakePitch = intake.frequency;

    const drive = gain(ctx, 0.65);
    const saturate = ctx.createWaveShaper();
    saturate.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return Math.tanh(2.6 * (x + 0.085 * x * x));
    });
    saturate.oversample = "2x";
    const highpass = filter(ctx, "highpass", 39, 0.7);
    const pipeBody = filter(ctx, "peaking", 218, 1.6);
    pipeBody.gain.value = 4.5;
    const cutoff = filter(ctx, "lowpass", 520, 0.8);
    const pipeLevel = gain(ctx, 0.05);
    pipe.connect(drive).connect(saturate).connect(highpass).connect(pipeBody)
      .connect(cutoff).connect(pipeLevel).connect(this.engineDuck);
    this.drive = drive.gain;
    this.cutoff = cutoff.frequency;
    this.pipeLevel = pipeLevel.gain;
    const runner = filter(ctx, "bandpass", 1250, 1.2);
    const induction = gain(ctx);
    intake.connect(runner).connect(induction).connect(this.engineDuck);
    this.induction = induction.gain;
    this.runner = runner.frequency;

    // Audio-rate pulse modulation avoids limiter stutter aliasing at low FPS.
    const chop = oscillator(ctx, "sine", 15, t);
    const depth = gain(ctx);
    const limiter = gain(ctx, 1);
    this.engineDuck.connect(limiter).connect(this.bus);
    chop.connect(depth).connect(limiter.gain);
    this.limiter = limiter.gain;
    this.depth = depth.gain;

    const gear = oscillator(ctx, "triangle", 260, t);
    const gearLevel = gain(ctx);
    gear.connect(gearLevel).connect(this.bus);
    this.gearPitch = gear.frequency;
    this.gearLevel = gearLevel.gain;

    const buffer = this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

    // Common, gentle crank-speed variation breaks up a sustained synthetic
    // drone without detuning the intake from the exhaust.
    const flutter = ctx.createBufferSource();
    flutter.buffer = buffer;
    flutter.loop = true;
    const drift = gain(ctx, 175);
    flutter.connect(filter(ctx, "lowpass", 38, 0.7)).connect(drift);
    drift.connect(pipe.detune);
    drift.connect(intake.detune);
    flutter.start();

    this.wind = noiseVoice(ctx, buffer, this.bus, 0, 560, 0.65);
    this.gravel = noiseVoice(ctx, buffer, this.bus, 0.25, 320, 0.85);
    this.brakes = noiseVoice(ctx, buffer, this.bus, 0.44, 3200, 6.5);
    this.breath = noiseVoice(ctx, buffer, this.engineDuck, 0.73, 1500, 1.1);
    const stereo = [-0.69, 0.69].map(pan => {
      if (!ctx.createStereoPanner) return this.bus;
      const side = ctx.createStereoPanner();
      side.pan.value = pan;
      side.connect(this.bus);
      return side;
    });
    // Voice order is always driver-relative FL, FR, RL, RR.
    this.tires = Array.from({ length: 4 }, (_, i) => {
      const channel = stereo[i % 2];
      const offset = 1 + i * 0.47;
      return {
        rub: noiseVoice(ctx, buffer, channel, offset, 650, 1.3),
        howl: noiseVoice(ctx, buffer, channel, offset + 0.14, 1500, 13),
        bump: noiseVoice(ctx, buffer, channel, offset + 0.28, 145, 1.1),
        rumble: 0,
      };
    });
    this.master.gain.linearRampToValueAtTime(this.muted ? 0 : MASTER, t + 0.35);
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

  burst(frequency, level, duration, q = 1, delay = 0) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuf;
    const bp = filter(ctx, "bandpass", frequency, q);
    bp.connect(this.bus);
    transient(ctx, source, bp, ctx.currentTime + delay, level, duration, Math.random() * 2);
  }

  impact(severity) {
    if (!this.audible || !(severity > 0)) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const amp = 0.48 * clamp(severity);
    this.burst(1850, amp, 0.16, 0.72);
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(82, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.19);
    transient(ctx, osc, this.bus, t, amp * 0.8, 0.23);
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
    this.burst(830, 0.25, 0.042);
    this.burst(235, 0.35, 0.08, 1.3, 0.014);
    if (isDownshift) this.burst(490, 0.23, 0.095, 0.85, 0.03);
    this.popAfter = t + 0.15;
  }

  /** Observe the current frame. The audio clock is independent of sim ticks. */
  update(state, throttle, sim = null, dtMs = 16.7, idle = false, offTrack = false,
         brake = 0, camera = "chase") {
    if (!this.audible) {
      this.resetMotion();
      return;
    }
    const t = this.ctx.currentTime;
    const dt = clamp(finite(dtMs, 16.7), 2, 150);
    if (idle || state.tick < this.prevTick) this.resetMotion();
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
    if (gear != null && this.prevGear != null && gear !== this.prevGear) {
      this.shiftCut(gear > 0 && gear < this.prevGear);
    }
    this.prevGear = gear;

    // A trailing throttle holds exhaust energy only briefly. A sustained
    // coast must never sound like a succession of gear changes.
    if (throttle > 0.56 && rpm > 4200) this.liftArmed = true;
    if (this.liftArmed && (throttle < 0.16 || rpm < 4000)) {
      if (rpm >= 4000 && t >= this.popAfter) {
        this.burst(330, 0.19 * rev, 0.09, 1.4);
        if (rpm > 6000) this.burst(720, 0.10 * rev, 0.05, 1.2, 0.074);
        this.popAfter = t + 0.24;
      }
      this.liftArmed = false;
    }

    // Retain a small idle lope near the clutch floor. Both branches use
    // exactly the same frequency and smoothing to retain firing phase.
    const lope = 1 + 0.018 * (1 - fade(rpm, 900, 1650)) * Math.sin(t * 14);
    const cycle = rpm * lope / 120;
    target(this.pipePitch, cycle, t, 0.012);
    target(this.intakePitch, cycle, t, 0.012);
    target(this.drive, 0.65 + 1.5 * throttle + 0.45 * rev, t);
    target(this.cutoff, (520 + 1900 * throttle + 1650 * rev) * (cockpit ? 0.72 : 1), t);
    target(this.pipeLevel, (0.045 + 0.073 * throttle + 0.040 * rev) * (cockpit ? 0.81 : 1), t);
    target(this.runner, 780 + rev * 1400, t);
    target(this.induction, (cockpit ? 0.40 : 0.22) * throttle * (0.23 + rev), t);
    target(this.breath.level, throttle * (0.025 + 0.055 * rev), t);
    const cut = 0.43 * fade(rpm, 7420, 7500) * fade(throttle, 0.25, 0.75);
    target(this.limiter, 1 - cut, t, 0.007);
    target(this.depth, cut, t, 0.007);

    const ratio = GEAR_RATIOS[gear] ?? 9.8;
    const shaftHz = speed / (2 * Math.PI * 0.33);
    target(this.gearPitch, 160 + shaftHz * 17 * Math.sqrt(ratio), t, 0.02);
    target(this.gearLevel, moving * (0.008 + 0.015 * Math.abs(2 * throttle - 1))
      * (cockpit ? 1.25 : 0.78), t);
    target(this.wind.level, speedNorm * speedNorm * (cockpit ? 0.12 : 0.16), t, 0.08);
    target(this.wind.frequency, 280 + 680 * speedNorm, t, 0.08);
    target(this.gravel.level, offTrack ? 0.24 * moving * clamp(speed / 25) : 0, t);
    target(this.gravel.frequency, 190 + speed * 6.5, t);
    target(this.brakes.level, 0.06 * moving * brake * (offTrack ? 0.25 : 1), t, 0.017);
    target(this.brakes.frequency, 2400 + speed * 21, t);

    // Separate loaded tires by side and axle. A locked tire makes a deeper
    // rasp than a lateral slide. A corner in the air contributes no scrub.
    const order = state.quat && state.wheels[0]?.pos && state.wheels[1]?.pos
      ? driverWheelIndices(state) : null;
    for (let corner = 0; corner < 4; corner++) {
      const index = order?.[corner] ?? corner;
      const wheel = state.wheels[index];
      const voice = this.tires[corner];
      const front = corner < 2;
      const comp = finite(wheel.compression);
      const load = clamp(comp / (front ? 0.046 : 0.057), 0, 1.35);
      const lateral = finite(wheel.slipAngle) / PEAK_ANGLE;
      const ratio = finite(wheel.slipRatio);
      const slip = Math.hypot(lateral, ratio / PEAK_RATIO);
      const lock = fade(-ratio, 0.42, 0.98);
      const temp = finite(sim?.tireTemp?.(index), 80);
      const grip = moving * load * (offTrack ? 0.28 : 1);
      const scrub = fade(slip, 0.45, 1.18);
      target(voice.rub.level, grip * (0.024 * speedNorm + scrub * (0.17 + 0.13 * lock)), t, 0.022);
      target(voice.rub.frequency, (front ? 810 : 615) + 210 * scrub - 350 * lock + speed * 3, t);
      const pitch = (front ? 1570 : 1080) * clamp(1 - (temp - 80) * 0.003, 0.85, 1.12);
      target(voice.howl.frequency, pitch * (1 + 0.18 * scrub - 0.31 * lock), t);
      target(voice.howl.level, 0.205 * grip * fade(slip, 0.85, 1.5), t, 0.025);

      const compRate = this.wasDriving ? Math.abs(comp - this.prevComp[index]) * 1000 / dt : 0;
      this.prevComp[index] = comp;
      voice.rumble = this.wasDriving
        ? Math.max(voice.rumble * Math.exp(-dt / 65), fade(compRate, 0.32, 1.7)) : 0;
      target(voice.bump.level, moving * voice.rumble * 0.31, t, 0.012);
    }
    this.wasDriving = !idle;
  }
}
