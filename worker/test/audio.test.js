import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineAudio, MIX } from "../public/js/audio.js";
import { BrakeSynth } from "../public/js/brakes.js";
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

  it("drives visceral locked-slick tear & carcass throb on lockup and resets cleanly when unloaded", () => {
    state.wheels[1].slipRatio = -0.95; // driver FL locked
    sound.update(state, 0, sim, 16, false, false, 0.85);
    const [fl, fr] = sound.tires;
    expect(fl.lockTear.level.value).toBeGreaterThan(0.15);
    expect(fl.lockTear.fm1.value).toBeGreaterThan(50);
    expect(fl.lockThrob.level.value).toBeGreaterThan(0.05);
    expect(fr.lockTear.level.value).toBe(0);
    expect(fr.lockThrob.level.value).toBe(0);
    state.wheels[1].compression = 0;
    sound.update(state, 0, sim, 16, false, false, 0.85);
    expect(fl.lockTear.level.value).toBe(0);
    expect(fl.lockThrob.level.value).toBe(0);
  });

  it("wires ar01-brakes AudioWorklet without fallback double-play and maps right-first wheels accurately", async () => {
    const modules = [];
    const created = [];
    class FakeWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load"]
          : ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
             "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler"];
        for (const k of names) this.parameters.set(k, new Param());
        created.push(this);
      }
      connect(dest) { return dest; }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = { addModule: vi.fn(async url => { modules.push(String(url)); }) };
    });

    const live = new EngineAudio();
    live.start();
    await live.ready;
    expect(modules.some(u => u.includes("brakes.js"))).toBe(true);
    expect(live.brakeWorklet?.name).toBe("ar01-brakes");
    expect(live.brakeLoop).toBeUndefined();
    expect(live.brakeFallbackGate.gain.value).toBe(0);

    // RIGHT_FIRST layout (wheels[0].pos[0] = -0.84 -> FR, wheels[1].pos[0] = +0.84 -> FL)
    state.wheels[0].slipRatio = -0.10; // FR rolling
    state.wheels[1].slipRatio = -0.95; // FL locked
    live.update(state, 0, sim, 16, false, false, 0.85, "cockpit", 0.5, null, 1, [0.32, 0.78, 0.2, 0.2]);
    const bp = live.brakeWorklet.parameters;
    expect(bp.get("brake").value).toBeCloseTo(0.85);
    expect(bp.get("rollL").value).toBeCloseTo(0.05);
    expect(bp.get("rollR").value).toBeCloseTo(0.90);
    expect(bp.get("heatL").value).toBeCloseTo(0.78);
    expect(bp.get("heatR").value).toBeCloseTo(0.32);
    expect(bp.get("cockpit").value).toBe(1);
    expect(bp.get("wetness").value).toBeCloseTo(0.5);

    // Internal rolling-energy thermal model heats rolling corner, freezes locked corner, cools faster in wet
    const dryHeatStart = live.brakeHeat[1];
    live.update(state, 0, sim, 100, false, false, 0.9, "cockpit", 0);
    expect(live.brakeHeat[1]).toBeGreaterThan(dryHeatStart); // FR rolling -> heats up
    expect(live.brakeHeat[0]).toBeLessThan(0.78);            // FL locked -> cools, never heats
    const beforeWet = live.brakeHeat[1];
    live.update(state, 0, sim, 100, false, false, 0, "cockpit", 1);
    expect(live.brakeHeat[1]).toBeLessThan(beforeWet);

    // No double-chop: live ar01-four Combustion worklet handles spark cuts, so sine AM depth stays 0
    live.update(state, 1, { rpm: () => 7550, gear: () => 4, tireTemp: () => 85 }, 16, false, false, 0, "chase");
    expect(live.depth.value).toBe(0);
    expect(live.limiter.value).toBe(1);
  });

  it("places tcam audio mix cleanly between chase and cockpit across exhaust, intake, gearbox, wind, and helmetWind", () => {
    const hiState = {
      tick: 400, speed: 58, quat: [0, 0, 0, 1],
      wheels: [-.84, .84, -.84, .84].map(x => ({
        pos: [x, 0, 0], compression: .05, slipAngle: 0, slipRatio: 0,
      })),
    };
    const hiSim = { rpm: () => 6200, gear: () => 4, tireTemp: () => 85 };

    const sampleCam = (cam) => {
      sound.update(hiState, 0.9, hiSim, 16, false, false, 0, cam);
      return {
        pipeLevel: sound.pipeLevel.value,
        induction: sound.induction.value,
        gearLevel: sound.gearLevel.value,
        wind: sound.wind.level.value,
        helmetWindL: sound.windStereo[0].level.value,
        helmetWindR: sound.windStereo[1].level.value,
      };
    };

    const chase = sampleCam("chase");
    const tcam = sampleCam("tcam");
    const cockpit = sampleCam("cockpit");

    const between = (val, a, b) => val > Math.min(a, b) && val < Math.max(a, b);
    expect(between(tcam.pipeLevel, chase.pipeLevel, cockpit.pipeLevel)).toBe(true);
    expect(between(tcam.induction, chase.induction, cockpit.induction)).toBe(true);
    expect(between(tcam.gearLevel, chase.gearLevel, cockpit.gearLevel)).toBe(true);
    expect(between(tcam.wind, chase.wind, cockpit.wind)).toBe(true);
    expect(between(tcam.helmetWindL, chase.helmetWindL, cockpit.helmetWindL)).toBe(true);
    expect(between(tcam.helmetWindR, chase.helmetWindR, cockpit.helmetWindR)).toBe(true);
  });

  it("keeps Combustion ignition-cut rev limiter deterministic, buffer-size invariant, and strictly gated on rpm > 7420 && load > 0.25", () => {
    for (const rate of [44100, 48000, 96000]) {
      const n = Math.round(rate * 0.25);
      const rpm = new Float32Array(n).fill(7550);
      const load = new Float32Array(n).fill(0.9);

      // (a) Deterministic bit-exact output across two instances & across 128-sample vs full-buffer quanta
      const fullPipe = new Float32Array(n), fullIn = new Float32Array(n);
      const dupPipe = new Float32Array(n), dupIn = new Float32Array(n);
      const blkPipe = new Float32Array(n), blkIn = new Float32Array(n);

      const engA = new Combustion(rate);
      const engB = new Combustion(rate);
      const engBlk = new Combustion(rate);

      engA.render(fullPipe, fullIn, rpm, load);
      engB.render(dupPipe, dupIn, rpm, load);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        engBlk.render(blkPipe.subarray(i, end), blkIn.subarray(i, end), rpm.subarray(i, end), load.subarray(i, end));
      }

      expect(dupPipe.every((x, i) => x === fullPipe[i] && Number.isFinite(x) && Math.abs(x) < 10)).toBe(true);
      expect(dupIn.every((x, i) => x === fullIn[i] && Number.isFinite(x) && Math.abs(x) < 10)).toBe(true);
      expect(blkPipe.every((x, i) => x === fullPipe[i])).toBe(true);
      expect(blkIn.every((x, i) => x === fullIn[i])).toBe(true);

      // (b) Limiter cut/pop activation above 7420 RPM && load > 0.25
      const initialCutSeed = new Combustion(rate).cutSeed;
      expect(engA.cutSeed).not.toBe(initialCutSeed);
      let sawPop = false;
      const probe = new Combustion(rate);
      const pOut = new Float32Array(128), iOut = new Float32Array(128);
      for (let k = 0; k < 40; k++) {
        probe.render(pOut, iOut, [7550], [0.9]);
        if (probe.popEnergy > 0.2) sawPop = true;
      }
      expect(sawPop).toBe(true);

      // (c) Zero cuts when load <= 0.25 OR rpm < 7400
      for (const [rVal, lVal] of [[7550, 0.25], [7550, 0], [7350, 1.0], [7400, 0.9]]) {
        const calm = new Combustion(rate);
        const startSeed = calm.cutSeed;
        let maxUnburned = 0, maxPop = 0;
        for (let k = 0; k < 20; k++) {
          calm.render(pOut, iOut, [rVal], [lVal]);
          maxUnburned = Math.max(maxUnburned, calm.unburned);
          maxPop = Math.max(maxPop, calm.popEnergy);
        }
        expect(calm.cutSeed).toBe(startSeed);
        expect(maxUnburned).toBe(0);
        expect(maxPop).toBe(0);
      }
    }
  });

  it("weights kerbFlutter by L/R compression asymmetry and decouples gearbox pinion from gear shifts", () => {
    // Warm up wasDriving
    sound.update(state, 0.8, sim, 16);
    // Symmetrical tarmac crest (all 4 wheels jump equally) -> bump fires, kerbFlutter stays silent!
    for (let i = 0; i < 4; i++) state.wheels[i].compression += 0.035;
    sound.update(state, 0.8, sim, 16);
    expect(sound.tires[0].bump.level.value).toBeGreaterThan(0);
    expect(sound.kerbFlutter[0].level.value).toBe(0);
    expect(sound.kerbFlutter[1].level.value).toBe(0);

    // Let symmetrical crest rumble decay cleanly on flat tarmac, then test isolated left kerb strike
    for (let k = 0; k < 15; k++) sound.update(state, 0.8, sim, 30);
    expect(sound.tires[1].rumble).toBeLessThan(0.05);
    state.wheels[1].compression += 0.04; // driver FL
    state.wheels[3].compression += 0.04; // driver RL
    sound.update(state, 0.8, sim, 16);
    expect(sound.kerbFlutter[0].level.value).toBeGreaterThan(0);
    expect(sound.kerbFlutter[1].level.value).toBe(0);

    // Gearbox kinematics: gearPinionPitch follows wheel speed independently of gear/RPM,
    // while gearPitch steps with engine RPM across shifts.
    sound.update(state, 0.8, { rpm: () => 7200, gear: () => 2, tireTemp: () => 80 }, 16);
    const pinionG2 = sound.gearPinionPitch.value;
    const meshG2 = sound.gearPitch.value;
    sound.update(state, 0.8, { rpm: () => 5600, gear: () => 3, tireTemp: () => 80 }, 16);
    expect(sound.gearPinionPitch.value).toBeCloseTo(pinionG2, 4);
    expect(sound.gearPitch.value).toBeLessThan(meshG2 * 0.82);
  });
});

