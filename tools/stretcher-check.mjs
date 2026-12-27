#!/usr/bin/env node
// node tools/stretcher-check.mjs report.json [--extra]
// Take measurements in the bed frame on two tracks and both sides of the car.
// The helmet, chest and camera checks use the actual selected shot.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crashKind, loadModules, makeRig, measure, Person, readPerson } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";
import { AT } from "../worker/public/js/driver-figure.js";
const here = path => new URL(path, import.meta.url);
const m = await loadModules(fileURLToPath(here("../")));
const tracks = ["gp", "club"].map(name => {
  const file = readFileSync(here("../assets/tracks/" + name + "/track.bin"));
  const track = m.parseTrack(Uint8Array.from(file).buffer);
  return { name, track, layout: m.buildWorldLayout(track) };
});
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const extra = process.argv.includes("--extra");
// Each set has three drivers lifted normally and three who were trapped.
const series = (extra ? [[1, 131], [0, 126], [1, 105], [0, 120], [1, 110], [0, 108]] :
  [[0, 100], [1, 109], [0, 106], [1, 112], [1, 100], [0, 119]]).map(([i, n], a) => [i, n, (a === 2 || a === 3 || a === 5) ? "trapped" : "back"]);
const roles = ["aid", "f1", "m4", "m1", "m2"];
const cam = { position: { set() { } }, up: { set() { } }, lookAt() { } };
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
function run([i, n, name], fps) {
  const rig = makeRig(m, { ...tracks[i], seed: 5 + i });
  const kind = { ...crashKind(n * 2), pose: "on wheels", level: 2, hurt: HURT[name], fire: false, worldFire: false, two: false, player: true, fps };
  const frames = [], cast = new Person(), show = "onto the stretcher";
  const result = measure(rig, n, { kind, seconds: 54, every: 1 / fps, each(t, dt) {
      const S = rig.rd.medical;
      if (!S.live || !S.m || S.shot?.name !== show)
        return;
      S.camera(cam, dt);
      if (S.shot?.name !== show)
        return;
      const d = S.m, b = d.body, F = d.frames[AT.OTHER], side = S.at.side;
      function bed(p) { const v = [0, 0, 0]; F.into(v, p); v[0] *= side; return v; }
      const point = (fr, ...p) => { const v = [0, 0, 0]; d.frames[fr].out(v, p); return bed(v); };
      const helmet = point(AT.HEAD, 0, .045, .005), hips = bed(b.pelvis), CEN = point(AT.CHEST, 0, 0, .12);
      const tips = range(19, j => point(AT.CHEST, 0, -.44 + .98 * j / 18, -.172));
      // Pillow height and board underside use the deployed kit dimensions.
      const pad = ([, y, z]) => y - (Math.abs(z + .8) < .135 ? .044 : 0);
      const gap = Math.min(...tips.map(pad));
      const limb = [0, 1].map(j => {
        const l = b.limbs[side > 0 ? j : 1 - j];
        return { k: bed(l.kneeAt), a: bed(l.ankle), s: bed(l.sole), t: bed(b.pos[l.b.toe]), short: l.legShort };
      });
      let rails = 1;
      const crew = {}, mass = {};
      for (const p of S.people) {
        if (!p.used || !p.shown || !p.actor?.posed || p.actor.zeroed)
          continue;
        const { C } = readPerson(rig.cl, p.actor, cast);
        const find = (k, t = .5) => bed(range(3, i => C[k * 7 + i] * (1 - t) + C[k * 7 + 3 + i] * t));
        mass[p.name0] = [find(0), find(1), find(3), find(11, 1), find(14, 1)];
        for (const j of [10, 11, 12, 13, 14, 15])
          for (const alpha of [0, .25, .5, .75, 1]) {
            const pt = find(j, alpha), [x, y, z] = pt;
            // Signed distance to the nearest rail and upholstered edge.
            const end = Math.max(0, -1.19 - z, z - 1.25);
            const e = Math.hypot(Math.abs(x) - .285, y + .055, end) - C[7 * j + 6] - .0155;
            const side = Math.hypot(Math.abs(x) - .246, y + .004, Math.max(0, -.78 - z, z - .94)) - C[7 * j + 6] - .026;
            const r = Math.min(e, side);
            rails = Math.min(r, rails);
          }
        crew[p.name0] = range(2, j => {
          const h = p.hands[j], o = (5 + 3 * (side > 0 ? j : 1 - j)) * 7;
          const w = range(3, a => C[o + a] + (C[o + a + 3] - C[o + a]) * .29 / .23);
          const miss = h.on && h.t >= 1 ? dist(S.local(w), h.at) : null;
          return { w: bed(w), e: find(o / 7, 0), miss, at: h.on ? bed(S.world(...h.at, [0, 0, 0])) : null };
        });
      }
      const E = S.eye, eye = bed([E.x, E.y, E.z]);
      // Relief around the line of sight from the camera to the driver,
      // after allowing for head and torso radii.
      function gapSight(p) {
        const v = p.map((x, j) => x - eye[j]), d = v.reduce((a, x) => a + x * x, 0);
        let clear = 1;
        for (const m of Object.values(mass))
          for (let j = 0; j < 3; ++j) {
            const h = m[j], u = h.reduce((a, x, j) => a + (x - eye[j]) * v[j], 0) / d;
            if (u > 0 && u < .99)
              clear = Math.min(clear, dist(h, v.map((x, k) => eye[k] + x * u)) - [.13, .176, .153][j]);
          }
        return clear;
      }
      const visible = [gapSight(helmet), gapSight(CEN)];
      const live = S.bed.on && S.collar && d.props.helmet.on && !(S.bed.blocks || S.bed.cover) && !!S.shot.board;
      frames.push({ t: S.t, clock: t, side, live, hips, helmet, gap, limb, mass, crew, rails, visible, clear: S.view.clear });
    } });
  const row = { track: tracks[i].name, n, name, fps, side: frames.at(-1)?.side,
    events: result.faults.filter(e => e.group !== 'driver alone' && frames.length && e.from <= frames.at(-1).clock && e.last >= frames[0].clock) };
  if (!frames.length)
    throw new Error("No receive " + JSON.stringify(row));
  return { ...row, ...summarize(frames, fps) };
}
const min = (F, f) => Math.min(...F.map(f)), max = (F, f) => Math.max(...F.map(f));
function summarize(F, hz) {
  const peak = fn => max(F.slice(1), (f, i) => dist(fn(f), fn(F[i])) * hz);
  const grip = (f, p, t = .08) => f.crew[p]?.filter(h => h.miss != null && h.miss < t).length || 0;
  const during = F.filter(f => f.t < 4.04), end = F.filter(f => f.t >= 4.06);
  const names = roles.filter(p => F.every(f => f.crew[p]));
  const maxLimb = (k, a = names) => max(a, n => Math.max(...[0, 1].map(j => peak(f => f.crew[n][j][k]))));
  const L = F.flatMap(f => f.limb);
  const miss = p => max(during, f => max(p, n => max(f.crew[n] || [{}], h => h.miss ?? 1)));
  return {
    seconds: F.at(-1).t, missing: roles.length - names.length, live: F.filter(f => !f.live).length,
    clear: min(F, f => f.clear), sight: F.filter(f => Math.min(...f.visible) > 0).length / F.length,
    covered: F.filter(f => Math.max(...f.visible) <= 0).length,
    drop: F[0].hips[1] - F.at(-1).hips[1], height: peak(f => f.hips), settle: max(end, f => Math.abs(f.gap)),
    stop: max(end, f => Math.abs(f.hips[1] - end[0].hips[1])), gap: min(F, f => f.gap),
    rails: min(F, f => f.rails), heel: min(L, l => l.a[1]), short: max(L, l => l.short),
    extend: F.at(-1).limb[0].a[2] - F[0].limb[0].a[2],
    wrist: maxLimb("w"), elbow: maxLimb("e"),
    knee: Math.max(...[0, 1].map(j => peak(f => f.limb[j].k))),
    hands: min(during, f => roles.reduce((a, p) => a + grip(f, p, .10), 0)),
    held: min(during, f => roles.filter(p => grip(f, p, .10) > 0).length),
    head: miss(["aid"]), shoulder: miss(["f1", "m4"]), calf: miss(["m1", "m2"]),
    headSpeed: peak(f => f.helmet),
    feet: max(names, p => max([3, 4], j => max(F, f => dist(f.mass[p][j], F[0].mass[p][j])))),
    legs: min(names, p => F[0].mass[p][2][1] - F.at(-1).mass[p][2][1])
  };
}
const runs = [], trials = [];
// Check the worst individual run at each rate. Loss of a bearer,
// the last second of footage or either side of a rail must fail.
const low = ["seconds", "clear", "sight", "drop", "gap", "rails", "heel", "extend", "hands", "held", "legs"];
for (const fps of extra ? [24, 45, 72] : [30, 48, 60]) {
  const out = series.map(s => run(s, fps));
  runs.push(...out);
  const M = {};
  for (const key of Object.keys(out[0]))
    if (typeof out[0][key] === 'number')
      M[key] = (low.includes(key) ? Math.min : Math.max)(...out.map(r => r[key]));
  const tasks = {
    complete: M.seconds > 5 && M.missing === 0, story: M.live === 0, ready: M.clear >= .6, view: M.sight > .94, frame: M.covered === 0,
    height: M.drop > .5 && M.height < .35, settle: M.settle < .022 && M.stop < .010, touch: M.gap > -.016,
    heel: M.heel > .052, foot: M.short < .025, extend: M.extend > .15, rail: M.rails > -.015,
    head: M.head < .050, shoulders: M.shoulder < .076, knees: M.calf < .074, hold: M.hands >= 9, support: M.held === 5,
    post: M.legs > .285, plant: M.feet < .15, steady: M.headSpeed < .50, knee: M.knee < 1.4, wrist: M.wrist < 1.65, elbow: M.elbow < 1.95,
    close: out.every(o => o.events.length === 0)
  };
  console.log(fps, Object.keys(tasks).filter(k => !tasks[k]).join(' '));
  if (Object.values(M).some(n => !Number.isFinite(n)))
    throw Error("Missing transfer measurements");
  trials.push({ fps, tasks, metrics: M });
}
const hash = path => createHash('sha256').update(readFileSync(here(path))).digest("hex");
writeFileSync(process.argv[2], JSON.stringify({ trials, runs, verifier: hash('./stretcher-check.mjs'), candidate: hash('../worker/public/js/medical-transfer.js') }), { flag: 'wx' });
