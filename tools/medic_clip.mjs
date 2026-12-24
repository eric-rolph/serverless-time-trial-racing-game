#!/usr/bin/env node
// Do the people of the medical scenes (rescue-medical.js) pass through the car, the driver or each other? The same whole
// bodies and limits as crew_clip.mjs, for every kind of injury, on every position of the car, driver to either side.
//
//   node tools/medic_clip.mjs [--tracks gp,club] [--hurt arm,leg] [--pose 0,1] [--part 0/4] [--json out.json] [--verbose] [--off]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crashKind, loadModules, makeRig, measure } from "./crew_clip.mjs";

/** Conditions as injury.js writes them. */
export const HURT = {
  bruised: { level: "bruised", name: "bruised", awake: true, walk: true, arm: 0, leg: 0, exit: "alone" },
  arm: { level: "hurt", name: "hurt", awake: true, walk: true, arm: 1, leg: 0, exit: "helped", part: "wrist" },
  arm2: { level: "hurt", name: "hurt", awake: true, walk: true, arm: 2, leg: 0, exit: "helped", part: "wrist" },
  leg: { level: "hurt", name: "hurt", awake: true, walk: false, arm: 0, leg: 2, exit: "helped", part: "foot" },
  leg1: { level: "hurt", name: "hurt", awake: true, walk: false, arm: 0, leg: 1, exit: "helped", part: "foot" },
  dizzy: { level: "hurt", name: "dizzy", awake: true, walk: true, arm: 0, leg: 0, exit: "helped", part: "head" },
  back: { level: "serious", name: "back", awake: true, walk: false, arm: 0, leg: 0, exit: "board", collar: true, part: "back" },
  trapped: { level: "serious", name: "legs", awake: true, walk: false, arm: 0, leg: 2, exit: "cut", trapped: true, part: "leg" },
  unconscious: { level: "critical", name: "unconscious", awake: false, walk: false, arm: 0, leg: 0, exit: "at once", part: "head" },
  dead: { level: "dead", name: "dead", awake: false, walk: false, arm: 0, leg: 0, exit: "at once", part: "head" },
};
const POSES = ["on wheels", "against a rail", "nose up", "on its side", "upside down"];

async function main() {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), [part, parts] = arg("part", "0/1").split("/").map(Number), verbose = process.argv.includes("--verbose");
  const names = arg("hurt", Object.keys(HURT).join(",")).split(","), poses = arg("pose", "0,1,2,3,4").split(",").map(Number), m = await loadModules(root), all = []; let at = 0;
  for (const [k, t] of arg("tracks", "gp,club").split(",").entries()) {
    const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks", t, "track.bin"))).buffer), layout = m.buildWorldLayout(track), R = makeRig(m, { track, layout, seed: 5 + k });
    if (process.argv.includes("--off")) R.rd.medical.bodies.on = false; // as it was without medical-room.js
    for (const [h, hurt] of names.entries()) for (const p of poses) {
      if (at++ % parts !== part) continue;
      const n = 100 + k * 7 + h * 3 + p * 2, kind = { ...crashKind(n * 2), pose: POSES[p], level: 2, hurt: HURT[hurt], fire: false, worldFire: false, two: false, player: true }, r = measure(R, n, { kind });
      Object.assign(r, { track: t, hurt, pose: POSES[p] }); all.push(r);
      const mine = r.faults.filter((f) => f.group !== "driver alone").sort((a, b) => b.deep - a.deep);
      if (verbose) { console.log(`${t} ${hurt}, ${POSES[p]}: ${mine.length} faults, ${mine.reduce((a, f) => a + f.last - f.from, 0).toFixed(1)} s, ${r.clear.toFixed(0)} s long`); for (const f of mine.slice(0, 5)) console.log(`   ${f.from.toFixed(1)}..${f.last.toFixed(1)} ${(f.deep * 100).toFixed(1)} cm ${f.what} (${f.who})`); }
    }
  }
  const S = {};
  for (const r of all) for (const f of r.faults) { if (f.group === "driver alone") continue; const shot = /:([^/]+)/.exec(f.who.split(" + ").find((w) => !w.startsWith("driver")) ?? f.who)?.[1], s = (S[shot] ??= { n: 0, t: 0, deep: 0, w: {} }); s.n++; s.t += f.last - f.from; s.deep = Math.max(s.deep, f.deep); s.w[f.what.replace(/ [LR]\b/g, "")] = (s.w[f.what.replace(/ [LR]\b/g, "")] || 0) + 1; }
  const F = all.flatMap((r) => r.faults.filter((f) => f.group !== "driver alone"));
  console.log(`${all.length} accidents, ${F.length} faults, ${F.reduce((a, f) => a + f.last - f.from, 0).toFixed(0)} s, deepest ${(Math.max(0, ...F.map((f) => f.deep)) * 100).toFixed(1)} cm, deeper than 6 cm ${F.filter((f) => f.deep > 0.06).length}, without any ${all.filter((r) => !r.faults.some((f) => f.group !== "driver alone")).length}, hung ${all.filter((r) => r.hung).length}`);
  for (const [k, s] of Object.entries(S).sort((a, b) => b[1].t - a[1].t)) console.log(`${k.padEnd(26)} ${String(s.n).padStart(4)} ${s.t.toFixed(0).padStart(5)} s ${(s.deep * 100).toFixed(0).padStart(3)} cm  ${Object.entries(s.w).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w, n]) => `${w} ${n}`).join(", ")}`);
  if (arg("json")) writeFileSync(arg("json"), JSON.stringify(all));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
