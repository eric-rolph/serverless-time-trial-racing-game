import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { buildRaceDayWorld, CAMP_KIT, joinModels } from "../public/js/race-day-world.js";
import { detailer, joinThings } from "../public/js/camp-models.js";
import { CELLS, SHEET, TV_STEP } from "../public/js/camp-atlas.js";
import { dogBones, DOG, DOG_JOINTS } from "../public/js/camp-dog.js";
import { CAMP_LAMPS, setCampLamps, stepCampLamps } from "../public/js/camp-lamps.js";
import { CAMP_LIFE_LIMITS } from "../public/js/camp-life.js";

// The detailed camp models take the place of the plain ones while the game runs. Breaking, mending and colliders know only
// the plain ones, so the detailed ones must have the same parts in the same places.

const MORE_PER_CAMP = 150_000; // triangles
let world, models;

beforeAll(() => {
  const base = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), measureText: () => ({ width: 20 }), createPattern: () => ({}),
  };
  const ctx = new Proxy(base, { get: (t, p) => (p in t ? t[p] : () => {}) });
  vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => ctx }) });
  const buf = Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url)));
  world = buildRaceDayWorld(buildWorldLayout(buf), { value: 0 }, { value: new THREE.Vector3() }, { value: 0 }, parseTrack(buf.buffer));
  models = detailer(CAMP_KIT);
}, 120_000);
afterAll(() => vi.unstubAllGlobals());

const asked = (o) => ({ tag: o.tag, w: o.w, h: o.h, d: o.d, variant: o.variant, opt: o.opt, seed: o.it.seed, plain: o.tpl.parts });
const size = (t) => {
  const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
  for (let v = 0; v < t.n; v++) for (let q = 0; q < 3; q++) { const x = t.p[v * 3 + q] + t.parts[t.r[v]].pivot[q]; b[q] = Math.min(b[q], x); b[q + 3] = Math.max(b[q + 3], x); }
  return b;
};
const each = (f) => { let n = 0; for (const V of world.venues.values()) if (V.near && V.big) for (const o of V.objs) if (o.tag !== "rope" && !CAMP_KIT.FLEET_TAGS.has(o.tag)) { f(o, V); n++; } return n; };

describe("detailed camp models", () => {
  it("have the parts of the plain ones, centred where those are", () => {
    const n = each((o) => {
      const t = models.model(asked(o)), at = new Map(t.parts.map((p) => [p.name, p]));
      expect([...at.keys()].sort(), o.tag).toEqual(o.tpl.parts.map((p) => p.name).sort());
      for (const p of o.tpl.parts) for (let q = 0; q < 3; q++) expect(Math.abs(at.get(p.name).pivot[q] - p.pivot[q]), `${o.tag} ${p.name}`).toBeLessThan(0.11); // templates are shared between sizes a hand apart
    });
    expect(n).toBeGreaterThan(100);
  }, 120_000);

  it("are sound and stay within reach of the plain shape, since that is what a car hits", () => {
    each((o) => {
      const t = models.model(asked(o)), a = size(o.tpl), b = size(t);
      for (let i = 0; i < t.p.length; i++) if (!Number.isFinite(t.p[i]) || !Number.isFinite(t.nrm[i])) throw new Error(o.tag + ": not a number");
      const room = o.tag === "coach" ? 0.95 : o.tag === "grill" ? 0.45 : 0.40; // open doors, hoses, shoes by the steps
      for (const q of [0, 2]) { expect(b[q], o.tag).toBeGreaterThan(a[q] - room); expect(b[q + 3], o.tag).toBeLessThan(a[q + 3] + room); }
      expect(b[4], o.tag).toBeLessThan(a[4] + 0.3);
    });
  }, 120_000);

  it("keep the rooms of the coaches inside their skin, sloping noses and round roofs too", () => {
    const skyline = (t) => { // highest point over every 20 cm of length, along the edges of the triangles
      const top = new Map(), at = (v, q) => t.p[v * 3 + q] + t.parts[t.r[v]].pivot[q];
      for (const list of [t.big, t.small]) for (let i = 0; i < list.length; i += 3) for (let e = 0; e < 3; e++) {
        const a = list[i + e], b = list[i + (e + 1) % 3], n = Math.ceil(Math.abs(at(a, 0) - at(b, 0)) / 0.05) + 1; if (Math.max(Math.abs(at(a, 2)), Math.abs(at(b, 2))) > 1.12) continue; // doors and awnings hang outside
        for (let k = 0; k <= n; k++) { const z = Math.round((at(a, 0) + (at(b, 0) - at(a, 0)) * k / n) / 0.2), y = at(a, 1) + (at(b, 1) - at(a, 1)) * k / n; if (!(top.get(z) >= y)) top.set(z, y); }
      }
      return top;
    };
    const seen = new Set();
    each((o) => {
      if (o.tag !== "coach" || o.opt.deck) return; seen.add(o.opt.kind);
      const plain = skyline(o.tpl), fine = skyline(models.model(asked(o)));
      for (const [k, y] of fine) { const near = Math.max(...[k - 1, k, k + 1].map((q) => plain.get(q) ?? -1)); if (near > 0 && y > 1.6) expect(y, `${o.opt.kind} at ${(k * 0.2).toFixed(1)} m`).toBeLessThan(near + 0.12); }
    });
    expect(seen.size).toBeGreaterThan(3);
  }, 120_000);

  it("keep a camp within its share of triangles, the things people carry included", () => {
    const things = joinThings(CAMP_KIT, CAMP_LIFE_LIMITS.things);
    for (const V of world.venues.values()) if (/^camp:\d+$/.test(V.key)) {
      let plain = 0, fine = 0; for (const o of V.objs) { if (o.tag === "rope" || CAMP_KIT.FLEET_TAGS.has(o.tag)) continue; const t = models.model(asked(o)); plain += (o.tpl.big.length + o.tpl.small.length) / 3; fine += (t.big.length + t.small.length) / 3; }
      expect(fine - plain + things.I.length / 3 - CAMP_LIFE_LIMITS.plainTriangles, V.key).toBeLessThan(MORE_PER_CAMP);
    }
  }, 120_000);

  it("join into meshes whose vertices know their row", () => {
    const V = world.venues.get("camp:0"), list = V.objs.filter((o) => o.tag === "grill" || o.tag === "cooler").map((o) => ({ row: o.row, tints: o.tints, plain: o.tpl.parts, model: models.model(asked(o)), o }));
    for (const which of ["big", "small"]) { const m = joinModels(list, which), rows = new Set(m.R); for (const r of rows) expect(list.some(({ o }) => r >= o.row && r < o.row + o.tpl.parts.length)).toBe(true); expect(Math.max(...m.I.subarray(0, 60000))).toBeLessThan(m.P.length / 3); }
  });
});

