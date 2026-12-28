import { expect, it } from "vitest";
import { bones } from "../public/js/crew-figures.js";
import { BODY, bodyCapsules, gloveContacts } from "../public/js/crew-space.js";
import { supportPalm } from "../public/js/medical-gloves.js";

it.each([0, 1])("keeps the folded elbow on its side as hand %i takes the driver's sleeve", i => {
  // A helper reaches sideways with the upper arm almost level (Club,
  // nose up, injured arm). Re-solving with a fixed twist here used to
  // swing the elbow half a metre while leaving the palm close to target.
  const pose = new Float64Array(20);
  pose.set([0.357, -0.0108, 0.0063, -0.48, -0.86]);
  pose.set([-1.1049, 1.5634, 2.1556], 5 + i * 3);
  pose[18 + i] = -1.7179;
  const grip = [-1.37, 0.12, 0.18, 0.27, -0.47];
  const root = { x: 0, y: 0, z: 0, yaw: 0, scale: 1 };
  const fr = new Float64Array(36 * 12), caps = new Float64Array(16 * 7), pads = new Float64Array(9);
  fr.set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, BODY.HIP_H + BODY.THIGH + BODY.SHIN, 0]);
  bones(fr, pose, grip, grip);
  bodyCapsules(pose, 0, 0, 0, 0, 1, caps);
  const o = (5 + i * 3) * 7, elbow = caps.slice(o, o + 3);
  const palm = elbow.map((x, j) => x + (caps[o + 3 + j] - x) * BODY.FARM / 0.23);
  for (const y of [-0.02, 0.02]) for (const z of [-0.03, 0, 0.03]) {
    const point = [palm[0], palm[1] + y, palm[2] + z];
    const arm = {
      elbow: [point[0], point[1] + 0.077, point[2] - 0.14],
      wrist: [point[0], point[1] + 0.077, point[2] + 0.14],
    };
    const a = { ...root, fin: pose.slice(), fr, leftHand: grip, rightHand: grip };
    supportPalm(a, 24, i, point, 0.4, { arm });
    expect(a.fin).toEqual(pose);
    supportPalm(a, 24, i, point, 1, { arm });
    bodyCapsules(a.fin, 0, 0, 0, 0, 1, caps);
    const shift = Math.hypot(...elbow.map((x, j) => caps[o + j] - x));
    expect(shift).toBeLessThan(0.05);
    gloveContacts(root, a.fin, i ? -1 : 1, grip, pads);
    const nearest = Math.min(...[0, 3, 6].map(j => {
      const z = Math.min(arm.wrist[2], Math.max(arm.elbow[2], pads[j + 2]));
      return Math.hypot(pads[j] - arm.elbow[0], pads[j + 1] - arm.elbow[1], pads[j + 2] - z);
    }));
    expect(nearest).toBeGreaterThan(0.042);
    expect(nearest).toBeLessThan(0.064);
  }
});
