import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeRig, measure } from "../../tools/crew_clip.mjs";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { SlingBar } from "../public/js/rescue-sling.js";
import * as models from "../public/js/rescue-models.js";
import * as space from "../public/js/crew-space.js";
import * as rescue from "../public/js/rescue.js";

describe("recovery sling handling", () => {
  it("holds the pins up when a hand misses the grip", () => {
    const b = new SlingBar(THREE, false);
    const c = { P: new Float64Array(20), h: 1, scale: 1, px: 1.22, py: 0, pz: -0.50, yaw: -Math.PI / 2 };
    const ring = new THREE.Vector3(0, 2.13, 0), pos = new THREE.Vector3(0, 0.30, 0), rot = new THREE.Quaternion();
    let blocked = true;
    const cast = { castHand(h, side, out) {
      (side === "L" ? b.left : b.right).toArray(out, 9);
      if (blocked && side === "R") out[9] += 0.14;
      return true;
    } };
    b.side = 1;
    for (let i = 0; i < 360; i++) {
      b.place(ring, 0, 1, 1, pos, rot, true);
      b.work(c, cast, 1 / 60);
      if (i === 159) {
        expect(b.secured).toBe(false);
        expect(b.depth).toBeCloseTo(0.05);
        expect(b.centre.y).toBeCloseTo(1.42);
        blocked = false;
      }
    }
    expect(b.released).toBe(true);
    expect(b.centre.y - b.depth).toBeCloseTo(0.92);
  });

  it("keeps elbows and gloves outside the elevated front wheel on a nose-up wreck", () => {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url))).buffer);
    const r = makeRig({ THREE, CrowdLife, models, space, rescue }, { track, layout: buildWorldLayout(track), seed: 5 });
    let held = 0, lifted = false;
    const result = measure(r, 14, { seconds: 90, each: () => {
      const sc = r.rd.scenes[0], b = sc.bars[1];
      if (b.t >= 0.78 && b.t < 2.38 && b.contact < 0.035) held++;
      if (sc.loaded === 1 && !lifted) {
        for (const c of r.rd.crew) if (c.phase >= 2) {
          expect(r.rd.space.beyond(sc.index, c.px, c.pz)).toBeGreaterThanOrEqual(0.75);
        }
        lifted = true;
      }
    } });
    expect(held).toBeGreaterThan(80);
    expect(lifted).toBe(true);
    expect(result.faults.filter(f => f.group !== "driver alone")).toEqual([]);
    r.rd.dispose();
  }, 60000);

  it("brings two people to the real handles, closes four pins and clears the wreck before lifting", () => {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
    const { rd, cl, ctx, cc } = makeRig({ THREE, CrowdLife, rescue }, { track, layout: buildWorldLayout(track), seed: 5 });
    const s = 300, P = rd.plan, sc = rd.scenes[0], hw = P.read(P.half, s);
    P.at(s, Math.min(hw + 1.3, P.read(P.room[1], s) - 1.15));
    const pos = new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z), yaw = Math.atan2(P.fx, P.fz) + 0.4;
    P.at(s - 7, hw - 1.5);
    ctx.camPos.set(P.x, rd.ground(P.x, P.z) + 2.2, P.z);
    ctx.camFwd.copy(pos).sub(ctx.camPos).normalize(); cc.camPos.copy(ctx.camPos); cc.camFwd.copy(ctx.camFwd);
    rd.notify("wreck", { pos, severity: 1, level: 2, fire: false, overturned: false, byPlayer: false, carIndex: 1, yaw });

    const m = new THREE.Matrix4(), here = new THREE.Vector3(), grip = new THREE.Vector3(), hand = new Float64Array(12);
    const dt = 1 / 30, frames = [0, 0];
    let miss = 0, separation = Infinity, torso = Infinity, arms = Infinity, lastGrip = 0, deploying = 0, premature = false;
    for (let i = 0; i < 150 / dt && !sc.loaded; i++) {
      cc.timeSec = ctx.timeSec += dt; cl.update(dt, cc); rd.update(dt, ctx);
      if (sc.lift === 2 && rd.sling.visible && rd.hardware.mesh.visible) deploying++;
      for (let k = 0; k < 2; k++) {
        const bar = sc.bars[k], c = rd.crew[bar.worker];
        if (sc.loaded && !bar.released) premature = true;
        if (!c || bar.t < 0.78 || bar.t > 2.38) continue;
        // Measure the drawn instance and the actual hand frames, independently
        // of the commanded pose and the controller's own contact test.
        rd.hardware.mesh.getMatrixAt(k * 13 + (bar.side < 0 ? 4 : 10), m);
        let spread = 0;
        for (const side of [1, -1]) {
          if (!cl.castHand(c.h, side > 0 ? "L" : "R", hand)) throw new Error("unposed handler");
          grip.set(0, 0, bar.side * side * 0.146 / 0.385).applyMatrix4(m);
          here.fromArray(hand, 9); miss = Math.max(miss, here.distanceTo(grip));
          spread += side * (here.x * Math.cos(c.yaw) - here.z * Math.sin(c.yaw));
        }
        separation = Math.min(separation, spread);
        const a = cl._castOf(c.h);
        torso = Math.min(torso, rd.space.fits(sc.index, a.fin, c.px, c.py, c.pz, c.yaw, c.scale, false));
        arms = Math.min(arms, rd.space.armGap);
        lastGrip = ctx.timeSec; frames[k]++;
      }
    }
    expect(sc.loaded).toBe(1);
    expect(deploying).toBeGreaterThan(90);
    expect(premature).toBe(false);
    expect(Math.min(...frames)).toBeGreaterThan(40);
    expect(miss).toBeLessThan(0.035);
    expect(separation).toBeGreaterThan(0.24);
    expect(Math.min(arms, torso)).toBeGreaterThan(0.03);
    expect(ctx.timeSec - lastGrip).toBeGreaterThan(0.55);
    expect(sc.bars[0].worker).not.toBe(sc.bars[1].worker);
    for (const b of sc.bars) {
      const c = rd.crew[b.worker];
      expect(rd.space.beyond(sc.index, c.px, c.pz)).toBeGreaterThanOrEqual(0.75);
      expect(c.slingHands).toBe("");
      expect(b.depth).toBeCloseTo(b.height - b.pin + 0.30);
    }
    rd.reset();
    expect(rd.sling.count + rd.hardware.mesh.count).toBe(0);
    rd.dispose();
  }, 60000);
});
