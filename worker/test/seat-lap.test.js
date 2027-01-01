// The view from the driver's seat over whole laps driven in the kernel: what a player called wobbly must not come back.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CockpitFeel, extractChassisAttitude } from "../public/js/cockpit-feel.js";
import { guideLap } from "../public/js/guide-lap.js";
import { bendAhead, gazeFrom, gazeTo, leanTaken } from "../public/js/onboard-motion.js";
import { kerbBelow, stationDistances } from "../public/js/road-things.js";
import { Sim } from "../public/js/sim.js";
import { Quaternion, Vector3 } from "../public/vendor/three.module.js";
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

  it("keeps wheel, mirrors and horizon still in a hard left-right at 240 km/h, and never tilts the horizon far against the load", async () => {
    const sim = await Sim.instantiate(module), feel = new CockpitFeel(), up = new Vector3(), v = new Vector3(), q = new Quaternion(), rows = [];
    sim.loadTrack(raw);
    let s = sim.state(), steer = 0, wait = 0, begun = 0, last = null, side = 0;
    const straight = (i) => { for (let k = 0; k < 130; k += 5) if (Math.abs(bend[(i + k) % track.S]) > 0.0016) return false; return true; };
    for (let k = 0; k < 400 * 140 && rows.length < 210; k++) { // up to the long straight behind a cautious driver, then the weave
      const here = station(s), ahead = track.center[(here + Math.round((5 + 0.38 * s.speed) / 2.5)) % track.S], t = begun ? (k - begun) / 400 : 0;
      if (!begun && s.speed > 62 && straight(here)) begun = k;
      let most = 84;
      for (let i = 3; i < 90; i++) most = Math.min(most, Math.sqrt(10 / Math.max(1e-5, Math.abs(bend[(here + i) % track.S])) + 20 * step * (i - 3)));
      q.fromArray(s.quat); v.set(ahead[0] - s.pos[0], 0, ahead[2] - s.pos[2]).applyQuaternion(q.clone().invert());
      const aim = Math.atan2(6.8 * v.x, v.x * v.x + v.z * v.z) / (Math.PI / 6) + (begun ? 0.1 * Math.sin(2 * Math.PI * 0.6 * t) : 0);
      steer += Math.max(-0.012, Math.min(0.012, aim - steer));
      let gear = 0;
      if (--wait < 0) { if (sim.gear() < 1 || (sim.rpm() > 6900 && sim.gear() < 8)) { gear = 2; wait = 120; } else if (sim.rpm() < 4300 && sim.gear() > 1) { gear = 4; wait = 100; } }
      const more = most - s.speed;
      sim.step(Math.round(steer * 32767), Math.round(65535 * Math.max(0, Math.min(1, 0.15 + 0.5 * more))), Math.round(65535 * Math.max(0, Math.min(1, -0.25 * more - 0.1))), gear);
      s = sim.state();
      if (k % 4 === 0) { const now = [...s.linVel]; if (last) { v.set((now[0] - last[0]) / 0.0981, (now[1] - last[1]) / 0.0981 + 1, (now[2] - last[2]) / 0.0981).applyQuaternion(q.clone().invert()); side += (Math.max(-3.5, Math.min(3.5, v.x)) - side) * 0.113; } last = now; }
      if (!begun || Math.floor(t * 60) < rows.length) continue;
      // As app.js draws it from the seat
      q.fromArray(s.quat); up.fromArray(track.up[station(s)]);
      const lean = Math.atan2(v.set(1, 0, 0).applyQuaternion(q).dot(up), v.set(0, 1, 0).applyQuaternion(q).dot(up)), roll = extractChassisAttitude(q).roll, taken = leanTaken(lean, roll - lean, 0.8);
      const o = feel.step({ dtSec: 1 / 60, quat: q.multiply(new Quaternion(0, 0, Math.sin(-taken / 2), Math.cos(taken / 2))), lean: lean - taken, wheels: s.wheels, tireLoads: [0, 1, 2, 3].map((i) => sim.tireLoad(i)), speed: s.speed, latG: side, gear: 8, horizonLock: 0.8, headMotion: 0.65 });
      const horizon = -(roll - taken) * (1 - o.eyeSteady) + o.eyeRoll;
      rows.push({ kmh: s.speed * 3.6, side, car: roll * 57.296, horizon: horizon * 57.296, cockpit: (horizon + roll - taken) * 57.296 });
    }
    const most = (key) => Math.max(...rows.map((r) => Math.abs(r[key])));
    expect(rows.length).toBe(210);
    expect(Math.min(...rows.map((r) => r.kmh))).toBeGreaterThan(200);
    expect(most("side")).toBeGreaterThan(3.2); // g
    expect(most("car")).toBeGreaterThan(3); // deg: what the car itself does
    expect(most("cockpit")).toBeLessThan(1.2); // before the presets it was 2.2, with a steady horizon alone 3.1
    expect(most("horizon")).toBeLessThan(0.4);
    const loaded = rows.filter((r) => Math.abs(r.side) > 1);
    expect(loaded.filter((r) => r.horizon * r.side < 0 && Math.abs(r.horizon) > 0.1).length / loaded.length).toBeLessThan(0.1);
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