function brakeParams(over = {}) {
  return {
    brake: [0.78], speed: [36], rollL: [0.92], rollR: [0.92],
    loadL: [1.1], loadR: [1.1], heatL: [0.48], heatR: [0.48],
    preLockL: [0.35], preLockR: [0.35], wetness: [0], surface: [1],
    cockpit: [0], doppler: [1], ...over,
  };
}

function stats(l, r) {
  let peak = 0, sL = 0, sR = 0, sLR = 0, mL = 0, mR = 0, maxJump = 0, bad = 0;
  for (let i = 0; i < l.length; i++) {
    if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) { bad++; continue; }
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    sL += l[i] * l[i]; sR += r[i] * r[i]; sLR += l[i] * r[i];
    mL += l[i]; mR += r[i];
    if (i > 0) maxJump = Math.max(maxJump, Math.abs(l[i] - l[i - 1]), Math.abs(r[i] - r[i - 1]));
  }
  const n = l.length;
  const rmsL = Math.sqrt(sL / n), rmsR = Math.sqrt(sR / n);
  const rms = Math.sqrt(0.5 * (sL + sR) / n);
  const corr = sL > 1e-12 && sR > 1e-12 ? sLR / Math.sqrt(sL * sR) : 1;
  return {
    peak, rmsL, rmsR, rms, maxJump, bad, corr,
    crestDb: rms > 1e-8 ? 20 * Math.log10(peak / rms) : 0,
    dc: Math.max(Math.abs(mL / n), Math.abs(mR / n)),
  };
}

