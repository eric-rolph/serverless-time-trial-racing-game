// A car retires while the others race on: real rivals, real crews, no picture. Nobody of the field may come to a stand behind a rescue vehicle, and the wreck
// is taken away even when it stands on the grid among other cars that will not start again, or when a second car breaks down beside the first.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadModules, makeRig } from "../../tools/crew_clip.mjs";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { ClosedLanes } from "../public/js/closed-lane.js";

const DT = 1 / 400, N = 13, random = Math.random, places = new Map();
let m;
beforeAll(async () => { m = await loadModules(); });
afterAll(() => { Math.random = random; });
const load = (name) => { if (!places.has(name)) { const track = m.parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer); places.set(name, { track, layout: m.buildWorldLayout(track) }); } return places.get(name); };
/** How far two boxes on the ground are apart, below 0: they overlap. */
function gap(ax, az, ay, al, aw, bx, bz, by, bl, bw) {
  let best = -1e9; const reach = (h, l, w, x, z) => l * Math.abs(Math.sin(h) * x + Math.cos(h) * z) + w * Math.abs(Math.cos(h) * x - Math.sin(h) * z);
  for (const y of [ay, by]) for (const q of [0, 1]) { const x = q ? Math.cos(y) : Math.sin(y), z = q ? -Math.sin(y) : Math.cos(y); best = Math.max(best, Math.abs((bx - ax) * x + (bz - az) * z) - reach(ay, al, aw, x, z) - reach(by, bl, bw, x, z)); }
  return best;
}
/** place(M): puts cars somewhere before the first of them breaks down; second: [seconds later, index, where]. */
function race(name, { seed, out, wait, place = null, dead = [], second = null, seconds = 620 }) {
  let a = seed; Math.random = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  const { track, layout } = load(name), R = makeRig(m, { track, layout, seed }), { rd, ctx, cc } = R, V = m.THREE;
  const M = new AIRaceManager(track, { pitLane: null, sampleGroundHeight: layout.sampleGroundHeight, onIncident: (e) => { if (e.type === "ai_stopped") rd.notify("wreck", { pos: new V.Vector3(...e.pos), normal: null, severity: e.severity, level: 2, fire: false, overturned: false, byPlayer: false, hasCar: true, carIndex: e.index, quat: new V.Quaternion().setFromAxisAngle(new V.Vector3(0, 1, 0), M.cars[e.index].yaw), partFlags: 0 }); } });
  M.setWorldColliders(layout.worldColliders); M.setupRace(buildLocalFallbackGrid({ gridSize: 6, laps: 30, skill: 0.85 }), { laps: 30, gridSize: 6 }); M.goGreen(); M.callSafetyCar = () => false; // it comes out of a pit lane, and there is none here
  const far = { pos: [0, -200, 0], linVel: [0, 0, 0], quat: [0, 0, 0, 1] }; ctx.carPos.set(0, -200, 0); ctx.isRace = true; cc.camPos.set(0, 60, 0); ctx.camPos.copy(cc.camPos);
  const S = { stood: 0, near: 9, taken: new Set() }, still = new Map(), want = new Set([out]); let t = 0, t0 = Infinity;
  while (t < t0 + seconds && t < 900) {
    for (let k = 0; k < N; k++) M.stepPhysics(DT, null, far, false, 0); const dt = N * DT; t += dt;
    if (t0 === Infinity && t > wait) { place?.(M); M._retire(M.cars[out], out, 1, 0, 0, 0, true); t0 = t; }
    if (second && t > t0 + second[0]) { const i = second[1]; Object.assign(M.cars[i], second[2]); M._retire(M.cars[i], i, 1, 0, 0, 0, true); want.add(i); second = null; }
    if (t0 < Infinity) for (const i of dead) Object.assign(M.cars[i], { v: 0, vLat: 0, stoodSec: 60, backing: 0, launchElapsed: -1e9 });
    const eye = rd.scenes.find((s) => s.on)?.pos ?? ctx.carPos;
    ctx.rivals = M.cars.filter((c) => c.wreck !== 3 && !(c.retired && c.v < 1)).map((c) => ({ pos: new V.Vector3(...c.pos), speed: c.v, yaw: c.yaw, d: Math.hypot(c.pos[0] - eye.x, c.pos[2] - eye.z) })).sort((x, y) => x.d - y.d); cc.rivals = ctx.rivals.slice(0, 4);
    ctx.timeSec += dt; cc.timeSec = ctx.timeSec; R.cl.update(dt, cc); rd.update(dt, ctx); M.setRescueCaution(rd.caution); M.setObstacles(rd.obstacles, dt); M.setClosures(rd.closures);
    for (const w of rd.wreckPose) { if (w.byPlayer || w.carIndex < 0) continue; if (w.removed) { M.removeWreck(w.carIndex); S.taken.add(w.carIndex); } else if (w.active) M.setWreckPose(w.carIndex, w.pos, w.quat); }
    if (t0 === Infinity) continue;
    M.cars.forEach((c, i) => {
      if (c.retired || dead.includes(i) || c.pitPhase !== "track") return; let d = 99;
      for (const v of rd.vehicles) if (v.state) d = Math.min(d, gap(c.pos[0], c.pos[2], c.yaw, 2.6, 1.0, v.x, v.z, v.yaw, v.spec.L / 2, v.spec.W / 2));
      S.near = Math.min(S.near, d); const s = c.v < 0.5 && d < 30 ? (still.get(i) ?? 0) + dt : 0; still.set(i, s); S.stood = Math.max(S.stood, s);
    });
    if (!rd.active && !rd.queue.some((q) => q.on) && !second && t - t0 > 20) break;
  }
  S.left = [...want].filter((i) => !S.taken.has(i)); rd.reset(); Math.random = random; return S;
}

