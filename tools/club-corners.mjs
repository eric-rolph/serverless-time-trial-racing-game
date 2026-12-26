#!/usr/bin/env node
// Two scripted seats and two in-game AI. Local physics only. Run through
// the shared queue with node tools/club-corners.mjs unused-report.json
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { OnlineWorld } from "../worker/public/js/online-world.js";
import { ReviewPasses } from "../worker/public/js/review-passes.js";
import { CAR_HALF_L } from "../worker/public/js/rival-dynamics.js";
import { Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { circuitGuide } from "../worker/public/js/track.js";
import { turnTitle } from "../worker/public/js/corner-names.js";
import { buildWorldColliders, parseTrackBytes } from "../worker/public/js/world-colliders.js";
import { pilot } from "../worker/test/online-club.js";

const read = p => readFileSync(new URL("../assets/" + p, import.meta.url));
const wasm = new WebAssembly.Module(read("practice/ar01.wasm"));
const sims = await Promise.all(Array.from({ length: 4 }, () => Sim.instantiate(wasm)));
const data = [];
for (const name of ["club", "gp", "rot-916936", "rot-916937"]) {
  const track = parseTrackBytes(read("tracks/" + name + "/track.bin"));
  const barriers = buildWorldColliders(track);
  const { turns, distance, lineOff } = circuitGuide(track);
  const n = track.S, zone = new Int32Array(n);
  for (let i = 0; i < turns.length; i++)
    for (let j = turns[i].start; j < turns[i].end; ++j) zone[j] = i + 1;
  // Delay in 400 Hz ticks. Change the starter, retain the AI grid.
  for (const delays of [[0, 1100], [1100, 0], [280, 1800], [1800, 280]]) {
    sims.forEach(sim => {
      sim.loadTrack(track.bytes, false);
      sim.registerColliders(barriers);
    });
    const world = new OnlineWorld(sims, track);
    const passes = new ReviewPasses(world);
    const drive = delays.map((wait, seat) => pilot(track, sims[seat], wait));
    const section = ["Straights", ...turns.map((_, i) => turnTitle(turns, i))].map(label =>
      ({ label, pairTicks: 0, contacts: 0, off: 0, passes: [], apex: [] }));
    const cell = seat => section[zone[Math.round(world.states[seat].lapProgress * n) % n]];
    const seats = world.states.map(() => ({ apex: new Set(), last: null, raw: 0 }));
    const jumps = { ticks: 0, raw: 0, projected: 0, peakRaw: 0, peakProjected: 0 };
    const crossing = new Map();
    let seen = 0, pair;
    while (!world.result) {
      if (world.tick % 10 === 0) pair = drive.map((fn, i) => fn(world.states[i]));
      world.step(pair);
      if (passes.step(world)) for (const p of passes.pairs) {
        if (p.level === world.tick) crossing.set([world.tick, p.a, p.b].join(), cell(p.a));
      }
      while (seen < world.incidents.length) {
        const { kind, seats: [i] } = world.incidents[seen++];
        if (kind === "Contact") ++cell(i).contacts;
        if (kind === "Off track") ++cell(i).off;
      }
      if (world.tick < 4 * TICK_RATE || world.result) continue;
      for (const { a, b } of passes.pairs) {
        if (world.tick < passes.blocked[a] || world.tick < passes.blocked[b]) continue;
        if (Math.abs(passes.distance[a] - passes.distance[b]) <= 2 * CAR_HALF_L) ++cell(a).pairTicks;
      }
      for (let i = 0; i < seats.length; ++i) {
        if (world.out[i]) continue;
        const s = world.states[i], p = seats[i], x = s.lapProgress * n;
        const j = Math.min(n - 1, Math.floor(x)), at = Math.round(x) % n;
        const raw = distance[j] + (distance[j + 1] - distance[j]) * (x - j);
        // A half metre in one tick is 720 km/h. Report both versions even
        // if either step goes backwards. Exclude the finish discontinuity.
        if (p.last !== null) {
          const d0 = Math.abs(raw - p.raw), d1 = Math.abs(passes.distance[i] - p.last);
          ++jumps.ticks;
          if (d0 > .5) ++jumps.raw;
          if (d1 > .5) ++jumps.projected;
          jumps.peakRaw = Math.max(jumps.peakRaw, d0);
          jumps.peakProjected = Math.max(jumps.peakProjected, d1);
        }
        p.last = passes.distance[i];
        p.raw = raw;
        const turn = zone[at];
        if (turn && at === turns[turn - 1].peakIdx && !p.apex.has(turn)) {
          p.apex.add(turn);
          const c = track.center[at], t = track.tangent[at];
          const offset = (s.pos[0] - c[0]) * t[2] - (s.pos[2] - c[2]) * t[0];
          // Distance from the guide at peak curvature, not an adjudication
          // of a driver's chosen line. Alongside traffic can require deviation.
          section[turn].apex.push({ seat: i, tick: world.tick, offset, guide: lineOff[at],
            traffic: passes.distance.some((d, j) => j !== i && !world.out[j] && Math.abs(d - p.last) < 12) });
        }
      }
    }
    for (const e of passes.events) {
      const [a, b] = [...e.seats].sort((a,b) => a - b);
      crossing.get([e.tick, a, b].join()).passes.push(e);
    }
    assert.equal(world.result.reason, "Finish");
    data.push({ name, delays, section, jumps, result: world.result, stamp: world.stamp(), crossings: passes.crossings });
    console.log(name, delays.join("/"), "passes", passes.events.length, "contacts", section.reduce((n,x) => n+x.contacts,0),
      "jumps", jumps.raw, jumps.projected, "peak", jumps.peakRaw.toFixed(2), jumps.peakProjected.toFixed(2));
  }
}
writeFileSync(process.argv[2], JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
