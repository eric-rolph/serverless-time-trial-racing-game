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
// `race` then judges the race as a whole (the repair of package 7): for none, one and two stops the plan that loses
// the least time. A stint loses, per lap, a third of the lap time for the share of grip that is missing (1 % of grip
// is 0.3 s of a 90 s lap [S: Symonds]); a stop costs what the game's own pit lane costs at racing speed
// (worker/public/js/pit-lane.js); a tyre cannot be driven beyond the last full lap before its carcass came apart
// or the guide stopped. Every set starts as the first one did (blankets, standing start), so an out-lap is a
// little too slow and no plan gains from the lighter car. This is grip from a guide on a fixed speed plan turned
// into time, not a race that was driven.
//
// Each row is tools/tyre-stint.mjs once: the guide's laps on the stored version 3 twin with the committed kernel.
// The number per lap is the mean of thermal grip times pressure term and compound, against C3 at the reference
// pressure inside its window. The guide drives a fixed speed plan, so this is grip, not lap time. Air and road in
// deg C (the stored maps have 25 and 30).
import { lasts, stint } from "./tyre-stint.mjs";
import { storedTwin } from "./v3-twin.mjs";
import { parseTrack } from "../worker/public/js/track.js";
import { raceLifeFactor } from "../worker/public/js/tyre-life.js";
import { buildWorldLayout } from "../worker/public/js/world-colliders.js";
import { computePitLossAndRejoin, GOOD_STOP_SEC } from "../worker/public/js/pit-lane.js";
import { AIRaceManager, buildLocalFallbackGrid } from "../worker/public/js/ai-race.js";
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
const WHEEL = ["front right", "front left", "rear right", "rear left"];
const row = (label, r) => console.log(label.padEnd(26) + r.out.map(l => l.both.toFixed(4)).join(" ") +
  (r.apart ? `  (the ${WHEEL[r.apart.wheel]} tyre came apart in lap ${r.apart.lap} at ${(100 * r.apart.at).toFixed(0)} %)` : r.why ? "  (" + r.why + ")" : "") +
  `   rear carcass ${r.out.at(-1)?.rearLayers[4].toFixed(0)} C, hottest zone ${Math.max(...r.out.map(l => l.hot)).toFixed(0)} C, least thermal ${Math.min(...r.out.map(l => l.least)).toFixed(3)}` + lifeEnd(r));
/** The quickest plans of a race with none, one and two stops, from one run per compound. */
export function judge(runs, laps, metres, trackBytes) {
  const NAME = ["soft", "medium", "hard"], lapSec = Math.min(...runs.flatMap(r => r.out.slice(1).map(l => l.seconds)));   // a flying lap on sound tyres
  const stop = computePitLossAndRejoin(0, metres, metres / lapSec, null, GOOD_STOP_SEC, buildWorldLayout(trackBytes).pitLane).pitLossSec;
  // Seconds lost over the first n laps of a set against full grip, or Infinity where the set does not get that far.
  const lost = runs.map(r => { const sum = [0]; for (const l of r.out) sum.push(sum.at(-1) + l.seconds / 3 * (1 - l.both)); return n => n < sum.length ? sum[n] : Infinity; });
  const best = [null, null, null], keep = (stops, seconds, plan) => { if (seconds < (best[stops]?.seconds ?? Infinity)) best[stops] = { seconds, plan }; };
  for (let a = 0; a < 3; a++) {
    keep(0, lost[a](laps), `${NAME[a]} ${laps}`);
    for (let b = 0; b < 3; b++) for (let n = 1; n < laps; n++) {
      keep(1, lost[a](n) + lost[b](laps - n) + stop, `${NAME[a]} ${n}, ${NAME[b]} ${laps - n}`);
      for (let c = 0; c < 3; c++) for (let m = 1; n + m < laps; m++) keep(2, lost[a](n) + lost[b](m) + lost[c](laps - n - m) + 2 * stop, `${NAME[a]} ${n}, ${NAME[b]} ${m}, ${NAME[c]} ${laps - n - m}`);
    }
  }
  const say = b => b && Number.isFinite(b.seconds) ? `${b.seconds.toFixed(1)} s lost (${b.plan})` : "not possible: no set lasts";
  const order = [0, 1, 2].filter(i => Number.isFinite(best[i]?.seconds)).sort((x, y) => best[x].seconds - best[y].seconds);
  const life = runs.map((r, i) => { const l = lasts(r); return `${NAME[i]} ${l.cliff == null ? "over " + r.out.length : l.cliff.toFixed(1)} laps to the cliff${l.apart == null ? "" : ", apart after " + l.apart.toFixed(1)}`; });
  return [
    `  a set lasts: ${life.join("; ")}`,
    `  a stop costs ${stop.toFixed(1)} s; a lap takes ${lapSec.toFixed(1)} s`,
    `  no stop:   ${say(best[0])}`, `  one stop:  ${say(best[1])}`, `  two stops: ${say(best[2])}`,
    order.length ? `  quickest: ${["no stop", "one stop", "two stops"][order[0]]}${order[1] != null ? `, ${(best[order[1]].seconds - best[order[0]].seconds).toFixed(1)} s ahead of ${["no stop", "one stop", "two stops"][order[1]]}` : ""}` : "  no plan with up to two stops reaches the end",
  ];
}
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
  const NAME = ["soft", "medium", "hard"], runs = [];
  for (const compound of [0, 1, 2]) { runs.push(await stint({ wasm, circuit, laps, compound, air, road, life: factor, lateral })); row(NAME[compound], runs[compound]); }
  console.log(judge(runs, laps, metres, new Uint8Array(bytes)).join("\n"));
  // What the rivals, the engineer and the pit window count on this circuit (worker/public/js/rival-pace.js,
  // LIFE_TYRES): set on gp. A circuit where this is more than 15 % from the kernel's laps above needs its own figure
  // before it gets the tyre-life bit.
  const settings = { laps, gridSize: 4, skillMode: "club", level: 45, seed: 3, failures: false }, rivals = new AIRaceManager(track, { pitLane: buildWorldLayout(new Uint8Array(bytes)).pitLane });
  rivals.setupRace(buildLocalFallbackGrid(settings), settings, { tyreLife: true });
  console.log(`  rivals and engineer count: ${["S", "M", "H"].map((c, i) => `${NAME[i]} ${(0.75 / (factor * rivals._pitPath.lapLoad * rivals.tyres[c].wear)).toFixed(1)}`).join(", ")} laps to the cliff`);
} else {
  console.log(`${circuit}, ${laps} laps, each compound as the circuit's medium, ${told}: mean grip, lap by lap`);
  for (const c of [1, 2, 3, 4, 5]) {
    const tyres = c === 1 ? [1, 2, 3] : c === 5 ? [3, 4, 5] : [c - 1, c, c + 1];
    row(`C${c}`, await stint({ wasm, circuit, laps, compound: c === 1 ? 2 : c === 5 ? 0 : 1, tyres, air, road, life, lateral }));
  }
}
