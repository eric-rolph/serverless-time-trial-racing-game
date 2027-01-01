#!/usr/bin/env node
// The road that changes, driven by the guide on a stored version 3 circuit (docs/DRIVING-NEXT.md §9 and §14, package 6).
//
//   node tools/road-check.mjs [--wasm physics/out/sim.wasm] [--track assets/tracks/rot-970009/track.bin] [lap] [green] [off] [brake] [replay] [cost]
//
//   lap     the same guide lap with and without the bit: lap time, what the lap did to the road
//   green   the quickest clean guide lap on a green and on a fully rubbered road
//   off     200 m with two wheels and with four beside the road on a straight, then back: metres to full grip
//   brake   200 to 60 km/h on the line, on the marbles, and with two wheels on them
//   replay  a lap among rivals that report where they drove; the stored inputs and reports give the same road again
//   cost    time of a step and of the referee's replay with and without the bit; --against an older kernel. Only by name
// Without a name: all the others. Exit 1 when a limit of the plan is missed.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brakePedalAt, CAR } from "../worker/public/js/car-data.js";
import { guideLap, guidePace } from "../worker/public/js/guide-lap.js";
import { applyPasses, RoadPasses } from "../worker/public/js/road-state.js";
import { Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { surfaceGuide, parseTrack } from "../worker/public/js/track.js";
import { buildWorldColliders } from "../worker/public/js/world-colliders.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FEATURE_ROADSTATE = 32, NEW_LEVEL = 0.58;
const SRF1 = 0x31465253;

/** A version 3 file with the road state switched on or off and its session levels (0..1) set.
 *  `plain`: every asphalt of the road the same, so that only the road state differs across it. */
export function roadTwin(file, { on = true, rubber = NEW_LEVEL, dust = 0.1, plain = false } = {}) {
  const bytes = new Uint8Array(file), dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 28 + 40 * dv.getUint32(16, true) + 4 * dv.getUint16(6, true) + 12 * (dv.getUint32(20, true) + dv.getUint32(24, true)) + 12;
  for (o += 4 + 36 * dv.getUint32(o, true); o + 16 <= bytes.length; o += 8 + dv.getUint32(o + 4, true)) {
    if (dv.getUint32(o, true) !== SRF1) continue;
    const f = dv.getUint32(o + 12, true);
    dv.setUint32(o + 12, on ? f | FEATURE_ROADSTATE : f & ~FEATURE_ROADSTATE, true);
    bytes[o + 20] = Math.round(255 * rubber); bytes[o + 21] = Math.round(255 * dust);
    if (plain) for (let i = 0, at = o + 48; i < dv.getUint32(o + 24, true); i++) {
      for (let k = 0; k < bytes[at]; k++) if (bytes[at + 14 + 4 * k] < 4) bytes[at + 14 + 4 * k] = 0;
      at += 12 + 4 * bytes[at];
    }
    return bytes;
  }
  throw new Error("no surface chunk");
}

export const open = bytes => ({ ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes });

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };

