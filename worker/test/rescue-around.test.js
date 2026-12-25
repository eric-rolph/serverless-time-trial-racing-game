import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { crash, crashKind, loadModules, makeRig } from "../../tools/crew_clip.mjs";

let m, track, layout;
/** One crash and what goes on round it. */
function scene(n, kind, seed = 5) {
  const R = makeRig(m, { track, layout, seed }), C = crash(R, n, { pose: "on wheels", level: 2, player: false, lost: 0, fps: 30, ...kind });
  const run = (sec, each = null) => { for (let t = 0; t < sec; t += 1 / 30) { R.ctx.timeSec += 1 / 30; R.cc.timeSec = R.ctx.timeSec; R.cl.update(1 / 30, R.cc); R.rd.update(1 / 30, R.ctx); if (each && each(t) === false) return t; } return sec; };
  return { ...R, C, run, S: R.rd.space };
}
const crewOnFoot = (rd) => rd.crew.filter((c) => c.phase > 1 && c.phase < 5);

describe("what the crews know about", () => {
  beforeAll(async () => {
    m = await loadModules();
    track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url))).buffer);
    layout = m.buildWorldLayout(track);
  });

  it("a wreck that is pushed a little: they work where it is now", () => {
    const r = scene(2, { player: true });
    r.run(8);
    const x = r.ctx.carPos.x, sc = r.rd.scenes[0];
    for (let k = 0; k < 40; k++) { r.ctx.carPos.x += 0.01; r.run(0.04); } // slower than a car that drives
    expect(r.ctx.carPos.x - x).toBeCloseTo(0.4, 6);
    expect(Math.abs(sc.pos.x - r.ctx.carPos.x)).toBeLessThan(0.05);
    expect(Math.abs(r.S.wrecks[0].x - r.ctx.carPos.x)).toBeLessThan(0.05);
    expect(sc.on).toBe(true);
  });

  it("the second car has its nose, whatever the first one has lost", () => {
    const r = scene(2, { player: true, lost: 1 << 2 | 1 << 10 }), { pos } = r.C;
    r.run(1);
    expect(r.S.wrecks[0].flags & 4).toBe(4);
    r.rd.notify("wreck", { pos: new THREE.Vector3(pos.x + 5, pos.y, pos.z), normal: null, severity: 1, level: 2, fire: false, overturned: false, byPlayer: false, carIndex: 3, yaw: 0 });
    r.run(1);
    expect(r.S.wrecks[2].on).toBe(true);
    expect(r.rd.queue[0].flags).toBe(0);
    expect(r.S.wrecks[2].flags).toBe(0);
  });

  it("every car that stands near, where it really stands", () => {
    const r = scene(4), at = r.C.pos, car = (dx, dz, yaw) => ({ m: { visible: true, position: new THREE.Vector3(at.x + dx, at.y, at.z + dz), quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) }, speed: 0, n: 1, mine: false, ghost: false });
    r.rd.drivers._watch = () => {}; // the list by hand
    r.rd.drivers.seenCars = [car(2.1, 0, 0.7), car(0, 9, 0), car(0, 110, 0), car(0, 0.3, 0), { ...car(9, 0, 0), speed: 20 }, { ...car(-9, 0, 0), ghost: true }];
    r.run(0.5);
    const boxes = r.S.boxes.filter((b) => b.on && b.id > 481 && b.id < 490);
    expect(boxes.length).toBe(2); // not the wreck itself, not one far off, nor one that drives, nor a ghost
    expect(r.S.thing(at.x + 2.1 + Math.sin(0.7) * 2, at.z + Math.cos(0.7) * 2, 1)).toBeLessThan(0);
  });

  it("visitors and flag marshals: nobody walks through them", () => {
    const r = scene(6), { cl, rd } = r, guests = [];
    let near = 9, seen = 0;
    r.run(60, () => {
      const crew = crewOnFoot(rd);
      if (guests.length < 3 && crew.length > guests.length) { // somebody stands right on the way of the next one
        const c = crew[crew.length - 1], w = c.wayN > c.wayI ? [c.way[c.wayI * 2], c.way[c.wayI * 2 + 1]] : [c.x, c.z], d = Math.hypot(w[0] - c.px, w[1] - c.pz);
        if (d > 3) { const x = c.px + (w[0] - c.px) / d * 2.2, z = c.pz + (w[1] - c.pz) / d * 2.2; guests.push(cl._actors[cl.castClaim("GUEST", x, rd.ground(x, z), z, 0, { seed: 9 + guests.length, group: 7 }) & 255]); }
      }
      for (const a of guests) { if (r.S._body(800 + cl._actors.indexOf(a))) seen++; for (const c of crew) if (c.phase === 3) near = Math.min(near, Math.hypot(c.px - a.x, c.pz - a.z)); }
    });
    expect(guests.length).toBe(3);
    expect(seen).toBeGreaterThan(100);
    expect(near).toBeGreaterThan(0.42);
  });

  it("look the driver in the face, not over his head", () => {
    let looks = 0;
    for (const n of [4, 9, 53, 3]) {
      const r = scene(n, crashKind(n));
      r.run(120, () => {
        const D = r.rd.drivers.state(0);
        if (D.done) return false;
        if (!D.out) return;
        for (const c of crewOnFoot(r.rd)) {
          const a = r.cl._actors[c.h & 255];
          if (c.moving || Math.hypot(c.px - D.x, c.pz - D.z) > 1.9 || !(c.lookK > 0)) continue;
          looks++;
          expect(a.fin[3], `${c.act} at ${r.ctx.timeSec.toFixed(1)} s`).toBeGreaterThan(-0.55); // up
        }
      });
    }
    expect(looks).toBeGreaterThan(60);
  });
});
