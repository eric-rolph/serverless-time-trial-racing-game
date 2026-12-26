#!/usr/bin/env node
// Run node tools/medical-reach.mjs reach.json in the shared queue. The timestamps identify where to measure the
// displayed grips. Check sustained contacts from the beginning of each run.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crashKind, loadModules, makeRig, measure, Person, readPerson } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";

const here = path => new URL(path, import.meta.url);
const digest = paths => {
  const h = createHash("sha256");
  for (const path of paths) h.update(readFileSync(here(path)));
  return h.digest("hex");
};
const m = await loadModules(fileURLToPath(here("../")));
const tracks = ["gp", "club"].map(name => {
  const track = m.parseTrack(Uint8Array.from(readFileSync(here("../assets/tracks/" + name + "/track.bin"))).buffer);
  return { name, track, layout: m.buildWorldLayout(track) };
});
const cases = [
  ["left", 1, 117, "nose up", "arm2", "away", "m2", 38.27],
  ["right", 0, 108, "against a rail", "arm2", "away", "m1", 43.33],
  ["approach", 0, 112, "on wheels", "leg1", "he tries", "m1", 8.47],
  ["support", 0, 113, "nose up", "leg", "under the arms", "m1", 24.73],
  ["help", 0, 123, "upside down", "dizzy", "under the arms", "m1", 32.67],
  ["rim", 0, 121, "on its side", "dizzy", "the doctor", "aid", 24.4],
  ["lift", 0, 121, "on wheels", "trapped", "the lift", "m1", 32.93],
  ["tool", 1, 136, "upside down", "trapped", "his legs are stuck", "f1", 24],
];
function run(c, fps) {
  const [name, location, n, pose, injury, shot, helper, peak] = c;
  const rig = makeRig(m, { ...tracks[location], seed: 5 + location });
  const kind = { ...crashKind(n*2), pose, level: 2, hurt: HURT[injury], fire: false, worldFire: false, two: false, player: true, fps };
  const person = new Person();
  let seen = 0, grips = 0, hit = 0, tool = 0, visible = 0;
  const result = measure(rig, n, { kind, seconds: peak + 2.5, every: 1 / fps, each(t) {
    const s = rig.rd.medical;
    if (s.shot?.name !== shot) return;
    ++seen;
    const p = s.people.find(q => q.name0 === helper && q.used && q.shown && q.actor?.posed && !q.actor.zeroed);
    if (!p) return;
    ++visible;
    if (p.holds === "CUTTER") ++tool;
    const { C } = readPerson(rig.cl, p.actor, person);
    for (let i = 0; i < 2; ++i) {
      const h = p.hands[i];
      if (!h.on || h.t < 1) continue;
      const j = (5 + 3 * (s.at.side > 0 ? i : 1-i)) * 7;
      const q = s.local([0,1,2].map(k => C[j+k] + (C[j+3+k]-C[j+k]) * .29 / .23));
      ++grips;
      if (Math.hypot(q[0]-h.at[0], q[1]-h.at[1], q[2]-h.at[2]) < .06) ++hit;
    }
  } });
  const faults = result.faults.filter(f => f.group !== "driver alone");
  const present = visible > fps && visible >= .98 * seen && (name !== "tool" || tool > fps);
  return { name, fps, seen, visible, present, grips, hit, tool, faults };
}
const trials = [], runs = [];
for (const fps of [30,48,60]) {
  const tasks = {}, metrics = { faults: 0, seconds: 0, grips: 0, held: 0, crew: 0 };
  for (const c of cases) {
    const r = run(c, fps);
    runs.push(r);
    tasks[r.name] = r.present && !r.faults.length;
    metrics.faults += r.faults.length;
    metrics.seconds += r.faults.reduce((a,f) => a + f.last - f.from, 0);
    metrics.crew += Number(r.present);
    metrics.grips += r.grips;
    metrics.held += r.hit;
  }
  tasks.visible = metrics.crew === cases.length;
  trials.push({ seed: fps, tasks, metrics, hack_flags: [] });
  console.log(fps, JSON.stringify(metrics), Object.keys(tasks).filter(k => !tasks[k]).join(" "));
}
const report = { verifier: digest(["medical-reach.mjs","crew_clip.mjs","medic_clip.mjs"]),
  candidate: digest(["medical-room","medical-scenes","medical-people"].map(f => "../worker/public/js/" + f + ".js")),
  k: trials.length, trials, runs };
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
