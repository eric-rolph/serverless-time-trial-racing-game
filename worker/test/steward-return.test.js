import { it } from "vitest";
import assert from "node:assert/strict";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond } from "../../tools/gait_check.mjs";

const ground = () => 0;
function pickup(seed, angle, aisle, hz, check, pass = 0, surface = ground) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const stand = { base: [0, 0, 0], right: [c, 0, -s], fwdOut: [s, 0, c],
    L: 54, tiers: 9, aisleXs: [aisle], isMain: true };
  const cl = new CrowdLife({
    scene: new THREE.Scene(), THREE, seed, applyWorldAtmosphere: null,
    ambience: { userData: { sampleGroundHeight: surface, crowdStands: [stand] } },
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
    let crossing;
    for (let i = 0; i < hz * 30; i++) {
      if (pass && v.phase >= 2) {
        const guard = cl._actors[v.f[12]];
        if (guard.moveLen - guard.moveD < 2.5 || v.phase === 3) {
          crossing ??= i;
          ctx.carPos.set(pass * 35 * ((i - crossing) / hz - 2.1), 0, -16);
          ctx.carSpeed = 35;
        }
      }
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

const bank = (x, z) => .05 * x - .035 * z;
for (const [seed, angle, hz, pass, surface] of [
  [137, 0, 24, 0, ground], [39, 0, 120, -1, ground], [43, .37, 60, 0, bank],
]) {
  it(`cups the ball before the lift and keeps its stripes in place at ${hz} Hz`, () => {
    pickup(seed, angle, 0, hz, (cl, ctx, a, ball) => {
      const matrix = cl._propArr[ball.kind].subarray(ball.idx * 16, ball.idx * 16 + 16);
      const hand = off => a.fr.slice(off + 9, off + 12);
      const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      const before = matrix.slice(), left = hand(48), right = hand(60);
      const dx = ball.x - a.x, dz = ball.z - a.z;
      assert.equal(ball.owner, -1);
      if (pass) assert(a.gazeCar && a.gazeT > 0);
      assert(Math.sin(a.yaw) * dx + Math.cos(a.yaw) * dz > .65);
      assert(Math.abs(Math.cos(a.yaw) * dx - Math.sin(a.yaw) * dz) < .005);
      for (let k = 0; k <= hz; k++) {
        if (k) {
          if (pass) ctx.carPos.x += pass * 35 / hz;
          cl.update(1 / hz, ctx);
          assert.equal(ball.owner, a.i);
          assert(!beyond(a.fin));
          if (k === 1) {
            assert(distance(before.subarray(12), matrix.subarray(12)) < .015);
            for (let j = 0; j < 12; j++) assert(Math.abs(matrix[j] - before[j]) < .02);
            assert(Math.max(distance(left, hand(48)), distance(right, hand(60))) < .016);
          }
        }
        assert(ball.y >= surface(ball.x, ball.z) + .2099);
        for (const palm of [hand(48), hand(60)]) {
          const r = distance(matrix.subarray(12), palm);
          assert(r > .23 && r < .29, `palm centre ${r} m from ball`);
        }
      }
    }, pass, surface);
  });
}

function jumpClear(cl, a) {
  cl._jumpClear(a, { x: a.x - 10, z: a.z - .3, vx: 10, vz: 0, speed: 10, turn: 0 }, 1);
}

for (const [seed, hz, surface] of [[137, 24, ground], [39, 60, bank], [43, 120, ground]]) {
  it(`lets go once on a dodge and retires the loose ball at ${hz} Hz`, () => {
    pickup(seed, 0, 0, hz, (cl, ctx, a, ball) => {
      const dt = 1 / hz;
      for (let i = 0; i < 1.8 * hz; i++) cl.update(dt, ctx);
      const matrix = cl._propArr[ball.kind].subarray(ball.idx * 16, ball.idx * 16 + 16);
      const before = matrix.slice(), x = ball.x, z = ball.z;
      assert.equal(ball.owner, a.i);
      jumpClear(cl, a);
      assert(a.dodge && a.propR === -1 && ball.owner === -1 && ball.active);
      cl._stepProps(dt);
      assert(Math.hypot(ball.x - x, ball.y - before[13], ball.z - z) < 3.2 * dt);
      const rotation = m => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(m)).normalize();
      const dx = ball.x - x, dz = ball.z - z;
      const roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(dz, 0, -dx).normalize(), Math.hypot(dx, dz) / .21);
      assert(roll.multiply(rotation(before)).angleTo(rotation(matrix)) < .001);
      // A second warning and another system taking the same person
      // must leave the released object alone.
      const age = ball.t;
      jumpClear(cl, a);
      cl._take(a, 2);
      cl._freeActor(a);
      cl._enter(a, 0, 0, 0, 0, 0, null);
      assert(ball.active && ball.owner === -1 && ball.t === age);
      let rise = 0, last = ball.y, scale = 1, ticks = 1;
      while (ball.active && ticks < 5 * hz) {
        cl._stepProps(dt);
        ticks++;
        if (!ball.active) break;
        assert(Math.hypot(ball.x - x, ball.z - z) <= .961);
        assert(ball.y >= surface(ball.x, ball.z) + .21 * ball.scale - 1e-6);
        assert(ball.scale > 0 && ball.scale <= scale && scale - ball.scale < 2.1 * dt);
        assert(a.propR === -1 && ball.owner === -1);
        rise = Math.max(rise, ball.y - last);
        last = ball.y; scale = ball.scale;
      }
      assert(rise > .3 * dt && scale < .02);
      assert(!ball.active && Math.abs(ticks * dt - 4.5) <= dt + 1e-6);
      assert(matrix[0] === 0 && matrix[5] === 0 && matrix[10] === 0);
    }, 0, surface);
  });
}

it("reusing a dropped ball's slot cancels its old lifetime", () => {
  pickup(137, 0, 0, 60, (cl, ctx, a, ball) => {
    cl.update(1 / 60, ctx);
    jumpClear(cl, a);
    assert.equal(ball.owner, -1);
    for (let i = 0; i < 243; i++) cl._stepProps(1 / 60);
    assert(ball.active && ball.scale < 1);
    const free = ball.attach;
    cl._freeProp(ball);
    const fresh = cl._allocProp(ball.kind, -1, free);
    assert.equal(fresh, ball.gi);
    for (let i = 0; i < 300; i++) cl._stepProps(1 / 60);
    assert(ball.active && !ball.sim && !ball.still && ball.scale === 1);
  });
});

it("a direct takeover without a dodge still clears the held prop", () => {
  pickup(137, 0, 0, 60, (cl, ctx, a, ball) => {
    cl.update(1 / 60, ctx);
    assert.equal(ball.owner, a.i);
    cl._take(a, 2);
    assert(!ball.active && ball.owner === -1 && a.propR === -1);
  });
});

it("a hidden carrier leaves no stale ball behind on a dodge", () => {
  pickup(137, 0, 0, 60, (cl, ctx, a, ball) => {
    cl.update(1 / 60, ctx);
    a.zeroed = true;
    cl._stepProps(1 / 60);
    assert(ball.zeroed && ball.owner === a.i);
    jumpClear(cl, a);
    assert(!ball.active && ball.owner === -1 && a.propR === -1);
  });
});

it.each([5, 60, 180])("lets go at the last chest pose on a crash %i frames into the return", frames => {
  pickup(137, 0, 0, 60, (cl, ctx, a, ball) => {
    const dt = 1 / 60;
    for (let i = 0; i < frames; ++i) cl.update(dt, ctx);
    const { x, y, z } = ball;
    assert.equal(ball.owner, a.i);
    const crash = { pos: { x: a.x + 2, y: a.y, z: a.z + 4 }, severity: 1, level: 3 };
    cl._onCrash(crash);
    cl.update(dt, ctx);
    assert(a.panicStage && a.propR === -1 && ball.owner === -1 && ball.active);
    assert(Math.hypot(ball.x - x, ball.y - y, ball.z - z) < 3.2 * dt);
    const t = ball.t;
    cl._onCrash(crash);
    assert.equal(ball.t, t);
    for (let i = 0; i < 5 * 60 && ball.active; ++i) {
      cl.update(dt, ctx);
      if (ball.active) {
        assert.equal(ball.owner, -1);
        assert(ball.y >= ground(ball.x, ball.z) + .21 * ball.scale - 1e-6);
      }
    }
    assert(!ball.active);
  });
});
