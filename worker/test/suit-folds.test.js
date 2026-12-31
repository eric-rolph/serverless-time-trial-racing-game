import { describe, it, expect } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { FOLD_FILE, FOLD_SIZE, FOLD_TILE, SLEEVE_POSES, SUIT_FOLDS, SUIT_FOLD_GLSL, foldAt, loadSuitFolds } from "../public/js/suit-folds.js";
import { FILES } from "../public/js/load-meter.js";
import { FOREARM_LEN, HUMERUS_LEN } from "../public/js/driver-rig.js";

const PUBLIC = new URL("../public/", import.meta.url);

describe("the simulated folds of the driver's overalls", () => {
  it("lies smooth and open until its picture is there", async () => {
    // No browser here: nothing can be fetched or unpacked, and nothing is thrown for it
    expect(await loadSuitFolds()).toBe(false);
    for (const tile of Object.values(FOLD_TILE)) for (const [u, v] of [[0, 0], [0.37, 0.5], [1.2, 1], [-0.3, 0.2]]) {
      const [high, open] = foldAt(tile, u, v);
      expect(high).toBe(0);
      expect(open).toBe(1);
    }
  });

  it("reads its blank picture as cloth without slope, height or shade, as the shader does", () => {
    // The same sums as apexFold in the shader text, on the one colour that stands in before the strip has come
    const [r, g, b] = [...SUIT_FOLDS.uSuitFolds.value.image.data].map((v) => v / 255), bright = 0.299 * r + 0.587 * g + 0.114 * b;
    const number = (name) => Number(SUIT_FOLD_GLSL.match(new RegExp(name))[1]);
    const slope = (bright - 0.5) * number(/\(vec2\(ya, yb\) - 0\.5\) \* ([\d.]+)/.source);
    const [, low, perBlue, span] = SUIT_FOLD_GLSL.match(/(-[\d.]+) \+ \(0\.5 \+ \(a\.b - ya\) \* ([\d.]+)\) \* ([\d.]+), clamp/).map(Number);
    const open = 0.5 + (r - bright) * number(/clamp\(0\.5 \+ \(a\.r - ya\) \* ([\d.]+)/.source);
    expect(Math.abs(slope)).toBeLessThan(0.02);
    expect(Math.abs(low + (0.5 + (b - bright) * perBlue) * span)).toBeLessThan(0.0002);
    expect(open).toBeGreaterThan(0.97);
  });

  it("has two poses for the sleeve within what an elbow in the car bends, and tiles as long as the limbs", () => {
    expect(SLEEVE_POSES[0]).toBeLessThan(SLEEVE_POSES[1]);
    expect(SLEEVE_POSES[0]).toBeGreaterThan(0.5);
    expect(SLEEVE_POSES[1]).toBeLessThan(1.4);
    // The sleeve's tile runs from the shoulder to the sleeve's end under the glove's cuff
    expect(FOLD_SIZE.sleeve[1]).toBeCloseTo(HUMERUS_LEN + 0.84 * FOREARM_LEN, 4);
    expect(FOLD_TILE.legRight - FOLD_TILE.legLeft).toBe(2);
  });

  it("is one small file that the loading bar counts", () => {
    const file = FOLD_FILE.slice(1);
    expect(FILES).toContain(file);
    const size = statSync(new URL(file, PUBLIC)).size;
    expect(size).toBeGreaterThan(4000);
    expect(size).toBeLessThan(110_000);
    // A RIFF container holding a WebP picture
    const head = readFileSync(new URL(file, PUBLIC)).subarray(0, 12).toString("latin1");
    expect(head.slice(0, 4) + head.slice(8)).toBe("RIFFWEBP");
  });

  it("is read by sleeves and legs with one sampler each", () => {
    for (const file of ["js/car.js", "js/cockpit-interior.js"]) {
      const text = readFileSync(new URL(file, PUBLIC), "utf8");
      expect(text, file).toContain("shader.uniforms.uSuitFolds = SUIT_FOLDS.uSuitFolds");
      expect(text.match(/uniform sampler2D uSuitFolds/g), file).toBeNull(); // only through SUIT_FOLD_GLSL
    }
    expect(SUIT_FOLD_GLSL.match(/uniform sampler2D/g)).toHaveLength(1);
  });

  it("soaks sleeves and legs in rain, and lights neither by night without a source", () => {
    const car = readFileSync(new URL("js/car.js", PUBLIC), "utf8"), tub = readFileSync(new URL("js/cockpit-interior.js", PUBLIC), "utf8");
    for (const [text, file] of [[car, "car.js"], [tub, "cockpit-interior.js"]]) {
      expect(text, file).toContain("uniform float uSuitWet;");
      expect(text, file).toMatch(/diffuseColor\.rgb \*= 1\.0 - 0\.42 \* (sl|lg)Wet/);
    }
    // The display's light on carbon and wheel falls off with distance: no share of it that reaches everything
    expect(car).not.toMatch(/uCockpitNightFill \* \(0\.\d+ \+/);
    // A wet day is not a dark one
    expect(car).not.toContain("wetFill");
    expect(Number(tub.match(/const NIGHT_GLOW = ([\d.]+)/)[1])).toBeLessThan(0.6);
    // Soaked cloth is dark, not glossy: its blots come from one rule, and it gets hardly smoother
    expect(SUIT_FOLD_GLSL).toContain("float apexSoak(vec2 p)");
    for (const text of [car, tub]) {
      expect(text).toContain("apexSoak(");
      expect(Number(text.match(/roughnessFactor \*= 1\.0 - ([\d.]+) \* (?:sl|lg)Wet/)[1])).toBeLessThan(0.1);
    }
  });

  it("never leans a fold's normal away from the eye, nor further than the facet under it allows", () => {
    // A normal that faced away took no light from anywhere: black slits in the crook of the elbow
    const car = readFileSync(new URL("js/car.js", PUBLIC), "utf8"), tub = readFileSync(new URL("js/cockpit-interior.js", PUBLIC), "utf8");
    for (const [text, p] of [[car, "sl"], [tub, "lg"]]) {
      expect(text).toContain(`normal = normalize(normal + ${p}Eye * max(0.0, 0.12 - dot(normal, ${p}Eye)));`);
      expect(text).toContain(`float ${p}Face = max(abs(${p}Det), 0.4 * length(cross(${p}Sx, ${p}Sy)))`);
      expect(text).toContain(`${p}G *= ${p}Most / sqrt(${p}Most * ${p}Most + dot(${p}G, ${p}G) + 1e-20);`);
    }
    // The sleeve's mesh moves as far as the cloth was measured, not further
    expect(car).toContain("transformed += normalize(vec3(position.xy, 1e-4)) * (slUp * smoothstep(");
  });
});