async function main() {
  const against = opt("against", null), wasm = resolve(ROOT, opt("wasm", "physics/out/sim.wasm")), file = readFileSync(resolve(ROOT, opt("track", "assets/tracks/rot-970009/track.bin")));
  const module = new WebAssembly.Module(readFileSync(wasm)), names = args.length ? args : ["lap", "green", "off", "brake", "replay"];
  let missed = 0;
  const check = (ok, text) => { console.log(`  ${ok ? "ok  " : "MISS"} ${text}`); if (!ok) missed++; };
  const base = open(roadTwin(file)), colliders = buildWorldColliders(base);
  // One guide lap. `watch(sim, t)` after each step.
  const lap = async (bytes, { lateral, braking, watch } = {}) => {
    const sim = await Sim.instantiate(module), step = sim.step.bind(sim), inputs = [];
    let t = 0, clean = true;
    sim.step = (...q) => { const st = step(...q); if (st & 0x10) clean = false; inputs.push(q); watch?.(sim, t++); return st; };
    const log = await guideLap(sim, open(bytes), { background: true, colliders, lateral, braking });
    return { sim, inputs, clean, seconds: (log.length - 32) / 8 / TICK_RATE };
  };
  const pace = { lateral: 10.4, braking: undefined };

  if (names.includes("lap")) {
    console.log("lap: the guide at 10.4 m/s²");
    const without = await lap(roadTwin(file, { on: false }), pace), withIt = await lap(roadTwin(file), pace);
    console.log(`  without the bit ${without.seconds.toFixed(3)} s, with it ${withIt.seconds.toFixed(3)} s`);
    const now = withIt.sim.roadState(), fresh = await Sim.instantiate(module);
    fresh.loadTrack(roadTwin(file));
    const before = fresh.roadState(), most = [0, 0, 0], sum = [0, 0, 0];
    for (let i = 0; i < now.length; i++) { const d = now[i] - before[i]; most[i % 3] = Math.max(most[i % 3], d); sum[i % 3] += d; }
    console.log(`  one lap laid at most ${most[0].toFixed(5)} rubber, ${most[1].toFixed(5)} loose and ${most[2].toFixed(5)} fine in a cell`);
    check(most[0] < 0.01, "one car does not make its own line");
    check(Math.abs(withIt.seconds / without.seconds - 1) < 0.005, "the guide's lap keeps its time within 0.5 %");
  }

  if (names.includes("green")) {
    // The quickest lap the guide can hold: harder and harder until it leaves the road.
    const best = async rubber => {
      const bytes = roadTwin(file, { rubber, dust: 0 });
      let top = null;
      const usual = guidePace(false);
      for (const harder of [1.3, 1.6]) for (let more = 1; more < 1.7; more += 0.02) {
        const lateral = more * usual.lateral;
        let l = null;
        try { l = await lap(bytes, { lateral, braking: harder * usual.braking }); } catch { /* off the road */ }
        if (l?.clean && l.seconds < (top?.seconds ?? 1e9)) top = { seconds: l.seconds, lateral };
      }
      return top;
    };
    const green = await best(0), full = await best(1), gain = 100 * (green.seconds / full.seconds - 1);
    console.log(`green: ${green.seconds.toFixed(3)} s (told ${green.lateral.toFixed(1)}), fully rubbered ${full.seconds.toFixed(3)} s (told ${full.lateral.toFixed(1)}): ${gain.toFixed(2)} %`);
    check(gain >= 1 && gain <= 2.5, "green against rubbered 1 to 2.5 % of lap time");
  }
  // The quickest straight: the middle of the longest run of samples without a bend.
  const S = base.S, bend = i => { const a = base.tangent[i % S], b = base.tangent[(i + 1) % S]; return Math.abs(a[0] * b[2] - a[2] * b[0]) / 2.5; };
  let from = 0, long = 0;
  for (let i = 0, n = 0; i < 2 * S; i++) { n = bend(i) < 0.0012 ? n + 1 : 0; if (n > long && n < S) { long = n; from = (i - n + 1) % S; } }
  /** The car on that straight, `lateral` m left of the line that the kernel draws, at `kmh`, tyres warm. */
  const { lineOff } = surfaceGuide(base);
  const onStraight = async (lateral, kmh, drive, { bytes = roadTwin(file), seconds = 20 } = {}) => {
    const sim = await Sim.instantiate(module), [x, y, z] = base.center[from], [tx, , tz] = base.tangent[from];
    sim.loadTrack(bytes);
    const off = lateral + lineOff[from];
    sim.setGridPose(x + tz * off, y + 0.5, z - tx * off, Math.atan2(tx, tz));
    const out = { t: 0, metres: 0, samples: [] };
    let s = sim.state(), goal = off, steer = 0;
    for (; out.t < seconds * TICK_RATE; out.t++) {
      const i = Math.round(s.lapProgress * S) % S, c = base.center[i], u = base.tangent[i];
      const at = (s.pos[0] - c[0]) * u[2] - (s.pos[2] - c[2]) * u[0];
      const v = Math.max(1, s.speed), drift = (s.linVel[0] * u[2] - s.linVel[2] * u[0]) / v;
      const q = drive({ sim, s, v, at, out, kmh: 3.6 * s.speed });
      if (!q) break;
      goal = (q.to ?? 0) + lineOff[i];
      steer = q.free ? steer * 0.9 : Math.max(-0.25, Math.min(0.25, 0.9 * (goal - at) / Math.max(12, 0.9 * v) - 1.2 * drift));
      const gear = sim.gear(), rpm = sim.rpm();
      const shift = out.t % 60 === 0 ? (rpm > CAR.shiftUpRpm && gear < 8 && q.throttle > 0 ? 2 : rpm < CAR.shiftDownRpm && gear > 1 ? 4 : 0) : 0;
      sim.step(Math.round(32767 * Math.max(-1, Math.min(1, steer / 0.5))), Math.round(65535 * q.throttle), Math.round(65535 * q.brake), shift);
      s = sim.state(); out.metres += s.speed / TICK_RATE;
    }
    return { ...out, s, sim };
  };
  if (names.includes("off") || names.includes("brake")) console.log(`the straight: ${Math.round(2.5 * long)} m from ${Math.round(2.5 * from)} m`);

  if (names.includes("off")) {
    const half = base.width[from] / 2;
    for (const [what, beside] of [["two wheels", half], ["four wheels", half + 2.6]]) {
      let start = null, back = null, worst = 0, clean = null, onLine = null;
      const run = await onStraight(beside, 0, ({ sim, s, v, at, out, kmh }) => {
        const dirt = Math.max(...[0, 1, 2, 3].map(w => sim.tireDirt(w, 1)));
        const grass = [0, 1, 2, 3].some(w => sim.tireSurface(w) === 2);
        if (grass) { start ??= out.metres; back = null; clean = null; worst = Math.max(worst, dirt); } else if (start != null) back ??= out.metres;
        if (back != null && dirt < 0.005 && clean == null) clean = out.metres;
        if (clean != null) return null;
        const hold = kmh < 90 ? 0.35 : 0.12;
        return { to: out.metres < 200 ? beside : 0, throttle: hold, brake: 0 };
      }, { seconds: 60, bytes: roadTwin(file, { dust: 0 }) });
      console.log(`off: ${what} on the grass for ${Math.round(back - start)} m: dirt ${worst.toFixed(2)} (${(10 * worst).toFixed(1)} % of grip), clean ${Math.round(clean - back)} m after coming back`);
      check(clean - back >= 300 && clean - back <= 500, "full grip within 300 to 500 m");
    }
  }

  if (names.includes("off")) {
    // The paired check: two wheels on the grass, back on the line, all four locked 90 m later, with and without the bit.
    // The other two pick a little up where they cross the strip. A wholly clean tyre loses nothing: physics/tests/test_roadstate.c.
    const slide = async on => {
      const half = base.width[from] / 2, sum = [0, 0, 0, 0], dirt = [0, 0, 0, 0];
      let back = null, n = 0;
      await onStraight(half, 0, ({ sim, s, out, kmh }) => {
        if (out.metres > 150 && back == null) back = out.metres;
        const locked = back != null && out.metres > back + 90;
        if (locked && ++n > 60) for (let w = 0; w < 4; w++) { sum[w] += Math.hypot(sim.tireFx(w), sim.tireFy(w)) / Math.max(1, sim.tireLoad(w)); dirt[w] = sim.tireDirt(w, 1); }
        return n > 140 ? null : { to: back == null ? half : 0, throttle: locked ? 0 : kmh < 90 ? 0.35 : 0.12, brake: locked ? 1 : 0 };
      }, { seconds: 60, bytes: roadTwin(file, { on, dust: 0, plain: true }) });
      return { grip: sum.map(x => x / 80), dirt };
    };
    const clean = await slide(false), dirty = await slide(true);
    const change = dirty.grip.map((g, w) => 100 * (g / clean.grip[w] - 1)), say = l => l.map(x => x.toFixed(2)).join(" ");
    console.log(`off: locked wheels (FR FL RR RL) 90 m after the grass, dirt ${say(dirty.dirt)}: force over load ${say(change)} % against the road without the bit`);
    check(Math.max(change[1], change[3]) < Math.min(change[0], change[2]) - 0.5 && change.every((c, w) => Math.abs(c + 10 * dirty.dirt[w]) < 1.5), "each tyre pulls less by the dirt it carries: a tenth of a full load of it, within 1.5 points");
  }

  if (names.includes("brake")) {
    // The guide brings the car to the straight on warm tyres; then the check drives: over to one side, and then,
    // with the line still in the middle, the brake at the edge of the tyres, with the wheel held straight or corrected.
    // A straight that the lap line does not cut, because the guide's lap ends there.
    let begin = 0, room = 0;
    for (let i = 60, n = 0; i < S - 20; i++) { n = bend(i) < 0.0012 ? n + 1 : 0; if (n > room) { room = n; begin = i - n + 1; } }
    console.log(`brake: on a straight of ${Math.round(2.5 * room)} m from ${Math.round(2.5 * begin)} m`);
    // Where the driven line still runs down the middle for the whole stop.
    let brakeAt = begin + room - 62;
    while (brakeAt > begin + 60 && [...Array(44).keys()].some(k => Math.abs(lineOff[brakeAt + k]) > 0.3)) brakeAt--;
    const stop = {}, DONE = Symbol("done");
    for (const [what, off] of [["line", 0], ["two wheels on the marbles", 2.6], ["marbles", 4.4]]) for (const hands of ["held straight", "corrected"]) for (const bit of [false, true]) {
      const sim = await Sim.instantiate(module), step = sim.step.bind(sim), bytes = roadTwin(file, { on: bit, dust: 0, plain: true });
      let brake = 0, steer = 0, metres = 0, yaw = 0, aside = 0, at0 = 0, far = 0, speed = 0;
      sim.step = (gs, gt, gb, gf) => {
        const s = sim.state(), i = Math.floor(s.lapProgress * S) % S, gone = i - begin;
        if (gone < 0 || gone > room || s.tick < 4000 || (gone < 12 && !far)) return step(gs, gt, gb, gf);
        far++;
        const c = base.center[i], u = base.tangent[i], [x, y, z, w] = s.quat, v = Math.max(1, s.speed);
        const at = (s.pos[0] - c[0]) * u[2] - (s.pos[2] - c[2]) * u[0], drift = (s.linVel[0] * u[2] - s.linVel[2] * u[0]) / v;
        const nose = Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y)) - Math.atan2(u[0], u[2]);
        const braking = i >= brakeAt;
        const goal = Math.max(-1, Math.min(1, (((braking && speed ? at0 : off + lineOff[i]) - at) / Math.max(12, 0.9 * v) - 1.3 * drift) / (Math.PI / 6)));
        steer += Math.max(-0.007, Math.min(0.007, (braking && hands === "held straight" ? 0 : goal) - steer));
        if (!braking) return step(Math.round(32767 * steer), gt, 0, gf);
        if (!speed) { speed = v; at0 = at; }
        if (v < 60 / 3.6) throw DONE;
        yaw = Math.max(yaw, Math.abs(Math.atan2(Math.sin(nose), Math.cos(nose)))); aside = Math.max(aside, Math.abs(at - at0));
        // As hard as the tyres take it: the pedal follows the slip of the wheel that locks first.
        const lock = Math.min(...s.wheels.map(q => q.slipRatio));
        brake = Math.max(0, Math.min(1, brake + (lock > -0.07 ? 0.006 : lock > -0.10 ? 0 : -0.015)));
        if (v < 250 / 3.6) metres += v / TICK_RATE;
        return step(Math.round(32767 * steer), 0, Math.round(65535 * brake), gf & 6);
      };
      try { await guideLap(sim, open(bytes), { background: true, colliders, lateral: 10.4 }); } catch (e) { if (e !== DONE) throw e; }
      stop[what + hands + bit] = metres;
      console.log(`brake: ${what.padEnd(26)} wheel ${hands.padEnd(13)} ${bit ? "with the bit   " : "without the bit"} 250 to 60 km/h in ${metres.toFixed(1)} m, nose ${(yaw * 57.3).toFixed(1)}°, ${aside.toFixed(2)} m aside`);
      if (bit) check(yaw * 57.3 < 6, "it can be caught: the nose stays within 6°");
    }
    for (const bit of [false, true]) {
      const longer = 100 * (stop["marblescorrected" + bit] / stop["linecorrected" + bit] - 1);
      if (bit) check(longer > 2 && longer < 9, `off the line the stop is ${longer.toFixed(1)} % longer: noticeable`);
      else console.log(`  without the bit it is ${longer.toFixed(1)} % longer`);
    }
  }
  if (names.includes("replay")) {
    // The guide among nine others who keep their places; then the stored inputs and reports in a fresh kernel.
    const passes = new RoadPasses(), { lineOff } = surfaceGuide(base);
    const driven = await lap(roadTwin(file), { lateral: 10.4, watch: (sim, t) => {
      const s = sim.state(), v = s.speed;
      for (let i = t & 7; i < 9; i += 8) {
        const at = ((s.lapProgress * S + 40 * (i + 1)) % S + S) % S, k = Math.floor(at);
        passes.drive(sim, s.tick, i, S, at, lineOff[k] + 0.4 * Math.sin(i), v * v * bend(k), 0);
      }
    } });
    const log = passes.toArray(), again = await Sim.instantiate(module);
    again.loadTrack(roadTwin(file)); again.registerColliders(colliders);
    let at = applyPasses(again, log, 0);
    driven.inputs.forEach((q, t) => { again.step(...q); at = applyPasses(again, log, t + 1, at); });
    console.log(`replay: ${driven.seconds.toFixed(3)} s, ${log.length / 6} reports of nine cars, road ${driven.sim.roadHash().toString(16)}`);
    check(again.roadHash() === driven.sim.roadHash() && again.stateHash() === driven.sim.stateHash(), "inputs and reports give the same road and car");
  }
  if (names.includes("cost")) {
    // Whole laps through sim_replay, as the referee drives them, in turn with and without the bit. Give it the PC alone.
    const older = against ? new WebAssembly.Module(readFileSync(resolve(ROOT, against))) : null;
    const timed = async (mod, bytes, inputs) => {
      const sim = await Sim.instantiate(mod), e = sim.e, packed = new Uint8Array(8 * inputs.length), dv = new DataView(packed.buffer);
      inputs.forEach(([a, b, c, f], t) => { dv.setInt16(8 * t, a, true); dv.setUint16(8 * t + 2, b, true); dv.setUint16(8 * t + 4, c, true); dv.setUint16(8 * t + 6, f, true); });
      const t0 = performance.now();
      sim.loadTrack(bytes); sim.registerColliders(colliders);
      const ptr = e.sim_alloc(packed.length);
      new Uint8Array(e.memory.buffer, ptr, packed.length).set(packed);
      const t1 = performance.now();
      e.sim_replay(ptr, inputs.length);
      const t2 = performance.now();
      sim.stateHash();
      return { step: 1000 * (t2 - t1) / inputs.length, load: t1 - t0, hash: performance.now() - t2, whole: performance.now() - t0 };
    };
    for (const [what, lateral] of [["the guide's lap", 10.4], ["a slow lap", 2.5]]) {
      const off = roadTwin(file, { on: false }), on = roadTwin(file), a = await lap(off, { lateral }), b = await lap(on, { lateral });
      const runs = [[module, off, a.inputs], [module, on, b.inputs], ...(older ? [[older, off, a.inputs]] : [])], best = runs.map(() => ({ step: 1e9, whole: 1e9, hash: 1e9, load: 1e9 }));
      for (let n = 0; n < 9; n++) for (let k = 0; k < runs.length; k++) { const r = await timed(...runs[k]); for (const key in r) best[k][key] = Math.min(best[k][key], r[key]); }
      const more = 100 * (best[1].step / best[0].step - 1);
      console.log(`cost: ${what}, ${b.seconds.toFixed(1)} s: ${best[0].step.toFixed(3)} µs a step without the bit, ${best[1].step.toFixed(3)} with it` +
        (older ? `, ${best[2].step.toFixed(3)} without it in the older kernel (${(100 * (best[0].step / best[2].step - 1)).toFixed(1)} %)` : "") +
        `; loading ${best[0].load.toFixed(0)} and ${best[1].load.toFixed(0)} ms, state hash ${best[1].hash.toFixed(2)} ms, the whole replay ${best[1].whole.toFixed(0)} ms`);
      check(more <= 6, `${more.toFixed(1)} % a step (limit 6)`);
      if (lateral < 5) check(b.seconds > 145 && best[1].whole < 1000, "the referee's replay of a lap of 145 s stays under a second");
    }
  }
  if (missed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
