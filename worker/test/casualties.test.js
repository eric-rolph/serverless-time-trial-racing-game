import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { JOB_NAME, PHASE_NAME, Solids, _test as K } from "../public/js/casualties.js";
import { REGION, STATE } from "../public/js/injury.js";
import { CH } from "../public/js/crew-space.js";
import { Person, readPerson } from "../../tools/crew_clip.mjs";

// People who are hurt beside the track: who can be, how they come to rest, who helps, and that it all ends.

vi.setConfig({ testTimeout: 120_000 });
const DT = 1 / 60, worlds = {};
beforeAll(() => {
  for (const name of ["gp", "club", "rot-916936"]) {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer);
    worlds[name] = { track, layout: buildWorldLayout(track) };
  }
}, 120_000);

function rig(name = "gp", seed = 5) {
  const { track, layout } = worlds[name], ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction() {} } };
  const cl = new CrowdLife({ scene: new THREE.Scene(), ambience, THREE, seed, track, layout, effects: { emitExtinguisherSpray() {}, suppressWorldFire() { return 0; } } });
  cl._dirTimer = 1e9; cl._pitCd = 1e9;
  const ctx = { carPos: new THREE.Vector3(1e4, 0, 1e4), carSpeed: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, 1), caution: false, flagMode: 0, paused: false, rivals: null, tick: 0, throttle: 0, loose: null };
  const C = cl.casualties, ground = (x, z) => cl._ground(x, z, 0);
  C.setShown(true);
  return { cl, ctx, C, track, ground };
}
/** An open place beside the track. */
function meadow(R, from = 40, room = 5) {
  for (let k = from; k < R.track.center.length; k += 5) for (const side of [1, -1]) for (let d = 14; d < 34; d += 2) {
    const c = R.track.center[k], t = R.track.tangent[k], x = c[0] + t[2] * side * d, z = c[2] - t[0] * side * d;
    let ok = R.cl._verge(x, z) > 4;
    for (let r = 0; r <= room && ok; r += 1) for (let q = 0; q < 14; q++) if (R.C.solids.hit(x + Math.sin(q * 0.45) * r, z + Math.cos(q * 0.45) * r, 0.5) || Math.abs(R.ground(x + Math.sin(q * 0.45) * r, z + Math.cos(q * 0.45) * r) - R.ground(x, z)) > 0.25 * r + 0.1) ok = false;
    if (ok) return { x, z, y: R.ground(x, z) };
  }
  throw new Error("no open ground");
}
/** Such a place with a clear way for a car that comes along yaw 0.7: behind a barrier nobody has a reason to jump. */
function runUp(R, from) {
  for (let k = 0; k < R.track.center.length; k += 5) {
    let p; try { p = meadow(R, (from + k) % R.track.center.length, 3); } catch { continue; }
    if (Array.from({ length: 40 }, (_, s) => s - 36).every((s) => !R.C.solids.hit(p.x + Math.sin(0.7) * s, p.z + Math.cos(0.7) * s, 1))) return p;
  }
  throw new Error("no open way");
}
function camera(R, p, far = 9) { R.ctx.camPos.set(p.x + far, p.y + 3, p.z); R.ctx.camFwd.set(-1, -0.25, 0).normalize(); }
function run(R, sec, each = null) {
  for (let i = 0; i < Math.round(sec / DT); i++) { R.ctx.tick = Math.round((R.t = (R.t || 0) + DT) * 400); R.cl.update(DT, R.ctx); if (each && each(R.t) === false) return; }
}
/** The player's car drives in a straight line through a point. */
function driveThrough(R, p, v, { yaw = 0.7, before = 0.8, after = 1.2, each = null, off = 0 } = {}) {
  const ux = Math.sin(yaw), uz = Math.cos(yaw), t0 = R.t || 0;
  R.ctx.carSpeed = v;
  run(R, before + after, (t) => {
    const s = (t - t0 + DT - before) * v; R.ctx.carPos.set(p.x + ux * s + uz * off, p.y + 0.4, p.z + uz * s - ux * off); each?.();
  });
  R.ctx.carPos.set(1e4, 0, 1e4); R.ctx.carSpeed = 0; run(R, 0.1);
}
const hurtOnes = (R) => R.C.hurt.filter((h) => h.on);

describe("how they lie", () => {
  it("rests on the ground with every arm and leg, on either side, and never flat on the face", () => {
    const R = rig("gp", 9), p = meadow(R, 60, 5), P = new Person(), seen = new Set();
    camera(R, p); R.C._need = R.C._shocked = R.C._sendTeam = () => null; // nobody comes and turns them over
    for (let n = 0; n < 16; n++) {
      R.C.reset(true); const h = R.C.place(n & 1 ? STATE.DEAD : STATE.STILL, p.x, p.z, { seed: 3 + n * 5, rest: false, yaw: n * 0.8, vx: 2.4, vz: 0.3 });
      run(R, 6); readPerson(R.cl, h.a, P); seen.add(h.spinTo.toFixed(2));
      expect(Math.abs(h.spin)).toBeLessThan(2.1);
      const at = (part) => { for (let i = 0; i < P.n; i++) if (P.part[i] === part) { const c = P.C.subarray(i * 7, i * 7 + 7), g = Math.max(R.ground(c[0], c[2]), R.ground(c[3], c[5])); return { up: Math.min(c[1], c[4]) - c[6] - g, x: (c[0] + c[3]) / 2, z: (c[2] + c[5]) / 2 }; } return null; };
      const chest = at(1), belly = at(2);
      for (const hand of [6, 9]) { const q = at(hand); if (Math.min(Math.hypot(q.x - chest.x, q.z - chest.z), Math.hypot(q.x - belly.x, q.z - belly.z)) > 0.2) expect(q.up, `hand ${hand} of ${n}, turned ${h.spin.toFixed(2)}`).toBeLessThan(0.09); }
      for (const foot of [12, 15]) expect(at(foot).up, `foot ${foot} of ${n}, turned ${h.spin.toFixed(2)}`).toBeLessThan(0.15);
      for (const q of [0, 1, 2, 3, 6, 9, 12, 15]) expect(at(q).up, `part ${q} of ${n}`).toBeGreaterThan(-0.09);
    }
    expect(seen.size).toBeGreaterThan(3); // the back, one side, the other side, half on the front
  });
});

