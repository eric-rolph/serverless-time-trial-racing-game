import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineAudio } from "../public/js/audio.js";
import { CrowdCheerSynth } from "../public/js/crowd-audio.js";

// Crowd reaction layers (gasp / dismay / panic / chant) and their EngineAudio wiring.

class Param {
  value = 0;
  history = [];
  minValue = -Infinity;
  maxValue = Infinity;
  cancelScheduledValues() {}
  setValueAtTime(value) {
    expect(Number.isFinite(value)).toBe(true);
    this.value = value;
    this.history.push(value);
  }
  setTargetAtTime(v) { this.setValueAtTime(v); }
  linearRampToValueAtTime(v) { this.setValueAtTime(v); }
  exponentialRampToValueAtTime(v) { this.setValueAtTime(v); }
}

function node() {
  return {
    connect: (target) => target, disconnect() {}, start() {}, stop() {},
    frequency: new Param(), gain: new Param(), Q: new Param(), pan: new Param(),
    playbackRate: new Param(), delayTime: new Param(),
  };
}

class SilentContext {
  currentTime = 1;
  sampleRate = 48000;
  state = "running";
  destination = node();
  createBuffer = (_, n) => ({ getChannelData: () => new Float32Array(n) });
  createBufferSource = node;
  createGain = node;
  createWaveShaper = node;
  createBiquadFilter = node;
  createOscillator = node;
  createStereoPanner = node;
  createDelay = node;
  createDynamicsCompressor = () => ({
    ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
  });
  resume = vi.fn(async () => { this.state = "running"; });
}

class AutoParamMap extends Map {
  get(k) {
    if (!super.has(k)) super.set(k, new Param());
    return super.get(k);
  }
}

const base = (over = {}) => ({
  excite: [0], burst: [0], applause: [0], horn: [0],
  proximity: [0.9], pan: [0], cockpit: [0], doppler: [1],
  gasp: [0], dismay: [0], panic: [0], chant: [0], ...over,
});

function stats(l, r) {
  let s = 0, peak = 0, bad = 0;
  for (let i = 0; i < l.length; i++) {
    const a = l[i], b = r[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) { bad++; continue; }
    s += a * a + b * b;
    peak = Math.max(peak, Math.abs(a), Math.abs(b));
  }
  return { rms: Math.sqrt(s / (2 * l.length)), peak, bad };
}

function hfRatio(buf, sr, splitHz) {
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

/** Energy of `buf` between two frequencies (windowed Goertzel bins 4 Hz apart). */
function bandEnergy(buf, sr, lo, hi) {
  let total = 0;
  for (let hz = lo; hz <= hi; hz += 4) {
    const w = 2 * Math.PI * hz / sr, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < buf.length; i++) {
      const s = buf[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (buf.length - 1))) + c * s1 - s2;
      s2 = s1;
      s1 = s;
    }
    total += s1 * s1 + s2 * s2 - c * s1 * s2;
  }
  return total;
}

