import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { wallReplay } from "../../tools/medic_wall.mjs";
import { HURT } from "../../tools/medic_clip.mjs";
import { HANDS } from "../public/js/crew-figures.js";
import { armFrom, armTo, bodyCapsules, inCockpit, nearCar } from "../public/js/crew-space.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

function onTarget(C, h, i) {
  if (!h.on || h.t < 1) return false;
  // The forearm capsule stops short of the wrist.
  const o = (5 + i * 3) * 7;
  let error = 0;
  for (let a = 0; a < 3; a++) error += (C[o + a] + (C[o + 3 + a] - C[o + a]) * 0.29 / 0.23 - h.at[a]) ** 2;
  return error <= 0.06 ** 2;
}

it("keeps the arriving team and their equipment on the cockpit side of the Turn 6 tyre wall", async () => {
  const arrival = await wallReplay(root);
  // A stalled extinguisher carrier between two stacks, then a medical
  // bag pushed through the next stack. Approach from opposite headings.
  const sides = new Set();
  for (const pose of [[53, 0.45, -0.15, 4.32], [56, -0.55, -0.33, 4.7], [53, 1.82, -0.15, 3.91]]) {
    const { faults, arrivals, missing, side } = arrival(...pose);
    sides.add(side);
    expect(faults).toEqual([]);
    expect(missing).toEqual([]);
    expect(arrivals.every(p => p.focus && p.depth > 1.4)).toBe(true);
  }
  expect(sides.size).toBe(2);
}, 30000);

it("keeps the bag clear of a fire pickup and leaves room to pass the steering wheel beside a rail", async () => {
  const m = await loadModules(root);
  for (const [id, n, pose, hurt] of [
    ["gp", 191, "on wheels", "leg"], ["gp", 101, "on wheels", "leg"],
    ["club", 195, "against a rail", "back"], ["club", 103, "on wheels", "leg"],
  ]) {
    const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks", id, "track.bin"))).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
    rig.cl.figures.load = () => null;
    const kind = { ...crashKind(n * 2), pose, level: 2, hurt: HURT[hurt], fire: false, worldFire: false, two: false, player: true };
    let seen = 0;
    const r = measure(rig, n, { kind, seconds: 15, every: 1 / 30, each() {
      if (rig.rd.medical.live && rig.rd.medical.people.filter(p => p.used && p.shown).length >= 4) seen++;
    } });
    expect(seen, id + " " + n).toBeGreaterThan(60);
    expect(r.faults.filter(f => f.group !== "driver alone"), id + " " + n).toEqual([]);
  }
}, 30000);