describe("who can be hurt", () => {
  it("never a child: it is pulled out of the way of a car at any speed", () => {
    let near = 0;
    for (let n = 0; n < 24; n++) {
      const R = rig("gp", 5 + n), p = meadow(R, 40 + n * 60, 3); camera(R, p); run(R, 0.2);
      const kid = R.cl._care("KID", p.x, p.y, p.z, n, n * 31);
      expect(R.cl.isChild(kid)).toBe(true);
      driveThrough(R, p, 8 + n * 3, { off: (n % 5 - 2) * 0.4, each: () => {
        expect(kid.taken).not.toBe(1); expect(hurtOnes(R).some((h) => h.a === kid)).toBe(false);
        if (kid.active) near = Math.max(near, Math.hypot(kid.x - R.ctx.carPos.x, kid.z - R.ctx.carPos.z) < 0.4 ? 1 : 0);
      } });
      expect(hurtOnes(R).some((h) => R.cl.isChild(h.a))).toBe(false);
    }
    expect(near).toBe(0);
  });
  it("nor by a wheel that comes flying", () => {
    const R = rig(), p = meadow(R, 460); camera(R, p); run(R, 0.2);
    const kid = R.cl._care("KID", p.x, p.y, p.z, 0, 3), part = { x: p.x - 4, y: p.y + 0.6, z: p.z, vx: 25, vy: 0, vz: 0, r: 0.33, mass: 20, hard: 1 };
    R.ctx.loose = [part];
    run(R, 0.4, () => { part.x += part.vx * DT; expect(kid.taken).not.toBe(1); });
    expect(R.C.log.length).toBe(0);
  });
  it("nobody at all when serious injuries are not shown", () => {
    const R = rig(), p = meadow(R); camera(R, p); run(R, 0.2); R.C.setShown(false);
    R.cl._care("FAN", p.x, p.y, p.z, 0, 3);
    driveThrough(R, p, 40);
    expect(hurtOnes(R).length).toBe(0); expect(R.C.log.length).toBe(0); expect(R.cl._inc.hurt).toBe(0);
  });
  it("somebody who stands in the way of a fast car, and it is told at once", () => {
    const R = rig(), p = meadow(R), told = []; camera(R, p); R.C.onHurt = (i) => told.push({ ...i }); run(R, 0.2);
    const a = R.cl._care("FAN", p.x, p.y, p.z, 0, 3); a.slow = true; a.busy = true; a.f_delay = 9;
    R.ctx.throttle = 1;
    driveThrough(R, p, 38, { off: 0.2 });
    expect(told.length).toBe(1); expect(told[0].byPlayer).toBe(true); expect(told[0].deliberate).toBe(true);
    expect(told[0].state).toBeGreaterThanOrEqual(STATE.WEAK); expect(R.C.scene.active).toBe(true); expect(R.cl._inc.hurt).toBeGreaterThan(0);
  });
  it("a car that is out of control is not aimed at anybody", () => {
    const hit = (o) => {
      const R = rig(), p = meadow(R); let said = null; camera(R, p); R.C.onHurt = (i) => { said = i.deliberate; }; run(R, 0.2);
      const a = R.cl._care("FAN", p.x, p.y, p.z, 0, 3); a.slow = true; a.busy = true; a.f_delay = 9;
      R.ctx.throttle = o.throttle; R.ctx.offTrack = o.off; if (o.before) R.C.bumped();
      driveThrough(R, p, 38, { off: 0.2 });
      return said;
    };
    expect(hit({ throttle: 1, off: true })).toBe(true);
    expect(hit({ throttle: 0, off: true })).toBe(false); // lifted or braking
    expect(hit({ throttle: 1, off: false })).toBe(false); // somebody who stood on the road
    expect(hit({ throttle: 1, off: true, before: true })).toBe(false); // thrown there by a crash
  });
  it("whoever has the time jumps clear", () => {
    let struck = 0;
    for (let n = 0; n < 20; n++) {
      const R = rig("gp", 60 + n), p = runUp(R, 30 + n * 70); camera(R, p); run(R, 0.2);
      const a = R.cl._care("FAN", p.x, p.y, p.z, n, n * 17 + 1);
      driveThrough(R, p, 14 + n, { before: 2.5, off: (n % 5 - 2) * 0.35 });
      struck += R.C.log.filter((h) => h.seed === a.seed && (h.dive !== 2 && h.state > STATE.WALKING)).length; // who dives aside and grazes a hand has not been struck; and not the crowd at the fence that this car comes through
    }
    expect(struck).toBeLessThanOrEqual(3);
  });
  it("nobody behind a barrier that is higher than what flies at them", () => {
    const R = rig(), w = R.C.solids.B.find((b) => b.hx + b.hz > 1.5 && Math.min(b.hx, b.hz) < 0.3 && b.y1 - R.ground(b.x, b.z) > 0.7 && b.y1 - R.ground(b.x, b.z) < 3);
    const thin = w.hx < w.hz, nx = thin ? w.c : w.s, nz = thin ? -w.s : w.c, y = R.ground(w.x, w.z), at = (d) => [w.x + nx * d, w.z + nz * d];
    const [x, z] = at(1), [px, pz] = at(-2.2);
    camera(R, { x, y, z }); run(R, 0.2);
    const a = R.cl._care("FAN", x, R.ground(x, z), z, 0, 3); a.slow = true; a.busy = true;
    const part = { x: px, y: y + 0.45, z: pz, vx: nx * 20, vy: 0, vz: nz * 20, r: 0.3, mass: 12, hard: 1 }; R.ctx.loose = [part];
    run(R, 0.4, () => { part.x += part.vx * DT; part.z += part.vz * DT; });
    expect(R.C.log.length).toBe(0);
    part.x = px; part.z = pz; part.y = w.y1 + 0.35; // and over the top it is another matter
    if (part.y < R.ground(x, z) + 1.7) { run(R, 0.4, () => { part.x += part.vx * DT; part.z += part.vz * DT; }); expect(R.C.log.length).toBe(1); }
  });
});

