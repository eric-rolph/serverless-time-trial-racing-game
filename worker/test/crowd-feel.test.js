import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { FEELS, feel, feelTime } from "../public/js/crowd-feel.js";
import { RescueDirector, RESCUE_LIMITS } from "../public/js/rescue.js";
import { STATE } from "../public/js/injury.js";
import { CH } from "../public/js/crew-space.js";
import { Person, readPerson } from "../../tools/crew_clip.mjs";

// Diving out of the way of a car, what goes through the people who see it, and help for several wrecks at once.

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

describe("diving clear", () => {
  it("whoever sees it late throws himself aside, lands whole, and most get up unhurt", () => {
    let dived = 0, hurt = 0, struck = 0, clear = 0, up = 0; const kinds = new Set(), P = new Person();
    for (let n = 0; n < 60; n++) {
      const R = rig("gp", 60 + n % 6), p = runUp(R, 30 + (n % 12) * 70); camera(R, p); run(R, 0.1);
      const a = R.cl._care("FAN", p.x, p.y, p.z, n * 1.7, n * 17 + 1), all = R.C.log;
      let last = null, jump = 0;
      driveThrough(R, p, 14 + n % 25, { before: 1.6, off: (n % 5 - 2) * 0.35, each: () => {
        const h = R.C._of(a); if (!h) { last = null; return; }
        const at = [h.px, h.y + h.lift, h.pz]; if (last) jump = Math.max(jump, Math.hypot(at[0] - last[0], at[1] - last[1], at[2] - last[2])); last = at;
      } });
      const e = all.find((q) => q.seed === a.seed);
      if (!e) { clear++; continue; }
      if (!e.dive) { struck++; continue; }
      dived++; expect(jump).toBeLessThan(0.16); // nobody is moved further than a body flies in one picture
      if (e.state > STATE.SHAKEN) { hurt++; kinds.add(e.region); }
      const h = R.C._of(a);
      if (h && h.phase === 2) { readPerson(R.cl, a, P); for (let i = 0; i < P.n; i++) { const c = P.C.subarray(i * 7, i * 7 + 7); expect(Math.min(c[1] - R.ground(c[0], c[2]), c[4] - R.ground(c[3], c[5]))).toBeGreaterThan(-0.12); expect(Math.max(c[1], c[4]) - R.ground(c[0], c[2])).toBeLessThan(0.75); } }
      if (e.dive === 2) { run(R, 14); if (!R.C._of(a) && a.active && !a.taken) up++; }
    }
    console.log(`dived ${dived}, of them hurt ${hurt}, struck ${struck}, ran clear ${clear}, up again ${up}`);
    expect(dived).toBeGreaterThan(12);
    expect(hurt).toBeGreaterThan(0); expect(hurt).toBeLessThan(dived * 0.5);
    expect(up).toBeGreaterThan(5);
  });
  it("never a child, and nobody where injuries are not shown", () => {
    for (const shown of [true, false]) {
      const R = rig("gp", 60), p = runUp(R, 30); camera(R, p); R.C.setShown(shown); run(R, 0.1);
      for (let k = 0; k < 8; k++) R.cl._care(shown ? "KID" : "FAN", p.x + (k % 4 - 1.5) * 0.9, p.y, p.z + (k >> 2) * 1.1, k, k * 31 + 3);
      driveThrough(R, p, 24, { before: 1.6 });
      expect(R.C.stats.dived).toBe(0);
    }
  });
});

describe("what goes through them", () => {
  it("every feeling is a movement a body can make", () => {
    const P = new Float64Array(20), Q = new Float64Array(20);
    for (const kind of FEELS) for (const seed of [0.04, 0.37, 0.81]) {
      Q.fill(NaN); expect(feelTime(kind)).toBeGreaterThan(3);
      for (let t = 0; t < 30; t += 1 / 60) {
        P.fill(0); feel(P, kind, t, seed);
        for (let k = 0; k < 20; k++) { expect(Number.isFinite(P[k])).toBe(true); if (t) expect(Math.abs(P[k] - Q[k]) * 60, `${kind} ${k} at ${t.toFixed(2)}`).toBeLessThan(12); Q[k] = P[k]; }
        for (const e of [CH.LE, CH.RE]) { expect(P[e]).toBeGreaterThan(-0.02); expect(P[e]).toBeLessThan(2.6); }
        for (const k of [CH.KL, CH.KR]) { expect(P[k]).toBeGreaterThan(-0.02); expect(P[k]).toBeLessThan(2.6); }
      }
    }
  });
  it("beside somebody who has been killed they weep, sink to their knees and pray, and one feeling gives way to the next", () => {
    const seen = new Set(), per = new Map();
    for (const seed of [5, 6, 7, 8]) {
      const R = rig("gp", seed), p = meadow(R, 40 + seed * 40, 6); camera(R, p, 14); run(R, 0.2);
      for (let k = 0; k < 14; k++) { const a = k * 0.449; R.cl._care("FAN", p.x + Math.sin(a) * (9 + k % 3 * 2), NaN, p.z + Math.cos(a) * (9 + k % 3 * 2), a + Math.PI, k * 37 + seed); }
      for (const a of R.cl._actors) if (a.active && a.i >= 70 && !a.taken) a.busy = false;
      R.C.place(STATE.DEAD, p.x, p.z, { seed: 11, rest: true });
      run(R, 60, () => { for (const a of R.cl._actors) if (a.active && !a.taken && a.react) { seen.add(a.react); const s = per.get(seed + ":" + a.i) || new Set(); s.add(a.react); per.set(seed + ":" + a.i, s); } });
    }
    for (const act of [82, 83, 86]) expect([...seen]).toContain(act); // knees, sobbing, hands folded
    expect([...seen]).not.toContain(3); // nobody cheers
    expect([...per.values()].filter((s) => s.size > 1).length).toBeGreaterThan(5);
  });
});

