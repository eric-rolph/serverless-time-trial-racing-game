import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, holdExtras, onRetry, PATIENCE, picture, sceneryImage, stageScenery, stageSceneryWith, startFirst } from "../public/js/loader.js";
import { fetchPacked } from "../public/js/packed.js";
import { guardFrames, letLostObjectsGo } from "../public/js/frame-guard.js";
import { gzipSync } from "node:zlib";

const bytes = new Uint8Array([1, 2, 3, 4]);
const good = () => new Response(bytes, { headers: { "content-type": "application/wasm", "x-sim-hash": "abc" } });
/** A request that is never answered, but can be given up. */
const silent = (_, { signal }) => new Promise((_ok, no) => signal.addEventListener("abort", () => no(signal.reason)));
const dropped = () => new Response(new ReadableStream({ start(c) { c.enqueue(bytes); }, pull(c) { c.error(new TypeError("network error")); } }));

describe("optional scenery", () => {
  afterEach(() => { vi.unstubAllGlobals(); stageSceneryWith(null); });

  it("decodes the fetched bytes once and keeps colour and alpha data", async () => {
    const image = { width: 128, height: 128 }, bitmap = vi.fn(async () => image);
    vi.stubGlobal("fetch", vi.fn(good));
    vi.stubGlobal("createImageBitmap", bitmap);
    expect(await sceneryImage("textures/picture.webp")).toBe(image);
    expect(bitmap).toHaveBeenCalledTimes(1);
    const [blob, options] = bitmap.mock.calls[0];
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    expect(options).toEqual({ colorSpaceConversion: "none", premultiplyAlpha: "none" });
  });

  it("waits for the image element on browsers that reject bitmap options", async () => {
    const decode = vi.fn(async () => {});
    vi.stubGlobal("fetch", vi.fn(good));
    vi.stubGlobal("createImageBitmap", async () => { throw Error("unsupported"); });
    vi.stubGlobal("Image", class { decode = decode; });
    const image = await sceneryImage("textures/picture.webp");
    expect(image.src).toMatch(/^blob:/);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("keeps uploads in order across sets and recovers from a failed upload", async () => {
    const fake = () => ({ dispose: vi.fn(), image: { close: vi.fn() } });
    const a = fake(), b = fake(), c = fake(), d = fake(), order = [];
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    stageSceneryWith(async t => {
      order.push(t);
      if (t === a) await hold;
      if (t === b) throw Error("lost");
    });
    const first = stageScenery([a, b, c]), second = stageScenery([d]);
    await Promise.resolve();
    expect(order).toEqual([a]);
    release();
    await expect(first).rejects.toThrow("lost");
    expect(await second).toEqual([d]);
    expect(order).toEqual([a, b, d]);
    for (const t of [a, b, c]) {
      expect(t.dispose).toHaveBeenCalledOnce();
      expect(t.image.close).toHaveBeenCalledOnce();
    }
    expect(d.dispose).not.toHaveBeenCalled();
  });

  it("uses the normal draw path without a renderer", async () => {
    const set = [{}];
    expect(await stageScenery(set)).toBe(set);
  });
});

describe("downloads on a bad connection", () => {
  let asked, answers;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    asked = 0;
    vi.stubGlobal("fetch", async (url, options) => { const f = answers[Math.min(asked++, answers.length - 1)]; return f(url, options); });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); onRetry(null); });
  const settle = async (promise) => {
    let out;
    promise.then((v) => { out = { v }; }, (e) => { out = { e }; });
    let waited = 0;
    for (; !out && waited < 200_000; waited += 500) { await vi.advanceTimersByTimeAsync(500); await new Promise((r) => setImmediate(r)); }
    return { ...out, waited };
  };

  it("gives a silent request up after 15 seconds and makes it again", async () => {
    answers = [silent, good];
    const { v, waited } = await settle(get("/api/track/current"));
    expect(new Uint8Array(await v.arrayBuffer())).toEqual(bytes);
    expect(v.headers.get("x-sim-hash")).toBe("abc");
    expect(waited).toBeGreaterThanOrEqual(PATIENCE.quiet);
    expect(waited).toBeLessThan(PATIENCE.quiet + 2500);
  });

  it("waits longer each time for a server that is busy, and says so", async () => {
    const told = [];
    onRetry((turn, of) => told.push([turn, of]));
    answers = [() => new Response("", { status: 503 }), () => new Response("", { status: 503 }), good];
    const { v, waited } = await settle(get("/x"));
    expect(v.ok).toBe(true);
    expect(told).toEqual([[2, 4], [3, 4]]);
    expect(waited).toBeGreaterThanOrEqual(4000);
    expect(waited).toBeLessThan(6000);
  });

  it("asks again when the connection drops in the middle of a file", async () => {
    answers = [dropped, good];
    const { v } = await settle(get("/x"));
    expect((await v.arrayBuffer()).byteLength).toBe(4);
    expect(asked).toBe(2);
  });

  it("does not wait for an answer that cannot change, and gives up in the end", async () => {
    answers = [() => new Response("", { status: 404 })];
    expect((await settle(get("/x"))).v.status).toBe(404);
    expect(asked).toBe(1);
    asked = 0; answers = [() => { throw new TypeError("offline"); }];
    const { e, waited } = await settle(get("/x"));
    expect(e.message).toBe("offline");
    expect(asked).toBe(4);
    expect(waited).toBeLessThan(14_000);
    asked = 0; answers = [() => new Response("", { status: 503 })];
    expect((await settle(get("/x"))).v.status).toBe(503);
  });

  it("does not keep the start waiting for an extra, and never mentions it", async () => {
    const told = vi.fn();
    onRetry(told);
    answers = [() => new Response("", { status: 503 })];
    const { e, waited } = await settle(picture("/textures/x.webp", async () => "never"));
    expect(e.message).toContain("503");
    expect(waited).toBeLessThan(2500);
    expect(told).not.toHaveBeenCalled();
  });

  it("unpacks what travels packed", async () => {
    answers = [() => new Response(gzipSync(bytes))];
    // Native decompression runs outside the fake timer queue. Await its
    // completion instead of racing a fixed number of event loop turns.
    const unpacked = await fetchPacked("/models/x.glb");
    expect(new Uint8Array(unpacked)).toEqual(bytes);
    expect(asked).toBe(1);
  });
});

