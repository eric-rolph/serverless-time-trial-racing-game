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
  it("keeps the 21 tool cuts within the transfer, decode and guard budgets", () => {
    const { frames, bytes, clips } = SERVICE.service;
    expect(readFileSync(new URL("../public/pit/service.mp3", import.meta.url))).toHaveLength(bytes);
    expect(bytes).toBeLessThanOrEqual(144 * 1024);
    expect(frames * 8).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(Object.keys(clips)).toHaveLength(21);
    let cursor = 0;
    for (const [first, length] of Object.values(clips)) {
      expect(first - cursor).toBeGreaterThanOrEqual(1536);
      expect(length).toBeGreaterThan(2400);
      cursor = first + length;
    }
    expect(frames - cursor).toBeGreaterThanOrEqual(1536);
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

  it("plays every take with bounded overlap and clears the scheduled gun on pause", async () => {
    const { service, ctx, audio } = fixture();
    await service.approach(true);
    const seen = new Set();
    for (const name of ["up", "rear", "down", "open", "pull", "fit", "lock", "detach", "step", "seat", "fasten"]) {
      for (let n = 0; n < 4; ++n) {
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
