#!/usr/bin/env node
// Grip lap by lap over a stint, by pressure step or by compound (docs/DRIVING-NEXT.md §8, package 3b).
//
//   node tools/tyre-sweep.mjs pressure [circuit] [laps] [air] [road]   the medium at 0, 1, 2, 4 and 8 steps above the minimum
//   node tools/tyre-sweep.mjs compound [circuit] [laps] [air] [road]   C1 to C5, each fitted through a TYR1 chunk
//
// Each row is tools/tyre-stint.mjs once: the guide's laps on the stored version 3 twin with the committed kernel.
// The number per lap is the mean of thermal grip times pressure term and compound, against C3 at the reference
// pressure inside its window. The guide drives a fixed speed plan, so this is grip, not lap time. Air and road in
// deg C (the stored maps have 25 and 30).
import { stint } from "./tyre-stint.mjs";
const wasm = "assets/practice/ar01.wasm";
const [, , what = "pressure", circuit = "gp", lapsArg = "12", airArg, roadArg] = process.argv;
const laps = Number(lapsArg), air = airArg == null ? null : Number(airArg), road = roadArg == null ? null : Number(roadArg);
const row = (label, r) => console.log(label.padEnd(26) + r.out.map(l => l.both.toFixed(4)).join(" ") + (r.why ? "  (" + r.why + ")" : "") +
  `   rear carcass ${r.out.at(-1)?.rearLayers[4].toFixed(0)} C, hottest zone ${Math.max(...r.out.map(l => l.hot)).toFixed(0)} C, least thermal ${Math.min(...r.out.map(l => l.least)).toFixed(3)}`);
if (what === "pressure") {
  console.log(`${circuit}, ${laps} laps, medium, air ${air ?? 25} road ${road ?? 30}: mean grip with pressure and compound, lap by lap`);
  for (const step of [0, 1, 2, 4, 8]) row(`steps ${step} / ${step}`, await stint({ wasm, circuit, laps, front: step, rear: step, air, road }));
} else {
  console.log(`${circuit}, ${laps} laps, each compound as the circuit's medium: mean grip, lap by lap`);
  for (const c of [1, 2, 3, 4, 5]) {
    const tyres = c === 1 ? [1, 2, 3] : c === 5 ? [3, 4, 5] : [c - 1, c, c + 1];
    row(`C${c}`, await stint({ wasm, circuit, laps, compound: c === 1 ? 2 : c === 5 ? 0 : 1, tyres, air, road }));
  }
}
