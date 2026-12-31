import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { Gait, within } from "../public/js/gait.js";
import * as F from "../public/js/crew-figures.js";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { Feet, beyond } from "../../tools/gait_check.mjs";

let R, m, hill = 0;
const ground = (x, z) => 5 + hill * z + (hill ? 0.05 * Math.sin(x * 1.3) * Math.sin(z * 0.9) : 0);
beforeAll(async () => {
  m = await loadModules();
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url))).buffer);
  R = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 3, drivers: null });
  R.cl._amb.userData.sampleGroundHeight = ground;
  R.cc.camFwd.set(0, 0, 1); R.cc.carPos.set(9000, 0, 9000);
}, 120_000);

/** Six people one after the other, driven like the crews: `way(t)` gives speed, heading and where they look. */
function people(way, { seconds = 6, before = null, each = null } = {}) {
  const { cl, cc } = R, slides = [], out = { slides, high: 0, low: 0, off: 0, frames: 0, joints: [], rise: 0, slow: 0 };
  for (let q = 0; q < 6; q++) {
    const h = cl.castClaim(q & 1 ? "FIRE" : "MARSHAL", 0, 5, 0, 0, { seed: 11 + q * 7, group: 1 }), a = cl._actors[h & 255], feet = new Feet(), dt = q & 2 ? 1 / 30 : 1 / 60, p = new m.THREE.Vector3(), hips = [];
    let v = 0, yaw = 0;
    before?.(h, cl);
    for (let t = 0; t < seconds; t += dt) {
      const [want, dir, face] = way(t);
      cl.castPos(h, p); cl.castStop(h); v += Math.max(-9 * dt, Math.min(3 * dt, want - v));
      if (v >= 0.2) cl.castWalk(h, p.x + Math.sin(dir), p.z + Math.cos(dir), v);
      yaw += Math.max(-2.7 * dt, Math.min(2.7 * dt, Math.atan2(Math.sin(face - yaw), Math.cos(face - yaw)) * 5 * dt)); cl.castYaw(h, yaw);
      each?.(h, cl, t);
      cc.camPos.set(a.x, a.y + 2, a.z - 6); cl.update(dt, cc);
      if (!a.posed) continue;
      feet.look(F, a, ground, dt, (e) => { if (e.time > 0.06) slides.push(e.slide); });
      out.frames++; if (v < 2) { out.high = Math.max(out.high, feet.low); if (Math.abs(feet.low) > 0.02) out.off++; } out.low = Math.min(out.low, feet.low);
      const b = beyond(a.fin); if (b) out.joints.push(b);
      hips.push([t, a.fr[22]]); while (hips.length > 1 && t - hips[0][0] > 0.121) hips.shift();
      out.rise = Math.max(out.rise, a.fr[22] - hips[0][1]);
    }
    cl.castRelease(h, true);
  }
  slides.sort((a, b) => a - b);
  out.most = slides[Math.floor(slides.length * 0.95)] ?? 0;
  return out;
}

