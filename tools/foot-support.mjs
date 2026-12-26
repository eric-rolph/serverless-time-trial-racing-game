#!/usr/bin/env node
// Physical sole travel during a continuous support. The existing gait
// test intentionally counts any near-ground motion, including toe-off
// and the swing through a doorway. Keep both tests independent.
// node tools/foot-support.mjs out.json [runs=16] [first=0] [checkout]
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadModules, makeRig, measure } from "./crew_clip.mjs";
import { soles, beyond } from "./gait_check.mjs";

const output = process.argv[2], count = Number(process.argv[3] ?? 16), first = Number(process.argv[4] ?? 0);
assert.ok(output && Number.isInteger(count) && count > 0 && Number.isInteger(first));
const root = new URL((process.argv[5] ?? ".") + "/", new URL("../", import.meta.url));
const m = await loadModules(fileURLToPath(root));
const F = await import(new URL("worker/public/js/crew-figures.js", root));
const runs = [], feet = new Float64Array(24);
const round = x => +x.toFixed(5);

// During the initial 450 ms, the vehicle path and the walker's last step
// can each move a different leg. Measure the resulting pair of boots, with
// no dependency on which leg the animator considers loaded. Camera cuts
// and skipped frames do not constitute a one-frame displacement.
function doorSample(actor, crew, state, feet, rd, t, door) {
  if (!actor.inView && actor.dist > 12) { state.last = null; return; }
  if (actor.lodAcc > 0) return;
  const last = state.last, held = actor.tread.held;
  if (held && last && !last.held && crew.phase === 5) {
    state.entry = t;
    door.entries++;
  }
  if (!held) state.entry = null;
  if (last && held && state.entry != null && t - state.entry <= 0.450001 && t - last.t < 0.1) {
    let lowest = Infinity, step = 0;
    for (const off of [0, 12]) {
      for (let j = off; j < off + 12; j += 3) {
        lowest = Math.min(lowest, feet[j+1] - rd.ground(feet[j], feet[j+2]));
      }
      const k = off === 0 ? 0 : 2;
      step = Math.max(step, Math.hypot(feet[off+3] - last.pt[k], feet[off+5] - last.pt[k+1]));
    }
    door.frames++;
    if (lowest > 0.02) door.air++;
    if (lowest < -0.02) door.deep++;
    if (step > 0.10) door.jumps++;
    door.speeds.push(round(step / (t - last.t)));
  }
  state.last = last ?? { pt: new Float64Array(4) };
  state.last.t = t;
  state.last.held = held;
  const pt = state.last.pt;
  pt[0] = feet[3]; pt[1] = feet[5]; pt[2] = feet[15]; pt[3] = feet[17];
}

