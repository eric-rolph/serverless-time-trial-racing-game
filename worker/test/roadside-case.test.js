import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";

async function atRail() {
  const m = await loadModules();
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
  return makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 6 });
}

// The gap between the wreck and the recovery crew is too narrow for
// the case. Track the instance that is actually sent to the renderer.
it("sets down the same case that the medic picks up after stepping aside", async () => {
  const rig = await atRail(), { rd, cl } = rig;
  const wrist = new Float64Array(12), steps = [];
  let grip = Infinity, thumb = Infinity, shift = 0, stance;
  let gi, previous, corner, missing = 0, grounded = 0, returned = 0;
  let bottom = Infinity, travel = 0, twist = 0, gap = 0, drift = 0;
  const result = measure(rig, 11, { seconds: 47, each(t) {
    if (t < 38) return;
    const c = rd.crew[6], a = cl._castOf(c.h);
    if (gi == null) gi = a.propR;
    const p = cl._props[gi];
    if (!p?.active || p.zeroed || !a?.shown) { ++missing; return; }
    const b = cl._propArr[p.kind], o = p.idx * 16;
    const x = b[o+12], y = b[o+13], z = b[o+14], yaw = Math.atan2(b[o+8], b[o+10]);
    const held = p.owner === a.i && a.propR === gi;
    if (!held && (!p.placed || p.owner !== -1 || a.propR === gi)) ++missing;
    if (!held || c.kitGrip) bottom = Math.min(bottom, y - rd.ground(x, z) - .405);
    // A foot in flight can finish its step on approach. Once the medic
    // loads the handle neither boot should shuffle to a new stance.
    if (t >= 38.5 && t < 39.6 || t >= 44.2 && t < 44.8) {
      const { X, Z } = a.tread;
      stance ??= [X[0], X[1], Z[0], Z[1]];
      for (let i = 0; i < 2; i++)
        shift = Math.max(shift, Math.hypot(X[i] - stance[i], Z[i] - stance[2 + i]));
    } else stance = null;
    if (!held) {
      ++grounded;
      corner ??= {x, y, z};
      drift = Math.max(drift, Math.hypot(x-corner.x, y-corner.y, z-corner.z));
    } else if (corner) ++returned;
    if (!previous || previous.held !== held) {
      steps.push(held ? "hand" : "ground");
      if (previous) {
        grip = Math.min(grip, a.rightHand[2]);
        thumb = Math.min(thumb, a.rightHand[4]);
        travel = Math.max(travel, Math.hypot(x-previous.x, y-previous.y, z-previous.z));
        twist = Math.max(twist, Math.acos(Math.cos(yaw-previous.yaw)));
        if (!cl.castHand(c.h, "R", wrist)) ++missing;
        gap = Math.max(gap, Math.hypot(x-wrist[9], y+.030-wrist[10], z-wrist[11]));
      }
    }
    previous = {x, y, z, yaw, held};
  } });
  expect(missing).toBe(0);
  expect(steps).toEqual(["hand", "ground", "hand"]);
  expect(shift).toBeLessThan(.01);
  expect(grip).toBeGreaterThan(.98);
  expect(thumb).toBeGreaterThan(.85);
  expect(grounded).toBeGreaterThan(120);
  expect(returned).toBeGreaterThan(60);
  expect(drift).toBeLessThan(.001);
  expect(bottom).toBeGreaterThan(-.015);
  expect(travel).toBeLessThan(.025);
  expect(gap).toBeLessThan(.025);
  expect(twist).toBeLessThan(.10);
  expect(result.faults).toEqual([]);
}, 30000);

it("will not steal a held case, replace a tool or clear an item already taken", async () => {
  const { cl } = await atRail();
  const h = cl.castClaim("MEDIC", 0, 0, 0), k = cl.castClaim("MEDIC", 1, 0, 0);
  expect(h).toBeGreaterThan(255);
  expect(k).toBeGreaterThan(255);
  expect(cl.castPut(h, 0, 0, 0, 0)).toBe(-1);
  cl.castProp(h, "BAG");
  const gi = cl._castOf(h).propR;
  expect(cl.castTake(k, gi)).toBe(false);
  expect(cl.castPut(h, 0, 0, 0, 0)).toBe(gi);
  expect(cl.castTake(k, gi)).toBe(false);
  cl.castClear(gi, k);
  expect(cl._props[gi].active).toBe(true);
  cl.castProp(k, "EXTINGUISHER");
  expect(cl.castPut(k, 0, 0, 0, 0)).toBe(-1);
  expect(cl.castTake(k, gi)).toBe(false);
  expect(cl.castTake(h, gi)).toBe(true);
  cl.castClear(gi, h);
  expect(cl._props[gi].active).toBe(true);
  expect(cl._castOf(h).propR).toBe(gi);
  cl.castPut(h, 0, 0, 0, 0);
  cl.castRelease(h, true);
  expect(cl.castTake(h, gi)).toBe(false);
  cl.castClear(gi, h);
  expect(cl._props[gi].active).toBe(false);
}, 15000);

it("draws the hands down when a sidestep faces another crew member", async () => {
  // GP 23 after 17, 19 and 21. At 97.53 s the bent right elbow took
  // the hand into a medic's upper arm, 51 cm in front of the responder.
  const { rd, cl } = await atRail();
  const [c, medic] = rd.crew;
  Object.assign(c, { h: cl.castClaim("RECOVERY", 0, 0, 0), phase: 3,
    yaw: 0, px: 0, pz: 0, sidle: 1, act: "LOAD", hold: -1, now: .36 });
  Object.assign(medic, { h: cl.castClaim("MEDIC", -.08, 0, .51), phase: 3,
    px: -.08, pz: .51, sat: false });
  rd._burden(c, 1 / 60);
  expect(c.tuckT).toBeGreaterThan(0);
  expect(c.P[10]).toBeLessThan(.35);
  expect(c.P[8]).toBeLessThan(0);
  // Leave room on the side instead and the normal tuck returns.
  medic.px = -.58;
  medic.pz = .1;
  rd._burden(c, 1 / 60);
  expect(c.P[10]).toBeGreaterThan(1);
}, 15000);
