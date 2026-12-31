import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { HANDS, bones } from "../public/js/crew-figures.js";
import { LAMP_TIME, vehicleGeometry, vehicleSpec } from "../public/js/rescue-models.js";
import { LAMPS, RescueLights } from "../public/js/rescue-lights.js";
import { RescueRiders, SEATED } from "../public/js/rescue-riders.js";

const KINDS = Object.keys(SEATED), HEAD = 4 * 12, HAND = (s) => (5 + s * 13) * 12 + 48, ANKLE = (s) => (13 + s * 13) * 12 + 48;

/** Middle of every drawn triangle that is left when the stand-ins are hidden. */
function drawn(kind) {
  const g = vehicleGeometry(kind, { skinned: true }), p = g.attributes.position, code = g.attributes.aFleet, ix = g.index?.array, n = ix ? ix.length : p.count, out = [];
  for (let t = 0; t < n; t += 3) {
    const q = [0, 1, 2].map((k) => (ix ? ix[t + k] : t + k));
    if (code.getY(q[0]) !== 2) out.push([p.getX(q[0]) + p.getX(q[1]) + p.getX(q[2]), p.getY(q[0]) + p.getY(q[1]) + p.getY(q[2]), p.getZ(q[0]) + p.getZ(q[1]) + p.getZ(q[2])].map((v) => v / 3));
  }
  return out;
}
function vehicle(kind, index = 0) {
  return { kind, index, spec: vehicleSpec(kind), body: new THREE.Matrix4(), mesh: { visible: true }, x: 0, y: 0, z: 0, yaw: 0, v: 8, a: 0, yawRate: 0, steer: 0, fade: 0,
    lamps: new THREE.Vector4(1, 0, 0, 0), beacon: new THREE.Vector4(1, 0, 0, 0) };
}
function crowd(rows = 4) {
  const F = { ready: true, rows: Array.from({ length: rows }, () => ({ used: false, head: 0, body: 0, hat: 0, fade: 0 })), boneTex: {}, mesh: { visible: false }, posed: [],
    wear() { const i = this.rows.findIndex((r) => !r.used); if (i >= 0) this.rows[i].used = true; return i; }, drop(i) { this.rows[i].used = false; }, pose(i) { this.posed.push(i); } };
  const a = { fig: -1 };
  return { figures: F, a, _castOf: (h) => (h === 7 ? a : null), _simple() {} };
}

describe("the crew on the front seats", () => {
  it.each(KINDS)("%s: hands on the wheel, feet on the floor, heads under the roof", (kind) => {
    const D = vehicleSpec(kind).entry, d = D.doors[0], T = drawn(kind), f = new Float64Array(12 * 31);
    for (const s of [0, 1]) {
      f.fill(0); f[0] = f[4] = f[8] = 1; f[9] = s ? -d.hip[0] : d.hip[0]; f[10] = d.hip[1]; f[11] = d.hip[2];
      const h = s ? HANDS.LOOSE : HANDS.GRIP;
      bones(f, SEATED[kind][s], h, h, [0, d.floor.y, 0], [0, 1, 0], null);
      for (const side of [0, 1]) {
        const a = ANKLE(side) + 9, b = HAND(side), palm = [0, 1, 2].map((k) => f[b + 9 + k] - f[b + 3 + k] * 0.075);
        expect(f[a + 1] - d.floor.y, "ankle over the floor").toBeGreaterThan(0.07);
        expect(f[a + 1] - d.floor.y, "ankle over the floor").toBeLessThan(0.14);
        expect(f[a + 2]).toBeLessThan(vehicleSpec(kind).L / 2);
        if (!s) expect(Math.min(...T.map((t) => Math.hypot(t[0] - palm[0], t[1] - palm[1], t[2] - palm[2]))), "palm to the rim").toBeLessThan(0.055);
      }
      expect(f[HEAD + 10] + 0.23, "top of the cap").toBeLessThan(D.ceiling);
    }
  });

  it.each(KINDS)("%s: they sit the same way in the hills as at the sea, also once it has stopped", (kind) => {
    const sit = (y) => { const C = crowd(), R = new RescueRiders(C, 1), v = vehicle(kind), got = []; C.figures.pose = (i, f, a, b, P) => got.push(...P); v.v = 0; v.y = y; v.body.makeTranslation(0, y, 0); for (let k = 0; k < 40; k++) { got.length = 0; R.update(v, true, true, "MEDIC", 0.3, new THREE.Vector3(5, y, 5), 1, 1 / 30); } return got; };
    const low = sit(0), high = sit(37); expect(low.length).toBe(40); high.forEach((q, k) => expect(q).toBeCloseTo(low[k], 5));
  });

  it("comes with the camera, goes with it, and gives its places to nobody when all bodies are taken", () => {
    const cast = crowd(3), R = new RescueRiders(cast, 2), cam = new THREE.Vector3(0, 2, 12), v = vehicle("firePickup"), w = vehicle("ambulance", 1);
    expect(R.update(v, true, false, "FIRE", 0.3, cam, 1, 1 / 60)).toBe(true);
    expect(cast.figures.posed).toEqual([0, 1]);
    expect(R.update(w, true, false, "MEDIC", 0.6, cam, 1, 1 / 60)).toBe(false);
    expect(cast.figures.rows.map((r) => r.used)).toEqual([true, true, false]);
    cam.z = 48; expect(R.update(v, true, false, "FIRE", 0.3, cam, 1, 1 / 60)).toBe(true);
    cam.z = 60; expect(R.update(v, true, false, "FIRE", 0.3, cam, 1, 1 / 60)).toBe(false);
    expect(cast.figures.rows.some((r) => r.used)).toBe(false);
  });

  it("whoever gets out is the one who sat there, and back again", () => {
    const cast = crowd(), R = new RescueRiders(cast, 1), v = vehicle("firePickup"), cam = new THREE.Vector3(0, 2, 8);
    R.update(v, true, false, "FIRE", 0.3, cam, 1, 1 / 60);
    R.give(v, 1, 7); expect(cast.a.fig).toBe(1); expect([...R.rows]).toEqual([0, -1]);
    R.update(v, false, true, "FIRE", 0.3, cam, 1, 1 / 60); expect(cast.figures.rows[1].used).toBe(true); expect(cast.figures.rows[0].used).toBe(false);
    R.take(v, 1, 7); expect(cast.a.fig).toBe(-1); expect([...R.rows]).toEqual([-1, 1]);
    R.clear(); expect(cast.figures.rows.some((r) => r.used)).toBe(false);
  });
});

