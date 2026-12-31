import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";

function photographer(rail = false) {
  const layout = { sampleGroundHeight: () => 0, worldColliders: [] };
  const userData = { layout, sampleGroundHeight: layout.sampleGroundHeight };
  if (rail) userData.crowdStands = [{ base: [0, -.49, .36], right: [1, 0, 0], fwdOut: [0, 0, -1],
    L: 28, tiers: 4, stepD: 1.06, stepH: .49, emptySeats: [{ frontX: 0, frontHalf: 3.5 }] }];
  else userData.photoSites = [{ pos: [0, 0, 0], face: [0, 1] }];
  const cl = new CrowdLife({ scene: new THREE.Scene(), ambience: { userData }, layout, THREE, effects: {}, seed: 137 });
  cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = 1e8;
  cl._figWait = 1e6;
  const ctx = { carPos: new THREE.Vector3(0, 0, 16), carSpeed: 0, camPos: new THREE.Vector3(0, 3, -6), camFwd: new THREE.Vector3(0, 0, 1) };
  expect(cl.triggerVignette("photographer", { x: 0, y: 0, z: 0 })).toBe(true);
  const a = cl._actors.find(a => a.active && a.role === 6), v = cl._vigs[a.vig], prop = cl._props[v.p[0]];
  const camera = () => new THREE.Matrix4().fromArray(cl._propArr[prop.kind], prop.idx * 16);
  return { cl, ctx, a, v, prop, camera };
}

// Drawn frames, including the gait's final pelvis offset and ankle rotations.
function point(a, o, x, y, z) {
  const f = a.fr;
  const axis = i => f[i] * x + f[i + 3] * y + f[i + 6] * z + f[i + 9];
  return new THREE.Vector3(axis(o), axis(o + 1), axis(o + 2));
}

function palm(a, side, inverse) {
  const w = a.cupWrist, roll = w[2 * side], bend = w[2 * side + 1];
  // The straight palm centre is 49 mm past the cuff in people-near.
  const r = .049 * Math.sin(bend);
  return point(a, side ? 60 : 48, r * Math.cos(roll), .049 * (1 - Math.cos(bend)), -r * Math.sin(roll)).applyMatrix4(inverse);
}

