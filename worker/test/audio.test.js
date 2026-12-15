import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineAudio } from "../public/js/audio.js";

// Silent Web Audio graph. Retain parameter targets and reject invalid automation
// values. No audio device, live WebGL context or browser permission needed.
class Param {
  value = 0;
  cancelScheduledValues() {}
  setValueAtTime(value) {
    expect(Number.isFinite(value)).toBe(true);
    this.value = value;
  }
  setTargetAtTime(v) { this.setValueAtTime(v); }
  linearRampToValueAtTime(v) { this.setValueAtTime(v); }
  exponentialRampToValueAtTime(v) { this.setValueAtTime(v); }
}

function node() {
  return {
    connect: target => target, disconnect() {}, start() {}, stop() {},
    frequency: new Param(), gain: new Param(), Q: new Param(), pan: new Param(),
    detune: new Param(), setPeriodicWave() {},
  };
}

class SilentContext {
  currentTime = 1;
  sampleRate = 44100;
  state = "running";
  destination = node();
  createBuffer = () => ({ getChannelData: () => new Float32Array(16) });
  createBufferSource = node;
  createGain = node;
  createWaveShaper = node;
  createBiquadFilter = node;
  createOscillator = node;
  createStereoPanner = node;
  createDynamicsCompressor = () => ({
    ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
  });
  createPeriodicWave = vi.fn(() => ({}));
  resume = vi.fn(async () => { this.state = "running"; });
}

let sound, state, sim, gear;
beforeEach(() => {
  vi.stubGlobal("AudioContext", SilentContext);
  sound = new EngineAudio();
  sound.start();
  gear = 3;
  sim = { rpm: () => 6000, gear: () => gear, tireTemp: () => 80 };
  state = {
    tick: 200, speed: 30, quat: [0,0,0,1],
    wheels: [-.84,.84,-.84,.84].map(x => ({
      pos: [x,0,0], compression: .05, slipAngle: 0, slipRatio: 0,
    })),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AR-01 sound", () => {
  it("locks the intake to the same four-pulse cycle and changes the load and cockpit balance", () => {
    sound.update(state, 1, sim);
    expect(sound.pipePitch.value).toBe(50);
    expect(sound.intakePitch.value).toBe(sound.pipePitch.value);
    const [real, imag] = sound.ctx.createPeriodicWave.mock.calls[0];
    const harmonic = i => Math.hypot(real[i], imag[i]);
    expect(harmonic(4)).toBeGreaterThan(harmonic(1));
    const pipe = sound.pipeLevel.value, induction = sound.induction.value;
    sound.update(state, 1, sim, 16, false, false, 0, "cockpit");
    expect(sound.pipeLevel.value).toBeLessThan(pipe);
    expect(sound.induction.value).toBeGreaterThan(induction);
    sound.update(state, 0, sim, 16, false, false, .75);
    expect(sound.induction.value).toBe(0);
    expect(sound.brakes.level.value).toBeGreaterThan(0);
  });

  it("routes one locked tire to the driver's side and drops its scrub when unloaded", () => {
    state.wheels[1].slipRatio = -1;
    sound.update(state, 0, sim);
    const [left, right] = sound.tires;
    expect(left.howl.level.value).toBeGreaterThan(0);
    expect(right.howl.level.value).toBe(0);
    expect(left.rub.frequency.value).toBeLessThan(right.rub.frequency.value);
    state.wheels[1].compression = 0;
    sound.update(state, 0, sim);
    expect(left.rub.level.value).toBe(0);
    expect(left.howl.level.value).toBe(0);
  });

  it("tracks kerb travel and the off-track bed without a false thump on reset", () => {
    sound.update(state, 1, sim);
    const bump = sound.tires[2].bump.level;
    expect(bump.value).toBe(0);
    state.wheels[3].compression += .04;
    sound.update(state, 1, sim, 16, false, true);
    expect(bump.value).toBeGreaterThan(0);
    expect(sound.gravel.level.value).toBeGreaterThan(0);
    state.tick = 1;
    state.wheels[3].compression = .05;
    sound.update(state, 1, sim);
    expect(bump.value).toBe(0);
    expect(sound.gravel.level.value).toBe(0);
  });

  it("triggers one shift per engagement and a finite overrun on a progressive lift", () => {
    const shift = vi.spyOn(sound, "shiftCut");
    const burst = vi.spyOn(sound, "burst");
    for (const pedal of [1,.4,.2,.08,0,0]) sound.update(state, pedal, sim);
    expect(burst).toHaveBeenCalledTimes(1);
    gear = 2;
    sound.update(state, 0, sim);
    sound.update(state, 0, sim);
    expect(shift).toHaveBeenCalledExactlyOnceWith(true);
    gear = 3;
    sound.update(state, 1, sim);
    expect(shift).toHaveBeenLastCalledWith(false);
  });

  it("never queues stale events while suspended or muted", () => {
    sound.update(state, 1, sim);
    const burst = vi.spyOn(sound, "burst");
    const ctx = sound.ctx;
    ctx.state = "suspended";
    gear = 2;
    sound.update(state, 0, sim);
    sound.impact(1);
    sound.start();
    expect(ctx.resume).toHaveBeenCalledOnce();
    expect(sound.toggleMute()).toBe(true);
    expect(sound.master.gain.value).toBe(0);
    sound.update(state, 1, sim);
    sound.shiftCut();
    gear = 1;
    expect(sound.toggleMute()).toBe(false);
    sound.update(state, 0, sim);
    expect(burst).not.toHaveBeenCalled();
    expect(sound.ctx).toBe(ctx);
  });

  it("keeps limiter modulation bounded and recovers from corrupt telemetry", () => {
    sound.update(state, 1, {rpm: () => 7500});
    expect(sound.depth.value).toBeGreaterThan(0);
    expect(sound.limiter.value + sound.depth.value).toBeCloseTo(1);
    state.wheels[1].slipRatio = Infinity;
    state.wheels[2].compression = NaN;
    state.speed = NaN;
    sound.update(state, NaN, {rpm: () => NaN, tireTemp: () => NaN}, NaN);
    expect(sound.depth.value).toBe(0);
    expect(sound.wind.level.value).toBe(0);
  });
});
