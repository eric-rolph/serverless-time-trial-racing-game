import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting } from "../public/js/lighting.js";
import {
  AIRS, PLACES, PRESETS, RAINS, SITUATIONS, SKIES, SUNS, blendWeather, circuitNorth, composeWeather, dayWeather, hourOfSun,
  lightningAt, lookOf, planWeather, situationsFor, sunPlace, weatherAt,
} from "../public/js/weather-state.js";

const places = Object.keys(PLACES);
const lookFor = (key, place, wet) => lookOf(weatherAt(planWeather(key, place, "abc"), 0), { wet });
/** Every look a landscape can show: [key, look]. */
const looksOf = (place) => [false, true].flatMap((wet) => situationsFor(place, wet).map((s) => [s.key, lookFor(s.key, place, wet)]));
const lum = (hex) => (0.2126 * (hex >> 16) + 0.7152 * ((hex >> 8) & 255) + 0.0722 * (hex & 255)) / 255;

describe("the sun", () => {
  it("rises in the east, stands highest at noon and sets in the west", () => {
    for (const { lat, day } of Object.values(PLACES)) {
      const morning = sunPlace(8, lat, day), noon = sunPlace(12, lat, day), evening = sunPlace(17, lat, day);
      expect(noon.el).toBeGreaterThan(morning.el);
      expect(noon.el).toBeGreaterThan(evening.el);
      expect(morning.az).toBeGreaterThan(45);
      expect(morning.az).toBeLessThan(135);
      expect(evening.az).toBeGreaterThan(225);
      expect(evening.az).toBeLessThan(315);
      expect(Math.abs(noon.az - 180)).toBeLessThan(1);
      expect(sunPlace(0, lat, day).el).toBeLessThan(-10);
    }
  });

  it("stands as high as a part asks for at the hour that is worked out for it", () => {
    for (const { lat, day } of Object.values(PLACES)) for (const sun of Object.values(SUNS)) {
      if (sun.hour !== undefined || sun.el > 60) continue;
      const hour = hourOfSun(sun.el, sun.side, lat, day);
      expect(sunPlace(hour, lat, day).el).toBeCloseTo(sun.el, 4);
      expect(Math.sign(hour - 12)).toBe(sun.side);
    }
    expect(hourOfSun(90, 1, 50, 150)).toBe(12); // never so high: noon
  });
});

describe("situations", () => {
  it("are put together from parts that exist", () => {
    const keys = new Set();
    for (const s of SITUATIONS) {
      expect(keys.has(s.key), s.key).toBe(false);
      keys.add(s.key);
      expect(SUNS[s.sun], s.key).toBeTruthy();
      expect(SKIES[s.sky], s.key).toBeTruthy();
      expect(AIRS[s.air ?? "normal"], s.key).toBeTruthy();
      expect(RAINS[s.rain ?? "none"], s.key).toBeTruthy();
      if (s.rain) expect(s.wet, `${s.key}: rain falls on a wet road only`).toBe(true);
      for (const place of s.only ?? []) expect(PLACES[place], s.key).toBeTruthy();
    }
  });

  it("give every landscape at least 24, each clearly different from all the others", () => {
    for (const place of places) {
      const looks = looksOf(place);
      expect(looks.length, place).toBeGreaterThanOrEqual(24);
      for (let i = 0; i < looks.length; i++) for (let j = i + 1; j < looks.length; j++) {
        const [a, x] = looks[i], [b, y] = looks[j];
        // What an eye tells apart: how high and how strong the light is, the sky, how far one sees, rain and darkness
        const apart = Math.abs(x.el - y.el) / 12 + Math.abs(x.sunInt * x.disc - y.sunInt * y.disc) / 1.2 + Math.abs(x.cloudCover - y.cloudCover) / 0.2
          + Math.abs(x.cirrusCover - y.cirrusCover) / 0.4 + Math.abs(Math.log(x.fogFar / y.fogFar)) / 0.25 + Math.abs(x.rain - y.rain) / 0.15
          + Math.abs(x.wetness - y.wetness) + Math.abs(x.stars - y.stars) / 0.3 + Math.abs(lum(x.skyTop) - lum(y.skyTop)) / 0.1
          + Math.abs(x.lightning - y.lightning) + Math.abs(x.tower - y.tower) + Math.abs(x.mist - y.mist) + Math.abs(x.shimmer - y.shimmer)
          + Math.abs(x.haze - y.haze) / 0.5 + Math.abs(lum(x.fog) - lum(y.fog)) / 0.1;
        expect(apart, `${place}: ${a} and ${b}`).toBeGreaterThan(1);
      }
    }
  });

  it("keep weather where it belongs: no dust in the Alps, no valley fog in the desert", () => {
    expect(situationsFor("moab").map((s) => s.key)).toContain("dust-wind");
    expect(situationsFor("alpine").map((s) => s.key)).not.toContain("dust-wind");
    expect(situationsFor("moab").map((s) => s.key)).not.toContain("valley-fog");
    expect(situationsFor("eifel", true).every((s) => s.wet)).toBe(true);
    expect(situationsFor("eifel", false).some((s) => s.wet)).toBe(false);
  });
});

