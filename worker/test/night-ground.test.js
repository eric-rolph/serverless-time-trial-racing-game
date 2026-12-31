import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { Lighting, WORLD_ATMO } from "../public/js/lighting.js";
import { barrierReach } from "../public/js/world-colliders.js";

// The light of the lamps on the ground of real circuits, against what the FIA asks of a floodlit circuit: an even
// road, a little less beside it, two thirds on the run-off and at most a fifth behind the fence.

function canvas() {
  const ctx = new Proxy({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }), createPattern: () => ({}),
  }, { get: (t, p) => (p in t ? t[p] : () => {}) });
  return { width: 256, height: 256, getContext: () => ctx };
}
beforeEach(() => { vi.stubGlobal("document", { createElement: canvas }); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function lampAt(x, z) {
  const { data, width, height } = WORLD_ATMO.uCircuitLightMap.value.image, b = WORLD_ATMO.uCircuitBounds.value;
  const u = Math.floor((x - b.x) * b.z * width), v = Math.floor((z - b.y) * b.w * height);
  if (u < 0 || v < 0 || u >= width || v >= height) return 0;
  return THREE.DataUtils.fromHalfFloat(data[(v * width + u) * 4]) * 8;
}
const median = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
const low = (a, share) => a.slice().sort((p, q) => p - q)[Math.floor(a.length * share)];

function measure(file, ext) {
  const buf = readFileSync(file.startsWith("../") ? fileURLToPath(new URL(file, import.meta.url)) : file);
  const track = parseTrack(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (ext) track.ext = { v: 1, ...track.ext, ...ext };
  const scene = new THREE.Scene(), car = new THREE.Group(), group = buildAmbience(track);
  scene.add(car, group);
  const lighting = new Lighting(scene, car, [], null, track);
  lighting.override = "night";
  lighting.update(1);
  const n = track.S, c = track.center, layout = group.userData.layout;
  const lines = (track.props ?? []).map((p) => { const co = Math.cos(p.yaw), si = Math.sin(p.yaw), h = p.half[0]; return [p.pos[0] - co * h, p.pos[2] + si * h, p.pos[0] + co * h, p.pos[2] - si * h]; })
    .concat((layout.perimeterLayout?.railSpans ?? []).map(([a, b]) => [a[0], a[2], b[0], b[2]]));
  const { wall, dir } = barrierReach(track, lines, 1e9);
  const at = (i, off) => lampAt(c[i][0] - dir[i * 2 + 1] * off, c[i][2] + dir[i * 2] * off);
  const road = [], even = [], beside = [], runoff = [], behind = [];
  const step = Math.hypot(c[1][0] - c[0][0], c[1][2] - c[0][2]), span = Math.round(70 / step);
  for (let i = 0; i < n; i++) road.push(at(i, 0));
  for (let i = 0; i < n; i += 4) {
    // darkest against brightest on the way from one lamp to the next
    let lo = Infinity, hi = 0;
    for (let k = 0; k < span; k++) { const v = road[(i + k) % n]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    even.push(lo / hi);
    for (const s of [0, 1]) {
      const sign = s ? 1 : -1, half = track.width[i] / 2, w = wall[s][i];
      beside.push(at(i, sign * (half + 2)) / road[i]);
      if (w < 1e8 && w - half > 9) runoff.push(at(i, sign * (half + w) / 2) / road[i]);
      if (w < 1e8 && w - half < 30) behind.push(at(i, sign * (w + 10)) / road[i]);
    }
  }
  // Light of another colour (stands, screens): where it is, and the most of it that reaches the middle of the road
  const glows = WORLD_ATMO.uGlowAt.value.map((g, k) => ({ at: g.clone(), tint: WORLD_ATMO.uGlowTint.value[k].clone() })).filter((g) => g.tint.x > 0);
  let spill = 0;
  for (const g of glows) for (let i = 0; i < n; i++) {
    const q = 1 - ((c[i][0] - g.at.x) ** 2 + (c[i][1] - g.at.y) ** 2 + (c[i][2] - g.at.z) ** 2) / g.at.w ** 2;
    if (q > 0) spill = Math.max(spill, q * q * g.tint.x * (1 - THREE.MathUtils.smoothstep(road[i], 0.4, 2.4)) / (road[i] * 1.7)); // as atmoLamps() adds it
  }
  return { truss: Boolean(group.getObjectByName("Lamp truss pylons")), glows, spill, road: median(road), dim: low(road, 0.02), even: low(even, 0.1), evenMid: median(even), beside: median(beside), runoff: median(runoff), runoffs: runoff.length, behind: median(behind), behindHigh: low(behind, 0.9) };
}

describe("light on the ground of a floodlit circuit", () => {
  for (const [name, file, ext] of [
    ["a desert circuit under masts", "../../assets/tracks/rot-916939/track.bin"],
    ["an alpine circuit under masts", "../../assets/tracks/rot-916937/track.bin"],
    ["a circuit turned into a town", "../../assets/tracks/rot-916936/track.bin", { character: "street", biome: "alpine" }],
    // STREET_TRACK names the track.bin of a real street circuit, whose walls stand near enough to carry the truss
    ...(process.env.STREET_TRACK ? [["a street circuit under a truss", process.env.STREET_TRACK]] : []),
  ]) {
    it(`is right on ${name}`, () => {
      const m = measure(file, ext);
      if (name.includes("truss")) expect(m.truss).toBe(true);
      expect(m.road).toBeGreaterThan(3);
      // from one lamp to the next the darkest place has at least half the light of the brightest, nearly everywhere
      expect(m.even).toBeGreaterThan(0.5);
      expect(m.evenMid).toBeGreaterThan(0.7);
      expect(m.dim).toBeGreaterThan(m.road * 0.5);
      expect(m.beside).toBeGreaterThan(0.85);
      expect(m.beside).toBeLessThan(1.05);
      if (m.runoffs >= 30) { // a street has hardly any run-off, and its lamps hang over what there is
        expect(m.runoff).toBeGreaterThan(0.55);
        expect(m.runoff).toBeLessThan(0.75);
      }
      expect(m.behindHigh).toBeLessThan(0.2);
      // a second colour of light: warm on the stands, and the road keeps the one white of the race lamps
      const warm = m.glows.filter((g) => g.tint.x > g.tint.z * 1.5);
      expect(warm.length).toBeGreaterThan(0);
      expect(m.spill).toBeLessThan(0.12);
    }, 240000);
  }
});
