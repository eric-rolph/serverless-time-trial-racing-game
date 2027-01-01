// From the strap on the hook to the car on the truck: nobody waits for nobody, a strap hangs like a strap, four wheels are tied down, what the driver threw out
// of the cockpit is picked up, the warning light stays on the car, and a car that still rolls is left alone.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";

let m; const rigs = {};
beforeAll(async () => { m = await loadModules(); });
function rig(name) {
  if (rigs[name]) return rigs[name];
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer); return (rigs[name] = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }));
}
function onRoad(rd, n, lat, turn) { const P = rd.plan; rd.prepare(); P.at(P.len * ((n * 0.618 + 0.1) % 1), lat); const road = Math.atan2(P.fx, P.fz); return { x: P.x, z: P.z, yaw: road + turn, road }; }
function atBarrier(rd, i) {
  const P = rd.plan; rd.prepare(); const s = (P.len * ((i * 0.61803) % 1) + 40) % P.len, side = i & 1 ? 1 : -1, way = ["nose", "tail", "flank"][i % 3], lat = side * Math.max(0, P.read(P.room[side > 0 ? 1 : 0], s) - (way === "flank" ? 1.0 : 2.55) - [0, 0.2, 0.5][Math.floor(i / 3) % 3]); P.at(s, lat);
  const road = Math.atan2(P.fx, P.fz); return { x: P.x, z: P.z, road, yaw: way === "flank" ? road + 0.1 : road + side * (way === "nose" ? 1 : -1) * (Math.PI / 2 - 0.15) };
}
function rescue(R, i, p, each) {
  const rd = R.rd, note = rd.notify;
  rd.notify = (k, d) => { if (k === "wreck") { d.pos.set(p.x, rd.ground(p.x, p.z) + 0.31, p.z); d.quat.setFromAxisAngle(new m.THREE.Vector3(0, 1, 0), p.yaw); R.ctx.carPos.copy(d.pos); R.ctx.carQuat.copy(d.quat); R.ctx.camPos.set(p.x - Math.sin(p.road) * 9, d.pos.y + 3, p.z - Math.cos(p.road) * 9); } return note.call(rd, k, d); };
  try { return measure(R, i, { kind: { ...crashKind(1), pose: "on wheels", level: 2, fire: false, worldFire: false, two: false, player: true, fps: 30, lost: 0 }, every: 9, each: (t) => { if (rd.scenes[0].on) each(rd.scenes[0], t); } }); } finally { rd.notify = note; }
}
const PLACES = [3, 8, 16, 22, 29, 34];

