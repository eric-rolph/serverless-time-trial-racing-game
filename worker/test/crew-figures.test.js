import { readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { CrewIdle, JOB } from "../public/js/crew-idle.js";
import { CrewFigures, HANDS, THING, bones, crewLook, lookOf, standing, unfold } from "../public/js/crew-figures.js";

const MODELS = new URL("../public/models/", import.meta.url), BODIES = 8, STEPS = 3, THINGS = 5, NB = 31, CAP = 72, WIDE = 128;
const F_HEAD = 36, F_HANDL = 48, F_HANDR = 60, FARM = 0.29, ROLES = ["MARSHAL", "FIRE", "MEDIC", "RECOVERY"];
const read = () => { const raw = gunzipSync(readFileSync(new URL("crew.bin", MODELS))); return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength); };
let kit;
beforeAll(() => { kit = unfold(read()); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The show alone, on flat ground, with the camera a few metres away; `ready` puts the bodies there without a graphics card. */
function show({ ready = true } = {}) {
  const scene = new THREE.Scene(), cl = new CrowdLife({ scene, THREE, applyWorldAtmosphere: null, seed: 5, ambience: { userData: { sampleGroundHeight: () => 0 } }, layout: null, track: null });
  cl._dirTimer = cl._pitCd = 1e9; cl.externalCamps = true;
  if (ready) { cl.figures.ready = true; cl.figures.parts = kit.parts; }
  const ctx = { carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0, camPos: new THREE.Vector3(0, 1.6, 8), camFwd: new THREE.Vector3(0, 0, -1), caution: false, flagMode: 0, paused: false, rivals: null };
  return { cl, scene, step: (n) => { for (let i = 0; i < n; i++) cl.update(1 / 60, ctx); } };
}
const simpleHidden = (cl, a) => cl._trim[0].array[a.mi * cl._bodyMult[0] * 4 + 3] === -1; // the actor's own place, also after its release
/** The bone b of a row as crowd-life frames it: where the body's point p of the standing pose has gone. */
function place(F, row, b, p) {
  const d = F.data, o = row * WIDE * 4 + b * 12;
  return [0, 4, 8].map((r) => d[o + r] * p[0] + d[o + r + 1] * p[1] + d[o + r + 2] * p[2] + d[o + r + 3]);
}

describe("the crew file", () => {
  it("holds eight bodies in three steps of detail within the budget", () => {
    expect(kit.parts).toHaveLength(BODIES * STEPS + THINGS * 2);
    for (let b = 0; b < BODIES; b++) {
      const n = [0, 1, 2].map((s) => kit.parts[b * STEPS + s].count / 3);
      expect(n[0]).toBeGreaterThan(8000); expect(n[0]).toBeLessThanOrEqual(12000);
      expect(n[1]).toBeLessThanOrEqual(2700); expect(n[2]).toBeLessThanOrEqual(750); // the simple figure has about 1,500
    }
  });

  it("weighs less than 3.5 MB with all its pictures", () => {
    let bytes = statSync(new URL("crew.bin", MODELS)).size;
    for (let i = 0; i < BODIES + 3; i++) for (const s of ["", "_s"]) bytes += statSync(new URL(`crew_${i}${s}.webp`, MODELS)).size;
    bytes += statSync(new URL("crew_11.webp", MODELS)).size; // the faces
    expect(bytes).toBeLessThan(3.5e6);
  });

  it("has whole triangles, whole weights and only bones that exist", () => {
    const n = kit.position.length / 4;
    let high = 0;
    for (const i of kit.index) if (i > high) high = i;
    expect(high).toBe(n - 1);
    let bad = 0;
    for (let i = 0; i < n; i++) {
      const w = kit.weight.subarray(i * 4, i * 4 + 4), s = kit.skin.subarray(i * 4, i * 4 + 4);
      if (w[0] + w[1] + w[2] + w[3] !== 255 || Math.max(...s) >= NB) bad++;
    }
    expect(bad).toBe(0);
  });

  it("stands upright on the ground, as wide as the clear space it was measured for", () => {
    for (let b = 0; b < BODIES; b++) {
      const p = kit.parts[b * STEPS];
      let low = 9, top = 0, front = 0;
      for (let k = p.start; k < p.start + p.count; k++) { const v = kit.index[k] * 4; low = Math.min(low, kit.position[v + 1] / 4096); top = Math.max(top, kit.position[v + 1] / 4096); front = Math.max(front, Math.abs(kit.position[v + 2] / 4096)); }
      expect(Math.abs(low)).toBeLessThan(0.02); expect(top).toBeGreaterThan(1.68); expect(top).toBeLessThan(1.8); expect(front).toBeLessThan(0.25);
    }
  });

  it("holds the things of the crews where the simple ones hang", () => {
    const box = (thing, step) => {
      const p = kit.parts[BODIES * STEPS + thing * 2 + step], lo = [9, 9, 9], hi = [-9, -9, -9];
      for (let k = p.start; k < p.start + p.count; k++) for (let c = 0; c < 3; c++) { const x = kit.position[kit.index[k] * 4 + c] / 4096; lo[c] = Math.min(lo[c], x); hi[c] = Math.max(hi[c], x); }
      return { lo, hi, n: p.count / 3 };
    };
    for (const [name, lo, hi] of [["EXTINGUISHER", [-0.09, -0.49, -0.10], [0.09, 0.03, 0.13]], ["BAG", [-0.12, -0.42, -0.25], [0.12, 0.02, 0.25]], ["CUTTER", [-0.16, -0.18, -0.29], [0.16, 0.18, 0.46]], ["STRETCHER", [-0.30, -0.13, -2.24], [0.30, 0.06, 0.40]], ["RADIO", [-0.05, -0.08, -0.04], [0.05, 0.12, 0.04]]])
      for (const step of [0, 1]) {
        const b = box(THING[name], step);
        for (let c = 0; c < 3; c++) { expect(b.lo[c], `${name} ${step}`).toBeGreaterThan(lo[c]); expect(b.hi[c], `${name} ${step}`).toBeLessThan(hi[c]); }
        expect(b.n).toBeLessThanOrEqual(step ? 600 : 2600);
      }
  });

  it("refuses anything else", () => { expect(() => unfold(new ArrayBuffer(64))).toThrow("not a crew file"); });
});

describe("the bones", () => {
  it("leave the standing body as it is in the file", () => {
    const rest = standing(), f = new Float64Array(NB * 12), P = new Float64Array(20);
    P[6] = P[9] = 0.55; P[17] = 0.09; f[0] = f[4] = f[8] = 1; f[10] = 0.9;
    bones(f, P, [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], null, null, null);
    for (let b = 0; b < NB; b++) for (let c = 0; c < 3; c++) {
      const o = b * 12, back = f[o + c] * rest[o + 9] + f[o + 3 + c] * rest[o + 10] + f[o + 6 + c] * rest[o + 11] + f[o + 9 + c];
      expect(back).toBeCloseTo(0, 9); // each joint goes back to the origin
    }
  });

  it("keeps cloth outside a bent joint without stretching the forearm or shin", () => {
    const f = new Float64Array(NB * 12), pose = new Float64Array(20);
    const axis = (b, c) => f.subarray(12 * b + 3 * c, 12 * b + 3 * c + 3);
    const vec = (a, b) => a.map((x, j) => x - b[j]);
    const length = v => Math.hypot(...v);
    const dot = (a, b) => a.reduce((sum, x, j) => sum + x * b[j], 0);
    for (const scale of [.89, 1.08]) {
      f[0] = f[4] = f[8] = scale;
      for (const bend of [0, .4, 1.25, 2.4, 2.6]) {
        pose[5] = pose[8] = 1.2;
        pose[6] = pose[9] = .43;
        pose[7] = pose[10] = pose[12] = pose[14] = bend;
        pose[18] = 1.9;
        pose[19] = -.6;
        bones(f, pose, HANDS.FLAT, HANDS.GRIP, null, null, null);
        for (const b of [7, 20, 15, 28]) {
          const arm = b === 7 || b === 20;
          const seam = vec(axis(b, 3), axis(b + 1, 3));
          const offset = dot(seam, axis(b, 2)) / length(axis(b, 2)) / scale;
          const reach = length(vec(axis(b + 2, 3), axis(b + 1, 3))) / scale;
          expect(reach).toBeCloseTo(arm ? .235 : .36, 9);
          expect(Math.abs(offset)).toBeLessThan(.02);
          const width = length(axis(b, 2)) / scale;
          expect(width).toBeLessThan(1.45);
          if (!bend) {
            expect(offset).toBeCloseTo(0, 9);
            expect(width).toBeCloseTo(1, 9);
          } else {
            expect(arm ? -offset : offset).toBeGreaterThan(0);
            expect(width).toBeGreaterThan(1);
          }
        }
      }
    }
  });

  it("put head and hands where the simple figure has them, in every act of a rescue", () => {
    const rest = standing(), joint = (b) => { const o = b * 12; return [0, 1, 2].map((r) => -(rest[o + r * 3] * rest[o + 9] + rest[o + r * 3 + 1] * rest[o + 10] + rest[o + r * 3 + 2] * rest[o + 11])); };
    // what a hand holds lies on the straight line through the forearm, a little beyond the wrist
    const palm = (b) => { const e = joint(b), w = joint(b + 1), l = Math.hypot(w[0] - e[0], w[1] - e[1], w[2] - e[2]); return e.map((x, k) => x + (w[k] - x) / l * FARM); };
    const { cl, step } = show();
    ["IDLE", "KNEEL_WORK", "PUSH", "CARRY", "SPRAY", "ARMS_CROSSED", "SIGNAL", "STEADY", "KNEEL", "RADIO", "FLAG"].forEach((act, i) => {
      const h = cl.castClaim(ROLES[i % 4], i * 1.5 - 7, 0, 0, 0.4 * i, { seed: 11 * i + 3, scale: 0.94 + 0.01 * i });
      cl.castAct(h, act); step(50 + 7 * i);
      const a = cl._castOf(h), F = cl.figures;
      expect(a.fig, act).toBeGreaterThanOrEqual(0);
      for (const [bone, frame, p] of [[4, F_HEAD, joint(4)], [8, F_HANDL, palm(8)], [21, F_HANDR, palm(21)]]) {
        const at = place(F, a.fig, bone, p);
        for (let k = 0; k < 3; k++) expect(Math.abs(at[k] - a.fr[frame + 9 + k]), `${act} ${bone}`).toBeLessThan(0.002);
      }
      cl.castRelease(h, true);
    });
  });

  it("preserves a loaded boot through the whole kneel, push-off, turn and walk", () => {
    const { cl, step } = show();
    // Sample the real, fully skinned boots at the highest detail level.
    // An ankle trace alone misses the toe turning into the ground.
    const boots = Array.from({ length: BODIES }, (_, b) => {
      const { start, count } = kit.parts[b * STEPS];
      return [...new Set(kit.index.slice(start, start + count))].map(i => i * 4).filter(v => kit.position[v + 1] < .09 * 4096);
    });
    const lowest = (row) => {
      let bottom = Infinity;
      for (const v of boots[cl.figures.rows[row].body]) {
        const p = kit.position, d = cl.figures.data;
        let y = 0;
        for (let i = 0; i < 4; i++) if (kit.weight[v + i]) {
          const k = row * WIDE * 4 + kit.skin[v + i] * 12 + 4;
          y += (d[k] * p[v] + d[k + 1] * p[v + 1] + d[k + 2] * p[v + 2] + d[k + 3] * 4096) * kit.weight[v + i];
        }
        bottom = Math.min(bottom, y / (255 * 4096));
      }
      return bottom;
    };
    const P = new Float64Array(20);
    P[0] = .3; P[11] = 1.5; P[12] = 1.55; P[13] = .1; P[14] = 1.67;
    for (let i = 0; i < 6; i++) {
      const h = cl.castClaim(i & 1 ? "FIRE" : "MARSHAL", 0, 0, 0, 0, { seed: 11 + i * 7, scale: 1 }), a = cl._castOf(h);
      // Cover both an interrupted pose and the full track inspection.
      const inspect = i > 0 && i < 4, turn = inspect ? 350 : 256;
      const c = { id: 0, h, P: new Float64Array(20), px: 0, py: 0, pz: 0, yaw: 0 };
      const idle = new CrewIdle({ crew: [c], cast: cl, _look: (_, mode, x, y, z) => cl.castLook(h, mode, x, y, z) });
      idle.book[0].kind = JOB.GROUND;
      let gap = 0, pushing = false;
      for (let frame = 0; frame < turn + 259; frame++) {
        if (inspect && frame < 345) { c.t = frame / 60; idle.perform(c, {}, 1 / 60); }
        if (!inspect && frame === 30) cl.castPose(h, P, .50);
        if (frame === (inspect ? 345 : 151)) cl.castAct(h, "IDLE");
        const yaw = 2.35 * Math.min(1, Math.max(0, (frame - turn) / 55));
        if (frame >= turn + 115) cl.castWalk(h, a.x + Math.sin(yaw), a.z + Math.cos(yaw), 1.45);
        cl.castYaw(h, yaw); step(1);
        gap = Math.max(gap, Math.abs(lowest(a.fig)));
        if (frame > (inspect ? 276 : 151) && frame < turn && !pushing && a.tread.U[1] >= 0) {
          expect(a.tread.U[0]).toBe(-1); // the front boot carries the rise
          pushing = true;
        }
      }
      expect(pushing).toBe(true);
      expect(gap).toBeLessThan(.020);
      cl.castRelease(h, true);
    }
  });
  it("keep both soles out of the ground while somebody kneels, walks and runs", () => {
    const { cl, step } = show();
    let low = 9;
    const lowest = (row, body) => {
      const p = kit.parts[body * STEPS + 2];
      for (let k = p.start; k < p.start + p.count; k++) {
        const v = kit.index[k] * 4; let y = 0;
        for (let b = 0; b < 4; b++) if (kit.weight[v + b]) y += kit.weight[v + b] / 255 * place(cl.figures, row, kit.skin[v + b], [kit.position[v] / 4096, kit.position[v + 1] / 4096, kit.position[v + 2] / 4096])[1];
        low = Math.min(low, y);
      }
    };
    for (const act of ["IDLE", "KNEEL_WORK", "KNEEL"]) {
      const h = cl.castClaim("MARSHAL", 0, 0, 0, 0, { seed: 4, scale: 1 }), a = cl._castOf(h);
      cl.castAct(h, act); step(90); lowest(a.fig, cl.figures.rows[a.fig].body); cl.castRelease(h, true);
    }
    expect(low).toBeGreaterThan(-0.035);
  });
});

describe("who is who", () => {
  it("sends one doctor at most", () => {
    for (let seed = 0; seed < 30; seed++) {
      const rows = [];
      for (let i = 0; i < 4; i++) { const L = crewLook("MEDIC", seed * 3.1 + i, -1, rows); rows.push({ used: true, body: L.body, word: L.word, hat: L.hat[1], fade: L.suit[0] }); }
      expect(rows.filter((r) => r.word === 4).length).toBeLessThanOrEqual(1);
    }
    expect(lookOf("MEDIC", 3, 1).word).toBe(4); // asked for
  });

  it("dresses every role in its own bodies and words", () => {
    for (let s = 0; s < 40; s++) {
      expect([0, 1, 5]).toContain(lookOf("MARSHAL", s).body); expect(lookOf("MARSHAL", s).word).toBe(0);
      expect([2, 6]).toContain(lookOf("MEDIC", s).body); expect([1, 4]).toContain(lookOf("MEDIC", s).word);
      expect([3, 7]).toContain(lookOf("FIRE", s).body); expect(lookOf("FIRE", s).word).toBe(2);
      const R = lookOf("RECOVERY", s); expect([4, 5]).toContain(R.body); expect(R.word).toBe(3); // the third man is the older marshal in yellow
      if (R.body !== 4) expect(R.suit[3]).toBeGreaterThan(0);
    }
  });

  it("shows no face twice in the largest rescue, and as few bodies twice as there can be", () => {
    for (let seed = 0; seed < 60; seed++) {
      const rows = [];
      for (const [role, n] of [["MARSHAL", 4], ["MEDIC", 3], ["RECOVERY", 3], ["FIRE", 3], ["MEDIC", 1]]) for (let i = 0; i < n; i++) {
        const L = crewLook(role, seed * 7.3 + i, -1, rows), head = L.body * 2 + L.face;
        expect(L.face === 0 || L.face === 1).toBe(true); expect(rows.some((r) => r.head === head), `${role} ${seed}`).toBe(false);
        rows.push({ used: true, body: L.body, head, word: L.word, hat: L.hat[1], fade: L.suit[0] });
      }
      const M = rows.filter((r) => r.word === 0); expect(new Set(M.map((r) => r.body)).size).toBe(3); // four marshals, three bodies
    }
  });

  it("puts nobody beside his double while there is another choice", () => {
    for (let seed = 0; seed < 30; seed++) {
      const rows = [];
      for (const [role, n] of [["MARSHAL", 3], ["MEDIC", 2], ["FIRE", 2]]) for (let i = 0; i < n; i++) {
        const L = crewLook(role, seed * 7.3 + i, -1, rows);
        expect(rows.some((r) => r.body === L.body), `${role} ${seed}`).toBe(false);
        rows.push({ used: true, body: L.body, head: L.body * 2 + L.face, word: L.word, hat: L.hat[1], fade: L.suit[0] });
      }
    }
  });

  it("knows the same hands for all", () => { for (const h of Object.values(HANDS)) { expect(h).toHaveLength(5); expect(h.every(Number.isFinite)).toBe(true); } });
});

describe("in the show", () => {
  it("replaces the simple figure of a rescuer and gives the row back", () => {
    const { cl, step } = show();
    const h = cl.castClaim("MEDIC", 0, 0, 0, 0, { seed: 3 }), guest = cl.castClaim("SPECTATOR", 2, 0, 0, 0, { seed: 4 });
    step(5);
    const a = cl._castOf(h);
    expect(a.fig).toBe(0); expect(simpleHidden(cl, a)).toBe(true); expect(cl.figures.stats.rows).toBe(1); expect(cl.figures.mesh.visible).toBe(true);
    if (guest) expect(cl._castOf(guest)?.fig ?? -1).toBe(-1);
    cl.castRelease(h, true); step(2);
    expect(cl.figures.stats.rows).toBe(0); expect(cl.figures.mesh.visible).toBeFalsy(); expect(a.fig).toBe(-1); expect(simpleHidden(cl, a)).toBe(false);
  });

  it("keeps the simple figure where the files do not come, and says so once", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {}), { cl, step } = show({ ready: false });
    const h = cl.castClaim("MARSHAL", 0, 0, 0, 0, { seed: 3 });
    step(1200); await cl.figures.load(); step(5);
    expect(cl.figures.failed).toBe(true); expect(cl._castOf(h).fig).toBe(-1); expect(simpleHidden(cl, cl._castOf(h))).toBe(false); expect(warn).toHaveBeenCalledTimes(1);
  });

  it("gives the real bodies to those already there as soon as they arrive, one after the other", () => {
    const { cl, step } = show({ ready: false });
    vi.spyOn(cl.figures, "load").mockResolvedValue(false);
    const all = [0, 1, 2].map((x) => cl._castOf(cl.castClaim("MARSHAL", x, 0, 0, 0, { seed: 3 + x })));
    step(5); for (const a of all) expect(simpleHidden(cl, a)).toBe(false);
    cl.figures.ready = true; cl.figures.parts = kit.parts; step(2);
    expect(all.filter((a) => a.fig >= 0)).toHaveLength(1); // not the whole crew in one picture
    step(30); for (const a of all) { expect(a.fig).toBeGreaterThanOrEqual(0); expect(simpleHidden(cl, a)).toBe(true); }
  });

  it("goes back to the simple figure when the graphics card forgets the pictures, and fetches them again", () => {
    const { cl, step } = show(), F = cl.figures, h = cl.castClaim("MARSHAL", 0, 0, 0, 0, { seed: 3 }), a = cl._castOf(h);
    step(5); expect(a.fig).toBe(0);
    const load = vi.spyOn(F, "load").mockResolvedValue(true), old = F.uniforms.uFigColor.value = { dispose: vi.fn() };
    F.restore(); step(1);
    expect(F.uniforms.uFigColor.value).toBe(F._blank[0]); expect(old.dispose).not.toHaveBeenCalled(); // it belongs to the lost context
    expect(load).toHaveBeenCalledTimes(1); expect(a.fig).toBe(-1); expect(simpleHidden(cl, a)).toBe(false); expect(F.stats.rows).toBe(0);
  });

  it("asks for the files as soon as the show runs, long before the first rescuer, and only once", () => {
    const { cl, step } = show({ ready: false }), load = vi.spyOn(cl.figures, "load").mockResolvedValue(false);
    step(20); expect(load).not.toHaveBeenCalled(); // the first pictures have the line to themselves
    step(60); expect(load).toHaveBeenCalledTimes(1);
    cl.castClaim("MARSHAL", 0, 0, 0, 0, { seed: 3 }); step(600); expect(load).toHaveBeenCalledTimes(1);
  });

  it("asks again until everything is there, and keeps what has arrived", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.stubGlobal("createImageBitmap", async () => ({ width: 640, close() {} }));
      const packed = readFileSync(new URL("crew.bin", MODELS)), asked = new Map(); let broken = true;
      vi.stubGlobal("fetch", async (url) => {
        const name = String(url).split("/").pop(); asked.set(name, (asked.get(name) || 0) + 1);
        if (broken && name === "crew_4.webp") return new Response("", { status: 503 });
        return new Response(name === "crew.bin" ? packed : new Uint8Array(8));
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {}), F = new CrewFigures({ THREE });
      const settled = async (p) => { let done = false, value; p.then((v) => { done = true; value = v; }); while (!done) { await vi.advanceTimersByTimeAsync(200); await new Promise((r) => setImmediate(r)); } return value; };
      expect(await settled(F.load())).toBe(false);
      expect(F.failed).toBe(true); expect(asked.get("crew_4.webp")).toBe(3);
      await vi.advanceTimersByTimeAsync(20000); expect(await settled(F.load())).toBe(false);
      broken = false; await vi.advanceTimersByTimeAsync(20000);
      expect(await settled(F.load())).toBe(true);
      expect(F.failed).toBe(false); expect(asked.get("crew.bin")).toBe(1); expect(asked.get("crew_0.webp")).toBe(1); expect(asked.get("crew_4.webp")).toBe(7);
      expect(warn).toHaveBeenCalledTimes(1); expect(F._layers.pictures).toHaveLength(23);
      // The card is asked for room with all the smaller copies before the first picture goes up: without them the suits sparkle in the distance
      const did = [], card = { initTexture: (t) => did.push(`room ${t.generateMipmaps}`), copyTextureToTexture: () => did.push("picture") };
      F._upload(card); F._upload(card);
      expect(did).toEqual(["room true", "room true", "picture", "picture"]);
      F.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("has a row for everybody a rescue can need, and none for one more", () => {
    const { cl } = show(), F = cl.figures, look = lookOf("MARSHAL", 1);
    for (let i = 0; i < CAP; i++) expect(F.wear(look)).toBe(i);
    expect(F.wear(look)).toBe(-1);
    F.drop(7, false); expect(F.wear(look)).toBe(7);
  });

  it("draws everybody with one call, finer from near than from afar, and nobody behind the camera", () => {
    const { cl, step } = show(), F = cl.figures;
    for (const [x, z] of [[0, 5], [0, -12], [0, -70], [0, 30]]) cl.castClaim("MARSHAL", x, 0, z, 0, { seed: 3 + z });
    step(3);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 500); cam.position.set(0, 1.6, 8); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const renderer = { getRenderTarget: () => null, getDrawingBufferSize: (v) => v.set(1920, 1080), copyTextureToTexture() {} };
    F.mesh.onBeforeRender(renderer, null, cam);
    const n = [...F.mesh._multiDrawCounts.slice(0, 4)].map((c) => c / 3);
    expect(n[0]).toBeGreaterThan(8000); expect(n[1]).toBeLessThanOrEqual(2700); expect(n[1]).toBeGreaterThan(1500); expect(n[2]).toBeLessThanOrEqual(750); expect(n[2]).toBeGreaterThan(0); expect(n[3]).toBe(0);
    expect(F.stats).toMatchObject({ draws: 3, triangles: n[0] + n[1] + n[2] });
    expect(F.mesh._multiDrawCount).toBe(3);
  });

  it("trims only empty slots and restores equipment draw IDs after a hidden pass", () => {
    const { cl } = show(), F = cl.figures;
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 500);
    const away = cam.clone();
    away.rotateY(Math.PI);
    away.updateMatrixWorld();
    const renderer = { getRenderTarget: () => null, getDrawingBufferSize: v => v.set(1920, 1080) };
    const place = z => new THREE.Matrix4().makeTranslation(0, 0, z).elements;
    F.thing(THING.BAG, place(-8), 0);
    F.thing(THING.BAG, place(8), 0);
    F.finish();
    F._choose(renderer, cam, null);
    expect(F.mesh._multiDrawCount).toBe(CAP + 1);
    expect(F.mesh._multiDrawCounts[CAP]).toBeGreaterThan(0);
    expect(F.stats.draws).toBe(1);
    F.mesh.onBeforeShadow(renderer, null, cam, away);
    expect(F.mesh._multiDrawCount).toBe(CAP + 2);
    expect(F.mesh._multiDrawCounts[CAP]).toBe(0);
    expect(F.mesh._multiDrawCounts[CAP + 1]).toBeGreaterThan(0);
    F.thing(THING.BAG, place(-8), 0);
    F.finish();
    F._choose(renderer, away, null);
    expect(F.mesh._multiDrawCount).toBe(0);
    expect(F.stats.draws).toBe(0);
    F._choose(renderer, cam, null);
    expect(F.mesh._multiDrawCount).toBe(CAP + 1);
    F.finish();
    F._choose(renderer, cam, null);
    expect(F.mesh._multiDrawCount).toBe(0);
    expect(F.stats).toMatchObject({ triangles: 0, draws: 0 });
  });

  it("writes its shader into the standard one completely", () => {
    const F = new CrewFigures({ THREE, doc: null }), s = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
    F.material.onBeforeCompile(s);
    for (const t of ["figSkin(figRow)", "vFigP ="]) expect(s.vertexShader).toContain(t);
    for (const t of ["diffuseColor.rgb = figC", "roughnessFactor = figRough", "figN.x", "reflectedLight.directDiffuse *= 0.45"]) expect(s.fragmentShader).toContain(t);
    expect(Object.keys(s.uniforms)).toEqual(expect.arrayContaining(["uFigBones", "uFigColor", "uFigShape", "uFigWords", "uFigEyes", "uFigWordAt"]));
    F.dispose();
  });
});

