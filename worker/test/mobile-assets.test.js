import { afterEach, describe, expect, it, vi } from "vitest";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { mobilePictures } from "../mobile-assets.mjs";
import { TouchControls } from "../public/js/touch-controls.js";

const original = "/f/abc/textures/edge.webp";
const compact = "/f/def/textures/edge.webp";

describe("mobile artwork", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("builds smaller immutable maps without changing the layered ground textures", async () => {
    const dir = await mkdtemp(join(tmpdir(), "apex-pictures-"));
    try {
      const from = join(dir, "src"), to = join(dir, "dist");
      expect(await mobilePictures(from, to)).toEqual({});
      await mkdir(join(from, "textures"), { recursive: true });
      for (const name of ["edge.webp", "ground_turf.webp"]) {
        await copyFile(new URL("../public/textures/" + name, import.meta.url), join(from, "textures", name));
      }
      const map = await mobilePictures(from, to, "/f/abc/textures/");
      expect(Object.keys(map)).toEqual([original]);
      expect(map[original]).toMatch(/^\/f\/[0-9a-f]{16}\/textures\/edge\.webp$/);
      const result = join(to, map[original]);
      expect((await stat(result)).size).toBeLessThan((await stat(join(from, "textures/edge.webp"))).size);
      expect(await sharp(await readFile(result)).metadata()).toMatchObject({ width: 1024, height: 512, hasAlpha: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  async function phone(choice) {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("localStorage", { getItem: () => {
      if (choice === "blocked") throw new Error("storage unavailable");
      return choice;
    } });
    vi.stubGlobal("apexMobilePictures", { [original]: compact });
    vi.stubGlobal("apexBytes", { code: 1, assets: 80, mobileAssets: 43 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("pixels")));
    return Promise.all([import("../public/js/loader.js"), import("../public/js/load-meter.js")]);
  }

  it.each([null, "blocked", "low", "high"])("uses one matching texture and byte count with preference %s", async choice => {
    const [{ picture }, { BYTES }] = await phone(choice);
    const reduced = choice !== "high";
    expect(await picture(original, (_, small) => small)).toBe(reduced);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(reduced ? compact : original);
    expect(BYTES.assets).toBe(reduced ? 43 : 80);
  });

  it("can use the original after a missing variant without doubling requests during overload", async () => {
    const [{ picture }] = await phone(null);
    fetch.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await picture(original, (_, small) => small)).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([compact, original]);
    fetch.mockClear().mockResolvedValueOnce(new Response("", { status: 429 }));
    await expect(picture(original, () => {}, { pauses: [] })).rejects.toThrow("429");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([compact]);
  });
});

describe("touch driving on narrow screens", () => {
  const controls = () => new TouchControls({ setTouch: vi.fn() });

  it("reaches full lock on either side before the finger reaches the brake", () => {
    const pad = controls();
    pad.zone = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 150, right: 150 }) };
    pad.ring = { style: {}, classList: { add() {} }, lastElementChild: { style: {} } };
    pad.steerDown({ clientX: 80, clientY: 400 });
    expect(pad.value.steer).toBe(0);
    pad.steerMove({ clientX: 150 });
    expect(pad.value.steer).toBe(1);
    pad.steerMove({ clientX: 8 });
    expect(pad.value.steer).toBe(-1);
  });

  it("keeps the pressed pedal while crossing the gap, then switches and releases cleanly", () => {
    const pad = controls();
    const pedal = x => ({ getBoundingClientRect: () => ({ left: x, top: 380, right: x + 64, height: 90 }), firstElementChild: { style: {} } });
    pad.gasEl = pedal(242);
    pad.brakeEl = pedal(170);
    pad.pedalDown({ clientX: 255, clientY: 380 });
    pad.pedalMove({ clientX: 236, clientY: 380 });
    expect(pad.value).toMatchObject({ throttle: 1, brake: 0 });
    pad.pedalMove({ clientX: 231, clientY: 380 });
    pad.pedalMove({ clientX: 241, clientY: 380 });
    expect(pad.value).toMatchObject({ throttle: 0, brake: 1 });
    pad.pedalUp();
    expect(pad.value).toMatchObject({ throttle: 0, brake: 0 });
  });
});