describe("the things on the table and in the hands", () => {
  it("come in the numbers camp-life.js asked for, every copy with its own place in the table of positions", () => {
    const counts = CAMP_LIFE_LIMITS.things, m = joinThings(CAMP_KIT, counts), slots = new Set(m.S);
    expect(slots.size).toBe(counts.reduce((a, b) => a + b, 0));
    expect(Math.max(...slots)).toBe(slots.size - 1);
    for (let i = 0; i < m.P.length; i++) if (!Number.isFinite(m.P[i])) throw new Error("not a number at " + i);
  });
});

describe("the picture sheet", () => {
  it("has every cell inside and none over another", () => {
    const list = Object.entries(CELLS);
    for (const [name, [x, y, w, h]] of list) { expect(x >= 0 && y >= 0 && x + w <= SHEET && y + h <= SHEET, name).toBe(true); }
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const [, a] = list[i], [, b] = list[j]; expect(a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3], `${list[i][0]} over ${list[j][0]}`).toBe(false); }
  });

  it("keep the coals inside the round bowl of the kettle, seen from below and with the lid shut", () => {
    const o = [...world.venues.values()].flatMap((V) => V.objs).find((q) => q.tag === "grill" && q.variant === 1);
    for (const m of [models.model(asked(o)), o.tpl]) {
      const part = m.parts.findIndex((p) => p.name === "coals"), at = m.parts[part].pivot; let n = 0;
      for (let v = 0; v < m.n; v++) if (m.r[v] === part) { n++; expect(Math.hypot(m.p[v * 3] + at[0], m.p[v * 3 + 2] + at[2])).toBeLessThan(0.285); }
      expect(n).toBeGreaterThan(20);
    }
  });

  it("have a dog in one skin that hangs on its own joints", () => {
    const m = joinThings(CAMP_KIT, CAMP_LIFE_LIMITS.things), first = CAMP_LIFE_LIMITS.things.slice(0, 30).reduce((a, b) => a + b, 0), paws = CAMP_LIFE_LIMITS.things.slice(0, 36).reduce((a, b) => a + b, 0);
    const own = (s) => (s >= first && s < first + 11) || (s >= paws && s < paws + 4); let n = 0;
    for (let v = 0; v < m.S.length; v++) if (m.L[v * 4 + 2] & 32) { n++; if (!own(m.S[v]) || !own(m.Q[v * 4 + 2]) || m.Q[v * 4 + 3] > 32768) throw new Error(`corner ${v} hangs on ${m.S[v]} and ${m.Q[v * 4 + 2]}`); }
    expect(n).toBeGreaterThan(2000); expect(n).toBeLessThan(6000);
    expect(dogBones([0, 0, 0])[0]).toBe(0); expect(dogBones([0, 0.23, 0.45])[0]).toBe(1);
    for (let k = 0; k < 4; k++) { const [x, y, z] = DOG_JOINTS[11 + k]; expect(dogBones([x, y - 0.02, z + 0.03])[0]).toBe(11 + k); expect(y).toBeCloseTo(DOG.hip[1] - DOG.upper - DOG.lower, 6); }
  });

  it("show four pictures on a television, all on the sheet", () => {
    const [x, y, w, h] = CELLS.tv; expect(TV_STEP[0]).toBeGreaterThanOrEqual(w); expect(TV_STEP[1]).toBeGreaterThanOrEqual(h);
    const all = [x, y, x + TV_STEP[0] + w, y + TV_STEP[1] + h];
    for (const [name, c] of Object.entries(CELLS)) if (name !== "tv") expect(c[0] >= all[2] || c[1] >= all[3] || c[0] + c[2] <= all[0] || c[1] + c[3] <= all[1], name).toBe(true);
  });

  it("are lit by the nearest eight lamps, and by none that is broken", () => {
    setCampLamps([...Array.from({ length: 20 }, (_, i) => [i, 2, 0, 1, null]), [0, 2, 1, 1, { broken: true }]]);
    for (let k = 0; k < 200; k++) stepCampLamps(new THREE.Vector3(0, 1, 0), k * 0.1);
    const lit = CAMP_LAMPS.uCampLamps.value.filter((l) => l.w !== 0); expect(lit).toHaveLength(8);
    for (const l of lit) { expect(l.x).toBeLessThan(8); expect(l.z).toBe(0); }
  });
});
