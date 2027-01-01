import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";

const { PHONE, PHONE_LOW } = CROWD_LIFE_LIMITS.acts;
const SELFIE = 6; // Internal to this vignette.

function phones(hz, speed, rail = false, seed = rail ? 921 : 137) {
  const layout = { sampleGroundHeight: () => 0, worldColliders: [] };
  const userData = { layout, sampleGroundHeight: layout.sampleGroundHeight };
  if (rail) userData.crowdStands = [{ base: [0, -.49, .36], right: [1, 0, 0], fwdOut: [0, 0, -1],
    L: 28, tiers: 4, stepD: 1.06, stepH: .49, emptySeats: [{ frontX: 0, frontHalf: 3.5 }] }];
  else userData.raceDaySites = { fanZones: [{ pos: [0, 0, 0], right: [1, 0, 0], fwdOut: [0, 0, -1] }] };
  const cl = new CrowdLife({ scene: new THREE.Scene(), ambience: { userData }, layout, THREE, effects: {}, seed });
  cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = 1e8;
  cl._figWait = 1e6;
  const ctx = { carPos: new THREE.Vector3(), carSpeed: Math.abs(speed), camPos: new THREE.Vector3(0, 3, -6), camFwd: new THREE.Vector3(0, 0, 1) };
  expect(cl.triggerVignette("phones", { x: 0, y: 0, z: 0 })).toBe(true);
  const v = cl._vigs.find(v => v.active);
  if (rail) v.f[1] = 0; // Ensure the person against the glass takes a selfie.
  else expect(v.f[1]).toBe(1);
  function step(i) {
    ctx.carPos.set(v.x + speed * (i / hz - 4.5), 0, v.z + 16);
    cl.update(1 / hz, ctx);
  }
  return { cl, ctx, step, film: cl._actors[v.a[0]], selfie: cl._actors[v.a[v.f[1]]] };
}

// Read the drawn handset and the nominal eye centre in the final head
// frame. Negative Z is the blue screen and positive Z faces the scene.
function sample(cl, a) {
  const prop = cl._props[a.propR], f = a.fr;
  const m = new THREE.Matrix4().fromArray(cl._propArr[prop.kind], prop.idx * 16);
  const p = new THREE.Vector3().setFromMatrixPosition(m);
  const axis = i => f[i + 9] + .20 * f[i + 3] + .095 * f[i + 6];
  const eye = new THREE.Vector3(axis(36), axis(37), axis(38));
  const face = new THREE.Vector3().fromArray(f, 42).normalize();
  const aim = new THREE.Vector3(0, 0, 1).transformDirection(m);
  const sight = p.clone().sub(eye);
  return { p, aim, m, face, sight, miss: Math.max(sight.angleTo(aim), sight.angleTo(face)) };
}

