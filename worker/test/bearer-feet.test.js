import assert from "node:assert/strict";
import { it } from "vitest";
import { CH, Person, POSES, ease } from "../public/js/medical-people.js";
import { down } from "../public/js/crew-motion.js";
import { Gait } from "../public/js/gait.js";
import * as F from "../public/js/crew-figures.js";
import { soles } from "../../tools/gait_check.mjs";

const { HL, KL, HR, KR, HA, BOB } = CH;

// The leg keys of medical-scenes.js strapped(), including the captured
// asymmetric rise. Measure the rendered boot bones on every sample, even
// if a change to gait state would classify the bearer as seated.
function rise(scale, mirror, across, ahead, n) {
  const body = new Person(0).at(0, -0.075);
  body.scale = scale;
  body.pose("SQUAT", 0).pose("CARRY", 2.35, { HL: 0.29, KL: 0.49, HR: 0.22, KR: 0.42 });
  const g = new Gait(0.38), ground = { under: (x, z) => x * across + z * ahead };
  g.brace = g.fixedLift = g.liftingBed = true;
  g.loose = false;
  const fr = new Float64Array(108), feet = new Float64Array(24), initial = new Float64Array(24);
  const P = body.out, actor = { fr, fin: P, tread: g };
  let deepest = 0, highest = 0, drift = 0, heel = 0;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    for (let j = 0; j < 20; j++) body.P[j] = body.a0[j] + (body.a1[j] - body.a0[j]) * ease(u);
    down(body.P, body.a1, body.a0, 1 - u);
    body._planted(0);
    body.write(P, mirror);
    const z = body.z, y = ground.under(0, z);
    const leg = j => 0.4 * Math.cos(P[j]) + 0.45 * Math.cos(P[j] - P[j + 1]);
    const hips = 0.05 + Math.max(leg(HL), leg(HR)) * Math.cos(P[HA]) + P[BOB];
    g.clock(0, z, 0, scale, body.poseD / n);
    g.home(P, HL, KL, HR, KR, HA, BOB);
    g.solve(y, hips, ground);
    assert.equal(g.up, hips);
    assert.ok(g.dx === 0 && g.roll === 0 && g.turn === 0);
    fr[0] = fr[4] = fr[8] = scale;
    fr[10] = y; fr[11] = z;
    fr.copyWithin(12, 0, 12); fr[22] += g.up * scale;
    fr.copyWithin(96, 12, 24);
    g.legs(fr, 12, P, HL, KL, HR, KR, HA);
    soles(F, actor, feet);
    if (!i) initial.set(feet);
    for (let side = 0; side < 2; side++) {
      const k = 12 * side;
      assert.ok(g.U[side] < 0 && g.leg[31 + side] === 1, "lifted a loaded foot");
      assert.ok(g.leg[6 * side + 4] >= -0.62, "exceeded ankle flex");
      let low = Infinity;
      for (let j = k; j < k + 12; j += 3) {
        const gap = feet[j + 1] - ground.under(feet[j], feet[j + 2]);
        if (j === k) heel = Math.max(heel, gap);
        low = Math.min(low, gap);
        drift = Math.max(drift, Math.hypot(feet[j] - initial[j], feet[j + 2] - initial[j + 2]));
      }
      deepest = Math.min(deepest, low);
      highest = Math.max(highest, low);
    }
  }
  return { deepest, highest, drift, heel };
}

it("keeps both boots down through the lift, including the first deep squat", () => {
  // Include the steepest Club and GP road face gradients, and the same
  // Club grade directly uphill, downhill and across both feet.
  for (const args of [
    [1, false, 0, 0, 48], [0.94, true, 0, 0, 141],
    [1.06, false, 0.19664942, 0.12524131, 71], [0.94, true, 0.21330682, -0.02823923, 47],
    [1, false, 0, 0.2332, 71], [1.06, true, 0, -0.2332, 141],
    [0.94, true, 0.2332, 0, 47], [1.06, false, -0.2332, 0, 71],
  ]) {
    const r = rise(...args), note = JSON.stringify({ args, ...r });
    assert.ok(r.deepest >= -0.005 && r.highest <= 0.005, note);
    assert.ok(r.drift < 0.012, note);
    if (args[3] > 0.23) assert.ok(r.heel > 0.02 && r.heel < 0.065, note);
  }
});

it("releases both boots on reuse and keeps the sidepod medic and seated passengers independent", () => {
  const g = new Gait();
  g.fixedLift = g.liftingBed = true;
  g.reset();
  assert.equal(g.liftingBed, false);
  for (const sidepod of [false, true]) {
    g.fixedLift = sidepod;
    g.home(POSES.SQUAT, HL, KL, HR, KR, HA, BOB);
    assert.equal(g.sits, true);
  }
});
