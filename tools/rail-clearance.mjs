// node tools/rail-clearance.mjs [fps] [crew seed]
// Fixed crash locations with a blocked push line and a clear lane opposite.
// Selected geometrically before tuning. Keep the set unchanged if the crew
// planner changes, so a missing responder can't make a run look cleaner.
import { pathToFileURL } from "node:url";
import { crashKind, loadModules, measure } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";
import { rigFor } from "./rollover-grip.mjs";

const SITES = {
  gp: [505, 665, 880, 1060, 1435, 1465, 1600, 1615, 1636, 1741, 1990, 2020, 2155, 2185, 2335],
  club: [21, 192, 195, 370, 405, 425, 435, 450, 615, 960, 991, 1090, 1097, 1115, 1125, 1155,
    1170, 1220, 1280, 1330, 1625, 1636, 1645, 1666, 1680, 1835, 1940, 2022, 2045, 2100, 2345, 2365],
  "rot-916937": [1042, 1047, 1885],
};

export function observe(rig, n, fps) {
  const kind = { ...crashKind(n * 2), pose: "on its side", level: 2, hurt: HURT.dizzy,
    fire: false, worldFire: false, two: false, player: true, fps };
  let frames = 0, missing = 0, blocked = 0, righted = false;
  const start = new Map();
  let leastRetreat = Infinity;
  const report = measure(rig, n, { kind, seconds: 23, every: 1 / fps, each() {
    const stage = rig.rd.medical;
    if (stage?.shot?.name !== "they turn it over") return;
    frames++;
    const away = -stage.at.side * stage.sc.push;
    let visible = 0;
    for (const p of stage.people) {
      if (!p.used || !p.shown || !p.behind || !p.actor?.active || !p.actor.posed) continue;
      visible++;
      if (!stage.free(p.x, p.z, 0.18)) blocked++;
      if (!start.has(p.name0)) start.set(p.name0, away * p.x);
      if (stage.t > 7.4) leastRetreat = Math.min(leastRetreat, away * p.x - start.get(p.name0));
    }
    if (visible !== 4) missing++;
    if (stage.sc.righted) righted = true;
  }});
  const faults = report.faults.filter(f => f.who.includes(":on its side") || f.who.includes(":they turn it over"));
  const complete = frames > fps * 7.7 && start.size === 4 && !missing && righted;
  const retreat = Number.isFinite(leastRetreat) ? leastRetreat : 0;
  return { complete, frames, missing, blocked, retreat, faults };
}

async function main() {
  const fps = Number(process.argv[2] ?? 48), seed = Number(process.argv[3] ?? 313);
  if (!Number.isInteger(fps) || fps < 20 || fps > 240 || !Number.isSafeInteger(seed) || seed < 0)
    throw new Error("Use fps 20..240 and a nonnegative seed");
  const m = await loadModules(), cases = [];
  for (const [circuit, sites] of Object.entries(SITES)) {
    for (const n of sites) {
      const r = observe(rigFor(m, circuit, seed), n, fps);
      cases.push({ circuit, n, ...r });
    }
  }
  const failures = cases.filter(r => !r.complete || r.blocked || r.retreat < 1 || r.faults.length);
  console.log(JSON.stringify({ fps, seed, cases: cases.length, complete: cases.filter(r => r.complete).length,
    overlaps: cases.reduce((n, r) => n + r.faults.length, 0), failures }));
  if (failures.length) process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
