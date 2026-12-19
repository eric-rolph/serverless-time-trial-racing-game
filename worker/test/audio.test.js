import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineAudio, MIX } from "../public/js/audio.js";
import { BrakeSynth } from "../public/js/brakes.js";
import { Combustion } from "../public/js/combustion.js";
import { TiresRoadSynth } from "../public/js/tires-road.js";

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

    // 7. Pressure/speed-windowed squeal & non-laser halt settle:
    //    Heavy high-speed stomp emphasizes authoritative sintered grind (higher RMS),
    //    while warm trail braking blooms proportionally higher silky high-Q carbon squeal.
    const sStomp = new BrakeSynth(SR), sTrail = new BrakeSynth(SR);
    const stL2 = new Float32Array(SR), stR2 = new Float32Array(SR);
    const trL = new Float32Array(SR), trR = new Float32Array(SR);
    sStomp.render(stL2, stR2, brakeParams({ brake: [0.96], speed: [55], preLockL: [0], preLockR: [0], heatL: [0.6], heatR: [0.6] }));
    sTrail.render(trL, trR, brakeParams({ brake: [0.42], speed: [16], preLockL: [0], preLockR: [0], heatL: [0.65], heatR: [0.65] }));
    expect(stats(stL2, stR2).rms).toBeGreaterThan(stats(trL, trR).rms * 1.8);
    expect(hfRatio(trL.subarray(SR / 4), SR, 2200)).toBeGreaterThan(hfRatio(stL2.subarray(SR / 4), SR, 2200));

    // Final stop (1.6 -> 0 m/s under brake) produces subtle dry mechanical settle, NO loud synth laser spike
    const sStop = new BrakeSynth(SR);
    const stopN = Math.round(SR * 0.45);
    const spRamp = Float32Array.from({ length: stopN }, (_, i) => Math.max(0, 1.6 * (1 - i / (stopN * 0.6))));
    const stopL = new Float32Array(stopN), stopR = new Float32Array(stopN);
    sStop.render(stopL, stopR, brakeParams({ brake: [0.5], speed: spRamp, preLockL: [0], preLockR: [0], cockpit: [1] }));
    expect(stats(stopL.subarray(Math.round(stopN * 0.5)), stopR.subarray(Math.round(stopN * 0.5))).peak).toBeLessThan(0.32);
  });
});

function tiresRoadParams(over = {}) {
  return {
    speed: [35],
    slipFL: [0], slipFR: [0], slipRL: [0], slipRR: [0],
    loadFL: [1], loadFR: [1], loadRL: [1], loadRR: [1],
    lockFL: [0], lockFR: [0], lockRL: [0], lockRR: [0],
    preLockFL: [0], preLockFR: [0],
    tempF: [80], tempR: [80],
    kerbL: [0], kerbR: [0],
    bumpL: [0], bumpR: [0],
    offTrack: [0], wetness: [0], brake: [0],
    cockpit: [0], camWind: [1], yaw: [0], doppler: [1],
    ...over,
  };
}

