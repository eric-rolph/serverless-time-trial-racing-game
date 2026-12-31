import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Vector3 } from "../public/vendor/three.module.js";
import { makeKerbSampler } from "../public/js/kerb-profile.js";
import { buildTrackMeshes, parseTrack, smoothedCurvature } from "../public/js/track.js";
import { parseTrackBytes } from "../public/js/world-colliders.js";
import { storedTwin, version2 } from "../../tools/v3-twin.mjs";

function ribbon(track) {
  const pos = new Float32Array(track.S * 2 * 3);
  for (let i = 0; i < track.S; i++) {
    const up = new Vector3(...track.up[i]);
    const side = up.clone().cross(new Vector3(...track.tangent[i])).normalize();
    for (const sign of [-1, 1]) {
      new Vector3(...track.center[i]).addScaledVector(side, sign * track.width[i] / 2)
        .addScaledVector(up, -0.02).toArray(pos, (2 * i + (sign > 0 ? 1 : 0)) * 3);
    }
  }
  return pos;
}

function banked(degrees) {
  const tangent = new Vector3(0, 0.08, 1).normalize();
  const up = new Vector3(0, 1, -0.08).normalize().applyAxisAngle(tangent, degrees * Math.PI / 180);
  const side = up.clone().cross(tangent);
  const track = {
    S: 4,
    center: [0, 1, 2, 3].map(i => tangent.clone().multiplyScalar(i * 2.5).toArray()),
    width: [11, 12, 13, 14],
    tangent: Array(4).fill(tangent.toArray()),
    up: Array(4).fill(up.toArray()),
  };
  return { track, up, side, tangent };
}

describe("TRK1 v2 kerb geometry", () => {
  it.each([-8, 0, 8])("matches the nominal road.c profile on both edges at %d degrees of bank", bank => {
    const { track, up, side, tangent } = banked(bank);
    const pos = ribbon(track);
    const center = tangent.clone().multiplyScalar(1.5 * 2.5);
    const half = 6.25;
    // Ramp endpoints and midpoint of the signed curvature fade. A linear
    // interpolation between opposite signed bends should not raise a kerb.
    for (const [k1, k2, blend] of [[0.025, -0.025, 0], [0.022, 0.022, 0], [-0.022, -0.025, 0.5], [0.025, 0.026, 1]]) {
      const sample = makeKerbSampler(track, [0, k1, k2, 0], pos, 2, () => null);
      for (const sign of [-1, 1]) for (const saw of [0.0005, 0.0195]) {
        const ring = sample(1, 0.5, sign, saw, 1);
        expect(ring).toHaveLength(6);
        // Independent values for the entry, top and halfway down the
        // outer chamfer, before the display's uniform +5 mm road lift.
        const entryLip = 0.008 * (2 / 33) ** 2 * (3 - 4 / 33);
        const expected = [
          [0, -0.025],
          [0.16, -0.0485 + blend * (0.0485 + entryLip + saw)],
          [0.86, -0.1513125 + blend * (0.1513125 + 0.008 + saw)],
          [0.98, -0.1689375 + 0.5 * blend * (0.1689375 + 0.008 + saw)],
        ];
        expected.forEach(([over, height], p) => {
          const rel = ring[p + 1].clone().sub(center);
          expect(rel.dot(tangent)).toBeCloseTo(0, 10);
          expect(rel.dot(side) * sign - half).toBeCloseTo(over, 10);
          expect(rel.dot(up) - 0.005).toBeCloseTo(height, 10);
        });
        // Guard the old primary tread location between the two new rows.
        // At 70 cm the lip ramp is 29/33 of the way from 0.12 to 0.78.
        const tread = ring[2].clone().lerp(ring[3], (0.70 - 0.16) / 0.70).sub(center);
        const lip = 0.008 * (29 / 33) ** 2 * (3 - 58 / 33);
        const nominal = -0.1278125 + blend * (0.1278125 + lip + saw);
        expect(Math.abs(tread.dot(up) - 0.005 - nominal)).toBeLessThan(0.0015);
        const exit = ring[4].clone().lerp(ring[5], 0.5).sub(center);
        expect(exit.dot(side) * sign - half).toBeCloseTo(1.1, 10);
        expect(exit.dot(up) - 0.005).toBeCloseTo(-0.1865625, 10);
      }
    }
  });

  it("tapers only inactive concrete and buries the skirt with one terrain lookup per ring", () => {
    const { track, side } = banked(8);
    let calls = 0;
    const sample = makeKerbSampler(track, [0, 0, 0.026, 0.026], ribbon(track), 2, () => {
      calls++;
      return -0.8;
    });
    const cap = sample(0, 0, -1, 0.01, 0.04);
    const deck = sample(2, 0, -1, 0.01, 0.04);
    expect(cap[3].clone().sub(cap[1]).dot(side)).toBeCloseTo(-0.86 * 0.04, 10);
    expect(deck[3].clone().sub(deck[1]).dot(side)).toBeCloseTo(-0.86, 10);
    for (const ring of [cap, deck]) expect(ring[5].y).toBeLessThan(-0.84);
    expect(calls).toBe(2);
  });

  it.each(["club", "gp", "rot-916936", "rot-916937"])("seals station and loop joins on %s", name => {
    const track = parseTrackBytes(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));
    expect(track.bytes[4]).toBe(2);
    const kappa = smoothedCurvature(track), pos = ribbon(track);
    const sample = makeKerbSampler(track, kappa, pos, 2, () => null);
    let gap = 0, overlap = Infinity;
    for (let i = 0; i < track.S; i++) {
      if (i !== track.S - 1 && Math.abs(kappa[i]) <= 0.022) continue;
      const j = (i + 1) % track.S;
      for (const sign of [-1, 1]) {
        const a = sample(i, 1, sign, 0.012, 1), b = sample(j, 0, sign, 0.012, 1);
        for (let p = 0; p < 6; p++) gap = Math.max(gap, a[p].distanceTo(b[p]));
        const start = (2 * i + (sign > 0 ? 1 : 0)) * 3;
        const end = (2 * j + (sign > 0 ? 1 : 0)) * 3;
        const chord = new Vector3().fromArray(pos, start).lerp(new Vector3().fromArray(pos, end), 0.5);
        const ring = sample(i, 0.5, sign, 0.012, 1);
        const outward = ring[3].clone().sub(ring[1]).normalize();
        overlap = Math.min(overlap, chord.sub(ring[0]).dot(outward));
      }
    }
    expect(gap).toBeLessThan(1e-9);
    expect(overlap).toBeGreaterThan(0.055);
  });
});

it("draws the kerbs of a version 3 circuit as those of its version 2 twin, which the car drives on", () => {
  const own = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), measureText: () => ({ width: 1 }),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => new Proxy(own, { get: (target, key) => target[key] ?? (() => {}) }) }) });
  const kerbs = (file) => {
    const bytes = Uint8Array.from(file);
    return buildTrackMeshes(parseTrack(bytes.buffer)).getObjectByName("Kerbs").geometry.attributes.position.array;
  };
  // 15: a map, but no living road, which has kerbs of its own (living-road.test.js)
  const old = kerbs(readFileSync(version2("rot-916939"))), now = kerbs(storedTwin("rot-916939", 15));
  expect(now.length).toBe(old.length);
  let far = 0;
  for (let i = 0; i < now.length; i++) far = Math.max(far, Math.abs(now[i] - old[i]));
  expect(far).toBeLessThan(0.002);
  vi.unstubAllGlobals();
});