describe("a rescue in the middle of a race", () => {
  it.each([["rot-916939", 4], ["rot-916937", 1], ["gp", 6]])("%s: the field goes past in the open lane and the wreck is taken away", (name, i) => {
    const S = race(name, { seed: 11 + i * 7, out: i % 5, wait: 8 + (i * 13.7) % 70 });
    expect(S.left).toEqual([]); expect(S.stood).toBeLessThan(5); expect(S.near).toBeGreaterThan(0.2);
  }, 240_000);

  it.each([1, 2, 3])("on the grid among %i cars that will not start again, with a second breakdown beside it", (near) => {
    const base = 27, lat = 2.6, dead = Array.from({ length: near }, (_, k) => k + 1);
    const S = race("rot-916939", { seed: 8 + near, out: 0, wait: 12, dead, second: [50, 4, { s: base + 11, lat: -lat, v: 0.2 }], place: (M) => {
      for (const k of dead) Object.assign(M.cars[k], { s: base + [-9, 8, -5][k - 1], lat: [lat + 0.6, lat - 1.5, -3.2][k - 1], v: 0, vLat: 0 }); Object.assign(M.cars[0], { s: base, lat, v: 0.1, vLat: 0 });
    } });
    expect(S.left).toEqual([]);
  }, 240_000);
});

describe("one closed stretch of the road", () => {
  let L; beforeEach(() => { L = new ClosedLanes(); });
  it("sends a car to the free side early, slows it beside the crews and lets it go behind them", () => {
    L.set([{ on: true, s0: 300, len: 40, free: 1, edge: 0.5 }]);
    const at = (pos, lat, v) => { const near = L.look(pos, lat, v, 0, 6, 5, 2000, false, false); return { near, lat: L.lat, cap: L.cap, clear: L.clear }; };
    expect(at(100, 0, 60).near).toBe(false);
    const before = at(260, 0, 20), beside = at(320, 2.6, 20), stuck = at(290, -3, 3), after = at(360, 2.6, 20);
    expect(before.lat).toBeGreaterThan(2.2); expect(before.clear).toBe(false); // half a car and a good stride off the edge
    expect(beside.clear).toBe(true); expect(beside.cap).toBeLessThanOrEqual(20); expect(stuck.cap).toBeLessThan(4); expect(after.near).toBe(false);
  });
});
