// Keep the cutter and both grips in one frame. A midpoint between two
// fists puts the trigger behind the rear hand and leaves the hoop empty.
import { grasp } from "./medical-gloves.js";
import { ease, mix } from "./medical-people.js";

// Front hoop and raised trigger handle, measured on the figure kit.
const FRONT = [-0.125, 0.041, 0.155], REAR = [0, 0.137, -0.095];

export function cutter(S, p, cutting) {
  const tool = new Float64Array(12), front = [0, 0, 0], rear = [0, 0, 0];
  const world = new Float64Array(3);
  const point = (at, x, y, z) => {
    for (let j = 0; j < 3; j++) at[j] = tool[9 + j] + tool[j] * x + tool[3 + j] * y + tool[6 + j] * z;
  };
  // On the way in and out the tool rides across his waist. Bring its
  // jaws onto the broken end of the bar, then pull back before it lifts.
  function pose() {
    const t = S.t, work = cutting ? 1 - ease((t - 3.3) / 1.1) : 0;
    const pull = 0.095 * (1 - ease(t / 0.48)) + 0.14 * ease((t - 3.28) / 0.41);
    const cuttingPitch = 0.26 + 0.006 * Math.sin(t * 71);
    const yaw = mix(p.yaw - 0.58, -1.95, work), pitch = mix(0.42, cuttingPitch, work);
    const c = Math.cos(yaw), s = Math.sin(yaw), u = Math.cos(pitch), v = Math.sin(pitch);
    const a = Math.sin(p.yaw), b = Math.cos(p.yaw);
    tool[0] = c; tool[1] = 0; tool[2] = -s;
    tool[3] = s * v; tool[4] = u; tool[5] = c * v;
    tool[6] = s * u; tool[7] = -v; tool[8] = c * u;
    const jaw = 0.337 + pull;
    tool[9] = mix(p.x + 0.365 * a + 0.04 * b, 0.322 - jaw * tool[6] + 0.014 * tool[3], work);
    tool[10] = mix(p.y + 1.015 * p.scale, 1.095 - jaw * tool[7] + 0.014 * tool[4], work);
    tool[11] = mix(p.z + 0.365 * b - 0.04 * a, 0.696 - jaw * tool[8] + 0.014 * tool[5], work);
    point(front, ...FRONT); point(rear, ...REAR);
  }
  S.prop(p, "CUTTER");
  p.hand(0, () => { pose(); return rear; }, 0, "GRIP", 0.58)
    .hand(1, () => { pose(); return front; }, 0, "GRIP", 0.38);
  return {
    support(a, torso) {
      if (a !== p.actor) return;
      pose();
      grasp(a, torso, S._i(0), S.world(...rear, world), 0.58);
      grasp(a, torso, S._i(1), S.world(...front, world), 0.38);
    },
    cutter(a, out, off) {
      if (a !== p.actor) return false;
      const f = S.at;
      S.world(tool[9], tool[10], tool[11], world);
      for (let j = 0; j < 9; j += 3) {
        // Mirroring the scene exchanges hands. Reverse the local cross
        // axis as well so the tool still has a right-handed frame.
        const side = j ? 1 : f.side;
        out[off + j] = side * (f.c * f.side * tool[j] + f.s * tool[j + 2]);
        out[off + j + 1] = tool[j + 1];
        out[off + j + 2] = side * (f.c * tool[j + 2] - f.s * f.side * tool[j]);
      }
      out.set(world, off + 9);
      return true;
    },
  };
}