/** EngineAudio with a stand-in for the crowd worklet; returns its AudioParams too. */
async function workletAudio() {
  vi.stubGlobal("AudioWorkletNode", class {
    parameters = new AutoParamMap();
    connect(dest) { return dest; }
    disconnect() {}
  });
  vi.stubGlobal("AudioContext", class extends SilentContext {
    audioWorklet = { addModule: vi.fn(async () => {}) };
  });
  const audio = new EngineAudio();
  audio.start();
  await audio.ready;
  return { audio, p: audio.crowdWorklet.parameters };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CrowdCheerSynth reaction layers", () => {
  it("stays exactly silent at rest with every reaction param present but zero", () => {
    const s = new CrowdCheerSynth(48000);
    const l = new Float32Array(4800), r = new Float32Array(4800);
    s.render(l, r, base());
    expect(stats(l, r).peak).toBe(0);
    expect(s.rxLive).toBe(false);
  });

  it("renders audible gasp, dismay, panic and chant, bit-exact across 128-sample quanta and sample rates", () => {
    for (const kind of ["gasp", "dismay", "panic", "chant"]) {
      const rmsList = [];
      for (const rate of [32000, 48000, 96000]) {
        const n = Math.round(rate * 1.6);
        const p = base({ [kind]: [1.0] });
        const l1 = new Float32Array(n), r1 = new Float32Array(n);
        new CrowdCheerSynth(rate).render(l1, r1, p);
        const l2 = new Float32Array(n), r2 = new Float32Array(n);
        const blk = new CrowdCheerSynth(rate);
        for (let i = 0; i < n; i += 128) {
          const end = Math.min(n, i + 128);
          blk.render(l2.subarray(i, end), r2.subarray(i, end), p);
        }
        expect(l2.every((x, i) => x === l1[i])).toBe(true);
        expect(r2.every((x, i) => x === r1[i])).toBe(true);
        const st = stats(l1, r1);
        expect(st.bad).toBe(0);
        expect(st.peak).toBeLessThan(0.92);
        expect(st.rms).toBeGreaterThan(0.02);
        rmsList.push(st.rms);
      }
      expect(Math.max(...rmsList) / Math.min(...rmsList)).toBeLessThan(1.3);
    }
  }, 30_000);

  it("is deterministic, cockpit-muffled, NaN-safe, and returns to exact silence after a reaction", () => {
    const SR = 48000;
    const n = SR;
    const a1 = new Float32Array(n), a2 = new Float32Array(n);
    const b1 = new Float32Array(n), b2 = new Float32Array(n);
    new CrowdCheerSynth(SR).render(a1, a2, base({ panic: [1.1], gasp: [0.9] }));
    new CrowdCheerSynth(SR).render(b1, b2, base({ panic: [1.1], gasp: [0.9] }));
    expect(b1.every((x, i) => x === a1[i])).toBe(true);

    const cL = new Float32Array(n), cR = new Float32Array(n);
    new CrowdCheerSynth(SR).render(cL, cR, base({ panic: [1.1], gasp: [0.9], cockpit: [1] }));
    expect(stats(cL, cR).rms).toBeLessThan(stats(a1, a2).rms * 0.78);
    expect(hfRatio(cL, SR, 2200)).toBeLessThan(hfRatio(a1, SR, 2200) * 0.65);

    const bad = new CrowdCheerSynth(SR);
    const bl = new Float32Array(1024), br = new Float32Array(1024);
    expect(() => bad.render(bl, br, base({ gasp: [NaN], dismay: [Infinity], panic: [-Infinity], chant: [NaN] }))).not.toThrow();
    expect(stats(bl, br).bad).toBe(0);

    // Gasp then rest: decays and re-enters exact 0.0 quiescence
    const s = new CrowdCheerSynth(SR);
    s.render(new Float32Array(SR * 2), new Float32Array(SR * 2), base({ gasp: [1.0], dismay: [0.8] }));
    s.render(new Float32Array(SR * 6), new Float32Array(SR * 6), base());
    const tl = new Float32Array(4800), tr = new Float32Array(4800);
    s.render(tl, tr, base());
    expect(stats(tl, tr).peak).toBe(0);
    expect(s.rxLive).toBe(false);
  }, 30_000);

  it("leaves the classic cheer path untouched when reaction params are absent", () => {
    const p = { excite: [0.65], burst: [0.95], applause: [0.85], horn: [0], proximity: [0.92], pan: [0], cockpit: [0], doppler: [1] };
    const n = 24000;
    const l1 = new Float32Array(n), r1 = new Float32Array(n);
    const l2 = new Float32Array(n), r2 = new Float32Array(n);
    new CrowdCheerSynth(48000).render(l1, r1, p);
    new CrowdCheerSynth(48000).render(l2, r2, { ...p, gasp: [0], dismay: [0], panic: [0], chant: [0] });
    expect(l2.every((x, i) => x === l1[i])).toBe(true);
    expect(r2.every((x, i) => x === r1[i])).toBe(true);
  });
});