describe("debris flight and cover", () => {
  function scene(wallX, role = "FAN") {
    const R = rig(), { cl, C } = R, { x, y, z } = meadow(R);
    if (wallX != null) C.solids = new Solids({ worldColliders: [{ pos: [x + wallX, y + 0.56, z], half: [0.04, 0.56, 2] }] }, null, R.ground);
    const a = cl._care(role, x, y, z, 0, 3);
    const part = { x0: x - 1.2, y0: y + 0.8, z0: z, x: x + 0.1, y: y + 0.8, z, vx: 39, vy: 0, vz: 0, r: 0.18, mass: 14, hard: 1, serial: 11 };
    return { ...R, a, part, x, y, z };
  }
  it("uses the measured flight across the person and the height at contact, including vertical drops", () => {
    const { C, a, part, x, y } = scene();
    C._parts([{ ...part, x0: x - 1, x: x + 1, y0: y + 0.1, y: y + 2.6, vx: 60, vy: 75 }], 1 / 30);
    expect(C._of(a)).toBeTruthy();
    const fall = scene();
    fall.C._parts([{ ...fall.part, x0: x, x, y0: y + 2.8, y: y - 0.2, vx: 0, vy: -90 }], 1 / 30);
    expect(fall.C._of(fall.a)).toBeTruthy();
  });
  it("does not extend a rebound back through people or drag a high arc down to its endpoint", () => {
    const { C, part, x, y } = scene();
    C._parts([{ ...part, x0: x + 0.47, x: x + 0.58 }], 1 / 30);
    expect(C.log).toHaveLength(0);
    C._parts([{ ...part, x0: x - 0.6, x: x + 0.85, y0: y + 5.4, y: y + 0.8, vx: 43.5, vy: -138 }], 1 / 30);
    expect(C.log).toHaveLength(0);
  });
  it("tests the barrier at crossing height, including a descending piece that cleared the top", () => {
    const { C, part, x, y, a } = scene(-0.9);
    C._parts([{ ...part, x0: x - 1.5, y0: y + 0.2, y: y + 1.54, vy: 40.2 }], 1 / 30);
    expect(C.log).toHaveLength(0);
    C._parts([{ ...part, x0: x - 1.5, y0: y + 2.5, vy: -51 }], 1 / 30);
    expect(C._of(a)).toBeTruthy();
  });
  it("resets a reused slot on the new piece, not when the old one slows for a bounce", () => {
    const { C, a, part, x } = scene();
    C._parts([{ ...part, x0: x - 4, x: x - 3 }], 1 / 30);
    C._partHits[0] = 2;
    C._parts([{ ...part, vx: 0 }], 1 / 30);
    C._parts([part], 1 / 30);
    expect(C.log).toHaveLength(0);
    C._parts([{ ...part, serial: 12 }], 1 / 30);
    expect(C._of(a)).toBeTruthy();
  });
  it("keeps a car's nose sweep on its own side of a solid", () => {
    const { cl, C, x, y, z } = scene(-0.65);
    Object.assign(cl._cars[0], { on: true, x: x - 1.4, y: y + 0.32, z, speed: 26, vx: 26, vz: 0, yaw: Math.PI / 2 });
    C._cars(DT);
    expect(C.log).toHaveLength(0);
  });
  it("leaves sheltered children in place and still pulls them clear in the open", () => {
    for (const wall of [-0.65, null]) {
      const { C, a, part } = scene(wall, "KID");
      C._parts([part], 1 / 30);
      expect(a.dodge).toBe(wall ? 0 : 2);
      expect(C.log).toHaveLength(0);
    }
  });
  it("does not fabricate a person ahead of an approaching part or through a shield", () => {
    for (const wall of [-0.65, null]) {
      const { C, a, cl, part, x, z } = scene(wall);
      cl._freeActor(a);
      cl._zones = [{ x, z, r: 3, fx: 1, fz: 0, rx: 0, rz: 1, half: 2, d0: 0, d1: 2 }];
      C._parts([{ ...part, x0: x - 2, x: x - 0.9 }], 1 / 30);
      expect(C._partHits[0]).toBe(0);
      C._parts([part], 1 / 30);
      expect(C._partHits[0]).toBe(wall ? 0 : 1);
    }
  });
});