describe("between the strap and the deck", () => {
  it.each(["rot-916939", "gp"])("the car is off the ground within twenty seconds of the strap on the hook, %s", (name) => {
    const R = rig(name), late = [];
    for (const i of PLACES) { let on = 0, up = 0; rescue(R, i, atBarrier(R.rd, i), (q, t) => { if (q.lift === 3 && q.rig.released && !on) on = t; if (q.lift >= 4 && !up) up = t; }); if (!on || !up || up - on > 20) late.push([i, +on.toFixed(0), +up.toFixed(0)]); }
    expect(late).toEqual([]);
  }, 240_000);

  it("the strap hangs: no arch over its higher end, no corner sharper than a right angle, four straps before the truck drives", () => {
    const R = rig("rot-916939"), { rd } = R, G = rd.gear, draw = G.strap; let arch = 0, bend = 0, sc = null, n = 0, tied = 0;
    G.strap = function (p, k, ...a) {
      if (sc && sc.rig.state > 2 && k > 4 && a[3]?.cloth?.[1] === 0.30) { n++; const e = Math.max(p[1], p[k * 3 - 2]); for (let i = 1; i < k - 1; i++) { arch = Math.max(arch, p[i * 3 + 1] - e); const d = (q) => [0, 1, 2].map((j) => p[q * 3 + 3 + j] - p[q * 3 + j]), u = d(i - 1), v = d(i), l = Math.hypot(...u) * Math.hypot(...v); if (l > 1e-5) bend = Math.max(bend, Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / l))) * 180 / Math.PI); } }
      return draw.call(this, p, k, ...a);
    };
    try { rescue(R, 0, onRoad(rd, 0, -3.5, -0.9), (q) => { sc = q; if (q.lift === 9) tied = Math.max(tied, q.lash.filter((l) => l.s > 1).length); }); } finally { G.strap = draw; }
    expect(n).toBeGreaterThan(100); expect(arch).toBeLessThan(0.2); expect(bend).toBeLessThan(90); expect(tied).toBe(4);
  }, 60_000);

  it("the pad from round the cockpit lies still and is taken along", () => {
    const R = rig("rot-916939"), { rd } = R; let low = 9, high = -9, lay = 0, end = 1;
    rescue(R, 1, onRoad(rd, 1, 2, 0.3), (q) => {
      const P = rd.drivers.actors[0].on ? rd.drivers.actors[0].m?.props : null, h = P?.headrest; if (!h) return; const loose = h.on && h.f === 0 && !h.fall && !q.litter.held && !q.litter.put.some((p) => p.o); end = loose ? 1 : 0; if (!loose) return;
      const y = h.p[1] - rd.ground(h.p[0], h.p[2]); low = Math.min(low, y); high = Math.max(high, y); lay++;
    });
    expect(lay).toBeGreaterThan(30); expect(high - low).toBeLessThan(0.02); expect(low).toBeGreaterThan(0); expect(end).toBe(0);
  }, 60_000);

  it("the blue light goes with the car on the hook and is out when it has been tied down", () => {
    const R = rig("rot-916939"), { rd } = R, L = rd.lights, lamp = L.medical; let worst = 0, hung = 0, late = 0, sc = null;
    L.medical = function (e, ...a) { if (sc?.posed) { worst = Math.max(worst, Math.hypot(e[12] - sc.P.x, e[14] - sc.P.z), Math.abs(e[13] - sc.P.y) - 0.45); if (sc.loaded === 1) hung++; if (sc.lift >= 9) late++; } return lamp.call(this, e, ...a); };
    try { rescue(R, 2, onRoad(rd, 2, 0, 0.5), (q) => { q.severity = 1; q.model ??= { visible: true, matrixWorld: new m.THREE.Matrix4().setPosition(q.pos.x, q.pos.y, q.pos.z) }; sc = q; }); } finally { L.medical = lamp; }
    expect(hung).toBeGreaterThan(20); expect(worst).toBeLessThan(0.01); expect(late).toBe(0);
  }, 60_000);
});

describe("a car that rolls down a slope", () => {
  it("nobody goes near it and nobody is in its way before it stands", () => {
    const track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/rot-916937/track.bin", import.meta.url))).buffer), R = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }), { rd, cl, ctx, cc, THREE } = R, P = rd.plan, up = new THREE.Vector3(0, 1, 0);
    const fall = (s) => { P.at(s + 2, 1.5); const a = rd.ground(P.x, P.z); P.at(s - 2, 1.5); return (rd.ground(P.x, P.z) - a) / 4; }; let s = 0, best = 9; for (let q = 0; q < P.len; q += 8) { const e = Math.abs(fall(q) - 0.04); if (e < best) { best = e; s = q; } }
    let v = 0, held = 0, near = 1e9; const put = () => { P.at(s, 1.5); ctx.carPos.set(P.x, rd.ground(P.x, P.z) + 0.31, P.z); ctx.carQuat.setFromAxisAngle(up, Math.atan2(P.fx, P.fz)); ctx.carVel.set(P.fx * v, 0, P.fz * v); }; put();
    P.at(s - 9, -4); ctx.camPos.set(P.x, rd.ground(P.x, P.z) + 3, P.z); ctx.camFwd.copy(ctx.carPos).sub(ctx.camPos).normalize(); cc.camPos.set(P.x, 40, P.z); cc.camFwd.set(0, -1, 0.1).normalize(); ctx.isRace = false; rd.notify("wreck", { pos: ctx.carPos.clone(), quat: ctx.carQuat.clone(), severity: 1, level: 2, fire: false, overturned: false, byPlayer: true, carIndex: -1 });
    for (let t = 0, rolled = 0; t < 200 && !held; t += 1 / 30) {
      ctx.timeSec += 1 / 30; cc.timeSec = ctx.timeSec; ctx.runOver = true; if (rd.wreckPose[0].active) held = t;
      else { v = Math.max(0, v + (fall(s) * 9.81 - 0.12 * Math.sign(v)) / 30 - (rolled > 120 ? 0.15 : 0)); s += v / 30; rolled += v / 30; put(); }
      cl.update(1 / 30, cc); rd.update(1 / 30, ctx); if (v > 0.3) for (const c of rd.crew) if (c.phase === 3) near = Math.min(near, Math.hypot(c.px - ctx.carPos.x, c.pz - ctx.carPos.z));
    }
    rd.dispose(); expect(held).toBeGreaterThan(5); expect(near).toBeGreaterThan(10);
  }, 60_000);
});