describe("Spectators taking photos and filming a pass", () => {
  it("retains the phone grip through a delayed warning at the rail", () => {
    const { cl, step, film } = phones(60, 35, true);
    for (let i = 0; i < 300; ++i) step(i);
    const before = sample(cl, film);
    cl._scare(film, film.x + 3, film.y + 1, film.z + 2, 3, .2);
    step(300);
    expect(film.panicStage).toBeGreaterThan(0);
    const next = sample(cl, film);
    expect(next.p.distanceTo(before.p)).toBeLessThan(.055);
    expect(next.aim.angleTo(before.aim)).toBeLessThan(.28);
    cl.dispose();
  });

  it.each([false, true])("keeps the grip when the shot ends, rail %s", rail => {
    const { cl, step, film } = phones(60, 35, rail);
    const slot = film.propR;
    let last, dismissed = false;
    // Let the original scene clock run to dismissal. A lowered handset
    // remains attached during the pause before the first step.
    for (let i = 0; i < 31 * 60; ++i) {
      step(i);
      if (film.vig < 0) {
        expect(film.active).toBe(true);
        expect(film.act).toBe(PHONE_LOW);
        expect(film.propR).toBe(slot);
        const now = sample(cl, film);
        expect(last.p.distanceTo(now.p)).toBeLessThan(.014);
        expect(last.aim.angleTo(now.aim)).toBeLessThan(.06);
        dismissed = true;
        break;
      }
      last = sample(cl, film);
    }
    expect(dismissed).toBe(true);
    cl.dispose();
  });

  it.each([[24, 35], [60, 35], [120, -48]])("frames both shots and lowers them at %i Hz", (hz, speed) => {
    const { cl, ctx, step, film, selfie } = phones(hz, speed);
    let last, yaw, turns = 0, travel = 0, framing = 0, screen = 0, aim = 0;
    let held = 0, filming = 0, visible = 0, lowered = 0;
    for (let i = 0; i < 9 * hz; i++) {
      const t = i / hz;
      step(i);
      const s = sample(cl, selfie);
      if (t > 1) {
        turns = Math.max(turns, Math.abs(Math.atan2(Math.sin(selfie.yaw - yaw), Math.cos(selfie.yaw - yaw))) * hz);
        travel = Math.max(travel, last.distanceTo(s.p) * hz / selfie.scale);
      }
      if (selfie.act === SELFIE && selfie.actT > .6) {
        held++;
        framing = Math.max(framing, s.miss);
        if (s.sight.y > 0 && selfie.gazeCar && selfie.gazeT > 0) visible++;
      }
      if ((film.react || film.act) === PHONE && t > 3.85 && t < 4.8) {
        const shot = sample(cl, film);
        const target = ctx.carPos.clone().sub(shot.p);
        target.y += .6;
        filming++;
        screen = Math.max(screen, shot.miss);
        aim = Math.max(aim, shot.aim.angleTo(target));
      }
      if (t > 8.5 && selfie.act === PHONE_LOW && s.sight.y < -.2 * selfie.scale && s.miss < .30) lowered++;
      last = s.p;
      yaw = selfie.yaw;
    }
    cl.dispose();
    expect(held).toBeGreaterThan(hz);
    expect(visible).toBeGreaterThan(hz / 2);
    expect(filming).toBeGreaterThan(.6 * hz);
    expect(framing).toBeLessThan(.20);
    expect(screen).toBeLessThan(.24);
    expect(aim).toBeLessThan(.31);
    expect(turns).toBeLessThan(3.1);
    expect(travel).toBeLessThan(4.1);
    expect(lowered).toBeGreaterThan(.4 * hz);
  });

  it("turns beside the front pane without snapping the phone through it", () => {
    const { cl, step, selfie } = phones(120, -48, true);
    const prop = cl._props[selfie.propR], points = cl._propMesh[prop.kind].geometry.attributes.position;
    const corner = new THREE.Vector3();
    let last, peak = 0, clearance = Infinity, held = 0;
    for (let i = 0; i < 9 * 120; i++) {
      step(i);
      const { p, m } = sample(cl, selfie);
      if (selfie.act === SELFIE) held++;
      if (i > 120) peak = Math.max(peak, 120 * last.distanceTo(p) / selfie.scale);
      for (let j = 0; j < points.count; j++) {
        corner.fromBufferAttribute(points, j).applyMatrix4(m);
        if (corner.y - selfie.y < 1.07) clearance = Math.min(clearance, .5 - corner.z);
      }
      last = p;
    }
    expect(selfie.stand).toBe(0);
    cl.dispose();
    expect(held).toBeGreaterThan(120);
    expect(peak).toBeLessThan(4.1);
    expect(clearance).toBeGreaterThan(0);
    expect(clearance).toBeLessThan(.5);
  });

  it.each([false, true])("holds both phones between thumb and fingertips through the lift and return (close skin %s)", close => {
    const { cl, step, film, selfie } = phones(60, 35);
    const y = new THREE.Vector3(0, 1, 0), z = new THREE.Vector3(0, 0, 1);
    let drift = 0, gap = 0, inside = 0, flexion = 0;
    for (const a of [film, selfie]) a.scale = 1;
    const pins = new Map();
    for (let i = 0; i < 540; i++) {
      // Simulate adoption by the detailed adult rig. The headless renderer
      // otherwise clears skinBody on each update.
      if (close) film.skinBody = selfie.skinBody = 0;
      step(i);
      for (const a of [film, selfie]) {
        const f = a.fr, inverse = sample(cl, a).m.invert(), j = a.mi * 8 + 4;
        const palm = cl._palm.array, roll = close ? a.cupWrist[2] : palm[j];
        const bend = close ? a.cupWrist[3] : -palm[j + 1];
        flexion = Math.max(flexion, Math.abs(bend));
        const toPhone = p => {
          p.applyAxisAngle(z, bend).applyAxisAngle(y, roll);
          p.y += close ? .049 : .054;
          const axis = k => f[k + 9] + p.x * f[k] + p.y * f[k + 3] + p.z * f[k + 6];
          return new THREE.Vector3(axis(60), axis(61), axis(62)).applyMatrix4(inverse);
        };
        // Two bind-space skin samples per hand. people-near vertices
        // 335 and 251 use the sine-weighted knuckle bend and cuff fit.
        const near = (px, py, pz, weight) => {
          const s = weight * Math.sin(a.rightHand[2]);
          const p = new THREE.Vector3(px - .018, py + .317, pz).applyAxisAngle(z, Math.asin(s));
          return toPhone(p.add(new THREE.Vector3(.008, -.076, 0)));
        };
        const thumb = close ? near(.05220, -.35829, .02401, .61067) : toPhone(
          new THREE.Vector3(0, -.05454, .03495).applyAxisAngle(z, -palm[j + 3] - 1)
            .add(new THREE.Vector3(.014, -.030, 0)));
        const curl = 1.04 * palm[j + 2];
        const tip = close ? near(.04745, -.41445, .00914, .99596) : toPhone(
          new THREE.Vector3(.00380, -.036, -.00866).applyAxisAngle(z, .67 * curl)
            .addScaledVector(y, -.036).applyAxisAngle(z, .78 * curl).addScaledVector(y, -.078));
        if (!pins.has(a)) pins.set(a, [thumb, tip]);
        const [prevThumb, prevTip] = pins.get(a);
        drift = Math.max(drift, prevThumb.distanceTo(thumb), prevTip.distanceTo(tip));
        // The thumb wraps over the left case edge. The fingertip stays
        // on the back, inside the outline and clear of the case volume.
        gap = Math.max(gap, Math.abs(thumb.x + .036), Math.abs(thumb.z + .004),
          Math.abs(tip.z - .0045), Math.abs(tip.x) - .026, Math.abs(tip.y) - .06);
        inside = Math.max(inside, .0045 - tip.z, Math.min(thumb.x + .036, thumb.z + .0045));
      }
    }
    cl.dispose();
    expect(drift).toBeLessThan(.0002);
    expect(gap).toBeLessThan(.005);
    expect(inside).toBeLessThan(.0002);
    expect(flexion).toBeLessThan(.58);
  });

  it("starts a dropped phone at the last held position and angle", () => {
    const { cl, step, selfie } = phones(60, 35);
    for (let i = 0; i < 300; i++) step(i);
    const held = sample(cl, selfie).m, p = cl._props[selfie.propR], free = new Float32Array(16);
    cl._releaseProp(p.gi, 2, 0, 0, 0);
    cl._writeFree(p, free, 0);
    cl.dispose();
    for (let i = 0; i < 16; i++) expect(free[i]).toBeCloseTo(held.elements[i], 5);
  });

  it("builds the return turn from a steady pan without a one-frame snap at the rail", () => {
    const hz = 120, { cl, step } = phones(hz, -48, true, 312);
    const v = cl._vigs.find(v => v.active), a = cl._actors[v.a[1]];
    let last, previous, peak = 0, speed = 0;
    for (let i = 0; i < 7 * hz; i++) {
      step(i);
      const p = sample(cl, a).p;
      if (last) {
        const velocity = p.clone().sub(last).multiplyScalar(hz / a.scale);
        if (i > 6 * hz) {
          speed = Math.max(speed, velocity.length());
          peak = Math.max(peak, velocity.distanceTo(previous) * hz);
        }
        previous = velocity;
      }
      last = p;
    }
    cl.dispose();
    expect(speed).toBeGreaterThan(1);
    expect(peak).toBeLessThan(80);
  });

  it("still turns away from the screen for a scheduled incident", () => {
    const { cl, step, selfie: a } = phones(60, 35);
    for (let i = 0; i < 300; i++) step(i);
    expect(a.act).toBe(SELFIE);
    const angle = a.yaw + .92;
    a.gazeCar = null; a.gazeT = 1; a.gazeWait = 0;
    a.gazeX = a.x + 16 * Math.sin(angle);
    a.gazeY = 1.5;
    a.gazeZ = a.z + 16 * Math.cos(angle);
    for (let i = 300; i < 336; i++) step(i);
    const { face } = sample(cl, a);
    cl.dispose();
    expect(face.angleTo(new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle)))).toBeLessThan(.2);
  });
});