function inspect(rig, n, course) {
  const {rd, cl} = rig, stages = new Map(), holds = [], jumps = [];
  const door = { entries: 0, frames: 0, jumps: 0, air: 0, deep: 0, speeds: [] };
  let samples = 0, above = 0, below = 0, joint = 0;
  const finish = s => {
    if (!s || s.time < .06) return;
    holds.push([round(s.travel), round(s.max), round(s.goal), round(s.time), s.job, s.act,
      s.phase, s.task, s.type, round(s.start), s.foot, round(s.speed), round(s.sole), round(s.peak)]);
  };
  const crash = measure(rig, n, {every:99, each(t, dt) {
    for (const c of rd.crew) {
      if (!c.phase || c.h <= 255) continue;
      const a = cl._actors[c.h & 255];
      const live = a?.active && a.gen === (c.h >>> 8) && a.posed && !a.zeroed && a.shown && c.phase !== 1;
      const g = a?.tread;
      const prev = stages.get(c.h);
      if (!live || !g) {
        if (prev) {prev.hold.forEach(finish); stages.delete(c.h);}
        continue;
      }
      const pose = prev ?? {hold:[null,null]};
      if (!prev) stages.set(c.h, pose);
      if (beyond(a.fin)) joint++;
      soles(F, a, feet);
      doorSample(a, c, pose, feet, rd, t, door);
      for (let i = 0; i < 2; i++) {
        let low = 9, o = 12*i;
        for (let k = 12*i; k < 12*i+12; k += 3) {
          const h = feet[k+1] - rd.ground(feet[k], feet[k+2]);
          if (h < low) {low = h; o = k;}
        }
        // Use the actor's actual support state rather than proximity.
        // Keep the raw clip weights too. They deliberately include the
        // added shuffle so a change to gait state cannot hide a slide.
        const planted = g.held ? g.contacts[5*i+4] >= .95 : !g.free && !g.sits && g.U[i] < 0;
        const support = planted && g.leg[31+i] >= .95;
        let s = pose.hold[i];
        if (support) {
          samples++;
          if (low > .02) above++;
          if (low < -.02) below++;
        }
        const type = g.held ? "boarding" : g.going ? "stride" : "standing";
        // Follow the same material point while it remains close. A foot
        // rolling onto the toes is free to lift its heel off the surface.
        if (s && (!support || Math.abs(feet[s.o+1] - rd.ground(feet[s.o],feet[s.o+2])) > .012 || Math.abs(t - s.t - dt) > .001)) {
          finish(s); s = pose.hold[i] = null;
        }
        if (!s && support && Math.abs(low) <= .012) {
          s = pose.hold[i] = { start:t, t, o, foot:i, type, x:feet[o], z:feet[o+2], px:feet[o], pz:feet[o+2],
            gx:g.X[i], gz:g.Z[i], job:c.job, act:c.act ?? "", task:c.task, phase:c.phase, speed:g.v,
            time:0, max:0, travel:0, goal:0, sole:0, peak:0 };
        }
        if (!s || s.t === t) continue;
        const d = Math.hypot(feet[s.o] - s.px, feet[s.o+2] - s.pz);
        s.travel += d;
        s.max = Math.max(s.max, Math.hypot(feet[s.o]-s.x, feet[s.o+2]-s.z));
        s.goal = Math.max(s.goal, Math.hypot(g.X[i]-s.gx, g.Z[i]-s.gz));
        s.sole = Math.max(s.sole, Math.abs(low));
        s.peak = Math.max(s.peak, d/dt);
        if (d > .035) jumps.push([round(t), c.job, i, round(d), type, c.phase, c.task, c.act, round(g.v),
          round(g.w), round(g.high), round(g.P[i]), round(g.U[i]), round(g.AGE[i]), round(s.goal)]);
        s.time += dt; s.t = t; s.px = feet[s.o]; s.pz = feet[s.o+2];
      }
    }
  }});
  for (const actor of stages.values()) actor.hold.forEach(finish);
  const slips = holds.filter(x => x[1] > .03).length;
  console.log(course, n, holds.length, "supports,", slips, "over 3 cm,", jumps.length, "jumps");
  runs.push({n, course, clear:crash.clear, hung:!!crash.hung, samples, above, below, joint, holds, jumps, door});
}

for (const [k, course] of ["club","gp"].entries()) {
  const buf = readFileSync(new URL("assets/tracks/" + course + "/track.bin", root));
  const track = m.parseTrack(Uint8Array.from(buf).buffer), layout = m.buildWorldLayout(track);
  const rig = makeRig(m, {track,layout,seed:5+k});
  for (let n=first+k; n<first+count; n+=2) inspect(rig,n,course);
}
writeFileSync(output, JSON.stringify({runs}), {flag:"wx"});

const total = key => runs.reduce((n, r) => n + r.door[key], 0);
const speeds = runs.flatMap(r => r.door.speeds).sort((a, b) => a - b);
console.log(total("entries"), "visible entries,", total("frames"), "frames,", total("jumps"), "10 cm jumps,",
  total("air"), "both feet above 2 cm,", total("deep"), "deep, p99 boot speed", speeds[Math.floor(0.99 * speeds.length)]);