describe("a look", () => {
  it("has every number lighting.js draws with, colours as colours", () => {
    for (const place of places) for (const [key, look] of looksOf(place)) {
      for (const [name, value] of Object.entries(PRESETS.golden)) {
        if (Array.isArray(value)) { expect(look[name], key).toHaveLength(3); for (const v of look[name]) expect(Number.isFinite(v), `${key} ${name}`).toBe(true); }
        else expect(Number.isFinite(look[name]), `${key} ${name}`).toBe(true);
      }
      for (const c of ["sunColor", "hemiSky", "skyTop", "skyHorizon", "cloudTint", "cloudShadow", "fog"]) {
        expect(Number.isInteger(look[c]) && look[c] >= 0 && look[c] <= 0xffffff, `${key} ${c}`).toBe(true);
      }
    }
  });

  it("is a look only: the road is as wet as the session, and rain falls on a wet road alone", () => {
    for (const s of SITUATIONS) for (const wet of [false, true]) {
      const look = lookOf(weatherAt(planWeather(s.key, "alpine", 7), 0), { wet });
      expect(look.wetness, s.key).toBe(wet ? 1 : 0);
      expect(look.damp, s.key).toBe(0);
      if (!wet) { expect(look.rain, s.key).toBe(0); expect(look.lightning, s.key).toBe(0); }
    }
    const state = weatherAt(planWeather("cloudburst", "alpine", 7), 0);
    expect(state.ground).toEqual({ water: null, grip: null, tyres: null }); // where the physics will be told, not yet
  });

  it("stays readable for driving: light from above the horizon, sight for the next corner, lamps on in the dark", () => {
    for (const place of places) for (const [key, look] of looksOf(place)) {
      expect(look.el, key).toBeGreaterThanOrEqual(6);
      expect(look.el, key).toBeLessThanOrEqual(80);
      expect(look.az >= 0 && look.az < 360, key).toBe(true);
      expect(look.fogFar, key).toBeGreaterThanOrEqual(280);
      expect(look.exposure, key).toBeGreaterThan(0.6);
      expect(look.exposure, key).toBeLessThan(1.3);
      if (look.dark > 0.7) expect(look.pole, key).toBeGreaterThanOrEqual(0.8);
    }
  });

  it("orders rain by its strength: the harder it falls, the less far one sees", () => {
    const far = ["drizzle", "light-rain", "steady-rain", "heavy-rain", "cloudburst"].map((key) => lookFor(key, "eifel", true));
    for (let k = 1; k < far.length; k++) {
      expect(far[k].rain).toBeGreaterThan(far[k - 1].rain);
      expect(far[k].fogFar).toBeLessThan(far[k - 1].fogFar);
    }
    expect(lookFor("steady-rain", "eifel", true).rain).toBe(PRESETS.wet.rain); // the rain the game had before
    expect(lookFor("wet-low-sun", "eifel", true).rain).toBe(0); // it has stopped, the road is still wet
    expect(lookFor("thunderstorm", "eifel", true).lightning).toBeGreaterThan(0);
  });

  it("makes the night more than a black wall, and the moonlit one brighter than the floodlit one", () => {
    const flood = lookFor("floodlit-night", "alpine", false), moon = lookFor("moonlit-night", "alpine", false);
    expect(lum(flood.skyHorizon)).toBeGreaterThan(1.3 * lum(0x101319)); // what the night had before
    expect(lum(flood.cloudTint)).toBeGreaterThan(1.8 * lum(0x0b0e14));
    expect(lum(moon.skyTop)).toBeGreaterThan(lum(flood.skyTop));
    expect(lum(moon.cloudTint)).toBeGreaterThan(2 * lum(flood.cloudTint));
    expect(moon.sunInt).toBeGreaterThan(flood.sunInt);
    expect(moon.fogFar).toBeGreaterThan(flood.fogFar);
  });
});

