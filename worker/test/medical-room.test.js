import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";
import { armFrom, armTo, bodyCapsules, inCockpit, nearCar } from "../public/js/crew-space.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("arms and the shape of the car", () => {
  it("armFrom undoes armTo, on both sides", () => {
    for (const side of [1, -1]) {
      const P = new Float64Array(20); P[0] = 0.4; P[2] = 0.2;
      expect(armTo(P, side, 1, 0, 2, 0.7, 1, 1 + side * 0.2, 1.1, 2.4, 0.3)).toBeLessThan(0.02);
      const C = bodyCapsules(P, 1, 0, 2, 0.7, 1, new Float64Array(112)) && new Float64Array(112); bodyCapsules(P, 1, 0, 2, 0.7, 1, C);
      const o = (side > 0 ? 4 : 7) * 7, e = [C[o + 3], C[o + 4], C[o + 5]], w = [0, 1, 2].map((a) => C[o + 7 + a] + (C[o + 10 + a] - C[o + 7 + a]) * 0.29 / 0.23), Q = P.slice(), i = side > 0 ? 5 : 8;
      Q[i] = Q[i + 1] = Q[i + 2] = 0; Q[side > 0 ? 18 : 19] = 0; armFrom(Q, side, 1, 0, 2, 0.7, 1, ...e, ...w);
      const D = new Float64Array(112); bodyCapsules(Q, 1, 0, 2, 0.7, 1, D);
      for (let k = o; k < o + 21; k++) expect(D[k]).toBeCloseTo(C[k], 3);
    }
  });
  it("one can reach under the halo and over it, but not through it", () => {
    expect(nearCar(0.316, 0.733, 0.085, 0)).toBeLessThan(0);      // in the hoop
    expect(nearCar(0.316, 0.87, 0.085, 0)).toBeGreaterThan(0.08); // over it
    expect(nearCar(0.30, 0.62, 0.0, 0)).toBeGreaterThan(0.04);    // between the hoop and the edge of the cockpit
    expect(inCockpit(0, 0.4, 0)).toBe(true); expect(inCockpit(0.5, 0.4, 0)).toBe(false);
  });
});

describe("nobody passes through the car, the driver or anybody else", () => {
  let R = null;
  beforeAll(async () => {
    const m = await loadModules(root), track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks/gp/track.bin"))).buffer);
    R = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
  }, 60000);
  for (const [hurt, pose] of [["back", "on wheels"], ["leg", "nose up"]]) it(`${hurt}, ${pose}`, () => {
    const r = measure(R, 100, { kind: { ...crashKind(200), pose, level: 2, hurt: HURT[hurt], fire: false, worldFire: false, two: false, player: true } });
    const F = r.faults.filter((f) => f.group !== "driver alone"), long = F.reduce((a, f) => a + f.last - f.from, 0), bad = F.filter((f) => f.deep > 0.12 && f.last - f.from > 0.6);
    expect(bad.map((f) => `${f.who} ${f.what} ${(f.deep * 100).toFixed(0)} cm ${(f.last - f.from).toFixed(1)} s`)).toEqual([]);
    expect(long).toBeLessThan(14); // it was about 160 s before there was medical-room.js
  }, 60000);
  it("no arm jumps back and forth between two ways out", () => {
    const last = new Map(); let jumps = 0;
    measure(R, 100, { kind: { ...crashKind(200), pose: "on wheels", level: 2, hurt: HURT.trapped, fire: false, worldFire: false, two: false, player: true, fps: 60 }, each: () => {
      const M = R.rd.medical, B = M?.bodies, shot = M?.shot; if (!shot || !B?.list) return;
      for (const p of B.list) for (let i = 0; i < 2; i++) {
        const o = (4 + i * 3) * 7, H = Array.from(B.C[p.id].subarray(o + 10, o + 13)), key = p.id * 2 + i, L = last.get(key), d = L?.shot === shot ? H.map((v, a) => v - L.H[a]) : [0, 0, 0];
        if (L?.shot === shot && p.t > 0.1 && d[0] * L.d[0] + d[1] * L.d[1] + d[2] * L.d[2] < 0 && Math.min(Math.hypot(...d), Math.hypot(...L.d)) > 0.05) jumps++;
        last.set(key, { shot, H, d });
      }
    } });
    expect(last.size).toBeGreaterThan(6);
    expect(jumps).toBeLessThan(5); // it was more than 50
  }, 60000);
});