describe("how people walk", () => {
  it.each([["slowly", 0.7], ["at a walk", 1.4], ["briskly", 1.9], ["at a jog", 2.7], ["at a run", 4.2]])("%s: a foot that carries stays where it is", (_, v) => {
    hill = 0;
    const r = people((t) => [t < 4.5 ? v : 0, 0, 0]);
    expect(r.slides.length).toBeGreaterThan(40);
    expect(r.most).toBeLessThan(0.015); expect(r.slides.at(-1)).toBeLessThan(0.03);
    expect(r.low).toBeGreaterThan(-0.02); expect(r.off / r.frames).toBeLessThan(0.01);
    expect(r.joints).toEqual([]);
  });
  it("backwards, sideways, round a curve and turning on the spot", () => {
    hill = 0;
    for (const way of [() => [0.9, Math.PI, 0], () => [0.6, Math.PI / 2, 0], (t) => [1.4, t * 0.5, t * 0.5], (t) => [0, 0, t < 1 ? 0 : 2.6]]) {
      const r = people(way);
      expect(r.most).toBeLessThan(0.03); expect(r.slides.at(-1)).toBeLessThan(0.055); expect(r.joints).toEqual([]);
    }
  });
  it.each([30, 60, 120])("runs into a sideways carry without dragging the supporting foot at %i Hz", hz => {
    const path = new URL("../../assets/tracks/club/track.bin", import.meta.url);
    const track = m.parseTrack(Uint8Array.from(readFileSync(path)).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
    const feet = new Feet(), under = (x, z) => rig.rd.ground(x, z);
    let last, samples = 0, steps = 0, slip = 0, low = Infinity, fastest = 0;
    measure(rig, 6, { kind: { ...crashKind(6), fps: hz }, seconds: 26, every: 99, each(t, dt) {
      if (t < 19) return;
      const c = rig.rd.crew.find(p => p.phase && p.job === 2 && p.h > 255);
      if (!c) return;
      const a = rig.cl._actors[c.h & 255];
      if (a.gen !== c.h >>> 8 || !a.posed || !a.shown || a.zeroed) return;
      const g = a.tread;
      feet.look(F, a, under, dt, step => {
        if (step.time <= .06) return;
        steps++;
        slip = Math.max(slip, step.slide);
      });
      low = Math.min(low, feet.left, feet.right);
      // A fully extended leg used to lock, then fold at the safety
      // limit of 30 rad/s. Check consecutive airborne samples only.
      if (last && g.v > 4.3) for (let i = 0; i < 2; i++) {
        if (g.U[i] <= 0 || last.air[i] <= 0) continue;
        fastest = Math.max(fastest, Math.abs(g.leg[6*i+3] - last.angle[i]) / dt);
        samples++;
      }
      last = { air: [...g.U], angle: [g.leg[3], g.leg[9]] };
    } });
    expect(samples).toBeGreaterThan(20);
    expect(steps).toBeGreaterThan(6);
    expect(low).toBeGreaterThan(-.01);
    expect(slip).toBeLessThan(.03);
    expect(fastest).toBeLessThan(25);
  }, 120_000);
  it("both soles follow a slope with waves in it", () => {
    hill = 0.13; // with the waves up to 19 in 100
    for (const dir of [0.4, Math.PI]) {
      const r = people((t) => [t < 5 ? 1.4 : 0, dir, dir]);
      expect(r.most).toBeLessThan(0.03); expect(r.off / r.frames).toBeLessThan(0.01); expect(r.low).toBeGreaterThan(-0.03);
    }
    hill = 0;
  });
  it("up from one knee takes its time, and the hips never jump", () => {
    const P = new Float64Array(20); P[0] = 0.3; P[11] = 1.5; P[12] = 1.55; P[14] = 1.62;
    const r = people(() => [0, 0, 0], { seconds: 5, each: (h, cl, t) => { if (t < 2.5) cl.castPose(h, P, 0.35); else cl.castAct(h, "IDLE"); } });
    expect(r.rise).toBeLessThan(0.10); expect(r.rise).toBeGreaterThan(0.02);
  });
  it("nobody walks in step with his neighbour, and one drags a leg", () => {
    const P = new Float64Array(20), flat = { under: () => 0 }, go = (q, v) => { for (let i = 0; i < 600; i++) { q.clock(0, i / 60 * v, 0, 1, 1 / 60); q.home(P, 11, 12, 13, 14, 17, 15); q.solve(0, 0.9, flat); } };
    const g = [0.1, 0.35, 0.8].map((s) => new Gait(s));
    for (const q of g) go(q, 1.4);
    const rates = g.map((q) => q.cad);
    expect(Math.max(...rates) - Math.min(...rates)).toBeGreaterThan(0.02);
    for (const c of rates) { expect(c).toBeGreaterThan(1.7); expect(c).toBeLessThan(2.15); } // 102 to 129 steps a minute
    const lame = new Gait(0.5); lame.limp = 0.8; lame.bad = 0;
    go(lame, 0.8);
    expect(lame.DUTY[1]).toBeGreaterThan(lame.DUTY[0] + 0.05); // the good leg carries longer
  });
  it("keeps a walking responder in stride while the camera faces away", () => {
    const { cl, cc } = R, h = cl.castClaim("MARSHAL", 0, 5, 0, 0, { seed: 37, group: 1 });
    const a = cl._castOf(h), feet = new Feet(), camera = cc.camFwd.clone(), from = cc.camPos.clone();
    try {
      cc.camPos.set(0, 7, -22);
      cl.castWalk(h, 0, 8, 1.5);
      let worst = 0, hidden = 0;
      for (let i = 0; i < 330; i++) {
        cc.camFwd.set(0, 0, i >= 50 && i < 260 ? -1 : 1);
        cl.update(1 / 60, cc);
        if (!a.inView) hidden++;
        feet.look(F, a, ground, 1 / 60, e => {
          if (e.time > .06) worst = Math.max(worst, e.slide);
        });
      }
      expect(hidden).toBe(210);
      expect(a.z).toBeGreaterThan(7);
      expect(worst).toBeLessThan(.03);
    } finally {
      cl.castRelease(h, true);
      cc.camPos.copy(from); cc.camFwd.copy(camera);
    }
  });

  it.each([30, 60, 120])("keeps walking speed across short queued segments at %i Hz", hz => {
    const { cl } = R;
    const a = { x: 0, y: 5, z: 0, stand: -1, f_delay: 0, deck: 5, yOff: 0, path: new Float32Array(24) };
    cl._moveTo(a, 0, 5, 0.13, 2.25);
    for (const z of [0.28, 0.28, 0.29, 0.45, 0.61, 0.72, 0.86, 1.03]) cl._queue(a, 0, 5, z);
    for (let i = 1; i <= hz; i++) {
      cl._move(a, 1 / hz);
      expect(a.z).toBeCloseTo(Math.min(1.03, 2.25 * i / hz), 5);
    }
    expect(a.moving).toBe(false);
    expect(a.pathN).toBe(0);
  });

  it.each([30, 60, 120])("shifts weight before changing stance at %i Hz", hz => {
    const g = new Gait(.5), P = new Float64Array(20), flat = { under: () => 0 };
    let steps = 0, peak = 0;
    for (let frame = 0; frame < hz * 120; frame++) {
      const standing = g.U[0] < 0 && g.U[1] < 0, before = g.dx;
      g.clock(0, 0, 0, 1, 1 / hz);
      g.home(P, 11, 12, 13, 14, 17, 15);
      g.solve(0, .9, flat);
      peak = Math.max(peak, Math.abs(g.dx - before) * hz);
      if (standing && (g.U[0] >= 0 || g.U[1] >= 0)) {
        expect((g.U[0] >= 0 ? -1 : 1) * before).toBeGreaterThan(.015);
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(1);
    expect(peak).toBeLessThan(.35); // lateral speed, m/s
  });

  it("does not inherit a previous actor's knees or ankle corrections", () => {
    const gait = new Gait(0.3), P = new Float64Array(20), flat = { under: () => 0 };
    const pelvis = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.88, 0];
    const first = g => {
      g.clock(0, 0, 0, 1, 1 / 60);
      g.home(P, 11, 12, 13, 14, 17, 15);
      g.solve(0, 0.88, flat);
      g.legs(pelvis, 0, P, 11, 12, 13, 14, 17);
      return [...g.leg];
    };
    first(gait);
    gait.leg[3] = 2.2;
    gait.NEED.fill(0.5);
    gait.contacts.fill(1);
    gait.is(0.7);
    expect(gait.NEED[0]).toBe(0);
    expect(gait.contacts[4]).toBe(0);
    expect(first(gait)).toEqual(first(new Gait(0.7)));
  });

  it.each([-1, 1])("keeps the road boot planted while a cab step lifts the body on slope %i", dir => {
    const g = new Gait(.5), P = new Float64Array(20);
    g.held = g.free = true;
    g.contacts.set([.1, 3.1, 0, 0, 1, -.1, 3.4, 0, 0, 0]);
    for (let i = 0; i < 90; i++) {
      const lift = .12 * i / 90;
      // The terrain samples under a raised actor include the root offset.
      const ground = { under: (_, z) => 3.1 + lift + .15 * dir * z };
      g.clock(0, 0, 0, 1, 1 / 60);
      g.home(P, 11, 12, 13, 14, 17, 15);
      g.solve(3.1 + lift, .9, ground);
    }
    expect(g.Y[0]).toBeCloseTo(3.1, 6);
    expect(g.TILT[0]).toBeCloseTo(Math.atan(.15 * dir), 6);
  });

  it.each([-1, 1])("clears a sill on side %i without shifting the ankle", side => {
    const pose = new Float64Array(20);
    const hipX = 0.145 * side, x = hipX + side * 0.09;
    const pelvis = [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0.82, 0];
    const solve = sill => {
      const g = new Gait();
      g.s = 1;
      g.X.set([x + 0.09, x - 0.09]);
      g.W.fill(-side * 0.92);
      if (sill) { g.sill = 0; g.sillX = side; g.sillZ = 0; }
      g.legs(pelvis, 0, pose, 11, 12, 13, 14, 17);
      const i = side > 0 ? 1 : 0;
      const [yaw, spread, hip, knee] = g.leg.slice(6 * i, 6 * i + 4);
      expect(spread).toBeCloseTo(0);
      // The ankle is directly below the hip. Reconstruct both segments
      // from the angles delivered to the renderer.
      const shin = hip - knee;
      const kneeX = hipX + Math.sin(yaw) * 0.40 * Math.sin(hip);
      const reach = 0.40 * Math.sin(hip) + 0.36 * Math.sin(shin);
      const height = 0.77 - 0.40 * Math.cos(hip) - 0.36 * Math.cos(shin);
      expect(reach).toBeCloseTo(0, 5);
      expect(height).toBeCloseTo(0.097, 5);
      g.is(0.8);
      expect(g.sill).toBeNull();
      return side * kneeX;
    };
    expect(solve(false)).toBeLessThan(0.03);
    expect(solve(true)).toBeGreaterThanOrEqual(0.065);
  });

  it("makes no garbage of its own", () => {
    const g = new Gait(0.3), P = new Float64Array(20), flat = { under: () => 0 }, keep = Object.entries(g).filter(([, v]) => typeof v === "object").map(([k, v]) => [k, v]);
    for (let i = 0; i < 300; i++) { g.clock(0, i / 60, 0, 1, 1 / 60); g.home(P, 11, 12, 13, 14, 17, 15); g.solve(0, 0.9, flat); }
    for (const [k, v] of keep) expect(g[k], k).toBe(v);
  });
});

describe("what a body can do", () => {
  it("holds softly and never gives way", () => {
    expect(within(0.4, 0.5, 0.8)).toBe(0.4);
    let was = 0.5;
    for (let x = 0.5; x < 6; x += 0.1) { const y = within(x, 0.5, 0.8); expect(y).toBeLessThanOrEqual(0.8); expect(y).toBeGreaterThanOrEqual(was); expect(within(-x, 0.5, 0.8)).toBe(-y); was = y; }
  });
  it("a doctor on one knee who is told to look at a head right above her does not break her neck", () => {
    const P = new Float64Array(20); P[0] = 0.3; P[3] = 0.3; P[11] = 1.5; P[12] = 1.55; P[14] = 1.62;
    let up = 0;
    const r = people(() => [0, 0, 0], { seconds: 3, each: (h, cl) => { const a = cl._actors[h & 255]; cl.castPose(h, P, 0.2); cl.castLook(h, 1, a.x + 0.1, a.y + 1.5, a.z + 0.35); up = Math.min(up, a.fin[3]); } });
    expect(r.joints).toEqual([]); expect(up).toBeGreaterThan(-0.86);
  });
  it("looks behind only as far as neck and back turn", () => {
    const r = people(() => [0, 0, 0], { seconds: 4, each: (h, cl, t) => { const a = cl._actors[h & 255]; cl.castLook(h, 1, a.x + (t % 2 < 1 ? 0.4 : -0.4), a.y + 1.6, a.z - 4); } });
    expect(r.joints).toEqual([]);
  });
});

describe("who waits", () => {
  it("has something to do, and no two beside each other the same", () => {
    const track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer), rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }), { rd } = rig;
    const WAITS = [-1, 0, 3, 14], spot = new Map(); let all = 0, idle = 0, long = 0, same = 0, near = 0, jobs = 0;
    measure(rig, 9, { kind: crashKind(9), every: 99, each(t, dt) {
      const there = rd.crew.filter((c) => c.phase === 3);
      for (const c of there) {
        const waits = WAITS.includes(c.task); all++; if (waits) idle++; if (c.task === 15) jobs++;
        const w = spot.get(c.h) ?? [c.px, c.pz, 0]; if (!waits || Math.hypot(w[0] - c.px, w[1] - c.pz) > 0.4) { w[0] = c.px; w[1] = c.pz; w[2] = 0; } else w[2] += dt; spot.set(c.h, w); long = Math.max(long, w[2]);
        for (const o of there) if (o.id > c.id && Math.hypot(o.px - c.px, o.pz - c.pz) < 3) { near++; if (o.act === "REST" && c.act === "REST" && rd.idle.book[o.id].rests === rd.idle.book[c.id].rests) same++; }
      }
    } });
    expect(all).toBeGreaterThan(5000); expect(jobs / all).toBeGreaterThan(0.08);
    expect(idle / all).toBeLessThan(0.30); expect(long).toBeLessThan(45);
    expect(same).toBeLessThan(near * 0.03 + 1);
  }, 120_000);
});