it("takes the short route along a nose-up car when a barrier divides the verge", async () => {
  const m = await loadModules(root), n = 138;
  const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks/club/track.bin"))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 6 });
  rig.cl.figures.load = () => null;
  const kind = { ...crashKind(n * 2), pose: "nose up", level: 2, hurt: HURT.dead,
    fire: false, worldFire: false, two: false, player: true };
  let together = 0, yaw, fastest = 0;
  const result = measure(rig, n, { kind, seconds: 13, every: 1 / 30, each(t, dt) {
    const s = rig.rd.medical;
    if (!s.live || s.k !== 0) return;
    if (["m1", "m2", "m3", "doc"].every(id => {
      const p = s.cast.get(id);
      return p?.shown && p.arrived && p.actor?.active && Math.hypot(p.x, p.z) < 5;
    })) together += dt;
    const p = s.cast.get("m3");
    if (!p?.shown || !dt) return;
    if (yaw !== undefined) {
      const d = p.yaw - yaw;
      fastest = Math.max(fastest, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) / dt);
    }
    yaw = p.yaw;
  } });
  expect(result.faults.filter(f => f.group !== "driver alone")).toEqual([]);
  expect(together).toBeGreaterThan(1.5);
  expect(fastest).toBeLessThan(9);
}, 30000);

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
  // share of the time in which a hand that has arrived is farther than 6 cm from what it holds; in brackets what it was before everybody had a place and grips he can reach from there
  const HOLD = { "the lift": 0.15, "do not move": 0.12, "the doctor": 0.16, "over the side": 0.16, "under the arms": 0.25 }; // [0.73, 0.35, 0.34, 0.44, 0.66]
  for (const [hurt, pose] of [["back", "on wheels"], ["leg", "nose up"]]) it(`${hurt}, ${pose}`, () => {
    const held = {}; let lost = 0;
    const r = measure(R, 100, { kind: { ...crashKind(200), pose, level: 2, hurt: HURT[hurt], fire: false, worldFire: false, two: false, player: true }, each: () => {
      const M = R.rd.medical, B = M?.bodies, shot = M?.shot; if (!shot || !B?.list) return;
      for (const p of B.list) {
        const C = B.C[p.id]; for (let k = 0; k < 112; k++) if (!Number.isFinite(C[k])) lost++;
        for (let i = 0; i < 2; i++) {
          const h = p.hands[i], o = (5 + i * 3) * 7; if (!h.on || h.t < 1) continue; let d = 0;
          for (let a = 0; a < 3; a++) d += (C[o + a] + (C[o + 3 + a] - C[o + a]) * 0.29 / 0.23 - h.at[a]) ** 2; // the wrist
          const e = held[shot.name] ??= [0, 0]; e[0]++; if (d > 0.0036) e[1]++;
        }
      }
    } });
    const F = r.faults.filter((f) => f.group !== "driver alone"), long = F.reduce((a, f) => a + f.last - f.from, 0), bad = F.filter((f) => f.deep > 0.08 || f.last - f.from > 0.5);
    expect(bad.map((f) => `${f.who} ${f.what} ${(f.deep * 100).toFixed(0)} cm ${(f.last - f.from).toFixed(1)} s`)).toEqual([]);
    expect(long).toBeLessThan(1); // it was 3 to 4 s, and about 160 s before there was medical-room.js
    expect(lost).toBe(0);
    const seen = Object.keys(HOLD).filter((n) => held[n]); expect(seen.length).toBeGreaterThan(1);
    expect(seen.filter((n) => held[n][1] / held[n][0] > HOLD[n]).map((n) => `${n} ${(held[n][1] / held[n][0]).toFixed(2)}`)).toEqual([]);
  }, 60000);
  for (const [circuit, seed, n, seconds] of [["club", 5, 106, 136], ["rot-916937", 7, 136, 112]]) {
    it(`keeps a working grip and space to move on ${circuit} #${n}`, async () => {
      const m = await loadModules(root);
      const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks", circuit, "track.bin"))).buffer);
      const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed });
      let lift = 0, step = 0, approach = 0;
      const result = measure(rig, n, { seconds, every: 1 / 30, each(t, dt) {
        const scene = rig.rd.medical, shot = scene?.shot?.name;
        if (!shot) return;
        const visible = name => scene.people.find(p => p.name0 === name && p.used && p.shown && p.actor?.posed);
        if (shot === "he tries") {
          const first = visible("m1"), next = visible("m3");
          if (first?.hands.some(h => h.on && h.t >= 1) && next?.holds === "EXTINGUISHER" && next.x < 3.5) approach += dt;
        } else if (shot === "under the arms" || shot === "over the side") {
          const helper = visible("m2");
          if (!helper) return;
          const C = scene.bodies.C[helper.id];
          // Count actual wrist contact. Standing farther away and missing the driver does not count.
          const touching = helper.hands.some((h, i) => onTarget(C, h, i));
          if (touching && shot === "under the arms") lift += dt;
          if (touching && shot === "over the side") step += dt;
        }
      } });
      if (n === 106) {
        expect(lift).toBeGreaterThan(3);
        expect(step).toBeGreaterThan(3);
      } else expect(approach).toBeGreaterThan(1);
      expect(result.faults).toEqual([]);
    }, 60000);
  }
  it.each([[105, 5, "on its side", "arm"], [124, 8, "on wheels", "arm2"]])("keeps the doctor's bag clear during the walk on rot-916938 #%i", async (n, seed, pose, injury) => {
    const m = await loadModules(root);
    const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks/rot-916938/track.bin"))).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed });
    const kind = { ...crashKind(n === 105 ? 2 : 248), pose, level: 2, hurt: HURT[injury], fire: false, worldFire: false, two: false, player: true };
    let walking = 0, together = 0;
    const result = measure(rig, n, { kind, seconds: 54, every: 1 / 30, each(t, dt) {
      const scene = rig.rd.medical;
      if (scene?.shot?.name !== "away") return;
      walking += dt;
      const shown = name => scene.people.find(p => p.name0 === name && p.used && p.shown && p.actor?.posed);
      if (shown("doc")?.holds === "BAG" && shown("m2") && shown("aid")) together += dt;
    } });
    expect(walking).toBeGreaterThan(6);
    expect(together / walking).toBeGreaterThan(.98);
    expect(result.faults).toEqual([]);
  }, 60000);
  for (const [circuit, seed, n, pose] of [["club", 6, 124, "upside down"], ["gp", 5, 111, "against a rail"], ["club", 6, 116, "on wheels"]]) {
    it(`both helpers hold the driver during the walk on ${circuit} #${n}`, async () => {
      const m = await loadModules(root);
      const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks", circuit, "track.bin"))).buffer);
      const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed });
      const kind = { ...crashKind(n * 2), pose, level: 2, hurt: HURT.leg, fire: false, worldFire: false, two: false, player: true };
      let walking = 0, connected = 0;
      const result = measure(rig, n, { kind, seconds: 58, every: 1 / 30, each(t, dt) {
        const scene = rig.rd.medical;
        if (scene?.shot?.name !== "away") return;
        walking += dt;
        const helpers = scene.people.filter(p => (p.name0 === "m1" || p.name0 === "m2") && p.used && p.shown && p.actor?.posed);
        if (helpers.length === 2 && helpers.every(p => p.hands.every((h, i) => onTarget(scene.bodies.C[p.id], h, i)))) connected += dt;
      } });
      expect(walking).toBeGreaterThan(6);
      expect(connected / walking).toBeGreaterThan(0.98);
      expect(result.faults).toEqual([]);
    }, 60000);
  }
  for (const [n, hurt, shot, helper] of [[125, "leg1", "under the arms", "doc"], [131, "back", "do not move", "aid"]]) {
    it(`keeps both hands in reach during ${shot} on Club #${n}`, async () => {
      const m = await loadModules(root);
      const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks/club/track.bin"))).buffer);
      const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 6 });
      const kind = { ...crashKind(n * 2), pose: "on its side", level: 2, hurt: HURT[hurt], fire: false, worldFire: false, two: false, player: true };
      let held = 0;
      const result = measure(rig, n, { kind, seconds: n === 125 ? 40 : 32, every: 1 / 30, each(t, dt) {
        const scene = rig.rd.medical;
        if (scene?.shot?.name !== shot) return;
        const p = scene.people.find(p => p.name0 === helper && p.used && p.shown && p.actor?.posed);
        if (p?.hands.every((h, i) => onTarget(scene.bodies.C[p.id], h, i))) held += dt;
      } });
      expect(held).toBeGreaterThan(3);
      expect(result.faults).toEqual([]);
    }, 60000);
  }
  it("who leans over the car stands beside it with straight legs, who kneels on it stays up there", () => {
    let leans = 0, inside = 0, kneels = 0, low = 0, flat = 0, bent = 0;
    measure(R, 100, { kind: { ...crashKind(200), pose: "on wheels", level: 2, hurt: HURT.back, fire: false, worldFire: false, two: false, player: true }, each: () => {
      const M = R.rd.medical, B = M?.bodies; if (!B?.list || !["do not move", "the lift"].includes(M.shot?.name)) return;
      for (const p of B.list) {
        const C = B.C[p.id];
        if (p.onCar && M.t < 2) { kneels++; if (p.up < 0.45) low++; }
        for (let i = 0; i < 2; i++) if (p.hands[i].shape === "LAY") { // a hand laid on the car: bent back at the wrist only under a steep forearm
          const o = (5 + i * 3) * 7, x = C[o + 3] - C[o], y = C[o + 4] - C[o + 1], z = C[o + 5] - C[o + 2], h = HANDS[M._shape(p, i)]; flat++;
          if (!h || h[1] > 0.5 !== -y / Math.hypot(x, y, z) > 0.35) bent++;
        }
        if (!/^LEAN/.test(p.name) || p.poseT < 1 || Math.abs(p.x) > 1.1) continue; leans++;
        for (const k of [10, 13]) { const o = k * 7; if (Math.abs(C[o + 3]) < 0.785 + C[o + 6] - 0.03) inside++; } // a knee in the side of the car
      }
    } });
    expect(leans).toBeGreaterThan(50); expect(inside / leans).toBeLessThan(0.02); expect(kneels).toBeGreaterThan(20); expect(low).toBe(0); expect(flat).toBeGreaterThan(20); expect(bent).toBe(0);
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
