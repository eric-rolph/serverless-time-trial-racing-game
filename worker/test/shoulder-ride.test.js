import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";

function family(seed) {
  const layout = { sampleGroundHeight: () => 0, worldColliders: [] };
  const zone = { pos: [0, 0, -1.6], right: [1, 0, 0], fwdOut: [0, 0, -1] };
  const userData = { layout, sampleGroundHeight: layout.sampleGroundHeight, raceDaySites: { fanZones: [zone] } };
  const cl = new CrowdLife({ scene: new THREE.Scene(), ambience: { userData }, layout, THREE, seed, effects: {} });
  cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = cl._figWait = 1e6;
  const pool = new Set(cl._actors.flatMap(a => Object.values(a).filter(x => x && typeof x === "object")));
  expect(cl.triggerVignette("shoulders", new THREE.Vector3())).toBe(true);
  const kid = cl._actors.find(a => a.active && a.attachTo >= 0);
  const parent = cl._actors[kid.attachTo];
  const ctx = { carPos: new THREE.Vector3(0, 0, 16), carSpeed: 35,
    camPos: new THREE.Vector3(0, 3, -6), camFwd: new THREE.Vector3(0, 0, 1), paused: false };
  function step(frame, hz) {
    ctx.carPos.x = parent.x + (frame / hz - 4) * ctx.carSpeed;
    cl.update(1 / hz, ctx);
  }
  return { cl, parent, kid, step, pool };
}

const origin = (a, frame) => new THREE.Vector3().fromArray(a.fr, frame + 9);
const bone = (cl, part, slot) => new THREE.Matrix4().fromArray(cl._bodyArr[part], 16 * slot);

// Transform the simple rig's actual finger vertices around the two hinges,
// wrist and forearm. Measure against the child's tapered trouser leg.
function grip(cl, parent, kid, side) {
  const slot = 2 * parent.mi + side, sign = side ? -1 : 1;
  const [roll, bend, curl] = cl._palm.array.subarray(4 * slot, 4 * slot + 3);
  const toShin = bone(cl, 7, 2 * kid.mi + side).invert().multiply(bone(cl, 5, slot));
  const { position, aAux } = cl._body[5].geometry.attributes;
  const p = new THREE.Vector3(), z = new THREE.Vector3(0, 0, 1), y = new THREE.Vector3(0, 1, 0);
  function flex(pivot, angle) {
    p.y += pivot;
    p.applyAxisAngle(z, angle);
    p.y -= pivot;
  }
  let gap = Infinity;
  for (let i = 0; i < position.count; i++) {
    if (aAux.getZ(i) <= 0) continue;
    p.fromBufferAttribute(position, i);
    const angle = -sign * curl * aAux.getZ(i);
    if (p.y < -.35) flex(.35, .67 * angle);
    flex(.314, .78 * angle);
    flex(.236, sign * bend);
    p.applyAxisAngle(y, -sign * roll).applyMatrix4(toShin);
    const t = THREE.MathUtils.clamp((-p.y - .2) / .13, 0, 1);
    const rx = .051 - .007 * t, rz = .054 - .008 * t;
    const surface = rx * (Math.hypot(p.x / rx, (p.z + .007 * (1 - t)) / rz) - 1);
    gap = Math.min(gap, Math.max(surface, p.y + .1, -.34 - p.y));
  }
  return gap * kid.scale;
}

describe("Shoulder rides at the circuit", () => {
  // Natural spawn sizes cover both ends of the child to adult scale ratio.
  it.each([[208, 30], [137, 60], [185, 120]])("keeps both grips and a stable seat through the pass, seed %i at %i Hz", (seed, hz) => {
    const { cl, kid, parent, step } = family(seed);
    let seat, left, right, act, onset = 0, drift = 0, gap = 0, reach = 0, yaw = 0;
    const switches = [];
    for (let frame = 0; frame < 8 * hz; frame++) {
      step(frame, hz);
      const chest = bone(cl, 1, parent.mi).invert();
      const hip = origin(kid, 12).applyMatrix4(chest);
      const l = origin(kid, 48).applyMatrix4(chest), r = origin(kid, 60).applyMatrix4(chest);
      if (!frame) seat = hip.clone();
      if (frame && act !== kid.act) {
        switches.push(frame / hz);
        onset = Math.max(onset, left.distanceTo(l), right.distanceTo(r));
      }
      act = kid.act;
      left = l; right = r;
      drift = Math.max(drift, seat.distanceTo(hip));
      reach = Math.max(reach, Math.min(l.y, r.y) - hip.y);
      yaw = Math.max(yaw, Math.abs(parent.fin[2]));
      if (frame % Math.round(hz / 4) === 0) {
        for (const side of [0, 1]) {
          gap = Math.max(gap, Math.abs(grip(cl, parent, kid, side)));
          const knee = new THREE.Vector3().setFromMatrixPosition(bone(cl, 7, 2 * kid.mi + side)).applyMatrix4(chest);
          expect((side ? -1 : 1) * knee.x).toBeGreaterThan(.15);
          expect(Math.abs(knee.y - hip.y)).toBeLessThan(.04);
        }
      }
    }
    expect(switches).toHaveLength(2);
    expect(switches[0]).toBeCloseTo(2.35, 1);
    expect(switches[1]).toBeCloseTo(5.66, 1);
    expect(reach).toBeGreaterThan(.48);
    expect(yaw).toBeGreaterThan(.35);
    expect(drift).toBeLessThan(.001);
    expect(gap).toBeLessThan(.009);
    expect(onset).toBeLessThan(1.1 / hz);
    expect(kid.tread.leg[12]).toBe(0);
    cl.dispose();
  });

  it.each([[208, 30, 2], [137, 60, 4], [185, 120, 6]])("releases into the original landing, seed %i at %i Hz", (seed, hz, at) => {
    const { cl, parent, kid, step } = family(seed);
    for (let i = 0; i < at * hz; i++) step(i, hz);
    let hip = origin(kid, 12), speed = 0;
    cl.notify("crash", { pos: new THREE.Vector3(parent.x + 6, parent.y, parent.z), severity: .9, nearStand: true });
    for (let i = 0; i < hz / 2; i++) {
      step(at * hz + i, hz);
      const next = origin(kid, 12);
      const travel = next.distanceTo(hip);
      if (!i) expect(travel).toBeLessThan(2.5 / hz);
      speed = Math.max(speed, hz * travel);
      hip = next;
    }
    expect(speed).toBeLessThan(9);
    expect(kid.attachTo).toBe(-1);
    expect(kid.tread.on).toBe(true);
    expect(kid.lift).toBe(0);
    expect(hip.y).toBeLessThan(.7);
    expect(Math.hypot(kid.x - parent.x, kid.z - parent.z)).toBeLessThan(1.5);
    cl.dispose();
  });

  it("uses the same pooled records at the seat, on the way down and after landing", () => {
    const { cl, parent, kid, step, pool } = family(137);
    for (let frame = 0; frame < 120; frame++) step(frame, 60);
    expect(parent.ride).toBeTruthy();
    expect(pool.has(parent.ride)).toBe(true);
    cl.notify("crash", { pos: new THREE.Vector3(parent.x + 6, parent.y, parent.z), severity: .9, nearStand: true });
    step(120, 60);
    expect(kid.setDown).toBeTruthy();
    expect(pool.has(kid.setDown)).toBe(true);
    expect(parent.ride).toBeNull();
    for (let frame = 121; frame < 156; frame++) step(frame, 60);
    expect(kid.setDown).toBeNull();
    cl.dispose();
  });
});
