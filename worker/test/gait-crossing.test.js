import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import * as F from "../public/js/crew-figures.js";
import { loadModules, makeRig } from "../../tools/crew_clip.mjs";
import { Feet, LIMITS, beyond } from "../../tools/gait_check.mjs";

let rig;
beforeAll(async () => {
  const m = await loadModules();
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url))).buffer);
  rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 3, drivers: null });
  rig.cc.camFwd.set(0, 0, 1);
  rig.cc.carPos.set(9000, 0, 9000);
}, 120_000);

it.each([30, 48, 60, 120])("keeps each step smooth and supported across shuffle speed at %i Hz", (hz) => {
  const { cl, cc } = rig, dt = 1 / hz;
  for (const direction of [-1, 1]) for (const slope of [0, 0.09]) {
    const ground = (_, z) => 5 + slope * z;
    cl._amb.userData.sampleGroundHeight = ground;
    const h = cl.castClaim("MARSHAL", 0, 5, 0, 0, { seed: 17, group: 1 }), a = cl._actors[h & 255];
    const feet = new Feet(), prev = [null, null], pose = new Float64Array(20);
    pose[11] = pose[13] = 0.03; pose[12] = pose[14] = 0.06; pose[17] = 0.05;
    cl.castPose(h, pose, 0);
    let z = 0, frames = 0, slow = 0, fast = 0, lift = 0, pitch = 0;
    let steps = 0, slide = 0, unsupported = 0, joints = 0, vertical = 0;
    for (let n = 0; n < 8 * hz; ++n) {
      // Like a rescuer in an exact pose, speed up and slow down around 0.4 m/s.
      z += direction * (0.4 + 0.14 * Math.sin(7 * n * dt)) * dt;
      a.z = z; a.x = 0; a.y = ground(0, z); a.yaw = a.faceYaw = 0;
      a.exact = true; a.moving = false; a.speed = 0; a.posed = false;
      cc.camPos.set(0, a.y + 2, z - 6);
      cl.update(dt, cc);
      if (!a.posed) continue;
      const g = a.tread;
      for (let i = 0; i < 2; ++i) {
        const p = prev[i];
        if (g.U[i] >= 0 && p && p.u >= 0) {
          if (g.close !== p.close) { if (g.close) ++slow; else ++fast; }
          lift = Math.max(lift, Math.abs(g.C[i] - p.c) / dt);
          pitch = Math.max(pitch, Math.abs(g.P[i] - p.p) / dt);
        }
        prev[i] = { u: g.U[i], close: g.close, c: g.C[i], p: g.P[i] };
      }
      feet.look(F, a, ground, dt, (e) => {
        if (e.time > 0.06) { ++steps; slide = Math.max(slide, e.slide); }
      });
      // Feet.look swaps the current and previous drawn soles after each sample.
      if (frames) for (let i = 1; i < feet.was.length; i += 3)
        vertical = Math.max(vertical, Math.abs(feet.was[i] - feet.now[i]) / dt);
      if (Math.abs(feet.low) > LIMITS.float || (g.U[0] >= 0 && g.U[1] >= 0)) ++unsupported;
      if (beyond(a.fin)) ++joints;
      ++frames;
    }
    cl.castRelease(h, true);
    expect(frames).toBe(8 * hz);
    expect(Math.min(slow, fast)).toBeGreaterThan(3);
    expect(steps).toBeGreaterThan(6);
    expect(lift).toBeLessThan(1); // m/s of requested clearance
    expect(pitch).toBeLessThan(10); // rad/s of boot pitch
    expect(vertical).toBeLessThan(3); // m/s at every heel, sole and toe
    expect(slide).toBeLessThan(LIMITS.slide);
    expect(unsupported).toBe(0);
    expect(joints).toBe(0);
  }
}, 60_000);
