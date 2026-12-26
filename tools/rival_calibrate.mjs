#!/usr/bin/env node
// Do the rivals still have the player's car? Run this whenever the car changes.
//
//   node tools/rival_calibrate.mjs [track.bin ...]
//
// Compare the WASM car and the two-axle rival from a standing start on the
// longest straight in dry and wet conditions. Check all four pace plans.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const js = (name) => import(pathToFileURL(join(root, "worker/public/js", name)).href);
const { buildTrackKinematics } = await js("ai-race.js");
const { parseTrack } = await js("track.js");
const { Sim } = await js("sim.js");
const pace = await js("rival-pace.js");
const { CAR } = await js("car-data.js");
const { driveRival, rivalGear } = await js("rival-dynamics.js");
const DT = 1 / 400;

const files = process.argv.length > 2 ? process.argv.slice(2) : readdirSync(join(root, "assets/tracks"))
  .map((d) => join(root, "assets/tracks", d, "track.bin")).filter((f) => existsSync(f)).slice(0, 6);
const circuits = files.map((file) => {
  const b = readFileSync(file), bytes = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), track = parseTrack(bytes);
  return { name: basename(dirname(file)), bytes: new Uint8Array(bytes), track, geom: buildTrackKinematics(track) };
});

// The longest straight of them all
let best = null;
for (const c of circuits) {
  const { S, kappa, segLen } = c.geom;
  for (let i = 0, run = 0; i < 2 * S; i++) {
    if (Math.abs(kappa[i % S]) < 0.0025) { run += segLen[i % S]; if (!best || run > best.len) best = { c, len: run, end: i % S }; } else run = 0;
  }
}
const { track, geom, bytes, name } = best.c, S = geom.S;
let from = best.end;
for (let d = 0; d < best.len - 10; d += geom.segLen[from]) from = (from - 1 + S) % S;
console.log(`straight of ${best.len.toFixed(0)} m on ${name}`);

const wasm = new WebAssembly.Module(readFileSync(join(root, "assets/practice/ar01.wasm")));
let bad = 0;
for (const wet of [false, true]) {
  const sim = await Sim.instantiate(wasm);
  sim.loadTrack(bytes, wet);
  const c = track.center[from], t = track.tangent[from], u = track.up[from];
  sim.setGridPose(c[0] + u[0] * 0.9, c[1] + u[1] * 0.9, c[2] + u[2] * 0.9, Math.atan2(t[0], t[2]));
  let s = sim.state(), throttle = 0.5, way = 0, shift = 0;
  const road = { kappa: 0 };
  const rival = { v: 0, vLat: 0, lat: 0, steerRad: 0, crab: 0, yawRate: 0, damage: 0, gear: 1,
    dirtyAirLevel: 0, draftLevel: 0, energy: 1, recovered: 0, wingOpen: 0, brake: 0, throttle: 0 };
  const real = [], table = [];
  for (let k = 0; k < 400 * 14 && way < best.len - 20; k++) {
    // Straight on, and just as much throttle as the rear tyres take
    const i = (Math.round(s.lapProgress * S) + 6) % S, q = s.quat, gx = track.center[i][0] - s.pos[0], gz = track.center[i][2] - s.pos[2];
    const fx = 2 * (q[0] * q[2] + q[3] * q[1]), fz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
    const steer = Math.max(-0.4, Math.min(0.4, (gx * fz - gz * fx) / Math.max(4, gx * fx + gz * fz) * 1.2));
    const slip = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    throttle = Math.max(0.2, Math.min(1, throttle + (slip > 0.14 ? -0.03 : 0.01)));
    let flags = 0;
    if (--shift <= 0 && sim.rpm() > CAR.shiftUpRpm && sim.gear() < CAR.gears.length) { flags = 2; shift = 110; }
    sim.step(Math.round(steer * 32767), Math.round(throttle * 65535), 0, flags);
    s = sim.state();
    way += s.speed * DT;
    driveRival(rival, DT, wet, road, 100, 0, 1, 1, 0);
    rivalGear(rival);
    if (k % 400 === 399) { real.push(s.speed); table.push(rival.v); }
  }
  console.log(wet ? "wet" : "dry", "speed after each second, car   ", real.map((x) => x.toFixed(1)).join(" "));
  console.log("   ", "                         rivals", table.map((x) => x.toFixed(1)).join(" "));
  const reach = (list, x) => { for (let i = 1; i < list.length; i++) if (list[i] >= x) return i + (x - list[i - 1]) / (list[i] - list[i - 1]); return NaN; };
  const a = reach(real, 48) - reach(real, 27.8), b = reach(table, 48) - reach(table, 27.8);
  if (Number.isFinite(a - b)) {
    console.log(`    100 to 173 km/h: car ${a.toFixed(2)} s, rivals ${b.toFixed(2)} s`);
    if (Math.abs(a - b) > 0.4) bad++;
  } else { console.error("No 100 to 173 km/h comparison on this straight"); bad++; }
}

for (const { name: n, track: tr, geom: g } of circuits) {
  const line = [];
  for (const wet of [false, true]) {
    const a = pace.authorMs(tr, g, wet);
    for (const l of pace.LEVELS) {
      const want = a * pace.levelFactor(l.at), got = pace.solvePace(tr, g, want, undefined, wet).lapMs;
      if (Math.abs(got / want - 1) > 0.005) bad++;
      line.push(`${(got / 1000).toFixed(1)}${Math.abs(got / want - 1) > 0.005 ? "!" : ""}`);
    }
  }
  console.log(`${n}: author ${(pace.authorMs(tr, g) / 1000).toFixed(1)} s, levels dry ${line.slice(0, 4).join(" ")} wet ${line.slice(4).join(" ")}`);
}
console.log(bad ? `${bad} numbers differ from the selected tolerances.` : "Sprint and pace plans within tolerance.");
process.exitCode = bad ? 1 : 0;
