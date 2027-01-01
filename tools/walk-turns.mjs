// Reproduce walking turns with the full crowd controller. From the repository root:
// node tools/walk-turns.mjs [--root path/to/comparison] [--json observations.json] [--observe] [--extend]
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Feet, beyond } from "./gait_check.mjs";

const { values: options } = parseArgs({ options: {
  root: { type: "string", default: "." }, json: { type: "string" }, observe: { type: "boolean" },
  extend: { type: "boolean" },
} });
const source = path => import(pathToFileURL(resolve(options.root, "worker/public", path)).href);
const THREE = await source("vendor/three.module.js");
const { CrowdLife } = await source("js/crowd-life.js");
const F = await source("js/crew-figures.js");
const ground = () => 0;
const ctx = {
  carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0, camPos: new THREE.Vector3(0, 1.6, 10),
  camFwd: new THREE.Vector3(0, 0, -1), caution: false, flagMode: 0, paused: false, rivals: null,
};

function turn(role, seed, speed, hz, degrees) {
  const cl = new CrowdLife({
    scene: new THREE.Scene(), THREE, applyWorldAtmosphere: null, seed,
    ambience: { userData: { sampleGroundHeight: ground } }, layout: null, track: null,
  });
  cl.externalCamps = true;
  cl._dirTimer = cl._pitCd = 1e9;
  cl._figWait = 99;
  const a = cl._actors[cl._spawn(role, 0, 0, -4, 0, null)], feet = new Feet();
  const dt = 1 / hz, angle = degrees * Math.PI / 180, x = 4 * Math.sin(angle), z = 4 * Math.cos(angle);
  a.faceMode = 0;
  a.busy = true;
  for (let i = 0; i < hz / 2; i++) cl.update(dt, ctx);
  cl._moveTo(a, 0, 0, 0, speed);
  cl._queue(a, x, 0, z);

  let steps = 0, slide = 0, headRate = 0, kneeRate = 0, bad = 0;
  let rise = 0, feetLow = 0, gap = 0, free = 0, suspended = 0, fastKnees = 0;
  const record = e => {
    if (e && e.time > .06) {
      steps++;
      slide = Math.max(slide, e.slide);
    }
  };
  for (let i = 0; i < (8 / speed + 2.8) * hz; i++) {
    const head = a.yaw + a.fin[2] + a.fin[4], left = a.tread.leg[3], right = a.tread.leg[9];
    const level = a.tread.high;
    cl.update(dt, ctx);
    if (!a.active || !a.posed) throw Error("Missing actor");
    feet.look(F, a, ground, dt, record);
    const d = a.yaw + a.fin[2] + a.fin[4] - head;
    headRate = Math.max(headRate, hz * Math.abs(Math.atan2(Math.sin(d), Math.cos(d))));
    const dl = hz * Math.abs(a.tread.leg[3] - left), dr = hz * Math.abs(a.tread.leg[9] - right);
    kneeRate = Math.max(kneeRate, dl, dr);
    fastKnees += ((dl > 18 ? 1 : 0) + (dr > 18 ? 1 : 0)) * dt;
    rise = Math.max(rise, Math.abs(level - a.tread.high) * hz);
    feetLow = Math.min(feetLow, feet.low);
    // Flight is expected in a run. Report short excursions separately
    // from the longest stretch with no support in a walk.
    if (a.tread.run < .35) gap = Math.max(gap, feet.low);
    free = a.tread.run < .35 && feet.low > .02 ? free + dt : 0;
    suspended = Math.max(suspended, free);
    if (beyond(a.fin)) bad++;
  }
  feet.on.forEach(record);
  if (a.moving || Math.hypot(a.x - x, a.z - z) > .0001 || !steps) {
    throw Error("Incomplete route " + JSON.stringify({ role, seed, speed, hz, degrees }));
  }
  cl.dispose();
  return { role, seed, speed, hz, degrees, steps, slide, headRate, kneeRate, bad, rise, feetLow, gap, suspended, fastKnees };
}

const rows = [];
for (const role of [0, 1, 3]) for (const seed of [5, 39, 116]) {
  for (const speed of [1.05, 1.55, 2.2]) for (const hz of [24, 30, 60, 120]) {
    for (const degrees of [0, 15, 45, 72, 90, 135, 180, -45, -90, -165]) {
      rows.push(turn(role, seed, speed, hz, degrees));
    }
  }
}
if (options.extend) {
  // Ordinary free walkers. Timed marshals, rescue carriers and seats
  // have separate controllers with their own contact checks.
  for (const role of [2, 5, 6, 7, 8]) for (const seed of [17, 44]) {
    for (const speed of [.86, 1.47, 1.96, 2.48, 3.2]) for (const hz of [25, 48, 75, 144]) {
      for (const degrees of [0, 30, 88, 177, -127]) rows.push(turn(role, seed, speed, hz, degrees));
    }
  }
  for (const role of [0, 1]) for (const seed of [33, 212, 93, 515]) {
    for (const speed of [.95, 1.39, 1.89, 2.34, 2.94]) for (const hz of [20, 25, 48, 60, 90, 165]) {
      for (const degrees of [36, -87, 112, 152, -179]) rows.push(turn(role, seed, speed, hz, degrees));
    }
  }
}
const mean = key => rows.reduce((sum, r) => sum + r[key], 0) / rows.length;
const summary = {
  routes: rows.length, steps: rows.reduce((sum, r) => sum + r.steps, 0),
  slideOver30mm: rows.filter(r => r.slide > .03).length, maxSlideMm: 1000 * Math.max(...rows.map(r => r.slide)),
  headRadPerSec: Math.max(...rows.map(r => r.headRate)), kneeRadPerSec: Math.max(...rows.map(r => r.kneeRate)),
  meanPeakKneeRadPerSec: mean("kneeRate"), meanSecondsOver18PerKnee: .5 * mean("fastKnees"),
  meanPeakVerticalSpeed: mean("rise"), maxVerticalSpeed: Math.max(...rows.map(r => r.rise)),
  worstSoleDepthMm: -1000 * Math.min(...rows.map(r => r.feetLow)),
  largestWalkingGapMm: 1000 * Math.max(...rows.map(r => r.gap)),
  longestWalkingGapSec: Math.max(...rows.map(r => r.suspended)),
  beyondLimits: rows.filter(r => r.bad).length,
};
console.log(summary);
if (options.json) writeFileSync(options.json, JSON.stringify({ summary, rows }) + "\n");
if (!options.observe && (summary.slideOver30mm || summary.beyondLimits || summary.headRadPerSec > 8)) process.exitCode = 1;