describe("what is only seen later", () => {
  it("waits for the start where the page says so, and for nothing where nobody does", async () => {
    const seen = [];
    await startFirst().then(() => seen.push("a test, a tool"));
    const go = holdExtras();
    const later = startFirst().then(() => seen.push("people"));
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["a test, a tool"]);
    go();
    await later; await startFirst();
    expect(seen).toEqual(["a test, a tool", "people"]);
  });
});

describe("a frame that fails", () => {
  afterEach(() => vi.restoreAllMocks());
  function screen(draw) {
    const error = vi.spyOn(console, "error").mockImplementation(() => {}), waiting = [], stopped = vi.fn();
    const guard = guardFrames(draw, stopped, (f) => waiting.push(f));
    return { guard, stopped, error, waiting, tick: (n) => { while (n-- > 0) waiting.shift()?.(0); } };
  }

  it("is skipped when the next one works", () => {
    let n = 0;
    const s = screen(() => { if (n++ % 2) throw new Error("now and then"); });
    s.tick(100);
    expect(n).toBe(100);
    expect(s.stopped).not.toHaveBeenCalled();
    expect(s.error).toHaveBeenCalledTimes(1);
  });

  it("stops the game after three in a row, once, and lets it go on", () => {
    let broken = true, n = 0;
    const s = screen(() => { n++; if (broken) throw new Error("for good"); });
    s.tick(50);
    expect(n).toBe(3);
    expect(s.stopped).toHaveBeenCalledTimes(1);
    expect(s.guard.running).toBe(false);
    broken = false;
    s.guard.go(); s.guard.go();
    s.tick(10);
    expect(n).toBe(13);
    expect(s.waiting).toHaveLength(1);
    expect(s.stopped).toHaveBeenCalledTimes(1);
  });
});

describe("a lost picture", () => {
  it("deletes only what was made after it, also when the picture is lost twice", () => {
    const deleted = [];
    class Card { createBuffer() { return {}; } deleteBuffer(b) { deleted.push(b); } createShader(type) { return { type }; } deleteShader(s) { deleted.push(s); } }
    const gl = new Card(), old = gl.createBuffer();
    letLostObjectsGo(gl);
    const fresh = gl.createBuffer(), shader = gl.createShader(35633);
    expect(shader.type).toBe(35633);
    gl.deleteBuffer(old); gl.deleteBuffer(null);
    expect(deleted).toEqual([]);
    gl.deleteBuffer(fresh); gl.deleteShader(shader);
    expect(deleted).toEqual([fresh, shader]);
    const between = gl.createBuffer();
    letLostObjectsGo(gl);
    const last = gl.createBuffer();
    gl.deleteBuffer(between); gl.deleteBuffer(last);
    expect(deleted).toEqual([fresh, shader, last]);
  });
});
