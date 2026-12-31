// The view from the driver's seat over whole laps driven in the kernel: what a player called wobbly must not come back.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CockpitFeel } from "../public/js/cockpit-feel.js";
import { guideLap } from "../public/js/guide-lap.js";
import { bendAhead, gazeFrom, gazeTo } from "../public/js/onboard-motion.js";
import { kerbBelow, stationDistances } from "../public/js/road-things.js";
import { Sim } from "../public/js/sim.js";
import { parseSurfaceMap } from "../public/js/surface-map.js";
import { parseTrack, smoothedCurvature } from "../public/js/track.js";

const module = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const raw = readFileSync(new URL("../../assets/tracks/rot-916939/track.bin", import.meta.url)); // Raven Bluff: fast left-rights, hairpins, hills
const track = parseTrack(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), map = parseSurfaceMap(raw), bend = smoothedCurvature(track);
const step = stationDistances(track)[track.S] / track.S, station = (s) => Math.floor(s.lapProgress * track.S) % track.S;

/** Rows of what the eye does, 60 a second, natural seat. */
async function lap() {
  const sim = await Sim.instantiate(module), tick = sim.step.bind(sim), feel = new CockpitFeel(), rows = [];
  let n = 0, last = null, side = 0, along = 0;
  sim.step = (...a) => {
    const status = tick(...a);
    if (n++ % 4 === 0) { // the car's loads as telemetry.js has them: 100 a second, softened
      const s = sim.state(), v = [...s.linVel], [x, y, z, w] = s.quat;
      if (last) {
        const d = [(v[0] - last[0]) / 0.0981, (v[1] - last[1]) / 0.0981 + 1, (v[2] - last[2]) / 0.0981];
        side += (Math.max(-3.5, Math.min(3.5, d[0] * (1 - 2 * (y * y + z * z)) + d[1] * 2 * (x * y + z * w) + d[2] * 2 * (x * z - y * w))) - side) * 0.113;
        along += (Math.max(-3.5, Math.min(3.5, d[0] * 2 * (x * z + y * w) + d[1] * 2 * (y * z - x * w) + d[2] * (1 - 2 * (x * x + y * y)))) - along) * 0.113;
      }
      last = v;
    }
    if (Math.floor(n * 60 / 400) > rows.length) {
      const s = sim.state(), [x, y, z, w] = s.quat, i = station(s), fast = s.speed > 5;
      const o = feel.step({ dtSec: 1 / 60, quat: { x, y, z, w }, wheels: s.wheels, tireLoads: [0, 1, 2, 3].map((k) => sim.tireLoad(k)), speed: s.speed, latG: side, lonG: along, gear: sim.gear(), rpm: sim.rpm(), horizonLock: 0.8, headMotion: 0.65,
        gazeCurv: fast ? bendAhead(track, step, i, gazeFrom(s.speed), gazeTo(s.speed)) : 0, kerbs: s.wheels.map((q) => kerbBelow(track, map, bend, q.pos, i)) });
      const knocked = feel.body.kerbs.size;
      rows.push({ t: rows.length / 60, kmh: s.speed * 3.6, side, turn: o.eyeYaw * 57.296, lean: o.eyeRoll * 57.296, x: o.eyeX * 1000, knocked });
    }
    return status;
  };
  await guideLap(sim, track, { background: true });
  return rows;
}

describe("a lap in the natural seat", () => {
  it("leaves the cockpit still in fast bends, looks a little into slow ones, and never leans for the bend before", async () => {
    const rows = await lap();
    const fast = rows.filter((r) => r.kmh > 160).map((r) => r.turn), slow = rows.filter((r) => r.kmh < 100).map((r) => Math.abs(r.turn));
    expect(fast.length).toBeGreaterThan(1500);
    // From the furthest left to the furthest right, also where a fast stretch follows a hairpin
    for (let k = 0; k < rows.length - 300; k += 60) {
      const some = rows.slice(k, k + 300);
      if (some.every((r) => r.kmh > 160)) expect(Math.max(...some.map((r) => r.turn)) - Math.min(...some.map((r) => r.turn)), `${rows[k].t} s`).toBeLessThan(0.5); // deg
    }
    expect(Math.max(...slow)).toBeGreaterThan(1.5);
    expect(Math.max(...slow)).toBeLessThan(2.6);
    const loaded = rows.filter((r) => Math.abs(r.side) > 1 && r.kmh > 90);
    expect(loaded.length).toBeGreaterThan(1200);
    expect(loaded.filter((r) => r.lean * r.side < 0 && Math.abs(r.lean) > 0.1).length).toBe(0);
    expect(loaded.filter((r) => r.x * r.side > 0 && Math.abs(r.x) > 0.5).length / loaded.length).toBeLessThan(0.02);
    expect(Math.max(...rows.map((r) => r.knocked))).toBe(0); // the guide touches no kerb: no bump may pass for one
  }, 60000);

  it("finds the kerb under a wheel where the kernel has it", async () => {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(raw);
    let s = sim.state(), steer = 0, both = 0, one = 0;
    for (let k = 0; k < 400 * 60; k++) { // slowly, with the left wheels on the edge of the road
      const j = (station(s) + 5) % track.S, wide = track.width[j] / 2 - 0.35, [x, y, z, w] = s.quat;
      const dx = track.center[j][0] + track.tangent[j][2] * wide - s.pos[0], dz = track.center[j][2] - track.tangent[j][0] * wide - s.pos[2];
      const to = dx * (1 - 2 * (y * y + z * z)) + dz * 2 * (x * z - y * w), ahead = dx * 2 * (x * z + y * w) + dz * (1 - 2 * (x * x + y * y));
      const aim = Math.max(-1, Math.min(1, Math.atan2(6.8 * to, to * to + ahead * ahead) / (Math.PI / 6)));
      steer += Math.max(-0.02, Math.min(0.02, aim - steer));
      sim.step(Math.round(steer * 32767), Math.round(65535 * Math.max(0, Math.min(1, 0.15 + 0.5 * (17 - s.speed)))), 0, sim.gear() < 1 ? 2 : 0);
      s = sim.state();
      if (k % 40) continue;
      for (let i = 0; i < 4; i++) {
        if (!(sim.tireLoad(i) > 0)) continue;
        const here = kerbBelow(track, map, bend, s.wheels[i].pos, station(s)) > 0, there = sim.tireSurface(i) === 1;
        if (here && there) { both++; expect(i % 2).toBe(1); } else if (here || there) one++;
      }
    }
    expect(both).toBeGreaterThan(80);
    expect(one / both).toBeLessThan(0.15); // the rim itself, a hand's breadth
  }, 60000);
});