describe("how they come to rest", () => {
  it("lies on the ground, whole, and never inside anything", () => {
    const P = new Person(); let lying = 0;
    for (let n = 0; n < 30; n++) {
      const R = rig(n % 2 ? "gp" : "club", 80 + n), k = 20 + n * 37, c = R.track.center[k % R.track.center.length], t = R.track.tangent[k % R.track.center.length];
      let x = 0, z = 0, ok = false; for (let d = 9; d < 40 && !ok; d += 0.7) { x = c[0] + t[2] * d; z = c[2] - t[0] * d; ok = !R.C.solids.hit(x, z, 0.45) && R.cl._verge(x, z) > 0.5; }
      if (!ok) continue;
      camera(R, { x, y: R.ground(x, z), z }); run(R, 0.1);
      const a = n * 1.7, h = R.C.place(STATE.STILL, x, z, { rest: false, seed: n + 1, yaw: n * 0.9, vx: Math.sin(a) * (2 + n % 7), vz: Math.cos(a) * (2 + n % 7) });
      run(R, 5);
      expect(PHASE_NAME[h.phase]).toBe("lies"); lying++;
      expect(R.C.solids.hit(h.px, h.pz, 0.12)).toBe(0);
      readPerson(R.cl, h.a, P);
      let inside = 0, low = 9, high = -9;
      for (let i = 0; i < 16; i++) for (const e of [0, 3]) { const o = i * 7 + e, g = R.ground(P.C[o], P.C[o + 2]), up = P.C[o + 1] - g; low = Math.min(low, up); high = Math.max(high, up); if (R.C.solids.hit(P.C[o], P.C[o + 2], 0)) inside++; }
      expect(low).toBeGreaterThan(-0.16); expect(high).toBeLessThan(0.75); expect(inside).toBeLessThanOrEqual(2);
      const head = [P.C[3], P.C[4], P.C[5]], foot = [P.C[12 * 7], P.C[12 * 7 + 1], P.C[12 * 7 + 2]], len = Math.hypot(...head.map((v, i) => v - foot[i])) / h.a.scale;
      expect(len).toBeGreaterThan(1.0); expect(len).toBeLessThan(1.75);
    }
    expect(lying).toBeGreaterThan(20);
  });
  it("the same accident in the lap and in the replay, person for person", () => {
    const R = rig(), p = meadow(R, 460); camera(R, p); run(R, 0.2);
    for (const [dx, dz, s] of [[0, 0, 3], [0.6, 2, 9]]) { const a = R.cl._care("FAN", p.x + dx, p.y, p.z + dz, 0, s); a.slow = true; a.busy = true; }
    driveThrough(R, p, 30, { yaw: 0 }); run(R, 4);
    const first = hurtOnes(R).map((h) => [h.state, h.region, h.px, h.pz, h.yaw]);
    expect(first.length).toBeGreaterThan(0);
    const end = R.t; R.C.replaying = true; R.cl.reset(); R.t = 0;
    expect(R.C.log.length).toBe(first.length);
    run(R, end);
    const again = hurtOnes(R).map((h) => [h.state, h.region, h.px, h.pz, h.yaw]);
    expect(again.length).toBe(first.length);
    again.forEach((q, i) => { expect(q[0]).toBe(first[i][0]); expect(q[1]).toBe(first[i][1]); expect(Math.hypot(q[2] - first[i][2], q[3] - first[i][3])).toBeLessThan(0.6); });
  });
});