describe("what the crews hold", () => {
  it("keeps both detailed bags inside the medical car doors after the hinge moves", () => {
    const F = show().cl.figures, bags = [{}, {}];
    for (const bag of bags) F.thing(THING.BAG, new THREE.Matrix4().elements, 0, bag);
    F.finish();
    for (let k = 0; k < 2; k++) {
      const side = k ? -1 : 1;
      const pose = new THREE.Matrix4().makeRotationY(side * Math.PI / 2).setPosition(side * .729, .968, .462);
      F.moveThing(bags[k], pose.elements, 0);
      for (const detail of [0, 1]) {
        const part = kit.parts[BODIES * STEPS + 2 * THING.BAG + detail];
        let outside = -Infinity, front = -Infinity, back = Infinity;
        for (let i = part.start; i < part.start + part.count; i++) {
          const j = 4 * kit.index[i];
          const point = [kit.position[j] / 4096, kit.position[j + 1] / 4096, kit.position[j + 2] / 4096];
          const [x, , z] = place(F, CAP + k, 0, point);
          outside = Math.max(outside, side * x);
          front = Math.max(front, z); back = Math.min(back, z);
        }
        expect(outside).toBeLessThan(.868); // inner door skin
        expect(outside).toBeGreaterThan(.80);
        expect(front - back).toBeGreaterThan(.44); // long edge parallel to the door
      }
    }
  });
  const P_EXT = 7, P_KIT = 12, T_BAG = 1, near = (cl, slots) => slots.filter((p) => p.active);
  const kitShape = (cl, p) => cl._propKit[P_KIT].array[p.idx * 4];

  it("is drawn with the people, in place of the simple shape and exactly where that was", () => {
    const { cl, step } = show(), medic = cl.castClaim("MEDIC", 0, 0, 0, 0, { seed: 4 }), fire = cl.castClaim("FIRE", 1, 0, 0, 0, { seed: 3 });
    cl.castProp(medic, "BAG"); cl.castProp(fire, "EXTINGUISHER"); step(30);
    const F = cl.figures, [bag] = near(cl, cl._propSlots[P_KIT]), [ext] = near(cl, cl._propSlots[P_EXT]);
    expect(F._shown).toBe(2);
    expect(kitShape(cl, bag)).toBe(-9); expect(cl._propMesh[P_EXT].visible).toBe(false);
    expect(bag.zeroed || ext.zeroed).toBe(false); // the matrices stay for whoever measures the clear space
    const held = F.held.slice(0, 2), of = (kind) => held.findIndex((h) => h.body === kind);
    for (const [kind, k, p] of [[THING.EXTINGUISHER, P_EXT, ext], [THING.BAG, P_KIT, bag]]) {
      const o = (CAP + of(kind)) * WIDE * 4, m = cl._propArr[k];
      expect(of(kind)).toBeGreaterThanOrEqual(0);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) expect(F.data[o + r * 4 + c]).toBeCloseTo(m[p.idx * 16 + c * 4 + r], 5);
    }
  });

  it("is simple as long as the bodies are not there, and again when they are lost", () => {
    const { cl, step } = show({ ready: false }), medic = cl.castClaim("MEDIC", 0, 0, 0, 0, { seed: 4 }), fire = cl.castClaim("FIRE", 1, 0, 0, 0, { seed: 3 });
    cl.castProp(medic, "BAG"); cl.castProp(fire, "EXTINGUISHER"); step(30);
    const [bag] = near(cl, cl._propSlots[P_KIT]);
    expect(kitShape(cl, bag)).toBe(T_BAG); expect(cl._propMesh[P_EXT].visible).toBe(true); expect(cl.figures._shown).toBe(0);
    cl.figures.ready = true; cl.figures.parts = kit.parts; step(2);
    expect(kitShape(cl, bag)).toBe(-9); expect(cl._propMesh[P_EXT].visible).toBe(false);
    cl.figures.ready = false; step(2);
    expect(kitShape(cl, bag)).toBe(T_BAG); expect(cl._propMesh[P_EXT].visible).toBe(true);
  });

  it("puts a radio in the left hand of whoever speaks into it", () => {
    const { cl, step } = show(), h = cl.castClaim("MARSHAL", 0, 0, 0, 0, { seed: 9 });
    cl.castAct(h, "RADIO"); step(90);
    const F = cl.figures, a = cl._actors.find((x) => x.active && x.fig >= 0);
    expect(F._shown).toBe(1); expect(F.held[0].body).toBe(THING.RADIO);
    const hand = a.fr.slice(F_HANDL + 9, F_HANDL + 12), r = F.held[0], head = a.fr.slice(F_HEAD + 9, F_HEAD + 12);
    expect(Math.hypot(r.x - hand[0], r.y - hand[1], r.z - hand[2])).toBeLessThan(0.13);
    expect(Math.hypot(r.x - head[0], r.y - head[1], r.z - head[2])).toBeLessThan(0.36);
    cl.castAct(h, "ARMS_CROSSED"); step(3);
    expect(F._shown).toBe(0);
  });

  it("falls back to the simple shapes when there is no room for more", () => {
    const { cl } = show(), F = cl.figures, m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1;
    let n = 0; while (F.thing(THING.BAG, m, 0)) n++;
    expect(n).toBe(20); expect(F.thing(THING.BAG, m, 0)).toBe(false);
    F.finish(); expect(F.thing(THING.BAG, m, 0)).toBe(true);
  });
});