describe("the weather of a session", () => {
  it("is the same for the same circuit and session, and is drawn from neither chance nor the clock of the PC", () => {
    const source = readFileSync(new URL("../public/js/weather-state.js", import.meta.url), "utf8");
    expect(source).not.toMatch(/Math\.random|Date\b|performance\./);
    for (const place of places) for (const wet of [false, true]) {
      const a = dayWeather(0x1af3d34e95b4c727n, place, wet, "race-12"), b = dayWeather("1af3d34e95b4c727", place, wet, "race-12");
      expect(a).toEqual(b);
      expect(a.wet).toBe(wet);
      expect(weatherAt(a, 321.5)).toEqual(weatherAt(b, 321.5));
    }
  });

  it("differs from circuit to circuit and from session to session", () => {
    const seen = new Set(), sessions = new Set();
    for (let k = 0; k < 60; k++) {
      seen.add(dayWeather((BigInt(k) * 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn, "eifel").key);
      sessions.add(dayWeather(0x1af3d34e95b4c727n, "eifel", false, "day " + k).key);
    }
    expect(seen.size).toBeGreaterThanOrEqual(12);
    expect(sessions.size).toBeGreaterThanOrEqual(12);
  });

  it("lets time run: the sun moves on with the session", () => {
    const plan = planWeather("golden-evening", "alpine", 3, { pace: 1 / 600 }); // an hour of the day in ten minutes
    const a = weatherAt(plan, 0), b = weatherAt(plan, 600), c = weatherAt(plan, 3000);
    expect(b.hour - a.hour).toBeCloseTo(1, 6);
    expect(b.sun.el).toBeLessThan(a.sun.el);
    expect(c.sun.el).toBeLessThan(-10);
    expect(lookOf(c).stars).toBe(1);
    expect(lookOf(c).pole).toBeGreaterThan(0.8);
    expect(weatherAt(planWeather("golden-evening", "alpine", 3), 3000)).toEqual(weatherAt(planWeather("golden-evening", "alpine", 3), 0));
  });

  it("changes gradually: from day into night no number of the look jumps", () => {
    const plan = planWeather("high-noon", "eifel", 3, { pace: 1 / 60 });
    let last = lookOf(weatherAt(plan, 0), { north: 30 });
    for (let t = 2; t <= 720; t += 2) { // two seconds are two minutes of the day
      const look = lookOf(weatherAt(plan, t), { north: 30 });
      for (const k of ["hemiInt", "exposure", "stars", "pole", "dark", "cloudCover", "haze"]) expect(Math.abs(look[k] - last[k]), `${k} at ${t}`).toBeLessThan(0.12);
      expect(Math.abs(look.sunInt - last.sunInt), `sunInt at ${t}`).toBeLessThan(0.2);
      expect(Math.abs(Math.log(look.fogFar / last.fogFar)), `fogFar at ${t}`).toBeLessThan(0.05);
      for (const c of ["skyTop", "skyHorizon", "fog"]) expect(Math.abs(lum(look[c]) - lum(last[c])), `${c} at ${t}`).toBeLessThan(0.05);
      // The light turns with the sun; only where the moon takes over from a sun that has set, and is faint, may it step
      if (last.sunInt > 0.6) expect(Math.abs(look.el - last.el), `el at ${t}`).toBeLessThan(1);
      last = look;
    }
  });

  it("brings a front in over its time and leaves it standing", () => {
    const plan = planWeather("summer-clouds", "eifel", 9, { fronts: [{ at: 100, over: 200, sky: "storm" }] });
    const cover = [0, 100, 150, 200, 250, 300, 900].map((t) => weatherAt(plan, t).sky.cover);
    expect(cover[0]).toBe(SKIES.fair.cover);
    expect(cover[1]).toBe(SKIES.fair.cover);
    for (let k = 2; k < 6; k++) expect(cover[k]).toBeGreaterThan(cover[k - 1]);
    expect(cover[5]).toBeCloseTo(SKIES.storm.cover, 6);
    expect(cover[6]).toBeCloseTo(SKIES.storm.cover, 6);
    expect(weatherAt(plan, 200).sky.dark).toBeCloseTo(0.5, 6);
  });

  it("blends every number, turns bearings the short way and keeps the hooks for the physics", () => {
    const a = composeWeather({ sky: "clear" }, "moab", 9, 1), b = composeWeather({ sky: "grey", rain: "heavy" }, "moab", 15, 1);
    expect(blendWeather(a, b, 0)).toBe(a);
    expect(blendWeather(a, b, 1)).toBe(b);
    const half = blendWeather(a, b, 0.5);
    expect(half.sky.cover).toBeCloseTo((a.sky.cover + b.sky.cover) / 2, 9);
    expect(half.rain.rate).toBeCloseTo(b.rain.rate / 2, 9);
    expect(half.ground).toEqual({ water: null, grip: null, tyres: null });
    const turn = blendWeather({ wind: { from: 350 } }, { wind: { from: 30 } }, 0.5);
    expect(turn.wind.from).toBeCloseTo(10, 9);
  });
});

describe("lightning", () => {
  it("strikes at the same seconds for everybody, and the thunder follows by the distance", () => {
    let flashes = 0, lit = false;
    for (let t = 0; t < 120; t += 0.02) {
      const now = lightningAt(5, t, 77);
      expect(now).toEqual(lightningAt(5, t, 77));
      expect(now.flash).toBeGreaterThanOrEqual(0);
      expect(now.flash).toBeLessThanOrEqual(1);
      if (now.flash > 0 && !lit) {
        flashes++;
        expect(now.thunderAt - t).toBeLessThanOrEqual(now.distance / 343);
        expect(now.thunderAt - t).toBeGreaterThan(now.distance / 343 - 0.6);
        expect(now.distance).toBeGreaterThanOrEqual(600);
      }
      lit = now.flash > 0;
    }
    expect(flashes).toBeGreaterThanOrEqual(8);
    expect(flashes).toBeLessThanOrEqual(30); // one bolt is up to three strokes
    expect(lightningAt(0, 12, 77).flash).toBe(0);
  });
});

describe("a circuit on the map", () => {
  it("is turned the same way every time, away from the rising and the setting sun", () => {
    const ahead = (az) => 0.5 + 0.5 * Math.cos((az - 100) * Math.PI / 180); // a circuit that mostly runs towards 100 degrees
    const north = circuitNorth("abc", ahead);
    expect(circuitNorth("abc", ahead)).toBe(north);
    expect(north % 30).toBe(0);
    expect(Math.max(ahead(north + 90), ahead(north + 270))).toBeLessThan(0.6);
  });
});

describe("lighting.js", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }) }) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("draws the weather it is given and tells rain, wind and lightning to whoever asks", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0, 8, 100);
    const lighting = new Lighting(scene, car);
    expect(lighting.rain).toBe(0);
    lighting.override = "wet";
    lighting.update(1);
    expect(lighting.rain).toBe(0.5); // the rain the game had before the weather state

    const look = lookFor("thunderstorm", "eifel", true);
    lighting.setWeather(look, "Thunderstorm");
    lighting.override = "weather";
    let flash = 0;
    for (let t = 0; t < 30; t += 0.02) { lighting.update(t); flash = Math.max(flash, lighting.flash); }
    expect(lighting.wetness).toBe(1);
    expect(lighting.rain).toBeCloseTo(RAINS.thunder.rate, 6);
    expect(Math.hypot(lighting.wind.x, lighting.wind.z)).toBeCloseTo(RAINS.thunder.wind, 6);
    expect(flash).toBeGreaterThan(0.2);
    expect(lighting.conditionKey).toBe("wet");
    expect(scene.fog.far).toBeCloseTo(look.fogFar, 6);

    const dry = lookFor("moonlit-night", "eifel", false);
    lighting.setWeather(dry, "Moonlit night");
    lighting.update(31);
    expect(lighting.wetness).toBe(0);
    expect(lighting.rain).toBe(0);
    expect(lighting.flash).toBe(0);
    expect(lighting.conditionKey).toBe("night");
    expect(lighting.darkness).toBeGreaterThan(0.9);
  });

  it("keeps its plain lights as they were", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0, 8, 100);
    const lighting = new Lighting(scene, car);
    for (const key of Object.keys(PRESETS)) {
      lighting.override = key;
      lighting.update(1);
      expect(lighting.conditionKey).toBe(key);
      expect(lighting.wetness).toBe(PRESETS[key].wetness);
      expect(scene.fog.far).toBe(PRESETS[key].fogFar);
      expect(lighting.sun.intensity).toBe(PRESETS[key].sunInt);
    }
  });
});