describe("who comes and what they do", () => {
  const story = (state, sec, opt = {}) => {
    const R = rig(opt.track || "gp", opt.seed || 5), p = meadow(R, opt.from || 40, 7); camera(R, p); run(R, 0.2);
    const h = R.C.place(state, p.x, p.z, { seed: opt.u || 11, region: opt.region ?? 4, rest: false }), jobs = new Set(), phases = new Set(), pool = Array.from({ length: 64 }, () => new Person());
    let deep = 0, long = 0, k = 0, over = 0;
    run(R, sec, () => {
      if (h.on) phases.add(PHASE_NAME[h.phase]);
      const L = []; R.C.each((a, what, g, w) => { if (w) jobs.add(what); if (k % 20 === 0 && a.posed && !a.zeroed) { const P = readPerson(R.cl, a, pool[L.length]); P.w = w; L.push(P); } });
      if (k++ % 20 === 0) { // trunks and heads never go through each other, hugs aside
        let bad = 0;
        for (let i = 0; i < L.length; i++) for (let j = 0; j < i; j++) if (!(L[i].w && L[i].w.mate)) for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
          const A = L[i].C, B = L[j].C, d = Math.hypot((A[a * 7] + A[a * 7 + 3] - B[b * 7] - B[b * 7 + 3]) / 2, (A[a * 7 + 1] + A[a * 7 + 4] - B[b * 7 + 1] - B[b * 7 + 4]) / 2, (A[a * 7 + 2] + A[a * 7 + 5] - B[b * 7 + 2] - B[b * 7 + 5]) / 2) - A[a * 7 + 6] - B[b * 7 + 6];
          if (d < -0.05) { bad = 1; deep = Math.min(deep, d); }
        }
        over = bad ? over + 1 : 0; long = Math.max(long, over);
      }
    });
    return { R, h, jobs, phases, deep, long };
  };
  it("the lightly hurt are helped up and walked out, and then it is over", () => {
    const { R, phases, jobs, long } = story(STATE.WALKING, 60);
    expect(phases.has("is led away")).toBe(true); expect(jobs.has("beside them")).toBe(true); expect(jobs.has("stretcher")).toBe(false);
    expect(R.C.n).toBe(0); expect(R.cl._inc.hurt).toBe(0); expect(R.C.scene.active).toBe(false); expect(long).toBeLessThan(4);
  });
  it("somebody is at his side soon wherever he lies, also when most of the crowd stands behind a fence", () => {
    let fenced = 0;
    for (let n = 0; n < 8; n++) {
      const R = rig("gp", 5 + n), T = R.track, y = (x, z) => R.ground(x, z) + 0.9; let p = null;
      for (let g = 0; g < T.center.length && !p; g += 3) {
        const k = (Math.floor(n / 8 * T.center.length) + g) % T.center.length, c = T.center[k], t = T.tangent[k];
        for (const side of [1, -1]) for (let d = 12; d < 34 && !p; d += 2) {
          const x = c[0] + t[2] * side * d, z = c[2] - t[0] * side * d;
          if (R.cl._verge(x, z) >= 2 && !R.C.solids.hit(x, z, 1.4) && R.cl._zones.some((b) => Math.hypot(b.x - x, b.z - z) < b.r * 0.5 + 22)) p = { x, y: R.ground(x, z), z };
        }
      }
      if (R.cl._zones.some((b) => Math.hypot(b.x - p.x, b.z - p.z) < b.r + 10 && R.C.solids.between(b.x, b.z, p.x, p.z, y(p.x, p.z)))) fenced++;
      camera(R, p); run(R, 0.5);
      const h = R.C.place(n % 2 ? STATE.DEAD : STATE.STILL, p.x, p.z, { seed: 11 + n, region: 0, rest: false }), t0 = R.t; let first = 0;
      run(R, 16, (t) => { for (const w of R.C.help) if (w.on && w.h === h && w.phase === K.DO && (w.job === K.KIN || w.job === K.AID)) first ||= t - t0; return first ? false : undefined; });
      expect(first, `place ${n}`).toBeGreaterThan(0);
    }
    expect(fenced).toBeGreaterThan(1);
  });
  it("one of them calls for help, from beside him, and not on and on", () => {
    const R = rig("gp", 5), p = meadow(R, 40, 7); camera(R, p); run(R, 0.2);
    let n = 0, far = 0; R.C.onCall = (x, y, z) => { n++; far = Math.max(far, Math.hypot(x - p.x, z - p.z)); };
    R.C.place(STATE.WEAK, p.x, p.z, { seed: 11, region: 4, rest: false }); run(R, 40);
    expect(n).toBeGreaterThan(0); expect(n).toBeLessThan(3); expect(far).toBeLessThan(6);
  });
  it("whoever lies still gets first aid, then medics, then a stretcher out", () => {
    const { R, phases, jobs, long } = story(STATE.STILL, 150);
    for (const j of ["beside them", "first aid", "holds the head", "holds up a blanket", "in shock", "medic", "medic at the head", "stretcher", "screen", "keeps people back"]) expect(jobs.has(j), j).toBe(true);
    for (const j of ["is laid on the stretcher", "is lifted", "is carried"]) expect(phases.has(j), j).toBe(true);
    expect(phases.has("sits")).toBe(false); expect(R.C.n).toBe(0); expect(long).toBeLessThan(4);
  });
  it("the dead are not carried about: the medics stop, a sheet, bowed heads, and quiet until the restart", () => {
    const { R, h, jobs, phases, long } = story(STATE.DEAD, 160);
    expect(h.on).toBe(true); expect(h.over).toBe(true); expect(h.cover).toBe(1); expect(h.kit).toBeGreaterThanOrEqual(0);
    expect(phases.has("is carried")).toBe(false); expect(jobs.has("first aid")).toBe(true); expect(long).toBeLessThan(4);
    expect(R.C.scene.dead).toBe(true); expect(R.cl._inc.hurt).toBe(2);
    for (const k of ["driver_ok", "scene_clear", "checkered", "overtake"]) R.cl.notify(k, { pos: h.a });
    run(R, 5);
    expect(R.cl._actors.some((a) => a.active && [4, 5].includes(a.act) && Math.hypot(a.x - h.px, a.z - h.pz) < 60)).toBe(false); // nobody claps or cheers
    R.cl.reset(); run(R, 0.5);
    expect(R.C.n).toBe(0); expect(R.cl._inc.hurt).toBe(0); expect(R.C.scene.dead).toBe(false);
    expect(R.cl._actors.some((a) => a.active && a.taken)).toBe(false); expect(R.cl._props.some((p) => p.active && p.sim === 9)).toBe(false);
  });
  it("however they fell: the dead lie on the back, whole and straight, before the sheet is laid over them", () => {
    const P = new Person(), turned = new Set();
    for (let n = 0; n < 6; n++) {
      const R = rig("gp", 9 + n), p = meadow(R, 60, 5); camera(R, p); R.C._need = () => null; run(R, 0.2); // nobody is there before the medics
      const h = R.C.place(STATE.DEAD, p.x, p.z, { seed: 3 + n * 5, rest: false, yaw: 1.5 + n * 0.8, vx: 2.4, vz: 0.3 }); turned.add(Math.sign(h.spinTo));
      run(R, 150, () => { if (h.cover > 0.02) expect(Math.abs(h.spin), `turned under the sheet, ${n}`).toBeLessThan(0.12); });
      expect(h.cover).toBe(1); readPerson(R.cl, h.a, P);
      const s = Math.sin(h.yaw), c = Math.cos(h.yaw);
      for (let i = 0; i < P.n; i++) for (const o of [0, 3]) { // the sheet is 1.12 m wide and as high as a chest
        const q = i * 7, x = P.C[q + o] - h.px, z = P.C[q + o + 2] - h.pz, r = P.C[q + 6];
        expect(Math.abs(x * c - z * s) + r, `part ${P.part[i]} of ${n}, to the side`).toBeLessThan(0.5);
        expect(P.C[q + o + 1] + r - h.y, `part ${P.part[i]} of ${n}, height`).toBeLessThan(0.36);
      }
    }
    expect(turned.size).toBeGreaterThan(1);
  });
  it("whoever is on the way gets there: nobody picked from behind a fence, nobody running on the spot", () => {
    for (const [track, x, z, state, seed, region] of [["club", 302.1, 160.4, STATE.DEAD, 39, 4], ["gp", 282.5, -8, STATE.DEAD, 39, 4], ["gp", 192.5, -8, STATE.WEAK, 25, 2]]) { // beside fences and rails of the circuit
      const R = rig(track, 977), p = { x, y: R.ground(x, z), z }; camera(R, p); R.cl._dirTimer = 0; run(R, 1);
      const h = R.C.place(state, x, z, { seed, region, rest: false, vx: 2.5 * Math.sin(seed), vz: 2.5 * Math.cos(seed) }), M = new Map(); let there = -1; const from = R.t;
      run(R, 32, (t) => {
        for (const w of R.C.help) {
          if (!w.on || w.phase || w.k > 0) { if (w.on && w.phase && w.job <= 3 && there < 0) there = t - from; M.delete(w); continue; }
          const q = M.get(w);
          if (!q || q.job !== w.job || Math.hypot(w.a.x - q.x, w.a.z - q.z) > 0.8) M.set(w, { job: w.job, x: w.a.x, z: w.a.z, t });
          else expect(t - q.t, `${JOB_NAME[w.job]} at ${x}, ${z} after ${(t - from).toFixed(0)} s`).toBeLessThan(6);
        }
      });
      expect(h.on).toBe(true); expect(there).toBeGreaterThan(0); expect(there).toBeLessThan(12);
    }
  });
  it.each([
    ["gp", 0, 30.0037, 0.95, Math.PI / 2, 4, 36],
    ["gp", 10, 0, 0.95, 1.26, -4, 24],
    ["club", 2, -1, 1.1, Math.PI / 2, 0, 60],
    ["club", 2, 30.0037, 0.95, Math.PI / 2, 0, 30],
  ])("routes the medical team between the front row and rail at %s stand %i", (name, id, along, gap, angle, car, hz) => {
    // GP stand 0 faces bay 2240. One unobstructed aisle is only 2.27 m deep.
    const R = rig(name), { C, cl, ctx } = R, { standDefs, worldColliders } = worlds[name].layout;
    const panel = worldColliders.find((p) => p.owner === "stand:" + id && p.half[2] < 0.3);
    const s = Math.sin(panel.yaw), c = Math.cos(panel.yaw), [bx, , bz] = standDefs[id].base;
    const x = bx + c * along - s * (gap + 0.38), z = bz - s * along - c * (gap + 0.38), y = R.ground(x, z);
    ctx.camPos.set(x - 8 * s + 6 * c, y + 4, z - 8 * c - 6 * s);
    ctx.camFwd.set(x - ctx.camPos.x, -2.75, z - ctx.camPos.z).normalize();
    if (car) ctx.carPos.set(x + c * car, y + 1, z - s * car);
    const h = C.place(STATE.STILL, x, z, { seed: 5, yaw: panel.yaw + angle, vx: 0, vz: 0, rest: true });
    const last = new Map(), arrived = new Set();
    let speed = 0, turn = 0, clips = 0, reversals = 0, swings = 0, carry = 0, carried = 0;
    for (let i = 1; i <= 88 * hz && h.on; i++) {
      ctx.tick = Math.round(i * 400 / hz);
      cl.update(1 / hz, ctx);
      if (h.phase === K.CARRY) carried = Math.max(carried, Math.hypot(h.px - x, h.pz - z));
      for (const w of C.help) if (w.on && w.service) {
        const { x, z, yaw } = w.a, p = last.get(w.a);
        if (C.solids.hit(x, z, 0.18)) clips++;
        let vx = 0, vz = 0, omega = 0;
        if (p && i === p.i + 1) {
          vx = (x - p.x) * hz; vz = (z - p.z) * hz;
          speed = Math.max(speed, Math.hypot(vx, vz));
          omega = Math.atan2(Math.sin(yaw - p.yaw), Math.cos(yaw - p.yaw)) * hz;
          turn = Math.max(turn, Math.abs(omega));
          if (omega * p.omega < -0.3) swings++;
          if (vx * p.vx + vz * p.vz < -0.08) reversals++;
          if (h.phase === K.CARRY && (w.job === K.BEARER || w.job === K.MEDIC2)) carry = Math.max(carry, Math.hypot(vx, vz));
        }
        last.set(w.a, { x, z, yaw, i, vx, vz, omega });
        if (i <= 45 * hz && w.phase === K.DO && w.k > 0.8) arrived.add(w.job);
      }
    }
    expect(speed).toBeLessThanOrEqual(3.31);
    expect(turn).toBeLessThanOrEqual(5.51);
    expect({ clips, reversals, swings }).toEqual({ clips: 0, reversals: 0, swings: 0 });
    expect(carry).toBeLessThan(1.8);
    expect(carried).toBeGreaterThan(3);
    expect(arrived).toEqual(new Set([K.MEDIC, K.MEDIC2, K.BEARER]));
  });
  it("a blocked medic never jumps to the patient when the camera turns away", () => {
    const R = rig(), { C, cl, ctx } = R, x = -30, z = -15.17, y = R.ground(x, z);
    const h = C.place(STATE.STILL, x, z, { seed: 5, yaw: -Math.PI / 2, vx: 0, vz: 0, rest: true });
    h.team = 1;
    const a = cl._care("MEDIC", x, R.ground(x, z + 6), z + 6, Math.PI, 900);
    const w = C._record(h, K.MEDIC, a, true);
    expect(C._fenced(a.x, a.y, a.z, h)).toBe(true);
    ctx.camPos.set(x, y + 3, z - 2); ctx.camFwd.set(0, 0, -1);
    cl._camPos.copy(ctx.camPos); cl._camFwd.copy(ctx.camFwd);
    w.lost = true; C._paths = 1; // this tick another team has already used the route search
    C._stepHelper(w, 1 / 36);
    expect(Math.hypot(a.x - x, a.z - z - 6)).toBeLessThan(0.1);
    expect(C._fenced(a.x, a.y, a.z, h)).toBe(true);
  });
  it("whoever can walk is led somewhere he can get to, not to the wall", () => {
    for (const [track, x, z, state, seed, region] of [["club", 190.2, -11.9, STATE.WALKING, 18, 1], ["rot-916936", -39.5, -253.1, STATE.WALKING, 32, 3], ["rot-916936", -41.7, -250.9, STATE.SHAKEN, 53, 1], ["rot-916936", -39.5, -250.9, STATE.WALKING, 60, 2]]) {
      const R = rig(track, 977), p = { x, y: R.ground(x, z), z }; camera(R, p); R.cl._dirTimer = 0; run(R, 1);
      const h = R.C.place(state, x, z, { seed, region, rest: false, vx: 1.5 * Math.sin(seed), vz: 1.5 * Math.cos(seed) }); let from = null, far = 0, gaveUp = false;
      run(R, 80, () => { if (!h.on || h.phase !== K.LED) return; from ??= [h.px, h.pz]; far = Math.hypot(h.px - from[0], h.pz - from[1]); gaveUp ||= h.lost; });
      expect(from, `led at ${x}, ${z}`).not.toBe(null); expect(gaveUp, `gave up ${far.toFixed(1)} m on, at ${x}, ${z}`).toBe(false); expect(far).toBeGreaterThan(8); expect(h.on).toBe(false);
    }
  });
  it("the still ones first, one team after the other, and twelve at once do not break anything", () => {
    const R = rig("gp", 9), p = meadow(R, 40, 8), S = [6, 5, 4, 3, 3, 2, 2, 1, 4, 3, 5, 1]; camera(R, p, 14); run(R, 0.2);
    const H = S.map((s, i) => R.C.place(s, p.x + (i % 4) * 2.6 - 4, p.z + Math.floor(i / 4) * 2.6 - 3, { seed: 11 + i * 7, region: i % 5, vx: Math.cos(i * 2.1) * 3, vz: Math.sin(i * 2.1) * 3 }));
    expect(H.every(Boolean)).toBe(true);
    let first = null;
    run(R, 200, () => { if (!first) first = H.find((h) => h.team); });
    expect([STATE.STILL, STATE.DEAD]).toContain(first.state || STATE.DEAD);
    expect(R.C.n).toBeLessThan(10);
    R.cl.reset(); run(R, 0.2);
    expect(R.cl._actors.some((a) => a.active && a.taken)).toBe(false);
    expect(R.cl._actors.filter((a) => a.active && a.i >= 70).length).toBe(0);
  });
  it("no two people in shock beside each other do the same", () => {
    const { R } = story(STATE.DEAD, 30), L = R.C.help.filter((w) => w.on && w.job === K.SHOCK && !w.mate);
    expect(new Set(L.map((w) => w.mode)).size).toBe(L.length);
  });
  it("knows a name for every job and step", () => { expect(JOB_NAME.length).toBe(13); expect(PHASE_NAME.length).toBe(14); });
});