describe("light of the vehicles", () => {
  it("every glow sits at a drawn lamp", () => {
    expect(LAMP_TIME).toBeTruthy();
    for (const kind of Object.keys(LAMPS)) {
      const g = vehicleGeometry(kind, { skinned: true }), p = g.attributes.position, S = g.attributes.aSurf, at = [[], []];
      for (let i = 0; i < p.count; i++) { const l = Math.round(S.getZ(i) * (S.normalized ? 255 : 1)); if (l === 1) at[0].push(i); else if (l >= 10) at[1].push(i); }
      const near = (list, q) => Math.min(...list.map((i) => Math.hypot(p.getX(i) - q[0], p.getY(i) - q[1], p.getZ(i) - q[2])));
      expect(near(at[0], LAMPS[kind].head), kind).toBeLessThan(0.22);
      for (const L of LAMPS[kind].lamps) expect(near(at[1], L), `${kind} ${L}`).toBeLessThan(0.17);
    }
  });

  it("a lamp behind its own vehicle does not shine through it, and fades within a tenth of a second or so", () => {
    const L = new RescueLights(THREE), v = vehicle("ambulance"), cam = new THREE.Vector3(0, 1.4, 14), fwd = new THREE.Vector3(0, 0, -1);
    v.lamps.x = 0; const count = (z, frames) => { cam.z = z; fwd.z = -Math.sign(z); let most = 0; for (let k = 0; k < frames; k++) { L.begin(cam, fwd, 1, k / 60, 1 / 60); L.add(v, () => 0); L.end(); most = Math.max(most, L.glows.count); } return most; };
    const front = count(14, 90); expect(front).toBeGreaterThan(1);
    count(-14, 30); const seen = new Set(); for (let k = 0; k < 90; k++) { L.begin(cam, fwd, 1, k / 60, 1 / 60); L.add(v, () => 0); L.end(); const m = new THREE.Matrix4(); for (let i = 0; i < L.glows.count; i++) { L.glows.getMatrixAt(i, m); seen.add(Math.sign(m.elements[14] + 2)); } }
    expect([...seen]).toEqual([-1]); // only the lamps of the rear edge
    L.dispose();
  });

  it("lights the road only at night, and the light follows the ground", () => {
    const L = new RescueLights(THREE), v = vehicle("rescueTruck"), cam = new THREE.Vector3(5, 2, 9), fwd = new THREE.Vector3(-0.5, 0, -0.8).normalize();
    const run = (night, ground) => { L.begin(cam, fwd, night, 0.02, 1 / 60); L.add(v, ground); L.end(); return L.pools.visible; };
    expect(run(0, () => 0)).toBe(false);
    const hill = (x, z) => 0.05 * x + 0.3 * Math.sin(z * 0.4); expect(run(1, hill)).toBe(true); run(1, hill); // coarse while it moves, fine once it stands
    const p = L.pools.geometry.attributes.position, at = L.pools.geometry.attributes.aAt; let n = 0, off = 0;
    for (let i = 0; i < p.count; i++) if (Math.floor(at.getZ(i) / 2) === v.index) { n++; off = Math.max(off, Math.abs(p.getY(i) - 0.02 - hill(p.getX(i), p.getZ(i)))); }
    expect(n).toBe(176); expect(off).toBeLessThan(0.02);
    expect(L.pools.material.fragmentShader).toContain("smoothstep( 1.4, 3.4, abs( vAt.x ) )"); // dark at the rim of the net, so no edge can be seen
    L.dispose();
  });
});
