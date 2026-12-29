import { describe, it, expect, vi } from "vitest";
import { RecordingBanks } from "../public/js/recording-banks.js";

const data = new Uint8Array([1, 2, 3, 4]);
const get = async () => new Response(data);
const ctx = (rate = 48000) => ({
  sampleRate: rate, currentTime: 1, state: "running",
  decodeAudioData: async () => ({ length: rate, numberOfChannels: 2, duration: 1 }),
});
const manifest = Object.fromEntries(Array.from({ length: 18 }, (_, i) => ["bank" + i, {
  bytes: 4, frames: 48000, clips: { ["call" + i]: [6000, 24000] },
}]));
const create = (overrides = {}, audio = ctx()) => new RecordingBanks(audio, "/audio-bank/", manifest, { get, ...overrides });

describe("Bounded on-demand recording cache", () => {
  it("charges actual mono bytes only when the bank and decoder agree", async () => {
    const one = { m: { ...manifest.bank1, channels: 1 } };
    const mono = { ...ctx(), decodeAudioData: async () => ({ length: 48000, numberOfChannels: 1, duration: 1 }) };
    const bank = new RecordingBanks(mono, "/audio-bank/", one, { get, limit: 48000 * 4 });
    expect(await bank.warm("m")).toBeTruthy();
    expect(bank.bytes).toBe(48000 * 4);
    const wrong = new RecordingBanks(ctx(), "/audio-bank/", one, { get });
    expect(await wrong.warm("m")).toBeNull();
    expect(wrong.bytes).toBe(0);
    expect(await create({}, mono).warm("bank1")).toBeNull();
  });

  it.each(["https://other.example/", "/", "//cdn/", "/../", "/f/1234567890/x/../../"])("rejects %s", root => {
    expect(() => new RecordingBanks(ctx(), root, {})).toThrow();
  });
  it("validates keys, exact integer bounds, duplicates and budgets before any fetch", () => {
    for (const meta of [
      { "one/other": manifest.bank1 }, { constructor: manifest.bank1 },
      { a: manifest.bank1, b: manifest.bank1 },
      ...[{ channels: 3 }, { channels: 0 }, { channels: "1" }, { bytes: 0 }, { frames: NaN }, { frames: 60 * 48000 + 1 }, { bytes: 8e6 },
        ...[[0], [0, 2, 3], [0.1, 35], [-1, 42], [0, 0], [0, 48001], [500, 48000]].map(a => ({ clips: { a } })),
      ].map(changes => ({ a: { ...manifest.bank1, ...changes } })),
    ]) expect(() => new RecordingBanks(ctx(), "/f/1234567890/voices/", meta)).toThrow();
    for (const opts of [{ parallel: 0 }, { limit: Infinity }, { timeout: -2 }]) expect(() => create(opts)).toThrow();
  });
  it.each([44100, 48000])("exposes instant seconds after decode at %d without deferred playback", async rate => {
    const fetch = vi.fn(get), banks = create({ get: fetch }, ctx(rate));
    expect(banks.clip("call3")).toBeNull();
    for (const id of ["bad", "__proto__", "toString"]) expect(await banks.warm(id)).toBeNull();
    const request = banks.request("call3");
    expect(banks.warm("bank3", 5)).toBe(request);
    expect(banks.clip("call3")).toBeNull();
    const buffer = await request;
    expect(banks.clip("call3")).toEqual({ buffer, id: "call3", key: "bank3", offset: 0.125, duration: 0.5 });
    expect(await banks.request("call3")).toBe(buffer);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("/audio-bank/bank3.mp3", expect.objectContaining({
      redirect: "error", credentials: "omit", mode: "same-origin",
    }));
    expect(banks.bytes).toBe(rate * 8);
    banks.close();
    expect(banks.bytes).toBe(0);
    expect(banks.clip("call3")).toBeNull();
    expect(await banks.request("call3")).toBeNull();
  });
  it("honors pinned warnings and touches LRU only on use, including after a clip lookup", async () => {
    const b = create({ pinned: ["bank0"], limit: 48000 * 8 * 3 });
    for (const key of ["bank0", "bank1", "bank2"]) await b.warm(key);
    const active = b.clip("call1");
    await b.warm("bank3");
    expect(b.evictions).toBe(1);
    expect(b.peek("bank2")).toBeNull();
    expect(b.peek("bank0")).toBeTruthy();
    expect(b.peek("bank1")).toBe(active.buffer);
    b.close();
    expect(active.buffer.duration).toBe(1);
    const tiny = create({ pinned: ["bank0"], limit: 48000 * 8 });
    await tiny.warm("bank0");
    expect(await tiny.warm("bank1")).toBeNull();
    expect(tiny.peek("bank0")).toBeTruthy();
    expect(tiny.failures).toBe(1);
  });
  it("bounds pending jobs, boosts shared requests, rejects the least urgent waiter and respects concurrency", async () => {
    const starts = [];
    let release;
    const block = new Promise(done => { release = done; });
    const b = create({ get: async url => { starts.push(url); await block; return get(); } });
    const waiting = Array.from({ length: 16 }, (_, i) => b.warm("bank" + i));
    expect(starts).toHaveLength(2);
    expect(b.warm("bank15", 2)).toBe(waiting[15]);
    expect(await b.warm("bank16")).toBeNull();
    const urgent = b.warm("bank17", 5);
    expect(await waiting[2]).toBeNull();
    expect(b.jobs.size).toBe(16);
    release();
    await Promise.all([...waiting, urgent]);
    expect(starts.slice(2, 4)).toEqual(["/audio-bank/bank17.mp3", "/audio-bank/bank15.mp3"]);
    expect(b.jobs.size).toBe(0);
    expect(b.active).toBe(0);
  });
  it("backs off corrupt, redirected, mono, truncated and failed loads in audio time", async () => {
    const audio = ctx();
    const decode = audio.decodeAudioData;
    for (const bad of [
      () => new Response("", {status: 404}), () => ({ok: true, redirected: true}),
      () => new Response(data, {headers: {"Content-Length": "10000000"}}),
      () => new Response("1"), () => { throw Error("offline"); },
      () => { audio.decodeAudioData = async () => ({ ...await decode(), numberOfChannels: 1 }); return get(); },
      () => { audio.decodeAudioData = async () => ({ ...await decode(), duration: 0.98 }); return get(); },
    ]) {
      const send = vi.fn(get).mockImplementationOnce(bad), b = create({ get: send }, audio);
      expect(await b.request("call0")).toBeNull();
      expect(b.failures).toBe(1);
      expect(await b.request("call0")).toBeNull();
      expect(send).toHaveBeenCalledOnce();
      audio.currentTime += 30;
      audio.decodeAudioData = decode;
      expect(await b.request("call0")).toBeTruthy();
    }
  });
  it("times out a stalled fetch and frees the slot", async () => {
    vi.useFakeTimers();
    try {
      const b = create({ parallel: 1, timeout: 90, get: vi.fn(get).mockImplementationOnce(
        (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("aborted")))),
      ) });
      const stuck = b.request("call0"), next = b.request("call1");
      await vi.advanceTimersByTimeAsync(95);
      expect(await stuck).toBeNull();
      expect(await next).toBeTruthy();
      expect(b.active).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("uses playback time for retry after a failed or wrong-rate offline decode", async () => {
    const live = ctx(96000), decoder = ctx();
    decoder.currentTime = 0;
    const good = { ...await decoder.decodeAudioData(), sampleRate: 48000 };
    decoder.decodeAudioData = vi.fn().mockRejectedValueOnce(Error("decode"))
      .mockResolvedValueOnce({ ...good, sampleRate: 96000 }).mockResolvedValue(good);
    const b = create({ decoder }, live);
    for (let n = 1; n <= 2; n++) {
      expect(await b.request("call0")).toBeNull();
      expect(b.bytes).toBe(0);
      live.currentTime += 29;
      expect(await b.request("call0")).toBeNull();
      expect(decoder.decodeAudioData).toHaveBeenCalledTimes(n);
      live.currentTime++;
    }
    expect(await b.request("call0")).toBe(good);
    expect(b.bytes).toBe(48000 * 8);
    expect(b.failures).toBe(2);
  });

  it.each([false, true])("closing while decoding cannot revive a radio, separate decoder %s", async separate => {
    const c = ctx(), live = separate ? ctx(96000) : c;
    let release, started;
    const ready = new Promise(done => { started = done; });
    const decode = c.decodeAudioData;
    c.decodeAudioData = () => new Promise(done => { release = done; started(); });
    const b = create({ parallel: 1, decoder: separate ? c : undefined }, live);
    const pending = [b.request("call0"), b.request("call1")];
    await ready;
    b.close();
    expect(await Promise.all(pending)).toEqual([null, null]);
    release(await decode());
    await vi.waitFor(() => expect(b.active).toBe(0));
    expect([b.bytes, b.jobs.size, b.cache.size]).toEqual([0, 0, 0]);
  });
});
