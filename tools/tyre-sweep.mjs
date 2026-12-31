#!/usr/bin/env node
// Grip lap by lap over a stint, by pressure step or by compound (docs/DRIVING-NEXT.md §8, package 3b).
//
//   node tools/tyre-sweep.mjs pressure [circuit] [laps] [air] [road] [life] [lateral]   the medium at 0, 1, 2, 4 and 8 steps above the minimum
//   node tools/tyre-sweep.mjs compound [circuit] [laps] [air] [road] [life] [lateral]   C1 to C5, each fitted through a TYR1 chunk
//   node tools/tyre-sweep.mjs race [circuit] [laps] [air] [road] [life] [lateral]       the circuit's soft, medium and hard over a race of
//                                                                                       that many laps, the life matched to its distance
//
// `life` (package 7): the factor of tyre life, 1 = real; "-" or nothing drives without the life bit. `lateral`: how hard
// the guide corners (m/s² at low speed, 10.4 gentle, 12 a steady pace, 13.5 pushed). With the life the number per
// lap also carries the tread that is left, and each row ends with the worst zone's wear and the laps to the cliff
// (75 % of the tread) at the rate of the last lap.
//
// Each row is tools/tyre-stint.mjs once: the guide's laps on the stored version 3 twin with the committed kernel.
// The number per lap is the mean of thermal grip times pressure term and compound, against C3 at the reference
// pressure inside its window. The guide drives a fixed speed plan, so this is grip, not lap time. Air and road in
// deg C (the stored maps have 25 and 30).
import { stint } from "./tyre-stint.mjs";
import { storedTwin } from "./v3-twin.mjs";
import { parseTrack } from "../worker/public/js/track.js";
import { raceLifeFactor } from "../worker/public/js/tyre-life.js";
const wasm = process.env.APEX_KERNEL ?? "assets/practice/ar01.wasm";
const [, , what = "pressure", circuit = "gp", lapsArg = "12", airArg, roadArg, lifeArg, lateralArg] = process.argv;
const num = x => x == null || x === "-" ? null : Number(x);
const laps = Number(lapsArg), air = num(airArg), road = num(roadArg), life = num(lifeArg), lateral = num(lateralArg) ?? 10.4;
const worst = l => Math.max(...l.life.flatMap(w => w.slice(0, 3)));
const lifeEnd = r => {
  const last = r.out.at(-1), before = r.out.at(-2);
  if (!last?.life) return "";
  const now = worst(last), rate = before ? now - worst(before) : now;
  return `; worst zone ${(100 * now).toFixed(0)} % worn, ${rate > 0 && now < 0.75 ? ((0.75 - now) / rate).toFixed(0) + " more laps to the cliff" : "past the cliff"}` +
    `, graining ${(100 * Math.max(...last.life.map(w => w[9]))).toFixed(0)} %, blistering ${(100 * Math.max(...last.life.map(w => w[10]))).toFixed(0)} %`;
};
const row = (label, r) => console.log(label.padEnd(26) + r.out.map(l => l.both.toFixed(4)).join(" ") + (r.why ? "  (" + r.why + ")" : "") +
  `   rear carcass ${r.out.at(-1)?.rearLayers[4].toFixed(0)} C, hottest zone ${Math.max(...r.out.map(l => l.hot)).toFixed(0)} C, least thermal ${Math.min(...r.out.map(l => l.least)).toFixed(3)}` + lifeEnd(r));
const told = `air ${air ?? 25} road ${road ?? 30}${life == null ? "" : `, tyre life ${life}`}, guide told ${lateral} m/s²`;
if (what === "pressure") {
  console.log(`${circuit}, ${laps} laps, medium, ${told}: mean grip with pressure and compound, lap by lap`);
  for (const step of [0, 1, 2, 4, 8]) row(`steps ${step} / ${step}`, await stint({ wasm, circuit, laps, front: step, rear: step, air, road, life, lateral }));
} else if (what === "race") {
  // The race distance from the circuit's own centreline.
  const bytes = storedTwin(circuit), track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  let metres = 0;
  for (let i = 0, c = track.center, n = c.length; i < n; i++) {
    const a = c[i], b = c[(i + 1) % n];
    metres += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const factor = life ?? raceLifeFactor(laps * metres);
  console.log(`${circuit}, a race of ${laps} laps of ${metres.toFixed(0)} m (${(laps * metres / 1000).toFixed(0)} km), tyre life ${factor.toFixed(2)}, ${told}: mean grip, lap by lap`);
  for (const compound of [0, 1, 2]) row(["soft", "medium", "hard"][compound], await stint({ wasm, circuit, laps, compound, air, road, life: factor, lateral }));
} else {
  console.log(`${circuit}, ${laps} laps, each compound as the circuit's medium, ${told}: mean grip, lap by lap`);
  for (const c of [1, 2, 3, 4, 5]) {
    const tyres = c === 1 ? [1, 2, 3] : c === 5 ? [3, 4, 5] : [c - 1, c, c + 1];
    row(`C${c}`, await stint({ wasm, circuit, laps, compound: c === 1 ? 2 : c === 5 ? 0 : 1, tyres, air, road, life, lateral }));
  }
}
