import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineAudio, MIX } from "../public/js/audio.js";
import { Combustion } from "../public/js/combustion.js";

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
    playbackRate: new Param(),
  };
}

class SilentContext {
  currentTime = 1;
  sampleRate = 44100;
  state = "running";
  destination = node();
  createBuffer = (_, n) => ({ getChannelData: () => new Float32Array(n) });
  createBufferSource = node;
  createGain = node;
  createWaveShaper = node;
  createBiquadFilter = node;
  createOscillator = node;
  createStereoPanner = node;
  createDynamicsCompressor = () => ({
    ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
  });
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
    expect(sound.playbackRates).toHaveLength(2);
    for (const rate of sound.playbackRates) expect(rate.value).toBeCloseTo(6000 / 3600);
    const pipe = sound.pipeLevel.value, induction = sound.induction.value;
    sound.update(state, 1, sim, 16, false, false, 0, "cockpit");
    expect(sound.pipeLevel.value).toBeLessThan(pipe);
    expect(sound.induction.value).toBeGreaterThan(induction);
    sound.update(state, 0, sim, 16, false, false, .75);
    expect(sound.induction.value).toBe(0);
    expect(sound.brakes.level.value).toBeGreaterThan(0);
  });

  it("keeps pressure and runner state continuous across render quanta at multiple sample rates", () => {
    for (const rate of [32000,44100,48000,96000]) {
      const n = rate / 2;
      const pipe = new Float32Array(n), intake = new Float32Array(n);
      const a = new Float32Array(n), b = new Float32Array(n);
      const rpm = Float32Array.from(pipe, (_, i) => 900 + i * 6700 / n);
      const load = Float32Array.from(pipe, (_, i) => 1 - i / n);
      new Combustion(rate).render(pipe, intake, rpm, load);
      const block = new Combustion(rate);
      for (let i = 0; i < n; i += 128) {
        block.render(a.subarray(i,i+128), b.subarray(i,i+128), rpm.subarray(i,i+128), load.subarray(i,i+128));
      }
      expect(a.every((x,i) => x === pipe[i] && Math.abs(x) < 10)).toBe(true);
      expect(b.every((x,i) => x === intake[i] && Math.abs(x) < 10)).toBe(true);
      expect(a.some(x => x > 0.3)).toBe(true);
      expect(b.some(x => x > 0.3)).toBe(true);
    }
  });

  it("follows a passing car only in TV view and restores the mix after a camera change", () => {
    state.pos = [0,0,0];
    state.linVel = [40,0,0];
    const pass = (x, mode) => sound.update(state, .8, sim, 16, false, false, 0, mode, 1, {x,y:2,z:0});
    pass(50,"tv");
    expect(sound.revTarget).toBeGreaterThan(6000);
    expect(sound.distanceGain.value).toBeLessThan(1);
    expect(sound.spray.level.value).toBeGreaterThan(0);
    pass(-50,"tv");
    expect(sound.revTarget).toBeLessThan(6000);
    pass(20,"chase");
    expect(sound.revTarget).toBe(6000);
    expect(sound.distanceGain.value).toBe(1);
  });

  it("bounds stored mix values and keeps tire, exhaust and master controls independent", () => {
    sound.setMix({master:Infinity, exhaust:-.2, tires:1.5, gears:0});
    expect(sound.mix.master).toBe(MIX.master);
    expect(sound.channels.exhaust.gain.value).toBe(0);
    expect(sound.channels.tires.gain.value).toBe(1);
    expect(sound.channels.gears.gain.value).toBe(0);
    sound.setMix(MIX);
    expect(sound.mix).toEqual(MIX);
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

  it("silences a paused replay and resumes a new gear without a false engagement", () => {
    const shift = vi.spyOn(sound, "shiftCut");
    sound.update(state,1,sim);
    sound.setStill(true);
    expect(sound.playback.gain.value).toBe(0);
    gear = 2;
    sound.setStill(false);
    sound.update(state,0,sim);
    expect(shift).not.toHaveBeenCalled();
    expect(sound.muted).toBe(false);
    expect(sound.playback.gain.value).toBe(1);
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

  it("drives audio-rate front threshold shudder, drops disc squeal on lockup, and pans kerb knocks L/R independently", () => {
    // Threshold braking at -0.14 dry slip: front LFO shudder active, disc still rolling so brake squeal present
    state.wheels[1].slipRatio = -0.14; // driver FL (pos[0] > 0 -> index 1 when slots are right-first)
    sound.update(state, 0, sim, 16, false, false, 0.8);
    expect(sound.tires[0].shudder.value).toBeGreaterThan(0.05);
    expect(sound.tires[1].shudder.value).toBe(0);
    expect(sound.brakes.level.value).toBeGreaterThan(0.02);

    // Full front lockup: rolling-gated disc squeal & pad scrape drop to 0 while earlier lockup rasp surges
    state.wheels[0].slipRatio = -1.0;
    state.wheels[1].slipRatio = -1.0;
    sound.update(state, 0, sim, 16, false, false, 0.9);
    expect(sound.brakes.level.value).toBe(0);
    expect(sound.brakePad.level.value).toBe(0);
    expect(sound.tires[0].shudder.value).toBe(0);

    // Independent stereo left/right kerb knocks in the same frame
    state.wheels[0].slipRatio = 0;
    state.wheels[1].slipRatio = 0;
    const knockSpy = vi.spyOn(sound, "knock");
    sound.update(state, 1, sim, 16);
    state.wheels[0].compression += 0.04; // driver FR (side 1)
    state.wheels[1].compression += 0.04; // driver FL (side 0)
    sound.update(state, 1, sim, 16);
    expect(knockSpy).toHaveBeenCalledTimes(2);
    expect(knockSpy.mock.calls[0][3]).toBe(sound.roadStereo[0]);
    expect(knockSpy.mock.calls[1][3]).toBe(sound.roadStereo[1]);
    expect(sound.roadStereo[0].pan.value).toBeCloseTo(-0.65, 5);
    expect(sound.roadStereo[1].pan.value).toBeCloseTo(0.65, 5);

    // Graceful fallback when AudioContext lacks createStereoPanner
    vi.stubGlobal("AudioContext", class extends SilentContext { createStereoPanner = undefined; });
    const mono = new EngineAudio();
    mono.start();
    expect(mono.roadStereo).toEqual([mono.channels.road, mono.channels.road]);
    expect(() => mono.update(state, 0, sim, 16, false, false, 0.5)).not.toThrow();
  });
});
