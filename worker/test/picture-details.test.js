import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (name) => readFileSync(new URL(`../public/js/${name}.js`, import.meta.url), "utf8");

describe("single wrong pixels", () => {
  it("keeps the colour of a leaf at the rim of its triangle within what a leaf can have", () => {
    // Beyond the rim the values of the corners run on: unbounded, one pixel of a far spruce lit up in neon green
    const trees = source("nature-trees"), used = trees.split("\n").filter((l) => /diffuseColor = |tOpen = /.test(l));
    expect(used.length).toBeGreaterThan(3);
    for (const line of used) expect(line).not.toMatch(/\bvTree\.z\b|\bvTreeTint\.rgb\b/);
    expect(trees).toMatch(/#define TREE_OPEN clamp\(vTree\.z, 0\.0, 1\.0\)/);
    expect(trees).toMatch(/#define TREE_TINT clamp\(vTreeTint\.rgb, 0\.0, /);
  });

  it("does not sharpen what the lens or the shutter has softened", () => {
    // The sharpening measures the picture before both: at full strength it stamps the grain of the still road on the smeared one
    const chain = source("postprocess");
    expect(chain).toMatch(/smeared = clamp\(streak\.a, 0\.0, 1\.0\);/);
    expect(chain).toMatch(/float still = \(1\.0 - dofAmt\) \* \(1\.0 - smeared\);/);
    expect(chain).toMatch(/lobe = -lobeLimit \* rcasScale \* still;/);
  });

  it("draws nothing on the visor that is a square", () => {
    expect(source("postprocess")).not.toMatch(/microSpark/);
  });
});
