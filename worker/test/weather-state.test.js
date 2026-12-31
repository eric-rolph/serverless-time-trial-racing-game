import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting, WORLD_ATMO } from "../public/js/lighting.js";
import { CloudLayer } from "../public/js/nature-sky.js";
import {
  AIRS, PLACES, PRESETS, RAINS, SITUATIONS, SKIES, SUNS, blendWeather, circuitNorth, composeWeather, dayWeather, hourOfSun,
  DAY_PACE, STORIES, lightningAt, lookOf, planWeather, runningWeather, situation, situationsFor, sunPlace, weatherAt,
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

  it("tells a story only with parts that exist, about situations that exist, and never dries or wets the road", () => {
    for (const [key, story] of Object.entries(STORIES)) {
      const s = situation(key);
      expect(s, key).toBeTruthy();
      let from = 0;
      for (const [at, over, parts] of story) {
        expect(at, key).toBeGreaterThanOrEqual(from); // one change after the other
        expect(over, key).toBeGreaterThanOrEqual(60);
        from = at;
        if (parts.sky) expect(SKIES[parts.sky], key).toBeTruthy();
        if (parts.air) expect(AIRS[parts.air], key).toBeTruthy();
        if (parts.rain) expect(RAINS[parts.rain], key).toBeTruthy();
        if (!s.wet) expect(parts.rain, key).toBeUndefined();
      }
    }
    for (const place of places) for (const wet of [false, true]) for (const s of situationsFor(place, wet)) {
      const plan = runningWeather(s.key, place, "916939");
      for (let t = 0; t <= 1800; t += 30) {
        const look = lookOf(weatherAt(plan, t), { wet });
        expect(look.wetness, s.key).toBe(wet ? 1 : 0);
        if (!wet) expect(look.rain, s.key).toBe(0);
      }
    }
  });

  it("runs the same for everybody on a circuit: a plan from its name, the place and the circuit alone", () => {
    const a = runningWeather("passing-shower", "eifel", "916937"), b = runningWeather("passing-shower", "eifel", "916937");
    expect(a.pace).toBe(DAY_PACE);
    expect(a.fronts).toHaveLength(STORIES["passing-shower"].length);
    for (const t of [0, 17.5, 140, 333, 900]) expect(weatherAt(a, t)).toEqual(weatherAt(b, t));
    expect(runningWeather("passing-shower", "eifel", "916939").fronts[0].at).not.toBe(a.fronts[0].at);
    expect(planWeather("passing-shower", "eifel", "916937").fronts).toHaveLength(0); // a ranked lap: the weather stands
  });

  it("lets a shower pass: the rain grows, eases and ends, and the sky opens over a road that is still wet", () => {
    const plan = runningWeather("passing-shower", "alpine", "916937"), at = (t) => lookOf(weatherAt(plan, t), { wet: true });
    const last = plan.fronts.at(-1), peak = plan.fronts[1].at;
    expect(at(peak).rain).toBeGreaterThan(at(0).rain + 0.2);
    expect(at(peak).fogFar).toBeLessThan(at(0).fogFar);
    const after = at(last.at + last.over + 5);
    expect(after.rain).toBe(0);
    expect(after.wetness).toBe(1);
    expect(after.cloudCover).toBeLessThan(at(peak).cloudCover - 0.15);
    expect(after.sunInt).toBeGreaterThan(at(peak).sunInt * 1.5);
  });

  it("never jumps while it runs: every second of every story and of the day into the night is close to the one before", () => {
    const steady = ["hemiInt", "exposure", "stars", "pole", "dark", "cloudCover", "cirrusCover", "haze", "disc", "envInt", "rain", "atmoHaze"];
    const colours = ["sunColor", "hemiSky", "skyTop", "skyHorizon", "fog", "cloudTint", "cloudShadow", "glowC"];
    const shade = (hex) => [hex >> 16, (hex >> 8) & 255, hex & 255];
    for (const place of places) for (const wet of [false, true]) for (const s of situationsFor(place, wet)) {
      const plan = runningWeather(s.key, place, "916939"), end = s.sun === "golden" || s.sun === "sunset" ? 3000 : 1200;
      let last = lookOf(weatherAt(plan, 0), { wet, north: 30 });
      for (let t = 1; t <= end; t++) {
        const look = lookOf(weatherAt(plan, t), { wet, north: 30 }), where = `of ${s.key} on ${place} at ${t}`;
        for (const k of steady) expect(Math.abs(look[k] - last[k]), `${k} ${where}`).toBeLessThan(0.025);
        expect(Math.abs(look.sunInt - last.sunInt), `sunInt ${where}`).toBeLessThan(0.1);
        expect(Math.abs(look.glow - last.glow), `glow ${where}`).toBeLessThan(0.08);
        expect(Math.abs(Math.log(look.fogFar / last.fogFar)), `fogFar ${where}`).toBeLessThan(0.03);
        for (const c of colours) shade(look[c]).forEach((v, i) => expect(Math.abs(v - shade(last[c])[i]), `${c} ${where}`).toBeLessThan(5));
        // Shadows never swing round: also where the moon takes over, the lamp climbs over the top, a degree a second at most
        const rad = Math.PI / 180, cos = Math.sin(look.el * rad) * Math.sin(last.el * rad) + Math.cos(look.el * rad) * Math.cos(last.el * rad) * Math.cos((look.az - last.az) * rad);
        expect(Math.acos(Math.min(1, cos)) / rad, `turn ${where}`).toBeLessThan(1);
        expect(look.el, `height of the lamp ${where}`).toBeGreaterThanOrEqual(5.99);
        last = look;
      }
    }
  });

  it("keeps the lamp burning through the dusk: the key of the floodlights is never dimmed while the moon takes over", () => {
    const plan = runningWeather("golden-evening", "moab", "916939");
    let least = Infinity, west = 0, east = 0;
    for (let t = 0; t <= 2400; t += 5) {
      const state = weatherAt(plan, t), look = lookOf(state);
      least = Math.min(least, look.sunInt);
      if (state.sun.el > -5) west = look.az;
      if (state.sun.el < -13 && !east) east = look.az;
    }
    expect(least).toBeGreaterThan(0.12);
    expect(Math.abs(((east - west) % 360 + 540) % 360 - 180)).toBeGreaterThan(90); // from the side of the sun to the side of the moon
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

describe("repairs after the first look by a critic", () => {
  it("throws no shadow while the lamp changes sides in the dusk, and turns only then", () => {
    const plan = runningWeather("golden-evening", "moab", "916939"), rad = Math.PI / 180;
    let last = lookOf(weatherAt(plan, 0)), dark = 0;
    expect(last.shadows).toBe(1);
    for (let t = 1; t <= 2400; t++) {
      const look = lookOf(weatherAt(plan, t));
      const cos = Math.sin(look.el * rad) * Math.sin(last.el * rad) + Math.cos(look.el * rad) * Math.cos(last.el * rad) * Math.cos((look.az - last.az) * rad);
      const turn = Math.acos(Math.min(1, cos)) / rad;
      if (look.shadows > 0.02) expect(turn, `turn with shadows at ${t}`).toBeLessThan(0.05);
      expect(Math.abs(look.shadows - last.shadows)).toBeLessThan(0.03);
      if (look.shadows === 0) dark++;
      last = look;
    }
    expect(dark).toBeGreaterThan(60);
    expect(last.shadows).toBe(1); // the shadows of the night
  });

  it("gives the moon its own slow way across the sky, whatever the lamp does", () => {
    const plan = runningWeather("golden-evening", "moab", "916939");
    let last = null, seen = 0;
    for (let t = 900; t <= 2400; t += 5) {
      const state = weatherAt(plan, t), look = lookOf(state, { north: 40 });
      expect(look.moonEl).toBe(state.moon.el);
      expect(look.moonAz).toBeCloseTo((state.moon.az + 40) % 360, 9);
      if (last) {
        expect(Math.abs(look.moonEl - last.moonEl)).toBeLessThan(0.12); // degrees in five seconds
        expect(Math.abs(look.moonVis - last.moonVis)).toBeLessThan(0.06);
      }
      if (state.sun.el > -4 || state.moon.el < -1) expect(look.moonVis).toBe(0);
      seen = Math.max(seen, look.moonVis);
      last = look;
    }
    expect(seen).toBeGreaterThan(0.4);
  });

  it("keeps a long blue-grey dusk under a closed sky and in rain: not yet night", () => {
    for (const place of places) {
      const dusk = lookFor("grey-dusk", place, false), night = lookFor("cloudy-night", place, false);
      expect(lum(dusk.skyHorizon)).toBeGreaterThan(lum(night.skyHorizon) * 1.8);
      expect(dusk.hemiInt).toBeGreaterThan(night.hemiInt * 2.5);
      expect(dusk.stars).toBeLessThan(0.5);
      expect(dusk.pole).toBeGreaterThanOrEqual(0.8); // the lamps are on
      const rain = lookFor("rain-at-dusk", place, true), nightRain = lookFor("night-rain", place, true);
      expect(lum(rain.skyHorizon)).toBeGreaterThan(lum(nightRain.skyHorizon) * 1.8);
      expect(rain.stars).toBeLessThan(0.5);
    }
  });

  it("lets hard rain fall only from a closed sky, and leaves sight across the track in a cloudburst", () => {
    const sunny = (rate) => lookOf({ ...composeWeather({ sky: "breaks", rain: "sunshower" }, "alpine", 15, 1), rain: { rate, sun: 1 } }, { wet: true });
    expect(sunny(0.2).rainSun).toBeGreaterThan(0.9);
    expect(sunny(0.5).rainSun).toBe(0);
    expect(sunny(0.5).cloudCover).toBeGreaterThanOrEqual(0.88);
    for (const place of places) expect(lookFor("cloudburst", place, true).fogFar).toBeGreaterThanOrEqual(430);
    const shower = lookFor("passing-shower", "alpine", true);
    expect(shower.cloudCover).toBeGreaterThanOrEqual(0.88);
    expect(shower.behind).toBe(1); // the edge of the cloud shows where the weather comes from
  });

  it("keeps a wet road dark and neutral in low sun, and tells the named skies apart", () => {
    const wetLow = lookFor("wet-low-sun", "moab", true), spread = (hex) => Math.max(hex >> 16, (hex >> 8) & 255, hex & 255) - Math.min(hex >> 16, (hex >> 8) & 255, hex & 255);
    expect(spread(wetLow.fog)).toBeLessThan(16);
    expect(spread(wetLow.hemiGround)).toBeLessThan(8);
    expect(wetLow.gradeGain[0] - wetLow.gradeGain[2]).toBeLessThan(0.03);
    expect(lookFor("sunbeams", "moab", false).beams).toBeGreaterThan(0.9);
    expect(lookFor("broken-cloud", "moab", false).beams).toBe(0);
    expect(lookFor("storm-front", "moab", false).ahead).toBe(1);
    expect(lookFor("high-cloud", "moab", false).cloudCover).toBeLessThan(0.1);
    expect(lookFor("high-cloud", "moab", false).cirrusCover).toBeGreaterThan(0.9);
    expect(lookFor("fair-morning", "moab", false).cloudCover).toBeLessThan(lookFor("summer-clouds", "moab", false).cloudCover - 0.1);
    const heat = lookFor("desert-heat", "moab", false), noon = lookFor("high-noon", "moab", false);
    expect(heat.exposure).toBeGreaterThan(noon.exposure + 0.05);
    expect(heat.gradeSat).toBeLessThan(noon.gradeSat - 0.08);
    expect(lum(lookFor("cloudy-night", "moab", false).skyTop)).toBeGreaterThan(lum(lookFor("floodlit-night", "moab", false).skyTop) * 2);
  });

  it("says where the bolt stands that lights the sky", () => {
    let found = null;
    for (let t = 0; t < 120 && !found; t += 0.02) { const b = lightningAt(5, t, 77); if (b.flash > 0.3) found = { ...b, t }; }
    expect(found).not.toBeNull();
    expect(found.bearing).toBeGreaterThanOrEqual(0);
    expect(found.bearing).toBeLessThan(360);
    expect(found.reach).toBe(found.distance);
    expect(lightningAt(5, found.t, 77).bearing).toBe(found.bearing); // the same for everybody
  });
});

describe("repairs after the second look by a critic", () => {
  it("lights a cloud all through after dark: its body is no darker than half its rim, on every landscape", () => {
    for (const place of ["alpine", "moab", "eifel"]) for (const key of ["floodlit-night", "moonlit-night", "cloudy-night"]) {
      const look = lookFor(key, place, false);
      expect(lum(look.cloudShadow), `${key} on ${place}`).toBeGreaterThan(0.5 * lum(look.cloudTint));
    }
    const day = lookFor("summer-clouds", "alpine", false);
    expect(lum(day.cloudTint)).toBeGreaterThan(0.9); // the day keeps its white
  });

  it("holds the key of the floodlights as high as their masts after dark", () => {
    const plan = runningWeather("golden-evening", "moab", "916939");
    for (let t = 1500; t <= 2400; t += 50) expect(lookOf(weatherAt(plan, t)).el).toBeGreaterThanOrEqual(29.99);
  });

  it("tells the two rainy nights apart: light rain with sight, and a cloudburst with lightning", () => {
    const rain = lookFor("night-rain", "alpine", true), storm = lookFor("night-cloudburst", "alpine", true);
    expect(rain.lightning).toBe(0);
    expect(storm.lightning).toBeGreaterThan(0);
    expect(storm.rain).toBeGreaterThan(2.5 * rain.rain);
    expect(rain.fogFar).toBeGreaterThan(1.25 * storm.fogFar);
  });

  it("leaves the greys of the picture alone when the sun is low", () => {
    for (const key of ["sunrise", "golden-evening", "golden-broken", "sunset"]) {
      const gain = lookFor(key, "moab", false).gradeGain;
      for (const v of gain) expect(Math.abs(v - 1), key).toBeLessThan(0.03);
    }
  });

  it("opens a closed sky over minutes, not in one", () => {
    for (const key of ["grey-sky", "passing-shower"]) {
      const plan = runningWeather(key, "moab", "916939");
      let last = weatherAt(plan, 0).sky.cover;
      for (let t = 10; t <= 1400; t += 10) {
        const cover = weatherAt(plan, t).sky.cover;
        expect(Math.abs(cover - last), `${key} at ${t}`).toBeLessThan(0.022); // a tenth of the sky takes the better part of a minute
        last = cover;
      }
    }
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

  it("keeps the seconds of its bolts while a storm grows or fades: a weaker storm only leaves some out", () => {
    const strikes = (rate) => {
      const at = [];
      for (let t = 0, lit = false; t < 600; t += 0.05) {
        const on = lightningAt(rate, t, 77).flash > 0;
        if (on && !lit) at.push(Math.floor(t / 10));
        lit = on;
      }
      return new Set(at);
    };
    const strong = strikes(5), weak = strikes(2);
    expect(weak.size).toBeLessThan(strong.size);
    expect(weak.size).toBeGreaterThan(5);
    for (const slot of weak) expect(strong.has(slot)).toBe(true);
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

  it("glides from one look of running weather to the next, and bakes its reflections only when told", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0, 8, 100);
    const lighting = new Lighting(scene, car), plan = runningWeather("passing-shower", "eifel", "916937");
    const a = lookOf(weatherAt(plan, 100), { wet: true }), b = lookOf(weatherAt(plan, 104), { wet: true });
    lighting.setWeather(a, plan.name, b);
    lighting.override = "weather";
    const stamp = lighting._weatherStamp;
    for (const u of [0, 0.25, 0.5, 1]) {
      lighting.weatherShare = u;
      lighting.update(5);
      expect(lighting.rain).toBeCloseTo(a.rain + (b.rain - a.rain) * u, 6);
      expect(scene.fog.far).toBeCloseTo(a.fogFar + (b.fogFar - a.fogFar) * u, 4);
      expect(lighting.sun.intensity).toBeCloseTo(a.sunInt + (b.sunInt - a.sunInt) * u, 6);
    }
    lighting.setWeather(b, plan.name, lookOf(weatherAt(plan, 108), { wet: true }), false);
    expect(lighting._weatherStamp).toBe(stamp);
    expect(lighting.weatherShare).toBe(0);
    lighting.setWeather(b, plan.name);
    expect(lighting._weatherStamp).toBe(stamp + 1);
  });

  it("times lightning by the session's seconds while the weather runs, not by the page's clock", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0, 8, 100);
    const lighting = new Lighting(scene, car), look = lookFor("thunderstorm", "eifel", true);
    lighting.setWeather(look, "Thunderstorm");
    lighting.override = "weather";
    const seed = lighting._skyLight.seed;
    let at = 0;
    while (lightningAt(look.lightning, at, seed).flash < 0.2) at += 0.02;
    lighting.skyTime = at;
    lighting.update(1234.5);
    expect(lighting.flash).toBeCloseTo(lightningAt(look.lightning, at, seed).flash, 6);
    lighting.update(77.7);
    expect(lighting.flash).toBeCloseTo(lightningAt(look.lightning, at, seed).flash, 6);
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

describe("the clouds of running weather", () => {
  const sun = new THREE.Vector3(0.4, 0.7, 0.2).normalize(), at = new THREE.Vector3();
  const layer = (wind, t = 0) => {
    const c = new CloudLayer(null, WORLD_ATMO.uCloudNoise.value);
    c.update(t, { cover: 0.5, ice: 0.2, disc: 1, sun, seed: 7, wind, fixed: true }, at);
    return c;
  };

  it("drift the way the weather's wind blows, always at the same speed", () => {
    const calm = layer(null), east = layer({ x: 3, z: 0 }), gale = layer({ x: 12, z: 0 }), north = layer({ x: 0, z: -6 });
    expect(Math.hypot(...east.wind)).toBeCloseTo(Math.hypot(...calm.wind), 6);
    expect(east.wind).toEqual(gale.wind);
    expect(east.wind[0]).toBeGreaterThan(0);
    expect(east.wind[1]).toBeCloseTo(0, 6);
    expect(north.wind[1]).toBeLessThan(0);
    // What shades a place now shades the place downwind a little later
    const dt = 20, x = 300, z = -150;
    expect(east.shadeAt(x + east.wind[0] * dt, z, dt)).toBeCloseTo(east.shadeAt(x, z, 0), 6);
  });

  it("lie in the same place at the same second, whenever the layer was first drawn", () => {
    const early = layer({ x: 3, z: 1 }, 0), late = layer({ x: 3, z: 1 }, 480);
    expect(late.start).toEqual(early.start);
    for (const [x, z] of [[0, 0], [400, -900], [-2500, 1300]]) expect(late.shadeAt(x, z, 480)).toBe(early.shadeAt(x, z, 480));
  });
});
