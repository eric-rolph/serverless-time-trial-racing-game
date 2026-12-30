import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { MOODS, moodFor, moodByKey, sunAheadShare } from "../public/js/track-moods.js";
import { Lighting } from "../public/js/lighting.js";

const dir = new URL("../../assets/tracks/", import.meta.url);
/** The hash the game gives a circuit file. */
const fnv = (bytes) => { let h = 0xcbf29ce484222325n; for (const b of bytes) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n); return h; };
const files = new Map(); // many weeks share one file
for (const name of readdirSync(dir)) {
  const bytes = Uint8Array.from(readFileSync(new URL(`${name}/track.bin`, dir))), hash = fnv(bytes);
  if (!files.has(hash)) files.set(hash, { name, hash, track: parseTrack(bytes.buffer) });
}
const tracks = [...files.values()];

beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }) }) });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("the light of a circuit", () => {
  it("gives circuits different light, and one circuit always the same", () => {
    const seen = {};
    for (let k = 0; k < 30; k++) {
      const hash = fnv(new TextEncoder().encode(String(916936 + k))), { track } = tracks[k % tracks.length];
      const mood = moodFor(hash, track);
      expect(moodFor(hash, track)).toEqual(mood);
      expect(moodFor(BigInt(hash), track).key).toBe(mood.key);
      seen[mood.key] = (seen[mood.key] ?? 0) + 1;
    }
    expect(Object.keys(seen).length, JSON.stringify(seen)).toBeGreaterThanOrEqual(9);
    expect(Math.max(...Object.values(seen)), JSON.stringify(seen)).toBeLessThanOrEqual(5);
  });

  it("holds a night race on about one circuit in eight and spreads the other moods evenly", () => {
    const count = {}, N = 4000, { track } = tracks[0];
    for (let i = 0; i < N; i++) { const { key } = moodFor((BigInt(i) * 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn, track); count[key] = (count[key] ?? 0) + 1; }
    expect(Object.keys(count)).toHaveLength(MOODS.length);
    expect(count["floodlit-night"] / N).toBeGreaterThan(0.10);
    expect(count["floodlit-night"] / N).toBeLessThan(0.15);
    for (const { key } of MOODS) if (key !== "floodlit-night") expect(count[key] / N, key).toBeGreaterThan(0.05);
  });

  it("never sets the driver against a low sun for long, whatever the mood", () => {
    for (const { name, hash, track } of tracks) {
      for (const { key } of MOODS) {
        const mood = moodByKey(key, hash, track);
        expect(mood.el, key).toBeGreaterThanOrEqual(8);
        expect(mood.el, key).toBeLessThanOrEqual(55);
        expect(mood.az >= 0 && mood.az < 360, key).toBe(true);
        if (mood.el < 20) expect(sunAheadShare(track, mood.az), `${name}: ${key}`).toBeLessThanOrEqual(0.15);
      }
    }
  });

  it("keeps rain out of it: every mood is dry, and only the night is dark", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0, 8, 100);
    scene.add(car);
    const lighting = new Lighting(scene, car, []), { hash, track } = tracks[0];
    for (const { key, base } of MOODS) {
      const mood = moodByKey(key, hash, track);
      lighting.setMood(mood);
      lighting.override = "today";
      lighting.update(1);
      expect(lighting.wetness, key).toBe(0);
      expect(lighting.darkness > 0.5, key).toBe(key === "floodlit-night");
      expect(lighting.conditionKey, key).toBe(base);
      const dir = lighting.domeUniforms.sunDir.value;
      // A closed sky lights from above, wherever the sun stands behind it
      expect(Math.asin(dir.y) * 180 / Math.PI, key).toBeCloseTo(base === "overcast" ? 80 : mood.el, 3);
      expect((Math.atan2(dir.z, dir.x) * 180 / Math.PI + 360) % 360, key).toBeCloseTo(mood.az, 3);
      expect(MOODS.every((m) => m.name.length < 20 && !/[^A-Za-z ]/.test(m.name))).toBe(true);
    }
  });

  it("puts the circuit's light among the choices only once there is one, and leaves the presets as they are", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.add(car);
    const lighting = new Lighting(scene, car, []), round = () => { const keys = []; lighting.override = null; do { lighting.cycle(); keys.push(lighting.override); } while (lighting.override); return keys; };
    expect(round()).toEqual(["golden", "midday", "hazy", "overcast", "wet", "night", null]);
    lighting.setMood(moodByKey("high-noon", 5n, tracks[0].track));
    expect(round()).toEqual(["golden", "midday", "hazy", "overcast", "wet", "night", "today", null]);
    lighting.override = "midday";
    lighting.update(1);
    expect(Math.asin(lighting.domeUniforms.sunDir.value.y) * 180 / Math.PI).toBeCloseTo(48, 3);
    lighting.setMood(null); // nothing to show: keeps what it has
    expect(lighting.mood.key).toBe("high-noon");
  });
});