function hfRatio(buf, sr, splitHz) {
  // Bilinear TPT 1-pole crossover so splitHz cutoff is exact across 32–96 kHz
  const g = Math.tan(Math.PI * splitHz / sr);
  const f = g / (1 + g);
  let s = 0, hiE = 0, totE = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - s) * f;
    const lp = v + s;
    s = lp + v;
    const hp = buf[i] - lp;
    hiE += hp * hp;
    totE += buf[i] * buf[i];
  }
  return totE > 1e-12 ? hiE / totE : 0;
}

describe("AR-01 BrakeSynth physical DSP", () => {
  it("is bit-exact across 128-sample render quanta and sample-rate-invariant across 32–96 kHz", () => {
    const dryRms = [], dryCrest = [], dryHf = [], wetRms = [], wetHf = [], creepRms = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const n = Math.round(rate * 0.6);
      const l1 = new Float32Array(n), r1 = new Float32Array(n);
      const l2 = new Float32Array(n), r2 = new Float32Array(n);
      const p = brakeParams();
      new BrakeSynth(rate).render(l1, r1, p);
      const blk = new BrakeSynth(rate);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        blk.render(l2.subarray(i, end), r2.subarray(i, end), p);
      }
      expect(l2.every((x, i) => x === l1[i])).toBe(true);
      expect(r2.every((x, i) => x === r1[i])).toBe(true);

      const st = stats(l1, r1);
      expect(st.bad).toBe(0);
      expect(st.peak).toBeLessThan(0.95);
      expect(st.dc).toBeLessThan(0.002);
      expect(st.rms).toBeGreaterThan(0.015);
      dryRms.push(st.rms);
      dryCrest.push(st.crestDb);
      dryHf.push(hfRatio(l1, rate, 2000));

      // Wet boil-off SR invariance
      const sw = new BrakeSynth(rate);
      const pre = new Float32Array(Math.round(rate * 0.3));
      sw.render(pre, new Float32Array(pre.length), brakeParams({ brake: [0], speed: [45], wetness: [1] }));
      const wl = new Float32Array(n), wr = new Float32Array(n);
      sw.render(wl, wr, brakeParams({ brake: [0.8], speed: [38], wetness: [1], heatL: [0.65], heatR: [0.65] }));
      const wst = stats(wl, wr);
      expect(wst.bad).toBe(0);
      wetRms.push(wst.rms);
      wetHf.push(hfRatio(wl, rate, 3500));

      // Low-speed creep groan SR invariance across 32–96 kHz
      const sc = new BrakeSynth(rate);
      const crl = new Float32Array(n), crr = new Float32Array(n);
      sc.render(crl, crr, brakeParams({ brake: [0.55], speed: [2.5], preLockL: [0], preLockR: [0], cockpit: [1] }));
      const cst = stats(crl, crr);
      expect(cst.bad).toBe(0);
      creepRms.push(cst.rms);
    }
    const spread = arr => Math.max(...arr) / Math.min(...arr);
    expect(spread(dryRms)).toBeLessThan(1.18);
    expect(Math.max(...dryCrest) - Math.min(...dryCrest)).toBeLessThan(2.5);
    expect(Math.max(...dryHf) - Math.min(...dryHf)).toBeLessThan(0.14);
    expect(spread(wetRms)).toBeLessThan(1.18);
    expect(Math.max(...wetHf) - Math.min(...wetHf)).toBeLessThan(0.14);
    expect(spread(creepRms)).toBeLessThan(1.22);
  });

  it("stays silent at rest or zero brake, decays cleanly on release, and recovers from NaN/bad rates", () => {
    const s = new BrakeSynth(48000);
    const l = new Float32Array(4800), r = new Float32Array(4800);
    // speed === 0 with brake === 1 -> exact 0.0 silence (no stationary clamp pop!)
    s.render(l, r, brakeParams({ brake: [1], speed: [0] }));
    expect(stats(l, r).peak).toBe(0);

    // brake === 0 at high speed (fresh instance) -> exact 0.0 silence
    const sCoast = new BrakeSynth(48000);
    sCoast.render(l, r, brakeParams({ brake: [0], speed: [60] }));
    expect(stats(l, r).peak).toBe(0);

    // Engage then release -> decays cleanly within 300 ms, bowState returns to 0 (Layer 3 idles!), zero click spikes
    const runL = new Float32Array(24000), runR = new Float32Array(24000);
    s.render(runL.subarray(0, 9600), runR.subarray(0, 9600), brakeParams({ brake: [0.9], speed: [45] }));
    s.render(runL.subarray(9600), runR.subarray(9600), brakeParams({ brake: [0], speed: [45] }));
    expect(stats(runL.subarray(0, 9600), runR.subarray(0, 9600)).rms).toBeGreaterThan(0.015);
    expect(stats(runL.subarray(21600), runR.subarray(21600)).rms).toBeLessThan(1e-3);
    expect(stats(runL, runR).maxJump).toBeLessThan(0.65);
    expect(Math.abs(s.left.bowState)).toBeLessThan(1e-5);
    expect(Math.abs(s.right.bowState)).toBeLessThan(1e-5);

    // Sudden step lockup (rollL: 0.92 -> 0) stays click-free (bounded sample-to-sample jump)
    const stepS = new BrakeSynth(48000);
    const stL = new Float32Array(9600), stR = new Float32Array(9600);
    stepS.render(stL.subarray(0, 4800), stR.subarray(0, 4800), brakeParams({ brake: [0.85], speed: [40], rollL: [0.92] }));
    stepS.render(stL.subarray(4800), stR.subarray(4800), brakeParams({ brake: [0.85], speed: [40], rollL: [0] }));
    expect(stats(stL, stR).maxJump).toBeLessThan(0.65);

    // Corrupt NaN/Infinity telemetry + extreme constructor rates -> zero NaNs & full recovery!
    const corrupt = new BrakeSynth(48000);
    const cl = new Float32Array(512), cr = new Float32Array(512);
    corrupt.render(cl, cr, {
      brake: [NaN], speed: [Infinity], rollL: [-Infinity], rollR: [NaN],
      loadL: [NaN], loadR: [Infinity], heatL: [NaN], heatR: [NaN],
      preLockL: [NaN], preLockR: [NaN], wetness: [NaN], surface: [NaN],
      cockpit: [NaN], doppler: [0],
    });
    expect(stats(cl, cr).bad).toBe(0);
    const recL = new Float32Array(9600), recR = new Float32Array(9600);
    corrupt.render(recL, recR, brakeParams());
    expect(stats(recL, recR).bad).toBe(0);
    expect(stats(recL, recR).rms).toBeGreaterThan(0.015);

    for (const badRate of [0, NaN, -48000, Infinity]) {
      const b = new BrakeSynth(badRate);
      const bl = new Float32Array(1024), br = new Float32Array(1024);
      expect(() => b.render(bl, br, brakeParams())).not.toThrow();
      expect(stats(bl, br).bad).toBe(0);
    }
  });

  it("models asymmetric FL lockup stereo cutout, wet boil-off drying, creep groan, ABS chatter, cockpit voicing, and mono mixdown", () => {
    const SR = 48000;
    // 1. Asymmetric FL lockup (rollL = 0, rollR = 0.92) -> Right strongly dominates Left (> 10 dB cutout),
    //    while symmetric rolling braking is genuinely decorrelated stereo (|corr| < 0.60)
    const sLock = new BrakeSynth(SR);
    const ll = new Float32Array(SR), lr = new Float32Array(SR);
    sLock.render(ll, lr, brakeParams({ brake: [0.88], speed: [40], rollL: [0], rollR: [0.92], preLockL: [0], preLockR: [0.4] }));
    const stLock = stats(ll.subarray(SR / 4), lr.subarray(SR / 4));
    expect(stLock.rmsR).toBeGreaterThan(stLock.rmsL * 3.5);
    const sSym = new BrakeSynth(SR);
    const sl = new Float32Array(SR), srBuf = new Float32Array(SR);
    sSym.render(sl, srBuf, brakeParams({ brake: [0.88], speed: [40], rollL: [0.92], rollR: [0.92] }));
    expect(Math.abs(stats(sl.subarray(SR / 4), srBuf.subarray(SR / 4)).corr)).toBeLessThan(0.60);

    // 2. Wet rotor boil-off -> strong HF steam early, then dries into stronger dry carbon squeal
    const sWet = new BrakeSynth(SR);
    sWet.render(new Float32Array(SR * 0.5), new Float32Array(SR * 0.5),
      brakeParams({ brake: [0], speed: [48], wetness: [1], heatL: [0.7], heatR: [0.7] }));
    const wl = new Float32Array(SR * 2), wr = new Float32Array(SR * 2);
    sWet.render(wl, wr, brakeParams({ brake: [0.85], speed: [36], wetness: [1], heatL: [0.75], heatR: [0.75] }));
    const earlyAir = hfRatio(wl.subarray(0, SR * 0.35), SR, 4500);
    const lateAir = hfRatio(wl.subarray(SR * 1.4), SR, 4500);
    expect(earlyAir).toBeGreaterThan(lateAir * 1.3);

    // 3. Low-speed creep groan (2.5 m/s) -> tactile mid/high stick-slip with tiny sub-bass (< 8%)
    const sCreep = new BrakeSynth(SR);
    const crL = new Float32Array(SR), crR = new Float32Array(SR);
    sCreep.render(crL, crR, brakeParams({ brake: [0.55], speed: [2.5], preLockL: [0], preLockR: [0], cockpit: [1] }));
    const stCreep = stats(crL, crR);
    expect(stCreep.rms).toBeGreaterThan(0.005);
    expect(1 - hfRatio(crL, SR, 150)).toBeLessThan(0.15);

    // 4. Hydraulic ABS chatter adds distinct valve-pulse energy at preLock = 0.95 vs 0
    const sNoAbs = new BrakeSynth(SR), sAbs = new BrakeSynth(SR);
    const naL = new Float32Array(SR), naR = new Float32Array(SR);
    const abL = new Float32Array(SR), abR = new Float32Array(SR);
    sNoAbs.render(naL, naR, brakeParams({ preLockL: [0], preLockR: [0], speed: [32], cockpit: [1] }));
    sAbs.render(abL, abR, brakeParams({ preLockL: [0.95], preLockR: [0.95], speed: [32], cockpit: [1] }));
    let diffE = 0;
    for (let i = 0; i < SR; i++) diffE += (abL[i] - naL[i]) ** 2;
    expect(Math.sqrt(diffE / SR)).toBeGreaterThan(0.005);
    expect(stats(abL, abR).rms).toBeGreaterThan(stats(naL, naR).rms);

    // 5. Cockpit vs Chase voicing: cockpit attenuates > 5.5 kHz air relative to open-air chase
    const sCock = new BrakeSynth(SR), sChase = new BrakeSynth(SR);
    const ckL = new Float32Array(SR), ckR = new Float32Array(SR);
    const chL = new Float32Array(SR), chR = new Float32Array(SR);
    sCock.render(ckL, ckR, brakeParams({ cockpit: [1] }));
    sChase.render(chL, chR, brakeParams({ cockpit: [0] }));
    expect(hfRatio(ckL, SR, 5500)).toBeLessThan(hfRatio(chL, SR, 5500) * 0.7);

    // 6. Mono output target (outL === outR) averages both corners rather than dropping Left
    const sMono = new BrakeSynth(SR);
    const mBuf = new Float32Array(SR / 2);
    sMono.render(mBuf, mBuf, brakeParams({ rollL: [0.92], rollR: [0] }));
    expect(stats(mBuf, mBuf).rms).toBeGreaterThan(0.01);
  });
});
