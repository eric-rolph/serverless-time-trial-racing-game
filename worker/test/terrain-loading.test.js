import { afterEach, expect, it, vi } from "vitest";
import { grassTexture, grassNormalMap } from "../public/js/track.js";
import { layersOf } from "../public/js/nature-trees.js";

afterEach(() => vi.unstubAllGlobals());

it("hands off each terrain map once while keeping the canvases and texture lifetimes separate", () => {
  let allocated = 0;
  vi.stubGlobal("document", { createElement: () => {
    const canvas = { getContext: () => ({
      createImageData(w, h) { allocated++; return { data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData(img) { canvas.bytes = img.data.slice(); },
    }) };
    return canvas;
  } });
  const track = {};
  for (const build of [grassTexture, grassNormalMap]) {
    const before = allocated, first = build(track), second = build(track);
    expect(allocated).toBe(before + 1);
    expect(first.source).not.toBe(second.source);
    expect(first.image).not.toBe(second.image);
    expect(first.image.bytes.some(x => x)).toBe(true);
    expect(Buffer.compare(Buffer.from(first.image.bytes), Buffer.from(second.image.bytes))).toBe(0);
    first.image.bytes.fill(0);
    first.dispose();
    expect(second.image.bytes.some(x => x)).toBe(true);
    second.dispose();
    build(track).dispose();
    expect(allocated).toBe(before + 2);
  }
});

it("uploads only the requested rows of a texture strip and packs relief without changing the source", () => {
  const strip = Uint8ClampedArray.of(21, 22, 23, 24, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 25, 26);
  const data = strip.subarray(4, 16);
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({
    drawImage() {}, getImageData() { return { data }; },
  }) }) });
  const image = { width: 1, height: 3 };
  const unmodified = layersOf(image, 3);
  expect(unmodified.image.data.buffer).toBe(data.buffer);
  expect(unmodified.image.data.byteOffset).toBe(4);
  expect(unmodified.image.data.byteLength).toBe(12);
  const relief = layersOf(image, 3, { relief: true });
  expect([...relief.image.data]).toEqual([1, 2, 3, 9, 5, 6, 7, 10]);
  expect([data[3], data[7]]).toEqual([4, 8]);
  unmodified.dispose();
  relief.dispose();
});
