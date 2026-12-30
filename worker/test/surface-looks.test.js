import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { BOOK, BOOK_GLSL, roadBook, roadSurfaces, SURFACE_NAMES, surfaceLook, wornLine } from "../public/js/surface-looks.js";
import { edgeGeometry, marksGeometry } from "../public/js/trackside-edge.js";
import { buildTrackMeshes, parseTrack, smoothedCurvature, surfaceGuide } from "../public/js/track.js";

const load = (name) => { const b = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url)); return parseTrack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

describe("looks of the surfaces", () => {
  it("has a full look for every surface the driving physics is to know, and none for others", () => {
    for (const name of ["asphalt-old", "asphalt-new", "asphalt-coarse", "concrete", "patch", "run-off", "artificial-turf", "gravel", "sand", "dirt", "grass"]) {
      const look = surfaceLook(name);
      expect(SURFACE_NAMES).toContain(name);
      expect(look.colour.length).toBe(3);
      for (const v of [...look.colour, look.sheen, look.wear]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
      expect(look.grain).toBeLessThan(2); // the road book holds it as half a byte
    }
    expect(() => surfaceLook("ice")).toThrow(/ice/);
  });

  it("lays nothing but asphalt on the road and the same pieces every time", () => {
    const length = 4100, a = roadSurfaces({ length, seed: 7 }), b = roadSurfaces({ length, seed: 7 }), seen = new Set();
    for (let s = 0; s < length; s += 3) for (let lane = 0; lane < 3; lane++) {
      const { name, tone } = a(s, lane);
      expect(b(s, lane)).toEqual({ ...a(s, lane) });
      expect(name).toMatch(/^(asphalt-|patch)/);
      expect(tone).toBeGreaterThan(0.85); expect(tone).toBeLessThan(1.12);
      seen.add(name);
    }
    expect(seen.size).toBeGreaterThan(2);
  });

  it("keeps two pieces of asphalt that meet close in tone and lays them long, so that no cut reads as a tile", () => {
    const length = 4100, at = roadSurfaces({ length, seed: 7 }), grey = ({ name, tone }) => tone * surfaceLook(name).colour.reduce((a, b) => a + b);
    for (let lane = 0; lane < 3; lane++) {
      let cuts = 0;
      for (let s = 1; s < length; s++) {
        const a = at(s - 1, lane), b = at(s, lane);
        if (a.name === b.name && a.tone === b.tone) continue;
        cuts++;
        expect(Math.abs(grey(a) / grey(b) - 1)).toBeLessThan(0.22);
      }
      expect(length / cuts).toBeGreaterThan(130);
    }
  });

  it("writes joints, lanes and line into the rows the shader reads", () => {
    const joints = new Uint8Array(4 * 90).fill(9), line = () => ({ wide: 2, brake: 0.5, power: 1, shift: -4 });
    const book = roadBook({ length: 3000, joints, surfaces: (s, lane) => ({ name: lane === 1 ? "asphalt-new" : "asphalt-old", tone: 1 }), line });
    const at = (x, y) => Array.from(book.subarray((y * BOOK.cells + x) * 4, (y * BOOK.cells + x) * 4 + 4));
    expect(book.length).toBe(BOOK.cells * BOOK.rows * 4);
    expect(at(89, 0)).toEqual([9, 9, 9, 9]); expect(at(90, 0)).toEqual([0, 0, 0, 0]);
    expect(at(5, BOOK.lane)[0]).toBe(128); // as bright as the picture of the asphalt
    expect(at(5, BOOK.lane + 1)[0]).toBeLessThan(at(5, BOOK.lane)[0]);
    const [wide, brake, power, shift] = at(700, BOOK.line);
    expect(wide / 255 * BOOK.wide).toBeCloseTo(2, 1); expect(brake / 255).toBeCloseTo(0.5, 1); expect(power).toBe(255);
    expect((shift / 255 - 0.50196) * BOOK.shift).toBeCloseTo(-4, 1);
    expect(BOOK_GLSL).toContain(`ivec2( a, ${BOOK.line} )`);
  });

  it.each(["gp", "rot-916937", "rot-916939"])("wears the line of %s wider where cars brake and opens it to the outside after a corner", (name) => {
    const track = load(name), n = track.S, { distance, turns, brake, lineOff } = surfaceGuide(track, smoothedCurvature(track)), half = (s) => track.width[Math.min(n - 1, Math.floor((s / distance[n]) * n))] / 2;
    const line = wornLine({ n, distance, turns, brake, lineOff, half });
    let hardest = 0; brake.forEach((b, i) => { if (b > brake[hardest]) hardest = i; });
    const straight = brake.findIndex((b, i) => b === 0 && line(distance[i]).power === 0);
    expect(line(distance[hardest]).wide).toBeGreaterThan(line(distance[straight]).wide + 0.3);
    for (let i = 0; i < n; i++) {
      const w = line(distance[i]);
      expect(Math.abs(lineOff[i] + w.shift)).toBeLessThan(half(distance[i])); // never beside the road
      expect(w.wide).toBeGreaterThan(0.9);
    }
    const sharp = turns.reduce((a, b) => (b.peak > a.peak ? b : a)), after = line((distance[sharp.end % n] + 25) % distance[n]);
    expect(Math.sign(after.shift)).toBe(sharp.direction); // left is positive, and a right-hand corner opens to the left
  });
});

describe("the dry road", () => {
  beforeAll(() => {
    const image = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), stops = () => ({ addColorStop() {} });
    const own = { createImageData: image, getImageData: (_x, _y, w, h) => image(w, h), createLinearGradient: stops, createRadialGradient: stops, measureText: () => ({ width: 20 }), createPattern: () => ({}) };
    const context = new Proxy(own, { get: (target, key) => target[key] ?? (() => {}) });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  });
  afterAll(() => vi.unstubAllGlobals());

  it("draws the marks out of a corner on the road only, thinner than those of braking", () => {
    const n = 200, distance = Float32Array.from({ length: n + 1 }, (_, i) => i * 2.5), half = () => 6, on = (s, lat, lift) => [lat, lift, s * 2.5];
    const make = (turns) => marksGeometry({ n, distance, half, on, rim: () => false, turns, seed: 3 });
    const base = { start: 60, end: 90, peak: 0.03, direction: 1 }, g = make([{ ...base, peakIdx: 72 }]), p = g.attributes.position, c = g.attributes.color;
    expect(g.index.count).toBeGreaterThan(make([base]).index.count);
    for (let i = 0; i < p.count; i++) expect(Math.abs(p.getX(i))).toBeLessThan(6);
    const shown = Array.from({ length: c.count }, (_, i) => c.getW(i));
    expect(Math.max(...shown)).toBe(1); expect(Math.min(...shown)).toBeLessThan(0.7); expect(Math.min(...shown)).toBeGreaterThan(0.15);
  });

  it("keeps every tyre mark in the rows of the picture that the shader softens, each strip one row", () => {
    const n = 200, distance = Float32Array.from({ length: n + 1 }, (_, i) => i * 2.5), half = () => 6, on = (s, lat, lift) => [lat, lift, s * 2.5];
    const make = (turns) => marksGeometry({ n, distance, half, on, rim: () => false, turns, seed: 3 }).attributes.uv;
    const rubber = (uv) => Array.from({ length: uv.count }, (_, i) => uv.getY(i)).filter((v) => v > 0.75);
    const marks = rubber(make([{ start: 60, end: 90, peak: 0.03, direction: 1, peakIdx: 72 }]));
    expect(marks.length).toBeGreaterThan(100); expect(rubber(make([]))).toEqual([]);
    for (const v of marks) expect(Math.abs((v * 16) % 1 - 0.5)).toBeGreaterThan(0.45); // both rims of a strip, where the shader has faded it out
  });

  it("bows the painted line out to the curve that its straight pieces cut short", () => {
    const n = 60, R = 24, step = 2 * Math.PI * R / n, distance = Float32Array.from({ length: n + 1 }, (_, i) => i * step), half = () => 5;
    const on = (s, lat, lift) => { const a = (s / n) * 2 * Math.PI; return [Math.cos(a) * (R + lat), lift, Math.sin(a) * (R + lat)]; };
    const at = (s, side, out) => { const [x, , z] = on(s, side * (5 + out), 0); return { x, z, roadY: 0, terrY: -0.1 }; };
    const rim = edgeGeometry({ n, distance, half, at, on, rim: () => false }).attributes.aRim, row = rim.count / (n + 1);
    // A chord of a circle of radius r leaves r (1 - cos) between itself and the arc; the shader takes a quarter of the bow there
    for (const [k, r, sign] of [[0, R - 5, -1], [row / 2, R + 5, 1]]) expect(rim.getZ(7 * row + k) / 4).toBeCloseTo(sign * r * (1 - Math.cos(Math.PI / n)), 3);
  });

  it("ends every mat in a point behind a kerb that still has its whole width", () => {
    const track = load("rot-916939"), g = buildTrackMeshes(track).getObjectByName("Astroturf").geometry, p = g.attributes.position, uv = g.attributes.uv, wide = (i) => Math.hypot(p.getX(i + 2) - p.getX(i + 1), p.getZ(i + 2) - p.getZ(i + 1));
    let mats = 0;
    for (let i = 0; i < p.count; i += 4) {
      const first = i === 0 || Math.abs(uv.getX(i) - uv.getX(i - 4)) > 0.2;
      if (!first) { expect(Math.abs(wide(i) - wide(i - 4))).toBeLessThan(0.16); continue; } // 0.6 m further on: no blunt end
      mats++;
      expect(wide(i)).toBeLessThan(0.08);
      if (i) expect(wide(i - 4)).toBeLessThan(0.08);
    }
    expect(mats).toBeGreaterThan(5);
  });

  it("takes no more pictures than before: one phone chip binds only thirteen", () => {
    const group = buildTrackMeshes(load("rot-916937")), compile = (m) => {
      const lib = m.isMeshPhysicalMaterial ? THREE.ShaderLib.physical : THREE.ShaderLib.standard, shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} };
      m.onBeforeCompile(shader);
      return shader;
    };
    const { fragmentShader, uniforms } = compile(group.userData.asphaltMat);
    const own = [...fragmentShader.matchAll(/uniform sampler2D (u(?:RoadBook|PuddleMap|StoneMap|TrackEvoMap|RoadMirror|SeamHashTex));/g)].map((m) => m[1]);
    expect(own.sort()).toEqual(["uPuddleMap", "uRoadBook", "uRoadMirror", "uStoneMap", "uTrackEvoMap"]);
    expect(uniforms.uRoadBook.value.image.width).toBe(BOOK.cells);
    expect(group.userData.microSync.seamCount).toBeLessThanOrEqual(BOOK.cells);
  });

  it("lays green mats behind kerbs and nowhere else", () => {
    const track = load("rot-916937"), group = buildTrackMeshes(track), mat = group.getObjectByName("Astroturf").geometry, p = mat.attributes.position, uv = mat.attributes.uv, kappa = smoothedCurvature(track), n = track.S;
    let checked = 0;
    for (let i = 0; i < p.count; i += 5) {
      if (uv.getY(i) !== Math.fround(0.28)) continue;
      let best = 0, d = Infinity;
      for (let k = 0; k < n; k++) { const e = Math.hypot(p.getX(i) - track.center[k][0], p.getZ(i) - track.center[k][2]); if (e < d) { d = e; best = k; } }
      let kerb = false;
      for (let k = -4; k <= 4; k++) { const s = (best + k + n) % n; kerb ||= Math.abs(kappa[s]) > 0.022 || track.painted[s * 2] || track.painted[s * 2 + 1]; }
      expect(kerb).toBeTruthy();
      expect(d - track.width[best] / 2).toBeLessThan(2.4);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });
});