describe("a driver who cannot leave the car", () => {
  /** A wreck on the road, three of the crew beside it and the ambulance behind. */
  function wreck({ state = STATE.STILL, side = 1, over = false, spot = 60, turn = 0.4, van = true, crew = 3, name = "gp" } = {}) {
    const R = rig(name), { cl, C, ctx, track } = R, c = track.center[spot], t = track.tangent[spot], along = Math.atan2(t[0], t[2]), yaw = along + turn;
    const car = { x: c[0] + t[2] * 1.5, z: c[2] - t[0] * 1.5, y: 0, yaw, over }; car.y = R.ground(car.x, car.z);
    const s = Math.sin(yaw), q = Math.cos(yaw), at = (f, l) => [car.x + s * f + q * l, car.z + q * f - s * l];
    const V = van ? { x: c[0] - t[0] * 16, z: c[2] - t[2] * 16, yaw: along, state: 2, spec: { L: 6.02, W: 2.02 } } : null;
    if (V) C.vehicles = [V];
    ctx.carPos.set(car.x, car.y + 0.3, car.z); ctx.carYaw = yaw; ctx.camPos.set(car.x + 12, car.y + 5, car.z + 12); ctx.camFwd.set(-0.65, -0.3, -0.65).normalize();
    run(R, 1.5);
    const hands = ["MEDIC", "MEDIC", "MARSHAL"].slice(0, crew).map((r, i) => { const p = at(2 - i * 2, (2.2 + i * 0.4) * side); return cl.castClaim(r, p[0], NaN, p[1], yaw, { seed: 3 + i }); });
    const p = at(0.1, 1.95 * side), back = [], seen = { out: 0, steps: new Set(), jobs: new Set() };
    const d = C.takeDriver({ car, side, x: p[0], z: p[1], state, look: 2, seed: 9, crew: hands, van: V, onOut: () => { seen.out++; }, back: (k, h) => back.push([k, h]) });
    return { R, d, h: d?.h, V, back, seen, car, watch: (sec, each) => run(R, sec, (T) => { if (d.done) return false; seen.steps.add(d.h.phase); for (const w of C.help) if (w.on) seen.jobs.add(w.job); return each?.(T); }) };
  }

  it("is lifted out by the people who are there, treated, carried to the ambulance, and they are given back", () => {
    for (const o of [{ side: 1 }, { side: -1, turn: 2.8, spot: 200 }, { side: 1, over: true, spot: 300 }]) {
      const W = wreck(o); let tooSoon = 0;
      W.watch(150, () => { if (!W.seen.out && W.h.a.shown) tooSoon++; });
      expect(W.d.done, JSON.stringify(o)).toBe(true);
      expect(tooSoon).toBe(0); // nobody is drawn twice: he appears when he is lifted
      expect(W.seen.out).toBe(1);
      for (const step of [K.DRAW, K.LIE, K.LOAD, K.RAISE, K.CARRY]) expect(W.seen.steps.has(step), PHASE_NAME[step]).toBe(true);
      for (const job of W.seen.jobs) expect([K.MEDIC, K.MEDIC2, K.BEARER, K.WATCH], JOB_NAME[job]).toContain(job); // nobody out of the crowd on the road
      expect(W.back.map((b) => b[0]).sort()).toEqual([0, 1, 2]);
      for (const [, h] of W.back) { expect(W.R.cl._castOf(h)).not.toBeNull(); expect(W.R.cl.castAct(h, "IDLE")).toBe(true); }
      expect(W.R.C.n).toBe(0);
      expect(W.d.still).toBe(false);
    }
  });
  it("goes in by the back doors, in line with the ambulance, and never through its side", () => {
    const W = wreck({}); let last = null;
    W.watch(150, () => { const h = W.h; if (h.phase === K.SLIDE) { const dx = h.px - W.V.x, dz = h.pz - W.V.z, s = Math.sin(W.V.yaw), c = Math.cos(W.V.yaw); last = [dx * s + dz * c, dx * c - dz * s]; } else if (h.phase === K.CARRY) { const dx = h.px - W.V.x, dz = h.pz - W.V.z, s = Math.sin(W.V.yaw), c = Math.cos(W.V.yaw); expect(Math.abs(dx * s + dz * c) < 3 && Math.abs(dx * c - dz * s) < 1).toBe(false); } });
    expect(last).not.toBeNull();
    expect(last[0]).toBeGreaterThan(-3.01); expect(Math.abs(last[1])).toBeLessThan(0.05);
  });
  it("tells the way it is going, and stops for somebody who stands in it instead of passing through him", () => {
    const W = wreck({}), { cl, C } = W.R, o = { x0: 0, z0: 0, x1: 0, z1: 0 };
    expect(C.nextWay(W.d, 0, o)).toBeNull(); // nobody has to make room before they set off
    W.watch(150, () => !(W.h.phase === K.CARRY && W.h.t > 0.6 && C.nextWay(W.d, 0, o)));
    expect(W.h.phase).toBe(K.CARRY);
    expect(Math.hypot(o.x0 - W.h.px, o.z0 - W.h.pz)).toBeLessThan(1e-6);
    const front = W.h.who[W.h.back ? K.MEDIC2 : K.BEARER].a, l = Math.hypot(o.x1 - front.x, o.z1 - front.z), ux = (o.x1 - front.x) / l, uz = (o.z1 - front.z) / l;
    const x = front.x + ux * 1.6, z = front.z + uz * 1.6, him = cl._castOf(cl.castClaim("MARSHAL", x, NaN, z, 0, { seed: 5 })); him.busy = true;
    const from = [W.h.px, W.h.pz]; let near = 9, held = 0;
    const gap = () => { const f = W.h.who[K.BEARER]?.a, r = W.h.who[K.MEDIC2]?.a; if (!f || !r) return 9; let g = 9; for (let k = 0; k <= 6; k++) g = Math.min(g, Math.hypot(f.x + (r.x - f.x) * k / 6 - him.x, f.z + (r.z - f.z) * k / 6 - him.z)); return g; };
    W.watch(3, () => { him.x = x; him.z = z; near = Math.min(near, gap()); held = Math.max(held, W.h.held); });
    expect(near).toBeGreaterThan(0.5); // a body and half a stretcher
    him.x = x + 30; const at = [W.h.px, W.h.pz]; W.watch(6, () => { him.x = x + 30; });
    expect(W.d.done || Math.hypot(W.h.px - at[0], W.h.pz - at[1]) > 2, `on again after ${Math.hypot(at[0] - from[0], at[1] - from[1])} m, stood ${held} s`).toBe(true);
  });
  it("raises a hand from the stretcher when he is awake, never the injured one, and lies still when he is not", () => {
    const raised = (state, region) => {
      const W = wreck({ state }); if (region !== undefined) W.h.region = region; const m = [0, 0];
      W.watch(150, () => { if (W.h.phase === K.CARRY) { m[0] = Math.max(m[0], W.h.Q[CH.LR]); m[1] = Math.max(m[1], W.h.Q[CH.RR]); if (W.h.t > 9) return false; } });
      return { m, side: W.h.side };
    };
    const awake = raised(STATE.WEAK, REGION.ARMS), good = awake.side > 0 ? 1 : 0;
    expect(awake.m[good]).toBeGreaterThan(1.2); expect(awake.m[1 - good]).toBeLessThan(0.6);
    expect(Math.max(...raised(STATE.STILL).m)).toBeLessThan(0.6);
  });
  it("after a death they stop, stand by him bareheaded under the sheet, and carry him away slowly", () => {
    const W = wreck({ state: STATE.DEAD }); let still = 0, quick = 0, bare = 0;
    W.watch(80, () => W.d.still ? false : undefined); // up to 52 s of trying
    expect(W.d.still).toBe(true);
    W.watch(25, (T) => { still ||= T; });
    expect(W.h.cover).toBeGreaterThan(0.9);
    for (const w of W.R.C.help) if (w.on && w.service) { expect(w.a.helmProp).toBe(-1); bare++; }
    expect(bare).toBe(3);
    let px = NaN, pz = NaN, through = 9;
    W.watch(120, () => { const h = W.h; if (h.phase === K.CARRY) { through = Math.min(through, h.room); if (Math.hypot(h.px - px, h.pz - pz) > 1.1 * DT) quick++; } px = h.px; pz = h.pz; });
    expect(W.d.done).toBe(true); expect(quick).toBeLessThan(6);
    expect(through).toBeGreaterThan(0.2); // whoever stands in the way steps aside when asked
    expect(W.R.C.scene.dead).toBe(true); // and the place stays quiet
  });
  it("help comes from elsewhere when the crew is not complete, and without an ambulance they carry him out of sight", () => {
    const W = wreck({ crew: 1, van: false });
    W.watch(170);
    expect(W.d.done).toBe(true); expect(W.back.length).toBe(1);
  });
  it("stays with the crews when serious injuries are not shown", () => {
    const R = rig(); R.C.setShown(false);
    expect(R.C.takeDriver({ car: { x: 0, y: 0, z: 0, yaw: 0 }, x: 2, z: 0 })).toBeNull();
    expect(R.C.n).toBe(0);
  });
});