describe("CrowdCheerSynth reaction character", () => {
  it("lets the 'ooh' and the groan fall in pitch", () => {
    // Share of the energy below the lowest voice of the opening chord, soon after the start and later on
    const SR = 16000;
    for (const [kind, below, chord] of [["gasp", [100, 175], [185, 360]], ["dismay", [70, 125], [132, 270]]]) {
      const l = new Float32Array(SR * 2.5), r = new Float32Array(SR * 2.5);
      new CrowdCheerSynth(SR).render(l, r, base({ [kind]: [1] }));
      const share = (t) => {
        const w = l.subarray(t * SR, (t + 0.5) * SR);
        return bandEnergy(w, SR, ...below) / bandEnergy(w, SR, ...chord);
      };
      expect(share(0.2), kind).toBeLessThan(0.07);
      expect(share(1.8), kind).toBeGreaterThan(0.08);
      expect(share(1.8), kind).toBeGreaterThan(share(0.2) * 4);
    }
  });

  it("gasps and groans again on a new rising edge, but not on top of one that has only just begun", () => {
    const SR = 16000;
    const render = (s, sec, over) => {
      const l = new Float32Array(Math.round(SR * sec)), r = new Float32Array(l.length);
      s.render(l, r, base(over));
      return stats(l, r).rms;
    };
    for (const [kind, age] of [["gasp", "gaspAge"], ["dismay", "disAge"]]) {
      const on = { [kind]: [1] };
      const s = new CrowdCheerSynth(SR);
      const first = render(s, 0.7, on);
      render(s, 1.5, on);
      const tail = render(s, 0.3, on);
      render(s, 0.008, {});
      const second = render(s, 0.7, on);
      expect(tail, kind).toBeLessThan(first * 0.6);
      expect(second, kind).toBeGreaterThan(first * 0.7);
      // 0.3 s after the last one: the reaction in progress simply carries on
      const quick = new CrowdCheerSynth(SR);
      render(quick, 0.3, on);
      render(quick, 0.008, {});
      render(quick, 0.2, on);
      expect(quick[age], kind).toBeGreaterThan(0.5);
    }
  });
});