describe("movement through the arms and hands", () => {
  it("gives a running medic a backswing, an articulated wrist and a soft fist", () => {
    const { cl, step } = show(), h = cl.castClaim("MEDIC", 0, 0, -4, 0, { seed: 1 }), a = cl._castOf(h);
    cl.castWalk(h, 0, 18, 2.65);
    step(65);
    const z = [], roll = [], curl = [];
    for (let i = 0; i < 100; i++) {
      step(1);
      z.push(a.fr[F_HANDL + 11] - a.z);
      roll.push(a.leftHand[0]); curl.push(a.leftHand[2]);
      expect(cl.figures.rows[a.fig].hl[2]).toBeCloseTo(a.leftHand[2], 5);
    }
    const range = (v) => Math.max(...v) - Math.min(...v);
    expect(range(z)).toBeGreaterThan(0.30);
    expect(range(roll)).toBeGreaterThan(0.09);
    expect(range(roll)).toBeLessThan(0.6);
    expect(range(curl)).toBeGreaterThan(0.045);
    expect(Math.min(...curl)).toBeGreaterThan(HANDS.LOOSE[2]);
    expect(Math.max(...curl)).toBeLessThan(HANDS.GRIP[2]);
    cl.castStop(h);
    step(40);
    const winded = a.effort;
    step(300);
    expect(winded).toBeGreaterThan(0.45);
    expect(a.effort).toBeLessThan(0.3 * winded);
  });

  it("leaves the grip on a one-handed bag closed and the other hand free", () => {
    const { cl, step } = show(), h = cl.castClaim("MEDIC", 0, 0, -4, 0, { seed: 12 }), a = cl._castOf(h);
    cl.castAct(h, "CARRY"); cl.castProp(h, "BAG"); cl.castWalk(h, 0, 6, 1.4);
    step(60);
    const z = [];
    for (let i = 0; i < 90; i++) {
      step(1);
      expect(Array.from(a.rightHand)).toEqual(Array.from(Float32Array.from(HANDS.GRIP)));
      expect(a.leftHand[2]).toBeLessThan(0.75);
      z.push(a.fr[F_HANDL + 11] - a.z);
    }
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(0.10);
    cl.castProp(h, null); cl.castHands(h, "FLAT", "RADIO");
    step(1);
    expect(a.leftHand[1]).toBeCloseTo(HANDS.FLAT[1]);
    expect(a.rightHand[0]).toBeCloseTo(HANDS.RADIO[0]);
  });

  it("moves both lightweight palms independently of the cuffs in the same forearm draw", () => {
    const { cl, step } = show(), h = cl.castClaim("GUEST", 0, 0, 0), a = cl._castOf(h);
    const forearm = cl._body[5].geometry, joint = forearm.attributes.aAux;
    const marked = new Set(Array.from({ length: joint.count }, (_, i) => joint.getY(i)));
    expect(marked).toEqual(new Set([0, 1, 2]));
    const fingers = new Set(Array.from({ length: joint.count }, (_, i) => joint.getZ(i)).filter((v) => v > 0));
    expect(fingers.size).toBe(4);
    expect(cl._body).toHaveLength(8);
    expect(cl._body.every((m) => m.geometry.attributes.iPalm)).toBe(true);
    const p = forearm.attributes.iPalm.array, offset = a.mi * 8;
    cl.castAct(h, "WAVE_BACK"); step(45);
    const bend = p[offset + 1];
    expect(bend).toBeGreaterThan(0.45);
    expect(p[offset + 5]).toBeCloseTo(bend);
    expect(p[offset + 3]).toBeGreaterThan(0);
    expect(p[offset + 7]).toBeLessThan(0);
    step(32);
    expect(Math.abs(p[offset + 1] - bend)).toBeGreaterThan(0.06);
  });

  it("articulates the mouth while gesturing, then settles when listening", () => {
    const { cl, step } = show(), h = cl.castClaim("MEDIC", 0, 0, 0), a = cl._castOf(h);
    cl.castAct(h, "TALK");
    let most = 0;
    for (let i = 0; i < 150; i++) { step(1); most = Math.max(most, cl.figures.rows[a.fig].talk); }
    expect(most).toBeGreaterThan(0.12);
    cl.castAct(h, "IDLE"); step(40);
    expect(cl.figures.rows[a.fig].talk).toBe(0);
  });

  it("locates the nearest available marshal for a trackside voice, even after a camera cut", () => {
    const { cl, step } = show();
    const h = cl.castClaim("MARSHAL", 2, 0, 1);
    cl.castClaim("MEDIC", 0, 0, 0); cl.castClaim("MARSHAL", 7, 0, 1);
    const pos = {};
    step(20);
    expect(cl.nearestMarshal(0, 0, 1, pos)).toBe(false);
    expect(cl.nearestMarshal(0, 0, 10, pos)).toBe(true);
    expect(pos.x).toBeCloseTo(2, 0);
    expect(pos.y).toBeGreaterThan(1.2);
    const a = cl._castOf(h);
    a.x = -4; // a cast member behind the camera retains the old pose
    expect(cl.nearestMarshal(0, 0, 10, pos)).toBe(true);
    expect(pos.x).toBe(-4);
    cl.castDraw(h, false);
    expect(cl.nearestMarshal(0, 0, 10, pos)).toBe(true);
    expect(pos.x).toBeCloseTo(7, 0);
    cl.castRelease(h, true);
    expect(cl.nearestMarshal(0, 0, 6, pos)).toBe(false);
  });

  it("keeps the rendered eyes on the driver through pauses, radio calls and a distraction", () => {
    const { cl, step } = show();
    const target = new THREE.Vector3(1.7, 0.78, 2.1);
    const h = cl.castClaim("MARSHAL", 0, 0, 0, 0, { seed: 7 }), a = cl._castOf(h);
    expect(cl.castLook(h, 1, ...target.toArray())).toBe(true);
    step(90);
    let worst = 0, above = 0, seen = 0;
    const at = a.fig, row = cl.figures.rows[at], eye = [0, cl.figures.uniforms.uFigEyes.value[row.body].y, 0.087];
    // Infer the sightline from the final skin matrix and the iris offsets sent to the shader.
    const point = p => new THREE.Vector3(...place(cl.figures, at, 4, p));
    for (let frame = 0; frame < 360; frame++) {
      if (frame === 60) cl.castAct(h, "RADIO");
      if (frame === 160) { a.gazeT = 1; a.gazeWait = 0; a.gazeX = -9; a.gazeY = 1; a.gazeZ = 1; }
      if (frame === 220) cl.castAct(h, "IDLE");
      step(2);
      if (row.blink < 0) continue;
      const origin = point(eye);
      const axis = i => point(eye.map((v, j) => v + (i === j ? 1 : 0))).sub(origin).normalize();
      const x = row.gx * 0.005 / 0.012, y = row.gy * 0.0028 / 0.012;
      const ray = axis(2).multiplyScalar(Math.sqrt(1 - x * x - y * y)).addScaledVector(axis(0), x).addScaledVector(axis(1), y);
      const error = ray.angleTo(target.clone().sub(origin)) * 180 / Math.PI;
      worst = Math.max(worst, error);
      if (error > 4) above++;
      seen++;
    }
    expect(seen).toBeGreaterThan(300);
    expect(above / seen).toBeLessThan(0.05);
    expect(worst).toBeLessThan(10);
    cl.castLook(h, 0); step(2);
    expect(a.tracking).toBe(false);
  });

  it("looks into a bend before changing course and honours an explicit look target", () => {
    function approach(look) {
      const { cl, step } = show(), h = cl.castClaim("MEDIC", 0, 0, -2, 0, { seed: 4 }), a = cl._castOf(h);
      cl.castWalk(h, 0, 0, 1.2); cl.castWalk(h, 3, 0, 1.2);
      if (look) cl.castLook(h, 1, -5, 1.6, 0);
      step(98);
      expect(a.x).toBe(0);
      expect(a.yaw).toBeCloseTo(0);
      return a.fin[4];
    }
    expect(approach(false)).toBeGreaterThan(0.15);
    expect(approach(true)).toBeLessThan(-0.25);
  });
});

