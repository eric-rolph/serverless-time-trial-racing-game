import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ServiceRecordings } from "../public/js/service-recordings.js";
import { SERVICE } from "../public/js/service-catalog.js";
import { WheelWork } from "../public/js/pit-work-timing.js";

function fixture() {
  const { frames, bytes } = SERVICE.service;
  const param = () => ({ value: 0, setTargetAtTime: vi.fn() });
  const node = () => ({
    connect(next) { return next; }, disconnect() {},
    start: vi.fn(), stop: vi.fn(), playbackRate: param(), gain: param(), pan: param(),
    Q: param(), frequency: param(),
  });
  const ctx = {
    currentTime: 1, state: "running", createBufferSource: node, createGain: node,
    createStereoPanner: node, createBiquadFilter: node,
    decodeAudioData: vi.fn(async () => ({ numberOfChannels: 2, length: frames, duration: frames / 48000 })),
  };
  const get = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(bytes) }));
  const audio = { ctx, trackside: { unlocked: true }, scene: "drive", mix: { master: 1 }, still: false,
    get audible() { return !this.muted && this.ctx.state === "running"; } };
  return { ctx, get, audio, service: new ServiceRecordings(audio, { get }) };
}

afterEach(() => vi.unstubAllGlobals());

describe("service recordings", () => {
  it("keeps the 56 tool cuts within the transfer, decode and guard budgets", () => {
    const { frames, bytes, clips } = SERVICE.service;
    expect(readFileSync(new URL("../public/pit/service.mp3", import.meta.url))).toHaveLength(bytes);
    expect(bytes).toBeLessThanOrEqual(144 * 1024);
    expect(frames * 8).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(Object.keys(clips)).toHaveLength(56);
    expect(frames * 2 * 8).toBeLessThanOrEqual(4 * 1024 * 1024);
    const library = JSON.parse(readFileSync(new URL("../public/listen/catalog.json", import.meta.url), "utf8"));
    const sources = new Map(library.filter(x => x.kind === "Shots" && x.group === "Pit").map(x => [x.id, x]));
    for (const [id, [, count]] of Object.entries(clips)) {
      expect(sources.get(id)?.frames).toBeGreaterThanOrEqual(count);
    }
    let cursor = 0;
    for (const [first, length] of Object.values(clips)) {
      expect(first - cursor).toBeGreaterThanOrEqual(1536);
      expect(length).toBeGreaterThan(2400);
      cursor = first + length;
    }
    expect(frames - cursor).toBeGreaterThanOrEqual(1536);
  });

  it.each([96000, 176400, 192000])("decodes once at 48 kHz on a %i Hz device and keeps the live clock", async rate => {
    const { service, audio, ctx, get } = fixture();
    ctx.sampleRate = rate;
    const { frames } = SERVICE.service;
    const decode = vi.fn(async () => ({
      numberOfChannels: 2, sampleRate: 48000, length: frames, duration: frames / 48000,
    }));
    const make = vi.fn();
    vi.stubGlobal("OfflineAudioContext", class {
      constructor(channels, size, hz) {
        make(channels, size, hz);
        this.sampleRate = hz;
        this.decodeAudioData = decode;
      }
    });
    await service.approach(true);
    await service.prepare();
    expect(make).toHaveBeenCalledExactlyOnceWith(2, 1, 48000);
    expect(decode).toHaveBeenCalledOnce();
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledOnce();
    expect(service.banks.bytes).toBe(frames * 8);
    expect(service.banks.ctx).toBe(ctx);
    ctx.currentTime = 17;
    expect(service.hit("up", 0, true, 17.04, 0)).toBe(true);
    expect(service.voices[0].source.start.mock.calls[0][0]).toBeCloseTo(17.04, 6);
    audio.muted = true;
    service.sync();
    expect(service.banks).toBeNull();
    expect(service.voices).toHaveLength(0);
  });

  it.each([176400, 192000])("falls back without downloading if %i Hz will exceed the cache", async rate => {
    const { service, ctx, get } = fixture();
    ctx.sampleRate = rate;
    for (const impl of [undefined, class { constructor() { throw Error("Unavailable"); } },
      class { sampleRate = rate; decodeAudioData = vi.fn(); }]) {
      vi.stubGlobal("OfflineAudioContext", impl);
      service.approach(false);
      await service.approach(true);
      expect(get).not.toHaveBeenCalled();
      expect(ctx.decodeAudioData).not.toHaveBeenCalled();
      expect(service.hit("open", 0, false, 1, 0)).toBe(false);
    }
  });

  it("retains a bounded native fallback at 96 kHz", async () => {
    const { service, ctx } = fixture();
    ctx.sampleRate = 96000;
    vi.stubGlobal("OfflineAudioContext", undefined);
    const { frames } = SERVICE.service;
    ctx.decodeAudioData.mockResolvedValue({ numberOfChannels: 2, length: 2 * frames, duration: frames / 48000 });
    await service.approach(true);
    expect(service.banks.bytes).toBe(frames * 16);
    expect(service.hit("down", 0, true, 1, 0)).toBe(true);
  });

  it("leaves optional banks cold away from service, before consent, in menus and on metered data", async () => {
    const { audio, ctx, get, service } = fixture();
    await service.approach(false);
    audio.trackside.unlocked = false;
    await service.approach(true);
    audio.trackside.unlocked = true;
    audio.muted = true;
    await service.approach(true);
    audio.muted = false;
    audio.scene = "grid";
    await service.approach(true);
    audio.scene = "drive";
    audio.still = true;
    await service.approach(true);
    audio.still = false;
    audio.mix.master = 0;
    await service.approach(true);
    audio.mix.master = 1;
    ctx.state = "suspended";
    await service.approach(true);
    ctx.state = "running";
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    await service.approach(true);
    expect(get).not.toHaveBeenCalled();
    navigator.connection.saveData = false;
    await service.approach(true);
    expect(get).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith("/pit/service.mp3",
      expect.objectContaining({ credentials: "omit", mode: "same-origin", redirect: "error" }));
    expect(service.banks.bytes).toBe(SERVICE.service.frames * 8);
  });

  it("retries a broken download only on a later approach, never replaying a missed strike", async () => {
    const { service, get, ctx } = fixture();
    get.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) });
    await service.approach(true);
    expect(service.banks.failures).toBe(1);
    expect(service.hit("seat", 0, true, 1, 0)).toBe(false);
    ctx.currentTime += 45;
    for (let i = 0; i < 100; ++i) service.approach(true);
    expect(get).toHaveBeenCalledOnce();
    service.approach(false);
    await service.approach(true);
    expect(get).toHaveBeenCalledTimes(2);
    expect(service.voices).toHaveLength(0);
    expect(service.hit("seat", 0, true, ctx.currentTime, 0)).toBe(true);
  });

  it("drops in-flight decoder output on mute and warms again after unmuting", async () => {
    const { service, audio, ctx } = fixture();
    const decoder = Promise.withResolvers(), started = Promise.withResolvers();
    ctx.decodeAudioData.mockImplementationOnce(() => { started.resolve(); return decoder.promise; });
    const ready = service.approach(true);
    await started.promise;
    audio.muted = true;
    service.sync();
    decoder.resolve({ numberOfChannels: 2, length: SERVICE.service.frames, duration: SERVICE.service.frames / 48000 });
    expect(await ready).toBeNull();
    expect(service.banks).toBeNull();
    audio.muted = false;
    await service.approach(true);
    expect(service.banks.bytes).toBeGreaterThan(0);
  });

  it("uses a single distinct recording per wheel even where all four start together", async () => {
    const { service, ctx } = fixture();
    await service.approach(true);
    for (let stop = 0; stop < 3; ++stop) {
      for (const [name, family] of [["open", /^s_(gunoff_[1-4]|socket_[12])$/],
        ["pull", /^s_wheeloff_/], ["fit", /^s_wheelon_/], ["lock", /^s_(gunon_[1-4]|socket_[34])$/]]) {
        const t = ctx.currentTime + .08;
        for (let k = 0; k < 4; ++k) {
          expect(service.hit(name, k, true, t, 0, 1, .22)).toBe(true);
          const voice = service.voices.at(-1);
          expect(voice.id).toMatch(family);
          expect(voice.source.start).toHaveBeenCalledOnce();
          expect(voice.source.start.mock.calls[0][0]).toBeCloseTo(t);
        }
        expect(service.voices).toHaveLength(4);
        expect(new Set(service.voices.map(v => v.id)).size).toBe(4);
        ctx.currentTime += .4;
      }
    }
  });

  it("alternates jack contact with the timed nitrogen vent without adding another release", async () => {
    const { service, ctx } = fixture();
    await service.approach(true);
    const seen = new Set();
    for (let i = 0; i < 8; ++i) {
      const drop = ctx.currentTime + .055;
      expect(service.hit("down", 0, false, drop, 0)).toBe(true);
      expect(service.voices).toHaveLength(1);
      const voice = service.voices[0];
      expect(voice.id).toMatch(/^s_(jackdrop|airout)_[1-4]$/);
      const vent = voice.id.startsWith("s_airout_");
      const start = drop + (vent ? .025 : 0);
      expect(voice.source.start.mock.calls[0][0]).toBeCloseTo(start, 6);
      expect(voice.first).toBeCloseTo(start, 6);
      expect(voice.end).toBeCloseTo(start + SERVICE.service.clips[voice.id][1] / (48000 * .996), 6);
      seen.add(voice.id);
      ctx.currentTime += 1;
    }
    expect(seen.size).toBe(8);
  });

  it("plays every take with bounded overlap and clears the scheduled gun on pause", async () => {
    const { service, ctx, audio } = fixture();
    await service.approach(true);
    const seen = new Set();
    for (const name of ["up", "rear", "down", "open", "pull", "fit", "lock", "detach", "step", "seat", "fasten"]) {
      for (let i = 0; i < 8; ++i) {
        const n = i % 4;
        const pan = service.place(n, true, null, .7);
        expect(pan).toBe(n % 2 ? .7 : -.7);
        expect(service.hit(name, n, true, ctx.currentTime, pan, 1, .18)).toBe(true);
        seen.add(service.voices.at(-1).id);
        ctx.currentTime += .5;
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(SERVICE.service.clips).sort());
    audio._pose = { x: 0, y: 0, z: 0, rx: -1, ry: 0, rz: 0, set: true };
    expect(service.place(0, false, { x: -10, y: 0, z: 0 }, .4)).toBeCloseTo(.96);
    expect(service.gain).toBeCloseTo(.5);
    for (let i = 0; i < 11; ++i)
      expect(service.hit("lock", i % 4, false, ctx.currentTime + .11, .45, .6, .13)).toBe(i < 10);
    const voices = service.voices.slice();
    audio.scene = "pause";
    service.sync();
    expect(service.voices).toHaveLength(0);
    expect(voices.every(v => v.source.stop.mock.calls.length)).toBe(true);
    expect(service.banks.bytes).toBeGreaterThan(0);
  });
});

it("does not replay a repair after rewinding a service clock, losing the nose or waiting for traffic", () => {
  const work = new WheelWork(), audio = { playRepair: vi.fn() };
  const service = { state: "servicing", repairSec: .65, serviceDuration: 4.05, wingSwapActive: true };
  const step = (t, missing = false) => work.repair({ ...service, serviceElapsed: t }, audio, true, null, missing);
  for (const t of [1, 1.01, 1, 3.4, 3.6, 3.6, 3.4, 3.59, 3.6, 3.8]) step(t, true);
  expect(audio.playRepair.mock.calls.map(c => c[0])).toEqual(["seat", "fasten"]);
  work.reset();
  audio.playRepair.mockClear();
  service.wingSwapActive = false;
  for (const t of [1, 3.4, 3.6]) step(t);
  expect(audio.playRepair.mock.calls.map(c => c[0])).toEqual(["fasten"]);
});