describe("several accidents at once", () => {
  function site(name = "gp") {
    const { track, layout } = worlds[name], scene = new THREE.Scene(), ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction() {} } };
    const effects = { fires: [], getWorldFires() { return this.fires; }, emitExtinguisherSpray() {}, suppressWorldFire() { return 0; } };
    const cl = new CrowdLife({ scene, ambience, THREE, seed: 5, effects, layout, track }), rd = new RescueDirector({ THREE, scene, ambience, layout, track, effects, crowdLife: cl, seed: 5 });
    rd.prepare();
    const ctx = { timeSec: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, 1), camFovDeg: 60, carPos: new THREE.Vector3(1e4, 0, 1e4), carVel: new THREE.Vector3(), carQuat: new THREE.Quaternion(), carUpY: 1, racing: true, runOver: false, paused: false, isRace: true, fires: [], rivals: null };
    const cc = { timeSec: 0, carPos: ctx.carPos, carSpeed: 0, camPos: ctx.camPos, camFwd: ctx.camFwd, caution: false, flagMode: 0, paused: false, rivals: null };
    const go = (sec, each) => { for (let t = 0; t < sec; t += 1 / 20) { ctx.timeSec += 1 / 20; cl.update(1 / 20, cc); rd.update(1 / 20, ctx); if (each && each() === false) return true; } return false; };
    const crash = (s, side, more) => {
      const P = rd.plan; P.at(s, side * (P.read(P.half, s) + 1.3)); const pos = new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z);
      ctx.camPos.set(P.x + 12, pos.y + 4, P.z); ctx.camFwd.set(-1, -0.2, 0).normalize();
      rd.notify("wreck", { pos, normal: null, severity: 1, level: 3, fire: false, overturned: false, byPlayer: false, yaw: Math.atan2(P.fx, P.fz) + 0.4, ...more });
    };
    return { rd, cl, go, crash };
  }
  it("two bad ones: each gets a whole crew of its own, with ambulance and rescue truck", () => {
    const S = site(), { rd } = S, most = [0, 0], kinds = [new Set(), new Set()];
    S.crash(300, 1, { carIndex: 1 }); S.crash(346, 1, { carIndex: 2 });
    S.go(60, () => { rd.scenes.forEach((s, k) => { if (!s.on) return; most[k] = Math.max(most[k], rd.crew.filter((c) => c.scene === s && c.phase > 1).length); s.vehicles.forEach((v) => v && kinds[k].add(v.kind)); }); });
    expect(rd.scenes.filter((s) => s.hasCar).length).toBe(2);
    for (const k of kinds) for (const v of ["firePickup", "medicalCar", "rescueTruck", "ambulance"]) expect([...k]).toContain(v);
    for (const n of most) expect(n).toBeGreaterThan(7);
    expect(RESCUE_LIMITS.crew).toBeGreaterThanOrEqual(26);
  });
  it("a third that has to wait: somebody goes over and looks after the driver, and the burning one comes first", () => {
    const S = site(), { rd } = S;
    S.crash(300, 1, { carIndex: 1, level: 2 }); S.go(1); S.crash(318, 1, { carIndex: 2, level: 2 });
    const q = rd.queue.find((o) => o.on && o.carIndex === 2); expect(q).toBeTruthy();
    expect(S.go(90, () => !(q.looked || !q.on))).toBe(true); expect(q.looked).toBeGreaterThan(0);
    const T = site(), order = [];
    for (const s of T.rd.scenes) s.on = true, s.pos.set(1e5, 0, 1e5); // both crews are busy far away
    T.crash(300, 1, { carIndex: 1, level: 2 }); T.crash(700, 1, { carIndex: 2, level: 2, overturned: true }); T.crash(1100, 1, { carIndex: 3, level: 2, fire: true });
    T.rd._startScene = (sc, o) => { order.push(o.carIndex); };
    T.rd.scenes[0].on = false; T.rd._startQueued();
    expect(order).toEqual([3, 2, 1]);
  });
});
