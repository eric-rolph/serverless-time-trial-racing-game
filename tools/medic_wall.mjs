#!/usr/bin/env node
// Replay a stopped car against the covered tyre wall before Förster-S.
//   node tools/medic_wall.mjs [--root other/checkout] [--json file] [--verbose]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { DrawnWreck, loadModules, makeRig, overlaps, solidsNear } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";

const option = (key, fallback) => process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : fallback;
const project = fileURLToPath(new URL("../", import.meta.url));

export async function wallReplay(root = project) {
  const m = await loadModules(root);
  const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks/rot-916938/track.bin"))).buffer);
  const layout = m.buildWorldLayout(track);
  const { THREE: T } = m;
  const V = (...p) => new T.Vector3(...p);
  const Y = V(0, 1, 0);
  const faces = [], belts = [], panels = [];
  // Approximate the local arc by chords between adjacent stacks. Test both
  // the drawn fascia and the individual solids from the track file.
  for (let i = 46; i < 59; i++) {
    const a = V(...track.props[i].pos), b = V(...track.props[i+1].pos);
    const tangent = b.clone().sub(a).setY(0), length = tangent.length();
    tangent.normalize();
    const normal = tangent.clone().cross(Y);
    const front = p => p.clone().addScaledVector(normal, 1.195);
    const s = front(a), e = front(b), center = s.clone().lerp(e, 0.5);
    faces.push(s.x, s.z, e.x, e.z);
    belts.push(a.x, a.z, b.x, b.z, 1.1);
    panels.push({ tag: "cover", x: center.x, y: center.y, z: center.z, c: tangent.x, s: -tangent.z, hx: length / 2, hy: 0.55, hz: 0.04 });
  }

  return function arrival(index, offset, yaw, depth, hurt = "arm") {
    const R = makeRig(m, { track, layout, seed: 138265 });
    const { rd, cl, cc, ctx } = R;
    const M = rd.medical;
    cl._seed0 = 828260;
    cl.figures.load = () => null; // CPU checks read the articulated body before skinning
    cl.casualties?.setShown(true);
    Object.assign(rd.ambience.userData, { drawnFronts: faces, tyreBelts: belts });
    const wall = V(...track.props[index].pos);
    const along = V(...track.props[index+1].pos).sub(wall).setY(0).normalize();
    const normal = along.clone().cross(Y);
    const nose = normal.clone().multiplyScalar(-Math.cos(yaw)).addScaledVector(along, Math.sin(yaw));
    const pos = wall.clone().addScaledVector(along, offset).addScaledVector(normal, depth);
    pos.y = rd.ground(pos.x, pos.z) + 0.31;
    const quat = new T.Quaternion().setFromAxisAngle(Y, Math.atan2(nose.x, nose.z));
    const data = { pos, normal: null, level: 2, severity: 1, condition: HURT[hurt], fire: false, overturned: false, byPlayer: true, carIndex: -1, quat, partFlags: 1025 };
    ctx.carPos.copy(pos); ctx.carQuat.copy(quat); ctx.partFlags = data.partFlags; ctx.racing = ctx.isRace = false;
    cc.caution = true; cc.flagMode = 1;
    ctx.camPos.copy(pos).addScaledVector(along, -16).addScaledVector(normal, 2).addScaledVector(Y, 5);
    ctx.camFwd.copy(pos).sub(ctx.camPos).normalize();
    cc.camPos.copy(ctx.camPos); cc.camFwd.copy(ctx.camFwd);
    const solids = [...solidsNear(R, pos.x, pos.z), ...panels];
    const wreck = new DrawnWreck(R, { data });
    rd.notify("wreck", data);
    const fields = new Map(), arrivals = [], events = [];
    const dt = 1 / 30;
    let active = 0, side;
    for (let i = 0; i < 390; i++) {
      const t = (i + 1) * dt;
      ctx.runOver = i >= 150; cc.timeSec = ctx.timeSec = 10 + t;
      cl.update(dt, cc); rd.update(dt, ctx);
      if (!M.live || M.k > 0) continue;
      active++; side = M.at.side;
      wreck.update();
      overlaps(R, [wreck], solids, (key, value, limit, group, part, a, b) => {
        if (value <= limit || !a.carer && !b?.carer) return;
        let f = fields.get(key);
        if (!f || t - f.last > 1.5 * dt) {
          f = { key, group, part, who: a.name + (b ? " and " + b.name : ""), at: +t.toFixed(2), start: t, last: t, cm: 0 };
          fields.set(key, f); events.push(f);
        }
        f.last = t;
        f.cm = Math.max(f.cm, +(value * 100).toFixed(1));
      });
      if (i === 366) for (const p of M.people) {
        if (!p.used) continue;
        const a = p.actor, delta = V(a.x, 0, a.z).sub(wall);
        arrivals.push({ role: p.name0, shown: p.shown && a.active && !a.zeroed, focus: !!a.fixation,
          depth: +delta.dot(normal).toFixed(2), along: +delta.dot(along).toFixed(2), arrived: p.arrived });
      }
    }
    if (active < 50) throw Error("Medical arrival did not run");
    const faults = events.filter(f => f.last - f.start >= 0.10 - 1e-8);
    const missing = ["m1", "m2", "m3", "doc"].filter(role => !arrivals.some(p => p.role === role && p.shown && p.arrived));
    return { index, offset, yaw, depth, hurt, side, arrivals, missing, faults };
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arrival = await wallReplay(path.resolve(option("--root", project)));
  const results = [];
  for (const i of [53, 49, 56]) for (const yaw of [-0.33, -0.15, 0.04, 0.3, 0.58]) for (const [offset, depth] of [[0.45, 4.32], [1.82, 3.91], [-0.55, 4.7]]) {
    const r = arrival(i, offset, yaw, depth);
    results.push(r);
    if (process.argv.includes("--verbose")) console.log(i, offset, yaw, r.side, r.arrivals, r.faults.map(f => [f.who, f.part, f.cm, f.at]));
  }
  if (option("--json")) writeFileSync(option("--json"), JSON.stringify(results));
  const broken = results.filter(r => r.faults.length);
  const missing = results.filter(r => r.missing.length);
  const blocked = results.filter(r => r.arrivals.some(p => p.depth < 1.4));
  const unfocused = results.filter(r => r.arrivals.some(p => !p.focus));
  console.log(results.length, "arrivals,", broken.length, "with sustained intersections,", missing.length, "with missing crew,", blocked.length, "at or behind the barrier,", unfocused.length, "without a gaze target");
  if (broken.length || missing.length || blocked.length || unfocused.length) process.exitCode = 1;
}