describe("Trackside photography", () => {
  it.each([[30, .94, -1], [60, 1, 1], [120, 1.06, -1]])("keeps the hands, finder and kneeling stance together at %i Hz", (hz, scale, direction) => {
    const { cl, ctx, a, v, camera } = photographer();
    a.scale = scale;
    let last, foot, speed = 0, drift = 0, miss = 0, aim = 0, grips = 0, knee = 0;
    for (let i = 0; i < 9 * hz; i++) {
      const t = i / hz;
      v.k = t >= 3 && t < 6 ? 1 : 0; // exercise both stances in one pass
      ctx.carSpeed = t >= 1 && t < 7 ? 35 : 0;
      ctx.carPos.x = a.x + direction * (t - 4.5) * 35;
      cl.update(1 / hz, ctx);
      const m = camera(), p = new THREE.Vector3().setFromMatrixPosition(m), inverse = m.clone().invert();
      if (last) speed = Math.max(speed, last.distanceTo(p) * hz);
      last = p;
      const l = palm(a, 0, inverse), r = palm(a, 1, inverse);
      // One palm under the lens, one at the back corner of the body.
      grips = Math.max(grips, l.distanceTo(new THREE.Vector3(.012, -.104, .125)), r.distanceTo(new THREE.Vector3(-.112, .009, -.026)));
      if (t >= 2 && t < 7) {
        const eye = point(a, 36, -.034, .2, .0945).applyMatrix4(inverse);
        miss = Math.max(miss, Math.hypot(eye.x - .03, eye.y - .065));
      }
      if (t >= 4.25 && t < 5.95) {
        const toe = point(a, 84, 0, -.083, .19);
        foot ||= toe;
        drift = Math.max(drift, foot.distanceTo(toe));
        knee = Math.max(knee, cl._bodyArr[7][(a.mi * 2 + 1) * 16 + 13] - a.y);
        aim = Math.max(aim, Math.abs(Math.atan2(m.elements[8], m.elements[10]) - Math.atan2(ctx.carPos.x - a.x, 16)));
      }
    }
    expect(speed).toBeLessThan(2.7);
    expect(grips).toBeLessThan(.02);
    expect(miss).toBeLessThan(.003);
    expect(aim).toBeLessThan(.16);
    expect(knee).toBeGreaterThan(.038);
    expect(knee).toBeLessThan(.08);
    expect(drift).toBeLessThan(.01);
    expect(last.y - a.y).toBeLessThan(1.39);
  });

  it("refits to the detailed face without a one-frame jump", () => {
    const { cl, ctx, a, camera } = photographer();
    ctx.carSpeed = 35;
    for (let i = 0; i < 120; i++) cl.update(1 / 60, ctx);
    let last = new THREE.Vector3().setFromMatrixPosition(camera()), step = 0;
    // Nominal jacket body from people-lips, with its eyelid centre and
    // the front of its nose measured in the detailed mesh's head frame.
    for (let i = 0; i < 35; i++) {
      a.skinBody = 5; a.lipY = .1122; a.lipZ = .1303;
      cl.update(1 / 60, ctx);
      const p = new THREE.Vector3().setFromMatrixPosition(camera());
      step = Math.max(step, p.distanceTo(last));
      last = p;
    }
    const inv = camera().invert();
    const eye = point(a, 36, -.031, .179, .111).applyMatrix4(inv);
    const nose = point(a, 36, -.005, .146, .151).applyMatrix4(inv);
    expect(Math.hypot(eye.x - .03, eye.y - .065)).toBeLessThan(.005);
    expect(nose.z).toBeLessThan(-.042);
    expect(step).toBeLessThan(.015);
  });

  // Reference eyelid centres in the five adult heads, measured in
  // people.bin before the personal width/height/depth variation.
  it.each([
    [0, .1148, .1080, .180, .089], [1, .1016, .1027, .167, .082],
    [3, .1065, .0971, .172, .070], [4, .1208, .1124, .190, .098], [5, .1122, .1303, .179, .111],
  ])("keeps a usable eye distance to the actual finder on adult body %i", (body, lipY, lipZ, eyeY, eyeZ) => {
    const { cl, ctx, a, camera, prop } = photographer();
    const vertices = cl._propMesh[prop.kind].geometry.attributes.position;
    let rear = Infinity;
    for (let i = 0; i < vertices.count; i++) {
      if (vertices.getY(i) > .052 && Math.abs(vertices.getX(i) - .030) < .027)
        rear = Math.min(rear, vertices.getZ(i));
    }
    expect(Number.isFinite(rear)).toBe(true);
    ctx.carSpeed = 35;
    for (const scale of [.94, 1, 1.06]) {
      a.scale = scale;
      for (let i = 0; i < 105; i++) {
        a.skinBody = body; a.lipY = lipY; a.lipZ = lipZ;
        cl.update(1 / 60, ctx);
      }
      const eye = point(a, 36, -.031, eyeY, eyeZ).applyMatrix4(camera().invert());
      expect(Math.hypot(eye.x - .03, eye.y - .065)).toBeLessThan(.006);
      expect(rear - eye.z).toBeGreaterThan(.016);
      expect(rear - eye.z).toBeLessThan(.037);
    }
    cl.dispose();
  });

  it("carries the lens above the front pane while changing position", () => {
    const { cl, ctx, a, v, prop, camera } = photographer(true);
    const vertices = cl._propMesh[prop.kind].geometry.attributes.position, p = new THREE.Vector3();
    let lowest = Infinity, walked = false;
    a.scale = .94;
    v.f[0] = 5.2;
    for (let i = 0; i < 360; i++) {
      const t = i / 30;
      ctx.carSpeed = t > 1 && t < 4 || t > 8 && t < 11 ? 30 : 0;
      ctx.carPos.x = 22 * Math.sin(t * 1.35);
      cl.update(1 / 30, ctx);
      walked ||= a.moving;
      const m = camera();
      for (let j = 0; j < vertices.count; j++) {
        p.fromBufferAttribute(vertices, j).applyMatrix4(m);
        if (p.z >= .5) lowest = Math.min(lowest, p.y - a.y);
      }
    }
    expect(walked).toBe(true);
    expect(lowest).toBeGreaterThan(1.07);
    expect(lowest).toBeLessThan(1.6);
  });

  it("pauses a pan and hands the exact carried orientation to a dropped camera", () => {
    const { cl, ctx, a, prop, camera } = photographer();
    ctx.carSpeed = 35; ctx.carPos.x = -12;
    for (let i = 0; i < 80; i++) cl.update(1 / 60, ctx);
    const carried = camera();
    ctx.paused = true; ctx.carPos.x = 24;
    cl.update(.1, ctx);
    expect(camera().elements).toEqual(carried.elements);
    cl._releaseProp(prop.gi, 2, .1, .2, 0);
    const free = new Float32Array(16);
    cl._writeFree(prop, free, 0);
    expect(Math.max(...carried.elements.map((x, i) => Math.abs(x - free[i])))).toBeLessThan(.00001);
    ctx.paused = false;
    cl.update(1 / 60, ctx);
    expect(a.cupWrist[4]).toBe(0);
    expect(prop.owner).toBe(-1);
  });

  it.each([false, true])("releases the camera on a dodge without snapping back at recovery, rail %s", rail => {
    const { cl, ctx, a, prop, camera } = photographer(rail);
    ctx.carSpeed = 35; ctx.carPos.x = -12;
    const dt = 1 / 60;
    for (let i = 0; i < 80; ++i) cl.update(dt, ctx);
    expect(prop.owner).toBe(a.i);
    const carried = camera();
    cl._jumpClear(a, { x: a.x - .25, z: a.z - 26, vx: 0, vz: 26, speed: 26, turn: 0 }, 1);
    expect(a.dodge).toBeTruthy();
    expect(a.camera).toBeNull();
    expect(prop.owner).toBe(-1);
    const before = new THREE.Vector3().setFromMatrixPosition(carried);
    let recovered = false;
    for (let i = 0; i < 5 * 60; ++i) {
      const jumping = a.dodge;
      const at = point(a, 48, 0, 0, 0);
      cl.update(dt, ctx);
      if (!i) expect(before.distanceTo(new THREE.Vector3().setFromMatrixPosition(camera()))).toBeLessThan(.025);
      if (jumping && !a.dodge) {
        expect(point(a, 48, 0, 0, 0).distanceTo(at)).toBeLessThan(.16);
        recovered = true;
      }
      if (i === 100) expect(prop.y).toBeCloseTo(.05, 2);
    }
    expect(recovered).toBe(true);
    expect(prop.active).toBe(false);
    cl.dispose();
  });
});