describe("AR-01 TiresRoadSynth physical DSP & EngineAudio wiring", () => {
  it("wires ar01-tires-road AudioWorklet with 2 stereo outputs, gates fallbacks to 0, and falls back cleanly on error", async () => {
    const modules = [];
    const connections = [];
    const trParamNames = [
      "speed", "slipFL", "slipFR", "slipRL", "slipRR", "loadFL", "loadFR", "loadRL", "loadRR",
      "lockFL", "lockFR", "lockRL", "lockRR", "preLockFL", "preLockFR", "tempF", "tempR",
      "kerbL", "kerbR", "bumpL", "bumpR", "offTrack", "wetness", "brake", "cockpit", "camWind", "yaw", "doppler",
    ];
    class FakeWorkletNode {
      constructor(_, name, opts) {
        this.name = name;
        this.opts = opts;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load"]
          : name === "ar01-brakes"
            ? ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
               "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler"]
            : trParamNames;
        for (const k of names) this.parameters.set(k, new Param());
      }
      connect(dest, outIdx = 0) {
        connections.push({ name: this.name, dest, outIdx });
        return dest;
      }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = { addModule: vi.fn(async url => { modules.push(String(url)); }) };
    });

    const live = new EngineAudio();
    live.start();
    await live.ready;
    expect(modules.some(u => u.includes("tires-road.js"))).toBe(true);
    expect(live.tiresRoadWorklet?.name).toBe("ar01-tires-road");
    expect(live.tiresRoadWorklet?.opts?.numberOfOutputs).toBe(2);
    expect(live.tiresRoadWorklet?.opts?.outputChannelCount).toEqual([2, 2]);
    expect(live.tiresFallbackGate.gain.value).toBe(0);
    expect(live.roadFallbackGate.gain.value).toBe(0);
    expect(live.brakeFallbackGate.gain.value).toBe(0);
    expect(connections.some(c => c.name === "ar01-tires-road" && c.outIdx === 0 && c.dest === live.channels.tires)).toBe(true);
    expect(connections.some(c => c.name === "ar01-tires-road" && c.outIdx === 1 && c.dest === live.channels.road)).toBe(true);

    // RIGHT_FIRST layout (wheels[1] -> driver FL, wheels[0] -> driver FR)
    state.wheels[1].slipRatio = -0.95; // FL locked
    state.wheels[0].slipAngle = 0.20;  // FR lateral slip
    live.update(state, 0, sim, 16, false, true, 0.7, "cockpit", 0.6);
    const tp = live.tiresRoadWorklet.parameters;
    expect(tp.get("speed").value).toBeCloseTo(30);
    expect(tp.get("lockFL").value).toBeGreaterThan(0.9);
    expect(tp.get("lockFR").value).toBe(0);
    expect(tp.get("slipFR").value).toBeGreaterThan(1.2);
    expect(tp.get("offTrack").value).toBe(1);
    expect(tp.get("wetness").value).toBeCloseTo(0.6);
    expect(tp.get("cockpit").value).toBe(1);

    // If tires-road.js fails to load, fallback gates open smoothly to 1 (zero silence!)
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = {
        addModule: vi.fn(async url => {
          if (String(url).includes("tires-road.js")) throw new Error("blocked");
        }),
      };
    });
    const fb = new EngineAudio();
    fb.start();
    await fb.ready;
    expect(fb.tiresRoadWorklet).toBeUndefined();
    expect(fb.tiresFallbackGate.gain.value).toBe(1);
    expect(fb.roadFallbackGate.gain.value).toBe(1);
  });

  it("is bit-exact across 128-sample quanta and sample-rate-invariant across 32–96 kHz", () => {
    const roadRms = [], roadHf = [], scrubRms = [], howlRms = [], howlHf = [], gravelRms = [], wetRms = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const n = Math.round(rate * 0.65);
      // Bit-exact 128-sample vs full-buffer verification across BOTH stereo outputs simultaneously
      const tL1 = new Float32Array(n), tR1 = new Float32Array(n), rL1 = new Float32Array(n), rR1 = new Float32Array(n);
      const tL2 = new Float32Array(n), tR2 = new Float32Array(n), rL2 = new Float32Array(n), rR2 = new Float32Array(n);
      const pCombo = tiresRoadParams({ speed: [44], slipFL: [1.25], slipFR: [1.15], kerbL: [0.5], wetness: [0.4], cockpit: [0.5] });
      new TiresRoadSynth(rate).render(tL1, tR1, rL1, rR1, pCombo);
      const blk = new TiresRoadSynth(rate);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        blk.render(tL2.subarray(i, end), tR2.subarray(i, end), rL2.subarray(i, end), rR2.subarray(i, end), pCombo);
      }
      expect(tL2.every((x, i) => x === tL1[i])).toBe(true);
      expect(tR2.every((x, i) => x === tR1[i])).toBe(true);
      expect(rL2.every((x, i) => x === rL1[i])).toBe(true);
      expect(rR2.every((x, i) => x === rR1[i])).toBe(true);
      expect(stats(tL1, tR1).bad).toBe(0);
      expect(stats(rL1, rR1).bad).toBe(0);
      expect(stats(tL1, tR1).peak).toBeLessThan(0.95);
      expect(stats(rL1, rR1).peak).toBeLessThan(0.95);

      const run = (over, pickTires) => {
        const tl = new Float32Array(n), tr = new Float32Array(n), rl = new Float32Array(n), rr = new Float32Array(n);
        new TiresRoadSynth(rate).render(tl, tr, rl, rr, tiresRoadParams(over));
        const l = pickTires ? tl : rl, r = pickTires ? tr : rr;
        const st = stats(l, r);
        expect(st.bad).toBe(0);
        expect(st.dc).toBeLessThan(0.002);
        return { st, hf2k: hfRatio(l, rate, 2000) };
      };
      const rd = run({ speed: [48] }, false);
      roadRms.push(rd.st.rms); roadHf.push(rd.hf2k);
      scrubRms.push(run({ speed: [32], slipFL: [0.65], slipFR: [0.65] }, true).st.rms);
      const hw = run({ speed: [32], slipFL: [1.30], slipFR: [1.30] }, true);
      howlRms.push(hw.st.rms); howlHf.push(hw.hf2k);
      gravelRms.push(run({ speed: [28], offTrack: [1] }, false).st.rms);
      wetRms.push(run({ speed: [38], wetness: [1] }, false).st.rms);
    }
    const spread = arr => Math.max(...arr) / Math.min(...arr);
    expect(spread(roadRms)).toBeLessThan(1.18);
    expect(Math.max(...roadHf) - Math.min(...roadHf)).toBeLessThan(0.10);
    expect(spread(scrubRms)).toBeLessThan(1.15);
    expect(spread(howlRms)).toBeLessThan(1.15);
    expect(Math.max(...howlHf) - Math.min(...howlHf)).toBeLessThan(0.10);
    expect(spread(gravelRms)).toBeLessThan(1.15);
    expect(spread(wetRms)).toBeLessThan(1.15);
  });

  it("stays silent at rest, survives NaN/bad rates, and models rolling road, cavity, wheelbase seams, kerbs, gravel, wet, and 4-corner slicks", () => {
    const SR = 48000;
    const render = (over, sec = 0.8, synth = new TiresRoadSynth(SR)) => {
      const n = Math.round(SR * sec);
      const tL = new Float32Array(n), tR = new Float32Array(n), rL = new Float32Array(n), rR = new Float32Array(n);
      synth.render(tL, tR, rL, rR, tiresRoadParams(over));
      return { tL, tR, rL, rR, synth };
    };

    // 1. Exact 0.0 silence at rest (dry)
    const rest = render({ speed: [0], wetness: [0] }, 0.15);
    expect(stats(rest.tL, rest.tR).peak).toBe(0);
    expect(stats(rest.rL, rest.rR).peak).toBe(0);

    // 2. Straight-line asphalt & toroidal tire cavity audible in BOTH chase AND cockpit (tires silent at 0 slip!)
    const straightChase = render({ speed: [50] }, 0.8);
    const straightCock = render({ speed: [50], cockpit: [1], camWind: [0.78] }, 0.8);
    expect(stats(straightChase.tL, straightChase.tR).peak).toBe(0);
    expect(stats(straightChase.rL, straightChase.rR).rms).toBeGreaterThan(0.025);
    expect(stats(straightCock.rL, straightCock.rR).rms).toBeGreaterThan(0.040);
    // Cockpit carbon tub is warmer (less >2.5 kHz air than open-air chase)
    expect(hfRatio(straightCock.rL, SR, 2500)).toBeLessThan(hfRatio(straightChase.rL, SR, 2500) * 0.75);

    // 3. Wheelbase-delayed expansion-joint seams: driving ~24 m triggers front seam then rear seam (2.75 m / speed later)
    const seamSynth = new TiresRoadSynth(SR);
    let frontFiredAt = -1, rearFiredAt = -1;
    const blk = 128;
    const btL = new Float32Array(blk), btR = new Float32Array(blk), brL = new Float32Array(blk), brR = new Float32Array(blk);
    for (let step = 0; step < Math.ceil((SR * 1.2) / blk); step++) {
      seamSynth.render(btL, btR, brL, brR, tiresRoadParams({ speed: [30], cockpit: [1] }));
      if (frontFiredAt < 0 && seamSynth.frontSeamEnv > 0.1) frontFiredAt = step * blk / SR;
      if (frontFiredAt >= 0 && rearFiredAt < 0 && seamSynth.rearSeamEnv > 0.1) rearFiredAt = step * blk / SR;
    }
    expect(frontFiredAt).toBeGreaterThan(0);
    expect(rearFiredAt - frontFiredAt).toBeCloseTo(2.75 / 30, 1);

    // 4. Axle-distinct pre-limit scrub (Front brighter than Rear), L/R stereo slip pan, unloaded drops to 0
    const frontPre = render({ speed: [32], slipFL: [0.65], slipFR: [0.65] }, 0.7);
    const rearPre = render({ speed: [32], slipRL: [0.65], slipRR: [0.65] }, 0.7);
    expect(stats(frontPre.tL, frontPre.tR).rms).toBeGreaterThan(0.03);
    expect(stats(rearPre.tL, rearPre.tR).rms).toBeGreaterThan(0.02);
    expect(hfRatio(frontPre.tL, SR, 900)).toBeGreaterThan(hfRatio(rearPre.tL, SR, 900) * 1.15);

    const slipLeft = render({ speed: [28], slipFL: [1.45] }, 0.6);
    const slipRight = render({ speed: [28], slipFR: [1.45] }, 0.6);
    const stSL = stats(slipLeft.tL, slipLeft.tR), stSR = stats(slipRight.tL, slipRight.tR);
    expect(stSL.rmsL).toBeGreaterThan(stSL.rmsR * 3.5);
    expect(stSR.rmsR).toBeGreaterThan(stSR.rmsL * 3.5);

    const unloaded = render({ speed: [28], slipFL: [1.45], loadFL: [0] }, 0.4);
    expect(stats(unloaded.tL, unloaded.tR).peak).toBe(0);

    // 5. Full 4-wheel lockup produces strong, wide decorrelated stereo tear (|corr| < 0.55)
    const locked = render({ speed: [28], slipFL: [2.4], slipFR: [2.4], slipRL: [2.4], slipRR: [2.4], lockFL: [1], lockFR: [1], lockRL: [1], lockRR: [1] }, 0.8);
    const stLock = stats(locked.tL.subarray(SR / 5), locked.tR.subarray(SR / 5));
    expect(stLock.rms).toBeGreaterThan(0.10);
    expect(Math.abs(stLock.corr)).toBeLessThan(0.55);

    // 6. Independent L/R two-axle FIA sawtooth kerbs pan cleanly & beat flat tarmac energy
    const flat35 = render({ speed: [35] }, 0.7);
    const kerbL = render({ speed: [35], kerbL: [0.85] }, 0.7);
    const kerbR = render({ speed: [35], kerbR: [0.85] }, 0.7);
    const stKL = stats(kerbL.rL, kerbL.rR), stKR = stats(kerbR.rL, kerbR.rR);
    expect(stKL.rmsL).toBeGreaterThan(stKL.rmsR * 2.5);
    expect(stKR.rmsR).toBeGreaterThan(stKR.rmsL * 2.5);
    expect(stKL.rms).toBeGreaterThan(stats(flat35.rL, flat35.rR).rms * 1.8);

    // 7. Off-track gravel & stone pings + wet hydro-slosh & raindrops elevate energy & HF texture cleanly
    const dry28 = render({ speed: [28] }, 0.8);
    const gravel = render({ speed: [28], offTrack: [1] }, 0.8);
    expect(stats(gravel.rL, gravel.rR).rms).toBeGreaterThan(stats(dry28.rL, dry28.rR).rms * 2.0);
    expect(hfRatio(gravel.rL, SR, 2000)).toBeGreaterThan(hfRatio(dry28.rL, SR, 2000) * 1.3);

    const dry40 = render({ speed: [40] }, 0.8);
    const wet40 = render({ speed: [40], wetness: [1] }, 0.8);
    expect(stats(wet40.rL, wet40.rR).rms).toBeGreaterThan(stats(dry40.rL, dry40.rR).rms * 1.5);
    expect(hfRatio(wet40.rL, SR, 2000)).toBeGreaterThan(hfRatio(dry40.rL, SR, 2000) * 2.0);

    // 8. Mono mixdown + NaN/Infinity/bad-rate immunity & full recovery
    const monoSynth = new TiresRoadSynth(SR);
    const mt = new Float32Array(SR / 2), mr = new Float32Array(SR / 2);
    monoSynth.render(mt, mt, mr, mr, tiresRoadParams({ speed: [36], slipFL: [1.3], kerbR: [0.8] }));
    expect(stats(mt, mt).rms).toBeGreaterThan(0.03);
    expect(stats(mr, mr).rms).toBeGreaterThan(0.03);

    const corrupt = new TiresRoadSynth(SR);
    const z1 = new Float32Array(512), z2 = new Float32Array(512), z3 = new Float32Array(512), z4 = new Float32Array(512);
    corrupt.render(z1, z2, z3, z4, {
      speed: [NaN], slipFL: [Infinity], slipFR: [-Infinity], loadFL: [NaN],
      lockFL: [NaN], preLockFL: [Infinity], tempF: [NaN], kerbL: [Infinity],
      offTrack: [NaN], wetness: [Infinity], brake: [NaN], cockpit: [NaN], doppler: [0],
    });
    expect(stats(z1, z2).bad + stats(z3, z4).bad).toBe(0);
    const rec = render({ speed: [35], slipFL: [1.2] }, 0.4, corrupt);
    expect(stats(rec.tL, rec.tR).bad + stats(rec.rL, rec.rR).bad).toBe(0);
    expect(stats(rec.tL, rec.tR).rms).toBeGreaterThan(0.03);

    for (const badRate of [0, NaN, -48000, Infinity]) {
      const s = new TiresRoadSynth(badRate);
      const a = new Float32Array(512), b = new Float32Array(512), c = new Float32Array(512), d = new Float32Array(512);
      expect(() => s.render(a, b, c, d, tiresRoadParams({ speed: [30], slipFL: [1.1] }))).not.toThrow();
      expect(stats(a, b).bad + stats(c, d).bad).toBe(0);
    }

    // 9. Smooth raindrop ring-out & filter-energy quiescence on sudden dry halt (zero abrupt cutoff click)
    const wetStop = new TiresRoadSynth(SR);
    const wLen = Math.round(SR * 0.4), dLen = Math.round(SR * 0.25);
    const wtL = new Float32Array(wLen), wtR = new Float32Array(wLen), wrL = new Float32Array(wLen), wrR = new Float32Array(wLen);
    wetStop.render(wtL, wtR, wrL, wrR, tiresRoadParams({ speed: [30], wetness: [1], cockpit: [1] }));
    const dtL = new Float32Array(dLen), dtR = new Float32Array(dLen), drL = new Float32Array(dLen), drR = new Float32Array(dLen);
    wetStop.render(dtL, dtR, drL, drR, tiresRoadParams({ speed: [0], wetness: [0], cockpit: [1] }));
    expect(stats(drL, drR).bad).toBe(0);
    expect(stats(drL, drR).maxJump).toBeLessThan(0.35);
    expect(stats(drL.subarray(Math.round(SR * 0.2)), drR.subarray(Math.round(SR * 0.2))).peak).toBeLessThan(1e-3);
  });

  it("clamps AudioParams strictly within descriptor bounds, disconnects & gates fallbacks when worklets are live, and avoids resetMotion allocations", async () => {
    class BoundedParam extends Param {
      constructor(min, max, def = 0) {
        super();
        this.minValue = min;
        this.maxValue = max;
        this.defaultValue = def;
        this.value = def;
        this.calls = 0;
      }
      setTargetAtTime(v) {
        this.calls++;
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(this.minValue);
        expect(v).toBeLessThanOrEqual(this.maxValue);
        this.value = v;
      }
    }

    const trBounds = {
      speed: [0, 150, 0], slipFL: [0, 4, 0], slipFR: [0, 4, 0], slipRL: [0, 4, 0], slipRR: [0, 4, 0],
      loadFL: [0, 1.5, 1], loadFR: [0, 1.5, 1], loadRL: [0, 1.5, 1], loadRR: [0, 1.5, 1],
      lockFL: [0, 1, 0], lockFR: [0, 1, 0], lockRL: [0, 1, 0], lockRR: [0, 1, 0],
      preLockFL: [0, 1, 0], preLockFR: [0, 1, 0], tempF: [20, 140, 80], tempR: [20, 140, 80],
      kerbL: [0, 1, 0], kerbR: [0, 1, 0], bumpL: [0, 1, 0], bumpR: [0, 1, 0],
      offTrack: [0, 1, 0], wetness: [0, 1, 0], brake: [0, 1, 0], cockpit: [0, 1, 0],
      camWind: [0, 2, 1], yaw: [-1, 1, 0], doppler: [0.5, 1.8, 1],
    };
    const brBounds = {
      brake: [0, 1, 0], speed: [0, 150, 0], rollL: [0, 1, 1], rollR: [0, 1, 1],
      loadL: [0, 1.5, 1], loadR: [0, 1.5, 1], heatL: [0, 1, 0.25], heatR: [0, 1, 0.25],
      preLockL: [0, 1, 0], preLockR: [0, 1, 0], wetness: [0, 1, 0], surface: [0, 1, 1],
      cockpit: [0, 1, 0], doppler: [0.5, 1.8, 1],
    };

    class BoundedWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const spec = name === "ar01-four"
          ? { rpm: [600, 12000, 900], load: [0, 1, 0] }
          : name === "ar01-brakes" ? brBounds : trBounds;
        for (const [k, [mn, mx, df]] of Object.entries(spec)) {
          this.parameters.set(k, new BoundedParam(mn, mx, df));
        }
      }
      connect(dest) { return dest; }
      disconnect() {}
    }

    const disconnected = [];
    class SpyContext extends SilentContext {
      audioWorklet = { addModule: vi.fn(async () => {}) };
      createGain = () => {
        const g = node();
        g.disconnect = () => { disconnected.push(g); };
        return g;
      };
    }

    vi.stubGlobal("AudioWorkletNode", BoundedWorkletNode);
    vi.stubGlobal("AudioContext", SpyContext);

    const live = new EngineAudio();
    const thudBuf = live.kerbThudAfter;
    expect(thudBuf).toBeInstanceOf(Float64Array);
    expect(thudBuf.length).toBe(2);
    live.start();
    await live.ready;

    // Fallback gates disconnected when both worklets are live
    expect(disconnected).toContain(live.brakeFallbackGate);
    expect(disconnected).toContain(live.tiresFallbackGate);
    expect(disconnected).toContain(live.roadFallbackGate);

    // Extreme slip ratio/angle gets clamped strictly to [0, 4] without throwing/warning
    state.wheels[0].slipRatio = -4.5;
    state.wheels[0].slipAngle = 3.2;
    state.wheels[1].slipRatio = -2.8;
    const windSpy = vi.spyOn(live.wind.level, "setTargetAtTime");
    const brkSpy = vi.spyOn(live.brakes.level, "setTargetAtTime");
    const tireSpy = vi.spyOn(live.tires[0].rub.level, "setTargetAtTime");

    live.update(state, 0.5, sim, 16, false, true, 0.9, "cockpit", 0.8);
    expect(live.tiresRoadWorklet.parameters.get("slipFR").value).toBe(4);
    expect(live.tiresRoadWorklet.parameters.get("slipFL").value).toBe(4);
    expect(live._cornerSlips[0]).toBeLessThanOrEqual(4);
    expect(live._cornerSlips[1]).toBeLessThanOrEqual(4);

    // Legacy fallback voice AudioParams are NOT updated while worklets are live
    expect(windSpy).not.toHaveBeenCalled();
    expect(brkSpy).not.toHaveBeenCalled();
    expect(tireSpy).not.toHaveBeenCalled();

    // resetMotion mutates preallocated kerbThudAfter in place (zero allocation)
    live.kerbThudAfter[0] = 42;
    live.kerbThudAfter[1] = 99;
    live.resetMotion();
    expect(live.kerbThudAfter).toBe(thudBuf);
    expect(live.kerbThudAfter[0]).toBe(0);
    expect(live.kerbThudAfter[1]).toBe(0);
  });
});
