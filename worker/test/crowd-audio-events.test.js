import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineAudio } from "../public/js/audio.js";
import { CrowdCheerSynth, crowdPlaces, CrowdPlaces, CrowdPlacesSynth, PLACE_EVENTS, PLACE_VOICES, VoiceBank } from "../public/js/crowd-audio.js";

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
  }, 240_000);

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
  }, 240_000);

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

  it("claps together like people: in time, but no two bars alike", () => {
    const SR = 16000, n = SR * 10, l = new Float32Array(n), r = new Float32Array(n);
    new CrowdCheerSynth(SR).render(l, r, base({ chant: [0.8] }));
    const w = SR / 200, e = [];
    for (let i = SR; i + w <= n; i += w) { let s = 0; for (let j = i + 1; j < i + w; j++) s += (l[j] - l[j - 1]) ** 2; e.push(Math.sqrt(s)); }
    const mean = e.reduce((a, b) => a + b) / e.length, x = e.map((v) => v - mean), all = x.reduce((a, v) => a + v * v, 0) / x.length;
    const alike = (from, to) => { let best = 0; for (let k = from; k < to; k++) { let s = 0; for (let i = 0; i + k < x.length; i++) s += x[i] * x[i + k]; best = Math.max(best, s / (x.length - k) / all); } return best; };
    expect(alike(360, 440)).toBeGreaterThan(0.35); // the bar of about two seconds is there
    expect(alike(360, 440)).toBeLessThan(0.9);     // a machine gives 0.98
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

// ---------------------------------------------------------------- places full of people

const EV = Object.fromEntries(PLACE_EVENTS.map((k, i) => [k, i]));
let _bank = null;
/** A synth whose voices are ready. Building them takes a while, so they are shared: nothing writes to a finished bank. */
function placesSynth(seed) {
  const s = new CrowdPlacesSynth(48000, seed);
  if (!_bank) { s.bank.finish(); _bank = s.bank; }
  s.bank = _bank;
  return s;
}
function runPlaces(s, seconds, block = 128) {
  const n = Math.round(seconds * 48000), outs = Array.from({ length: PLACE_VOICES }, () => new Float32Array(n));
  for (let i = 0; i < n; i += block) s.render(outs.map((o) => o.subarray(i, Math.min(n, i + block))), Math.min(block, n - i));
  return outs;
}
const level = (b, a = 0, z = b.length / 48000) => stats(b.subarray(a * 48000, z * 48000), b.subarray(a * 48000, z * 48000)).rms;

describe("VoiceBank", () => {
  it("makes finite, equally loud voices that start and end in silence, a little at a time", () => {
    const b = new VoiceBank(24000);
    expect(b.done).toBe(false);
    let steps = 0;
    while (!b.done && steps++ < 1e6) b.step(1500);
    expect(b.clips.length).toBeGreaterThan(40);
    const loud = [];
    for (const c of b.clips) {
      const d = c.data;
      let e = 0, peak = 0;
      for (let i = 0; i < d.length; i++) { e += d[i] * d[i]; peak = Math.max(peak, Math.abs(d[i])); }
      expect(Number.isFinite(e)).toBe(true);
      expect(peak).toBeLessThanOrEqual(0.96);
      expect(Math.abs(d[0])).toBeLessThan(1e-6);
      expect(Math.abs(d[d.length - 1])).toBeLessThan(1e-6);
      loud.push(Math.sqrt(e / d.length));
    }
    expect(Math.min(...loud)).toBeGreaterThan(0.03);
    expect(Math.max(...loud)).toBeLessThan(0.18);
    // The same voices however large the steps are
    const whole = new VoiceBank(24000);
    whole.finish();
    expect(whole.clips.length).toBe(b.clips.length);
    for (const i of [0, 17, 33, b.clips.length - 1]) expect(whole.clips[i].data).toEqual(b.clips[i].data);
  });
});

describe("CrowdPlacesSynth", () => {
  it("is silent where nobody is, and while nobody has a reason to make a sound", () => {
    const s = placesSynth();
    s.setZone(0, 200, false);
    s.setMood(1, 1, 0, 1, 1, 12000); // a slot that stands for no place
    const o = runPlaces(s, 1);
    for (const b of o) expect(stats(b, b).peak).toBe(0);
    expect(s.idle).toBe(true);
    s.setMood(0, 0.5, 0, 0, 0, 12000);
    expect(s.idle).toBe(false);
  });

  it("plays each event only where it happens, with more people in a stand than in a camp", () => {
    for (const name of PLACE_EVENTS) {
      const count = (size) => { const s = placesSynth(); s.setZone(2, size, size < 20); s.event(2, EV[name], 1); return s; };
      const stand = count(200), camp = count(9);
      if (name === "shout") expect(stand.live).toBeLessThanOrEqual(3); // single voices anywhere
      else expect(stand.live, name).toBeGreaterThan(camp.live);
      expect(camp.live, name).toBeGreaterThan(0);
      const o = runPlaces(stand, 1.5);
      expect(stats(o[2], o[2]).bad).toBe(0);
      expect(stats(o[2], o[2]).peak).toBeLessThanOrEqual(1);
      expect(level(o[2]), name).toBeGreaterThan(0.01);
      expect(level(o[0]) + level(o[1]) + level(o[3])).toBe(0);
    }
  });

  it("never uses one voice twice in a row, and never says the same thing the same way", () => {
    const s = placesSynth(), used = [];
    s.setZone(0, 200, false);
    const grain = s._grain.bind(s);
    s._grain = (z, kind, ...rest) => { const ok = grain(z, kind, ...rest); if (ok) used.push([kind, s.last[kind]]); return ok; };
    for (let i = 0; i < 6; i++) { s.event(0, EV.scream, 1); runPlaces(s, 0.7); }
    const by = new Map();
    let same = 0, all = 0;
    for (const [k, clip] of used) { if (by.has(k)) { all++; if (by.get(k) === clip) same++; } by.set(k, clip); }
    expect(all).toBeGreaterThan(40);
    expect(same / all).toBeLessThan(0.02);
    const take = () => { const t = placesSynth(); return t; };
    const a = take(), first = (a.setZone(0, 200, false), a.event(0, EV.gasp, 1), runPlaces(a, 0.8)[0]);
    runPlaces(a, 3);
    a.event(0, EV.gasp, 1);
    const second = runPlaces(a, 0.8)[0];
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < first.length; i++) { ab += first[i] * second[i]; aa += first[i] ** 2; bb += second[i] ** 2; }
    expect(Math.abs(ab) / Math.sqrt(aa * bb)).toBeLessThan(0.3);
  });

  it("holds a gasp together and lets screams come over seconds", () => {
    const spread = (name) => {
      const s = placesSynth(); s.setZone(0, 200, false); s.event(0, EV[name], 1.2);
      let last = 0;
      for (let i = 0; i < s.gOn.length; i++) if (s.gOn[i]) last = Math.max(last, s.gWait[i] / 48000);
      return last;
    };
    expect(spread("gasp")).toBeLessThan(0.35);
    expect(spread("scream")).toBeGreaterThan(0.9);
  });

  it("murmurs, claps and dies away again", () => {
    const s = placesSynth();
    s.setZone(0, 200, false); s.setZone(1, 9, true);
    s.setMood(0, 0.7, 0, 0, 0, 12000); s.setMood(1, 0.7, 0, 0, 0, 12000);
    const talk = runPlaces(s, 5);
    expect(level(talk[0], 2, 5)).toBeGreaterThan(0.01);
    expect(level(talk[1], 1, 5)).toBeGreaterThan(0.003);
    expect(level(talk[0], 2, 5)).toBeGreaterThan(level(talk[1], 1, 5));
    s.setMood(0, 0, 0, 1, 0, 12000);
    const clap = runPlaces(s, 3);
    expect(level(clap[0], 1, 3)).toBeGreaterThan(level(talk[0], 2, 5));
    s.setMood(0, 0, 0, 0, 0, 12000); s.setMood(1, 0, 0, 0, 0, 12000);
    const end = runPlaces(s, 6);
    expect(level(end[0], 5, 6)).toBe(0);
    expect(s.live).toBe(0); expect(s.idle).toBe(true);
    expect(s.zones[0].talk).toBe(0);
  });

  it("stops people in the middle of a sentence when they gasp", () => {
    const s = placesSynth();
    s.setZone(0, 200, false); s.setMood(0, 0.8, 0, 0, 0, 12000);
    runPlaces(s, 3);
    const talking = s.zones[0].talk;
    expect(talking).toBeGreaterThan(5);
    s.event(0, EV.gasp, 1, 0.2);
    runPlaces(s, 0.15);
    expect(s.zones[0].talk).toBeGreaterThan(0.6 * talking); // the sound has not come over yet
    runPlaces(s, 0.2);
    expect(s.zones[0].talk).toBeLessThan(0.45 * talking);
    runPlaces(s, 6);
    expect(s.zones[0].talk).toBeGreaterThan(0.7 * talking);
  });

  it("lets go of a place within 60 ms, without a click", () => {
    const s = placesSynth();
    s.setZone(0, 200, false); s.setMood(0, 1, 0, 1, 0, 12000);
    const on = runPlaces(s, 2)[0];
    s.setZone(0, 0, false);
    const off = runPlaces(s, 0.2)[0];
    const corner = (b, a, z) => { let m = 0; for (let i = a + 2; i < z; i++) m = Math.max(m, Math.abs(b[i] - 2 * b[i - 1] + b[i - 2])); return m; };
    expect(corner(off, 0, off.length)).toBeLessThan(corner(on, 48000, 96000));
    expect(level(off, 0.1, 0.2)).toBeLessThan(1e-4);
  });

  it("does not depend on the block size", () => {
    const take = (block) => { const s = placesSynth(); s.setZone(0, 100, false); s.setMood(0, 0.8, 0.5, 0.5, 0.4, 9000); s.event(0, EV.ooh, 1, 0.1); return runPlaces(s, 1, block)[0]; };
    expect(take(128)).toEqual(take(64));
  });
});

/** Worklet nodes that keep their messages, so the wiring of the places can be read. */
async function placesAudio() {
  const posts = {}, params = {};
  vi.stubGlobal("AudioWorkletNode", class {
    constructor(_, name) {
      const log = posts[name] = [];
      this.port = { postMessage: (m) => log.push(m) };
      this.parameters = params[name] = new AutoParamMap();
    }
    connect(dest) { return dest; }
    disconnect() {}
  });
  const panner = () => ({ ...node(), positionX: new Param(), positionY: new Param(), positionZ: new Param() });
  vi.stubGlobal("AudioContext", class extends SilentContext {
    audioWorklet = { addModule: vi.fn(async () => {}) };
    createPanner = panner;
  });
  const audio = new EngineAudio();
  audio.start();
  await audio.ready;
  audio.setListenerPose(0, 1.5, 0, 0, 0, -1);
  const step = (seconds, opts = {}) => {
    for (let i = 0; i < seconds * 60; i++) { audio.ctx.currentTime += 1 / 60; audio.updateCrowd({ excite: 0.4, applause: 0, proximity: 0.8, ...opts }, 1 / 60); }
  };
  return { audio, log: posts["ar01-crowd-places"], p: params["ar01-crowd-places"], step };
}
const ZONES = {
  center: { x: 0, z: 0 }, width: 10,
  stands: [
    { x: 30, y: 0, z: 0, rx: 0, rz: 1, fx: 1, fz: 0, halfL: 40, depth: 10, isMain: true, tiers: 5, soft: false },
    { x: -80, y: 2, z: 0, rx: 0, rz: 1, fx: -1, fz: 0, halfL: 20, depth: 6, soft: true },
  ],
  fans: [{ x: 0, z: 60, ox: 0, oz: 1 }],
  camps: [{ x: 5, y: 1, z: -12, ox: 0, oz: -1 }, { x: 400, z: 400, ox: 0, oz: -1 }],
};

describe("EngineAudio crowd places", () => {
  it("leaves still stand coordinates alone and snaps all three when assigning another stand", () => {
    const axis = () => ({ setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn() });
    const pan = { positionX: axis(), positionY: axis(), positionZ: axis() };
    const s = { pan, x: 1, y: 2, z: 3 };
    const move = (t, snap = false) => CrowdPlaces.prototype._move(s, t, snap);
    move(1, true);
    for (let i = 0; i < 60; i++) move(1 + i/60);
    for (const p of Object.values(pan)) expect(p.setTargetAtTime).not.toHaveBeenCalled();
    s.x = 3;
    move(2);
    move(2.1);
    expect(pan.positionX.setTargetAtTime).toHaveBeenCalledExactlyOnceWith(3, 2, .03);
    expect(pan.positionY.setTargetAtTime).not.toHaveBeenCalled();
    expect(pan.positionZ.setTargetAtTime).not.toHaveBeenCalled();
    move(3, true);
    for (const p of Object.values(pan)) {
      expect(p.setValueAtTime).toHaveBeenCalledTimes(2);
      expect(p.cancelScheduledValues).toHaveBeenLastCalledWith(3);
    }
  });

  it("reads stands, fan zones and camps from the zones of the track", () => {
    const list = crowdPlaces(ZONES);
    expect(list).toHaveLength(5);
    expect(list.filter((p) => p.camp)).toHaveLength(2);
    expect(list[0].size).toBeGreaterThan(list[1].size);
    for (const p of list) for (const k of ["x", "y", "z", "half", "back", "size"]) expect(Number.isFinite(p[k])).toBe(true);
    expect(crowdPlaces(null)).toEqual([]);
    expect(crowdPlaces({})).toEqual([]);
  });

  it("gives the four signals to the nearest places and moves them on", async () => {
    const { audio, log, p, step } = await placesAudio();
    audio.setCrowdZones(ZONES);
    step(0.5);
    const on = log.filter((m) => m.k === "zone" && m.size > 0);
    expect(on).toHaveLength(4); // the camp at 400 m is out of earshot
    expect(on[0]).toMatchObject({ camp: true, size: 9 });
    expect(p.get("murmur0").value).toBeGreaterThan(0.2);
    expect(p.get("cut0").value).toBeGreaterThan(p.get("cut3").value); // the nearest is the clearest
    const slot = audio.places.slots.find((s) => audio.places.list[s.place].size === on[1].size);
    expect(slot.pan.positionX.value).toBeCloseTo(34, 5); // four metres up the rows of the stand beside us
    log.length = 0;
    audio.setListenerPose(400, 1.5, 390, 0, 0, -1);
    step(1);
    expect(log.filter((m) => m.k === "zone" && m.size === 0)).toHaveLength(4);
    expect(log.filter((m) => m.k === "zone" && m.size > 0)).toHaveLength(1);
  });

  it("answers a crash in grades and only where it can be seen", async () => {
    const { audio, log, step } = await placesAudio();
    audio.setCrowdZones(ZONES);
    step(0.5);
    const at = { x: 26, y: 0, z: 0 }, got = [];
    for (const g of [-1, 0, 1, 2, 3]) {
      log.length = 0;
      audio.ctx.currentTime += 40;
      audio.crowdIncident(g, at, 0.3);
      got.push(new Set(log.filter((m) => m.k === "event").map((m) => PLACE_EVENTS[m.kind])));
    }
    expect([...got[0]]).toEqual([]);
    expect([...got[1]]).toEqual(["ooh"]);
    expect(got[2].has("gasp")).toBe(true);
    expect(got[2].has("scream")).toBe(false);
    expect(got[3].has("gasp")).toBe(true);
    expect(got[4].has("scream")).toBe(true);
    const main = audio.places.slots.findIndex((s) => audio.places.list[s.place]?.size > 200);
    const far = audio.places.slots.findIndex((s) => audio.places.list[s.place]?.x === -80);
    const loud = (z) => Math.max(0, ...log.filter((m) => m.k === "event" && m.z === z).map((m) => m.amount));
    expect(loud(main)).toBeGreaterThan(1.8 * loud(far));
  });

  it("goes quiet after a bad crash, worries, and is relieved when the driver waves", async () => {
    const { audio, log, p, step } = await placesAudio();
    audio.setCrowdZones(ZONES);
    step(1);
    const before = p.get("murmur0").value;
    audio.crowdIncident(3, { x: 26, y: 0, z: 0 });
    step(9);
    expect(p.get("murmur0").value).toBeLessThan(0.2 * before);
    expect(p.get("worry0").value).toBeGreaterThan(0.8);
    expect(audio._campRadios[0].level).toBeLessThan(0.1); // somebody turned the music down
    log.length = 0;
    audio.crowdRelief(1);
    expect(log.some((m) => m.k === "event" && PLACE_EVENTS[m.kind] === "relief")).toBe(true);
    step(6);
    expect(p.get("murmur0").value).toBeGreaterThan(0.6 * before);
    expect(p.get("worry0").value).toBeLessThan(0.1);
  });

  it("follows the hush of crowd-life when it is given one, and never stays quiet for ever by itself", async () => {
    const { audio, p, step } = await placesAudio();
    audio.setCrowdZones(ZONES);
    step(1, { hush: 0 });
    const before = p.get("murmur0").value;
    step(4, { hush: 1 });
    expect(p.get("murmur0").value).toBeLessThan(0.2 * before);
    step(8, { hush: 0 });
    expect(p.get("murmur0").value).toBeCloseTo(before, 1);
    audio.crowdIncident(3);
    step(50);
    expect(p.get("murmur0").value).toBeCloseTo(before, 1);
  });

  it("forgets the places of the last track", async () => {
    const { audio, log, step } = await placesAudio();
    audio.setCrowdZones(ZONES);
    step(0.5);
    log.length = 0;
    audio.setCrowdZones(null);
    step(0.5);
    expect(log.filter((m) => m.k === "zone").every((m) => m.size === 0)).toBe(true);
    expect(audio._campRadios).toHaveLength(0);
  });
});
