import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGisDem } from "../public/js/assets.js";

const SITES = [
  { id: "alpine", minPeak: 200 },
  { id: "eifel", minPeak: 120 },
  { id: "moab", minPeak: 150 },
];

describe("Real 30m GIS mountain assets", () => {
  it.each(SITES)("parses baked $id DEM binary with valid elevation relief and companion WebP maps", ({ id, minPeak }) => {
    const demBytes = readFileSync(new URL(`../public/textures/gis/${id}_dem.bin`, import.meta.url));
    const buf = demBytes.buffer.slice(demBytes.byteOffset, demBytes.byteOffset + demBytes.byteLength);
    const dem = parseGisDem(buf);
    expect(dem).not.toBeNull();
    expect(dem.cols).toBe(768);
    expect(dem.rows).toBe(64);
    expect(dem.rInOffset).toBeGreaterThanOrEqual(150);
    expect(dem.rOutOffset).toBeGreaterThanOrEqual(1200);
    expect(dem.heights).toHaveLength(768 * 64);

    let minH = Infinity, maxH = -Infinity;
    for (let i = 0; i < dem.heights.length; i++) {
      const h = dem.heights[i];
      expect(Number.isFinite(h)).toBe(true);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    expect(minH).toBeLessThan(0);
    expect(maxH).toBeGreaterThanOrEqual(minPeak);

    for (const suffix of ["norm", "geo"]) {
      const webp = readFileSync(new URL(`../public/textures/gis/${id}_${suffix}.webp`, import.meta.url));
      expect(webp.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(webp.subarray(8, 12).toString("ascii")).toBe("WEBP");
      expect(webp.byteLength).toBeGreaterThan(20_000);
    }
  });

  it("rejects truncated or non-GDM1 buffers cleanly", () => {
    expect(parseGisDem(new ArrayBuffer(8))).toBeNull();
    const bad = new ArrayBuffer(64);
    new Uint8Array(bad).set([0x42, 0x41, 0x44, 0x31]);
    expect(parseGisDem(bad)).toBeNull();
  });
});
