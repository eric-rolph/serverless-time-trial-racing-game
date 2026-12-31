import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { ChaseDrone, LIMITS, pickSubject } from "../public/js/chase-drone.js";
import { parseTrack } from "../public/js/track.js";

const track = (id) => parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${id}/track.bin`, import.meta.url))).buffer);

/** Cars that drive the middle of the road, `gaps` metres behind one another, slower in bends. */
function field(t, drone, gaps, player = -1) {
  const kappa = (s) => { const a = drone._road(s, {}), b = drone._road(s + 12, {}); return Math.abs(a.tx * b.tz - a.tz * b.tx) / 12; };
  let lead = 300, v = 55;
  const rows = gaps.map((g, i) => ({ total: lead - g, s: 0, lateral: 0, speed: v, out: false, player: i === player, at: new THREE.Vector3() }));
  return { rows, step(dt) {
    let want = 88; for (let d = 0; d < 130; d += 13) want = Math.min(want, Math.sqrt(26 / Math.max(kappa(lead + d), 3e-3)) + 0.19 * d);
    v += Math.max(-38 * dt, Math.min(11 * dt, want - v)); lead += v * dt;
    rows.forEach((r, i) => { r.total = lead - gaps[i]; r.s = ((r.total % drone.length) + drone.length) % drone.length; r.speed = v; const q = drone._road(r.s, {}); r.at.set(q.x, q.y + 0.4, q.z); });
  } };
}

describe("a drone that chases the cars", () => {
  for (const id of ["gp", "club", "rot-916939"]) it(`flies within what such a machine can do, clear of road, cars and start bridge on ${id}`, () => {
    const t = track(id), d = new ChaseDrone(t, 7), f = field(t, d, [0, 14, 60, 62], 3), dt = 1 / 60;
    let flights = 0, was = "away", low = 99, near = 99, fast = 0, pull = 0, high = 0, far = 0, jump = 0, inAir = 0, away = 0;
    const last = new THREE.Vector3(), v = new THREE.Vector3();
    for (let i = 0; i < 60 * 420; i++) {
      f.step(dt); d.update(dt, f.rows, { on: true, calm: true });
      if (d.state !== was) { if (d.state === "join") flights++; was = d.state; last.copy(d.p); v.copy(d.v); if (d.state === "join") continue; }
      if (!d.flying) { away += dt; continue; }
      inAir += dt; jump = Math.max(jump, last.distanceTo(d.p) / dt); pull = Math.max(pull, v.distanceTo(d.v) / dt); last.copy(d.p); v.copy(d.v); fast = Math.max(fast, d.v.length());
      let road = null, best = 1e9; for (let k = 0; k < t.S; k += 1) { const c = t.center[k], q = (c[0] - d.p.x) ** 2 + (c[2] - d.p.z) ** 2; if (q < best) { best = q; road = c; } }
      if (d.state !== "leave") { low = Math.min(low, d.p.y - road[1]); for (const r of f.rows) near = Math.min(near, r.at.distanceTo(d.p)); }
      if (d.state === "chase" && d.t > 6) far = Math.max(far, d.p.distanceTo(f.rows[d.subject].at));
      const bridge = Math.abs((d.p.x - t.center[0][0]) * t.tangent[0][0] + (d.p.z - t.center[0][2]) * t.tangent[0][2]);
      if (d.state !== "leave" && bridge < 3 && Math.hypot(d.p.x - t.center[0][0], d.p.z - t.center[0][2]) < 14) high = Math.max(high, d.p.y - t.center[0][1]);
    }
    if (process.env.SHOW) console.log(id, { flights, air: inAir / (inAir + away), low, near, high, fast, pull, far, jump });
    expect(flights).toBeGreaterThan(2); // seen now and then
    expect(flights).toBeLessThan(9);
    expect(inAir / (inAir + away)).toBeLessThan(0.45);
    expect(low).toBeGreaterThan(1.9);
    expect(near).toBeGreaterThan(2);
    expect(high).toBeLessThan(4.2);
    expect(fast).toBeLessThanOrEqual(LIMITS.speed + 1e-6);
    expect(jump).toBeLessThan(LIMITS.speed + 3);
    expect(pull).toBeLessThan(LIMITS.pull + 2 * 9.81 + 36);
    expect(far).toBeLessThan(45); // it keeps up
  }, 40000);

  it("takes the fight before the leader, the leader when nobody fights, and nobody who is out", () => {
    const car = (total, more) => ({ total, speed: 60, out: false, player: false, ...more }), calm = () => 0.5;
    expect(pickSubject([car(900), car(500), car(480), car(100)], calm)).toBe(2);
    expect(pickSubject([car(900), car(500), car(300)], calm)).toBe(0);
    expect(pickSubject([car(900, { out: true }), car(500), car(300)], calm)).toBe(1);
    expect(pickSubject([car(900), car(885), car(500), car(480, { player: true })], () => 0.1)).toBe(3); // a fight the player is in
    expect(pickSubject([car(900, { speed: 3 })], calm)).toBe(-1);
  });

  it("stays away from accidents and safety cars and is gone when the race is over", () => {
    const t = track("gp"), d = new ChaseDrone(t, 3), f = field(t, d, [0, 12]);
    for (let i = 0; i < 60 * 90 && d.state !== "chase"; i++) { f.step(1 / 60); d.update(1 / 60, f.rows, { on: true, calm: true }); }
    expect(d.state).toBe("chase");
    for (let i = 0; i < 60 * 7; i++) { f.step(1 / 60); d.update(1 / 60, f.rows, { on: true, calm: false }); }
    expect(d.flying || d.mesh.visible || d.emitter.active).toBe(false);
    for (let i = 0; i < 60 * 200; i++) { f.step(1 / 60); d.update(1 / 60, f.rows, { on: true, calm: false }); }
    expect(d.flying).toBe(false);
    d.update(1 / 60, f.rows, { on: false, calm: true });
    expect(d.mesh.visible).toBe(false);
  });
});