describe("EngineAudio crowd reaction kinds", () => {
  it("accepts every cheer and reaction kind without throwing and drives the reaction state", () => {
    vi.stubGlobal("AudioContext", SilentContext);
    const audio = new EngineAudio();
    audio.start();
    for (const kind of ["record", "beat_ghost", "overtake_p1", "overtake", "pb", "start", "sector",
      "gasp", "dismay", "panic", "chant", "lead", "finish", "unknown_kind"]) {
      expect(() => audio.triggerCrowdCheer(kind, 1.0, 0.3)).not.toThrow();
      expect(() => audio.triggerCrowdCheer(kind, NaN, Infinity)).not.toThrow();
    }
    expect(audio._crowdGasp).toBeGreaterThan(0.5);
    expect(audio._crowdDismay).toBeGreaterThan(0.5);
    expect(audio._crowdPanic).toBeGreaterThan(0.5);
    expect(audio._crowdChant).toBeGreaterThan(0.5);
    const vis = audio.updateCrowd({ excite: 0.4, applause: 0.3, proximity: 0.9, pan: 0.2, cockpit: 0, doppler: 1 }, 0.016);
    expect(Number.isFinite(vis)).toBe(true);
    audio.stopCrowdCheer();
    expect(audio._crowdGasp).toBe(0);
    expect(audio._crowdDismay).toBe(0);
    expect(audio._crowdPanic).toBe(0);
    expect(audio._crowdChant).toBe(0);
  });

  it("gasp is a reaction, not a cheer: it hushes the bed instead of raising the cheer visual", () => {
    vi.stubGlobal("AudioContext", SilentContext);
    const audio = new EngineAudio();
    audio.start();
    audio.triggerCrowdCheer("gasp", 1.0, -0.6);
    expect(audio._crowdBurst).toBe(0);
    expect(audio._crowdVisual).toBe(0);
    expect(audio._crowdShock).toBeGreaterThan(0.5);
    // Reactions decay away over a few seconds
    for (let i = 0; i < 600; i++) audio.updateCrowd({ excite: 0.2, proximity: 0.8 }, 0.016);
    expect(audio._crowdGasp).toBe(0);
  });

  it("wires gasp/dismay/panic/chant worklet params, dipping to 0 to retrigger a fresh gasp, and holds the chant", async () => {
    const created = [];
    class FakeWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new AutoParamMap();
        created.push(this);
      }
      connect(dest) { return dest; }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = { addModule: vi.fn(async () => {}) };
    });
    const audio = new EngineAudio();
    audio.start();
    await audio.ready;
    expect(audio.crowdWorklet?.name).toBe("ar01-crowd");
    const p = audio.crowdWorklet.parameters;
    const opts = { excite: 0.5, applause: 0.3, proximity: 0.9, pan: 0, cockpit: 0, doppler: 1 };

    audio.triggerCrowdCheer("gasp", 1.0, 0.5);
    audio.updateCrowd(opts, 0.016);
    const g = p.get("gasp");
    expect(g.history).toContain(0);
    expect(g.value).toBeGreaterThan(0.5);
    expect(p.get("pan").value).toBeGreaterThan(0.2);

    audio.triggerCrowdCheer("dismay", 0.9, 0);
    audio.triggerCrowdCheer("panic", 1.1, 0);
    audio.triggerCrowdCheer("chant", 1.0, 0);
    audio.updateCrowd(opts, 0.016);
    expect(p.get("dismay").value).toBeGreaterThan(0.4);
    expect(p.get("panic").value).toBeGreaterThan(0.5);
    expect(p.get("chant").value).toBeGreaterThan(0.5);
    // Chant is held for several seconds
    for (let i = 0; i < 120; i++) audio.updateCrowd(opts, 0.016);
    expect(p.get("chant").value).toBeGreaterThan(0.5);
    // A silent crowd (menu / replay) zeroes every reaction param
    audio.updateCrowd({ silent: true }, 0.016);
    expect(p.get("gasp").value).toBe(0);
    expect(p.get("panic").value).toBe(0);
    expect(p.get("chant").value).toBe(0);
    audio.stopCrowdCheer();
    expect(p.get("dismay").value).toBe(0);
  });

  it("hushes the roar while people gasp or groan, then lets it come back", async () => {
    const { audio, p } = await workletAudio();
    const opts = { excite: 0.6, applause: 0, proximity: 0.9, pan: 0, cockpit: 0, doppler: 1 };
    audio.updateCrowd(opts, 0.016);
    const roar = p.get("excite").value;
    expect(roar).toBeCloseTo(0.6, 5);

    audio.triggerCrowdCheer("gasp", 1.0, 0);
    audio.updateCrowd(opts, 0.016);
    expect(p.get("excite").value).toBeLessThan(roar * 0.65);
    expect(p.get("excite").value).toBeGreaterThan(roar * 0.3); // hushed, not switched off
    for (let i = 0; i < 60 * 8; i++) audio.updateCrowd(opts, 1 / 60);
    expect(p.get("excite").value).toBeCloseTo(roar, 5);

    audio.triggerCrowdCheer("dismay", 1.0, 0);
    audio.updateCrowd(opts, 0.016);
    expect(p.get("excite").value).toBeLessThan(roar * 0.9);
  });

  it("lets every reaction ring for a moment and then really fade to nothing", async () => {
    // Seconds until less than a tenth is left, and the time by which it must be exactly silent
    const spans = { gasp: [2, 4, 8], dismay: [2.5, 5, 10], panic: [5, 9, 18], chant: [7, 11, 16] };
    for (const [kind, [min, max, silent]] of Object.entries(spans)) {
      const { audio, p } = await workletAudio();
      const opts = { excite: 0.4, proximity: 0.9 };
      audio.triggerCrowdCheer(kind, 1.0, 0);
      audio.updateCrowd(opts, 1 / 60);
      const peak = p.get(kind).value;
      expect(peak, kind).toBeGreaterThan(0.7);
      let faded = Infinity, last = peak;
      for (let i = 1; i <= silent * 60; i++) {
        audio.updateCrowd(opts, 1 / 60);
        const v = p.get(kind).value;
        expect(v, kind).toBeLessThanOrEqual(last);
        last = v;
        if (v < peak * 0.1) faded = Math.min(faded, i / 60);
      }
      expect(faded, kind).toBeGreaterThan(min);
      expect(faded, kind).toBeLessThan(max);
      expect(last, kind).toBe(0);
      expect(audio._crowdShock, kind).toBe(0);
    }
  });

  it("restarts a gasp or groan for each new event and never on its own", async () => {
    for (const kind of ["gasp", "dismay"]) {
      const { audio, p } = await workletAudio();
      const opts = { excite: 0.4, proximity: 0.9 };
      audio.updateCrowd(opts, 1 / 60);
      const param = p.get(kind);
      for (let event = 0; event < 3; event++) {
        param.history.length = 0;
        audio.triggerCrowdCheer(kind, 1.0, 0);
        audio.updateCrowd(opts, 1 / 60);
        expect(param.history[0], kind).toBe(0); // the dip the worklet reads as a new rising edge
        expect(param.value, kind).toBeGreaterThan(0.5);
        param.history.length = 0;
        for (let i = 0; i < 60; i++) audio.updateCrowd(opts, 1 / 60);
        expect(Math.min(...param.history), kind).toBeGreaterThan(0.1);
      }
    }
  });

  it("opens a panic with one gasp, and a second shout does not cut the first gasp short", async () => {
    const { audio, p } = await workletAudio();
    const opts = { excite: 0.4, proximity: 0.9 };
    audio.updateCrowd(opts, 1 / 60);
    const gasp = p.get("gasp");
    // app.js sends both for a crash into a stand
    audio.triggerCrowdCheer("gasp", 1.2, 0.4);
    audio.triggerCrowdCheer("panic", 1.2, 0.4);
    audio.updateCrowd(opts, 1 / 60);
    expect(gasp.value).toBeGreaterThan(1);
    gasp.history.length = 0;
    audio.triggerCrowdCheer("panic", 1.0, 0.4);
    audio.updateCrowd(opts, 1 / 60);
    expect(gasp.history).not.toContain(0);

    const alone = await workletAudio();
    alone.audio.triggerCrowdCheer("panic", 1.0, 0.4);
    alone.audio.updateCrowd(opts, 1 / 60);
    expect(alone.p.get("gasp").history).toContain(0);
    expect(alone.p.get("gasp").value).toBeGreaterThan(0.5);
  });

  it("does not play a gasp late because the sound was muted when it happened", async () => {
    const { audio, p } = await workletAudio();
    const opts = { excite: 0.4, proximity: 0.9 };
    audio.updateCrowd(opts, 1 / 60);
    audio.toggleMute();
    audio.triggerCrowdCheer("gasp", 1.0, 0);
    audio.triggerCrowdCheer("dismay", 1.0, 0);
    for (let i = 0; i < 30; i++) audio.updateCrowd(opts, 1 / 60);
    audio.toggleMute();
    p.get("gasp").history.length = 0;
    p.get("dismay").history.length = 0;
    audio.updateCrowd(opts, 1 / 60);
    expect(p.get("gasp").history).not.toContain(0);
    expect(p.get("dismay").history).not.toContain(0);
  });
});
