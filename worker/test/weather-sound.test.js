import { describe, expect, it } from "vitest";
import { weatherSound } from "../public/js/weather-sound.js";
import { weather } from "../public/js/sound-detail.js";
import { lightningAt } from "../public/js/weather-state.js";

const light = (over = {}) => ({ wetness: 1, rain: 0.5, wind: { x: 0, z: 0 }, storm: null, stormTime: 0, ...over });
const east = { x: 1, z: 0 }; // a camera that looks north, to -z

describe("what the weather gives to the sound", () => {
  it("keeps falling rain and the water on the road apart", () => {
    expect(weatherSound(light({ rain: 0 }), east, {})).toMatchObject({ rain: 0, waterDepth: 1 });
    expect(weatherSound(light({ wetness: 0, rain: 0.4 }), east, {})).toMatchObject({ rain: 0, waterDepth: 0 });
  });

  it("puts the wind on the side it comes from, whichever way the listener looks", () => {
    const blowsWest = light({ wind: { x: -12, z: 0 } }); // it comes from the east
    expect(weather(weatherSound(blowsWest, east, {})).pan).toBeCloseTo(1);
    expect(weather(weatherSound(blowsWest, { x: -1, z: 0 }, {})).pan).toBeCloseTo(-1);
    const head = weatherSound(light({ wind: { x: 0, z: 9 } }), east, {});
    expect(head.wind.forward).toBeCloseTo(9);
    expect(weather(head).pan).toBeCloseTo(0);
    expect(weather(weatherSound(light(), east, {})).wind).toBe(0);
  });

  it("announces each bolt once, with the way its thunder still has", () => {
    const seen = new Map();
    for (let t = 0; t < 600; t += 1 / 30) {
      const bolt = lightningAt(5, t, 7), out = weatherSound(light({ storm: bolt, stormTime: t }), east, {});
      if (out.lightningId === null) { expect(weather(out).delay).toBeNull(); continue; }
      expect(t + weather(out).delay).toBeCloseTo(out.lightningId, 6);
      if (!seen.has(out.lightningId)) seen.set(out.lightningId, [out.lightningDistance, bolt.distance]);
    }
    expect(seen.size).toBeGreaterThan(20);
    for (const [first, distance] of seen.values()) expect(Math.abs(first - distance)).toBeLessThan(343 / 30 + 1e-6);
  });

  it("gives no thunder when there is no lightning", () => {
    expect(weatherSound(light(), east, {}).lightningId).toBeNull();
  });
});
