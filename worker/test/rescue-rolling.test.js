// A car that is not at rest when its crew comes: nobody goes to it, nobody runs to and fro, and everybody is let in once it stands.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { loadModules, makeRig } from "../../tools/crew_clip.mjs";

let m, track, layout;
beforeAll(async () => {
  m = await loadModules();
  track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
  layout = m.buildWorldLayout(track);
});
const NAME = { 16: "clear", 17: "check", 18: "wedge" };
/** legs: [seconds, metres a second along the road]. Returns who came how near, and how the scene went. */
export function rolling(legs, { s0 = 300, lat = 1.5, over = false, seed = 5, watch = null, fps = 30 } = {}) {
  const R = makeRig(m, { track, layout, seed }), { rd, cl, ctx, cc, THREE } = R, P = rd.plan, dt = 1 / fps, up = new THREE.Vector3(0, 1, 0), log = { near: 1e9, inWay: 0, walks: new Map(), safe: [], tasks: new Set(), stopped: 1e9, t: 0, moved: 0 };
  let s = s0, v = 0, called = false; const put = () => { P.at(s, lat); ctx.carPos.set(P.x, rd.ground(P.x, P.z) + 0.31, P.z); ctx.carQuat.setFromAxisAngle(up, Math.atan2(P.fx, P.fz)); ctx.carVel.set(P.fx * v, 0, P.fz * v); };
  put(); P.at(s0 - 9, -4); ctx.camPos.set(P.x, rd.ground(P.x, P.z) + 3, P.z); ctx.camFwd.copy(ctx.carPos).sub(ctx.camPos).normalize(); cc.camPos.set(P.x, 40, P.z); cc.camFwd.set(ctx.carPos.x - P.x, -40, ctx.carPos.z - P.z).normalize();
  ctx.isRace = false; const busy = new Map();
  for (const [sec, speed] of legs) for (let k = 0; k < sec / dt; k++) {
    v = speed; s += v * dt; put(); log.t += dt; ctx.timeSec += dt; cc.timeSec = ctx.timeSec; ctx.runOver = over;
    if (!called) { called = true; rd.notify("wreck", { pos: ctx.carPos.clone(), quat: ctx.carQuat.clone(), severity: 1, level: 2, fire: false, overturned: false, byPlayer: true, carIndex: -1 }); }
    if (over && rd.wreckPose[0].active) { const w = rd.wreckPose[0]; s = s0 + P.gap(s0, (P.locate(w.pos.x, w.pos.z), P.s)); } // drawn where the crew holds it
    cl.update(dt, cc); rd.update(dt, ctx);
    const sc = rd.scenes[0]; if (!sc.on) continue;
    for (const c of rd.crew) if (c.phase === 3) {
      const d = Math.hypot(c.px - ctx.carPos.x, c.pz - ctx.carPos.z), was = busy.get(c.job) ?? { goal: null, x: c.px, z: c.pz }; log.tasks.add(NAME[c.task] ?? c.task);
      if (sc.still.moving && sc.still.t > 6 && k * dt > 2.5) { log.near = Math.min(log.near, d); if (sc.still.gap(c.px, c.pz) < 1.2) log.inWay++; }
      if (c.task === 16 && !c.there && !c.scanning && c.now > 0.3) { const L = log.walks.get(c.job) ?? { n: 0, on: false }; if (!L.on) { L.n++; L.on = true; } log.walks.set(c.job, L); } else { const L = log.walks.get(c.job); if (L && (c.there || c.task !== 16)) L.on = false; }
      busy.set(c.job, was);
    }
    if (sc.still.moving) for (const q of rd.vehicles) if (q.state === 1 && q.v < 0.2 && q.t > 1) log.stopped = Math.min(log.stopped, Math.hypot(q.x - ctx.carPos.x, q.z - ctx.carPos.z) - q.spec.L / 2);
    if (sc.safe !== log.isSafe) { log.isSafe = sc.safe; log.safe.push([+log.t.toFixed(1), sc.safe]); }
    watch?.(log.t, R, sc, s);
  }
  log.R = R; log.s = s; log.walked = Math.max(0, ...[...log.walks.values()].map((w) => w.n));
  return log;
}

describe("a car that is not at rest", () => {
  it.each([300, 1200])("creeping off while they work at it: at the first movement everybody near it goes straight away from it (at %i m)", (s0) => {
    const r = rolling([[45, 0], [14, 0.3]], { s0 }); // near: from 2.5 s after it began to move
    expect(r.near).toBeGreaterThan(5); expect(r.inWay).toBe(0); r.R.rd.dispose();
  }, 60_000);

  it.each([[0.3, 20], [1, 14], [3, 8], [8, 4]])("rolling on at %f m/s: nobody goes near it, and when it stands one looks, wedges it and waves the others in", (v, sec) => {
    const r = rolling([[16, 0], [sec, v], [32, 0]]);
    const ends = r.safe.filter((q) => q[1]).map((q) => q[0]);
    expect(r.near).toBeGreaterThan(3.2); expect(r.inWay).toBe(0);
    expect(r.walked).toBeLessThanOrEqual(2);
    expect(ends.at(-1)).toBeGreaterThan(16 + sec + 3.4);
    expect(r.R.rd.scenes[0].wedges.filter((w) => w.on).length).toBe(2);
    r.R.rd.dispose();
  }, 60000);

  it("somebody who plays with the pedals sees a raised hand, and nobody running to and fro", () => {
    let hand = 0, most = 0;
    const r = rolling([[13, 0], [2, 1], [4, 0], [2, 1], [5, 0], [2, 1], [6, 0], [2, 1], [30, 0]], { watch: (t, R, sc) => { for (const c of R.rd.crew) if (c.act === "HALT") hand += 1 / 30; most = Math.max(most, sc.still.starts); } });
    expect(most).toBeGreaterThan(3); expect(hand).toBeGreaterThan(5);
    expect(r.walked).toBeLessThanOrEqual(2); expect(r.near).toBeGreaterThan(3.2);
    expect(r.safe.at(-1)[1]).toBe(true);
    r.R.rd.dispose();
  }, 60000);

  it("a car with nobody at the pedals is stopped with wedges and stays where it is drawn", () => {
    const at = []; // it creeps down the road at 0.7 m/s once help is there, and the simulation never stops it
    const r = rolling([[9, 0], [60, 0.7]], { over: true, watch: (t, R, sc) => { const w = R.rd.wreckPose[0]; if (w.active) at.push([t, w.pos.x, w.pos.z]); } });
    expect(at.length).toBeGreaterThan(200);
    const a = at[at.length >> 1], b = at.at(-1); expect(Math.hypot(a[1] - b[1], a[2] - b[2])).toBeLessThan(0.02);
    expect(r.R.rd.scenes[0].wedges.filter((w) => w.on).length).toBe(2);
    r.R.rd.dispose();
  }, 60000);

  it("vehicles on their way stop short of a car that rolls, and find the place where it stands", () => {
    const r = rolling([[4, 0], [10, 2], [40, 0]]);
    const v = r.R.rd.vehicles.find((q) => q.state === 2 && q.kind === "firePickup"), c = r.R.ctx.carPos;
    expect(r.stopped).toBeGreaterThan(7); expect(v).toBeTruthy();
    const d = Math.hypot(v.x - c.x, v.z - c.z); expect(d).toBeGreaterThan(6); expect(d).toBeLessThan(24);
    r.R.rd.dispose();
  }, 60000);
});
