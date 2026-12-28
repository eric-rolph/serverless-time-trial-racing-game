#!/usr/bin/env node
// node tools/stretcher-check.mjs report.json [--extra]
// Take measurements in the bed frame on two tracks and both sides of the car.
// The helmet, chest and camera checks use the actual selected shot.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crashKind, loadModules, makeRig, measure, Person, readPerson } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";
import { soles } from "./gait_check.mjs";
import { AT } from "../worker/public/js/driver-figure.js";
import { bones } from "../worker/public/js/crew-figures.js";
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
// A forearm can reach its goal even when the visible palm is clear of
// the suit. Use the same glove bones as helmet-contact.mjs and the
// driver's tapered thigh and shin radii from Body._off.
function glovePoint(F, k, joint, radius, length) {
  const o = (9 + k * 13 + joint) * 12;
  return range(3, j => F[o + 9 + j] + (2 * k - 1) * radius * F[o + j] - length * F[o + 3 + j]);
}
function legContact(F, k, leg, calf) {
  const point = (joint, radius, length) => glovePoint(F, k, joint, radius, length);
  function gap(p, shin) {
    const a = leg.kneeAt, b = shin ? leg.ankle : leg.hip;
    const d = range(3, j => b[j] - a[j]);
    const along = d.reduce((s, v, j) => s + v * (p[j] - a[j]), 0) / d.reduce((s, v) => s + v * v, 0);
    const u = Math.max(0, Math.min(1, along));
    return dist(p, range(3, j => a[j] + u * d[j])) - (shin ? .070 - .012 * u : .066 + .040 * u);
  }
  const pad = point(0, .019, .055), back = point(0, -.019, .055);
  const tips = [pad, point(1, .015, .017), point(2, .010, .025), point(3, .014, .040)];
  const palm = gap(pad, calf);
  return { palm, facing: gap(back, calf) - palm, depth: Math.min(...tips.flatMap(p => [gap(p, true), gap(p, false)])) };
}
function run([i, n, name], fps) {
  const rig = makeRig(m, { ...tracks[i], seed: 5 + i });
  const kind = { ...crashKind(n * 2), pose: "on wheels", level: 2, hurt: HURT[name], fire: false, worldFire: false, two: false, player: true, fps };
  const frames = [], cast = new Person(), show = "onto the stretcher", glove = new Float64Array(31 * 12);
  // A rolling heel moves the ankle up and forwards. Track the same
  // material point on the boot while it stays in contact with the road.
  const planted = new Map(), boots = new Float64Array(24);
  let slip = 0, soleGap = 0;
  function checkBoots(p) {
    const pair = planted.get(p) ?? [null, null];
    planted.set(p, pair);
    soles({ bones }, p.actor, boots);
    const height = k => boots[k + 1] - rig.rd.ground(boots[k], boots[k + 2]);
    for (const i of [0, 1]) {
      let at = i * 12;
      for (let k = at + 3; k < (i + 1) * 12; k += 3) if (height(k) < height(at)) at = k;
      soleGap = Math.max(soleGap, Math.abs(height(at)));
      const was = pair[i];
      if (!was || Math.abs(height(was.k)) > .012) {
        pair[i] = Math.abs(height(at)) <= .012 ? { k: at, x: boots[at], z: boots[at + 2] } : null;
      } else {
        slip = Math.max(slip, Math.hypot(boots[was.k] - was.x, boots[was.k + 2] - was.z));
      }
    }
  }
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
        if (roles.includes(p.name0)) checkBoots(p);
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
        const lower = p.name0 === "m1" ? 0 : p.name0 === "m2" ? 1 : -1;
        const upper = p.name0 === "f1" ? 0 : p.name0 === "m4" ? 1 : -1;
        if (lower >= 0 || upper >= 0) {
          const a = p.actor;
          glove.set(a.fr.subarray(12, 24));
          bones(glove, a.fin, a.leftHand, a.rightHand, null, null, null, a.tread.leg, a.fr, 96);
        }
        crew[p.name0] = range(2, j => {
          const h = p.hands[j], o = (5 + 3 * (side > 0 ? j : 1 - j)) * 7;
          const w = range(3, a => C[o + a] + (C[o + a + 3] - C[o + a]) * .29 / .23);
          const miss = h.on && h.t >= 1 ? dist(S.local(w), h.at) : null;
          const k = side > 0 ? j : 1 - j;
          const touch = lower < 0 ? null : legContact(glove, k, b.limbs[side > 0 ? lower : 1 - lower], j === lower);
          // Measure the palm centre against the middle and top bars, in the
          // chest frame. The finger recesses moved both bars 10 mm in and up.
          const board = upper < 0 ? null : dist(bed(glovePoint(glove, k, 0, 0, .055)),
            point(AT.CHEST, (upper ? -side : side) * .237, j === upper ? -.12 : .10, -.120));
          return { w: bed(w), e: find(o / 7, 0), miss, touch, board, at: h.on ? bed(S.world(...h.at, [0, 0, 0])) : null };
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
  return { ...row, ...summarize(frames, fps), slip, soleGap };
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
  const legs = ["m1", "m2"].flatMap(n => range(2, j => during.map(f => f.crew[n]?.[j]?.touch)));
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
    board: max(during, f => max(["f1", "m4"], n => max(f.crew[n] || [{}], h => h.board ?? 1))),
    palm: max(legs, hand => max(hand, c => c?.palm ?? 1)),
    deepest: min(legs, hand => min(hand, c => c?.depth ?? -1)),
    contact: min(legs, hand => hand.filter(c => c && Math.abs(c.palm) < .030 && c.facing > .012).length / hand.length),
    headSpeed: peak(f => f.helmet),
    feet: max(names, p => max([3, 4], j => max(F, f => dist(f.mass[p][j], F[0].mass[p][j])))),
    legs: min(names, p => F[0].mass[p][2][1] - F.at(-1).mass[p][2][1])
  };
}
const runs = [], trials = [];
// Check the worst individual run at each rate. Loss of a bearer,
// the last second of footage or either side of a rail must fail.
const low = ["seconds", "clear", "sight", "drop", "gap", "rails", "heel", "extend", "hands", "held", "legs", "deepest", "contact"];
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
    head: M.head < .050, shoulders: M.shoulder < .076 && M.board < .045,
    knees: M.calf < .074 && M.palm < .05 && M.deepest > -.04 && M.contact > .9,
    hold: M.hands >= 9, support: M.held === 5,
    post: M.legs > .285, plant: M.feet < .15 && M.slip < .03 && M.soleGap < .02, steady: M.headSpeed < .50, knee: M.knee < 1.4, wrist: M.wrist < 1.65, elbow: M.elbow < 1.95,
    close: out.every(o => o.events.length === 0)
  };
  console.log(fps, Object.keys(tasks).filter(k => !tasks[k]).join(' '));
  if (Object.values(M).some(n => !Number.isFinite(n)))
    throw Error("Missing transfer measurements");
  trials.push({ fps, tasks, metrics: M });
}
const hash = path => createHash('sha256').update(readFileSync(here(path))).digest("hex");
writeFileSync(process.argv[2], JSON.stringify({ trials, runs, verifier: hash('./stretcher-check.mjs'), candidate: hash('../worker/public/js/medical-transfer.js') }), { flag: 'wx' });