it("tracks a world-space target with the eyes when the head has already settled", () => {
  const { cl } = show(), fig = cl.figures;
  const at = fig.wear(lookOf("MEDIC", .35));
  const P = new Float32Array(20), frames = new Float64Array(24);
  const r = fig.rows[at];
  const update = target => {
    fig.pose(at, frames, 12, 0, P, HANDS.LOOSE, HANDS.LOOSE, 0, 0, 1 / 60, null, -1, true, target);
    const i = (128 * at + 99) * 4;
    return Array.from(fig.data.subarray(i, i + 3));
  };
  for (const size of [0.92, 1.07]) {
    // Looking along world X, so negative world Z is left.
    for (const b of [0, 12]) {
      frames[b + 2] = -size; frames[b + 4] = frames[b + 6] = size;
      frames[b + 9] = 5; frames[b + 10] = b ? size * .90 : 0;
      frames[b + 11] = -11;
    }
    r.fresh = true; r.jx = .15; r.jy = -.15; r.look = 10; r.blink = 5;
    const y = 1.59 * size;
    const first = update([6, y - .17, -11.45]);
    expect(first[0]).toBeGreaterThan(.4);
    expect(first[1]).toBeLessThan(-.2);
    expect(Math.hypot(...first.slice(0, 2))).toBeLessThan(1.05);
    // Turn to the next target without an instant flip of the irises.
    const next = [6, y + .12, -10.72];
    let now = update(next);
    expect(now[0]).toBeGreaterThan(-.3);
    for (let j = 0; j < 12; j++) now = update(next);
    expect(now[0]).toBeLessThan(-.4);
    expect(now[1]).toBeGreaterThan(.1);
    // Out of sight behind the head. Restore the ordinary small glances.
    for (let j = 0; j < 18; j++) now = update([4, y, -11.4]);
    expect(now[0]).toBeCloseTo(r.jx, 2);
    expect(now[1]).toBeCloseTo(r.jy, 2);
    r.blink = -.067;
    expect(update(next)[2]).toBeGreaterThan(.95);
  }
});
