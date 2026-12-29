import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { DrawnWreck, loadModules, makeRig, overlaps, solidsNear } from "../../tools/crew_clip.mjs";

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

  it.each([36, 120])("keeps the medic and marshal in the aisle when GP bay 2240 is blocked at %i Hz", (hz) => {
    // Two poses from a 36 m/s overflight of GP rail 970. The sloping wreck
    // shifts another half metre after the call. The crew must approach it
    // without repeatedly booking a spot across the unbroken rail.
    const R = makeRig(m, { track, layout, seed: 5 }), { rd, cl, ctx, cc, THREE } = R;
    const pos = ctx.carPos.set(-29.6003, -0.1481, -14.9253), quat = ctx.carQuat.set(0.0207, -0.9698, 0.1063, -0.2184).normalize();
    const from = pos.clone(), turn = quat.clone(), end = new THREE.Vector3(-29.1663, -0.3173, -14.6931);
    const rest = new THREE.Quaternion(0.1259, -0.8371, 0.2168, -0.4863).normalize();
    ctx.partFlags = 3319; ctx.isRace = false;
    const data = { pos, quat, level: 2, severity: 1, byPlayer: true, carIndex: -1, partFlags: ctx.partFlags, fire: false, overturned: false };
    const wreck = new DrawnWreck(R, { data }), solids = solidsNear(R, end.x, end.z);
    const dt = 1 / hz, prev = new Map(), reached = new Set();
    let reversals = 0, through = 0, under = 0, peak = 0, turnRate = 0, worst = "";
    for (let i = 0; i < hz * 24; i++) {
      const t = i * dt, q = Math.min(1, t / 3.2);
      pos.lerpVectors(from, end, q); quat.slerpQuaternions(turn, rest, q);
      ctx.carUpY = 1 - 2 * (quat.x ** 2 + quat.z ** 2);
      ctx.timeSec = cc.timeSec = t; ctx.runOver = t >= 7;
      if (t < 10) ctx.camPos.set(-32.24 - 2.45 * q, 3.3, -9.24 - 2.66 * q);
      else ctx.camPos.set(-40.02, 3.12, -16.34);
      ctx.camFwd.subVectors(pos, ctx.camPos).normalize(); cc.camPos.copy(ctx.camPos); cc.camFwd.copy(ctx.camFwd);
      if (!i) rd.notify("wreck", data);
      cl.update(dt, cc); rd.update(dt, ctx);
      for (const c of rd.crew) {
        if (c.phase !== 3 || c.job !== 0 && c.job !== 4) continue;
        const p = prev.get(c.h), vx = p ? (c.px - p.x) / dt : 0, vz = p ? (c.pz - p.z) / dt : 0;
        if (p) {
          if (vx * p.vx + vz * p.vz < -0.08) reversals++;
          const d = c.yaw - p.yaw;
          turnRate = Math.max(turnRate, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) / dt);
        }
        peak = Math.max(peak, Math.hypot(vx, vz));
        prev.set(c.h, { x: c.px, z: c.pz, yaw: c.yaw, vx, vz });
        // A through path under the bottom step would appear to meet the
        // fence test, but put a responder's head through the seating deck.
        if (Math.abs(c.px) < 32.15 && c.pz < -16.5) under++;
        if (c.pz >= -13.85 || c.task >= 0 && !c.scanning && c.z >= -13.85) through++;
        if (c.there && c.task >= 0 && Math.hypot(c.px - pos.x, c.pz - pos.z) < 5) reached.add(c.job);
      }
      wreck.update();
      overlaps(R, [wreck], solids, (_, depth, limit, group, part, a) => {
        if (depth > limit && !a.driver && part.includes("stand_panel")) worst ||= `${a.name} ${part} at ${t} s`;
      });
    }
    expect(rd.scenes[0].beyond).toBe(true);
    expect(through).toBe(0);
    expect(under).toBe(0);
    expect(reached).toEqual(new Set([0, 4]));
    expect(reversals).toBe(0);
    expect(peak).toBeLessThan(5);
    expect(turnRate).toBeLessThan(3.5);
    expect(worst).toBe("");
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
