import { describe, expect, it } from "vitest";
import { Box3, MeshStandardMaterial, Vector3 } from "../public/vendor/three.module.js";
import { buildGlove, GLOVE_HOLD, GRIP_ANGLES, gripRoom, THUMB_REACH, THUMB_REACHES } from "../public/js/cockpit-glove.js";
import { WHEEL_GRIP } from "../public/js/cockpit-wheel.js";

const build = (side = 1, level = "high") => {
  const glove = buildGlove({ side, level, material: new MeshStandardMaterial(), tabMaterial: new MeshStandardMaterial() });
  glove.group.updateMatrixWorld(true);
  return glove;
};
/** Every point of the skin where its bones hold it, in the frame of the hand's pivot. */
const skin = (glove) => {
  const mesh = glove.mesh, p = mesh.geometry.attributes.position, out = [];
  glove.group.updateMatrixWorld(true);
  mesh.skeleton.update();
  for (let k = 0; k < p.count; k++) out.push(mesh.applyBoneTransform(k, new Vector3().fromBufferAttribute(p, k)));
  return out;
};
const joint = (glove, name) => glove.bones.find((b) => b.name.endsWith(name)).getWorldPosition(new Vector3());

describe("the driver's gloved hands", () => {
  it("is a hand of real size on sixteen bones and a cuff, within its triangles at every picture level", () => {
    const glove = build(), size = new Box3().setFromPoints(skin(glove)).getSize(new Vector3());
    expect(glove.bones).toHaveLength(17);
    // Closed around the grip a hand of 182 mm is about a fist deep and a palm long
    expect(size.length()).toBeGreaterThan(.16);
    expect(size.length()).toBeLessThan(.23);
    // Both hands share the cockpit's 90,000, 45,000 and 20,000 with the wheel's 38,000, 21,000 and 10,000
    for (const [level, most] of [["high", 24000], ["medium", 11500], ["low", 4500]]) expect(build(1, level).triangles()).toBeLessThan(most);
    glove.setDetail("low");
    expect(glove.triangles()).toBeLessThan(4500);
    expect(glove.mesh.skeleton.bones).toHaveLength(17);
  });

  it("closes around the measured grip without cutting into it, at rest and while the thumb wanders", () => {
    const glove = build();
    for (const pose of [[0, 0, 0, 0, 0, 0], [0, 0, .035, 0, 0, 0]]) {
      glove.pose(...pose);
      let deepest = 0;
      for (const p of skin(glove)) deepest = Math.min(deepest, gripRoom(p.x, p.y, p.z));
      expect(deepest).toBeGreaterThan(-.0012);
    }
    // No finger floats: each end joint lies half a finger and the arch of a resting finger above the grip or a paddle
    for (const name of ["index3", "middle3", "ring3", "little3"]) {
      const p = joint(glove, name);
      expect(gripRoom(p.x, p.y, p.z)).toBeLessThan(.014);
    }
  });

  it("lays index and middle finger behind the shift paddle and the little finger behind the clutch paddle", () => {
    const glove = build(), pad = WHEEL_GRIP.shiftPad, clutch = WHEEL_GRIP.clutchPad;
    for (const name of ["index3", "middle3"]) {
      const p = joint(glove, name).add(new Vector3(WHEEL_GRIP.x, WHEEL_GRIP.y, WHEEL_GRIP.z));
      expect(p.y).toBeGreaterThan(pad.y[0]);
      expect(p.y).toBeLessThan(pad.y[1]);
      expect(p.z).toBeGreaterThan(pad.z[1]);
      expect(p.z).toBeLessThan(pad.z[1] + .012);
    }
    const ring = joint(glove, "ring3").y + WHEEL_GRIP.y, little = joint(glove, "little3").y + WHEEL_GRIP.y;
    expect(ring).toBeLessThan(pad.y[0]);
    expect(ring).toBeGreaterThan(clutch.y[1]);
    expect(little).toBeLessThan(clutch.y[1]);
    // A pull brings the finger tips towards the driver by about the paddle's travel
    const before = joint(glove, "index3").z;
    glove.pose(0, 1);
    expect(before - joint(glove, "index3").z).toBeGreaterThan(.002);
    expect(before - joint(glove, "index3").z).toBeLessThan(.012);
  });

  it("opens finger after finger and reaches the thumb's button", () => {
    const glove = build(), tip = (name) => joint(glove, name).clone();
    const held = tip("little3");
    glove.pose(.35);
    // The index is already on its way while the little finger still holds
    expect(glove.bones[2].quaternion.angleTo(build().bones[2].quaternion)).toBeGreaterThan(.2);
    expect(tip("little3").distanceTo(held)).toBeLessThan(.004);
    glove.pose(1);
    expect(tip("little3").distanceTo(held)).toBeGreaterThan(.01);
    for (const a of GRIP_ANGLES) for (const v of a) expect(v).toBeGreaterThanOrEqual(0);
    // BOOST on the left and WING on the right lie under the pad of the thumb, within the cap
    expect(THUMB_REACH.miss).toBeLessThan(.004);
    // The other caps a driver uses on the way: the hand slides at most 16 mm, the thumb does the rest
    expect(THUMB_REACHES).toHaveLength(4);
    for (const { miss, slide } of THUMB_REACHES) { expect(miss).toBeLessThan(.004); expect(Math.abs(slide)).toBeLessThan(.017); }
  });

  it("rests the ball of the thumb on the grip and hooks the thumb over its shoulder into the opening, no two thumbs alike", () => {
    const glove = build(), knuckle = joint(glove, "thumb2"), end = joint(glove, "thumb3");
    // The knuckle lies in front of the grip, pressed on its rubber: the hand holds the grip from the driver's side too
    expect(Math.abs(knuckle.x)).toBeLessThan(.012);
    expect(knuckle.z).toBeLessThan(-WHEEL_GRIP.halfDepth);
    expect(gripRoom(knuckle.x, knuckle.y, knuckle.z)).toBeLessThan(.011);
    // From there the thumb goes up and inwards over the shoulder of the grip, bent at its end joint, not straight up
    expect(end.x).toBeLessThan(knuckle.x - .012);
    expect(end.y).toBeGreaterThan(knuckle.y + .012);
    expect(GRIP_ANGLES[4][2]).toBeGreaterThan(.5);
    // Its end hooks into the opening beside the grip, behind the face of the plate and clear of every button's guard
    const tip = glove.bones.find((b) => b.name.endsWith("thumb3")).localToWorld(new Vector3(0, .019, 0));
    const hole = WHEEL_GRIP.thumbHole, at = new Vector3(tip.x + WHEEL_GRIP.x, tip.y + WHEEL_GRIP.y, tip.z + WHEEL_GRIP.z);
    expect(at.x).toBeGreaterThan(hole.x[0]);
    expect(at.x).toBeLessThan(hole.x[1]);
    expect(at.y).toBeGreaterThan(hole.y[0]);
    expect(at.y).toBeLessThan(hole.y[1] + .004);
    expect(tip.z).toBeGreaterThan(end.z + .008);
    for (const [u, v] of [[.074, .053], [.066, .032]]) expect(Math.hypot(at.x - u, at.y - v)).toBeGreaterThan(.0092 + .007);
    const right = build(-1);
    glove.pose(); right.pose();
    glove.group.updateMatrixWorld(true); right.group.updateMatrixWorld(true);
    const a = joint(glove, "thumb3"), b = joint(right, "thumb3");
    expect(Math.hypot(a.x + b.x, a.y - b.y, a.z - b.z)).toBeGreaterThan(.001);
    expect(Math.hypot(a.x + b.x, a.y - b.y, a.z - b.z)).toBeLessThan(.008);
  });

  it("ends in a wrist narrow enough to stay inside the cuff of the sleeve", () => {
    const glove = build(), wrist = new Vector3(...GLOVE_HOLD.wrist), rel = new Vector3();
    const [wide, along, deep] = [GLOVE_HOLD.thumbSide, GLOVE_HOLD.fingers, GLOVE_HOLD.back].map((v) => new Vector3(...v));
    let under = 0;
    for (const p of skin(glove)) {
      if (rel.subVectors(p, wrist).dot(along) > -.004) continue;
      under++;
      // The cuff of the sleeve is 52 mm wide and 37 mm deep at its narrowest
      expect(Math.abs(rel.dot(wide))).toBeLessThan(.023);
      expect(Math.abs(rel.dot(deep))).toBeLessThan(.0165);
    }
    expect(under).toBeGreaterThan(50);
  });

  it("mirrors the right hand and tells the arm where the wrist is", () => {
    const left = skin(build(1)), right = skin(build(-1));
    expect(right).toHaveLength(left.length);
    for (let k = 0; k < left.length; k += 97) {
      expect(right[k].x).toBeCloseTo(-left[k].x, 5);
      expect(right[k].y).toBeCloseTo(left[k].y, 5);
    }
    // The wrist lies towards the driver and below the grip, a palm's length away
    const [x, y, z] = GLOVE_HOLD.wrist;
    expect(z).toBeLessThan(-.06);
    expect(y).toBeLessThan(0);
    expect(Math.hypot(x, y, z)).toBeLessThan(.1);
    const cuff = joint(build(1), "_cuff");
    expect(cuff.distanceTo(new Vector3(x, y, z))).toBeLessThan(1e-6);
  });
});
