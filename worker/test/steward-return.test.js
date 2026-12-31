import { it } from "vitest";
import assert from "node:assert/strict";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond } from "../../tools/gait_check.mjs";

const ground = () => 0;
function pickup(seed, angle, aisle, hz, check) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const stand = { base: [0, 0, 0], right: [c, 0, -s], fwdOut: [s, 0, c],
    L: 54, tiers: 9, aisleXs: [aisle], isMain: true };
  const cl = new CrowdLife({
    scene: new THREE.Scene(), THREE, seed, applyWorldAtmosphere: null,
    ambience: { userData: { sampleGroundHeight: ground, crowdStands: [stand] } },
    layout: null, track: null,
  });
  cl.externalCamps = cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = 1e9;
  cl._figWait = 99;
  const ctx = {
    carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0,
    camPos: new THREE.Vector3(aisle * c - s * 16, 3, -aisle * s - c * 16),
    camFwd: new THREE.Vector3(s, 0, c), caution: false, flagMode: 0, paused: false, rivals: null,
  };
  try {
    assert(cl.triggerVignette("beachball", new THREE.Vector3()));
    const type = CROWD_LIFE_LIMITS.vignettes.indexOf("beachball");
    const v = cl._vigs.find(v => v.active && v.type === type);
    const ball = cl._props[v.p[0]];
    for (let i = 0; i < hz * 30; i++) {
      cl.update(1 / hz, ctx);
      if (v.phase !== 3 || v.t + 1 / hz <= .8) continue;
      const a = cl._actors[v.f[12]];
      assert(a.active && a.posed && !a.moving);
      return check(cl, ctx, a, ball, v);
    }
    assert.fail("No pickup");
  } finally {
    cl.dispose();
  }
}

for (const [seed, angle, aisle, hz] of [[5, 0, 0, 24], [137, 0, 0, 60],
  [39, 2.89, 0, 120], [43, .37, -25, 144]]) {
  it(`faces the walk back from a pickup and keeps the old exit time at ${hz} Hz`, () => {
    pickup(seed, angle, aisle, hz, (cl, ctx, a, ball, v) => {
      const feet = new Feet(), dt = 1 / hz;
      let back = 0, accel = 0, headRate = 0, speed = 0, tick = 0, high = 0;
      do {
        const x = a.x, z = a.z, head = a.yaw + a.fin[2] + a.fin[4];
        cl.update(dt, ctx);
        assert(a.leaving && a.posed && ball.owner === a.i && !beyond(a.fin));
        const dx = a.x - x, dz = a.z - z, next = Math.hypot(dx, dz) * hz;
        const yaw = a.yaw + a.fin[2] + a.fin[4] - head;
        back += Math.max(0, -dx * Math.sin(a.yaw) - dz * Math.cos(a.yaw));
        accel = Math.max(accel, Math.abs(next - speed) * hz);
        headRate = Math.max(headRate, Math.abs(Math.atan2(Math.sin(yaw), Math.cos(yaw))) * hz);
        speed = next;
        feet.look(F, a, ground, dt, () => {});
        high = Math.max(high, feet.low);
        tick++;
      } while (a.moving && tick < hz * 15);
      assert(!a.moving && a.x === v.f[9] && a.z === v.f[11]);
      assert.equal(tick, Math.ceil(a.moveLen / 1.35 * hz));
      assert(back < .005, `backpedalled ${back} m`);
      assert(accel < 8, `acceleration ${accel} m/s²`);
      assert(headRate < 8, `head rate ${headRate} rad/s`);
      assert(high < .01, `both shoes above ${high} m`);
    });
  });
}

it("a new route and a recycled actor both discard a turn in progress", () => {
  pickup(137, 0, 0, 60, (cl, ctx, a) => {
    cl.update(1 / 60, ctx);
    const turn = a.vergeTurn, x = a.x;
    assert(Math.abs(turn) > 2);
    a.dodge = 1;
    cl._moveTo(a, x + 2, a.y, a.z, 6);
    cl._move(a, 1 / 60);
    assert(Math.abs(a.x - x - .1) < 1e-6);
    assert.equal(a.vergeTurn, 0);
    a.vergeTurn = turn;
    cl._freeActor(a);
    cl._enter(a, 0, 0, 0, 0, 0, null);
    assert.equal(a.vergeTurn, 0);
  });
});
