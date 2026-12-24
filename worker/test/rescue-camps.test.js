import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { loadModules, makeRig } from "../../tools/crew_clip.mjs";

let m, track, layout;
/** A car on its wheels behind the wall, in a camp, or null where there is no room for one. */
function overTheWall(site, player = true) {
  const R = makeRig(m, { track, layout, seed: 5 }), { rd, ctx, cc, THREE } = R, P = rd.plan;
  rd.prepare(); P.locate(site.pos[0], site.pos[2]);
  const s = P.s, side = P.lat >= 0 ? 1 : -1, far = Math.abs(P.lat) * 0.85, room = P.read(P.room[side > 0 ? 1 : 0], s), half = P.read(P.half, s);
  const fits = (l) => {
    P.at(s, side * l); const x = P.x, z = P.z;
    for (let r = 0; r < 3; r += 1.2) for (let a = 0; a < 6.28; a += 0.5) if (P.hit(x + r * Math.cos(a), z + r * Math.sin(a), 0.4)) return false;
    return true;
  };
  let lat = 0;
  for (let d = 0; d < 9 && !lat; d += 0.5) for (const l of [far + d, far - d]) if (!lat && l > room + 2 && fits(l)) lat = l;
  if (!lat) return null;
  P.at(s, side * lat);
  const x = P.x, z = P.z, gy = rd.ground(x, z), road = Math.atan2(P.fx, P.fz), pos = new THREE.Vector3(x, gy + 0.31, z), quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), road + 0.6);
  ctx.carPos.copy(pos); ctx.carQuat.copy(quat); ctx.partFlags = 0; ctx.carUpY = 1; ctx.runOver = true; ctx.isRace = false;
  P.at(s - 9, side * (half - 1.5)); ctx.camPos.set(P.x, gy + 3.4, P.z); ctx.camFwd.set(x - P.x, -2.6, z - P.z).normalize(); cc.camPos.copy(ctx.camPos); cc.camFwd.copy(ctx.camFwd);
  rd.notify("wreck", { pos, normal: null, severity: 1, level: 2, fire: false, overturned: false, byPlayer: player, carIndex: -1, quat, partFlags: 0 });
  return Object.assign(R, { x, z, wall: room, run(sec, each) { for (let t = 0; t < sec; t += 1 / 30) { ctx.timeSec += 1 / 30; cc.timeSec = ctx.timeSec; R.cl.update(1 / 30, cc); rd.update(1 / 30, ctx); if (each(t) === false) return t; } return Infinity; } });
}

describe("a car that went over the wall into a camp", () => {
  beforeAll(async () => {
    m = await loadModules();
    track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
    layout = m.buildWorldLayout(track);
  });

  it("gets help from its own side of the wall, within 40 s and by a way without jumps", () => {
    let tried = 0;
    for (const site of layout.raceDaySites.rvCamps) {
      const R = overTheWall(site);
      if (!R) continue;
      tried++;
      const { rd } = R, was = new Map();
      const t = R.run(60, () => {
        for (const c of rd.crew) {
          if (c.phase !== 3) { was.delete(c.id); continue; }
          const o = was.get(c.id);
          if (o && o.h === c.h) expect(Math.hypot(c.px - o.x, c.pz - o.z)).toBeLessThan(0.35);
          was.set(c.id, { h: c.h, x: c.px, z: c.pz });
        }
        return !rd.crew.some((c) => c.phase === 3 && c.there && Math.hypot(c.px - R.x, c.pz - R.z) < 3);
      });
      expect(rd.scenes[0].beyond).toBe(true);
      expect(t).toBeLessThan(40);
    }
    expect(tried).toBeGreaterThan(1);
  });

  it("the doctor who is there already is not put into the medical car when it comes", () => {
    const site = layout.raceDaySites.rvCamps.find((s) => overTheWall(s)), R = overTheWall(site), { rd } = R; let doctor = null, h = 0, bad = 0;
    R.run(70, () => {
      const c = rd.scenes[0].jobs[4];
      if (c && !doctor) { doctor = c; h = c.h; }
      if (doctor && doctor.h === h && doctor.scene && doctor.phase !== 3) bad++;
    });
    expect(doctor).toBeTruthy(); expect(bad).toBe(0);
  });
});
